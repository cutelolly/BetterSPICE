// 模型助手的本地检索：只使用目录元数据和明确的中英文器件词表，不访问网络、不执行模型文本。
// 分数用于排序，不代表电气等效；缺少规格数据时不会推断为满足需求。

/** 检索所需的最小模型结构；兼容 catalog.Model 与测试夹具，dialect 仅用于识别 BSPART 验证来源。 */
export interface AssistantModel {
  mpn: string;
  desc?: string;
  mfr?: string;
  kind?: string;
  type?: string;
  variant?: string;
  /** 目录来源方言；BSPART 表示本机器件文档生成的模型，测试夹具可省略。 */
  dialect?: string;
  status?: 'ok' | 'enc' | 'cv' | 'bad';
  issue?: string;
  id?: string;
  pins?: string[];
  copies?: number;
}

/** 可展示的命中依据；params 只包含界面格式化所需的普通字符串或数字。 */
export interface SearchReason {
  code: 'mpn' | 'category' | 'term' | 'spec' | 'pins' | 'verified';
  params?: Record<string, string | number>;
}

/** 单条候选及排序分数；reasons 解释为什么被选中，warnings 表示不能确认的条件。 */
export interface ScoredModel<T extends AssistantModel = AssistantModel> {
  model: T;
  score: number;
  reasons: SearchReason[];
  warnings: string[];
}

/** 查询理解结果：类别用于缩小分片，remaining 是未识别为类别或规格的词。 */
export interface QueryUnderstanding {
  normalized: string;
  kinds: string[];
  remaining: string[];
  /** 完整功能短语（如 low power），不得拆成普通单词让 power supply 噪声获得高分。 */
  phrases: string[];
  /** 仅从查询中的独立型号 token 生成；含中文类别词的整句不会压缩成 nmos 等假型号。 */
  mpnQuery?: string;
  pinCount?: number;
  specs: string[];
}

/** 检索输出；scanned 是本次实际扫描的已加载模型数，不是全库总数。 */
export interface SearchResult<T extends AssistantModel = AssistantModel> {
  query: QueryUnderstanding;
  results: ScoredModel<T>[];
  scanned: number;
}

interface Concept {
  kinds: string[];
  words: string[];
  /** 命中这些具体词后应忽略的父类词，避免 NPN 被扩充成所有 BJT。 */
  suppresses?: string[];
}

/** 中英文器件概念。一个词可对应多个 kind（例如“三极管”同时覆盖 NPN/PNP），但不跨到无关类别。 */
const CONCEPTS: Concept[] = [
  { kinds: ['opamp'], words: ['运算放大器', '运放', '放大器', 'op amp', 'opamp', 'operational amplifier'] },
  { kinds: ['comparator'], words: ['比较器', 'comparator'] },
  { kinds: ['reference'], words: ['电压基准', '基准源', '基准电压', 'reference', 'voltage reference', 'vref'] },
  { kinds: ['regulator'], words: ['低压差线性稳压器', '低压差稳压器', '线性稳压器', '稳压器', '稳压芯片', 'ldo', 'regulator', 'voltage regulator'] },
  { kinds: ['regulator'], words: ['降压转换器', '降压芯片', '降压稳压器', 'buck converter', 'buck'] },
  { kinds: ['regulator'], words: ['升压转换器', '升压芯片', '升压稳压器', 'boost converter', 'boost'] },
  { kinds: ['nmos'], words: ['n沟道mos管', 'n沟道场效应管', 'nmos管', 'nmos fet', 'n mosfet', 'n mos', 'nmos'], suppresses: ['mos管', '场效应管', 'mosfet', 'mos'] },
  { kinds: ['pmos'], words: ['p沟道mos管', 'p沟道场效应管', 'pmos管', 'pmos fet', 'p mosfet', 'p mos', 'pmos'], suppresses: ['mos管', '场效应管', 'mosfet', 'mos'] },
  { kinds: ['nmos', 'pmos'], words: ['mos管', '场效应管', 'mosfet'] },
  { kinds: ['npn'], words: ['npn三极管', 'npn晶体管', 'npn'], suppresses: ['三极管', '晶体管', 'bjt'] },
  { kinds: ['pnp'], words: ['pnp三极管', 'pnp晶体管', 'pnp'], suppresses: ['三极管', '晶体管', 'bjt'] },
  { kinds: ['npn', 'pnp'], words: ['三极管', '晶体管', 'bjt'] },
  { kinds: ['njf', 'pjf', 'jfet'], words: ['结型场效应管', 'jfet'] },
  { kinds: ['igbt'], words: ['igbt', '绝缘栅双极晶体管'] },
  { kinds: ['diode'], words: ['二极管', 'rectifier', 'diode'] },
  { kinds: ['zener'], words: ['稳压二极管', '稳压管', '齐纳二极管', 'zener'] },
  { kinds: ['schottky'], words: ['肖特基二极管', '肖特基', 'schottky'] },
  { kinds: ['led'], words: ['发光二极管', 'led'] },
  { kinds: ['tvs'], words: ['瞬态抑制二极管', 'tvs二极管', 'tvs'] },
  { kinds: ['cap', 'capacitor'], words: ['电容器', '电容', 'capacitor'] },
  { kinds: ['res', 'resistor'], words: ['电阻器', '电阻', 'resistor'] },
  { kinds: ['ind', 'inductor'], words: ['电感器', '电感', 'inductor'] },
  { kinds: ['xfmr', 'transformer'], words: ['变压器', 'transformer'] },
  { kinds: ['timer', 'timer555'], words: ['555定时器', '555芯片', 'timer 555', '555 timer'] },
];

