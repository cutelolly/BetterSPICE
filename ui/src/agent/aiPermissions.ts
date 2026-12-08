// AI 工具权限：分级授权、会话内记住与保存前校验。
// 只读默认自动；仿真、改电路、文件读写默认每次确认；文件和写入不允许静默自动执行。
import { signal } from '@preact/signals';

export type ToolCategory = 'read' | 'simulate' | 'modify' | 'files' | 'write';
export type ToolAccess = 'auto' | 'confirm' | 'off';

export interface AiToolPermissions {
  /** 总开关。关闭时 AI 只能聊天，不能执行任何本地工具。 */
  enabled: boolean;
  read: ToolAccess;
  simulate: ToolAccess;
  modify: ToolAccess;
  files: ToolAccess;
  write: ToolAccess;
}

export const TOOL_CATEGORIES: readonly ToolCategory[] = ['read', 'simulate', 'modify', 'files', 'write'];

export const DEFAULT_TOOL_PERMISSIONS: AiToolPermissions = {
  enabled: false,
  read: 'auto',
  simulate: 'confirm',
  modify: 'confirm',
  files: 'confirm',
  write: 'confirm',
};

/** 文件与写入只允许“每次确认”或关闭，避免模型静默覆盖用户文件。 */
const CONFIRM_ONLY: readonly ToolCategory[] = ['files', 'write'];
const ACCESS_VALUES: readonly ToolAccess[] = ['auto', 'confirm', 'off'];

/** MCP 工具名 → 权限类别。未登记的工具按 modify 处理，宁可多问一次。 */
const TOOL_CATEGORY_MAP: Record<string, ToolCategory> = {
  get_circuit: 'read', get_measurements: 'read', get_waveform: 'read', get_diags: 'read',
  get_energy: 'read', screenshot: 'read', list_parts: 'read', parts_list: 'read', parts_get: 'read',
  model_info: 'read', symbols_list: 'read', list_examples: 'read', get_events: 'read',
  simulate: 'simulate', run_analysis: 'simulate', tolerance: 'simulate', temp_sweep: 'simulate',
  measure: 'simulate', get_report: 'simulate', verify_circuit: 'simulate',
  apply: 'modify', add_part: 'modify', add_wire: 'modify', set_param: 'modify', delete: 'modify',
  move: 'modify', select: 'modify', view_focus: 'modify', view_set: 'modify', open_panel: 'modify',
  set_mode: 'modify', show_trace: 'modify', annotate: 'modify', run_live: 'modify', pause: 'modify',
  place_part: 'modify', create_part: 'modify', create_symbol: 'modify', open_circuit: 'modify',
  open_example: 'modify', import_file: 'modify',
  save_circuit: 'write',
  read_text_file: 'files', mcp_history: 'read',
};

export function toolCategoryOf(name: string): ToolCategory {
  return TOOL_CATEGORY_MAP[name] ?? 'modify';
}

export function normalizeToolPermissions(value: unknown): AiToolPermissions {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<AiToolPermissions>;
  const access = (key: ToolCategory, fallback: ToolAccess): ToolAccess => {
    const raw = v[key];
    if (typeof raw !== 'string' || !ACCESS_VALUES.includes(raw as ToolAccess)) return fallback;
    if (CONFIRM_ONLY.includes(key) && raw === 'auto') return 'confirm';
    return raw as ToolAccess;
  };
  return {
    enabled: v.enabled === true,
    read: access('read', DEFAULT_TOOL_PERMISSIONS.read),
    simulate: access('simulate', DEFAULT_TOOL_PERMISSIONS.simulate),
    modify: access('modify', DEFAULT_TOOL_PERMISSIONS.modify),
    files: access('files', DEFAULT_TOOL_PERMISSIONS.files),
    write: access('write', DEFAULT_TOOL_PERMISSIONS.write),
  };
}

export function validateToolPermissions(value: AiToolPermissions): string[] {
  const errors: string[] = [];
  for (const key of TOOL_CATEGORIES) {
    const raw = value[key];
    if (!ACCESS_VALUES.includes(raw)) errors.push(`${key}: ${String(raw)} is not a valid tool permission.`);
    else if (CONFIRM_ONLY.includes(key) && raw === 'auto') errors.push(`${key}: this category must ask for confirmation.`);
  }
  return errors;
}

/** 实际生效的权限：总开关关闭时一律视为 off。 */
export function permissionFor(perms: AiToolPermissions, category: ToolCategory): ToolAccess {
  if (!perms.enabled) return 'off';
  return perms[category];
}

/* ------------------------------------------------------------ 会话内允许 */
// 只在当前页面会话内有效：切换会话不会清空，关闭应用/刷新即清除。
const sessionAllows = signal<ReadonlySet<string>>(new Set());

export function toolKey(tool: string): string { return `tool:${tool}`; }
export function categoryKey(category: ToolCategory): string { return `category:${category}`; }

export function allowForSession(key: string): void {
  const next = new Set(sessionAllows.peek());
  next.add(key);
  sessionAllows.value = next;
}

export function isSessionAllowed(...keys: string[]): boolean {
  const set = sessionAllows.peek();
  return keys.some(k => set.has(k));
}

export function clearSessionAllows(): void {
  sessionAllows.value = new Set();
}

export const sessionAllowList = sessionAllows;
