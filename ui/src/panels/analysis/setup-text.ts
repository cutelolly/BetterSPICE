/**
 * 仿真设置对话框（Simulation setup）的显示层中文文案。
 *
 * 背景/约束：fields.ts 中的英文 label/help 同时被 setup-check、命令行错误、测试和
 * 分析视图使用，不能直接改成中文。本模块按分析类型与字段 key 提供中文显示文本，
 * 只在 SimSetup.tsx 渲染时查询；英文数据、选项代码、单位和默认值保持不变。
 * 未收录的条目安全回退英文，便于后续新增字段时渐进翻译。
 */
import { locale } from '@/i18n/core';
import type { AnalysisKind } from './types';

/** 是否处于中文界面；读取 signal，保证切换语言后组件重绘。 */
const zh = (): boolean => locale.value === 'zh';

/** 十个分析标签的中文名。 */
const KIND_LABEL_ZH: Readonly<Record<AnalysisKind, string>> = {
  tran: '瞬态',
  ac: 'AC 扫描',
  dc: 'DC 扫描',
  op: '工作点',
  step: '参数步进',
  fft: 'FFT',
  tol: '容差',
  noise: '噪声',
  pz: '极点-零点',
  loop: '环路增益',
};

/** 每个分析标签下方的一段说明。 */
const KIND_HELP_ZH: Readonly<Record<AnalysisKind, string>> = {
  tran: '按时间运行电路，类似示波器采集：从 t = 0 到停止时间内的电压和电流。',
  ac: '在工作点附近求小信号频率响应（增益和相位）。适用于滤波器和环路稳定性。',
  dc: '缓慢扫描一个源，记录每个数值下的稳态结果。适用于传输曲线和 I-V 曲线。',
  op: '求解一次直流稳态：电容开路、电感短路时每个节点的电压和每条支路的电流。',
  step: '按每个参数值重复所选分析，便于在同一张图上比较，例如五个负载电阻。也可以步进电路温度，或运行电源与温度的最坏情况角点，每次运行都有标签。',
  fft: '把瞬态结果转换为频谱，显示包含哪些频率以及各自的强度。',
  tol: '用随机抽取的容差器件值（蒙特卡洛）或极值（最坏情况）重复分析。同时显示所有运行、测量值的分布，以及有多少次运行满足限值。',
  noise: '求输出端随频率变化的电噪声：电阻热噪声、二极管和晶体管的散粒噪声与闪烁噪声。显示噪声密度、各器件的贡献、折算到输入的噪声，以及频段内的总量。',
  pz: '在工作点处求从输入源到输出节点的传递函数极点与零点：它们的频率、阻尼和 Q 值，以 s 平面图和表格显示。',
  loop: '求反馈环路（运放电路、稳压器）的环路增益和稳定性：交越频率、相位裕度和增益裕度。在你标记的一点断开环路，不改变电路：在该处注入两个小信号再合成（双注入），即使器件互相加载也能精确求解。',
};

/** 单个字段的中文显示文本；options 按保存的代码映射到译文。 */
interface FieldZh {
  label: string;
  help: string;
  ph?: string;
  options?: Readonly<Record<string, string>>;
}

