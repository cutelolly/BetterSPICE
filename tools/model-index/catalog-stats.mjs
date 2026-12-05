#!/usr/bin/env node
// 模型 catalog / 许可来源 / Web 保留结果的可复现统计。
// 用途：从当前 ui/public/catalog 与 library/licenses/sources.json 重新计算数量，避免 README、
// 旧台账和 Web 构建日志各说各话。
// 背景：sources.json 的 models 字段是写入台账时的历史快照；本脚本不修改任何 status、
// allow_prefixes 或 exclude_prefixes。Web 数字直接调用 ui/vite-web.ts 的 buildWebCatalog，
// 因而与正式构建使用同一套来源、路径前缀和加密过滤规则。
// 用法：
//   node tools/model-index/catalog-stats.mjs
//   node tools/model-index/catalog-stats.mjs --write
//   node tools/model-index/catalog-stats.mjs --json /tmp/catalog-stats.json
//   node tools/model-index/catalog-stats.mjs --check
// 参数：--catalog <dir> 覆盖 catalog；--ledger <file> 覆盖许可台账；
//       --web-out <dir> 保留 Web 过滤产物（默认使用并清理系统临时目录）；
//       --json <file> 同时写入 JSON；--write 写入 library/licenses/catalog-stats.json；
//       --check 与 --write 的默认文件比较，不一致时退出 1。
// 返回值：成功退出 0；参数、读取、JSON 解析或过滤失败时退出 1；--check 发现快照过期也退出 1。
// 异常：所有异常由入口捕获并输出到 stderr，不伪造统计结果。示例见文件顶部用法。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWebCatalog, sourceKey } from '../../ui/vite-web.ts';
import { readVerified, writeVerified, preflightDir } from './verified-io.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const defaultCatalog = path.join(root, 'ui', 'public', 'catalog');
const defaultLedger = path.join(root, 'library', 'licenses', 'sources.json');
const defaultReport = path.join(root, 'library', 'licenses', 'catalog-stats.json');

/**
 * 解析命令行参数。
 * 用途：把可选路径和写入开关转换为结构化配置。
 * 背景：本机 Python 不可用，因此统计入口使用 Node；参数保持少而明确，不引入解析依赖。
 * 参数：argv，字符串数组，通常为 process.argv.slice(2)。
 * @param {string[]} argv 命令行参数。
 * 返回值：{ catalog, ledger, webOut?, json?, write, check }；路径均已解析为绝对路径。
 * 异常：遇到未知参数或缺少选项值时抛出 Error；调用方负责打印并设置退出码。
 * 示例：parseArgs(['--write']) 返回 write=true、catalog 指向默认 catalog。
 */
function parseArgs(argv) {
  const options = { catalog: defaultCatalog, ledger: defaultLedger, write: false, check: false };
  const valueOptions = new Map([
    ['--catalog', 'catalog'],
    ['--ledger', 'ledger'],
    ['--web-out', 'webOut'],
    ['--json', 'json'],
  ]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--write') { options.write = true; continue; }
    if (arg === '--check') { options.check = true; continue; }
    const key = valueOptions.get(arg);
    if (!key) throw new Error(`unknown argument: ${arg}`);
    const value = argv[++i];
    if (!value) throw new Error(`${arg} needs a path`);
    options[key] = path.resolve(value);
  }
  if (options.write && options.json) throw new Error('--write and --json cannot be used together');
  return options;
}

/**
 * 读取全量模型分片并统计不依赖许可判定的字段。
 * 用途：得到 catalog 总数、非空 description、加密标记、当前 issue/b/p 状态和退役记录数。
 * 背景：历史 broken 10,952 是 2026-10-24 的退役 README 数字；当前 st=b、st=p、issue 字段和
 * retired.json 是不同口径，不能相加或互相替代。
 * 参数：catalog，catalog 目录的绝对路径。
 * @param {string} catalog 模型分片目录。
 * 返回值：{ entries, shards, generated, categories, current }；entries 为原始模型记录数组。
 * 异常：目录不存在、分片 JSON 损坏或不是数组时抛出 Error。
 * 示例：readCatalog(defaultCatalog).current.total 为当前 models-*.json 的记录总数。
 */
