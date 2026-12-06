/**
 * 示例名称、描述和分类的显示层中文化。
 *
 * 背景/约束：examples/index.json 是搜索、校验和电路加载共用的原始数据，不能直接改写，
 * 否则会破坏英文搜索、模型标签、测试基线和示例文件定位。本模块只在渲染与搜索时按示例
 * 文件路径查询中文译文；型号、数值、单位、引脚名和 SPICE 内容保留在原文中。
 * 五个 JSON 分片由人工翻译流程生成，使用 import.meta.glob 聚合，避免手工维护大型对象。
 */
import type { ExampleEntry } from '@/panels/examples/data';
import { locale } from './core';

/** 单条示例的中文名称与描述；字段缺失时回退对应的英文原始字段。 */
interface ExampleTranslation {
  name?: string;
  description?: string;
}

/** 译文分片的路径到条目映射；键通常形如 basics/voltage-divider.bsc。 */
type TranslationTable = Record<string, ExampleTranslation>;

const modules = import.meta.glob('./examples-zh-*.json', { eager: true, import: 'default' }) as Record<string, TranslationTable>;

/** 合并全部译文分片；不同分片按文件名顺序加载，正常构建时键集合互不重叠。 */
const translations: TranslationTable = Object.assign({}, ...Object.values(modules));

/** 分类英文名到中文名的固定映射；分类属于界面导航，不参与示例文件路径解析。 */
const CATEGORY_ZH: Readonly<Record<string, string>> = {
  Audio: '音频',
  Basics: '基础电路',
  'Batteries and charging': '电池与充电',
  'Charge pumps': '电荷泵',
  'Combinational logic': '组合逻辑',
  'Control systems': '控制系统',
  'Counters and registers': '计数器与寄存器',
  'Data converters': '数据转换器',
  'Digital and mixed': '数字与混合电路',
  'Digital control': '数字控制',
  'Diode circuits': '二极管电路',
  'Discrete data converters': '分立式数据转换器',
  'Discrete switching regulators': '分立式开关稳压器',
  Displays: '显示电路',
  Electromechanical: '机电与电机',
  Filters: '滤波器',
  'Gate-level logic': '门级逻辑',
  'Hobby circuits': '趣味电路',
  Interface: '接口电路',
  'LED drivers': 'LED 驱动',
  'Latches and flip-flops': '锁存器与触发器',
  'Linear regulators': '线性稳压器',
  'Logic families': '逻辑系列',
  'Mixed-signal': '混合信号',
  Motors: '电机',
  'Op-amp circuits': '运算放大器电路',
  Oscillators: '振荡器',
  'PLL and clocking': '锁相环与时钟',
  'Power and drives': '电源与驱动',
  'Power management': '电源管理',
  Protection: '保护电路',
  RF: '射频',
  Sensors: '传感器',
  'State machines': '状态机',
  'Switching converters': '开关转换器',
  Timing: '定时电路',
  Transformers: '变压器',
  'Transistor amplifiers': '晶体管放大器',
  'Transmission lines': '传输线',
  'Vendor-chip regulators': '厂商芯片稳压器',
  Other: '其他',
};

/**
 * 规范化示例路径，得到译文表使用的相对键。
 *
 * 背景/约束：Web 索引使用 examples/ 前缀，桌面端可能返回绝对路径，Windows 还使用反斜杠。
 * 统一斜杠并去掉开头的 examples/ 后，才能用同一套译文覆盖两种数据来源。
 *
 * @param path 示例条目的原始路径，可以是相对路径、URL 路径或 Windows 绝对路径。
 * @returns 去掉 examples/ 前缀、统一为正斜杠的路径；空字符串仍返回空字符串。
 * @example
 * normalizeExamplePath('examples/basics/voltage-divider.bsc');
 * // 'basics/voltage-divider.bsc'
 */