/** 按分析类型和字段 key 组织的字段中文文案，键必须与 fields.ts 一致。 */
const FIELD_ZH: Readonly<Record<AnalysisKind, Readonly<Record<string, FieldZh>>>> = {
  tran: {
    stop: { label: '停止时间', help: '模拟采集持续多长时间。' },
    start: { label: '开始保存于', help: '此时间之前的结果会计算但不保留，适合跳过启动过程。' },
    maxStep: { label: '最大时间步长', ph: '自动', help: '求解器的时间步长不会超过此值。更小更精确但更慢。留空或自动会根据电路选择。' },
    method: {
      label: '积分方法',
      options: { trap: '梯形法（精确）', gear: 'Gear-2（抑制振铃）', be: '后向欧拉（最稳定）' },
      help: '梯形法最精确，也是默认值。Gear-2（二阶）抑制刚性电路中的振铃并允许更大步长，但精度略降。后向欧拉（一阶）最稳定，抑制最强。',
    },
    uic: {
      label: '从初始条件开始',
      options: { no: '否（直流工作点）', yes: '是（ic 值）' },
      help: '选择“是”会跳过直流工作点，并让电容和电感从各自的 ic 值开始。',
    },
  },
  ac: {
    source: { label: '输入源', help: '获得 1 V 小信号激励的源。曲线以它为参考。' },
    fStart: { label: '起始频率', help: '扫描中的最低频率。' },
    fStop: { label: '终止频率', help: '扫描中的最高频率。' },
    ppd: { label: '每十倍频点数', help: '每个十倍频程计算多少个频点。点数越多曲线越平滑。' },
    out: { label: '输出节点', help: '同时绘制该网络，例如 VOUT 或 V(VOUT)。绘图区始终显示探针（按 P 后点击网络可添加）。' },
  },
  dc: {
    source: { label: '扫描源', help: '其数值被逐步扫描的电压源或电流源。' },
    start: { label: '起始值', help: '扫描的第一个值。' },
    stop: { label: '终止值', help: '扫描的最后一个值。' },
    step: { label: '增量', help: '两个扫描点之间的距离。越小曲线越精细。' },
  },
  op: {
    gmin: {
      label: 'Gmin 步进',
      options: { auto: '自动', off: '关闭' },
      help: '若首次尝试未收敛，会向地添加微小电导，再逐步移除。',
    },
    srcStep: {
      label: '源步进',
      options: { auto: '自动', off: '关闭' },
      help: '若仅 Gmin 步进无法收敛，会将所有源从零逐步升到目标值。',
    },
  },
  step: {
    mode: {
      label: '步进',
      options: { param: '器件参数', temp: '温度', corners: '角点：电源与温度' },
      help: '每次运行改变什么：一个器件参数、电路温度，或最坏情况角点（每个温度下的电源低、标称和高）。',
    },
    param: { label: '参数', ph: 'part.key，例如 R1.r', help: '要变化的器件参数，写作 part.key，例如 R1.r 或 C1.c。默认为电路中的第一个电阻。' },
    values: { label: '值', help: '最多 12 个值，用逗号分隔，每个值运行一次。' },
    supply: { label: '电源源', ph: '留空：第一个直流源', help: '作为电源的源，例如 VIN。其电压（或电流）会依次取下面的每个电源值。' },
    supplyValues: { label: '电源值', ph: '最小、标称、最大', help: '电源的低、标称和高值，例如 10.8、12、13.2。留空：使用源自身的值及其上下 10%。' },
    temps: { label: '温度（°C）', help: '列表如 -40, 25, 85，或范围如 -40 to 125 step 25，最多 12 次运行。所有依赖温度的器件模型都在该温度下运行。' },
    base: {
      label: '重复的分析',
      options: { tran: '瞬态', ac: 'AC 扫描', dc: 'DC 扫描', op: '工作点' },
      help: '每个数值运行一次的分析，使用其所在标签页的设置。',
    },
    signal: { label: '绘制探针', ph: '留空：全部探针', help: '用于在各数值间比较的探针标签，例如 V out。留空则每个数值绘制全部探针。' },
  },
  tol: {
    base: {
      label: '重复的分析',
      options: { tran: '瞬态', ac: 'AC 扫描', dc: 'DC 扫描', op: '工作点' },
      help: '使用其所在标签页的设置运行。它的探针和已保存的测量项用于判定各次运行。',
    },
    mode: {
      label: '方法',
      options: { mc: '蒙特卡洛（随机值）', worst: '最坏情况（极值）' },
      help: '蒙特卡洛在容差范围内随机抽取每个器件值。最坏情况把每个器件设为最低或最高端：最多 8 个器件时覆盖所有角点，超过后优先最敏感的器件。',
    },
    runs: { label: '运行次数', help: '蒙特卡洛运行次数，1 至 20000。最坏情况会忽略此项。' },
    seed: { label: '随机种子', help: '相同种子产生相同的运行结果，此处与 bspice 命令行一致。' },
    metric: { label: '按此排序各角', ph: '留空：第一个测量项', help: '最坏情况中容差器件超过 8 个时，按各器件对该测量项的影响程度排序角点。' },
  },
  noise: {
    out: { label: '输出节点', ph: '例如 OUT', help: '测量噪声的网络，例如 OUT；V(OUT,REF) 表示两个网络之间的噪声。' },
    source: { label: '输入源', help: '噪声折算所依据的源：输入噪声 = 输出噪声除以此源的增益。' },
    fStart: { label: '起始频率', help: '扫描中的最低频率。总量从此处开始积分。' },
    fStop: { label: '终止频率', help: '扫描中的最高频率。总量积分到此处。' },
    ppd: { label: '每十倍频点数', help: '每个十倍频程计算多少个频点。' },
  },
  loop: {
    at: { label: '断开点', ph: '例如 U1.in- 或 VINJ', help: '环路断开的位置：环路中的一根导线（选取它）、一个引脚如 U1.in-（引脚从其网络断开）、连接两个引脚的网，或与环路串联的 0 V 源。整个环路信号经过的任意一点都会给出相同结果。' },
    fStart: { label: '起始频率', help: '扫描中的最低频率。此处的环路增益显示为低频增益。' },
    fStop: { label: '终止频率', help: '扫描中的最高频率。应明显高于交越频率。' },
    ppd: { label: '每十倍频点数', help: '每个十倍频程绘制多少个频点。交越频率和裕度会在频点之间精确求解。' },
  },
  pz: {
    out: { label: '输出节点', ph: '例如 OUT', help: '传递函数的输出，例如 OUT；V(OUT,REF) 表示差值。' },
    source: { label: '输入源', help: '传递函数的输入：电压源给出电压增益，电流源给出跨阻。' },
  },
  fft: {
    signal: { label: '信号', ph: '留空：第一个探针', help: '分析其瞬态波形的探针（标签）。' },
    window: {
      label: '窗函数',
      options: { hann: '汉宁', blackman: '布莱克曼', rect: '矩形（无）' },
      help: '对采集两端加窗以减少泄漏。汉宁是合适的默认值。矩形会保留周期信号的精确幅度。',
    },
    points: {
      label: '点数',
      options: { '4096': '4,096', '16384': '16,384', '65536': '65,536', '262144': '262,144' },
      help: '从波形中取用的最少点数（FFT 至少每个仿真采样取一个点，因此不会折叠）。点数越多显示越高频率。频率分辨率由数据长度决定：停止时间减去“使用此后的数据”。',
    },
    from: { label: '使用此后的数据', help: '跳过启动瞬态：只分析此时间之后的数据。' },
  },
};