function readCatalog(catalog) {
  if (!fs.statSync(catalog).isDirectory()) throw new Error(`catalog is not a directory: ${catalog}`);
  const shards = fs.readdirSync(catalog).filter(name => /^models-.*\.json$/.test(name)).sort();
  const entries = [];
  const statusCounts = {};
  let descriptionNonEmpty = 0;
  let encryptedFlag = 0;
  let encryptedOrPspiceStatus = 0;
  let issueField = 0;
  let replacedBy = 0;
  const ids = new Set();
  let duplicateIds = 0;
  for (const name of shards) {
    const value = JSON.parse(readVerified(path.join(catalog, name), { encoding: 'utf8' }));
    if (!Array.isArray(value)) throw new Error(`${name} is not a JSON array`);
    for (const entry of value) {
      entries.push(entry);
      const status = entry.st || '(none)';
      statusCounts[status] = (statusCounts[status] || 0) + 1;
      if (typeof entry.description === 'string' && entry.description.trim()) descriptionNonEmpty++;
      if (entry.encrypted === true) encryptedFlag++;
      if (entry.encrypted === true || entry.st === 'e' || entry.st === 'p') encryptedOrPspiceStatus++;
      if (entry.issue) issueField++;
      if (entry.replacedBy) replacedBy++;
      if (ids.has(entry.id)) duplicateIds++;
      else ids.add(entry.id);
    }
  }
  const categoriesPath = path.join(catalog, 'categories.json');
  const categories = fs.existsSync(categoriesPath) ? JSON.parse(readVerified(categoriesPath, { encoding: 'utf8' })) : null;
  const retiredPath = path.join(catalog, 'retired.json');
  const retired = fs.existsSync(retiredPath) ? JSON.parse(readVerified(retiredPath, { encoding: 'utf8' })) : null;
  const current = {
    total: entries.length,
    uniqueIds: ids.size,
    duplicateIds,
    descriptionNonEmpty,
    encryptedFlag,
    encryptedOrPspiceStatus,
    issueField,
    replacedBy,
    statusCounts,
    categoriesGenerated: categories?.generated ?? null,
    categoriesTotal: categories?.total ?? null,
    categoriesStatusCounts: categories?.status_counts ?? null,
    categoriesStatusNote: 'categories.json status_counts was produced by the older audit and differs slightly from the current shard entries (w/c/p); the recomputed statusCounts above are authoritative for the files read here.',
    retiredRecords: retired && typeof retired.count === 'number' ? retired.count : null,
    retiredGenerated: retired?.generated ?? null,
    shards: shards.length,
  };
  return { entries, generated: categories?.generated ?? null, categories, current };
}

/**
 * 统计许可台账的来源状态及当前 catalog 中各状态对应的模型数。
 * 用途：同时给出来源条目数和模型数，并单列“catalog 有、台账无”的 unknownSources。
 * 背景：unknown 的默认语义是不允许 Web 发布；本函数只计数，不把 unknown 改成 allowed。
 * 参数：entries 为模型记录；ledgerDoc 为 sources.json 的完整对象。
 * @param {Array<object>} entries 模型记录。
 * @param {object} ledgerDoc 许可台账对象。
 * 返回值：{ ledgerSources, sourceCounts, modelsByStatus, missingLedgerSources, unknownStatusSources }。
 * 异常：sources 不是数组或来源缺少 source 字段时抛出 Error。
 * 示例：sourceCounts 通常含 allowed、not-allowed、unknown 三项，合计为台账来源数。
 */
