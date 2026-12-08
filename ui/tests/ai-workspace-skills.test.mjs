// AI 技能包、收藏排序、会话恢复与通用聊天请求的纯逻辑测试。不访问真实 AI 服务。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const vite = await createServer({ root: path.join(here, '..'), appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
after(() => vite.close());

const skillsModule = await vite.ssrLoadModule('/src/agent/skills.ts');
const chatModule = await vite.ssrLoadModule('/src/agent/aiChat.ts');
const historyModule = await vite.ssrLoadModule('/src/agent/mcpHistory.ts');
const uiModule = await vite.ssrLoadModule('/src/state/ui.ts');
const {
  BUILTIN_SKILLS, skills, favoriteSkills, normalizeSkill, upsertSkill, deleteSkill, duplicateSkill,
  toggleFavorite, moveSkill, resetSkills, exportSkills, importSkills,
  chatSessions, activeChatId, activeChat, createChat, closeChat, renameChat, clearChat,
  appendChatMessage, updateChatMessage,
} = skillsModule;
const { buildChatMessages, buildChatRequest, requestAiChat, testAiConnection } = chatModule;
const aiSettingsModule = await vite.ssrLoadModule('/src/panels/model-assistant/aiSettings.ts');
const skillActionsModule = await vite.ssrLoadModule('/src/agent/skillActions.ts');
const circuitState = await vite.ssrLoadModule('/src/state/circuit.ts');
const { beginMcpInteraction, finishMcpInteraction, mcpHistory, clearMcpHistory } = historyModule;

function custom(overrides = {}) {
  return normalizeSkill({ name: 'Custom skill', description: 'desc', action: 'none', prompt: 'hello', ...overrides });
}

function jsonResponse(content, status = 200) {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status, headers: { 'Content-Type': 'application/json' } });
}

test.afterEach(() => { resetSkills(); clearMcpHistory(); });

test('内置技能覆盖电路、仿真、诊断、模型和 MCP，且默认动作均在白名单', () => {
  assert.ok(BUILTIN_SKILLS.length >= 10);
  for (const skill of BUILTIN_SKILLS) {
    assert.equal(normalizeSkill(skill).action, skill.action);
    assert.equal(skill.builtin, true);
  }
  assert.ok(favoriteSkills.value.length >= 5);
});

test('未知动作、图标和超长文本被规范化，非法技能被拒绝', () => {
  const clean = normalizeSkill({ name: '  x  ', action: 'shell.exec', icon: 'evil', prompt: 'y'.repeat(5000), favorite: 'yes' });
  assert.equal(clean.action, 'none');
  assert.equal(clean.icon, 'spark');
  assert.equal(clean.prompt.length, 4000);
  assert.equal(clean.favorite, false);
  assert.equal(normalizeSkill(null), null);
  assert.equal(normalizeSkill({ name: '   ' }), null);
});

test('新建、编辑、复制、收藏、排序、停用和删除遵守内置身份', () => {
  const created = upsertSkill(custom());
  assert.equal(created.builtin, false);
  assert.ok(skills.value.some(s => s.id === created.id));
  const saved = upsertSkill({ ...created, name: 'Renamed', builtin: true });
  assert.equal(saved.name, 'Renamed');
  assert.equal(saved.builtin, false);
  toggleFavorite(created.id);
  assert.ok(favoriteSkills.value.some(s => s.id === created.id));
  moveSkill(created.id, -1);
  assert.ok(skills.value.find(s => s.id === created.id));
  const copy = duplicateSkill(created.id);
  assert.ok(copy && copy.id !== created.id && !copy.builtin);
  deleteSkill(BUILTIN_SKILLS[0].id);
  assert.ok(skills.value.some(s => s.id === BUILTIN_SKILLS[0].id));
  deleteSkill(created.id);
  assert.equal(skills.value.some(s => s.id === created.id), false);
});

test('导入只接受技能包字段，重复 ID 不覆盖，替换模式保留内置项', () => {
  const before = skills.value.length;
  const pkg = { format: 'betterspice.ai-skills', version: 1, skills: [custom({ id: BUILTIN_SKILLS[0].id, builtin: true, action: 'sim.op' }), null, { name: 'Second', id: 'second' }] };
  const result = importSkills(JSON.stringify(pkg), 'merge');
  assert.deepEqual(result, { added: 2, skipped: 1 });
  assert.equal(skills.value.length, before + 2);
  assert.equal(skills.value.find(s => s.id === BUILTIN_SKILLS[0].id).name, BUILTIN_SKILLS[0].name);
  assert.equal(skills.value.filter(s => s.name === 'Custom skill').length, 1);
  assert.equal(skills.value.find(s => s.name === 'Second').builtin, false);
  assert.throws(() => importSkills('{bad', 'merge'));
  assert.throws(() => importSkills('{"format":"other","skills":[]}', 'merge'), /not a valid BetterSPICE AI skill package/);
  const replace = importSkills(JSON.stringify({ format: 'betterspice.ai-skills', skills: [{ name: 'Only custom' }] }), 'replace');
  assert.equal(replace.added, 1);
  assert.equal(skills.value.filter(s => s.builtin).length, BUILTIN_SKILLS.length);
  assert.equal(skills.value.filter(s => !s.builtin).length, 1);
});