/** 对话框固定文案，按当前语言取值。 */
const UI_ZH = {
  title: '仿真设置',
  runsFromNow: '{key} 从现在起运行此分析',
  opensSetup: '{key} 打开此设置',
  escClose: 'Esc 关闭',
  enterRuns: 'Enter 运行',
  unavailable: '不可用：',
  resetTab: '重置本页',
  close: '关闭',
  run: '运行{label}',
  notNumber: '不是数字。请使用普通数值或 SI 前缀，例如 200m、1u、10k、1Meg。',
  tooLate: '必须早于停止时间，否则不会保留任何数据。',
  noPick: '此电路中没有{word}“{value}”',
  noPickHint: '；请从列表中选择（{list}）',
  pickSource: '源',
  pickProbe: '探针',
  pickParam: '器件参数',
  pickMeasure: '测量项',
  pickWire: '一个源',
  pickNet: '一根网络',
  pickLoop: '环路中的一根导线',
  pickProbed: '一个已探测的网络或器件',
  pickTitle: '在原理图上选取：点击{target}',
  pickAria: '在原理图上选取{label}',
  fftLate: '超过瞬态的前半段（停止 {stop}）：FFT 只使用 {half} 之前的数据。',
  tempLabel: '电路温度',
  tempPh: '器件默认值',
  tempBad: '温度范围为 -273 至 1000 °C，留空则使用器件默认值。',
  tempHelp: '所有分析和实时视图都在此温度下运行：二极管、晶体管、带温度系数的电阻、基准源和热敏电阻都会遵循。留空：各器件自身默认值，二极管和晶体管为 27 °C，基准源和稳压器为 25 °C。',
  tempStepped: '本步骤的各次运行会设置各自的温度。',
  predictorLabel: '牛顿预测器',
  predictorOff: '关闭（精确）',
  predictorOn: '开启（更快，非精确）',
  predictorHelpOff: '关闭：每一步都从上一个解开始，与以往相同。开启：每一步从由前两个解外推的点开始，更快但会轻微改变结果。你的选择适用于所有电路。',
  predictorDetail: '牛顿预测器：每一步从前两步外推的点开始求解，更快，但结果与精确运行略有差异。',
  autoOn: '自动，来自电路：{value}。',
  autoOnTail: '输入数值可自行设置。',
  autoOff: '求解器的时间步长不会超过此值。清空可恢复自动（{value}：{reason}）。',
  autoPh: '自动：{value}',
} as const;

