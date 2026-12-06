// 相似模型派生：把用户确认的参数变更转换为独立的 generic.device .bspart 文档。
// 这里不写存储、不访问网络；实际保存仍由 saveUserPart() 调用 bspartToDraft() 做完整校验。

/** 参数定义的最小结构，兼容 inspector/params.ts 中的 ParamDef。 */
export interface ChangeParamDef {
  key: string;
  /** 厂商目录中可能出现的同义键，例如 cjo 对应 cj0。 */
  aliases?: string[];
  unit?: string;
  options?: string[];
  min?: number;
  max?: number;
  text?: boolean;
  /** 曲线/复杂编辑字段标记；存在时助手不得复制或修改其数组数据。 */
  curve?: unknown;
  limit?: { gt?: number; ge?: number; le?: number; int?: boolean };
}

/** 一项已解析的参数修改；value 为 SI 数值或受控枚举字符串。 */
export interface ParameterChange {
  key: string;
  value: number | string;
  raw: string;
}

/** 自然语言改模解析结果；errors 非空时调用方不得保存。 */
export interface ParsedChanges {
  changes: ParameterChange[];
  errors: string[];
}

/** 派生文件输入；sourceParams 通常来自 placementOf()，但其中的厂商引用不会被复制。 */
export interface DerivedPartOptions {
  mpn: string;
  sourceMpn: string;
  sourceManufacturer?: string;
  type: string;
  variant?: string;
  sourceParams: Record<string, unknown>;
  defs: readonly ChangeParamDef[];
  changes: readonly ParameterChange[];
  existingNames: readonly string[];
  note?: string;
}

/** 参数差异行；before 为 undefined 表示新增键。 */
export interface ParamDiffRow {
  key: string;
  before: number | string | null | undefined;
  after: number | string;
}

/** 常见自然语言参数别名；最终是否可使用由当前器件的 defs 决定。 */
const ALIASES: Record<string, string[]> = {
  输出电压: ['vout', 'vset', 'vref', 'v'],
  输出: ['vout', 'vset', 'vref'],
  反馈电压: ['vref', 'vfb'],
  参考电压: ['vref', 'v'],
  电压: ['v', 'vout', 'vset', 'vref'],
  电阻: ['r'],
  阻值: ['r'],
  电容: ['c'],
  容量: ['c'],
  电感: ['l'],
  电感量: ['l'],
  电流: ['i', 'ilim', 'iout'],
  限流: ['ilim', 'ilimit'],
  电流限制: ['ilim', 'ilimit'],
  频率: ['freq', 'fsw', 'f0'],
  开关频率: ['fsw', 'freq'],
  增益: ['gain'],
  带宽: ['gbw'],
  压摆率: ['slew'],
  迟滞: ['hyst'],
  阈值: ['vth', 'vto', 'vref'],
  开启电压: ['von', 'vth', 'vto'],
  关断电压: ['voff', 'vto'],
  导通电阻: ['ron', 'rds_on', 'rd'],
  静态电流: ['iq'],
  效率: ['eff'],
};

/** 明确禁止带入派生模型的厂商文件、网络/更新或仿真控制键；未知键同样不会复制。 */
const OMIT_KEYS = new Set(['lib', 'libSource', 'modelId', 'modelLine', 'modelText', 'model', 'pinmap', 'equiv', 'spice', 'sha256', 'file', 'path']);

/**
 * 规范化型号用于重名比较，保留字母、数字以及 . _ + -，忽略大小写和首尾空白。
 *
 * 背景/约束：只用于用户零件名比较；文件名由既有 userlib 规则生成，不能用本函数代替路径安全处理。
 *
 * @param value 任意型号或名称。
 * @returns 去除首尾空白并转小写的字符串；非字符串输入返回空字符串。
 * @throws 不抛异常。
 * @example
 * normaliseMpn(' LM358 '); // 'lm358'
 */