test('导出再导入保留白名单数据，且不会携带可执行代码字段', () => {
  const created = upsertSkill(custom({ extra: 'ignored', command: 'rm -rf /' }));
  const data = JSON.parse(exportSkills());
  assert.equal(data.format, 'betterspice.ai-skills');
  const raw = data.skills.find(s => s.id === created.id);
  assert.equal(raw.command, undefined);
  const result = importSkills(exportSkills(), 'merge');
  assert.ok(result.added >= 1);
  assert.ok(skills.value.filter(s => s.name === 'Custom skill').length >= 2);
});

test('会话新建追加到右侧，关闭当前标签优先选择右邻，其他编辑保持可用', () => {
  const first = activeChat.value;
  const beforeIds = chatSessions.value.map(s => s.id);
  const secondId = createChat();
  assert.equal(activeChatId.value, secondId);
  assert.deepEqual(chatSessions.value.map(s => s.id), [...beforeIds, secondId], '新标签必须追加到末尾而不是插入最左侧');
  const user = appendChatMessage(secondId, { role: 'user', content: 'hello' });
  assert.ok(user.id);
  const assistant = appendChatMessage(secondId, { role: 'assistant', content: '' });
  updateChatMessage(secondId, assistant.id, 'answer');
  const current = chatSessions.value.find(s => s.id === secondId);
  assert.equal(current.messages.length, 2);
  assert.equal(current.messages[1].content, 'answer');
  renameChat(secondId, '  renamed  ');
  assert.equal(chatSessions.value.find(s => s.id === secondId).title, 'renamed');
  clearChat(secondId);
  assert.equal(chatSessions.value.find(s => s.id === secondId).messages.length, 0);
  const thirdId = createChat();
  activeChatId.value = secondId;
  closeChat(secondId);
  assert.equal(activeChatId.value, thirdId, '关闭中间标签后应激活其右侧相邻标签');
  closeChat(thirdId);
  assert.ok(activeChat.value);
  closeChat(activeChatId.value);
  assert.ok(chatSessions.value.length >= 1);
  assert.ok(activeChat.value);
  assert.ok(first.id);
});

test('聊天请求保留系统规则和最近上下文，API Key 只在 Authorization', () => {
  const settings = { enabled: true, baseUrl: 'https://llm.example/v1', model: 'm1', apiKey: 'very-secret', instructions: 'Be brief' };
  const history = [{ role: 'user', content: 'Explain R1' }];
  const body = buildChatRequest(settings, history, 'PARTS {}');
  assert.equal(body.model, 'm1');
  assert.equal(body.stream, false);
  const text = JSON.stringify(body);
  assert.ok(text.includes('PARTS {}'));
  assert.ok(text.includes('Be brief'));
  assert.equal(text.includes('very-secret'), false);
  const messages = buildChatMessages(history, undefined, 'x');
  assert.equal(messages[0].role, 'system');
  assert.equal(messages.at(-1).content, 'Explain R1');
});

test('成功聊天读取 choices 文本，重定向和错误响应被拒绝', async () => {
  const settings = { enabled: true, baseUrl: 'https://llm.example/v1', model: 'm1', apiKey: 'secret' };
  let seen;
  const result = await requestAiChat(settings, [{ role: 'user', content: 'hello' }], 'circuit', async (url, init) => {
    seen = { url, init };
    return jsonResponse(' reply ');
  });
  assert.equal(result.content, 'reply');
  const echoed = await requestAiChat(settings, [{ role: 'user', content: 'hello' }], undefined, async () => jsonResponse(`key=${settings.apiKey}`));
  assert.equal(echoed.content, 'key=[redacted]', '成功回复回显当前密钥时也必须脱敏，避免进入会话持久化');
  assert.equal(seen.url, 'https://llm.example/v1/chat/completions');
  assert.equal(seen.init.headers.Authorization, 'Bearer secret');
  await assert.rejects(() => requestAiChat(settings, [{ role: 'user', content: 'hi' }], undefined, async () => new Response(null, { status: 302 })), /redirect/);
  await assert.rejects(() => requestAiChat(settings, [{ role: 'user', content: 'hi' }], undefined, async () => jsonResponse('x', 500)), /HTTP 500/);
  await assert.rejects(
    () => requestAiChat(settings, [{ role: 'user', content: 'hi' }], undefined, async () => new Response(JSON.stringify({ error: { message: `bad key secret at ${'x'.repeat(400)}` } }), { status: 401 })),
    e => /HTTP 401/.test(e.message) && /bad key/.test(e.message) && !e.message.includes('secret') && e.message.length < 450,
    '上游错误应显示有限详情并过滤当前密钥',
  );
  await assert.rejects(() => requestAiChat({ ...settings, enabled: false }, [{ role: 'user', content: 'hi' }], undefined, async () => { throw new Error('must not fetch'); }), /disabled/);
});