/**
 * 读取分析标签的中文名。
 *
 * @param kind 分析类型。
 * @returns 中文标签；英文界面返回空字符串，由调用方回退到 KIND_LABEL。
 * @example setupKindLabel('tran'); // '瞬态'
 */
export function setupKindLabel(kind: AnalysisKind): string {
  return zh() ? KIND_LABEL_ZH[kind] : '';
}

/**
 * 读取分析标签页的说明。
 *
 * @param kind 分析类型。
 * @returns 中文说明；英文界面返回空字符串，由调用方回退到 KIND_HELP。
 * @example setupKindHelp('tran'); // '按时间运行电路……'
 */
export function setupKindHelp(kind: AnalysisKind): string {
  return zh() ? KIND_HELP_ZH[kind] : '';
}

/**
 * 读取字段标签的中文文本。
 *
 * @param kind 分析类型。
 * @param key 字段 key，例如 stop。
 * @param fallback fields.ts 中的英文标签。
 * @returns 中文标签；英文界面或缺译时返回 fallback。
 * @example setupFieldLabel('tran', 'stop', 'Stop time'); // '停止时间'
 */
export function setupFieldLabel(kind: AnalysisKind, key: string, fallback: string): string {
  if (!zh()) return fallback;
  return FIELD_ZH[kind][key]?.label ?? fallback;
}

/**
 * 读取字段说明的中文文本。
 *
 * @param kind 分析类型。
 * @param key 字段 key。
 * @param fallback fields.ts 中的英文说明。
 * @returns 中文说明；英文界面或缺译时返回 fallback。
 * @example setupFieldHelp('tran', 'stop', 'How long...'); // '模拟采集持续多长时间。'
 */
export function setupFieldHelp(kind: AnalysisKind, key: string, fallback: string): string {
  if (!zh()) return fallback;
  return FIELD_ZH[kind][key]?.help ?? fallback;
}

/**
 * 读取字段占位符的中文文本。
 *
 * @param kind 分析类型。
 * @param key 字段 key。
 * @param fallback fields.ts 中的英文占位符。
 * @returns 中文占位符；无中文或英文界面时返回 fallback。
 * @example setupFieldPlaceholder('tran', 'maxStep', 'Auto'); // '自动'
 */
export function setupFieldPlaceholder(kind: AnalysisKind, key: string, fallback: string): string {
  if (!zh()) return fallback;
  return FIELD_ZH[kind][key]?.ph ?? fallback;
}

/**
 * 读取下拉选项的显示文字。
 *
 * @param kind 分析类型。
 * @param key 字段 key。
 * @param option 保存的选项代码，例如 trap。
 * @param fallback fields.ts 中的英文选项文字（缺省时回退选项代码）。
 * @returns 中文选项文字；英文界面或缺译时返回 fallback。
 * @example setupOptionLabel('tran', 'method', 'trap', 'Trapezoidal (accurate)'); // '梯形法（精确）'
 */