function summarizeSources(entries, ledgerDoc) {
  if (!Array.isArray(ledgerDoc.sources)) throw new Error('ledger sources is not an array');
  const bySource = new Map();
  const sourceCounts = {};
  const modelsByStatus = {};
  const unknownStatusSources = [];
  for (const source of ledgerDoc.sources) {
    if (typeof source.source !== 'string' || !source.source) throw new Error('ledger entry without a source name');
    if (bySource.has(source.source)) throw new Error(`duplicate ledger source: ${source.source}`);
    bySource.set(source.source, source);
    sourceCounts[source.status] = (sourceCounts[source.status] || 0) + 1;
    if (source.status === 'unknown') unknownStatusSources.push(source.source);
  }
  const missing = new Set();
  for (const entry of entries) {
    const key = sourceKey(entry.source, String(entry.file ?? ''));
    const source = bySource.get(key);
    if (!source) { missing.add(key); modelsByStatus.unknown = (modelsByStatus.unknown || 0) + 1; continue; }
    const status = source.status;
    modelsByStatus[status] = (modelsByStatus[status] || 0) + 1;
  }
  for (const status of Object.keys(sourceCounts)) modelsByStatus[status] ||= 0;
  unknownStatusSources.sort();
  return {
    ledgerSources: ledgerDoc.sources.length,
    ledgerGenerated: ledgerDoc.generated ?? null,
    sourceCounts,
    modelsByStatus,
    missingLedgerSources: [...missing].sort(),
    unknownStatusSources,
  };
}

/**
 * 从历史退役 README 读取 10,952 这一旧口径数字。
 * 用途：在统计 JSON 中明确保留历史 broken 数，防止把它当成当前 catalog 或当前 st=b。
 * 背景：该数字来自 library/broken/README.md 的 2026-10-24 快照；文件缺失或措辞变化时返回 null，
 * 不推测、不用当前退役记录数替代。
 * 参数：rootDir 为仓库根目录。
 * @param {string} rootDir 仓库根目录。
 * 返回值：{ historicalBrokenRetired, generated, note }；无法解析时 historicalBrokenRetired 为 null。
 * 异常：不向外抛出文件读取异常；仅在文件存在且匹配时返回数字。
 * 示例：返回 historicalBrokenRetired=10952，并附带“不可与当前状态相加”的说明。
 */
function historicalBrokenSummary(rootDir) {
  const file = path.join(rootDir, 'library', 'broken', 'README.md');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { text = ''; }
  const match = /\*\*\s*([\d,]+)\s+entries retired\.\*\*/i.exec(text);
  const generated = /Generated\s+([^\n]+)/i.exec(text)?.[1]?.trim() ?? null;
  return {
    historicalBrokenRetired: match ? Number(match[1].replace(/,/g, '')) : null,
    generated,
    note: 'Historical library/broken README snapshot only; not the current catalog total, st=b count, issue count, or retired.json count.',
  };
}

/**
 * 执行真实 Web 过滤并汇总保留/剔除结果。
 * 用途：输出与 ui/vite-web.ts 完全一致的 kept、dropped、allowedSources 和 unknownSources。
 * 背景：buildWebCatalog 会清空并重建 outDir，因此默认使用本次命令独占的临时目录；调用方显式
 * 指定 --web-out 时则保留产物供检查。加密判断包括 encrypted=true、st=e、st=p。
 * 参数：catalog、ledger、webOut 为路径；keepWebOut 表示是否保留显式输出目录。
 * @param {string} catalog catalog 目录。
 * @param {string} ledger 许可台账路径。
 * @param {string|undefined} webOut 可选的 Web 产物保留目录。
 * 返回值：{ stats, excluded, outDir, cleaned }；stats 为 buildWebCatalog 的原始统计。
 * 异常：过滤或写文件失败时抛出 Error；临时目录清理失败不会掩盖原始统计，但会报告给调用方。
 * 示例：summarizeWeb(...) 返回 stats.kept=583、excluded=160201（随快照变化）。
 */
function summarizeWeb(catalog, ledger, webOut) {
  const temporary = !webOut;
  const outDir = webOut || fs.mkdtempSync(path.join(os.tmpdir(), 'bs-catalog-stats-'));
  try {
    const stats = buildWebCatalog(catalog, outDir, ledger);
    const excluded = stats.total - stats.kept;
    return {
      total: stats.total,
      kept: stats.kept,
      excluded,
      keptByKind: stats.keptByKind,
      dropped: stats.dropped,
      droppedBySource: stats.droppedBySource,
      allowedSources: stats.allowedSources,
      unknownSources: stats.unknownSources,
      outDir: temporary ? null : outDir,
    };
  } finally {
    if (temporary) fs.rmSync(outDir, { recursive: true, force: true });
  }
}

