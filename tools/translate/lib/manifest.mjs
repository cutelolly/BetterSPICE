/**
 * 模型描述与 Markdown/HTML 文档的只读输入清单。
 *
 * 背景：翻译结果不得回写 models-*.json 或 docs；本模块只提取定位信息、稳定身份和哈希。
 * 模型描述不参与 id、kind、mpn、file、source、st、status、许可等字段的生成或修改。
 */
import path from 'node:path';
import { readdir } from 'node:fs/promises';
import { readTextVerified, sha256, toPosix } from './io.mjs';
import { maskProtectedText, maskForChunk, splitMaskedDocument } from './protect.mjs';

/** 当前清单结构版本；字段不兼容变化时应递增。 */
export const MANIFEST_SCHEMA_VERSION = 1;

/**
 * 校验清单自哈希，拒绝被截断或手工篡改的复用清单。
 *
 * 用途：--reuse-manifest/export 前确认 items、files 和 summary 未发生非预期变化。
 * 背景：计算时移除 manifestHash 字段，与 buildManifest 写入前的规范化 JSON 保持一致；不读取或输出 API key。
 * 参数：manifest，待校验的普通对象。
 * @param {*} manifest 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：string，校验通过时返回原 manifestHash。
 * 异常：缺少 manifestHash、结构版本不支持或哈希不一致时抛出 Error。
 * 示例：const hash = verifyManifestHash(manifest)。
 */
export function verifyManifestHash(manifest) {
  if (!manifest || typeof manifest !== 'object' || manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    throw new Error('清单结构或 schemaVersion 不受支持');
  }
  const expected = manifest.manifestHash;
  if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected)) throw new Error('清单缺少有效 manifestHash');
  const clone = { ...manifest };
  delete clone.manifestHash;
  const actual = sha256(JSON.stringify(clone));
  if (actual !== expected) throw new Error(`清单自哈希不一致，拒绝复用：expected=${expected}, actual=${actual}`);
  return expected;
}

/** 视为模型自然语言说明的字段；仅这两个字段会进入翻译候选。 */
const DESCRIPTION_FIELDS = ['description', 'desc'];

/**
 * 判断字段名是否属于不得被译文影响的 ID/许可/状态元数据。
 *
 * 用途：测试和审计时统一识别需要原样保留的字段。
 * 背景：当前 catalog 使用 id、source、st，许可信息主要位于外部 sources.json；函数同时覆盖常见的 license/status 命名。
 * 参数：fieldName，模型记录的字段名。
 * @param {*} fieldName 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：boolean，true 表示该字段属于身份、许可、来源或状态元数据。
 * 异常：非字符串输入会被转为小写形式，通常返回 false；调用方应传字段名字符串。
 * 示例：isImmutableModelField('license') 返回 true，isImmutableModelField('description') 返回 false。
 */
export function isImmutableModelField(fieldName) {
  return /^(?:id|kind|mpn|part|file|line|type|source|st|status|license|licenses|license_id|licenseId|spdx|copyright|encrypted|dialect|pins|replacedBy|issue|copies)$/.test(String(fieldName));
}

/**
 * 为没有 id 的模型记录构造不依赖描述的稳定身份。
 *
 * 用途：满足无 id 分片仍可跨运行关联缓存的要求。
 * 背景：只使用 kind、file、mpn、line、type 和同元数据出现序号；绝不使用 description/desc。
 * 参数：entry，原始模型对象；file，相对 catalog 的分片名；occurrence，相同元数据组内从 0 开始的序号。
 * @param {*} entry 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} file 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} occurrence 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：string，形如 fallback:<24 位哈希> 的稳定身份。
 * 异常：entry 为 null/非对象时读取属性抛出 TypeError；调用方已保证是对象。
 * 示例：fallbackModelId({kind:'diode',file:'x.json',mpn:'1N4148'}, 'x.json', 0)。
 */
