// 向导与模型助手共用的 AI 服务设置。
// 非敏感配置进入普通 bs.prefs；API Key 只进入会话内存，或经桌面原生加密/私有文件保存。
import { computed, effect, signal } from '@preact/signals';
import { rememberPref } from '@/state/ui';
import { isDesktop, tauriInvoke } from '@/agent/desktop';
import { normalizeLlmBaseUrl, type LlmSettings } from './llm';
import { DEFAULT_AI_RESPONSE_TOKENS } from '@/agent/aiChat';
import {
  DEFAULT_TOOL_PERMISSIONS, normalizeToolPermissions, validateToolPermissions, type AiToolPermissions,
} from '@/agent/aiPermissions';
import { locale } from '@/i18n/core';

/** 附加提示词的最大长度；它不能覆盖 llm.ts 中的核心安全指令。 */
export const AI_INSTRUCTIONS_MAX = 4000;

/** 设置页与校验共用的数值范围。输出上限允许到 128k，兼容长上下文模型。 */
export const AI_LIMITS = {
  responseTokens: { min: 64, max: 131072, default: DEFAULT_AI_RESPONSE_TOKENS },
  contextInput: { min: 1000, max: 2000000, default: 128000 },
  toolRounds: { min: 1, max: 1000, default: 50 },
  temperature: { min: 0, max: 2 },
  topP: { min: 0, max: 1 },
  topK: { min: 1, max: 100 },
} as const;

/** 上下文窗口与输出上限的快捷值（token）。 */
export const CONTEXT_INPUT_PRESETS = [128000, 256000, 512000, 1000000] as const;
export const RESPONSE_TOKEN_PRESETS = [4096, 16000, 32000, 128000] as const;

export type ReasoningEffort = 'default' | 'low' | 'medium' | 'high';
export const REASONING_EFFORTS: readonly ReasoningEffort[] = ['default', 'low', 'medium', 'high'];
/**
 * 思考强度菜单文案。使用独立英文原句而非裸键 low/medium/high，
 * 避免与电路里的“低边”“高电平”等同名短语在合并词典时互相覆盖。
 */
export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
  default: 'Default',
  low: 'Low effort',
  medium: 'Medium effort',
  high: 'High effort',
};
export const DEFAULT_AI_INSTRUCTIONS_ZH = '优先保持器件默认行为；只有在用户明确要求时才调整参数，并简要说明取舍。';
export const DEFAULT_AI_INSTRUCTIONS_EN = "Prefer the component's default behavior; adjust parameters only when the user explicitly requests it, and briefly explain the trade-offs.";
/** 旧版本不区分语言的中文默认值，仅用于迁移用户未自定义的偏好。 */
const LEGACY_DEFAULT_AI_INSTRUCTIONS = DEFAULT_AI_INSTRUCTIONS_ZH;

/** 返回当前界面语言对应的默认附加提示词。 */
export function defaultAiInstructions(language = locale.value): string {
  return language === 'zh' ? DEFAULT_AI_INSTRUCTIONS_ZH : DEFAULT_AI_INSTRUCTIONS_EN;
}

export interface AiServicePrefs {
  enabled: boolean;
  baseUrl: string;
  model: string;
  /** 模型展示名称；留空时显示模型 ID。 */
  displayName: string;
  instructions: string;
  /** 单次聊天/技能请求的最大输出 token；由用户明确配置，不做隐藏调整。 */
  maxResponseTokens: number;
  /** 上下文输入窗口（token）：据此裁剪发送的历史，不改变本机会话记录。 */
  contextWindowInput: number;
  /** 一次回答中允许模型连续调用工具的轮数。 */
  toolCallRounds: number;
  /** 该模型是否接受图片输入；仅描述能力，当前聊天只发送文本。 */
  supportsImages: boolean;
  /** 思考强度；default 表示不发送 reasoning_effort，保持服务兼容。 */
  reasoningEffort: ReasoningEffort;
  /** 采样参数；null 表示使用服务或客户端默认，不发送该字段。 */
  temperature: number | null;
  topP: number | null;
  topK: number | null;
  /** AI 可执行的本地工具类别与总开关。 */
  toolPermissions: AiToolPermissions;
  rememberKey: boolean;
}

export interface AiSecretStatus {
  /** 桌面端支持记住密钥；浏览器和旧桌面构建为 false。 */
  persistent: boolean;
  /** 已保存的密钥是否存在；读取状态时不返回密钥正文。 */
  stored: boolean;
  backend: 'dpapi' | 'private-file' | 'session' | 'unavailable';
  message?: string;
}