export function setupOptionLabel(kind: AnalysisKind, key: string, option: string, fallback: string): string {
  if (!zh()) return fallback;
  return FIELD_ZH[kind][key]?.options?.[option] ?? fallback;
}

/**
 * 生成“运行”按钮上分析名称的中文文本。
 *
 * 背景/约束：英文用 kindInText 保持大小写规则（Run transient / Run AC sweep），中文统一为
 * “运行 + 中文分析名”，不使用英文缩写大小写规则。
 *
 * @param kind 分析类型。
 * @returns 中文分析名，供按钮模板拼接；英文界面返回空字符串。
 * @example setupRunLabel('tran'); // '瞬态'
 */
export function setupRunLabel(kind: AnalysisKind): string {
  return zh() ? KIND_LABEL_ZH[kind] : '';
}

/**
 * 读取对话框固定文案。
 *
 * @param key UI_ZH 中的键。
 * @returns 中文文案；英文界面返回空字符串，由调用方使用英文原文。
 * @example setupUi('title'); // '仿真设置'
 */
export function setupUi(key: keyof typeof UI_ZH): string {
  return zh() ? UI_ZH[key] : '';
}

/** 固定校验提示的中文映射，键为 setup-check.ts 的原文。 */
const REFUSAL_ZH: Readonly<Record<string, string>> = {
  'Must be greater than zero.': '必须大于零。',
  'Must be greater than zero, for example 1u, or empty for Auto.': '必须大于零，例如 1u；留空则使用自动。',
  'Must be above zero: the sweep is logarithmic.': '必须大于零：扫描为对数刻度。',
  'Must not be below the start frequency.': '不得低于起始频率。',
  'A whole number of 1 or more, such as 50.': '大于等于 1 的整数，例如 50。',
  'A whole number of 1 or more, such as 20.': '大于等于 1 的整数，例如 20。',
  'Pick the input source in Setup (the circuit has no source to pick: add one first).': '请在设置中选择输入源（此电路没有可选的源：请先添加一个）。',
  'Cannot be zero.': '不能为零。',
  'A whole number from 1 to 20000.': '1 至 20000 的整数。',
  'A whole number of 0 or more.': '大于等于 0 的整数。',
  'Mark where the loop is opened: pick a wire, or name a pin (U1.in-) or a 0 V source.': '标记环路断开位置：选取一根导线，或输入引脚（U1.in-）或 0 V 源。',
  'Must be above the start frequency.': '必须高于起始频率。',
  'Name the output net, for example OUT.': '请指定输出网络，例如 OUT。',
};

/**
 * 翻译字段级校验提示。
 *
 * 背景/约束：提示来自 setup-check.ts，可能包含动态数值。固定句直接查表；DC 扫描方向
 * 的两条动态句按模式翻译；无法识别时保留英文，避免误译或丢失数值信息。
 *
 * @param text setup-check 返回的英文提示。
 * @returns 中文提示；英文界面或无匹配时返回原文。
 * @example
 * setupRefusal('Must be greater than zero.'); // '必须大于零。'
 */
export function setupRefusal(text: string): string {
  if (!zh()) return text;
  const fixed = REFUSAL_ZH[text];
  if (fixed) return fixed;
  const dir = /^Must be (negative: the sweep runs downwards|positive: the sweep runs upwards)\.$/.exec(text);
  if (dir) return dir[1].startsWith('negative') ? '必须为负：扫描方向向下。' : '必须为正：扫描方向向上。';
  return text;
}

/** 自动步长原因中的边沿名称。 */
const EDGE_ZH: Readonly<Record<string, string>> = {
  'rising edge': '上升沿',
  'falling edge': '下降沿',
  'shortest ramp': '最短斜坡',
};

/**
 * 翻译自动最大步长的原因说明。
 *
 * 背景/约束：原因由 autoStep.ts 用固定模板生成，包含器件 id、频率和步数。按模板顺序
 * 匹配并保留动态数值；未匹配的新模板返回原文，宁可不译也不猜测内容。
 *
 * @param reason autoStep 生成的英文原因，例如 "50 points per period of V2's 100 kHz source"。
 * @returns 中文原因；英文界面或无匹配时返回原文。
 * @example
 * setupAutoReason("50 points per period of V2's 100 kHz source");
 * // 'V2 的 100 kHz 源每周期 50 个点'
 */
