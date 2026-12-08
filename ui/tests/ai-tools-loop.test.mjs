import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const vite = await createServer({
  root: path.join(here, '..'), appType: 'custom', logLevel: 'silent',
  server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());

const perms = await vite.ssrLoadModule('/src/agent/aiPermissions.ts');
const chat = await vite.ssrLoadModule('/src/agent/aiChat.ts');
const loop = await vite.ssrLoadModule('/src/agent/aiToolLoop.ts');

const {
  DEFAULT_TOOL_PERMISSIONS, normalizeToolPermissions, permissionFor, validateToolPermissions,
  toolCategoryOf, allowForSession, isSessionAllowed, clearSessionAllows, toolKey, categoryKey,
} = perms;
const { buildChatRequest, trimChatHistory, normalizeToolCalls, normalizeUsage } = chat;
const { runToolLoop } = loop;

const settings = { enabled: true, baseUrl: 'https://llm.example/v1', model: 'test-model', apiKey: 'sk-test' };
const tool = (name) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object' } } });

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function textResponse(content, usage) {
  return json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], ...(usage ? { usage } : {}) });
}

test('工具权限默认分级：只读自动，仿真/改电路/文件/保存需确认，总开关默认关闭', () => {
  assert.equal(DEFAULT_TOOL_PERMISSIONS.enabled, false);
  assert.equal(DEFAULT_TOOL_PERMISSIONS.read, 'auto');
  assert.equal(DEFAULT_TOOL_PERMISSIONS.simulate, 'confirm');
  assert.equal(DEFAULT_TOOL_PERMISSIONS.modify, 'confirm');
  assert.equal(permissionFor(DEFAULT_TOOL_PERMISSIONS, 'read'), 'off', '总开关关闭时一律不执行');
  const on = { ...DEFAULT_TOOL_PERMISSIONS, enabled: true };
  assert.equal(permissionFor(on, 'read'), 'auto');
  assert.equal(permissionFor(on, 'files'), 'confirm');
  const normalized = normalizeToolPermissions({ enabled: true, read: 'invalid', files: 'auto', write: 'auto' });
  assert.equal(normalized.read, 'auto', '非法值回退默认');
  assert.equal(normalized.files, 'confirm', '文件读取不能静默自动执行');
  assert.equal(normalized.write, 'confirm', '保存不能静默自动执行');
  assert.ok(validateToolPermissions({ ...on, files: 'auto' }).length > 0);
  assert.ok(validateToolPermissions({ ...on, simulate: 'sometimes' }).length > 0);
  assert.deepEqual(validateToolPermissions(on), []);
});

test('MCP 工具按权限类别分类，未知工具按修改电路处理', () => {
  assert.equal(toolCategoryOf('get_circuit'), 'read');
  assert.equal(toolCategoryOf('get_waveform'), 'read');
  assert.equal(toolCategoryOf('run_analysis'), 'simulate');
  assert.equal(toolCategoryOf('tolerance'), 'simulate');
  assert.equal(toolCategoryOf('add_wire'), 'modify');
  assert.equal(toolCategoryOf('save_circuit'), 'write');
  assert.equal(toolCategoryOf('read_text_file'), 'files');
  assert.equal(toolCategoryOf('mcp_history'), 'read');
  assert.equal(toolCategoryOf('unknown_tool'), 'modify');
});

test('会话内“始终允许”只影响本次页面会话', () => {
  clearSessionAllows();
  assert.equal(isSessionAllowed(toolKey('add_wire'), categoryKey('modify')), false);
  allowForSession(categoryKey('modify'));
  assert.equal(isSessionAllowed(categoryKey('modify')), true);
  assert.equal(isSessionAllowed(categoryKey('write')), false);
  clearSessionAllows();
  assert.equal(isSessionAllowed(categoryKey('modify')), false);
});

test('请求体只在启用时携带 tools，并发送思考强度与采样参数', () => {
  const body = buildChatRequest(settings, [{ role: 'user', content: 'hi' }], undefined, 2048, {
    tools: [tool('get_circuit')],
    reasoningEffort: 'high',
    temperature: 0.7,
    topP: 0.9,
    topK: 40,
    contextWindowInput: 128000,
  });
  assert.equal(body.temperature, 0.7);
  assert.equal(body.top_p, 0.9);
  assert.equal(body.top_k, 40);
  assert.equal(body.reasoning_effort, 'high');
  assert.equal(body.tool_choice, 'auto');
  assert.equal(body.tools.length, 1);

  const plain = buildChatRequest(settings, [{ role: 'user', content: 'hi' }], undefined, 2048, { reasoningEffort: 'default' });
  assert.equal('reasoning_effort' in plain, false, '默认强度不发送 reasoning_effort');
  assert.equal('tools' in plain, false, '未启用工具时不发送 tools');
});

