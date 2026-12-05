/**
 * 翻译前的受保护内容掩码、占位符恢复和 Markdown 结构校验。
 *
 * 背景：模型描述与文档中包含 SPICE 指令、代码、链接目标和 HTML 标签；这些内容即使被模型
 * 改写也不能作为“成功译文”落盘。本模块只处理内存文本，不访问网络、不写原文。
 */
import { sha256 } from './io.mjs';

/**
 * 占位符总格式；nonce 来自原文哈希，降低与既有文本碰撞的概率。
 *
 * 背景：序号使用“至少一位数字”而不是固定四位。applyRanges 仍对 0–9999 补零到四位，
 * 第 10001 个保护区间自然生成 10000；提取、分块和残留检查必须接受任意位数，否则真实
 * 手册中超过 9999 个区间的文档会出现“生成了 token 却无法识别”的边界漏洞。
 */
const TOKEN_PATTERN_SOURCE = '@@BS[0-9A-F]{6}-[0-9]+@@';

/**
 * 统计文本中某种子串出现的次数。
 *
 * 用途：校验占位符在原文与译文中的数量是否一致。
 * 背景：采用逐次推进的 indexOf，不创建回调，也不修改文本。
 * 参数：text，待统计字符串；needle，非空子串。
 * @param {*} text 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} needle 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：number，非重叠出现次数。
 * 异常：needle 为空时抛出 Error；参数非字符串时由 indexOf 抛出 TypeError。
 * 示例：countOccurrences('a@@X@@b@@X@@', '@@X@@') 返回 2。
 */
function countOccurrences(text, needle) {
  if (!needle) throw new Error('countOccurrences 不接受空 needle');
  let count = 0;
  let position = 0;
  while (true) {
    const found = text.indexOf(needle, position);
    if (found < 0) return count;
    count++;
    position = found + needle.length;
  }
}

/**
 * 比较两个保护区间的先后顺序，供 Array.sort 使用。
 *
 * 用途：让重叠的代码块、HTML 标签和 URL 区间可以按确定顺序合并。
 * 背景：开始位置不同则按升序；开始位置相同时更长的区间优先，避免重复掩码。
 * 参数：left、right，均为含 start/end 数字的区间对象。
 * @param {*} left 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} right 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：number，负数表示 left 在前，正数表示 right 在前，0 表示完全同序。
 * 异常：缺少 start/end 时得到 NaN，排序结果不确定；调用方只传入合法区间。
 * 示例：ranges.sort(compareRanges)。
 */
function compareRanges(left, right) {
  if (left.start !== right.start) return left.start - right.start;
  return right.end - left.end;
}

/**
 * 收集正则表达式命中的保护区间。
 *
 * 用途：把行内代码、链接 URL、HTML 标签和 SPICE 行的位置统一收集起来。
 * 背景：只记录区间，不立即替换；后续排序可处理重叠。regex 必须带 g 标志。
 * 参数：text，原始文本；regex，全局正则；kind，区间类型；ranges，输出数组；group，可选捕获组编号（默认 0）。
 * @param {*} text 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} regex 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} kind 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} ranges 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} group 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：void；新区间直接追加到 ranges。
 * 异常：regex 不是全局正则时抛出 Error；捕获组不存在时该次匹配被跳过。
 * 示例：collectRegexRanges(text, /https?:\/\/\S+/g, 'url', ranges)。
 */
function collectRegexRanges(text, regex, kind, ranges, group = 0) {
  if (!regex.global) throw new Error(`保护正则必须带 g 标志: ${regex}`);
  const withIndices = regex.hasIndices ? regex : new RegExp(regex.source, `${regex.flags}d`);
  for (const match of text.matchAll(withIndices)) {
    const value = match[group];
    if (typeof value !== 'string' || value.length === 0) continue;
    const bounds = match.indices?.[group];
    if (!bounds) throw new Error(`保护正则缺少捕获组区间: ${regex}`);
    ranges.push({ start: bounds[0], end: bounds[1], kind });
  }
}