test('回复与上下文上限有安全默认值、范围校验和界面入口，聊天不隐藏放大请求', () => {
  const base = aiSettingsModule.aiPrefsSnapshot();
  assert.equal(base.maxResponseTokens, 4096);
  assert.equal(base.contextWindowInput, 128000);
  assert.equal(base.toolCallRounds, 50);
  assert.equal(base.reasoningEffort, 'default');
  assert.equal(base.toolPermissions.enabled, false);
  assert.deepEqual(aiSettingsModule.validateAiPrefs(base), []);
  assert.ok(aiSettingsModule.validateAiPrefs({ ...base, maxResponseTokens: 16 }).length > 0);
  assert.ok(aiSettingsModule.validateAiPrefs({ ...base, maxResponseTokens: 131073 }).length > 0);
  assert.ok(aiSettingsModule.validateAiPrefs({ ...base, maxResponseTokens: 1024.5 }).length > 0);
  assert.ok(aiSettingsModule.validateAiPrefs({ ...base, contextWindowInput: 999 }).length > 0);
  assert.ok(aiSettingsModule.validateAiPrefs({ ...base, toolCallRounds: 0 }).length > 0);
  assert.ok(aiSettingsModule.validateAiPrefs({ ...base, temperature: 3 }).length > 0);
  assert.ok(aiSettingsModule.validateAiPrefs({ ...base, topK: 1.5 }).length > 0);
  assert.ok(aiSettingsModule.validateAiPrefs({ ...base, toolPermissions: { ...base.toolPermissions, files: 'auto' } }).length > 0, '文件读取不允许静默自动执行');
  assert.equal(buildChatRequest({ enabled: true, baseUrl: 'https://llm.example/v1', model: 'm', apiKey: '' }, [{ role: 'user', content: 'hi' }], undefined, 2048).max_tokens, 2048);
  const dialog = readFileSync(new URL('../src/panels/model-assistant/AiServiceSettingsDialog.tsx', import.meta.url), 'utf8');
  assert.match(dialog, /Response token limit/);
  assert.match(dialog, /normalizedDraft\(\)/);
  assert.match(dialog, /Context window \(tokens\)/);
  assert.match(dialog, /Reasoning mode/);
  assert.match(dialog, /Tool permissions/);
  const workspace = readFileSync(new URL('../src/agent/AiChatWorkspace.tsx', import.meta.url), 'utf8');
  assert.match(workspace, /currentChatConfig\(\)/);
  assert.match(workspace, /message\.truncated/);
  assert.match(workspace, /runToolLoop/);
  assert.match(workspace, /confirmRequest/);
  assert.match(workspace, /usage\.prompt/);
});