export function fallbackModelId(entry, file, occurrence) {
  const identityParts = [
    entry.kind ?? '',
    file,
    entry.mpn ?? entry.part ?? '',
    entry.line ?? '',
    entry.type ?? '',
    occurrence,
  ];
  return `fallback:${sha256(JSON.stringify(identityParts)).slice(0, 24)}`;
}

/**
 * 扫描全部 models-*.json，生成非空 description/desc 的清单项。
 *
 * 用途：得到真实 catalog 的候选数量、分片哈希和稳定条目定位，不保存或改写原文字段。
 * 背景：按文件名排序；同一记录若两个字段都非空会分别成为 item。现有 id 直接作为身份，缺失时使用回退身份。
 * 参数：catalogDir，catalog 绝对路径；options 可含 rootDir（用于生成仓库相对 sourcePath，默认 catalogDir 的父级推断不可靠时使用 catalog 相对路径）。
 * @param {*} catalogDir 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<{files:object[],items:object[],summary:object}>；files 含每个分片的 SHA-256，items 含 sourceHash 和 recordIndex。
 * 异常：目录读取、文件 I/O、JSON 解析失败或模型数组格式错误时抛出 Error；重复稳定 itemKey 时抛出 Error，避免译文错配。
 * 示例：const modelScan = await scanModels('D:/repo/ui/public/catalog', { rootDir: 'D:/repo' })。
 */
export async function scanModels(catalogDir, options = {}) {
  const rootDir = options.rootDir || catalogDir;
  const entries = await readdir(catalogDir, { withFileTypes: true });
  const shardNames = [];
  for (const entry of entries) {
    if (entry.isFile() && /^models-.*\.json$/.test(entry.name)) shardNames.push(entry.name);
  }
  shardNames.sort();
  const files = [];
  const items = [];
  const seenKeys = new Set();
  let totalRecords = 0;
  let emptyDescriptionRecords = 0;
  const fieldCounts = { description: 0, desc: 0 };
  for (const name of shardNames) {
    const absolute = path.join(catalogDir, name);
    const text = await readTextVerified(absolute);
    let records;
    try {
      records = JSON.parse(text);
    } catch (error) {
      throw new Error(`模型分片 JSON 解析失败 ${absolute}：${error.message}`, { cause: error });
    }
    if (!Array.isArray(records)) throw new Error(`模型分片必须是数组: ${absolute}`);
    const fileHash = sha256(text);
    const sourcePath = toPosix(path.relative(rootDir, absolute));
    files.push({ kind: 'catalog', sourcePath, sha256: fileHash, records: records.length });
    totalRecords += records.length;
    const fallbackCounts = new Map();
    for (let recordIndex = 0; recordIndex < records.length; recordIndex++) {
      const entry = records[recordIndex];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new Error(`模型记录不是对象: ${sourcePath}#${recordIndex}`);
      }
      let modelId;
      if (entry.id !== undefined && entry.id !== null && String(entry.id).trim() !== '') {
        modelId = `id:${String(entry.id)}`;
      } else {
        const fallbackBase = JSON.stringify([
          entry.kind ?? '', name, entry.mpn ?? entry.part ?? '', entry.line ?? '', entry.type ?? '',
        ]);
        const occurrence = fallbackCounts.get(fallbackBase) || 0;
        fallbackCounts.set(fallbackBase, occurrence + 1);
        modelId = fallbackModelId(entry, name, occurrence);
      }
      let hasTranslatableField = false;
      for (const field of DESCRIPTION_FIELDS) {
        const value = entry[field];
        if (typeof value !== 'string' || value.trim() === '') continue;
        hasTranslatableField = true;
        fieldCounts[field]++;
        const key = `model:${modelId}:${field}`;
        if (seenKeys.has(key)) {
          throw new Error(`稳定 itemKey 重复，拒绝猜测译文归属: ${key} at ${sourcePath}#${recordIndex}`);
        }
        seenKeys.add(key);
        items.push({
          key,
          kind: 'model-description',
          sourcePath,
          shard: name,
          recordIndex,
          field,
          modelId,
          sourceHash: sha256(value),
          chars: value.length,
        });
      }
      if (!hasTranslatableField) emptyDescriptionRecords++;
    }
  }
  return {
    files,
    items,
    summary: {
      shards: shardNames.length,
      totalRecords,
      nonEmptyDescriptions: items.length,
      fieldCounts,
      emptyDescriptionRecords,
    },
  };
}

