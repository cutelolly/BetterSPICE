#!/usr/bin/env node
/**
 * 模拟 BetterSPICE AI 工作区的完整请求循环：
 * 用户消息 → 本地/上游模型 → tool_calls → 控制 API 执行 → 回填 tool 结果 → 最终答复。
 * 仅用于验证转接服务与真实窗口的工具链路，不经过界面点击。
 *
 * 用法：node tools/local-ai-relay/test-chat.mjs [--base http://127.0.0.1:47990/v1] [--scenario 555|wien|triangle]
 */
import { AppClient, readAgentToken, SCENARIOS, analyzeWaveform } from './scenarios.mjs';

function readCliOption(name, fallback = '') {
  const optionIndex = process.argv.indexOf(`--${name}`);
  return optionIndex >= 0 && process.argv[optionIndex + 1] ? process.argv[optionIndex + 1] : fallback;
}
const apiBase = readCliOption('base', 'http://127.0.0.1:47990/v1').replace(/\/$/, '');
const scenarioId = readCliOption('scenario', '555');
const appPort = Number(readCliOption('app-port', process.env.BSPICE_PORT || '47801'));
const token = readAgentToken();
const userPrompt = {
  '555': '请在 BetterSPICE 中打开并仿真 555 方波发生器，读取输出波形。',
  wien: '请在 BetterSPICE 中打开并仿真文氏桥正弦振荡器，读取输出波形。',
  triangle: '请在 BetterSPICE 中打开并仿真三角波/方波函数发生器，读取两路波形。',
  rc: '请从零画一个 RC 低通滤波器：5V 1kHz 正弦源，1kΩ 电阻和 100nF 电容，做 5ms 瞬态仿真并显示输出波形。',
  divider: '请从零画一个电阻分压器：10V 直流电源，R1 1kΩ、R2 3kΩ，输出接在两只电阻之间，做直流工作点分析。',
  rectifier: '请从零画一个二极管半波整流加两级 RC 滤波的电路：5V 1kHz 正弦源、二极管、R1 1kΩ、C1 100nF、R2 1kΩ、C2 100nF，做 5ms 瞬态仿真并读取 VOUT 波形。',
  pspice: '请打开一个使用 TI 加密模型的二极管整流电路，用 PSpice 联合仿真跑 5ms 瞬态并读取 VOUT 波形。',
}[scenarioId];
if (!userPrompt) { console.error(`未知场景 ${scenarioId}`); process.exit(2); }

const client = new AppClient({ port: appPort, token });
const messages = [
  { role: 'system', content: '你是 BetterSPICE 电路测试助手。' },
  { role: 'user', content: userPrompt },
];
const toolLog = [];
const startedAtMs = Date.now();

try {
  // 从零绘制场景有 13 个工具步骤，上限留出余量以便跑完并生成最终答复。
  for (let round = 0; round < 20; round++) {
    const modelResponse = await fetch(`${apiBase}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local-test' },
      body: JSON.stringify({ model: 'local-wavegen', stream: false, max_tokens: 4096, messages }),
    });
    if (!modelResponse.ok) throw new Error(`模型接口 HTTP ${modelResponse.status}: ${(await modelResponse.text()).slice(0, 300)}`);
    const responsePayload = await modelResponse.json();
    const message = responsePayload.choices?.[0]?.message;
    if (!message) throw new Error('模型响应缺少 choices[0].message');
    messages.push(message);
    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    if (!toolCalls.length) {
      console.log('\n最终答复：\n' + (message.content || ''));
      break;
    }
    for (const toolCall of toolCalls) {
      const toolName = toolCall.function?.name;
      let toolArguments = {};
      try { toolArguments = JSON.parse(toolCall.function?.arguments || '{}'); } catch { /* 保留空参数，由服务端报错。 */ }
      const toolStartedAtMs = Date.now();
      let toolResult;
      let succeeded = true;
      try {
        toolResult = await client.rpc(toolName, toolArguments);
      } catch (error) {
        succeeded = false;
        toolResult = { error: String(error.message || error) };
      }
      const elapsedMs = Date.now() - toolStartedAtMs;
      toolLog.push({ round: round + 1, name: toolName, args: toolArguments, ok: succeeded, ms: elapsedMs });
      console.log(`[工具] ${toolName} ${succeeded ? '成功' : '失败'} ${elapsedMs}ms ${succeeded ? '' : JSON.stringify(toolResult).slice(0, 300)}`);
      messages.push({
        role: 'tool',
        tool_call_id: toolCall.id,
        name: toolName,
        content: JSON.stringify(toolResult).slice(0, 12000),
      });
    }
  }
} finally {
  client.close();
}

console.log('\n工具调用摘要：');
for (const logEntry of toolLog) console.log(JSON.stringify(logEntry));
console.log(`总耗时 ${((Date.now() - startedAtMs) / 1000).toFixed(1)} 秒`);
if (toolLog.some(logEntry => !logEntry.ok)) process.exitCode = 1;