function normalizeExamplePath(path: string): string {
  return String(path ?? '').replace(/\\/g, '/').replace(/^examples\//, '');
}

/**
 * 按路径查找示例中文译文，并兼容桌面绝对路径。
 *
 * 背景/约束：桌面 listExamples 可能给出完整安装目录，无法直接命中相对键。除完整规范化路径外，
 * 再尝试最后两级目录/文件名（与索引的 category/file 结构一致）以及纯文件名。纯文件名只作为
 * 最后回退，因为不同分类可能存在同名示例。
 *
 * @param path 示例原始路径。
 * @returns 命中的译文条目；未收录或路径为空时返回 null，不抛异常。
 * @example
 * findTranslation('C:/app/examples/basics/voltage-divider.bsc')?.name;
 * // '带负载的分压器'（若该条已有译文）
 */
function findTranslation(path: string): ExampleTranslation | null {
  const normalized = normalizeExamplePath(path);
  if (!normalized) return null;
  const direct = translations[normalized];
  if (direct) return direct;
  const parts = normalized.split('/');
  for (const depth of [2, 1]) {
    if (parts.length >= depth) {
      const candidate = parts.slice(-depth).join('/');
      const hit = translations[candidate];
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * 获取示例的显示名称。
 *
 * 背景/约束：中文译文只改变显示层，不修改 ExampleEntry.name，因此打开标签页、命令和测试
 * 仍可使用原始英文名称。译文为空或当前为英文界面时由调用方决定是否使用本函数的回退值。
 *
 * @param example 示例索引条目，至少包含 path 与原始 name。
 * @returns 已收录的中文名称，否则返回原始英文名称。
 * @example
 * exampleDisplayName({ path: 'basics/voltage-divider.bsc', name: 'Voltage divider with load', description: '', category: 'Basics' });
 */
export function exampleDisplayName(example: ExampleEntry): string {
  if (locale.value !== 'zh') return example.name;
  return findTranslation(example.path)?.name || example.name;
}

/**
 * 获取示例的显示描述。
 *
 * 背景/约束：保留完整英文描述作为缺失译文时的回退，不截断原始数据；列表首句截取仍由
 * Examples.tsx 在显示译文之后执行，因此中文标点也能正确参与摘要。
 *
 * @param example 示例索引条目。
 * @returns 已收录的中文描述，否则返回原始英文描述。
 * @example
 * exampleDescription(example); // 'R1 和 R2 将 10 V 减半……'
 */
export function exampleDescription(example: ExampleEntry): string {
  if (locale.value !== 'zh') return example.description;
  return findTranslation(example.path)?.description || example.description;
}

/**
 * 获取示例分类的显示名称。
 *
 * 背景/约束：分类英文名同时是 exCategory 状态和菜单命令 ID，不能直接替换状态值；本函数只用于
 * 标签、菜单等展示位置。未知分类保留英文，避免阻断第三方新增分类。
 *
 * @param category 原始英文分类名。
 * @returns 已知分类的中文名；未知分类返回原值，空值返回“其他”。
 * @example
 * exampleCategoryName('Op-amp circuits'); // '运算放大器电路'
 */
export function exampleCategoryName(category: string): string {
  if (locale.value !== 'zh') return category || 'Other';
  if (!category) return CATEGORY_ZH.Other;
  return CATEGORY_ZH[category] ?? category;
}

/**
 * 构造示例搜索使用的双语文本。
 *
 * 背景/约束：中文用户会输入中文名称、描述或分类，英文用户和既有 e2e 测试仍输入英文。
 * 将原文与译文同时纳入搜索可兼容两种输入；路径和标签也保留，便于按文件名、芯片标签查找。
 *
 * @param example 示例索引条目。
 * @returns 包含原始及中文名称、描述、分类、标签和路径的搜索字符串；调用方再统一转小写。
 * @example
 * exampleSearchText(example).includes('分压器'); // true（有译文时）
 */
export function exampleSearchText(example: ExampleEntry): string {
  return [
    example.name,
    exampleDescription(example),
    example.description,
    example.category,
    exampleCategoryName(example.category),
    ...(example.tags ?? []),
    example.path,
  ].join(' ');
}
