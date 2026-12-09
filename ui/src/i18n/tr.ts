/**
 * 旧组件的显式短语翻译接口。
 *
 * 背景/约束：大量存量组件直接写英文，逐个迁移到 en.ts/zh.ts 的命名键会同时修改两个大词典，
 * 容易在并行开发时冲突。tr() 以完整英文原文为键，从 phrases-*.json 读取中文，组件只需把
 * 静态文案或提示属性包一层 tr('...')。它不扫描 DOM，也不翻译用户电路、模型描述、SPICE、
 * 文件名或动态错误详情。
 *
 * 响应式：tr() 内部读取 locale signal。在 Preact 组件渲染期间调用时，切换语言会触发该组件
 * 重新渲染。在 useMemo 中调用时，调用方必须把 locale.value 加入依赖数组。
 */
import { locale } from './core';

/** 英文原文到中文译文的运行时只读映射。 */
const phrases = new Map<string, string>();

/**
 * 各业务领域维护的完整英文短句词典；文件名按 phrases-<领域>.json 约定。
 *
 * 背景/约束：Vite 在构建时会把 import.meta.glob(...) 这个宏调用整体替换为静态对象字面量，
 * 替换后浏览器里并不存在 import.meta.glob 函数。因此不能用
 * `typeof import.meta.glob === 'function'` 做运行时守卫——它在构建产物中恒为 false，
 * 短语表会变成空表，所有 tr() 都退回英文（曾导致指南工具栏和目录页整片未翻译）。
 * 这里把宏调用放进 try：Vite 构建时该调用已替换为对象，不会抛错；
 * Node 原生测试没有该宏，调用抛 TypeError 后由 catch 回退空表，并保持英文原文。
 */
let modules: Record<string, Record<string, unknown>> = {};
try {
  modules = import.meta.glob('./phrases-*.json', { eager: true, import: 'default' }) as Record<string, Record<string, unknown>>;
} catch {
  modules = {};
}

for (const table of Object.values(modules)) {
  for (const [english, chinese] of Object.entries(table)) {
    if (!english || typeof chinese !== 'string' || !chinese.trim()) continue;
    // 不同分片可能共享 Save、Cancel 等通用短语；先加载者优先，避免遍历顺序导致覆盖不稳定。
    if (!phrases.has(english)) phrases.set(english, chinese);
  }
}

/**
 * Advanced 计算器"检查"列表专用的中文短语表。
 *
 * 背景/约束：检查行由 label、value、limit、margin 四段短文本拼接而成，数值和单位会随输入变化，
 * 无法整句匹配；同时全局短语表里存在 high→高电平、low→低边 这类只在器件语境成立的短词，
 * 直接复用会把检查行译错。因此把检查行专用词条单独放在 calc-checks-*.json，只供 trCheck 查询。
 */
let checkTables: Record<string, Record<string, unknown>> = {};
try {
  checkTables = import.meta.glob('./calc-checks-*.json', { eager: true, import: 'default' }) as Record<string, Record<string, unknown>>;
} catch {
  checkTables = {};
}
const checkPhrases = new Map<string, string>();
for (const table of Object.values(checkTables)) {
  for (const [english, chinese] of Object.entries(table)) {
    if (!english || typeof chinese !== 'string' || !chinese.trim()) continue;
    if (!checkPhrases.has(english)) checkPhrases.set(english, chinese);
  }
}

/**
 * 翻译一条完整的静态界面短语。
 *
 * 背景/约束：只有当前语言为 zh 且 JSON 中存在非空译文时才返回中文；英文界面、缺失译文和
 * 空输入均返回英文原文。该函数不做单词替换、大小写变换或模板插值，因此不会破坏型号、
 * 数值、单位和占位符。动态句子请先在组件中组成完整英文模板，再使用 trf() 或现有 t()。
 *
 * @param english 完整英文界面原文，必须与 phrases JSON 的键逐字一致，包括标点和省略号。
 * @returns 中文译文；未命中或当前不是中文时返回传入的英文原文。
 * @example
 * tr('Save'); // 中文界面返回 '保存'
 * tr('LM358'); // 未收录，原样返回 'LM358'
 */
export function tr(english: string): string {
  if (locale.value !== 'zh' || !english) return english;
  return phrases.get(english) ?? english;
}

/**
 * 翻译带命名占位符的完整模板并插值。
 *
 * 背景/约束：仅支持 `{name}` 形式，避免调用方为了拼接语序而把句子拆碎。模板本身作为
 * phrases JSON 的键，译文中保留相同占位符。参数只做字符串插入，不执行 HTML。
 *
 * @param english 含 `{name}` 占位符的完整英文模板。
 * @param params 占位符值；缺失参数保留原占位符，null/undefined 替换为空字符串。
 * @returns 插值后的当前语言文本；模板未收录时使用英文原文插值。
 * @example
 * trf('Saved {name}', { name: 'divider.bsc' }); // 中文界面：'已保存 divider.bsc'
 */
export function trf(english: string, params: Record<string, string | number | null | undefined>): string {
  const template = tr(english);
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (whole, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return whole;
    const value = params[name];
    return value == null ? '' : String(value);
  });
}

/**
 * 判断某条英文短语是否已有中文译文，供完整性测试使用。
 *
 * @param english 完整英文原文。
 * @returns 已存在非空中文译文返回 true，否则返回 false。
 * @example
 * hasPhrase('Cancel'); // true（若短语表已收录）
 */
export function hasPhrase(english: string): boolean {
  return phrases.has(english);
}

/**
 * 翻译检查列表的一格文本，支持数值与单位原样保留。
 *
 * 背景/约束：检查行的文本由英文短句和动态数值拼成，如 "12.8 mA · max 30 mA"。
 * 先按整句查全局短语表与检查专用表；都未命中时，把文本切成"数字/单位"和"字母词组"两类片段，
 * 只翻译字母词组，数字、单位、符号和中文原样保留。逐词翻译仅使用检查专用表，
 * 避免误用全局的 high/low 等器件词条。
 *
 * @param text 单行检查文本（label、value、limit 或 margin）。
 * @returns 中文界面下的译文或部分译文；英文界面、空文本原样返回。
 * @example
 * trCheck('12.8 mA · max 30 mA'); // '12.8 mA · 最大 30 mA'
 * trCheck('Highest current vs LED rating'); // '最高电流与 LED 额定值'
 */
export function trCheck(text: string): string {
  if (locale.value !== 'zh' || !text) return text;
  const whole = checkPhrases.get(text) ?? phrases.get(text);
  if (whole) return whole;
  // 数字片段（含小数、紧跟的已知单位）不翻译；其余连续字母串按词组查询
  return text.replace(/(\d[\d.,]*\s*(?:(?:[kMGTmunµp]?(?:V|A|W|Ω|Hz|F|H|s|B|m|g|K)|dB[munµp]?|LSB|ppm|AWG|mil|mm|cm|in|%|°C|°F|rms|pk)(?![A-Za-z]))?|[A-Za-zµΩ°%][A-Za-zµΩ°%'.\-\/]*(?:\s+[A-Za-zµΩ°%][A-Za-zµΩ°%'.\-\/]*)*)/g, m => {
    const word = m.trim();
    if (!word) return m;
    const direct = checkPhrases.get(word);
    if (direct) return m.replace(word, direct);
    if (!/[A-Za-zµΩ°]/.test(word)) return m;
    const parts = word.split(/\s+/).map((w: string) => checkPhrases.get(w) ?? w).join(' ');
    return m.replace(word, parts);
  });
}
