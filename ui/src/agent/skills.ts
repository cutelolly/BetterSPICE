// AI 工作区的技能定义、收藏排序、会话和本地持久化。
// 技能只能引用白名单动作或发送提示词；导入 JSON 永远不会获得执行任意代码/命令的能力。
import { computed, signal } from '@preact/signals';
import { rememberPref } from '@/state/ui';
import { tr, trf } from '@/i18n/tr';

export const SKILL_ICONS = ['spark', 'circuit', 'search', 'simulate', 'diagnostic', 'chart', 'book', 'wave', 'chip', 'shield', 'history', 'checklist'] as const;
export type SkillIcon = typeof SKILL_ICONS[number];

/** 可由技能一键执行的本地只读/界面动作；修改电路的操作不在此白名单中。 */
export const SKILL_ACTIONS = [
  'none',
  'circuit.summary',
  'circuit.explain',
  'sim.op',
  'sim.tran',
  'analysis.results',
  'diagnostics.show',
  'activity.show',
  'mcp.show',
  'wizard.open',
  'model.assistant',
] as const;
export type SkillAction = typeof SKILL_ACTIONS[number];

export interface AiSkill {
  id: string;
  name: string;
  description: string;
  icon: SkillIcon;
  category: string;
  prompt: string;
  action: SkillAction;
  favorite: boolean;
  enabled: boolean;
  builtin?: boolean;
  order: number;
}

export interface ChatUsageSnapshot {
  prompt: number;
  completion: number;
  total: number;
  reasoning?: number;
}