function normaliseMpn(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * 将自然语言别名或显式参数键解析为当前器件真实存在的唯一键。
 *
 * 背景/约束：同一别名可能对应 vout/vset/vref；只有当前参数表中唯一候选时才自动选择，避免误改。
 *
 * @param phrase 修改语句中分隔符前的文本，例如“输出电压”或“set vout”。
 * @param defs 当前器件经过适用条件过滤的参数定义。
 * @returns 唯一参数键；存在多个候选或不存在时返回 undefined。
 * @throws 不抛异常。
 * @example
 * resolveParameterKey('输出电压', [{ key: 'vset' }]); // 'vset'
 */
function resolveParameterKey(phrase: string, defs: readonly ChangeParamDef[]): string | undefined {
  const lower = phrase.toLowerCase();
  // 显式键必须作为完整标识符出现；按 key 长度降序匹配，避免 r 抢先命中 r_end、l 抢先命中 ld 等前缀键。
  const explicit = [...defs]
    .map(d => d.key)
    .sort((a, b) => b.length - a.length)
    .find(key => new RegExp(`(^|[^a-z0-9_])${key.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9_]|$)`).test(lower));
  if (explicit) return explicit;
  const candidates = new Set<string>();
  for (const [alias, keys] of Object.entries(ALIASES)) {
    if (!phrase.includes(alias)) continue;
    for (const key of keys) if (defs.some(d => d.key === key)) candidates.add(key);
  }
  if (candidates.size === 1) return [...candidates][0];
  return undefined;
}

/**
 * 识别助手允许的显式单位及其物理量纲。
 *
 * 背景/约束：数值在引擎内部使用 SI 基准单位，界面参数定义的 unit 用于量纲核对。
 * mΩ 与 MΩ 不能仅靠 lowerCase 区分，因此这两个写法在进入小写表之前单独处理。
 * 中文单位只支持常见电压、电流、电阻、电容、电感、频率、功率和时间写法；
 * 不支持的单位返回 undefined，由调用方拒绝，而不是把数字静默当成另一个量纲。
 *
 * @param unit 已去除首尾空白的单位文本；空字符串不由本函数处理。
 * @returns 量纲名称和相对 SI 基准的换算因子；无法识别时返回 undefined。
 * @throws 不抛异常；输入不是字符串时按无法识别处理。
 * @example
 * recognisedUnit('mV'); // { dimension: 'voltage', factor: 0.001 }
 * recognisedUnit('千欧'); // { dimension: 'resistance', factor: 1000 }
 */
function recognisedUnit(unit: string): { dimension: string; factor: number } | undefined {
  if (typeof unit !== 'string') return undefined;
  const u = uNormalise(unit);
  if (u === 'MΩ' || u === 'Mω') return { dimension: 'resistance', factor: 1e6 };
  if (u === 'mΩ' || u === 'mω') return { dimension: 'resistance', factor: 1e-3 };
  // 大写 M 是兆（1e6），小写 m 是毫（1e-3）。MV/MA/MW 小写后与 mv/ma/mw 相同，
  // 若不在这里先判定，5MV 会被静默换算成 0.005V。mHz 同理需要单独保留毫赫。
  const megaDims: Record<string, string> = { V: 'voltage', A: 'current', W: 'power' };
  const mega = u.length === 2 && u[0] === 'M' ? megaDims[u.slice(1)] : undefined;
  if (mega) return { dimension: mega, factor: 1e6 };
  if (u === 'mHz') return { dimension: 'frequency', factor: 1e-3 };
  const factors: Record<string, { dimension: string; factor: number }> = {
    v: { dimension: 'voltage', factor: 1 }, mv: { dimension: 'voltage', factor: 1e-3 }, uv: { dimension: 'voltage', factor: 1e-6 }, nv: { dimension: 'voltage', factor: 1e-9 }, kv: { dimension: 'voltage', factor: 1e3 },
    伏: { dimension: 'voltage', factor: 1 }, 伏特: { dimension: 'voltage', factor: 1 }, 毫伏: { dimension: 'voltage', factor: 1e-3 }, 微伏: { dimension: 'voltage', factor: 1e-6 }, 千伏: { dimension: 'voltage', factor: 1e3 },
    a: { dimension: 'current', factor: 1 }, ma: { dimension: 'current', factor: 1e-3 }, ua: { dimension: 'current', factor: 1e-6 }, na: { dimension: 'current', factor: 1e-9 },
    安: { dimension: 'current', factor: 1 }, 安培: { dimension: 'current', factor: 1 }, 毫安: { dimension: 'current', factor: 1e-3 }, 微安: { dimension: 'current', factor: 1e-6 }, 纳安: { dimension: 'current', factor: 1e-9 },
    ohm: { dimension: 'resistance', factor: 1 }, ω: { dimension: 'resistance', factor: 1 }, kω: { dimension: 'resistance', factor: 1e3 }, kohm: { dimension: 'resistance', factor: 1e3 },
    欧: { dimension: 'resistance', factor: 1 }, 欧姆: { dimension: 'resistance', factor: 1 }, 毫欧: { dimension: 'resistance', factor: 1e-3 }, 千欧: { dimension: 'resistance', factor: 1e3 }, 兆欧: { dimension: 'resistance', factor: 1e6 },
    f: { dimension: 'capacitance', factor: 1 }, uf: { dimension: 'capacitance', factor: 1e-6 }, nf: { dimension: 'capacitance', factor: 1e-9 }, pf: { dimension: 'capacitance', factor: 1e-12 },
    法: { dimension: 'capacitance', factor: 1 }, 法拉: { dimension: 'capacitance', factor: 1 }, 微法: { dimension: 'capacitance', factor: 1e-6 }, 纳法: { dimension: 'capacitance', factor: 1e-9 }, 皮法: { dimension: 'capacitance', factor: 1e-12 },
    h: { dimension: 'inductance', factor: 1 }, uh: { dimension: 'inductance', factor: 1e-6 }, nh: { dimension: 'inductance', factor: 1e-9 }, mh: { dimension: 'inductance', factor: 1e-3 },
    亨: { dimension: 'inductance', factor: 1 }, 亨利: { dimension: 'inductance', factor: 1 }, 微亨: { dimension: 'inductance', factor: 1e-6 }, 毫亨: { dimension: 'inductance', factor: 1e-3 },
    hz: { dimension: 'frequency', factor: 1 }, khz: { dimension: 'frequency', factor: 1e3 }, mhz: { dimension: 'frequency', factor: 1e6 }, ghz: { dimension: 'frequency', factor: 1e9 },
    赫: { dimension: 'frequency', factor: 1 }, 赫兹: { dimension: 'frequency', factor: 1 }, 千赫: { dimension: 'frequency', factor: 1e3 }, 兆赫: { dimension: 'frequency', factor: 1e6 }, 吉赫: { dimension: 'frequency', factor: 1e9 },
    w: { dimension: 'power', factor: 1 }, mw: { dimension: 'power', factor: 1e-3 }, kw: { dimension: 'power', factor: 1e3 },
    瓦: { dimension: 'power', factor: 1 }, 瓦特: { dimension: 'power', factor: 1 }, 毫瓦: { dimension: 'power', factor: 1e-3 }, 千瓦: { dimension: 'power', factor: 1e3 },
    s: { dimension: 'time', factor: 1 }, ms: { dimension: 'time', factor: 1e-3 }, us: { dimension: 'time', factor: 1e-6 }, ns: { dimension: 'time', factor: 1e-9 }, ps: { dimension: 'time', factor: 1e-12 },
    秒: { dimension: 'time', factor: 1 }, 毫秒: { dimension: 'time', factor: 1e-3 }, 微秒: { dimension: 'time', factor: 1e-6 }, 纳秒: { dimension: 'time', factor: 1e-9 },
    '%': { dimension: 'percent', factor: 1 },
  };
  return factors[u.toLowerCase()];
}

/**
 * 规范化单位中的空白和希腊字母写法。
 *
 * 用途：统一 µ/μ 与空格，避免同一单位因 Unicode 不同而无法识别。
 * 背景：只做保守字符替换，不进行 lowerCase，以保留 MΩ/mΩ 的大小写区别。
 * 参数：unit，原始单位文本。
 * 返回值：去除全部空白并把 μ 统一为 µ 的字符串。
 * 异常：非字符串输入会按 String(unit) 转换；调用方应传字符串。
 * 示例：uNormalise(' 10 kΩ ') 不适用，因为本函数只接收单位；uNormalise('k Ω') 返回 'kΩ'。
 */
function uNormalise(unit: string): string {
  return unit.replace(/\s+/g, '').replace(/μ/g, 'µ');
}

/**
 * 将带单位的数值换算为仿真器使用的 SI 数值，并核对参数物理量纲。
 *
 * 背景/约束：空单位保留既有“直接填写 SI 数值”的契约。显式单位必须同时被识别且与
 * definition.unit 的量纲一致，因此 r=5V、vset=500mA 会被拒绝。百分比只允许用于百分比字段。
 *
 * @param value 数值部分，可为负数或科学计数法。
 * @param unit 原始单位文本，例如 V、mV、kΩ、pF、MHz、毫伏；空字符串表示无换算。
 * @param definition 当前参数定义，用于核对量纲；显式单位存在时必须提供可识别的 unit。
 * @returns 换算后的有限数值；单位未知、量纲不匹配或结果非有限时返回 undefined。
 * @throws 不抛异常。
 * @example
 * scaleParameterValue(3.3, 'V', { key: 'vset', unit: 'V' }); // 3.3
 * scaleParameterValue(10, '千欧', { key: 'r', unit: 'Ω' }); // 10000
 * scaleParameterValue(5, 'V', { key: 'r', unit: 'Ω' }); // undefined
 */
function scaleParameterValue(value: number, unit: string, definition?: ChangeParamDef): number | undefined {
  if (!Number.isFinite(value)) return undefined;
  const u = uNormalise(unit ?? '');
  if (u === '') return value;
  const input = recognisedUnit(u);
  const expected = recognisedUnit(definition?.unit ?? '');
  if (!input || !expected || input.dimension !== expected.dimension) return undefined;
  const result = value * input.factor;
  return Number.isFinite(result) ? result : undefined;
}

/**
 * 解析“把输出电压改为 5V”“vset=5.2”等受控参数修改语句。
 *
 * 背景/约束：只识别明确的修改分隔符，不把“寻找 3.3V LDO”当成修改；不会执行任何表达式、
 * 脚本或模型文本。多个修改可使用逗号、“和”或 and 分隔。未知或歧义参数进入 errors。
 *
 * @param query 用户的原始修改要求，最长处理前 500 个字符。
 * @param defs 当前器件适用的参数定义；重复 key 以第一条为准。
 * @returns 成功解析的 changes 与逐段错误；errors 非空时调用方必须阻止保存。
 * @throws 不抛异常；非法数值和单位通过 errors 返回。
 * @example
 * parseChangeRequest('把输出电压改为 5V', [{ key: 'vset', unit: 'V' }]);
 * // changes[0].key === 'vset'，value === 5
 */
export function parseChangeRequest(query: string, defs: readonly ChangeParamDef[]): ParsedChanges {
  const changes: ParameterChange[] = [];
  const errors: string[] = [];
  const text = typeof query === 'string' ? query.slice(0, 500) : '';
  // 单位字符必须包含中文，否则“5毫伏”只会匹配到数字并把剩余文字静默丢弃。
  const re = /([a-zA-Z_][a-zA-Z0-9_]{0,31}|[\u4e00-\u9fff]{2,20})\s*(?:改为|改成|设为|设置为|调整为|=|to)\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)\s*([a-zA-ZµμΩω%/\u4e00-\u9fff]*)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const phrase = match[1].replace(/^(?:请|把|将|让|使)/, '');
    const key = resolveParameterKey(phrase, defs);
    if (!key) {
      errors.push(`无法唯一确定参数“${phrase}”；请使用界面中的参数键=值形式。`);
      continue;
    }
    const definition = defs.find(d => d.key === key);
    const rawNumber = Number(match[2]);
    const scaled = scaleParameterValue(rawNumber, match[3], definition);
    if (scaled === undefined) {
      errors.push(`参数 ${key} 的单位“${match[3]}”无法安全换算。`);
      continue;
    }
    changes.push({ key, value: scaled, raw: match[0].trim() });
  }
  if (!changes.length && !errors.length && /(?:改为|改成|设为|设置为|调整为|=|\bto\b)/i.test(text)) errors.push('没有识别出可修改的参数；请从参数表选择键并使用“参数=数值”。');
  return { changes, errors };
}