/** 常见中文修饰词到英文目录描述的扩展；只改变评分词，不修改原始查询。 */
const MODIFIERS: Record<string, string[]> = {
  '低功耗': ['low power', 'low-power'],
  '低噪声': ['low noise', 'low-noise'],
  '高精度': ['high precision', 'precision'],
  '精密': ['precision'],
  '高速': ['high speed', 'high-speed'],
  '轨到轨': ['rail to rail', 'rail-to-rail'],
  '单电源': ['single supply', 'single-supply'],
  '双电源': ['dual supply', 'dual-supply'],
  '可调': ['adjustable', 'variable'],
  '固定输出': ['fixed output'],
};

/**
 * 将文本转为适合目录匹配的小写形式，并统一微符号与空白。
 *
 * 背景/约束：目录中的 µ、μ 和 u 经常混用；本函数只做匹配规范化，不修改型号原文。
 *
 * @param value 任意待匹配文本，通常来自查询、MPN、厂商或描述。
 * @returns 小写、微符号统一为 u 的字符串；非字符串输入按空字符串处理。
 * @throws 不抛异常。
 * @example
 * foldAssistantText('10µF'); // '10uf'
 */
export function foldAssistantText(value: unknown): string {
  return String(value ?? '').toLowerCase().replace(/[µμ]/g, 'u');
}

/**
 * 压缩型号中的空格和分隔符，用于识别“LM 358”“LM-358”等等价写法。
 *
 * 背景/约束：只用于比较，不用于生成保存文件名或修改 MPN。
 *
 * @param value 原始型号或查询。
 * @returns 仅保留字母和数字的小写字符串。
 * @throws 不抛异常。
 * @example
 * squashAssistantMpn('LM-358/A'); // 'lm358a'
 */
export function squashAssistantMpn(value: unknown): string {
  return foldAssistantText(value).replace(/[^a-z0-9]/g, '');
}

/**
 * 从自然语言查询中识别器件类别、引脚数和带单位的规格片段。
 *
 * 背景/约束：这是确定性本地规则，不是 LLM；无法理解的中文修饰词保留在 remaining 中参与软排序。
 * 规格只抽取文本，不做单位换算，也不会因为描述缺少该规格就判定不兼容。
 *
 * @param query 用户输入的中文或英文查询；空字符串返回空类别和空词表。
 * @returns 查询理解结果；kinds 已去重，pinCount 仅接受 2–512 的显式引脚数。
 * @throws 不抛异常；超长输入由调用方限制，本函数按普通字符串处理。
 * @example
 * understandQuery('低功耗 8脚 运算放大器 10MHz');
 * // kinds 含 opamp，pinCount 为 8，specs 含 '10mhz'
 */