test('上下文按窗口裁剪；孤立 tool 消息会被移除，成对调用保留', () => {
  const turns = [
    { role: 'user', content: 'a'.repeat(3000) },
    { role: 'assistant', content: 'b'.repeat(3000) },
    { role: 'tool', content: 'c'.repeat(3000), tool_call_id: 'call_1' },
    { role: 'user', content: '最新问题' },
  ];
  const trimmed = trimChatHistory(turns, 1000);
  assert.equal(trimmed.at(-1).content, '最新问题');
  assert.ok(trimmed.length < turns.length);
  assert.ok(trimmed.every(m => m.role !== 'tool'), '没有配对的 assistant(tool_calls) 时 tool 消息必须丢弃');

  const pairs = [
    { role: 'user', content: 'q' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_circuit', arguments: '{}' } }] },
    { role: 'tool', content: 'ok', tool_call_id: 'c1' },
  ];
  assert.equal(trimChatHistory(pairs, 128000).length, 3);
});

test('解析工具调用与 usage；缺少字段时不伪造用量', () => {
  assert.deepEqual(
    normalizeUsage({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, completion_tokens_details: { reasoning_tokens: 2 } }),
    { prompt: 10, completion: 5, total: 15, reasoning: 2 },
  );
  assert.equal(normalizeUsage({}), undefined);
  assert.equal(normalizeUsage({ total_tokens: 'x' }), undefined);
  const calls = normalizeToolCalls([{ id: 'x', function: { name: 'get_circuit', arguments: '{"a":1}' } }, { function: { name: '' } }]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].function.name, 'get_circuit');
  assert.equal(calls[0].function.arguments, '{"a":1}');
});

test('工具循环执行调用并回填结果，累计用量', async () => {
  let calls = 0;
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls++;
    if (calls === 1) {
      assert.ok(Array.isArray(body.tools) && body.tools.length === 1);
      return json({
        choices: [{
          message: { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_circuit', arguments: '{}' } }] },
          finish_reason: 'tool_calls',
        }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      });
    }
    assert.ok(body.messages.some(m => m.role === 'tool' && m.tool_call_id === 'c1'), '第二轮必须携带 tool 结果');
    return textResponse('电路有 3 个元件。', { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 });
  };
  const turns = [{ role: 'user', content: '看看电路' }];
  const result = await runToolLoop({
    settings, turns, maxTokens: 2048, tools: [tool('get_circuit')], maxRounds: 3, fetchImpl,
    onTool: async call => {
      assert.equal(call.function.name, 'get_circuit');
      return '{"parts":3}';
    },
  });
  assert.equal(result.content, '电路有 3 个元件。');
  assert.equal(result.toolCalls, 1);
  assert.equal(result.usageTotal.total, 40);
  assert.equal(turns.length, 3, '循环追加 assistant(tool_calls) 与 tool 消息');
});

test('达到轮数上限后最后一次请求不再提供工具', async () => {
  let calls = 0;
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls++;
    if (calls === 1) {
      return json({
        choices: [{ message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_diags', arguments: '{}' } }] }, finish_reason: 'tool_calls' }],
      });
    }
    assert.equal('tools' in body, false, '最后一轮应强制模型基于结果收尾');
    return textResponse('已完成。');
  };
  const result = await runToolLoop({
    settings, turns: [{ role: 'user', content: '诊断' }], maxTokens: 2048,
    tools: [tool('get_diags')], maxRounds: 1, fetchImpl, onTool: async () => '[]',
  });
  assert.equal(result.content, '已完成。');
  assert.equal(result.rounds, 1);
});

test('服务拒绝 tools 参数时自动降级为普通聊天', async () => {
  let calls = 0;
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls++;
    if (calls === 1) {
      assert.ok(body.tools);
      return json({ error: { message: 'tools are not supported by this model' } }, 400);
    }
    assert.equal('tools' in body, false);
    return textResponse('普通回答。');
  };
  const result = await runToolLoop({
    settings, turns: [{ role: 'user', content: '你好' }], maxTokens: 2048,
    tools: [tool('get_circuit')], maxRounds: 3, fetchImpl, onTool: async () => 'should not run',
  });
  assert.equal(result.content, '普通回答。');
  assert.equal(result.fallback, 'tools-unsupported');
  assert.equal(result.toolCalls, 0);
});
