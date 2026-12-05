/**
 * OpenAI 兼容 Chat Completions 翻译客户端。
 *
 * 背景：Task8 不绑定供应商，endpoint/model 只来自 CLI 或环境变量；API key 只允许从
 * BETTERSPICE_TRANSLATE_API_KEY 读取。错误消息不回显响应正文，避免密钥或敏感原文进入日志。
 */

/**
 * 规范化并脱敏 OpenAI 兼容 endpoint。
 *
 * 用途：得到可用于缓存键的非秘密 endpoint 标识，并生成实际请求 URL。
 * 背景：去除 query/hash/userinfo，因为它们可能携带令牌；仅允许 http/https，避免意外协议。
 * 参数：endpoint，CLI --endpoint 或 BETTERSPICE_TRANSLATE_ENDPOINT 的完整 URL。
 * @param {*} endpoint 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：{endpointId,chatCompletionsUrl}；endpointId 不含末尾斜杠、用户信息、查询串或片段。
 * 异常：endpoint 为空、URL 无法解析、协议不是 http(s) 或含用户名/密码时抛出 Error。
 * 示例：normalizeEndpoint('https://api.example.com/v1/') 返回 /v1 结尾的安全标识和 /chat/completions 请求地址。
 */
export function normalizeEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.trim() === '') {
    throw new Error('缺少 endpoint：请使用 --endpoint 或 BETTERSPICE_TRANSLATE_ENDPOINT');
  }
  let parsed;
  try {
    parsed = new URL(endpoint.trim());
  } catch (error) {
    throw new Error(`endpoint 不是合法 URL：${error.message}`, { cause: error });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('endpoint 只允许 http/https');
  }
  if (parsed.username || parsed.password) throw new Error('endpoint 不允许包含用户信息或密钥，请仅使用 BETTERSPICE_TRANSLATE_API_KEY');
  parsed.username = '';
  parsed.password = '';
  parsed.search = '';
  parsed.hash = '';
  const endpointId = parsed.toString().replace(/\/$/, '');
  const chat = new URL(endpointId);
  if (!/\/chat\/completions$/i.test(chat.pathname)) {
    chat.pathname = `${chat.pathname.replace(/\/$/, '')}/chat/completions`;
  }
  return { endpointId, chatCompletionsUrl: chat.toString() };
}