export interface ChatToolCallSnapshot {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  time: number;
  /** tool 消息对应的动作名，便于显示和审计。 */
  tool?: string;
  error?: boolean;
  /** 服务端报告 finish_reason=length；正文已保留但可能不完整。 */
  truncated?: boolean;
  /** tool 消息对应的模型调用 id；重跑时同样使用。 */
  toolCallId?: string;
  /** tool 消息记录的调用参数（JSON 文本，已截断）。 */
  toolArgs?: string;
  /** tool 消息的执行状态。 */
  toolStatus?: 'pending' | 'ok' | 'error' | 'denied';
  /** 本条 assistant 消息的 token 用量。 */
  usage?: ChatUsageSnapshot;
  /** assistant 请求调用的工具列表。 */
  toolCalls?: ChatToolCallSnapshot[];
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

const MAX_SKILLS = 120;
const MAX_SESSIONS = 30;
const MAX_MESSAGES_PER_SESSION = 120;
const MAX_FIELD = 4000;
const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export const BUILTIN_SKILLS: AiSkill[] = [
  { id: 'builtin-explain', name: 'Explain current circuit', description: 'Read parts and connections, then explain the structure and likely operating principles.', icon: 'circuit', category: 'Circuit analysis', prompt: 'Explain the current circuit from its supplied summary. Describe section purposes, signal flow and electrical constraints to check. Clearly separate inference from verified facts.', action: 'circuit.explain', favorite: true, enabled: true, builtin: true, order: 0 },
  { id: 'builtin-summary', name: 'Read circuit summary', description: 'Summarize parts, wires, labels, probes and simulation settings.', icon: 'search', category: 'Circuit analysis', prompt: '', action: 'circuit.summary', favorite: true, enabled: true, builtin: true, order: 1 },
  { id: 'builtin-op', name: 'Run operating point', description: 'Start an OP analysis and inspect node voltages and part currents in the analysis view.', icon: 'simulate', category: 'Simulation', prompt: '', action: 'sim.op', favorite: true, enabled: true, builtin: true, order: 2 },
  { id: 'builtin-tran', name: 'Run transient simulation', description: 'Start a transient run with the current setup. Long runs show the existing confirmation first.', icon: 'wave', category: 'Simulation', prompt: '', action: 'sim.tran', favorite: true, enabled: true, builtin: true, order: 3 },
  { id: 'builtin-results', name: 'Analyze latest results', description: 'Summarize the latest analysis status, diagnostics and available measurements, then suggest checks.', icon: 'chart', category: 'Simulation', prompt: 'Based on the supplied latest simulation summary, identify metrics, anomalies and next measurements worth checking. If there is no result, say which analysis should be run first.', action: 'analysis.results', favorite: true, enabled: true, builtin: true, order: 4 },
  { id: 'builtin-diagnostics', name: 'Check errors and diagnostics', description: 'Open Diagnostics and summarize current circuit errors, warnings and suggested fixes.', icon: 'diagnostic', category: 'Check and debug', prompt: 'Using the supplied diagnostics, explain likely causes and safe troubleshooting steps one by one. Do not modify the circuit without user confirmation.', action: 'diagnostics.show', favorite: true, enabled: true, builtin: true, order: 5 },
  { id: 'builtin-activity', name: 'View activity history', description: 'Open Activity to review changes made by the user and connected AI agents.', icon: 'book', category: 'Check and debug', prompt: '', action: 'activity.show', favorite: false, enabled: true, builtin: true, order: 6 },
  { id: 'builtin-mcp', name: 'MCP interaction history', description: 'Inspect this window tool requests and responses, plus redacted desktop diagnostic logs.', icon: 'history', category: 'Connections and tools', prompt: '', action: 'mcp.show', favorite: true, enabled: true, builtin: true, order: 7 },
  { id: 'builtin-wizard', name: 'Open part wizard', description: 'Create or edit a part model from datasheet fields and fitted parameters.', icon: 'chip', category: 'Models and parts', prompt: '', action: 'wizard.open', favorite: false, enabled: true, builtin: true, order: 8 },
  { id: 'builtin-model-tune', name: 'AI modify model parameters', description: 'Adjust the selected part model from datasheet values or target curves. Every change is explained and applied only after confirmation.', icon: 'spark', category: 'Models and parts', prompt: 'Use set_param to adjust the model parameters of the selected part when the user asks. Read the current circuit and part parameters first, explain each proposed change and its trade-offs, and apply only after the user confirms.', action: 'none', favorite: true, enabled: true, builtin: true, order: 11 },
  { id: 'builtin-model', name: 'Find similar models', description: 'Open the model assistant to search candidates, compare parameters and save a derived model.', icon: 'spark', category: 'Models and parts', prompt: '', action: 'model.assistant', favorite: false, enabled: true, builtin: true, order: 9 },
  { id: 'builtin-review', name: 'Circuit review checklist', description: 'Generate a manual review checklist for supplies, ground, pins, ratings and probes.', icon: 'checklist', category: 'Circuit analysis', prompt: 'Based on the supplied circuit, create a manual review checklist covering power and ground, unconnected pins, part ratings, probe placement and simulation sources. Do not invent missing model parameters.', action: 'none', favorite: true, enabled: true, builtin: true, order: 10 },
  { id: 'builtin-measure', name: 'Suggest measurements and probes', description: 'Suggest voltages, currents and measurements based on the circuit structure.', icon: 'chart', category: 'Simulation', prompt: 'Based on the supplied circuit, suggest probe locations and measurements. Explain what each measurement verifies and how to judge the expected result.', action: 'circuit.summary', favorite: false, enabled: true, builtin: true, order: 11 },
];

function cleanText(value: unknown, max = MAX_FIELD): string {
  return typeof value === 'string' ? value.replace(/\u0000/g, '').slice(0, max) : '';
}

/** 校验并规范化技能；id 可由调用方重建，重复 id 在导入时另行处理。 */
export function normalizeSkill(input: unknown, index = 0): AiSkill | null {
  if (!input || typeof input !== 'object') return null;
  const v = input as Record<string, unknown>;
  const name = cleanText(v.name, 80).trim();
  if (!name) return null;
  const action = SKILL_ACTIONS.includes(v.action as SkillAction) ? v.action as SkillAction : 'none';
  const icon = SKILL_ICONS.includes(v.icon as SkillIcon) ? v.icon as SkillIcon : 'spark';
  return {
    id: cleanText(v.id, 100) || uid('skill'),
    name,
    description: cleanText(v.description, 300),
    icon,
    category: cleanText(v.category, 60) || 'Custom',
    prompt: cleanText(v.prompt),
    action,
    favorite: v.favorite === true,
    enabled: v.enabled !== false,
    builtin: v.builtin === true && typeof v.id === 'string' && v.id.startsWith('builtin-'),
    order: Number.isFinite(v.order) ? Math.max(0, Math.min(100000, Number(v.order))) : index,
  };
}

function initialSkills(): AiSkill[] {
  return BUILTIN_SKILLS.map(s => ({ ...s }));
}

export const skills = signal<AiSkill[]>(initialSkills());
rememberPref('aiSkills', skills, value => Array.isArray(value) && value.length <= MAX_SKILLS);

// 即使旧版本写入了缺字段、未知动作或超长文本，也先规范化再供界面使用。
const restoredSkills = skills.value.map((s, i) => normalizeSkill(s, i)).filter((s): s is AiSkill => !!s).slice(0, MAX_SKILLS);
skills.value = restoredSkills;

export const favoriteSkills = computed(() => skills.value
  .filter(s => s.enabled && s.favorite)
  .slice()
  .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name)));

