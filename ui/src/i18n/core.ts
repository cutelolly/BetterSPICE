/**
 * i18n 的无状态依赖核心：语言 signal、偏好读取、插值和回退。
 *
 * 背景/约束：此文件不能导入 state/ui.ts，因为 state/ui.ts 的 Toast 又会导入翻译入口；
 * 持久化副作用由 i18n/index.ts 注册。English 为基准，中文缺键回退英文，绝不因文案缺失阻断界面。
 */
import { signal } from '@preact/signals';
import { en, type MessageParams } from './en';
import { zh } from './zh';

export type Language = 'en' | 'zh';

/** 支持的语言及其中文自称，供 View > Language 菜单直接渲染。 */
export const LANGUAGES: readonly { id: Language; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'zh', label: '中文' },
];

const STORAGE_KEY = 'language';
const CHOICE_STORAGE_KEY = 'languageChosen';

/**
 * 判断未知持久化值是否为受支持语言。
 *
 * 背景/约束：localStorage 可能被旧版本、手工修改或其他测试写入非法值；只接受精确的 en/zh，
 * 不做大小写或区域设置猜测，非法值由初始化路径回退 English。
 *
 * @param value 从 bs.prefs.language 读出的 unknown 值，通常是字符串。
 * @returns 是 en 或 zh 时返回 true，并把类型收窄为 Language；否则返回 false。
 * @example
 * isLanguage('zh'); // true
 * isLanguage('zh-CN'); // false
 */
export function isLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'zh';
}

/**
 * 判断当前是否为自动化测试环境。
 *
 * 背景/约束：普通 e2e 参数或 navigator.webdriver 为真时忽略已保存语言，避免并发测试污染。
 * ?lang=first 是唯一例外，用于首次语言流程验收；该模式允许选择、读取和保存语言。
 * Node 测试没有 location/navigator 时按非浏览器处理。
 *
 * @returns 普通自动化环境返回 true；?lang=first、普通浏览器和无 DOM 的 Node 环境返回 false。
 * @example
 * // 页面地址为 http://localhost:5173/?e2e=1 时
 * isAutomatedLanguageRun(); // true
 * // http://localhost:5173/?lang=first 时为 false，可验收首次语言选择
 */
export function isAutomatedLanguageRun(): boolean {
  // 专门的首次语言流程验收参数优先于 webdriver 强制英文；普通 e2e 仍保持无弹窗、英文界面。
  if (typeof location !== 'undefined' && /[?&]lang=first\b/.test(location.search)) return false;
  if (typeof navigator !== 'undefined' && navigator.webdriver) return true;
  if (typeof location !== 'undefined' && /[?&]e2e\b/.test(location.search)) return true;
  return false;
}

/**
 * 从 localStorage 的 bs.prefs 中只读解析语言。
 *
 * 背景/约束：优先让非法 JSON、存储被禁用、键不存在和非法语言值都安全回退 English；
 * 此函数不写 localStorage，避免模块导入本身产生副作用。自动化环境直接返回 English。
 *
 * @param storage 可选的 Storage 兼容对象；默认使用全局 localStorage，Node 测试可传入桩对象。
 * @returns 合法的 en/zh；读取失败、JSON 损坏、值非法或自动化运行时返回 en。
 * @example
 * readStoredLanguage({ getItem: () => '{"language":"zh"}' } as Storage); // 'zh'
 */
export function readStoredLanguage(storage?: Pick<Storage, 'getItem'>): Language {
  if (isAutomatedLanguageRun()) return 'en';
  try {
    const store = storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage);
    if (!store) return 'en';
    const raw = store.getItem('bs.prefs');
    if (!raw) return 'en';
    const prefs: unknown = JSON.parse(raw);
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return 'en';
    const value = (prefs as Record<string, unknown>)[STORAGE_KEY];
    return isLanguage(value) ? value : 'en';
  } catch {
    return 'en';
  }
}

/**
 * 判断用户是否已经主动确认过界面语言。
 *
 * 背景/约束：旧版本只保存 language，没有 languageChosen；只要存在合法 en/zh 就视为已有
 * 语言偏好，避免升级用户被重复打扰。新版本在用户选择后额外写入 languageChosen=true，
 * 且首次待选择期间不写默认 language。自动化环境始终视为已选择，防止弹窗干扰既有测试。
 *
 * @param storage 可选的 Storage 兼容对象；默认读取浏览器 localStorage，Node 测试可传入桩对象。
 * @returns 合法 language、languageChosen=true 或自动化运行时返回 true；无语言偏好或存储不可读时返回 false。
 * @example
 * hasChosenLanguage({ getItem: () => '{"language":"zh"}' } as Storage); // true（兼容旧版偏好）
 * hasChosenLanguage({ getItem: () => '{}' } as Storage); // false
 */
export function hasChosenLanguage(storage?: Pick<Storage, 'getItem'>): boolean {
  if (isAutomatedLanguageRun()) return true;
  try {
    const store = storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage);
    if (!store) return false;
    const raw = store.getItem('bs.prefs');
    if (!raw) return false;
    const prefs: unknown = JSON.parse(raw);
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return false;
    const record = prefs as Record<string, unknown>;
    return record[CHOICE_STORAGE_KEY] === true || isLanguage(record[STORAGE_KEY]);
  } catch {
    return false;
  }
}

