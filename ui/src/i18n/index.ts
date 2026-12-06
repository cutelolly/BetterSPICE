/**
 * 应用 i18n 入口：导出纯查询 API，并把用户确认的语言接入现有 bs.prefs 持久化。
 *
 * 背景/约束：UI 组件从 '@/i18n' 导入 t/locale/setLanguage；非组件模块可使用 formatMessage。
 * 首次尚无有效 language 时不能把默认 English 写盘，否则无法区分“默认值”和“用户选择”；
 * 因此这里不再使用会立即写入默认值的 rememberPref，而是监听 languageChoicePending。
 * 自动化运行不写存储，且 core 初始化已强制 English，避免测试串扰。
 */
import { effect } from '@preact/signals';
import { isAutomatedLanguageRun, languageChoicePending, locale } from './core';
import { formatMessage, messageTemplate } from './core';
import type { MessageParams } from './en';
import { tr as phraseTr } from './tr';

export * from './core';
export type { MessageKey, MessageParams } from './en';
export { en } from './en';
export { zh } from './zh';
export { commandLabel, menuSegment, menuPathLabel, menuTitle, commandSearchText } from './commands';
export { translatePhrase, translateToast } from './phrases';

/**
 * 将用户已确认的语言及确认标记写入现有 bs.prefs。
 *
 * 背景/约束：effect 同时订阅 languageChoicePending 和 locale。首次待选择期间直接返回，
 * 避免把默认 English 误存成用户选择；确认后保留其他偏好字段，只更新 language 和
 * languageChosen。JSON 损坏、存储禁用或配额不足时静默降级为当前会话语言，不阻断启动。
 *
 * @returns 无返回值；待选择时不写盘，确认后尽力更新 localStorage。
 * @example
 * persistChosenLanguage(); // 由 effect 在语言或确认状态变化时自动调用
 */
function persistChosenLanguage(): void {
  const pending = languageChoicePending.value;
  const language = locale.value;
  if (pending) return;
  try {
    const raw = localStorage.getItem('bs.prefs');
    const all: unknown = raw ? JSON.parse(raw) : {};
    const prefs = all && typeof all === 'object' && !Array.isArray(all) ? all as Record<string, unknown> : {};
    prefs.language = language;
    prefs.languageChosen = true;
    localStorage.setItem('bs.prefs', JSON.stringify(prefs));
  } catch {
    // localStorage 被禁用或配额不足时仅保留当前会话语言，不阻断应用启动。
  }
}

if (!isAutomatedLanguageRun()) {
  effect(persistChosenLanguage);
}

/**
 * 使用当前语言 signal 翻译界面文案。
 *
 * 背景/约束：在 Preact 组件或 computed 中调用会订阅 locale；在普通事件回调中只读取当前值。
 * 这是 UI 和后续模型助手入口的主查询接口；动态模型描述不应传入，以免翻译 MPN、厂商或 SPICE 原文。
 *
 * @param key 英文基准词典中的消息键；string 允许后续插件扩展查询。
 * @param params 可选插值参数；支持 count 单复数和普通 `{name}`，默认空对象。
 * @returns 当前语言文本；命名键缺失时查询英文原句短语表，仍无译文则返回原 key。
 * @example
 * t('common.cancel'); // English 默认 'Cancel'；切换中文后为 '取消'
 * t('Assign {mpn}', { mpn: 'LM358' }); // 存量英文模板可走原句短语表
 */
export function t(key: string, params?: MessageParams): string {
  if (messageTemplate(locale.value, key) === null) {
    const translated = phraseTr(key);
    if (translated !== key) return translated;
  }
  return formatMessage(locale.value, key, params);
}
