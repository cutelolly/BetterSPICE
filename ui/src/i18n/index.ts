/**
 * 应用 i18n 入口：导出纯查询 API，并把当前语言接入现有 bs.prefs 持久化。
 *
 * 背景/约束：UI 组件从 '@/i18n' 导入 t/locale/setLanguage；非组件模块可使用 formatMessage。
 * 自动化运行时 rememberPref 不注册写入，且 core 初始化已强制 English，避免测试串扰。
 */
import { rememberPref } from '@/state/ui';
import { formatMessage, isLanguage, locale } from './core';
import type { MessageParams } from './en';

export * from './core';
export type { MessageKey, MessageParams } from './en';
export { en } from './en';
export { zh } from './zh';
export { commandLabel, menuSegment, menuPathLabel, menuTitle, commandSearchText } from './commands';
export { translatePhrase, translateToast } from './phrases';

// 与既有视图模式、快捷键等偏好共用 bs.prefs；非法值由 isLanguage 拒绝并保留 English。
rememberPref<'en' | 'zh'>('language', locale, isLanguage);

/**
 * 使用当前语言 signal 翻译界面文案。
 *
 * 背景/约束：在 Preact 组件或 computed 中调用会订阅 locale；在普通事件回调中只读取当前值。
 * 这是 UI 和后续模型助手入口的主查询接口；动态模型描述不应传入，以免翻译 MPN、厂商或 SPICE 原文。
 *
 * @param key 英文基准词典中的消息键；string 允许后续插件扩展查询。
 * @param params 可选插值参数；支持 count 单复数和普通 `{name}`，默认空对象。
 * @returns 当前语言文本；中文缺键自动回退英文，基准也缺键时返回 key。
 * @example
 * t('common.cancel'); // English 默认 'Cancel'；切换中文后为 '取消'
 * t('model.assignMpn', { mpn: 'LM358' }); // 'Assign LM358' / '分配 LM358'
 */
export function t(key: string, params?: MessageParams): string {
  return formatMessage(locale.value, key, params);
}