const prefs = signal<AiServicePrefs>({
  enabled: false,
  baseUrl: '',
  model: '',
  displayName: '',
  instructions: defaultAiInstructions(),
  maxResponseTokens: DEFAULT_AI_RESPONSE_TOKENS,
  contextWindowInput: AI_LIMITS.contextInput.default,
  toolCallRounds: AI_LIMITS.toolRounds.default,
  supportsImages: false,
  reasoningEffort: 'default',
  temperature: null,
  topP: null,
  topK: null,
  toolPermissions: { ...DEFAULT_TOOL_PERMISSIONS },
  rememberKey: false,
});

// 只迁移旧版本明确保存过的非敏感字段；enabled 和 API Key 仍从安全默认值开始。
let legacyMigrated = false;
function migrateLegacyServicePrefs() {
  if (legacyMigrated) return;
  legacyMigrated = true;
  try {
    const all = JSON.parse(localStorage.getItem('bs.prefs') || '{}') as Record<string, unknown>;
    const old = all.modelAssistantLlmService;
    if (!old || typeof old !== 'object') return;
    const v = old as { baseUrl?: unknown; model?: unknown };
    prefs.value = {
      ...prefs.value,
      baseUrl: typeof v.baseUrl === 'string' ? v.baseUrl : '',
      model: typeof v.model === 'string' ? v.model : '',
    };
  } catch {
    // 存储不可用或 JSON 损坏时保留默认值，不影响其他界面。
  }
}
migrateLegacyServicePrefs();

rememberPref('aiService', prefs, value => {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<AiServicePrefs>;
  const intIn = (n: unknown, min: number, max: number) => n === undefined || (Number.isInteger(n) && (n as number) >= min && (n as number) <= max);
  const numOrNull = (n: unknown, min: number, max: number) => n === undefined || n === null || (typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max);
  const valid = (v.enabled === undefined || typeof v.enabled === 'boolean')
    && (v.baseUrl === undefined || typeof v.baseUrl === 'string')
    && (v.model === undefined || typeof v.model === 'string')
    && (v.displayName === undefined || typeof v.displayName === 'string')
    && (v.instructions === undefined || typeof v.instructions === 'string')
    && intIn(v.maxResponseTokens, 64, 131072)
    && intIn(v.contextWindowInput, AI_LIMITS.contextInput.min, AI_LIMITS.contextInput.max)
    && intIn(v.toolCallRounds, AI_LIMITS.toolRounds.min, AI_LIMITS.toolRounds.max)
    && (v.supportsImages === undefined || typeof v.supportsImages === 'boolean')
    && (v.reasoningEffort === undefined || REASONING_EFFORTS.includes(v.reasoningEffort as ReasoningEffort))
    && numOrNull(v.temperature, AI_LIMITS.temperature.min, AI_LIMITS.temperature.max)
    && numOrNull(v.topP, AI_LIMITS.topP.min, AI_LIMITS.topP.max)
    && numOrNull(v.topK, AI_LIMITS.topK.min, AI_LIMITS.topK.max)
    && (v.rememberKey === undefined || typeof v.rememberKey === 'boolean');
  if (valid) {
    // 旧配置缺少新字段时补默认值；toolPermissions 永远规范化，避免损坏的嵌套对象进入运行期。
    if (v.maxResponseTokens === undefined) v.maxResponseTokens = AI_LIMITS.responseTokens.default;
    if (v.displayName === undefined) v.displayName = '';
    if (v.contextWindowInput === undefined) v.contextWindowInput = AI_LIMITS.contextInput.default;
    if (v.toolCallRounds === undefined) v.toolCallRounds = AI_LIMITS.toolRounds.default;
    if (v.supportsImages === undefined) v.supportsImages = false;
    if (v.reasoningEffort === undefined) v.reasoningEffort = 'default';
    if (v.temperature === undefined) v.temperature = null;
    if (v.topP === undefined) v.topP = null;
    if (v.topK === undefined) v.topK = null;
    v.toolPermissions = normalizeToolPermissions(v.toolPermissions);
  }
  if (valid && (v.instructions === LEGACY_DEFAULT_AI_INSTRUCTIONS || v.instructions === DEFAULT_AI_INSTRUCTIONS_EN)) {
    // 只替换与内置默认值完全一致的旧内容；用户自行编辑过的提示词保持原样。
    v.instructions = defaultAiInstructions();
  }
  return valid;
});

let lastDefaultInstructions = defaultAiInstructions();
effect(() => {
  const nextDefault = defaultAiInstructions();
  // 读取 locale 以建立语言依赖；仅跟随尚未自定义的内置默认文案。
  if (nextDefault !== lastDefaultInstructions && prefs.value.instructions === lastDefaultInstructions) {
    prefs.value = { ...prefs.value, instructions: nextDefault };
  }
  lastDefaultInstructions = nextDefault;
});

