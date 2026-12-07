/**
 * 对话框关闭规则的共享纯函数。
 *
 * 用途：Modal 注入的右上角叉号与全局 Esc 命令共用同一条规则，避免“按钮已隐藏但 Esc 仍能关闭”
 *       或相反的不一致。
 * 背景：等待用户回答（data-answer-required）和忙碌/安装中（data-close-disabled）的对话框
 *       不能被静默关闭；这两个属性由业务组件动态设置。
 * 参数：answerRequired 对应 data-answer-required；closeDisabled 对应 data-close-disabled。
 * 返回值：任一为 true 时返回 true，表示禁止关闭。
 * 异常：无。
 * 示例：dialogCloseBlocked(false, true) === true。
 */
export function dialogCloseBlocked(answerRequired: boolean, closeDisabled: boolean): boolean {
  return answerRequired || closeDisabled;
}