export function setupAutoReason(reason: string): string {
  if (!zh()) return reason;
  let m = /^(\d+) points per period of (.+?)'s (.+?) (source|frequency)$/.exec(reason);
  if (m) return `${m[2]} 的 ${m[3]} ${m[4] === 'source' ? '源' : '信号'}每周期 ${m[1]} 个点`;
  m = /^(\d+) points per (.+?) of (.+?)'s narrow pulse$/.exec(reason);
  if (m) return `${m[3]} 的窄脉冲 ${m[2]} 内 ${m[1]} 个点`;
  m = /^(\d+) points across the (.+?) (.+?) of (.+)$/.exec(reason);
  if (m) return `${m[4]} 的 ${m[2]} ${EDGE_ZH[m[3]] ?? m[3]} 上 ${m[1]} 个点`;
  m = /^(\d+) points per period of (.+?)'s (.+?) PWM$/.exec(reason);
  if (m) return `${m[2]} 的 ${m[3]} PWM 每周期 ${m[1]} 个点`;
  m = /^(\d+) points per time constant of (.+?) and (.+?) \((.+?)\)$/.exec(reason);
  if (m) return `${m[2]} 与 ${m[3]} 的时间常数（${m[4]}）内 ${m[1]} 个点`;
  m = /^(\d+) points per period of the ring of (.+?) with the capacitance of (.+?) \((.+?)\)$/.exec(reason);
  if (m) return `${m[2]} 与 ${m[3]} 的寄生电容形成的振铃周期（${m[4]}）内 ${m[1]} 个点`;
  m = /^(\d+) points per period of (.+?) with (.+?) \((.+?)\)$/.exec(reason);
  if (m) return `${m[2]} 与 ${m[3]} 的振荡周期（${m[4]}）内 ${m[1]} 个点`;
  m = /^(\d+) points over the stop time: no source or time constant in the circuit is faster$/.exec(reason);
  if (m) return `在停止时间内取 ${m[1]} 个点：电路中没有更快的源或时间常数`;
  m = /^(\d+) points over the stop time: no source in the circuit is faster, and ngspice takes smaller steps where the vendor models need them$/.exec(reason);
  if (m) return `在停止时间内取 ${m[1]} 个点：电路中没有更快的源，ngspice 会在厂商模型需要时自动取更小步长`;
  m = /^(.+?), the step 0\.3\.8 used: no source in the circuit asks for a finer one, and ngspice takes smaller steps where the vendor models need them$/.exec(reason);
  if (m) return `${m[1]}，0.3.8 使用的步长：电路中没有源要求更细的步长，ngspice 会在厂商模型需要时自动取更小步长`;
  m = /^(.*), limited to ([\d,]+) steps over the stop time$/.exec(reason);
  if (m) return `${setupAutoReason(m[1])}，受限于停止时间内 ${m[2]} 步`;
  return reason;
}

/**
 * 翻译牛顿预测器开启后的运行说明。
 *
 * @param note predictorNote() 生成的英文说明，包含加速比和误差。
 * @returns 中文说明；英文界面或无匹配时返回原文。
 * @example
 * setupPredictorNote('Newton predictor on: about 1.2x faster, results differ ...');
 * // '已开启牛顿预测器：约快 1.2 倍，结果与精确运行……'
 */
export function setupPredictorNote(note: string): string {
  if (!zh()) return note;
  const m = /^Newton predictor on: (.+?), results differ from the exact run by up to (.+?) \(typically (.+?)\)$/.exec(note);
  if (!m) return note;
  const speed = m[1].startsWith('about ')
    ? `约快 ${m[1].slice(6)}`
    : m[1].replace('not faster on most circuits (up to ', '在多数电路上不会更快（最多 ').replace(/\)$/, '）');
  return `已开启牛顿预测器：${speed}，结果与精确运行的最大差异为 ${m[2]}（典型 ${m[3]}）`;
}