/**
 * 找出 Markdown 围栏代码块的完整区间。
 *
 * 用途：保护 ``` 或 ~~~ 包围的多行代码，避免模型改动其中任何字符。
 * 背景：逐行跟踪围栏；未闭合围栏一直保护到文末。行尾换行包含在区间内，恢复时可逐字还原。
 * 参数：text，Markdown 或模型说明文本；ranges，输出区间数组。
 * @param {*} text 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} ranges 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：void；识别到的代码块区间追加到 ranges。
 * 异常：文本不是字符串时可能抛出 TypeError；正常输入不抛错。
 * 示例：collectFencedCodeRanges('```js\nconst x=1\n```\n', ranges)。
 */
function collectFencedCodeRanges(text, ranges) {
  const lineRegex = /^.*(?:\n|$)/gm;
  let opening = null;
  let blockStart = 0;
  for (const line of text.matchAll(lineRegex)) {
    const lineText = line[0];
    if (lineText.length === 0) break;
    const offset = line.index;
    const fence = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(lineText);
    if (!opening) {
      if (fence) {
        opening = fence[1][0];
        blockStart = offset;
      }
      continue;
    }
    if (fence && fence[1][0] === opening) {
      ranges.push({ start: blockStart, end: offset + lineText.length, kind: 'fenced-code' });
      opening = null;
    }
  }
  if (opening) ranges.push({ start: blockStart, end: text.length, kind: 'fenced-code' });
}

/**
 * 将保护区间替换为唯一占位符并生成可逆映射。
 *
 * 用途：向翻译器发送不含代码、链接目标和标签的文本，同时保留恢复所需原文。
 * 背景：重叠区间只取排序后的最外层/最长区间；每个占位符在单次调用中唯一。
 * 参数：text，原始文本；ranges，待替换区间；nonce，6 位十六进制随机内容标识。
 * @param {*} text 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} ranges 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} nonce 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：{masked,segments}，masked 为掩码文本，segments 按出现顺序保存 token/original/kind。
 * 异常：区间越界或文本已含同格式占位符时抛出 Error。
 * 示例：applyRanges('见 https://x.test', [{start:2,end:16,kind:'url'}], 'ABC123')。
 */
function applyRanges(text, ranges, nonce) {
  ranges.sort(compareRanges);
  let masked = '';
  let last = 0;
  let index = 0;
  const segments = [];
  for (const range of ranges) {
    if (range.start < last || range.start < 0 || range.end > text.length || range.end <= range.start) continue;
    // padStart 只保证最少四位；序号达到 10000 后保留完整五位乃至更多位，绝不能截断。
    const token = `@@BS${nonce}-${String(index).padStart(4, '0')}@@`;
    masked += text.slice(last, range.start) + token;
    segments.push({ token, original: text.slice(range.start, range.end), kind: range.kind });
    last = range.end;
    index++;
  }
  masked += text.slice(last);
  return { masked, segments };
}

/**
 * 对模型描述或文档正文执行全部保护规则。
 *
 * 用途：在翻译前 Mask fenced code、inline code、链接 URL、HTML 标签、SPICE 行和命令。
 * 背景：纯内存操作；nonce 由原文 SHA-256 得出，相同原文得到相同占位符，便于缓存和测试。
 * 参数：text，非空字符串；options 可含 protectSpice（默认 true）、markdown（默认 false，为 true 时保留 Markdown 列表语义且额外保护缩进代码）。
 * @param {*} text 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：{masked,segments,byToken,nonce}；byToken 为 Map，仅供当前进程分块校验使用，不写入 JSON 清单。
 * 异常：text 不是字符串或已存在同格式占位符时抛出 TypeError/Error。
 * 示例：const mask = maskProtectedText('Run `.tran 1u 10m` at https://x.test', { markdown: true });。
 */