/**
 * 递归发现 docs 下的 Markdown 和 HTML 文件。
 *
 * 用途：为 30 份左右的文档及未来新增文档建立清单，包含 manual 子目录。
 * 背景：只扫描 docs，不扫描 examples、README 或 release 以外的 Markdown；路径排序保证跨平台一致。
 * 参数：docsDir，docs 绝对路径；rootDir，仓库根目录，用于生成相对 sourcePath。
 * @param {*} docsDir 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} rootDir 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<string[]>，绝对文件路径数组，按仓库相对路径排序。
 * 异常：docs 目录不存在或读取失败时抛出 Error。
 * 示例：const files = await discoverDocuments('D:/repo/docs', 'D:/repo')。
 */
export async function discoverDocuments(docsDir, rootDir) {
  const fs = await import('node:fs/promises');
  const found = [];

  /**
   * 递归遍历目录并收集文档文件。
   *
   * 用途：处理 docs/manual 等子目录，不跟随符号链接。
   * 背景：仅只读目录枚举；遇到符号链接目录会跳过，避免越出仓库。
   * 参数：directory，当前绝对目录。
   * @param {*} directory 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<void>；结果追加到外层 found。
   * 异常：目录读取失败时向调用方抛出。
   * 示例：await walk('D:/repo/docs')。
   */
  async function walk(directory) {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(absolute);
      else if (entry.isFile() && /\.(?:md|markdown|html|htm)$/i.test(entry.name)) found.push(absolute);
    }
  }
  await walk(docsDir);
  /**
   * 按仓库相对路径比较文档顺序。
   *
   * 用途：让 Windows/POSIX 和不同目录遍历顺序产生一致的清单。
   * 背景：只比较规范化字符串，不访问文件内容。
   * 参数：left，左侧绝对路径；right，右侧绝对路径。
   * 返回值：number，localeCompare 的排序结果。
   * 异常：路径不是字符串时由 path.relative 抛出 TypeError。
   * 示例：found.sort(compareDocumentPaths)。
   */
  function compareDocumentPaths(left, right) {
    return toPosix(path.relative(rootDir, left)).localeCompare(toPosix(path.relative(rootDir, right)));
  }
  return found.sort(compareDocumentPaths);
}

/**
 * 为每份文档建立文件级 SHA-256 和字符数记录。
 *
 * 用途：满足 docs 原文内容清单要求，并为后续块翻译提供文档身份。
 * 背景：只读全文；HTML 也按 UTF-8 文本处理，不执行脚本或加载外部资源。
 * 参数：docsDir，docs 绝对路径；options.rootDir 为仓库根；now 未使用，仅为保持选项形态一致。
 * @param {*} docsDir 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<{files:object[],items:object[],summary:object}>；文档 item 的 sourceHash 是整文件哈希。
 * 异常：文件读取或路径计算失败时抛出 Error。
 * 示例：const docScan = await scanDocuments('D:/repo/docs', { rootDir: 'D:/repo' })。
 */
export async function scanDocuments(docsDir, options = {}) {
  const rootDir = options.rootDir || path.dirname(docsDir);
  const absoluteFiles = await discoverDocuments(docsDir, rootDir);
  const files = [];
  const items = [];
  let totalChars = 0;
  for (const absolute of absoluteFiles) {
    const text = await readTextVerified(absolute);
    const sourcePath = toPosix(path.relative(rootDir, absolute));
    const sourceHash = sha256(text);
    totalChars += text.length;
    const record = { kind: 'document', sourcePath, sha256: sourceHash, chars: text.length };
    files.push(record);
    items.push({
      key: `doc:${sourcePath}`,
      kind: 'document',
      sourcePath,
      sourceHash,
      chars: text.length,
    });
  }
  let markdown = 0;
  let html = 0;
  for (const file of files) {
    if (/\.(?:md|markdown)$/i.test(file.sourcePath)) markdown++;
    if (/\.(?:html|htm)$/i.test(file.sourcePath)) html++;
  }
  return {
    files,
    items,
    summary: { documents: files.length, markdown, html, totalChars },
  };
}