/** 本次页面会话内的密钥；关闭/刷新页面即清除，绝不写入 localStorage。 */
const sessionApiKey = signal('');
const loadedStoredKey = signal('');
let secretStatus = signal<AiSecretStatus>({
  persistent: false,
  stored: false,
  backend: isDesktop() ? 'unavailable' : 'session',
});

const apiKey = computed(() => sessionApiKey.value || loadedStoredKey.value);
const configured = computed(() => !!prefs.value.baseUrl.trim() && !!prefs.value.model.trim() && !!apiKey.value);

export const aiService: {
  prefs: typeof prefs;
  secretStatus: typeof secretStatus;
  apiKey: typeof apiKey;
  configured: typeof configured;
} = {
  prefs,
  secretStatus,
  apiKey,
  configured,
};

/** 供设置表单复制草稿，避免输入时直接改变其他已打开对话框的运行配置。 */
export function aiPrefsSnapshot(): AiServicePrefs {
  return { ...prefs.value };
}

export function validateAiPrefs(value: AiServicePrefs): string[] {
  const errors: string[] = [];
  if (value.enabled) {
    try { normalizeLlmBaseUrl(value.baseUrl); } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
    if (!value.model.trim() || value.model.trim().length > 128) errors.push('请填写 1–128 字符的 AI 模型名称。');
  }
  if (value.displayName.length > 64) errors.push('模型展示名称最多 64 个字符。');
  if (value.instructions.length > AI_INSTRUCTIONS_MAX) errors.push(`附加提示词最多 ${AI_INSTRUCTIONS_MAX} 个字符。`);
  if (!Number.isInteger(value.maxResponseTokens) || value.maxResponseTokens < AI_LIMITS.responseTokens.min || value.maxResponseTokens > AI_LIMITS.responseTokens.max) {
    errors.push(`输出上限必须是 ${AI_LIMITS.responseTokens.min}–${AI_LIMITS.responseTokens.max} 之间的整数。`);
  }
  if (!Number.isInteger(value.contextWindowInput) || value.contextWindowInput < AI_LIMITS.contextInput.min || value.contextWindowInput > AI_LIMITS.contextInput.max) {
    errors.push(`上下文窗口必须是 ${AI_LIMITS.contextInput.min}–${AI_LIMITS.contextInput.max} 之间的整数。`);
  }
  if (!Number.isInteger(value.toolCallRounds) || value.toolCallRounds < AI_LIMITS.toolRounds.min || value.toolCallRounds > AI_LIMITS.toolRounds.max) {
    errors.push(`工具调用轮数必须是 ${AI_LIMITS.toolRounds.min}–${AI_LIMITS.toolRounds.max} 之间的整数。`);
  }
  if (value.temperature !== null && (!Number.isFinite(value.temperature) || value.temperature < AI_LIMITS.temperature.min || value.temperature > AI_LIMITS.temperature.max)) {
    errors.push('Temperature 必须是 0–2 之间的数值，或留空。');
  }
  if (value.topP !== null && (!Number.isFinite(value.topP) || value.topP < AI_LIMITS.topP.min || value.topP > AI_LIMITS.topP.max)) {
    errors.push('Top P 必须是 0–1 之间的数值，或留空。');
  }
  if (value.topK !== null && (!Number.isInteger(value.topK) || value.topK < AI_LIMITS.topK.min || value.topK > AI_LIMITS.topK.max)) {
    errors.push('Top K 必须是 1–100 之间的整数，或留空。');
  }
  if (!REASONING_EFFORTS.includes(value.reasoningEffort)) errors.push('思考强度无效。');
  errors.push(...validateToolPermissions(value.toolPermissions));
  return errors;
}

/** 聊天与技能请求需要生成参数；与 LlmSettings 分开，避免影响模型参数建议。 */
export interface AiChatConfig {
  maxTokens: number;
  contextWindowInput: number;
  toolCallRounds: number;
  reasoningEffort: ReasoningEffort;
  temperature: number | null;
  topP: number | null;
  topK: number | null;
  supportsImages: boolean;
  toolPermissions: AiToolPermissions;
}

export function currentChatConfig(): AiChatConfig {
  const p = prefs.value;
  return {
    maxTokens: p.maxResponseTokens,
    contextWindowInput: p.contextWindowInput,
    toolCallRounds: p.toolCallRounds,
    reasoningEffort: p.reasoningEffort,
    temperature: p.temperature,
    topP: p.topP,
    topK: p.topK,
    supportsImages: p.supportsImages,
    toolPermissions: p.toolPermissions,
  };
}

