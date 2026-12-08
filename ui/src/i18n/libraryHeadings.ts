/**
 * 器件库动态标题的格式化。
 *
 * 背景/约束：Library.tsx 的虚拟列表标题由运行时拼接，包含数量、分类名和模型来源，
 * 不能作为完整静态 JSON 键。本模块只识别固定的几种标题结构，翻译框架词并保留数字、
 * 分类原文和 ngspice/BSPART 等专有名词。未知标题原样返回，避免误翻译模型问题详情。
 */
import { locale } from './core';
import { tr, trf } from './tr';

/**
 * 翻译器件库分类名称，并兼容英文句子中的小写首字母。
 *
 * 背景/约束：英文分组搜索框会把 “Op-amps” 写成 “op-amps”，但 taxonomy 词条保留首字母大写。
 * 中文没有大小写变化，因此先按原文匹配，再尝试只把首字母大写后的词条；内部分类 ID 与筛选
 * 状态不经过本函数。未知分类原样返回，避免影响第三方扩展。
 *
 * @param text 原始英文分类名，可能已经经过 inText() 的首字母小写处理。
 * @returns 中文界面下返回命中的中文分类名；英文界面或未收录时返回原文。
 * @example
 * localizeCategoryName('op-amps'); // '运算放大器'（取决于实际词条）
 */
export function localizeCategoryName(text: string): string {
  if (locale.value !== 'zh' || !text) return text;
  const exact = tr(text);
  if (exact !== text) return exact;
  const capitalized = text.charAt(0).toUpperCase() + text.slice(1);
  const fallback = tr(capitalized);
  return fallback !== capitalized ? fallback : text;
}

/**
 * 本地化器件模型行的描述，同时保留厂商原始描述。
 *
 * 背景/约束：BSPART 是仓库内置且经过审核的少量器件，其 identity.description 可完整翻译；
 * 其余约数十万条记录来自厂商或第三方 SPICE 模型，可能包含型号、注释和识别噪声，不能逐句
 * 改写。因此厂商描述只替换应用追加的 “· N pins” 结构后缀。此函数不修改 Model.desc，
 * 原始英文仍用于模型匹配、校验、诊断和导出。
 *
 * @param desc 原始模型描述，可能为空。
 * @param dialect 模型格式；仅 BSPART 使用完整描述词条。
 * @returns 中文界面下的显示描述；英文界面或未收录文本回退原文。
 * @example
 * localizeModelDescription('Subcircuit · 8 pins', 'SPICE'); // '子电路 · 8 个引脚'
 */
export function localizeModelDescription(desc: string, dialect = ''): string {
  if (!desc || locale.value !== 'zh') return desc;
  if (dialect === 'BSPART') return tr(desc);
  // 内置目录模型（1N4007、保险丝等）的描述已收录在器件库短语表，可整句翻译；
  // 厂商模型的长注释通常不在表中，tr() 会原样返回，仍保持原文。
  const full = tr(desc);
  if (full !== desc) return full;
  const pins = /^(.*) · (\d+) pins$/.exec(desc);
  if (pins) return `${pins[1]} · ${trf('{count} pins', { count: pins[2] })}`;
  return desc === 'Subcircuit' ? tr(desc) : desc;
}

/**
 * 翻译器件库搜索结果或分组列表的标题。
 *
 * @param text 原始英文标题；也可能是已经通过 t() 生成的当前语言文本。
 * @returns 中文界面下返回本地化标题；英文界面或未识别结构返回原文。
 * @example
 * localizeLibraryHeading('Symbols · 4'); // '符号 · 4'
 * localizeLibraryHeading('Examples · 2 of 6 · E opens all');
 * // '示例 · 共 6 个，显示 2 个 · E 打开全部'
 */
export function localizeLibraryHeading(text: string): string {
  if (locale.value !== 'zh' || !text) return text;
  if (text === 'Part with this value') return tr(text);
  if (text.startsWith('Symbols · ')) return `${tr('Symbols')} · ${text.slice('Symbols · '.length)}`;
  if (text.startsWith('My parts · ')) return `${tr('My parts')} · ${text.slice('My parts · '.length)}`;
  if (text.startsWith('Part library · ')) return `${tr('Part library')} · ${text.slice('Part library · '.length)}`;
  if (text.startsWith('My models · ')) return `${tr('My models')} · ${text.slice('My models · '.length)}`;
  if (text.startsWith('Examples · ')) {
    const rest = text.slice('Examples · '.length);
    const limited = /^(\d+) of (\d+) · E opens all$/.exec(rest);
    if (limited) return trf('Examples · {shown} of {total} · E opens all', { shown: limited[1], total: limited[2] });
    const count = /^(\d+)$/.exec(rest);
    if (count) return trf('Examples · {count}', { count: count[1] });
    return `${tr('Examples')} · ${rest}`;
  }
  const loading = /^Loading the models of (.+)$/.exec(text);
  if (loading) return trf('Loading the models of {category}', { category: localizeCategoryName(loading[1]) });
  const noMatch = /^No model in (.+) matches$/.exec(text);
  if (noMatch) return trf('No model in {category} matches', { category: localizeCategoryName(noMatch[1]) });
  const noMatchQuery = /^No model matches [“"](.+)[”"]$/.exec(text);
  if (noMatchQuery) return trf('No model matches “{q}”', { q: noMatchQuery[1] });
  const catalogError = /^(\d+) catalog files? did not load, so some models are missing: (.*)$/.exec(text);
  if (catalogError) {
    const count = Number(catalogError[1]);
    const template = count === 1
      ? '{count} catalog file did not load, so some models are missing: {details}'
      : '{count} catalog files did not load, so some models are missing: {details}';
    return trf(template, { count: catalogError[1], details: catalogError[2] });
  }
  const models = /^Models · ([\d,]+)(?: parts, ([\d,]+) models)?(.*)$/.exec(text);
  if (models) {
    const loading = models[3];
    if (models[2]) return trf('Models · {parts} parts, {models} models', { parts: models[1], models: models[2] }) + loading;
    return trf('Models · {count}', { count: models[1] }) + loading;
  }
  const verified = /^Verified · (.*)$/.exec(text);
  if (verified) {
    const builtin = /^([\d,]+) built-in, /.exec(verified[1]);
    const run = /([\d,]+) run in ngspice$/.exec(verified[1]);
    if (run) {
      const builtinText = builtin ? trf('{count} built-in, ', { count: builtin[1] }) : '';
      return `${tr('Verified')} · ${builtinText}${trf('{count} run in ngspice', { count: run[1] })}`;
    }
    return `${tr('Verified')} · ${verified[1]}`;
  }
  return text;
}
