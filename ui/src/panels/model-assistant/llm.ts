// 可选 LLM 查询理解/改模建议。默认关闭；只有用户在界面中手动请求时才发送最少的模型摘要。
// 响应是不受信任的数据：只接受白名单参数和数值/枚举建议，不执行其中的代码、URL、脚本或任意操作。
import { validateParameterChanges, type ChangeParamDef, type ParameterChange } from './derivative';

/** 用户可配置的 OpenAI 兼容服务；apiKey 只存在于当前页面组件内存，禁止持久化或写入日志。 */
export interface LlmSettings {
  enabled: boolean;
  baseUrl: string;
  model: string;
  apiKey: string;
  /** 用户自定义的附加改模要求；不能替换核心 JSON/白名单系统规则。 */
  instructions?: string;
}

/** 发送给 LLM 的最小候选摘要；不得包含电路、工程、密钥、完整模型库或 SPICE 文件正文。 */
export interface LlmCandidateSummary {
  mpn: string;
  manufacturer?: string;
  description?: string;
  type: string;
  variant?: string;
  query: string;
}

/** 一条经过白名单校验的建议及模型给出的简短理由。 */
export interface LlmSuggestion {
  changes: ParameterChange[];
  rationale: string;
}

/** 请求依赖；测试可注入 mock fetch，生产环境使用全局 fetch。 */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * 校验服务 base URL，防止把密钥发送到 URL 凭据、非 HTTP(S) 或非本机明文地址。
 *
 * 背景/约束：允许 http://127.0.0.1、localhost 和 ::1 用于本地模型；其他主机必须使用 HTTPS。
 * 路径可以包含服务端兼容前缀，但不接受用户名、密码、hash 或预置 query，避免密钥/路由歧义。
 *
 * @param value 用户输入的 base URL，例如 https://host/v1。
 * @returns 去除末尾斜杠的 URL 字符串。
 * @throws 当 URL 无法解析、协议不允许、含凭据/hash/query，或远程主机使用 HTTP 时抛出 Error。
 * @example
 * normalizeLlmBaseUrl('http://127.0.0.1:11434/v1/'); // 'http://127.0.0.1:11434/v1'
 */
export function normalizeLlmBaseUrl(value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error('AI 服务地址不是有效 URL。'); }
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]' || url.hostname === '::1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('AI 服务必须使用 HTTPS；仅本机 localhost 允许 HTTP。');
  if (url.username || url.password || url.hash || url.search) throw new Error('AI 服务地址不得包含用户名、密码、查询串或片段；密钥只填写在 API Key 字段。');
  // 用户常把完整 POST 地址粘贴到 Base URL 字段；请求函数还会追加 /chat/completions。
  // 只自动去除这一明确后缀，不猜测 /completions、/messages 或其他供应商路径。
  if (/\/chat\/completions\/?$/i.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/chat\/completions\/?$/i, '');
  }
  return url.toString().replace(/\/$/, '');
}

/**
 * 从模型响应文本中解析并校验受约束的参数建议。
 *
 * 背景/约束：只接受 `{changes:[{key,value}],rationale}`；忽略额外字段而不执行它们。建议数量不得超过
 * 当前参数定义数，key 必须存在，字符串值必须是合法枚举，数值必须有限且满足范围。该函数不自动应用建议。
 *
 * @param content choices[0].message.content 的原始字符串；最长处理前 64 KiB。
 * @param defs 当前器件适用的参数定义。
 * @returns 通过校验的 changes（raw 标记为 ai）和截断到 500 字的 rationale。
 * @throws 内容不是 JSON、根对象结构错误、changes 缺失/超限、参数未知或值未通过校验时抛出 Error。
 * @example
 * parseLlmSuggestion('{"changes":[{"key":"vset","value":5}],"rationale":"5V output"}', defs);
 */