/**
 * 统计 UI 实际加载的内置 .bspart 零件，区分磁盘文件数与 KIND_MAP 支持的模型数。
 *
 * 用途：解释库面板“总数”与 models-*.json 合计的差额。
 * 背景：ui/src/panels/library/catalog.ts 的 import.meta.glob 会枚举 parts/library/*.bspart，
 * 但 loadParts() 只接受已知 KIND_MAP；模块、开发板和特殊 MCU 文件存在于目录中，却不计入模型总数。
 * 本函数只复刻 kind 白名单，不执行 .bspart、不修改文件，也不把这 23 个左右的内置零件并入 Web 许可 catalog。
 *
 * 参数：rootDir 为仓库根目录。
 * @param {string} rootDir 仓库根目录。
 * 返回值：{ files, uiLoaded, skippedKinds, catalogPlusUiLoaded }；无法读取目录时返回 null。
 * 异常：单个 JSON 损坏时计入 invalid，不中断其他统计；目录不存在时返回 null。
 * 示例：若 catalog=160784、uiLoaded=23，则 catalogPlusUiLoaded=160807。
 */
function summarizeBuiltinParts(rootDir) {
  const dir = path.join(rootDir, 'parts', 'library');
  if (!fs.existsSync(dir)) return null;
  // 与 ui/src/panels/library/catalog.ts 的 KIND_MAP 键保持一致；新增支持类别时必须同步两处。
  const supportedKinds = new Set([
    'analog.comparator', 'analog.opamp', 'analog.reference', 'analog.timer555',
    'diode.led', 'diode.rectifier', 'diode.schottky', 'diode.tvs', 'diode.zener', 'diode.signal',
    'passive.capacitor', 'passive.inductor', 'passive.resistor',
    'regulator.buck', 'regulator.boost', 'regulator.ldo',
    'transistor.nmos', 'transistor.pmos', 'transistor.npn', 'transistor.pnp', 'transistor.njf', 'transistor.igbt',
  ]);
  const files = fs.readdirSync(dir).filter(name => name.endsWith('.bspart')).sort();
  const skippedKinds = {};
  let uiLoaded = 0;
  let invalid = 0;
  for (const name of files) {
    try {
      const doc = JSON.parse(readVerified(path.join(dir, name), { encoding: 'utf8' }));
      if (supportedKinds.has(doc.kind) && doc.identity?.mpn) uiLoaded++;
      else {
        const kind = typeof doc.kind === 'string' ? doc.kind : '(missing)';
        skippedKinds[kind] = (skippedKinds[kind] || 0) + 1;
      }
    } catch { invalid++; }
  }
  return { files, uiLoaded, invalid, skippedKinds, note: 'UI total is catalog total plus supported built-in BSPART entries; unsupported modules are not counted as catalog models.' };
}

/**
 * 生成完整、确定性的统计报告。
 * 用途：组合 catalog、许可来源、Web 过滤和历史退役口径。
 * 背景：报告不包含当前时间或本机绝对路径，便于提交快照并做 --check；catalogGenerated 取自原
 * categories.json，不代表本次统计执行日期。
 * 参数：options 为 parseArgs 的结果。
 * @param {ReturnType<typeof parseArgs>} options 已解析的命令行选项。
 * 返回值：可直接 JSON.stringify 的报告对象。
 * 异常：读取、解析和过滤异常继续向入口传播。
 * 示例：buildReport(parseArgs([])) 不写仓库文件，只返回对象。
 */