test('Markdown 只生成受限节点，不使用 HTML 注入；用户标题与气泡左边界一致', () => {
  const markdown = readFileSync(new URL('../src/agent/MarkdownText.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(markdown, /dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\s*\(|new Function/);
  assert.match(markdown, /target="_blank"/);
  assert.match(markdown, /rel="noreferrer noopener nofollow"/);
  assert.ok(markdown.includes('https:\\/\\/'), '链接协议白名单仅允许 HTTPS');
  const css = readFileSync(new URL('../src/agent/ai-chat.css', import.meta.url), 'utf8');
  assert.match(css, /\.ai-message\.ai-msg-user \.ai-message-author[^}]*margin-left: calc\(8% \+ 13px\)/);
});

test('AI Key 设置始终使用密码框，不提供显示原文或回填已存密钥的路径', () => {
  const source = readFileSync(new URL('../src/panels/model-assistant/AiServiceSettingsDialog.tsx', import.meta.url), 'utf8');
  assert.match(source, /type="password"/);
  assert.match(source, /autoComplete="new-password"/);
  assert.doesNotMatch(source, /showKey|setShowKey/);
  assert.doesNotMatch(source, /type="text"[^>]*value=\{apiKey\}|value=\{apiKey\}[^>]*type="text"/);
  assert.doesNotMatch(source, /value=\{[^}]*aiService\.apiKey/);
  assert.match(source, /saveAiService\(\{ prefs: next, apiKey \}\)[\s\S]*?setApiKey\(''\)/, '保存成功后必须清空设置表单中的密钥草稿');
});

test('空电路的工作点和瞬态技能只提示放置元件，不启动仿真', async () => {
  const previous = circuitState.doc.value;
  circuitState.doc.value = { ...previous, parts: [], wires: [], labels: [], probes: [] };
  try {
    for (const action of ['sim.op', 'sim.tran']) {
      const skill = normalizeSkill({ name: action, action, prompt: '' });
      const outcome = await skillActionsModule.runSkillAction(skill);
      assert.match(outcome.text, /empty|Place and connect parts/);
    }
  } finally {
    circuitState.doc.value = previous;
  }
});

test('连接测试使用最小请求并验证模型回复，失败和取消不会伪装为成功', async () => {
  const settings = { enabled: false, baseUrl: 'https://llm.example/v1', model: 'm1', apiKey: 'very-secret', instructions: 'PRIVATE INSTRUCTIONS' };
  let seen;
  const result = await testAiConnection(settings, async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({ model: 'm1-actual', choices: [{ message: { content: 'OK' } }] }), { status: 200 });
  }, undefined, 2048);
  assert.equal(result.content, 'OK');
  assert.equal(result.model, 'm1-actual');
  assert.equal(seen.url, 'https://llm.example/v1/chat/completions');
  assert.equal(seen.init.headers.Authorization, 'Bearer very-secret');
  const body = JSON.parse(seen.init.body);
  assert.equal(body.max_tokens, 2048);
  assert.equal(body.stream, false);
  assert.equal(body.model, 'm1');
  assert.equal(body.messages.length, 2, '只含固定系统规则和测试消息，不发送历史或电路上下文');
  assert.equal(body.messages.some(m => m.content.includes('PRIVATE INSTRUCTIONS')), false);
  assert.equal(seen.init.body.includes('very-secret'), false);

  await assert.rejects(() => testAiConnection(settings, async () => jsonResponse('x', 401)), /HTTP 401/);
  await assert.rejects(() => testAiConnection(settings, async () => new Response('not-json', { status: 200 })), /JSON/);

  let attempts = 0;
  await assert.rejects(() => testAiConnection(settings, async () => {
    attempts++;
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { reasoning_content: 'thinking' } }] }), { status: 200 });
  }, undefined, 2048), /token limit/);
  assert.equal(attempts, 1, '输出上限耗尽时不得隐藏地自动放大或重试');

  const truncated = await requestAiChat({ ...settings, enabled: true }, [{ role: 'user', content: 'hi' }], undefined, async () =>
    new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: 'partial answer' } }] }), { status: 200 }));
  assert.equal(truncated.content, 'partial answer');
  assert.equal(truncated.truncated, true);
  const controller = new AbortController();
  const pending = testAiConnection(settings, async (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  }), controller.signal);
  controller.abort();
  await assert.rejects(pending, /cancelled/);
});

test('从 AI 工作区临时打开的向导和助手关闭后返回，普通对话框仍直接关闭', () => {
  const { dialog, aiChatReturn, openDialog, closeDialog } = uiModule;
  aiChatReturn.value = false;
  openDialog('aiChat');
  closeDialog();
  assert.equal(dialog.value, null);
  openDialog('wizard');
  aiChatReturn.value = true;
  closeDialog();
  assert.equal(dialog.value, 'aiChat');
  assert.equal(aiChatReturn.value, false);
  closeDialog();
  assert.equal(dialog.value, null);
  openDialog('assistant');
  aiChatReturn.value = false;
  closeDialog();
  assert.equal(dialog.value, null);
});

test('MCP 历史脱敏令牌并限制大 payload，完成后记录状态和耗时', () => {
  const id = beginMcpInteraction({ method: 'get_circuit', author: 'ai:test', params: { token: 'abc', authorization: 'Bearer x', parts: [{ id: 'R1' }], doc: { huge: 'x'.repeat(2000) } } });
  finishMcpInteraction(id, false, { message: 'failed', api_key: 'hidden' }, 12.4);
  const entry = mcpHistory.value.find(e => e.id === id);
  assert.equal(entry.status, 'error');
  assert.equal(entry.ms, 12);
  assert.ok(entry.params.includes('[REDACTED]'));
  assert.equal(entry.params.includes('abc'), false);
  assert.equal(entry.error.includes('hidden'), false);
  clearMcpHistory();
  assert.equal(mcpHistory.value.length, 0);
});