/** OpenAI 兼容翻译器。 */
export class OpenAICompatibleTranslator {
  /**
   * 创建翻译客户端。
   *
   * 用途：封装 endpoint/model、超时和可注入 fetch，便于离线测试。
   * 背景：构造函数不读取 API key、不发网络请求；密钥只在 translate() 内从指定环境变量读取。
   * 参数：options.endpoint 为必填 URL；model 为必填非秘密模型名；timeoutMs 默认 60000；fetchImpl 可选，默认全局 fetch；env 可选，默认 process.env，测试可注入临时环境对象。
   * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：新的 OpenAICompatibleTranslator 实例。
   * 异常：endpoint/model 缺失或 timeoutMs 非正数时抛出 Error。
   * 示例：const translator = new OpenAICompatibleTranslator({ endpoint:'https://host/v1', model:'demo' })。
   */
  constructor(options) {
    if (!options?.model) throw new Error('缺少 model：请使用 --model 或 BETTERSPICE_TRANSLATE_MODEL');
    const normalized = normalizeEndpoint(options.endpoint);
    this.model = String(options.model);
    this.endpointId = normalized.endpointId;
    this.chatCompletionsUrl = normalized.chatCompletionsUrl;
    this.timeoutMs = options.timeoutMs ?? 60000;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) throw new Error('timeoutMs 必须为正数');
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.env = options.env || process.env;
    if (typeof this.fetchImpl !== 'function') throw new Error('当前 Node 没有可用 fetch，请使用 Node 26 或注入 fetchImpl');
  }

  /**
   * 发送一批已掩码文本并解析翻译 JSON。
   *
   * 用途：实际执行一次 HTTP Chat Completions 请求；不负责重试和结构恢复。
   * 背景：会访问外部服务，调用方必须已取得 --send、--allow-external-text 和费用确认。Authorization 仅在内存请求头中使用。
   * 参数：texts，string[]，已掩码文本；context 含 targetLang、kind、attempt，attempt 从 1 开始，仅用于错误上下文。
   * @param {*} texts 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} context 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<string[]>，模型返回的 protectedTranslation 字符串数组，长度和顺序与 texts 相同。
   * 异常：缺少 API key、超时、网络失败、HTTP 错误、响应 JSON 非法、content 不是约定 JSON 或 translations 数量不符时抛出带 code/retryable 的 Error；不回显 key 或响应正文。
   * 示例：const output = await translator.translate(['Negative'], { targetLang:'zh-CN', kind:'model-description', attempt:1 })。
   */
  async translate(texts, context) {
    const apiKey = this.env.BETTERSPICE_TRANSLATE_API_KEY;
    if (!apiKey) throw Object.assign(new Error('缺少 BETTERSPICE_TRANSLATE_API_KEY 环境变量'), { code: 'MISSING_API_KEY', retryable: false });
    const response = await this.fetchImpl(this.chatCompletionsUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'Return only valid JSON. Preserve all placeholders and Markdown structure exactly.' },
          { role: 'user', content: buildUserPrompt(texts, context) },
        ],
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
      throw Object.assign(
        new Error(`翻译 HTTP 状态 ${response.status} ${response.statusText || ''}`.trim()),
        { code: `HTTP_${response.status}`, retryable },
      );
    }
    let envelope;
    try {
      envelope = await response.json();
    } catch (error) {
      throw Object.assign(new Error('翻译响应不是合法 JSON'), { code: 'INVALID_RESPONSE_JSON', retryable: true, cause: error });
    }
    const content = envelope?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw Object.assign(new Error('翻译响应缺少 choices[0].message.content'), { code: 'INVALID_RESPONSE_SCHEMA', retryable: true });
    }
    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch (error) {
      throw Object.assign(new Error('模型 content 不是合法 JSON'), { code: 'INVALID_TRANSLATION_JSON', retryable: true, cause: error });
    }
    let validTranslations = parsed && Array.isArray(parsed.translations) && parsed.translations.length === texts.length;
    if (validTranslations) {
      for (const value of parsed.translations) {
        if (typeof value !== 'string') validTranslations = false;
      }
    }
    if (!validTranslations) {
      throw Object.assign(
        new Error(`translations 必须是与输入 ${texts.length} 项等长的字符串数组`),
        { code: 'INVALID_TRANSLATION_SCHEMA', retryable: true },
      );
    }
    return parsed.translations;
  }
}

/**
 * 构造批量翻译用户提示词。
 *
 * 用途：复用 protect.buildTranslationPrompt 的格式要求，同时避免客户端与提示词实现循环依赖。
 * 背景：只包含已掩码文本和语言/种类，不包含 API key；会作为外部请求内容发送。
 * 参数：texts，已掩码字符串数组；context 含 targetLang/kind。
 * @param {*} texts 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} context 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：string，要求模型仅返回 {"translations":[...]} 的完整提示词。
 * 异常：texts 为空或含非字符串时抛出 TypeError。
 * 示例：buildUserPrompt(['Negative'], {targetLang:'zh-CN',kind:'model-description'})。
 */
function buildUserPrompt(texts, context) {
  if (!Array.isArray(texts) || texts.length === 0) throw new TypeError('buildUserPrompt 需要非空字符串数组');
  for (const text of texts) {
    if (typeof text !== 'string') throw new TypeError('buildUserPrompt 的 texts 必须全部是字符串');
  }
  return [
    `Translate every text to ${context.targetLang}.`,
    'Preserve every @@BS...@@ placeholder exactly, including count and order.',
    'Do not alter code, SPICE directives, URLs, HTML tags, Markdown targets, headings, tables, list markers, or structural punctuation.',
    'Return only {"translations":["..."]} with exactly one string per input item in the same order; no Markdown fences.',
    `INPUT_JSON: ${JSON.stringify({ kind: context.kind, texts })}`,
  ].join('\n');
}
