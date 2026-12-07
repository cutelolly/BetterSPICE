/**
 * MCP / Agent 控制 API 的纯状态判定。
 *
 * 用途：把“是否应提示 AI 智能体无法连接”从 UI 组件中抽出，便于在 Node 测试中直接验证，
 *       并让启动中、用户主动关闭两种正常状态都不会误报警。
 * 背景：app_info 在监听未就绪时返回 listening:false；早期代码只判断该字段，导致启动过程或
 *       用户关闭“随应用启动”时错误地弹出连接失败提示。
 * 参数：api 为 app_info 返回的 controlApi 快照，字段均可能缺失（旧后端）。
 * 返回值：确实应提示连接失败时返回 true；快照缺失、启动中或用户主动关闭时返回 false。
 * 异常：无；对 null/undefined 安全。
 * 示例：controlApiWarning({ listening: false, starting: true }) === false。
 */
export interface ControlApiSnapshot {
  /** 实际 accept 循环是否在监听。 */
  listening?: boolean;
  /** Hub 是否仍在初始化；此时 listening:false 属于正常过程。 */
  starting?: boolean;
  /** 用户保存的“随应用启动”偏好；false 表示主动关闭。 */
  enabled?: boolean;
  /** 最近一次绑定/写入错误，供提示文案使用。 */
  error?: string | null;
}

/**
 * 判断是否应显示“AI 智能体无法连接”的启动提示。
 *
 * 用途：只在用户期望控制 API 运行、且它确实已停止时报警。
 * 背景：见本模块顶部说明；该函数不读取 DOM 或全局状态。
 * 参数：api 为 app_info 的 controlApi 快照。
 * 返回值：需要提示时 true。
 * 异常：无。
 * 示例：controlApiWarning({ listening: false, enabled: true }) === true。
 */
export function controlApiWarning(api: ControlApiSnapshot | null | undefined): boolean {
  if (!api) return false;
  return api.listening === false && api.starting !== true && api.enabled !== false;
}
