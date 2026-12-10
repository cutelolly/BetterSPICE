#!/usr/bin/env node
/**
 * BetterSPICE 本地 AI 转接服务。
 *
 * 用途：
 * 1. 对 BetterSPICE 的 AI 对话框提供 OpenAI 兼容的 /v1/chat/completions 接口；
 * 2. 上游既可以是真实 OpenAI 兼容服务（--upstream），也可以是内置的本地测试模型；
 * 3. 本地测试模型通过控制 API 操作正在运行的 BetterSPICE 窗口，完成打开示例、仿真、读取波形；
 * 4. 同时提供 /health 与 /v1/models，便于排查连接问题。
 *
 * 安全约束：
 * - 只监听 127.0.0.1，不接受局域网连接；
 * - 不保存、不打印 API Key 和电路正文；
 * - 转发上游时仅携带 AI 对话请求本身，不额外记录请求体。
 *
 * 用法（PowerShell）：
 *   node tools/local-ai-relay/server.mjs --port 47990 --app-port 47801
 *   node tools/local-ai-relay/server.mjs --upstream https://api.example.com/v1 --upstream-key "..."
 *
 * 参数也可使用环境变量：RELAY_PORT、BSPICE_PORT、BSPICE_AGENT_TOKEN、UPSTREAM_BASE_URL、UPSTREAM_API_KEY。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { buildLocalModelReply, listScenarios } from './scenarios.mjs';

/** 解析命令行 --key value 形式的参数。 */
function readCliOption(name, fallback = '') {
  const optionIndex = process.argv.indexOf(`--${name}`);
  return optionIndex >= 0 && process.argv[optionIndex + 1] ? process.argv[optionIndex + 1] : fallback;
}

const PORT = Number(readCliOption('port', process.env.RELAY_PORT || '47990'));
const HOST = '127.0.0.1';
const APP_PORT = Number(readCliOption('app-port', process.env.BSPICE_PORT || '47801'));
const APP_HOST = readCliOption('app-host', '127.0.0.1');
// 上游地址统一去掉末尾的 /chat/completions，避免与请求路径重复拼接。
const UPSTREAM = readCliOption('upstream', process.env.UPSTREAM_BASE_URL || '').replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
const UPSTREAM_KEY = readCliOption('upstream-key', process.env.UPSTREAM_API_KEY || '');
const UPSTREAM_MODEL = readCliOption('upstream-model', process.env.UPSTREAM_MODEL || '');
const MODEL = readCliOption('model', process.env.RELAY_MODEL || 'local-wavegen');
const TOKEN_FILE = readCliOption('token-file', process.env.BSPICE_AGENT_TOKEN_FILE || '');
const MAX_BODY = 2 * 1024 * 1024;
const startedAt = Date.now();

/** 读取 BetterSPICE 控制 API 令牌；兼容用户目录与旧版 AppData 两个位置。 */
function readAgentToken() {
  if (process.env.BSPICE_AGENT_TOKEN) return process.env.BSPICE_AGENT_TOKEN.trim();
  const candidates = [
    TOKEN_FILE,
    path.join(os.homedir(), '.bspice', 'agent-token'),
    path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'BetterSPICE', 'agent-token'),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      const text = fs.readFileSync(file, 'utf8').trim();
      if (text) return text;
    } catch { /* 文件不存在时尝试下一个位置。 */ }
  }
  return '';
}

const agentToken = readAgentToken();

/** 简易日志：只记录方法、路径、状态与耗时，不记录请求体和密钥。 */
function logLine(level, message) {
  const time = new Date().toISOString();
  console.log(`${time} [${level}] ${message}`);
}

/** 统一 JSON 响应，并允许本机页面跨域访问（桌面 CSP 已限制 connect-src 为本机）。 */
function sendJson(response, status, value) {
  const responseBody = JSON.stringify(value);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(responseBody),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  response.end(responseBody);
}