export function understandQuery(query: string): QueryUnderstanding {
  const normalized = foldAssistantText(query).trim().slice(0, 500);
  // 去掉中文与英文/数字之间的空格，使“N 沟道 MOS 管”和“N沟道MOS管”走同一规则；英文词组内部空格保留。
  const compactCjk = normalized.replace(/([\u4e00-\u9fff])\s+(?=[a-z0-9])/g, '$1').replace(/([a-z0-9])\s+(?=[\u4e00-\u9fff])/g, '$1');
  let work = ` ${compactCjk.replace(/\s+/g, ' ')} `;
  const kinds: string[] = [];
  // 长词先于短词消费文本，防止“稳压二极管”再命中泛化的“二极管”、具体 NPN 再扩充成通用 BJT。
  const concepts = CONCEPTS.flatMap(concept => concept.words.map(word => ({ kind: concept.kinds, word, suppresses: concept.suppresses ?? [] })))
    .sort((a, b) => b.word.length - a.word.length);
  const suppressed = new Set<string>();
  for (const entry of concepts) {
    const needle = foldAssistantText(entry.word);
    if (suppressed.has(needle) || !work.includes(needle)) continue;
    for (const kind of entry.kind) if (!kinds.includes(kind)) kinds.push(kind);
    for (const word of entry.suppresses) suppressed.add(foldAssistantText(word));
    work = work.split(needle).join(' ');
  }
  const phrases: string[] = [];
  for (const [zh, enWords] of Object.entries(MODIFIERS)) {
    const needle = foldAssistantText(zh);
    if (!work.includes(needle)) continue;
    work = work.split(needle).join(' ');
    // 中文修饰词只产生完整短语及其连字符变体，不把 low/power 拆成泛词。
    phrases.push(...enWords);
  }
  // 英文多词修饰语同样作为完整短语消费，避免一个 common word 主导排序。
  for (const phrase of Object.values(MODIFIERS).flat()) {
    const needle = foldAssistantText(phrase);
    if (needle.includes(' ') && work.includes(needle)) {
      if (!phrases.includes(needle)) phrases.push(needle);
      work = work.split(needle).join(' ');
    }
  }
  let pinCount: number | undefined;
  const pin = work.match(/(\d+)\s*(?:pins?|引脚|脚)(?![a-z])/);
  if (pin) {
    const n = Number(pin[1]);
    if (Number.isInteger(n) && n >= 2 && n <= 512) pinCount = n;
    work = work.replace(pin[0], ' ');
  }
  const specs: string[] = [];
  const specRe = /\d+(?:\.\d+)?\s*(?:ghz|mhz|khz|ma|ua|na|nf|uf|pf|nh|uh|mh|kω|kohm|mω|mohm|hz|mv|kv|v|a|f|h|w|ω|ohm)(?![a-z])/g;
  for (const match of work.match(specRe) ?? []) {
    const compact = match.replace(/\s+/g, '');
    if (!specs.includes(compact)) specs.push(compact);
  }
  work = work.replace(specRe, ' ');
  const remaining = work.match(/[a-z0-9]+(?:[./+-][a-z0-9]+)*/g) ?? [];
  // 纯型号查询允许分隔符；带中文的自然语言只接受至少含一个数字的独立 token 作为型号线索，
  // 避免“N 沟道”残留的 n 或类别缩写 nmos 触发 MPN 前缀加分。
  const hasCjk = /[\u4e00-\u9fff]/.test(normalized);
  const mpnTokens = hasCjk
    ? normalized.match(/[a-z0-9][a-z0-9._/+:-]*\d[a-z0-9._/+:-]*/g) ?? []
    : [normalized];
  const mpnQuery = mpnTokens.map(squashAssistantMpn).find(token => token.length >= 3);
  return { normalized, kinds, remaining: [...new Set(remaining)], phrases: [...new Set(phrases)], mpnQuery, pinCount, specs };
}

/**
 * 生成一条候选的可搜索文本和压缩文本。
 *
 * 背景/约束：每次检索只处理当前候选，不修改模型对象，也不读取 SPICE 文件正文。
 *
 * @param model 目录模型或测试夹具。
 * @returns 普通小写 hay 与去除空白的 compactHay，供术语和规格匹配。
 * @throws 不抛异常；缺失字段按空字符串处理。
 * @example
 * assistantHaystacks({ mpn: 'LM358', desc: 'dual op-amp' });
 */
function assistantHaystacks(model: AssistantModel): { hay: string; compactHay: string } {
  const hay = foldAssistantText(`${model.mpn} ${model.desc ?? ''} ${model.mfr ?? ''} ${model.kind ?? ''} ${model.type ?? ''} ${model.variant ?? ''}`);
  return { hay, compactHay: hay.replace(/\s+/g, '') };
}

/**
 * 计算单个模型与查询的匹配分数和依据。
 *
 * 背景/约束：精确型号权重最高，类别其次；坏模型和加密模型降权但不伪造“不可用”结论。
 * 缺少规格或引脚数据不扣分，只有明确不一致时才降权，所有不确定性通过 warnings 暴露。
 *
 * @param model 被评分的目录模型。
 * @param understanding understandQuery 的返回值。
 * @param query 原始规范化查询，用于整句和精确 MPN 比较。
 * @returns 分数、命中依据和警告；类别明显不符且没有型号/术语依据时返回 null。
 * @throws 不抛异常。
 * @example
 * scoreAssistantModel(lm358, understandQuery('LM358'), 'lm358');
 */