function buildReport(options) {
  const catalogDoc = readCatalog(options.catalog);
  const ledgerDoc = JSON.parse(readVerified(options.ledger, { encoding: 'utf8' }));
  const sources = summarizeSources(catalogDoc.entries, ledgerDoc);
  const web = summarizeWeb(options.catalog, options.ledger, options.webOut);
  const historical = historicalBrokenSummary(root);
  const builtinParts = summarizeBuiltinParts(root);
  // buildWebCatalog 先检查 allowed + allow/exclude_prefixes，再检查加密。因此 allowedModels
  // 是“来源和目录规则允许”的 598 条，不等于最终 kept=583；这里独立复算两层差额。
  const ledgerBySource = new Map(ledgerDoc.sources.map(s => [s.source, s]));
  let allowedByPath = 0;
  const allowedPathDropped = [];
  const encryptedAfterPath = [];
  for (const entry of catalogDoc.entries) {
    const key = sourceKey(entry.source, String(entry.file ?? ''));
    const source = ledgerBySource.get(key);
    if (!source || source.status !== 'allowed') continue;
    const relative = entry.source === 'raw' || entry.source === 'rawfix' ? String(entry.file).split('/').slice(1).join('/') : String(entry.file);
    const allowedPath = (!source.allow_prefixes || source.allow_prefixes.some(p => relative.startsWith(p)))
      && (!source.exclude_prefixes || !source.exclude_prefixes.some(p => relative.startsWith(p)));
    if (!allowedPath) { allowedPathDropped.push({ id: entry.id, source: key, file: entry.file }); continue; }
    allowedByPath++;
    if (entry.encrypted === true || entry.st === 'e' || entry.st === 'p') encryptedAfterPath.push(entry.id);
  }
  web.allowedByPath = allowedByPath;
  web.allowedPathDropped = allowedPathDropped;
  web.encryptedAfterPath = encryptedAfterPath.length;
  web.exclusionBreakdown = {
    sourceNotAllowedOrUnknown: web.droppedBySource ? Object.entries(web.droppedBySource).filter(([, v]) => v.status !== 'allowed').reduce((n, [, v]) => n + v.models, 0) : null,
    allowedButPathExcluded: allowedPathDropped.length,
    allowedAndPathAllowedButEncrypted: encryptedAfterPath.length,
  };
  const consistency = {
    catalogMatchesCategoriesTotal: catalogDoc.current.categoriesTotal === null || catalogDoc.current.categoriesTotal === catalogDoc.current.total,
    webTotalMatchesCatalog: web.total === catalogDoc.current.total,
    dropPartitionMatchesExcluded: web.dropped.notAllowed + web.dropped.encrypted === web.excluded,
    allowedPathPartition: allowedByPath - encryptedAfterPath.length === web.kept,
  };
  return {
    schema: 1,
    catalog: catalogDoc.current,
    builtinParts: builtinParts ? { ...builtinParts, catalogPlusUiLoaded: catalogDoc.current.total + builtinParts.uiLoaded } : null,
    sources,
    web,
    retiredHistory: historical,
    consistency,
  };
}

/**
 * 脚本入口：读取参数、生成报告、输出并按要求写入或比较。
 * 用途：提供可复现的 Node 命令和真实退出码。
 * 背景：--check 供测试或 CI 发现提交的 catalog-stats.json 与当前快照不一致；它不会更新文件。
 * 参数：argv，默认为进程参数。
 * @param {string[]} [argv] 命令行参数。
 * 返回值：成功返回 0；check 不一致返回 1；异常返回 1。
 * 异常：捕获所有异常，向 stderr 输出 `[catalog-stats] ...`，不继续抛出。
 * 示例：node tools/model-index/catalog-stats.mjs --check；退出 0 表示快照一致。
 */
function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
    const report = buildReport(options);
    const text = JSON.stringify(report, null, 2) + '\n';
    process.stdout.write(text);
    const output = options.json || (options.write ? defaultReport : null);
    if (output) {
      preflightDir(path.dirname(output));
      const written = writeVerified(output, text);
      console.error(`[catalog-stats] wrote ${output} (sha256=${written.sha256})`);
    }
    if (options.check) {
      const expected = readVerified(defaultReport, { encoding: 'utf8' });
      if (expected !== text) {
        console.error(`[catalog-stats] stale report: ${defaultReport}; run node tools/model-index/catalog-stats.mjs --write`);
        return 1;
      }
    }
    const failedConsistency = Object.entries(report.consistency).filter(([, ok]) => !ok);
    if (failedConsistency.length) {
      console.error(`[catalog-stats] consistency checks failed: ${failedConsistency.map(([name]) => name).join(', ')}`);
      return 1;
    }
    return 0;
  } catch (error) {
    console.error(`[catalog-stats] ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

process.exitCode = main();