/**
 * 将厂商别名规范化为当前参数表的正式键，避免 cjo/cj0 在派生文档中重复。
 *
 * 背景/约束：只在当前 defs 明确声明 aliases 时转换，不根据名称相似性猜测；若同一正式键同时存在
 * 正式值和别名值，正式值优先，修改值最后覆盖。该函数只返回新对象，不修改 sourceParams。
 *
 * @param sourceParams 原放置参数，可能包含 null、对象、厂商引用和别名。
 * @param defs 当前器件适用的参数定义。
 * @returns 仅包含正式键原值的新记录；未知键、null 和对象值不在这里处理，而由 buildDerivedPart 过滤。
 * @throws 不抛异常；sourceParams 为 null 或非对象时按空记录处理。
 * @example
 * canonicalParams({ cjo: 1e-12 }, [{ key: 'cj0', aliases: ['cjo'] }]);
 * // { cj0: 1e-12 }
 */
export function canonicalParams(sourceParams: Record<string, unknown> | null | undefined, defs: readonly ChangeParamDef[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const source = sourceParams && typeof sourceParams === 'object' ? sourceParams : {};
  for (const def of defs) {
    if (def.key in source) out[def.key] = source[def.key];
    else for (const alias of def.aliases ?? []) if (alias in source) { out[def.key] = source[alias]; break; }
  }
  return out;
}

/**
 * 按当前参数定义校验一组修改，检查未知键、选项、数值范围和整数限制。
 *
 * 背景/约束：min/max 来自界面参数表，limit 表达开区间等额外约束；未声明范围的数值键仍要求有限。
 * 该函数不修改输入，也不检查电路级合理性或仿真收敛，因此通过不等于新模型可正常工作。
 *
 * @param changes 待写入的参数修改。
 * @param defs 当前器件适用的参数定义。
 * @returns 错误字符串数组；空数组表示通过本层 schema 校验。
 * @throws 不抛异常；非数字、NaN、Infinity 和越界值均转为错误。
 * @example
 * validateParameterChanges([{ key: 'vset', value: 5, raw: '5V' }], [{ key: 'vset', min: 0 }]);
 */
export function validateParameterChanges(changes: readonly ParameterChange[], defs: readonly ChangeParamDef[]): string[] {
  const errors: string[] = [];
  for (const change of changes) {
    const def = defs.find(d => d.key === change.key);
    if (!def) {
      errors.push(`参数 ${change.key} 不在当前器件的可编辑参数表中。`);
      continue;
    }
    if (def.curve || (def.text && !def.options?.length)) {
      errors.push(`参数 ${change.key} 是自由文本、曲线或复杂数据，不能由模型助手修改。`);
      continue;
    }
    if (typeof change.value === 'string') {
      if (!def.options?.includes(change.value)) errors.push(`参数 ${change.key} 只允许：${def.options?.join(', ') ?? '文本值'}。`);
      continue;
    }
    if (def.options?.length) {
      errors.push(`参数 ${change.key} 是枚举，必须使用允许的字符串值。`);
      continue;
    }
    if (typeof change.value !== 'number' || !Number.isFinite(change.value)) {
      errors.push(`参数 ${change.key} 必须是有限数值。`);
      continue;
    }
    if (def.min !== undefined && change.value < def.min) errors.push(`参数 ${change.key}=${change.value} 小于最小值 ${def.min}。`);
    if (def.max !== undefined && change.value > def.max) errors.push(`参数 ${change.key}=${change.value} 大于最大值 ${def.max}。`);
    const limit = def.limit;
    if (limit?.gt !== undefined && !(change.value > limit.gt)) errors.push(`参数 ${change.key} 必须大于 ${limit.gt}。`);
    if (limit?.ge !== undefined && change.value < limit.ge) errors.push(`参数 ${change.key} 必须大于等于 ${limit.ge}。`);
    if (limit?.le !== undefined && change.value > limit.le) errors.push(`参数 ${change.key} 必须小于等于 ${limit.le}。`);
    if (limit?.int && !Number.isInteger(change.value)) errors.push(`参数 ${change.key} 必须是整数。`);
  }
  return errors;
}

/**
 * 校验派生模型的新 MPN，并确保它不与现有用户零件或本次提供的目录名称重名。
 *
 * 背景/约束：禁止空白、路径分隔符、控制字符和点路径，避免把型号解释为文件路径；允许字母数字及 . _ + -。
 * 本函数只比较名称，不替代 saveUserPart() 的实际存储唯一性策略。
 *
 * @param mpn 用户输入的新型号。
 * @param existingNames 已有用户零件和当前可见目录型号集合。
 * @returns 去除首尾空白后的合法 MPN。
 * @throws 当名称为空、超过 64 字符、含非法字符或重名时抛出 Error。
 * @example
 * validateNewMpn('LM358-CUSTOM', ['LM358']); // 'LM358-CUSTOM'
 */
export function validateNewMpn(mpn: string, existingNames: readonly string[]): string {
  const name = typeof mpn === 'string' ? mpn.trim() : '';
  if (!name) throw new Error('新型号不能为空。');
  if (name.length > 64) throw new Error('新型号最长 64 个字符。');
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(name) || name === '.' || name === '..' || name.includes('..')) throw new Error('新型号只能以字母或数字开头，并包含字母、数字、点、下划线、加号或连字符；不得包含路径片段。');
  const target = normaliseMpn(name);
  if (existingNames.some(existing => normaliseMpn(existing) === target)) throw new Error(`型号 ${name} 已存在；请使用新的唯一名称，避免覆盖或混淆。`);
  return name;
}