/** 内置技能更新时补齐新增项，但不覆盖用户对同名内置项的编辑/停用。 */
export function mergeBuiltinSkills(): void {
  const current = skills.value;
  const missing = BUILTIN_SKILLS.filter(b => !current.some(s => s.id === b.id));
  if (missing.length) skills.value = [...current, ...missing.map(s => ({ ...s, order: s.order + current.length }))];
}
mergeBuiltinSkills();

export function upsertSkill(skill: AiSkill): AiSkill {
  const previous = skills.value.find(s => s.id === skill.id);
  const clean = normalizeSkill(skill) ?? skill;
  if (previous) {
    // 内置身份只由内置列表决定，编辑或导入表单不能把自定义项伪装成内置项。
    const next = { ...clean, id: previous.id, builtin: previous.builtin === true };
    skills.value = skills.value.map(s => s.id === previous.id ? next : s);
    return next;
  } else {
    if (skills.value.length >= MAX_SKILLS) throw new Error(trf('At most {count} skills can be kept. Delete or export some skills first.', { count: String(MAX_SKILLS) }));
    const next = { ...clean, id: uid('skill'), builtin: false, order: Math.max(-1, ...skills.value.map(s => s.order)) + 1 };
    skills.value = [...skills.value, next];
    return next;
  }
}

export function deleteSkill(id: string): void {
  skills.value = skills.value.filter(s => s.id !== id || s.builtin);
}

export function duplicateSkill(id: string): AiSkill | null {
  const source = skills.value.find(s => s.id === id);
  if (!source) return null;
  if (skills.value.length >= MAX_SKILLS) throw new Error(trf('At most {count} skills can be kept. Delete or export some skills first.', { count: String(MAX_SKILLS) }));
  const copy: AiSkill = { ...source, id: uid('skill'), name: `${source.name} copy`.slice(0, 80), builtin: false, order: Math.max(...skills.value.map(s => s.order), 0) + 1 };
  skills.value = [...skills.value, copy];
  return copy;
}

export function toggleFavorite(id: string): void {
  skills.value = skills.value.map(s => s.id === id ? { ...s, favorite: !s.favorite } : s);
}

export function moveSkill(id: string, direction: -1 | 1): void {
  const list = skills.value.slice().sort((a, b) => a.order - b.order);
  const i = list.findIndex(s => s.id === id);
  const j = i + direction;
  if (i < 0 || j < 0 || j >= list.length) return;
  const a = list[i], b = list[j];
  skills.value = skills.value.map(s => s.id === a.id ? { ...s, order: b.order } : s.id === b.id ? { ...s, order: a.order } : s);
}

export function resetSkills(): void {
  // skills 已通过 rememberPref 整体持久化，直接写入完整默认库即可覆盖旧编辑。
  skills.value = initialSkills();
}

export interface SkillPackage {
  format: 'betterspice.ai-skills';
  version: 1;
  exportedAt: string;
  skills: AiSkill[];
}

export function exportSkills(): string {
  const pkg: SkillPackage = { format: 'betterspice.ai-skills', version: 1, exportedAt: new Date().toISOString(), skills: skills.value };
  return JSON.stringify(pkg, null, 2);
}