/**
 * 扫描模型和文档并组装可 JSON 序列化的输入清单。
 *
 * 用途：作为 plan 模式和后续 send 的统一输入；记录每个输入文件与每条描述的哈希。
 * 背景：不包含原文、API key、endpoint 凭据或绝对工作目录；generatedAt 仅表示清单生成时间。
 * 参数：rootDir，BetterSPICE 仓库根；options 可含 catalogDir/docsDir 覆盖、targetLang（默认 zh-CN）、now（ISO 时间注入）。
 * @param {*} rootDir 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<object>，含 schemaVersion、targetLang、summary、files、items 和不含自身的 manifestHash。
 * 异常：任一输入不存在、JSON 损坏或哈希计算失败时中止，不生成“部分成功”清单。
 * 示例：const manifest = await buildManifest('D:/repo', { targetLang: 'zh-CN' })。
 */
export async function buildManifest(rootDir, options = {}) {
  const catalogDir = options.catalogDir || path.join(rootDir, 'ui', 'public', 'catalog');
  const docsDir = options.docsDir || path.join(rootDir, 'docs');
  const targetLang = options.targetLang || 'zh-CN';
  const modelScan = await scanModels(catalogDir, { rootDir });
  const docScan = await scanDocuments(docsDir, { rootDir });
  const manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    generatedAt: options.now || new Date().toISOString(),
    targetLang,
    summary: {
      models: modelScan.summary,
      docs: docScan.summary,
      totalItems: modelScan.items.length + docScan.items.length,
    },
    files: [...modelScan.files, ...docScan.files],
    items: [...modelScan.items, ...docScan.items],
  };
  manifest.manifestHash = sha256(JSON.stringify(manifest));
  return manifest;
}

/**
 * 将掩码文本中的占位符恢复为原始片段。
 *
 * 用途：计算文档块对应原文的 SHA-256，以及在导出时恢复受保护内容。
 * 背景：只使用当前块的 token 映射，不接受未知 token；不做结构校验，结构校验由 validateAndRestore 负责。
 * 参数：text，含已知占位符的文本；mask，含 segments 的映射对象。
 * @param {*} text 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} mask 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：string，替换全部已知 token 后的文本。
 * 异常：mask.segments 不是数组时抛出 TypeError；未知 token 不在本函数检查范围内。
 * 示例：const originalChunk = restoreKnownTokens(chunk, localMask)。
 */
function restoreKnownTokens(text, mask) {
  let restored = text;
  for (const segment of mask.segments) restored = restored.split(segment.token).join(segment.original);
  return restored;
}

/**
 * 按清单物化待翻译的模型单元。
 *
 * 用途：每个模型分片只读取和解析一次，避免 10 万级条目逐项重读 50 MiB catalog。
 * 背景：会在内存中保留掩码文本与映射；不修改记录对象，也不写回 catalog。
 * 参数：manifest，buildManifest 的返回值；rootDir，仓库根；options 可含 sourcePaths（仅处理指定分片）。
 * @param {*} manifest 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} rootDir 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<object[]>，单元含 key、kind、sourceHash、maskedSource、mask、sourcePath、recordIndex、field。
 * 异常：分片读取/解析失败、定位越界、字段不是非空字符串或清单哈希与当前内容不符时抛出 Error。
 * 示例：const units = await materializeModelUnits(manifest, 'D:/repo')。
 */