/**
 * 为候选型号生成不冲突的默认派生名称。
 *
 * 背景/约束：只在内存中尝试有限次；若已有大量同名后缀，使用时间相关后缀，仍由 validateNewMpn 复核。
 *
 * @param sourceMpn 原模型 MPN。
 * @param existingNames 已占用名称集合。
 * @returns 类似 LM358-CUSTOM 或 LM358-CUSTOM-2 的唯一名称；原 MPN 过长时截断到 52 字符。
 * @throws 不主动抛异常；sourceMpn 不是字符串时使用 MODEL。
 * @example
 * suggestedMpn('LM358', ['LM358-CUSTOM']); // 'LM358-CUSTOM-2'
 */
export function suggestedMpn(sourceMpn: string, existingNames: readonly string[]): string {
  const base = (typeof sourceMpn === 'string' && /^[A-Za-z0-9]/.test(sourceMpn) ? sourceMpn : 'MODEL').slice(0, 52);
  const used = new Set(existingNames.map(normaliseMpn));
  const first = `${base}-CUSTOM`;
  if (!used.has(normaliseMpn(first))) return first;
  for (let i = 2; i < 10000; i++) {
    const candidate = `${first}-${i}`.slice(0, 64);
    if (!used.has(normaliseMpn(candidate))) return candidate;
  }
  return `${base}-CUSTOM-${Date.now().toString(36)}`.slice(0, 64);
}