/** 读取请求体并限制大小，避免异常请求占用内存。 */
function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    let bodySize = 0;
    let exceeded = false;
    const chunks = [];
    request.on('data', chunk => {
      if (exceeded) return;
      bodySize += chunk.length;
      if (bodySize > MAX_BODY) {
        exceeded = true;
        reject(new Error('请求体超过 2 MiB 上限'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (exceeded) return;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('请求体不是有效 JSON')); }
    });
    request.on('error', error => { if (!exceeded) reject(error); });
  });
}

/** 从对话历史中取最后一条用户文本。 */
function lastUserText(messages) {
  for (let messageIndex = (messages?.length || 0) - 1; messageIndex >= 0; messageIndex--) {
    const message = messages[messageIndex];
    if (message?.role !== 'user') continue;
    if (typeof message.content === 'string') return message.content;
    if (Array.isArray(message.content)) return message.content.map(part => part?.text || '').join('\n');
  }
  return '';
}

/**
 * 兼容只支持流式响应的上游：把上游 SSE 聚合成一个 chat.completion。
 * 保留文本增量和 tool_calls 分片，避免 UI 的非流式请求收到 text/event-stream 后解析失败。
 */
async function collectStreamAsJson(upstreamResponse) {
  const reader = upstreamResponse.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let content = '';
  let finishReason = 'stop';
  let responseId = `chatcmpl-relay-${Date.now()}`;
  let responseModel = UPSTREAM_MODEL || MODEL;
  const toolCallsByIndex = new Map();
  while (true) {
    const { done, value: streamChunk } = await reader.read();
    if (done) break;
    buffer += decoder.decode(streamChunk, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let chunk;
      try { chunk = JSON.parse(data); } catch { continue; }
      if (chunk.id) responseId = chunk.id;
      if (chunk.model) responseModel = chunk.model;
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.delta?.content) content += choice.delta.content;
      if (choice.delta?.tool_calls) {
        for (const toolCallDelta of choice.delta.tool_calls) {
          const toolCallIndex = toolCallDelta.index ?? 0;
          if (!toolCallsByIndex.has(toolCallIndex)) {
            toolCallsByIndex.set(toolCallIndex, {
              id: toolCallDelta.id || `call_relay_${toolCallIndex}`,
              type: 'function',
              function: { name: '', arguments: '' },
            });
          }
          const aggregatedToolCall = toolCallsByIndex.get(toolCallIndex);
          if (toolCallDelta.id) aggregatedToolCall.id = toolCallDelta.id;
          if (toolCallDelta.function?.name) aggregatedToolCall.function.name += toolCallDelta.function.name;
          if (toolCallDelta.function?.arguments) aggregatedToolCall.function.arguments += toolCallDelta.function.arguments;
        }
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    }
  }
  const toolCalls = [...toolCallsByIndex.entries()]
    .sort(([leftIndex], [rightIndex]) => leftIndex - rightIndex)
    .map(([, toolCall]) => toolCall);
  return {
    id: responseId,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: responseModel,
    choices: [{ index: 0, message: { role: 'assistant', content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }, finish_reason: finishReason }],
  };
}

/** OpenAI 非流式响应封装；UI 固定发送 stream:false。 */
function chatCompletion(content, model, extra = {}) {
  const created = Math.floor(Date.now() / 1000);
  return {
    id: `chatcmpl-local-${created}`,
    object: 'chat.completion',
    created,
    model,
    choices: [{
      index: 0,
      message: { role: 'assistant', content, ...extra },
      finish_reason: extra.tool_calls?.length ? 'tool_calls' : 'stop',
    }],
    // 本地规则模型没有真实 token 计量，不返回 usage，避免界面显示伪造的 0 用量。
  };
}