export async function materializeModelUnits(manifest, rootDir, options = {}) {
  const wanted = new Set(options.sourcePaths || []);
  const groups = new Map();
  for (const item of manifest.items) {
    if (item.kind !== 'model-description') continue;
    if (wanted.size > 0 && !wanted.has(item.sourcePath)) continue;
    if (!groups.has(item.sourcePath)) groups.set(item.sourcePath, []);
    groups.get(item.sourcePath).push(item);
  }
  const units = [];
  for (const [sourcePath, items] of groups) {
    const absolute = path.resolve(rootDir, sourcePath);
    const text = await readTextVerified(absolute);
    const fileHash = sha256(text);
    let fileRecord = null;
    for (const file of manifest.files) {
      if (file.sourcePath === sourcePath) {
        fileRecord = file;
        break;
      }
    }
    if (fileRecord && fileRecord.sha256 !== fileHash) {
      throw new Error(`模型分片在清单生成后发生变化，请重新扫描: ${sourcePath}`);
    }
    const records = JSON.parse(text);
    for (const item of items) {
      const entry = records[item.recordIndex];
      const original = entry?.[item.field];
      if (typeof original !== 'string' || original.trim() === '') {
        throw new Error(`清单定位到空字段或无效记录: ${item.key} ${sourcePath}#${item.recordIndex}`);
      }
      const sourceHash = sha256(original);
      if (sourceHash !== item.sourceHash) {
        throw new Error(`模型描述在清单生成后发生变化，请重新扫描: ${item.key}`);
      }
      const mask = maskProtectedText(original);
      units.push({
        key: item.key,
        kind: item.kind,
        sourcePath,
        recordIndex: item.recordIndex,
        field: item.field,
        modelId: item.modelId,
        sourceHash,
        chars: original.length,
        maskedSource: mask.masked,
        mask,
      });
    }
  }
  return units;
}

/**
 * 按清单物化文档块单元。
 *
 * 用途：长文档先整体掩码再切块，保证跨块代码和标签不被翻译；块哈希对应恢复出的原文块。
 * 背景：会读取每份选中的文档全文；任何文件哈希与清单不一致都会中止，要求重新扫描。
 * 参数：manifest，输入清单；rootDir，仓库根；options 可含 sourcePaths、chunkChars（默认 12000）。
 * @param {*} manifest 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} rootDir 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<object[]>，每个单元额外含 documentPath、documentHash、chunkIndex、chunkCount 和 originalChunk。
 * 异常：文件读取失败、哈希变化、切块后无法连续拼接或原文哈希不符时抛出 Error。
 * 示例：const docUnits = await materializeDocumentUnits(manifest, 'D:/repo', { chunkChars: 8000 })。
 */
export async function materializeDocumentUnits(manifest, rootDir, options = {}) {
  const wanted = new Set(options.sourcePaths || []);
  const chunkChars = options.chunkChars ?? 12000;
  const units = [];
  for (const item of manifest.items) {
    if (item.kind !== 'document') continue;
    if (wanted.size > 0 && !wanted.has(item.sourcePath)) continue;
    const absolute = path.resolve(rootDir, item.sourcePath);
    const originalDocument = await readTextVerified(absolute);
    const documentHash = sha256(originalDocument);
    if (documentHash !== item.sourceHash) {
      throw new Error(`文档在清单生成后发生变化，请重新扫描: ${item.sourcePath}`);
    }
    const mask = maskProtectedText(originalDocument, { markdown: /\.(?:md|markdown)$/i.test(item.sourcePath) });
    const chunks = splitMaskedDocument(mask.masked, chunkChars, mask.nonce);
    let concatenated = '';
    for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
      const chunk = chunks[chunkIndex];
      concatenated += chunk;
      const localMask = maskForChunk(mask, chunk);
      const originalChunk = restoreKnownTokens(chunk, localMask);
      units.push({
        key: `${item.key}:chunk:${chunkIndex}`,
        kind: 'document-chunk',
        documentKey: item.key,
        sourcePath: item.sourcePath,
        documentHash,
        chunkIndex,
        chunkCount: chunks.length,
        sourceHash: sha256(originalChunk),
        chars: originalChunk.length,
        maskedSource: chunk,
        mask: localMask,
        originalChunk,
      });
    }
    if (concatenated !== mask.masked) throw new Error(`文档切块不能连续还原掩码全文: ${item.sourcePath}`);
  }
  return units;
}