/** 当前界面语言 signal；模块加载时读取偏好，默认 English。 */
export const locale = signal<Language>(readStoredLanguage());

/** 当前浏览器是否仍需显示首次语言选择；自动化环境和已有合法语言偏好时为 false。 */
export const languageChoicePending = signal<boolean>(!hasChosenLanguage());

/**
 * 切换当前语言，并结束“首次尚未选择”的状态。
 *
 * 背景/约束：只接受 en/zh；持久化由 index.ts 的专用 effect 完成。用户在首次语言页或菜单中
 * 主动选择后，languageChoicePending 立即变为 false；非法输入不改变语言，也不视为已确认。
 * 自动化环境中仍允许测试显式切换，但不会写入 bs.prefs。
 *
 * @param language 目标语言；运行时非法值会被拒绝。
 * @returns 设置成功返回 true；非法输入返回 false 且保持原语言和待选择状态不变。
 * @example
 * setLanguage('zh'); // true，中文界面并确认语言选择
 * setLanguage('fr' as Language); // false
 */
export function setLanguage(language: Language): boolean {
  if (!isLanguage(language)) return false;
  locale.value = language;
  languageChoicePending.value = false;
  return true;
}

/**
 * 按指定语言取得原始消息模板，不做插值。
 *
 * 背景/约束：英文词典是完整基准；中文缺失键回退英文，未知语言也回退英文。
 * 该函数是纯查询接口，可供后续模型助手入口在非组件代码中复用。
 *
 * @param language 查询语言；非法值按 English 处理。
 * @param key 消息键，例如 'library.search'；允许 string 以便插件扩展查询。
 * @returns 命中的字符串模板（可能含 | 单复数分支）；两种语言都缺键时返回 null。
 * @example
 * messageTemplate('zh', 'common.save'); // '保存'
 * messageTemplate('en', 'not.registered'); // null
 */
export function messageTemplate(language: Language | string, key: string): string | null {
  const table = language === 'zh' ? zh : en;
  const value = (table as Record<string, string | undefined>)[key]
    ?? (en as Record<string, string | undefined>)[key];
  return typeof value === 'string' ? value : null;
}

/**
 * 按语言格式化数字（库计数、模型数量等）。
 *
 * 背景/约束：仅用于展示，不参与搜索、排序或模型匹配；非法语言回退 en-US。
 *
 * @param value 待格式化数字；NaN/Infinity 交给 Number.toLocaleString 的既有行为。
 * @param language 可选语言；省略时读取当前 locale，'zh' 使用 zh-CN，其余使用 en-US。
 * @returns 带区域千位分隔符的数字字符串。
 * @example
 * formatNumber(95000, 'en'); // '95,000'
 * formatNumber(95000, 'zh'); // '95,000'
 */
export function formatNumber(value: number, language?: Language | string): string {
  const lang = language ?? locale.value;
  return value.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US');
}

/**
 * 格式化消息：插值、明确的 count 单复数选择与缺失键回退。
 *
 * 背景/约束：模板用 `{name}` 插值；含 `|` 时第一段用于 count === 1，第二段用于其他 count。
 * count 数字按语言区域格式化，其他数字参数直接转字符串。缺键不抛异常：先回退英文，仍缺失返回 key。
 * 缺失参数保留原占位符，便于测试和排查；此函数无副作用、不写存储。
 *
 * @param language 目标语言；非法值按 English 处理。
 * @param key 词典键，必须存在于英文基准才能通过一致性测试。
 * @param params 插值参数；count 为数字时参与单复数选择并按区域格式化，默认空对象。
 * @returns 格式化后的可见文本；英文和目标语言均缺键时返回 key。
 * @example
 * formatMessage('zh', 'library.modelCount', { count: 1 }); // '1 个模型'
 * formatMessage('en', 'library.modelCount', { count: 2 }); // '2 models'
 */
export function formatMessage(language: Language | string, key: string, params: MessageParams = {}): string {
  const template = messageTemplate(language, key);
  if (template === null) return key;
  const forms = template.split('|');
  const chosen = forms.length > 1 ? (Number(params.count) === 1 ? forms[0] : forms[1] ?? forms[0]) : template;
  return chosen.replace(/\{([A-Za-z0-9_]+)\}/g, (whole, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return whole;
    const value = params[name];
    if (value == null) return '';
    if (name === 'count' && typeof value === 'number') return formatNumber(value, language);
    return String(value);
  });
}

/**
 * 查询某语言是否缺少指定键，供一致性测试和后续插件检查使用。
 *
 * 背景/约束：只检查目标语言自身，不把英文回退算作中文已翻译；英文基准永远视为完整。
 *
 * @param language 要检查的语言；en 始终返回 false，非法语言按 en 处理。
 * @param key 消息键。
 * @returns 目标语言缺少该键返回 true；存在或查询 en 返回 false。
 * @example
 * missingIn('zh', 'common.save'); // false
 */
export function missingIn(language: Language | string, key: string): boolean {
  if (language !== 'zh') return false;
  return !Object.prototype.hasOwnProperty.call(zh, key);
}

/** 英文基准键集合，供测试、缺口扫描和工具枚举；只读，不应在运行时修改。 */
export const messageKeys = Object.keys(en) as (keyof typeof en)[];