/** 导入技能包；mode=replace 只替换自定义技能，内置项保留，避免误删恢复入口。 */
export function importSkills(json: string, mode: 'merge' | 'replace' = 'merge'): { added: number; skipped: number } {
  const data = JSON.parse(json) as Partial<SkillPackage> | unknown[];
  const raw: unknown[] | null = Array.isArray(data) ? data : data && (data as any).format === 'betterspice.ai-skills' && Array.isArray((data as any).skills) ? (data as any).skills : null;
  if (!raw) throw new Error(tr('This is not a valid BetterSPICE AI skill package.'));
  if (raw.length > MAX_SKILLS) throw new Error(trf('Import at most {count} skills at a time.', { count: String(MAX_SKILLS) }));
  const incoming = raw.map((x: unknown) => normalizeSkill(x)).filter((x): x is AiSkill => !!x).map(s => ({ ...s, builtin: false }));
  const existingIds = new Set(skills.value.map(s => s.id));
  const used = new Set<string>();
  const copies = incoming.map((s: AiSkill, i: number) => {
    let id = s.id;
    // 合并时同 ID 或包内重复 ID 都创建副本，绝不覆盖用户已有技能。
    if (existingIds.has(id) || used.has(id)) id = uid('skill');
    used.add(id);
    return { ...s, id, builtin: false, order: Date.now() + i };
  });
  const builtins = skills.value.filter(s => s.builtin);
  const finalCount = (mode === 'replace' ? builtins.length : skills.value.length) + copies.length;
  if (finalCount > MAX_SKILLS) throw new Error(trf('The import would create {total} skills, above the limit of {limit}. Delete or export some skills first.', { total: String(finalCount), limit: String(MAX_SKILLS) }));
  if (mode === 'replace') skills.value = [...builtins, ...copies];
  else skills.value = [...skills.value, ...copies];
  return { added: copies.length, skipped: raw.length - copies.length };
}

/* ------------------------------------------------------------ 会话 */
function newSession(): ChatSession {
  const now = Date.now();
  return { id: uid('chat'), title: tr('New conversation'), createdAt: now, updatedAt: now, messages: [] };
}

export const chatSessions = signal<ChatSession[]>([newSession()]);
export const activeChatId = signal(chatSessions.value[0].id);
rememberPref('aiChatSessions', chatSessions, value => Array.isArray(value) && value.length <= MAX_SESSIONS);
rememberPref('aiActiveChat', activeChatId, value => typeof value === 'string');

// 校验恢复的数据，防止损坏的 localStorage 导致渲染崩溃。
function restoreSessions() {
  const raw = chatSessions.value;
  const valid = raw.filter(s => s && typeof s === 'object' && typeof s.id === 'string' && Array.isArray((s as ChatSession).messages)).map(s => {
    const session = s as ChatSession;
    return {
      ...session,
      title: cleanText(session.title, 80) || tr('Conversation'),
      createdAt: Number.isFinite(session.createdAt) ? session.createdAt : Date.now(),
      updatedAt: Number.isFinite(session.updatedAt) ? session.updatedAt : Date.now(),
      messages: session.messages.slice(-MAX_MESSAGES_PER_SESSION).filter(m => m && typeof m === 'object' && typeof m.content === 'string').map(m => ({
        id: typeof m.id === 'string' && m.id ? m.id : uid('msg'),
        role: ['user', 'assistant', 'system', 'tool'].includes(m.role) ? m.role : 'system',
        content: cleanText(m.content, 30000),
        time: Number.isFinite(m.time) ? m.time : Date.now(),
        ...(m.tool ? { tool: cleanText(m.tool, 80) } : {}),
        ...(m.error === true ? { error: true } : {}),
        ...(m.truncated === true ? { truncated: true } : {}),
        ...(m.toolCallId ? { toolCallId: cleanText(m.toolCallId, 120) } : {}),
        ...(m.toolArgs ? { toolArgs: cleanText(m.toolArgs, 4000) } : {}),
        ...(m.toolStatus && ['pending', 'ok', 'error', 'denied'].includes(m.toolStatus) ? { toolStatus: m.toolStatus } : {}),
        ...(m.usage && Number.isFinite(m.usage.total) ? { usage: m.usage } : {}),
        ...(Array.isArray(m.toolCalls) && m.toolCalls.length ? { toolCalls: m.toolCalls.slice(0, 24) } : {}),
      })),
    };
  });
  const unique = valid.filter((s, i) => valid.findIndex(x => x.id === s.id) === i).slice(0, MAX_SESSIONS);
  if (unique.length) chatSessions.value = unique;
  else chatSessions.value = [newSession()];
  if (!chatSessions.value.some(s => s.id === activeChatId.value)) activeChatId.value = chatSessions.value[0].id;
}
restoreSessions();

export const activeChat = computed(() => chatSessions.value.find(s => s.id === activeChatId.value) ?? chatSessions.value[0]);

function commit(session: ChatSession): void {
  session.updatedAt = Date.now();
  chatSessions.value = chatSessions.value.map(s => s.id === session.id ? { ...session, messages: [...session.messages] } : s);
}