const server = http.createServer(async (request, response) => {
  const requestUrl = new URL(request.url || '/', `http://${HOST}:${PORT}`);
  const startedAtMs = Date.now();
  try {
    if (request.method === 'OPTIONS') { response.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    }); return response.end(); }

    if (request.method === 'GET' && (requestUrl.pathname === '/health' || requestUrl.pathname === '/v1/health')) {
      return sendJson(response, 200, {
        ok: true,
        service: 'betterspice-local-ai-relay',
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        mode: UPSTREAM ? 'upstream' : 'local-scenario',
        upstreamConfigured: !!UPSTREAM,
        appEndpoint: `ws://${APP_HOST}:${APP_PORT}`,
        tokenFound: !!agentToken,
        scenarios: listScenarios(),
      });
    }

    if (request.method === 'GET' && (requestUrl.pathname === '/v1/models' || requestUrl.pathname === '/models')) {
      return sendJson(response, 200, {
        object: 'list',
        data: [{ id: MODEL, object: 'model', created: Math.floor(startedAt / 1000), owned_by: 'local' }],
      });
    }

    if (request.method === 'POST' && /\/chat\/completions$/.test(requestUrl.pathname)) {
      const requestBody = await readRequestBody(request);
      // 配置了上游时完整转发请求；Authorization 使用本服务的上游密钥，不依赖 UI 输入的占位密钥。
      if (UPSTREAM) {
        const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
        if (UPSTREAM_KEY) headers.Authorization = `Bearer ${UPSTREAM_KEY}`;
        // UI 使用非流式请求；显式关闭 stream，避免部分中转/模型无视请求而只返回 SSE。
        const upstreamBody = { ...requestBody, stream: false };
        if (UPSTREAM_MODEL) upstreamBody.model = UPSTREAM_MODEL;
        const upstreamResponse = await fetch(`${UPSTREAM}/chat/completions`, {
          method: 'POST', headers, body: JSON.stringify(upstreamBody),
        });
        const contentType = upstreamResponse.headers.get('content-type') || '';
        if (upstreamResponse.ok && contentType.includes('text/event-stream')) {
          const aggregated = await collectStreamAsJson(upstreamResponse);
          sendJson(response, 200, aggregated);
          logLine('info', `upstream stream aggregated ${Date.now() - startedAtMs}ms`);
          return;
        }
        const responseText = await upstreamResponse.text();
        response.writeHead(upstreamResponse.status, {
          'Content-Type': upstreamResponse.headers.get('content-type') || 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        });
        logLine(upstreamResponse.ok ? 'info' : 'warn', `upstream ${upstreamResponse.status} ${Date.now() - startedAtMs}ms`);
        return response.end(responseText);
      }

      // 本地规则模型：返回标准 tool_calls，由 BetterSPICE 的工具循环真正执行打开、仿真和取波形。
      const message = buildLocalModelReply(requestBody.messages || []);
      logLine('info', `chat local ${message.tool_calls?.length ? `tool=${message.tool_calls[0].function.name}` : 'final'} ${Date.now() - startedAtMs}ms`);
      return sendJson(response, 200, chatCompletion(message.content || '', requestBody.model || MODEL, message.tool_calls ? { tool_calls: message.tool_calls } : {}));
    }

    sendJson(response, 404, { error: { message: 'Not found', type: 'invalid_request_error' } });
  } catch (error) {
    logLine('warn', `${request.method} ${requestUrl.pathname} failed: ${error.message}`);
    sendJson(response, 400, { error: { message: error.message, type: 'invalid_request_error' } });
  }
});

server.listen(PORT, HOST, () => {
  logLine('info', `本地 AI 转接已启动：http://${HOST}:${PORT}/v1（模式：${UPSTREAM ? '上游转发' : '本地电路场景'}）`);
  logLine('info', `BetterSPICE 控制 API：ws://${APP_HOST}:${APP_PORT}，令牌${agentToken ? '已读取' : '未找到（可设置 BSPICE_AGENT_TOKEN）'}`);
  logLine('info', `健康检查：http://${HOST}:${PORT}/health`);
});

/** 收到退出信号时关闭监听，避免测试结束后残留进程。 */
function shutdown() { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