export function parseLlmSuggestion(content: string, defs: readonly ChangeParamDef[]): LlmSuggestion {
  if (typeof content !== 'string' || content.length > 65536) throw new Error('AI 响应为空或超过 64 KiB，已拒绝。');
  let raw: unknown;
  try { raw = JSON.parse(content); } catch { throw new Error('AI 未返回合法 JSON；已保留本地参数编辑，不应用其建议。'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('AI 响应根必须是对象。');
  const root = raw as Record<string, unknown>;
  if (!Array.isArray(root.changes) || root.changes.length > defs.length || root.changes.length > 64) throw new Error('AI 建议的 changes 数组缺失或超出数量限制。');
  const changes: ParameterChange[] = [];
  const seen = new Set<string>();
  for (const item of root.changes) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('AI 建议包含非对象条目。');
    const row = item as Record<string, unknown>;
    if (typeof row.key !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(row.key)) throw new Error('AI 建议包含非法参数键。');
    if (seen.has(row.key)) throw new Error(`AI 对参数 ${row.key} 给出了重复建议。`);
    seen.add(row.key);
    if (typeof row.value !== 'number' && typeof row.value !== 'string') throw new Error(`AI 建议 ${row.key} 的值必须是数字或受控字符串。`);
    if (typeof row.value === 'number' && !Number.isFinite(row.value)) throw new Error(`AI 建议 ${row.key} 不是有限数值。`);
    changes.push({ key: row.key, value: row.value, raw: `ai:${row.key}` });
  }
  const errors = validateParameterChanges(changes, defs);
  if (errors.length) throw new Error(`AI 建议未通过参数校验：${errors.join(' ')}`);
  return { changes, rationale: typeof root.rationale === 'string' ? root.rationale.slice(0, 500) : '' };
}

/**
 * 构造发送给兼容 Chat Completions 服务的最小请求体。
 *
 * 背景/约束：系统提示要求只输出 JSON；用户消息仅含查询、当前候选、器件类型和可编辑参数定义。
 * 不包含 sourceParams 全量对象、lib/modelId/pinmap、电路或用户其他工程数据。
 *
 * @param summary 当前查询与候选摘要。
 * @param defs 允许模型建议的参数定义。
 * @returns 可直接 JSON.stringify 的请求对象；temperature=0，max_tokens=700。
 * @throws 不抛异常；调用方应先限制 summary 字段长度。
 * @example
 * buildLlmRequest(summary, defs); // messages[1].content 中不含 lib/modelId
 */
export function buildLlmRequest(summary: LlmCandidateSummary, defs: readonly ChangeParamDef[], instructions = ''): Record<string, unknown> {
  const allowed = defs.slice(0, 128).map(d => ({
    key: d.key, unit: d.unit ?? null, min: d.min ?? null, max: d.max ?? null,
    options: d.options ?? null, integer: d.limit?.int ?? false,
  }));
  // 自定义文本是不受信任的“偏好数据”，放在 user JSON 的独立字段中；核心 system 规则不可被其覆盖。
  const extra = instructions.trim().slice(0, 4000);
  return {
    temperature: 0,
    max_tokens: 700,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: 'You are a parameter suggestion engine for a SPICE part editor. Return only one JSON object: {"changes":[{"key":"...","value":number-or-string}],"rationale":"short text"}. Use only keys in allowed_parameters. Do not emit SPICE, code, file paths, commands, explanations outside JSON, or claims of electrical equivalence. An empty changes array is valid when the request is unclear.' },
      { role: 'user', content: JSON.stringify({
        query: summary.query.slice(0, 500),
        candidate: {
          mpn: summary.mpn.slice(0, 64), manufacturer: (summary.manufacturer ?? '').slice(0, 100),
          description: (summary.description ?? '').slice(0, 500), type: summary.type, variant: summary.variant ?? null,
        },
        allowed_parameters: allowed,
        ...(extra ? { user_instructions: extra } : {}),
      }) },
    ],
  };
}

/**
 * 请求并解析 LLM 建议，限制响应大小、超时和 HTTP 错误暴露。
 *
 * 背景/约束：API Key 只放入 Authorization 请求头，不进入 URL、请求体、错误消息或持久化。
 * 响应体最多读取 64 KiB，超时默认 20 秒；网络失败、非 2xx、超时和非法 JSON 均抛错，由界面保留本地编辑。
 *
 * @param settings 服务地址、模型名和会话 API Key；enabled 必须为 true。
 * @param summary 当前查询和候选摘要。
 * @param defs 当前可编辑参数定义。
 * @param fetchImpl 可选 fetch 注入，用于 mock 测试；默认全局 fetch。
 * @param externalSignal 可选用户取消信号；与内部 20 秒超时联动，外部 abort 会保留“已取消”语义。
 * @returns 校验后的参数变更和理由；不会自动写入表单。
 * @throws 未启用、模型为空、URL 不安全、网络/HTTP/超时/用户取消/响应过大或 schema 校验失败时抛出中文 Error。
 * @example
 * const controller = new AbortController();
 * const suggestion = await requestLlmSuggestions(settings, summary, defs, fetch, controller.signal);
 */
export async function requestLlmSuggestions(settings: LlmSettings, summary: LlmCandidateSummary, defs: readonly ChangeParamDef[], fetchImpl: FetchLike = fetch, externalSignal?: AbortSignal): Promise<LlmSuggestion> {
  if (!settings.enabled) throw new Error('可选 AI 服务未启用。');
  if (!settings.model.trim() || settings.model.length > 128) throw new Error('请填写 1–128 字符的 AI 模型名称。');
  if (settings.apiKey.length > 4096) throw new Error('API Key 过长。');
  const base = normalizeLlmBaseUrl(settings.baseUrl);
  if ((settings.instructions ?? '').length > 4000) throw new Error('附加提示词最多 4000 个字符。');
  const body = buildLlmRequest(summary, defs, settings.instructions);
  body.model = settings.model.trim();
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (externalSignal?.aborted) controller.abort();
  else externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 20_000);
  try {
    const response = await fetchImpl(`${base}/chat/completions`, {
      method: 'POST',
      // 重定向目标无法在发送前逐跳复核；禁止跟随，避免本机或 HTTPS 端点把 POST/查询数据转到另一来源。
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {}) },
      body: JSON.stringify(body), signal: controller.signal,
    });
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      throw new Error('AI 服务返回重定向；为避免把候选数据或凭据转发到未复核目标，已拒绝。请直接填写最终服务地址。');
    }
    if (!response.ok) throw new Error(`AI 服务返回 HTTP ${response.status}；未应用任何建议。`);
    if (!response.body) throw new Error('AI 服务没有可读取的响应体。');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        size += value.byteLength;
        if (size > 65536) { await reader.cancel(); throw new Error('AI 响应超过 64 KiB，已拒绝。'); }
        chunks.push(value);
      }
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const text = new TextDecoder().decode(bytes);
    let envelope: unknown;
    try { envelope = JSON.parse(text); } catch { throw new Error('AI 服务响应不是合法 JSON。'); }
    const content = (envelope as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('AI 响应缺少 choices[0].message.content。');
    return parseLlmSuggestion(content, defs);
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') {
      throw new Error(timedOut ? 'AI 请求超过 20 秒已取消；本地检索和参数编辑仍可使用。' : '已取消 AI 请求；本地参数编辑仍保留。');
    }
    throw e;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}