export function createChat(): string {
  if (chatSessions.value.length >= MAX_SESSIONS) throw new Error(trf('At most {count} conversation tabs can be kept. Close a conversation you no longer need.', { count: String(MAX_SESSIONS) }));
  const session = newSession();
  // “+”位于标签栏末尾，新对话也追加到右侧，避免插入最左侧造成位置跳动。
  chatSessions.value = [...chatSessions.value, session];
  activeChatId.value = session.id;
  return session.id;
}

export function closeChat(id: string): void {
  const index = chatSessions.value.findIndex(s => s.id === id);
  const list = chatSessions.value.filter(s => s.id !== id);
  if (!list.length) { const s = newSession(); list.push(s); }
  chatSessions.value = list;
  if (activeChatId.value === id) {
    // 优先激活右侧相邻标签；关闭最右侧标签时才回退到原位置左侧的标签。
    activeChatId.value = list[Math.min(Math.max(index, 0), list.length - 1)].id;
  }
}

export function renameChat(id: string, title: string): void {
  const s = chatSessions.value.find(x => x.id === id);
  if (s) commit({ ...s, title: cleanText(title, 80).trim() || s.title });
}

export function clearChat(id: string): void {
  const s = chatSessions.value.find(x => x.id === id);
  if (s) commit({ ...s, messages: [], title: tr('New conversation') });
}

export function appendChatMessage(id: string, message: Omit<ChatMessage, 'id' | 'time'> & { id?: string }): ChatMessage {
  const s = chatSessions.value.find(x => x.id === id) ?? activeChat.value;
  const full: ChatMessage = { ...message, id: message.id ?? uid('msg'), time: Date.now(), content: cleanText(message.content, 30000) };
  if (s.messages.length >= MAX_MESSAGES_PER_SESSION && !s.messages.some(m => m.id === message.id)) {
    throw new Error(trf('Each conversation keeps at most {count} messages. Clear the conversation before continuing.', { count: String(MAX_MESSAGES_PER_SESSION) }));
  }
  const messages = [...s.messages, full];
  const defaultTitles = [tr('New conversation'), tr('Conversation'), '新对话', '对话'];
  const autoTitle = s.messages.length === 0 && message.role === 'user' && defaultTitles.includes(s.title)
    ? cleanText(message.content, 42).replace(/\s+/g, ' ') || s.title
    : s.title;
  commit({ ...s, messages, title: autoTitle });
  return full;
}

export function updateChatMessage(sessionId: string, messageId: string, content: string, truncated = false): void {
  const s = chatSessions.value.find(x => x.id === sessionId);
  if (!s) return;
  commit({ ...s, messages: s.messages.map(m => m.id === messageId ? { ...m, content: cleanText(content, 30000), error: false, truncated } : m) });
}

/** 更新工具状态、参数或用量等附加字段；正文仍经过长度清理。 */
export function patchChatMessage(sessionId: string, messageId: string, patch: Partial<ChatMessage>): void {
  const s = chatSessions.value.find(x => x.id === sessionId);
  if (!s) return;
  commit({
    ...s,
    messages: s.messages.map(m => m.id === messageId
      ? { ...m, ...patch, ...(patch.content !== undefined ? { content: cleanText(patch.content, 30000) } : {}) }
      : m),
  });
}

/** 会话累计用量：只统计带 usage 的消息，不估算。 */
export function sessionUsage(session: ChatSession): ChatUsageSnapshot {
  let prompt = 0, completion = 0, total = 0, reasoning = 0, hasReasoning = false;
  for (const m of session.messages) {
    if (!m.usage) continue;
    prompt += m.usage.prompt;
    completion += m.usage.completion;
    total += m.usage.total;
    if (m.usage.reasoning !== undefined) { reasoning += m.usage.reasoning; hasReasoning = true; }
  }
  return { prompt, completion, total, ...(hasReasoning ? { reasoning } : {}) };
}

export function chatStorageWarnings(): string[] {
  return [
    `最多保留 ${MAX_SESSIONS} 个会话，每个会话最近 ${MAX_MESSAGES_PER_SESSION} 条消息。`,
    '会话和技能保存在本机浏览器 localStorage；不要把包含敏感电路信息的内容发送给不受信任的 AI 服务。',
  ];
}