/** 聊天界面模型列表展示的名称：优先用户填写的展示名称。 */
export function currentModelLabel(): string {
  return prefs.value.displayName.trim() || prefs.value.model.trim();
}

/** 读取桌面端是否有安全存储以及是否已有密钥；旧桌面命令不存在时降级为会话模式。 */
export async function refreshAiSecretStatus(): Promise<AiSecretStatus> {
  if (!isDesktop()) {
    secretStatus.value = { persistent: false, stored: false, backend: 'session' };
    return secretStatus.value;
  }
  try {
    const status = await tauriInvoke<{ persistent: boolean; stored: boolean; backend: AiSecretStatus['backend']; message?: string }>('ai_secret_status');
    secretStatus.value = {
      persistent: !!status.persistent,
      stored: !!status.stored,
      backend: status.backend ?? 'private-file',
      ...(status.message ? { message: status.message } : {}),
    };
  } catch {
    secretStatus.value = { persistent: false, stored: false, backend: 'unavailable' };
  }
  return secretStatus.value;
}

/** 启动时调用一次：记住密钥时从桌面原生存储恢复到内存。 */
export async function loadAiService(): Promise<void> {
  const status = await refreshAiSecretStatus();
  if (prefs.value.rememberKey && status.persistent) {
    try {
      const result = await tauriInvoke<{ apiKey: string } | null>('ai_secret_get');
      loadedStoredKey.value = typeof result?.apiKey === 'string' ? result.apiKey : '';
      if (loadedStoredKey.value.length > 4096) loadedStoredKey.value = '';
    } catch {
      loadedStoredKey.value = '';
    }
  }
}

export interface SaveAiServiceInput {
  prefs: AiServicePrefs;
  /** 留空且 removeStored=false 时保留原已存密钥；输入新值则替换。 */
  apiKey: string;
  removeStored?: boolean;
}

/**
 * 保存设置。非敏感字段先由调用方校验；桌面持久密钥单独通过 IPC 写入。
 * 返回最终状态；密钥错误不会写入普通偏好，也不会出现在返回值中。
 */
export async function saveAiService(input: SaveAiServiceInput): Promise<AiSecretStatus> {
  const next = { ...input.prefs, baseUrl: input.prefs.baseUrl.trim(), model: input.prefs.model.trim() };
  if (input.apiKey.length > 4096) throw new Error('API Key 过长。');
  if (next.rememberKey && !secretStatus.value.persistent) throw new Error('当前环境不支持持久记住 API Key；请取消该选项，密钥仅在本次页面会话使用。');

  if (input.removeStored && isDesktop()) {
    try { await tauriInvoke<void>('ai_secret_delete'); } catch { /* 没有旧密钥或旧版本无此命令均可继续 */ }
    loadedStoredKey.value = '';
  }
  if (input.apiKey) {
    // 先完成桌面持久化，再提交内存状态；IPC 失败时保留原配置和原密钥。
    if (next.rememberKey) {
      if (!isDesktop()) throw new Error('当前环境不能持久保存 API Key。');
      await tauriInvoke<void>('ai_secret_set', { apiKey: input.apiKey });
    } else if (secretStatus.value.stored && isDesktop()) {
      // 输入新密钥且不再记住时，旧密文也必须删除；否则磁盘上会残留上一枚密钥。
      await tauriInvoke<void>('ai_secret_delete');
    }
    sessionApiKey.value = next.rememberKey ? '' : input.apiKey;
    loadedStoredKey.value = next.rememberKey ? input.apiKey : '';
  } else if (!next.rememberKey && (loadedStoredKey.value || secretStatus.value.stored)) {
    if (isDesktop()) await tauriInvoke<void>('ai_secret_delete');
    loadedStoredKey.value = '';
  }

  prefs.value = next;
  const status = await refreshAiSecretStatus();
  return status;
}

/** 设置对话框取消时不提交草稿；此函数只用于“清除已存密钥”的明确操作。 */
export async function forgetAiApiKey(): Promise<AiSecretStatus> {
  if (isDesktop()) await tauriInvoke<void>('ai_secret_delete');
  sessionApiKey.value = '';
  loadedStoredKey.value = '';
  return refreshAiSecretStatus();
}

/** 构造现有 LLM 客户端所需设置；未填写密钥时为空，由请求校验/服务端返回错误。 */
export function currentLlmSettings(): LlmSettings {
  return {
    enabled: prefs.value.enabled,
    baseUrl: prefs.value.baseUrl,
    model: prefs.value.model,
    apiKey: aiService.apiKey.value,
    instructions: prefs.value.instructions,
  };
}