function scoreAssistantModel<T extends AssistantModel>(model: T, understanding: QueryUnderstanding, query: string): ScoredModel<T> | null {
  const { hay, compactHay } = assistantHaystacks(model);
  const mpn = squashAssistantMpn(model.mpn);
  const queryMpn = understanding.mpnQuery ?? '';
  const reasons: SearchReason[] = [];
  const warnings: string[] = [];
  let score = 0;
  let directHit = false;
  if (queryMpn.length >= 3 && mpn === queryMpn) {
    score += 1000;
    directHit = true;
    reasons.push({ code: 'mpn', params: { mpn: model.mpn } });
  } else if (queryMpn.length >= 4 && mpn.startsWith(queryMpn)) {
    score += 420;
    directHit = true;
    reasons.push({ code: 'mpn', params: { mpn: model.mpn } });
  } else if (queryMpn.length >= 5 && mpn.includes(queryMpn)) {
    score += 260;
    directHit = true;
    reasons.push({ code: 'mpn', params: { mpn: model.mpn } });
  }
  let categoryHit = understanding.kinds.length === 0;
  for (const kind of understanding.kinds) {
    const actual = [model.kind, model.type, model.variant].map(foldAssistantText);
    if (actual.includes(kind)) {
      categoryHit = true;
      score += 120;
      reasons.push({ code: 'category', params: { kind } });
      break;
    }
  }
  let termHits = 0;
  for (const phrase of understanding.phrases) {
    if (!hay.includes(phrase) && !compactHay.includes(phrase.replace(/[\s-]+/g, ''))) continue;
    termHits++;
    score += 48;
    reasons.push({ code: 'term', params: { term: phrase } });
  }
  for (const term of understanding.remaining) {
    if (!hay.includes(term)) continue;
    termHits++;
    score += 28;
    reasons.push({ code: 'term', params: { term } });
  }
  // 明确类别是硬筛选；remaining 中的低功耗等词只排序，不能把无关类别当作相似结果。
  if (!directHit && understanding.kinds.length && !categoryHit) return null;
  if (!directHit && understanding.kinds.length === 0 && understanding.remaining.length && termHits === 0) return null;
  if (understanding.normalized.length >= 4 && hay.includes(understanding.normalized)) score += 80;
  for (const spec of understanding.specs) {
    if (!compactHay.includes(spec)) continue;
    score += 45;
    reasons.push({ code: 'spec', params: { spec } });
  }
  if (understanding.specs.length) warnings.push('specs-not-verified');
  if (understanding.pinCount !== undefined) {
    if (!model.pins?.length) {
      warnings.push('pins-unknown');
    } else if (model.pins.length === understanding.pinCount) {
      score += 30;
      reasons.push({ code: 'pins', params: { count: model.pins.length } });
    } else {
      score -= 20;
      warnings.push('pin-count-differs');
    }
  }
  if (model.issue || model.status === 'bad') {
    score -= 120;
    warnings.push('catalog-issue');
  } else if (model.status === 'enc') {
    score -= 100;
    warnings.push('encrypted-or-unusable-live');
  } else if (model.status === 'cv') {
    score += 6;
    reasons.push({ code: 'verified', params: { status: 'cv' } });
  } else if (model.status === 'ok' || model.dialect === 'BSPART') {
    score += 15;
    reasons.push({ code: 'verified', params: { status: model.dialect === 'BSPART' ? 'BSPART' : 'ok' } });
  }
  score += Math.min(Math.max(model.copies ?? 0, 0), 20);
  if (!reasons.length) reasons.push({ code: 'term', params: { term: model.kind || model.type || 'catalog' } });
  return { model, score, reasons, warnings: [...new Set(warnings)] };
}

/**
 * 在给定模型集合中执行本地相似检索并排序。
 *
 * 背景/约束：调用方决定加载哪些分片；本函数不异步加载、不访问网络。结果只表示元数据相似，
 * 不进行电路拓扑、额定值或引脚兼容性证明。空查询返回空结果，避免展示无意义的全库前列。
 *
 * @param query 中文或英文自然语言查询，最长按 understandQuery 的 500 字符规范化。
 * @param models 已加载的目录模型数组；函数不会修改该数组或其中对象。
 * @param limit 返回上限，默认 8；小于 1 时按 1 处理，大于 50 时截断为 50。
 * @returns  查询理解、排序后的候选和实际扫描数量；无匹配时 results 为空。
 * @throws 不主动抛异常；模型为 null 或非对象时跳过该条目。
 * @example
 * searchAssistantModels('低功耗运放 LM358', [lm358], 5).results[0].model.mpn;
 */
export function searchAssistantModels<T extends AssistantModel>(query: string, models: readonly T[], limit = 8): SearchResult<T> {
  const understanding = understandQuery(query);
  if (!understanding.normalized) return { query: understanding, results: [], scanned: 0 };
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit) || 8));
  const scored: ScoredModel<T>[] = [];
  for (const model of models) {
    if (!model || typeof model !== 'object' || typeof model.mpn !== 'string') continue;
    const candidate = scoreAssistantModel(model, understanding, understanding.normalized);
    if (candidate) scored.push(candidate);
  }
  scored.sort((a, b) => b.score - a.score || a.model.mpn.localeCompare(b.model.mpn, 'en', { numeric: true }));
  return { query: understanding, results: scored.slice(0, safeLimit), scanned: models.length };
}