/**
 * 比较原实时参数与最终参数，生成保存前差异列表。
 *
 * 背景/约束：只比较本次允许编辑的键和实际变更；对象、数组及厂商引用不参与比较，避免泄露大段模型正文。
 *
 * @param before 原放置参数。
 * @param after 应用修改后的参数。
 * @param defs 当前参数定义，用于限定比较范围。
 * @returns 按键排序的差异行；值相同的键不返回。
 * @throws 不抛异常；before 或 after 为 null 时按空对象处理。
 * @example
 * diffParams({ vset: 3.3 }, { vset: 5 }, defs); // before=3.3, after=5
 */
export function diffParams(before: Record<string, unknown> | null | undefined, after: Record<string, unknown>, defs: readonly ChangeParamDef[]): ParamDiffRow[] {
  const rows: ParamDiffRow[] = [];
  for (const def of defs) {
    const oldValue = before?.[def.key] as number | string | null | undefined;
    const newValue = after[def.key];
    if (oldValue === newValue) continue;
    if (typeof newValue !== 'number' && typeof newValue !== 'string') continue;
    rows.push({ key: def.key, before: oldValue, after: newValue });
  }
  return rows.sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * 创建经过 allowlist 过滤和参数校验的独立派生 .bspart 文档。
 *
 * 背景/约束：只复制当前参数表内的有限数值和合法枚举字符串，不复制厂商 SPICE 文件、模型正文、
 * 引脚映射、等效模型、代码或路径。新文档使用 generic.device 和应用现有默认器件符号；不支持直接派生
 * subckt，因为其自定义引脚顺序需要单独映射。返回对象尚未写入磁盘，也尚未完成 bspartToDraft 全量校验。
 *
 * @param options 新型号、原模型、器件类型、原参数、参数定义、修改和重名集合。
 * @returns 可交给 saveUserPart() 的 JSON 兼容 .bspart 对象。
 * @throws 新型号非法/重名、subckt 暂不支持、参数校验失败或没有实际修改时抛出 Error。
 * @example
 * const doc = buildDerivedPart({ mpn: 'LM358-CUSTOM', sourceMpn: 'LM358', type: 'opamp',
 *   sourceParams: { gbw: 1e6, lib: 'vendor.lib' }, defs, changes: [], existingNames: [] });
 * // doc.model.live.p 不含 lib
 */
export function buildDerivedPart(options: DerivedPartOptions): Record<string, unknown> {
  const name = validateNewMpn(options.mpn, options.existingNames);
  if (!options.type || options.type === 'subckt') throw new Error('通用子电路的引脚顺序尚未完成映射；请选择有标准器件符号的相似模型。');
  const errors = validateParameterChanges(options.changes, options.defs);
  if (errors.length) throw new Error(errors.join(' '));
  const defsByKey = new Map<string, ChangeParamDef>();
  for (const def of options.defs) {
    if (def.curve || (def.text && !def.options?.length)) continue;
    if (!defsByKey.has(def.key)) defsByKey.set(def.key, def);
  }
  const params: Record<string, number | string | null> = {};
  const canonical = canonicalParams(options.sourceParams, options.defs);
  for (const [key, value] of Object.entries(canonical)) {
    if (OMIT_KEYS.has(key) || !defsByKey.has(key)) continue;
    // null 表示原放置参数有意留空、由引擎取默认值；必须保留，不能误当成“无值”删除。
    if (value === null) params[key] = null;
    else if (typeof value === 'number' && Number.isFinite(value)) params[key] = value;
    else if (typeof value === 'string' && defsByKey.get(key)?.options?.includes(value)) params[key] = value;
  }
  for (const change of options.changes) params[change.key] = change.value;
  if (!options.changes.length) throw new Error('至少修改一个参数后才能另存派生模型；若只需复制型号，请使用零件库复制功能。');
  for (const change of options.changes) if (params[change.key] !== change.value) throw new Error(`参数 ${change.key} 未能写入，请检查定义。`);
  return {
    bspart: '1.0',
    kind: 'generic.device',
    identity: {
      mpn: name,
      manufacturer: 'Custom',
      family: options.sourceMpn,
      description: `Derived locally from ${options.sourceMpn}; not a manufacturer-certified model.${options.note ? ` ${options.note.slice(0, 300)}` : ''}`,
    },
    model: {
      live: {
        device: options.type,
        ...(options.variant ? { variant: options.variant } : {}),
        p: params,
      },
    },
  };
}