export function maskProtectedText(text, options = {}) {
  if (typeof text !== 'string') throw new TypeError('maskProtectedText 只接受字符串');
  if (new RegExp(TOKEN_PATTERN_SOURCE).test(text)) {
    throw new Error('原文已包含翻译占位符格式，拒绝继续以避免恢复歧义');
  }
  const protectSpice = options.protectSpice !== false;
  const markdown = options.markdown === true;
  const ranges = [];
  collectFencedCodeRanges(text, ranges);
  if (markdown) collectRegexRanges(text, /^(?: {4}|\t)[^\n]*(?:\n|$)/gm, 'indented-code', ranges);
  collectRegexRanges(text, /<!--[\s\S]*?-->/g, 'html-comment', ranges);
  collectRegexRanges(text, /<(pre|code|script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, 'html-raw-block', ranges);
  collectRegexRanges(text, /``[\s\S]*?``/g, 'inline-code', ranges);
  collectRegexRanges(text, /`[^`\n]*`/g, 'inline-code', ranges);
  if (protectSpice) {
    // 通用点指令覆盖 .step/.noise/.pz/.tf 以及未来新增的分析、控制命令；只保护行首
    // 点号开头的整行，避免把自然语言句中的 “.noise” 等普通单词误判为指令。
    collectRegexRanges(text, /^[ \t]*\.[A-Za-z_][A-Za-z0-9_]*\b[^\n]*/gim, 'spice-directive', ranges);
    if (!markdown) collectRegexRanges(text, /^[ \t]*\*[^\n]*/gm, 'spice-comment', ranges);
    collectRegexRanges(text, /^[ \t]*[RCLDQMVIXEBFGHWSTU][0-9][A-Za-z0-9_]*[ \t]+\S+[ \t]+\S+[^\n]*/gim, 'spice-card', ranges);
    collectRegexRanges(text, /^[ \t]*(?:\$[ \t]+)?(?:bspice|ngspice)[ \t]+[^\n]*/gim, 'cli-command', ranges);
  }
  collectRegexRanges(text, /<\/?[A-Za-z][^>]*>/g, 'html-tag', ranges);
  collectRegexRanges(text, /<![^>]*>/g, 'html-declaration', ranges);
  collectRegexRanges(text, /\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g, 'markdown-link-target', ranges, 1);
  collectRegexRanges(text, /^[ \t]*\[[^\]]+\]:[ \t]*(\S+)/gm, 'markdown-reference-target', ranges, 1);
  collectRegexRanges(text, /https?:\/\/[^\s<>"'()]+/gi, 'bare-url', ranges);
  const nonce = sha256(text).slice(0, 6).toUpperCase();
  const applied = applyRanges(text, ranges, nonce);
  const byToken = new Map();
  for (const segment of applied.segments) byToken.set(segment.token, segment);
  return { ...applied, byToken, nonce };
}

/**
 * 按最大字符数把已掩码文档切分为可独立缓存的连续片段。
 *
 * 用途：避免超大 HTML 或长文档超出模型上下文，并支持按块恢复。
 * 背景：优先在段落、换行或空格处切分，必要时在占位符边界调整；所有片段按原顺序拼接必须逐字等于 masked。
 * 参数：masked，已掩码全文；maxChars，单块最大字符数，默认 12000；nonce，当前文档占位符标识。
 * @param {*} masked 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} maxChars 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} nonce 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：string[]，连续且无遗漏的文本块；空字符串返回空数组。
 * 异常：maxChars 小于 64 时抛出 RangeError，防止无法容纳占位符。
 * 示例：const chunks = splitMaskedDocument(mask.masked, 4000, mask.nonce)。
 */
export function splitMaskedDocument(masked, maxChars = 12000, nonce = '000000') {
  if (!Number.isFinite(maxChars) || maxChars < 64) throw new RangeError('maxChars 必须至少为 64');
  if (masked.length === 0) return [];
  const chunks = [];
  let start = 0;
  const tokenPrefix = `@@BS${nonce}-`;
  const tokenPattern = new RegExp(`^@@BS${nonce}-[0-9]+@@`);
  while (start < masked.length) {
    let end = Math.min(masked.length, start + Math.floor(maxChars));
    if (end < masked.length) {
      const paragraph = masked.lastIndexOf('\n\n', end);
      if (paragraph >= start + Math.floor(maxChars / 2)) end = paragraph + 2;
      else {
        const newline = masked.lastIndexOf('\n', end);
        if (newline >= start + Math.floor(maxChars / 2)) end = newline + 1;
        else {
          const space = masked.lastIndexOf(' ', end);
          if (space >= start + Math.floor(maxChars / 2)) end = space + 1;
        }
      }
      // 找切点前最后一个 token 前缀，并用真实匹配长度判断是否跨切点；不假设序号位数，
      // 因而五位及更长 token 也不会被切成两段。start 已是上一轮的安全边界。
      const tokenStart = masked.lastIndexOf(tokenPrefix, end - 1);
      if (tokenStart >= start && tokenStart < end) {
        const possibleToken = tokenPattern.exec(masked.slice(tokenStart))?.[0];
        if (possibleToken && tokenStart + possibleToken.length > end) {
          end = tokenStart > start ? tokenStart : tokenStart + possibleToken.length;
        }
      }
    }
    if (end <= start) end = Math.min(masked.length, start + Math.floor(maxChars));
    chunks.push(masked.slice(start, end));
    start = end;
  }
  return chunks;
}

/**
 * 提取片段中出现的占位符及其映射。
 *
 * 用途：为每个文档块构造局部恢复表，避免把整篇 HTML 的映射传入每次校验。
 * 背景：只按 token 从 mask.byToken 取原文；未知 token 不加入结果，后续序列校验会发现。
 * 参数：mask，maskProtectedText 的返回值；chunk，已掩码文本块。
 * @param {*} mask 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} chunk 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：{segments,byToken}，按 chunk 中首次出现顺序排列；byToken 为当前块的 Map。
 * 异常：mask.byToken 缺失时抛出 TypeError；正常调用不抛错。
 * 示例：const local = maskForChunk(mask, chunks[0])。
 */
export function maskForChunk(mask, chunk) {
  // 与 extractTokenSequence 使用同一“任意位数”边界，确保 10000+ 序号能进入局部恢复表。
  const tokenRegex = new RegExp(`@@BS${mask.nonce}-[0-9]+@@`, 'g');
  const segments = [];
  const byToken = new Map();
  for (const match of chunk.matchAll(tokenRegex)) {
    const segment = mask.byToken.get(match[0]);
    if (segment && !byToken.has(segment.token)) {
      segments.push(segment);
      byToken.set(segment.token, segment);
    }
  }
  return { segments, byToken, nonce: mask.nonce };
}

/**
 * 提取文本中的全部占位符序列。
 *
 * 用途：同时检查数量、顺序以及是否存在伪造/拼错的占位符。
 * 背景：匹配任意 nonce，而不只匹配当前 nonce，因此模型臆造的同类 token 也会导致失败。
 * 参数：text，原文掩码或译文。
 * @param {*} text 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：string[]，按出现顺序排列的 token；没有占位符时返回空数组。
 * 异常：text 不是字符串时由 matchAll 抛出 TypeError。
 * 示例：extractTokenSequence('a @@BSABC123-0000@@ b') 返回对应 token 数组。
 */
function extractTokenSequence(text) {
  const tokens = [];
  for (const match of text.matchAll(new RegExp(TOKEN_PATTERN_SOURCE, 'g'))) tokens.push(match[0]);
  return tokens;
}

/**
 * 计算 Markdown 结构签名。
 *
 * 用途：检测译文是否丢失标题、列表、引用、表格分隔行或链接结构。
 * 背景：只提取结构标记，不比较可翻译的自然语言；占位符在调用前仍保留，因此代码和标签由 token 序列保护。
 * 参数：text，已掩码或已恢复的 Markdown/描述文本。
 * @param {*} text 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：{headings,lists,blockQuotes,tables,links,images,references}，可直接 JSON 序列化比较。
 * 异常：text 不是字符串时抛出 TypeError。
 * 示例：const signature = structureSignature('# H\n\n|a|b|\n|-|-|')。
 */
function structureSignature(text) {
  const headings = [];
  for (const match of text.matchAll(/^ {0,3}(#{1,6})[ \t]+/gm)) headings.push(match[1].length);
  let lists = 0;
  for (const _match of text.matchAll(/^[ \t]{0,3}(?:[-+*]|\d+[.)])[ \t]+/gm)) lists++;
  let blockQuotes = 0;
  for (const _match of text.matchAll(/^[ \t]*>[ \t]?/gm)) blockQuotes++;
  const tables = [];
  for (const match of text.matchAll(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/gm)) {
    tables.push(match[0].replace(/\s+/g, ''));
  }
  const links = countOccurrences(text, '](');
  const images = countOccurrences(text, '![');
  const references = countOccurrences(text, '][');
  return { headings, lists, blockQuotes, tables, links, images, references };
}

/**
 * 校验译文的占位符与 Markdown 结构，并恢复受保护原文。
 *
 * 用途：确保校验失败的译文不会被缓存为成功或写入 sidecar。
 * 背景：先比较 token 序列（数量与顺序）和结构签名，再用局部映射恢复；不接受空译文。
 * 参数：maskedSource，发送给翻译器的原文掩码；translated，模型返回的译文；mask，当前块的映射。
 * @param {*} maskedSource 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} translated 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} mask 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：string，恢复代码、链接目标、HTML 标签和 SPICE 行后的完整译文。
 * 异常：译文为空、token 数量/顺序变化、出现未知 token、结构签名不一致或恢复后残留 token 时抛出 Error，code 为 TRANSLATION_VALIDATION。
 * 示例：const finalText = validateAndRestore('译 @@BSABC123-0000@@', '译 @@BSABC123-0000@@', mask)。
 */
export function validateAndRestore(maskedSource, translated, mask) {
  if (typeof translated !== 'string' || translated.trim().length === 0) {
    throw Object.assign(new Error('译文为空'), { code: 'TRANSLATION_VALIDATION' });
  }
  const sourceTokens = extractTokenSequence(maskedSource);
  const translatedTokens = extractTokenSequence(translated);
  let tokenSequenceMatches = sourceTokens.length === translatedTokens.length;
  if (tokenSequenceMatches) {
    for (let index = 0; index < sourceTokens.length; index++) {
      if (sourceTokens[index] !== translatedTokens[index]) {
        tokenSequenceMatches = false;
        break;
      }
    }
  }
  if (!tokenSequenceMatches) {
    throw Object.assign(
      new Error(`占位符序列不一致：原文 ${sourceTokens.length} 个，译文 ${translatedTokens.length} 个`),
      { code: 'TRANSLATION_VALIDATION' },
    );
  }
  const before = structureSignature(maskedSource);
  const after = structureSignature(translated);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw Object.assign(new Error('Markdown 结构签名不一致'), { code: 'TRANSLATION_VALIDATION' });
  }
  let restored = translated;
  for (const segment of mask.segments) {
    restored = restored.split(segment.token).join(segment.original);
  }
  if (new RegExp(TOKEN_PATTERN_SOURCE).test(restored)) {
    throw Object.assign(new Error('恢复后仍残留未知占位符'), { code: 'TRANSLATION_VALIDATION' });
  }
  return restored;
}

/**
 * 构造发送给 OpenAI 兼容接口的翻译提示词。
 *
 * 用途：明确要求只翻译自然语言、逐项返回 JSON，并逐字保留占位符和 Markdown 标记。
 * 背景：提示词不含 API key；调用方应把它视为会发送到外部服务的内容，受 --allow-external-text 约束。
 * 参数：targetLang，目标语言标签，例如 zh-CN；kind，内容种类；texts，已掩码文本数组。
 * @param {*} targetLang 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} kind 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} texts 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：string，包含 JSON 输入数组和输出格式要求的用户消息。
 * 异常：texts 不是非空字符串数组时抛出 TypeError/RangeError。
 * 示例：buildTranslationPrompt('zh-CN', 'model-description', ['Negative'])。
 */
export function buildTranslationPrompt(targetLang, kind, texts) {
  if (!Array.isArray(texts) || texts.length === 0) throw new TypeError('texts 必须是非空字符串数组');
  for (const text of texts) {
    if (typeof text !== 'string') throw new TypeError('texts 必须全部是字符串');
  }
  const payload = JSON.stringify({ targetLang, kind, texts });
  return [
    `You are a professional translator. Translate each text to ${targetLang}.`,
    'Preserve every @@BS...@@ placeholder exactly, including count and order.',
    'Do not translate or alter code, SPICE directives, URLs, HTML tags, Markdown link targets, headings, tables, list markers, or punctuation used by structure.',
    'Return only valid JSON in the form {"translations":["..."]} with exactly one translated string per input item, in the same order.',
    'Do not add explanations, markdown fences, or extra object keys.',
    `INPUT_JSON: ${payload}`,
  ].join('\n');
}
