#!/usr/bin/env node
/**
 * BetterSPICE Task8 可恢复翻译管线命令行入口。
 *
 * 背景：默认 plan 只扫描和写工作清单，不联网。真正发送必须同时提供 --send、
 * --allow-external-text、--max-units、--max-input-chars、--cost-ceiling-usd 和
 * --confirm-cost-usd；endpoint/model 可来自 CLI 或指定环境变量，密钥只允许来自
 * BETTERSPICE_TRANSLATE_API_KEY。本文件不修改 catalog 原文或 docs 原文。
 */
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildManifest, verifyManifestHash } from './lib/manifest.mjs';
import { TranslationCache, FailureLog, defaultWorkPaths } from './lib/cache.mjs';
import { OpenAICompatibleTranslator, normalizeEndpoint } from './lib/translator.mjs';
import { prepareUnits, runPipeline, collectExports } from './lib/pipeline.mjs';
import { preflightDirectory, writeJsonAtomic, writeTextAtomic, readJsonIfExists, redact } from './lib/io.mjs';

/** 从当前文件位置推导 BetterSPICE 仓库根。 */
const REPOSITORY_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** 仅接受值参数的映射；布尔开关单独处理，未知参数（尤其 --api-key）直接拒绝。 */
const VALUE_OPTIONS = new Map([
  ['--root', 'root'],
  ['--catalog', 'catalog'],
  ['--docs', 'docs'],
  ['--work-dir', 'workDir'],
  ['--manifest', 'manifest'],
  ['--target-lang', 'targetLang'],
  ['--endpoint', 'endpoint'],
  ['--model', 'model'],
  ['--source', 'source'],
  ['--kind', 'kind'],
  ['--chunk-chars', 'chunkChars'],
  ['--batch-items', 'batchItems'],
  ['--batch-chars', 'batchChars'],
  ['--concurrency', 'concurrency'],
  ['--requests-per-second', 'requestsPerSecond'],
  ['--retries', 'retries'],
  ['--retry-base-ms', 'retryBaseDelayMs'],
  ['--timeout-ms', 'timeoutMs'],
  ['--max-units', 'maxUnits'],
  ['--max-input-chars', 'maxInputChars'],
  ['--cost-ceiling-usd', 'costCeilingUsd'],
  ['--confirm-cost-usd', 'confirmCostUsd'],
  ['--sidecar-out', 'sidecarOut'],
]);

/** 布尔参数集合。 */
const FLAG_OPTIONS = new Set([
  '--send',
  '--allow-external-text',
  '--no-write',
  '--reuse-manifest',
  '--json',
  '--help',
]);

/**
 * 打印 CLI 用法。
 *
 * 用途：让操作者在不读取源码的情况下了解 plan/send/export 和全部安全参数。
 * 背景：只写 stdout，不读取或打印环境变量值；不发起网络请求。
 * 参数：无。
 * 返回值：void。
 * 异常：stdout 关闭时可能抛出 EPIPE，由入口异常处理。
 * 示例：printUsage()。
 */
function printUsage() {
  console.log(`用法：
  node tools/translate/cli.mjs plan [--no-write] [--json]
  node tools/translate/cli.mjs export [--sidecar-out <file>]
  node tools/translate/cli.mjs send --allow-external-text --max-units <N> --max-input-chars <N> --cost-ceiling-usd <金额> --confirm-cost-usd <相同金额>

默认是 plan：只扫描 catalog/docs，不联网。send 还必须显式 --send；endpoint/model 可用
--endpoint/--model 或 BETTERSPICE_TRANSLATE_ENDPOINT/BETTERSPICE_TRANSLATE_MODEL。
API key 只能设置在 BETTERSPICE_TRANSLATE_API_KEY，不接受命令行密钥参数。

常用可选参数：
  --work-dir <dir>              默认 <repo>/.translation-work（已加入 .gitignore）
  --manifest <file>             清单路径；默认 <work-dir>/input-manifest.json
  --reuse-manifest              send/export 复用已有清单（默认重新扫描）
  --source <repo-relative-path> 仅处理指定 models-*.json 或文档，可重复
  --kind <model|document>       仅处理一类，可重复；默认两类
  --target-lang <tag>           默认 zh-CN
  --chunk-chars <N>             文档掩码块大小，默认 12000
  --batch-items <N>             每批条数，默认 32
  --batch-chars <N>             每批最大字符，默认 12000
  --concurrency <N>             并发 1–32，默认 2
  --requests-per-second <N>     全进程请求速率，默认 2
  --retries <N>                 失败后的重试次数，默认 2
  --retry-base-ms <N>           指数退避基数，默认 500
  --sidecar-out <file>          export 的模型 sidecar 路径；默认工作目录内
  --root <dir>                  仓库根，默认由脚本位置推导

费用说明：工具不内置供应商价格，cost ceiling 只是操作者确认的预算阈值，不会从响应中
核算真实账单；--max-units/--max-input-chars 限制本次待发送的受保护文本量，不等于 token 上限。`);
}

/**
 * 将字符串解析为正整数。
 *
 * 用途：校验并发、批次、重试和发送上限，避免 NaN 或负数造成失控请求。
 * 背景：CLI 参数均为字符串；空值、小数、0 和负数一律拒绝。
 * 参数：value，原始字符串；name，参数名，用于错误消息。
 * @param {*} value 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} name 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} allowZero 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：number，正整数（允许 retries 为 0 的场景由 allowZero 控制）。
 * 异常：无法解析或越界时抛出 Error。
 * 示例：parseInteger('4', '--concurrency') 返回 4。
 */
function parseInteger(value, name, allowZero = false) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < (allowZero ? 0 : 1)) {
    throw new Error(`${name} 需要${allowZero ? '非负' : '正'}整数，收到 ${value}`);
  }
  return number;
}

/**
 * 解析命令行参数。
 *
 * 用途：把重复 --source/--kind 收集为数组，并读取 endpoint/model 环境变量。
 * 背景：未知参数直接拒绝，因此 --api-key 等秘密不会被静默接受或写入任何清单；不打印环境变量。
 * 参数：argv，通常为 process.argv.slice(2)；env，默认 process.env，测试可注入对象。
 * @param {*} argv 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} env 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：object，含 command、路径、安全上限和执行选项。
 * 异常：缺少值、未知参数、重复单值选项或数字格式错误时抛出 Error。
 * 示例：const options = parseArgs(['plan', '--no-write'], {})。
 */
export function parseArgs(argv, env = process.env) {
  const options = {
    command: 'plan',
    root: REPOSITORY_ROOT,
    targetLang: 'zh-CN',
    sourcePaths: [],
    kinds: [],
    send: false,
    allowExternalText: false,
    noWrite: false,
    reuseManifest: false,
    json: false,
    help: false,
  };
  const positional = [];
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (FLAG_OPTIONS.has(argument)) {
      if (argument === '--send') options.send = true;
      else if (argument === '--allow-external-text') options.allowExternalText = true;
      else if (argument === '--no-write') options.noWrite = true;
      else if (argument === '--reuse-manifest') options.reuseManifest = true;
      else if (argument === '--json') options.json = true;
      else if (argument === '--help') options.help = true;
      continue;
    }
    const key = VALUE_OPTIONS.get(argument);
    if (!key) {
      if (argument.startsWith('-')) {
        const flagName = argument.split('=')[0];
        throw new Error(`未知参数 ${flagName}（参数值已隐藏）；密钥只能通过 BETTERSPICE_TRANSLATE_API_KEY 提供`);
      }
      positional.push(argument);
      continue;
    }
    const value = argv[++index];
    if (value === undefined || value === '') throw new Error(`${argument} 缺少值`);
    if (key === 'source' || key === 'kind') {
      if (key === 'source') options.sourcePaths.push(value.replace(/\\/g, '/'));
      else options.kinds.push(value);
      continue;
    }
    options[key] = value;
  }
  if (positional.length > 1) throw new Error(`最多接受一个命令，收到: ${positional.join(' ')}`);
  if (positional[0]) {
    if (!['plan', 'send', 'export'].includes(positional[0])) throw new Error(`未知命令: ${positional[0]}`);
    options.command = positional[0];
  }
  if (options.send) options.command = 'send';
  options.root = path.resolve(options.root);
  options.catalogDir = options.catalog ? path.resolve(options.catalog) : path.join(options.root, 'ui/public/catalog');
  options.docsDir = options.docs ? path.resolve(options.docs) : path.join(options.root, 'docs');
  options.workDir = path.resolve(options.workDir || path.join(options.root, '.translation-work'));
  const paths = defaultWorkPaths(options.workDir, options.targetLang);
  options.manifestFile = path.resolve(options.manifest || paths.manifest);
  options.sidecarFile = path.resolve(options.sidecarOut || paths.sidecar);
  options.cacheFile = paths.cache;
  options.failureFile = paths.failures;
  options.summaryFile = paths.summary;
  options.translatedDocsDir = paths.translatedDocs;
  options.endpoint = options.endpoint || env.BETTERSPICE_TRANSLATE_ENDPOINT || '';
  options.model = options.model || env.BETTERSPICE_TRANSLATE_MODEL || '';
  for (const [key, argument, allowZero] of [
    ['chunkChars', '--chunk-chars', false],
    ['batchItems', '--batch-items', false],
    ['batchChars', '--batch-chars', false],
    ['concurrency', '--concurrency', false],
    ['requestsPerSecond', '--requests-per-second', false],
    ['retries', '--retries', true],
    ['retryBaseDelayMs', '--retry-base-ms', true],
    ['timeoutMs', '--timeout-ms', false],
    ['maxUnits', '--max-units', false],
    ['maxInputChars', '--max-input-chars', false],
  ]) {
    if (options[key] !== undefined) options[key] = parseInteger(options[key], argument, allowZero);
  }
  for (const [key, argument] of [['costCeilingUsd', '--cost-ceiling-usd'], ['confirmCostUsd', '--confirm-cost-usd']]) {
    if (options[key] !== undefined) {
      const value = Number(options[key]);
      if (!Number.isFinite(value) || value <= 0) throw new Error(`${argument} 必须是正数`);
      options[key] = value;
    }
  }
  if (options.kinds.length > 0) {
    for (const kind of options.kinds) {
      if (!['model', 'document'].includes(kind)) throw new Error(`--kind 只允许 model 或 document，收到 ${kind}`);
    }
    const normalizedKinds = [];
    for (const kind of options.kinds) normalizedKinds.push(kind === 'model' ? 'model-description' : 'document');
    options.kinds = normalizedKinds;
  }
  return options;
}

/**
 * 加载已有清单或重新扫描输入。
 *
 * 用途：plan 默认刷新哈希；send/export 可用 --reuse-manifest 复用固定输入，随后物化时仍校验原文哈希。
 * 背景：重新扫描只读 catalog/docs；若写入清单则原子落盘并回读验证。
 * 参数：options 为 parseArgs 的结果。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<object>，含 manifest、manifestHash 和 reused 标志。
 * 异常：清单 JSON 损坏、输入变化、扫描失败或写入失败时抛出 Error。
 * 示例：const loaded = await loadOrBuildManifest(options)。
 */
async function loadOrBuildManifest(options) {
  if (options.reuseManifest && options.command !== 'plan') {
    const manifest = await readJsonIfExists(options.manifestFile);
    if (!manifest) throw new Error(`--reuse-manifest 指定的清单不存在: ${options.manifestFile}`);
    const manifestHash = verifyManifestHash(manifest);
    return { manifest, manifestHash, reused: true };
  }
  const manifest = await buildManifest(options.root, {
    catalogDir: options.catalogDir,
    docsDir: options.docsDir,
    targetLang: options.targetLang,
  });
  if (!options.noWrite) {
    await preflightDirectory(path.dirname(options.manifestFile));
    await writeJsonAtomic(options.manifestFile, manifest);
  }
  return { manifest, manifestHash: manifest.manifestHash || null, reused: false };
}

/**
 * 输出机器可读或人类可读摘要。
 *
 * 用途：CLI 与测试可解析扫描数量、缓存命中、失败数和输出路径。
 * 背景：只打印白名单字段，绝不打印 API key、完整译文或环境变量。
 * 参数：value，任意可 JSON 序列化对象；asJson，是否只输出 JSON。
 * @param {*} value 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} asJson 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：void。
 * 异常：循环引用时 JSON.stringify 抛出 TypeError；调用方只传普通对象。
 * 示例：emitSummary({ total: 1 }, true)。
 */
function emitSummary(value, asJson) {
  if (asJson) {
    console.log(JSON.stringify(value, null, 2));
    return;
  }
  for (const [key, fieldValue] of Object.entries(value)) {
    if (fieldValue === null || fieldValue === undefined) continue;
    if (typeof fieldValue === 'object') console.log(`${key}: ${JSON.stringify(fieldValue)}`);
    else console.log(`${key}: ${fieldValue}`);
  }
}

/**
 * 执行 plan：只读扫描、建立清单，并可统计当前缓存命中。
 *
 * 用途：默认安全路径，不创建 translator、不读取 API key、不发起网络请求。
 * 背景：会创建并写入工作目录清单，除非 --no-write；会初始化缓存以报告命中，但缓存文件不存在时不创建。
 * 参数：options 为 parseArgs 结果。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<object>，扫描摘要、文件数和缓存命中情况。
 * 异常：catalog/docs 读取、JSON 解析或清单写入失败时设置非零退出码。
 * 示例：await runPlan(parseArgs(['plan', '--no-write']))。
 */
async function runPlan(options) {
  const { manifest } = await loadOrBuildManifest(options);
  let cacheHits = null;
  if (options.model && options.endpoint) {
    const normalized = normalizeEndpoint(options.endpoint);
    const cache = new TranslationCache(options.cacheFile, { targetLang: options.targetLang });
    await cache.init();
    const units = await prepareUnits(manifest, options.root, {
      sourcePaths: options.sourcePaths,
      kinds: options.kinds.length ? options.kinds : undefined,
      chunkChars: options.chunkChars ?? 12000,
    });
    for (const unit of units) {
      if (cache.get(unit, options.model, normalized.endpointId, options.targetLang)) cacheHits++;
    }
  }
  const summary = {
    command: 'plan',
    targetLang: options.targetLang,
    manifest: options.noWrite ? null : options.manifestFile,
    catalog: manifest.summary.models,
    docs: manifest.summary.docs,
    totalManifestItems: manifest.summary.totalItems,
    cacheHits,
    networkRequests: 0,
  };
  if (!options.noWrite) await writeJsonAtomic(options.summaryFile, summary);
  else summary.manifest = null;
  emitSummary(summary, options.json);
  return summary;
}

/**
 * 执行 send 的授权与预算检查。
 *
 * 用途：在任何 translator.translate/fetch 之前验证显式外发许可、费用确认和待发送硬上限。
 * 背景：只检查参数和本地缓存；金额必须由调用方与自己的供应商价格核对，本函数不声称能计算真实费用。
 * 参数：options 为 parseArgs 结果；pendingUnits 为未命中缓存的待发送单元。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} pendingUnits 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：{pendingUnits,pendingChars}，实际允许发送的单元与字符统计。
 * 异常：缺少 --send/--allow-external-text/上限/费用确认、金额不一致或超出上限时抛出 Error；错误中不含密钥。
 * 示例：authorizeSend(parseArgs(['send','--send','--allow-external-text','--max-units','1','--max-input-chars','100','--cost-ceiling-usd','1','--confirm-cost-usd','1']), [])。
 */
export function authorizeSend(options, pendingUnits) {
  if (!options.send || options.command !== 'send') throw new Error('真正发送必须显式使用 send 命令和 --send');
  if (!options.allowExternalText) throw new Error('拒绝外发：必须显式提供 --allow-external-text');
  if (!options.maxUnits) throw new Error('拒绝外发：必须提供 --max-units');
  if (!options.maxInputChars) throw new Error('拒绝外发：必须提供 --max-input-chars');
  if (!options.costCeilingUsd || !options.confirmCostUsd) {
    throw new Error('拒绝外发：必须同时提供 --cost-ceiling-usd 和 --confirm-cost-usd');
  }
  if (options.costCeilingUsd !== options.confirmCostUsd) {
    throw new Error('费用确认不一致：--confirm-cost-usd 必须等于 --cost-ceiling-usd');
  }
  if (pendingUnits.length > options.maxUnits) {
    throw new Error(`待发送 ${pendingUnits.length} 个单元，超过 --max-units ${options.maxUnits}；未发送任何请求`);
  }
  let pendingChars = 0;
  for (const unit of pendingUnits) pendingChars += unit.maskedSource.length;
  if (pendingChars > options.maxInputChars) {
    throw new Error(`待发送 ${pendingChars} 个掩码字符，超过 --max-input-chars ${options.maxInputChars}；未发送任何请求`);
  }
  return { pendingUnits, pendingChars };
}

/**
 * 将导出的完整文档和 sidecar 原子写入目标位置。
 *
 * 用途：只写独立 sidecar/工作译文，不触碰 models-*.json 和 docs 原文。
 * 背景：sidecar 若指向 ui/public/catalog/i18n，也是新的独立文件；文档输出位于工作目录并保留 sourcePath 层级。
 * 参数：exported，collectExports 的结果；options 含 sidecarFile/translatedDocsDir。
 * @param {*} exported 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<{sidecar:string|null,writtenDocuments:string[]}>；未选择模型时 sidecar 为 null 且不写 sidecar。
 * 异常：路径越出输出根、目录预检或原子写入失败时抛出 Error；不完整文档不会写为成品。
 * 示例：await persistExports(exported, options)。
 */
async function persistExports(exported, options) {
  let sidecarPath = null;
  if (exported.sidecar) {
    await preflightDirectory(path.dirname(options.sidecarFile));
    await writeJsonAtomic(options.sidecarFile, exported.sidecar);
    sidecarPath = options.sidecarFile;
  }
  const writtenDocuments = [];
  for (const document of exported.documents) {
    if (!document.complete) continue;
    const relative = path.relative(options.translatedDocsDir, document.outputPath);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`文档输出路径越界: ${document.outputPath}`);
    await writeTextAtomic(document.outputPath, document.translated);
    writtenDocuments.push(document.outputPath);
  }
  return { sidecar: sidecarPath, writtenDocuments };
}

/**
 * 局部导出前读取需要保留的现有模型 sidecar。
 *
 * 用途：为 export 和 send 后的自动导出提供同一份合并基底，防止 --source 只处理一个分片时
 * 用当前筛选结果重建并覆盖完整 sidecar。未指定 --source 时返回 null，保持全量导出重建语义。
 * 背景：目标文件不存在时允许首次局部导出；文件存在但不是合法 JSON 时拒绝继续，且不会覆盖它。
 * 结构版本、目标语言和 manifest 哈希的一致性由 collectExports 进一步校验。
 * 参数：options，parseArgs 结果，使用 sourcePaths 和 sidecarFile。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<object|null>；全量导出或文件不存在时为 null，否则为已解析的 sidecar 对象。
 * 异常：读取失败（ENOENT 除外）或 JSON 解析失败时抛出带路径的 Error。
 * 示例：const existing = await readExistingSidecarForMerge(options)。
 */
async function readExistingSidecarForMerge(options) {
  if (options.sourcePaths.length === 0) return null;
  try {
    return JSON.parse(await readFile(options.sidecarFile, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new Error(`局部导出需要读取并保留现有 sidecar，但该文件无法解析：${options.sidecarFile}；请先修复或指定新的 --sidecar-out`, { cause: error });
  }
}

/**
 * 执行 export：只从成功缓存生成 sidecar 和完整文档，不联网。
 *
 * 用途：支持断点完成后单独导出，未命中条目保持缺失而不是填入原文。
 * 背景：需要 model/endpoint 才能选择与发送时一致的缓存命名空间；不会读取 API key。
 * 参数：options 为 parseArgs 结果。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<object>，sidecar 路径、缺失数和未完成文档列表。
 * 异常：缺少 endpoint/model、缓存损坏、原文哈希变化或写盘失败时抛出 Error。
 * 示例：await runExport(options)。
 */
async function runExport(options) {
  if (!options.model || !options.endpoint) throw new Error('export 需要 --model/--endpoint 或对应环境变量以选择缓存命名空间');
  const normalized = normalizeEndpoint(options.endpoint);
  const cache = new TranslationCache(options.cacheFile, { targetLang: options.targetLang });
  await cache.init();
  const { manifest } = await loadOrBuildManifest({ ...options, reuseManifest: true });
  const context = { targetLang: options.targetLang, model: options.model, endpointId: normalized.endpointId };
  const existingSidecar = await readExistingSidecarForMerge(options);
  const exported = await collectExports(manifest, cache, context, options.translatedDocsDir, {
    rootDir: options.root,
    sourcePaths: options.sourcePaths,
    kinds: options.kinds.length ? options.kinds : undefined,
    chunkChars: options.chunkChars ?? 12000,
    existingSidecar,
  });
  const persisted = await persistExports(exported, options);
  const summary = {
    command: 'export',
    ...persisted,
    translatedModelItems: exported.sidecar ? exported.sidecar.entries.length : 0,
    missingModelItems: exported.missingModelItems,
    completeDocuments: exported.completeDocumentCount,
    incompleteDocuments: exported.incompleteDocuments,
    networkRequests: 0,
  };
  await writeJsonAtomic(options.summaryFile, summary);
  emitSummary(summary, options.json);
  return summary;
}

/**
 * 执行 send：先扫描和计算缓存，再进行授权检查，最后运行翻译管线并导出当前成果。
 *
 * 用途：把费用/上限门禁放在任何网络调用之前；失败单元只记录，不写成成功。
 * 背景：会读取 BETTERSPICE_TRANSLATE_API_KEY，但不会打印或持久化；成功缓存逐行落盘。
 * 参数：options 为 parseArgs 结果；env 为只在本次调用内读取的环境对象，默认 process.env。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} env 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<object>，请求、命中、翻译、失败和导出统计；failed > 0 时 process.exitCode 为 1。
 * 异常：授权失败、缺少密钥、输入变化或落盘失败时抛出，由 main 设置退出码。
 * 示例：await runSend(options, process.env)。
 */
async function runSend(options, env = process.env) {
  if (!options.model || !options.endpoint) throw new Error('send 需要 --model/--endpoint 或对应环境变量');
  const normalized = normalizeEndpoint(options.endpoint);
  const { manifest } = await loadOrBuildManifest(options);
  await preflightDirectory(options.workDir);
  const cache = new TranslationCache(options.cacheFile, { targetLang: options.targetLang });
  await cache.init();
  const failures = new FailureLog(options.failureFile, {
    secrets: [env.BETTERSPICE_TRANSLATE_API_KEY],
  });
  const context = { targetLang: options.targetLang, model: options.model, endpointId: normalized.endpointId };
  const units = await prepareUnits(manifest, options.root, {
    sourcePaths: options.sourcePaths,
    kinds: options.kinds.length ? options.kinds : undefined,
    chunkChars: options.chunkChars ?? 12000,
  });
  const pendingUnits = [];
  for (const unit of units) {
    if (!cache.get(unit, options.model, normalized.endpointId, options.targetLang)) pendingUnits.push(unit);
  }
  const authorization = authorizeSend(options, pendingUnits);
  emitSummary({
    command: 'send',
    endpointId: normalized.endpointId,
    model: options.model,
    pendingUnits: pendingUnits.length,
    pendingInputChars: authorization.pendingChars,
    maxUnits: options.maxUnits,
    maxInputChars: options.maxInputChars,
    costCeilingUsd: options.costCeilingUsd,
    note: '已确认费用责任与上限；工具不核算供应商真实账单。',
  }, options.json);
  const translator = new OpenAICompatibleTranslator({
    endpoint: normalized.endpointId,
    model: options.model,
    timeoutMs: options.timeoutMs ?? 60000,
    env,
  });
  const result = await runPipeline(manifest, options.root, {
    translator,
    cache,
    failures,
    context,
    options: {
      sourcePaths: options.sourcePaths,
      kinds: options.kinds.length ? options.kinds : undefined,
      chunkChars: options.chunkChars ?? 12000,
      batchItems: options.batchItems ?? 32,
      batchChars: options.batchChars ?? 12000,
      concurrency: options.concurrency ?? 2,
      requestsPerSecond: options.requestsPerSecond ?? 2,
      retries: options.retries ?? 2,
      retryBaseDelayMs: options.retryBaseDelayMs ?? 500,
      workDir: options.workDir,
    },
  });
  const existingSidecar = await readExistingSidecarForMerge(options);
  const exported = await collectExports(manifest, cache, context, options.translatedDocsDir, {
    rootDir: options.root,
    sourcePaths: options.sourcePaths,
    kinds: options.kinds.length ? options.kinds : undefined,
    chunkChars: options.chunkChars ?? 12000,
    existingSidecar,
  });
  const persisted = await persistExports(exported, options);
  const summary = {
    command: 'send',
    ...result,
    ...persisted,
    missingModelItems: exported.missingModelItems,
    incompleteDocuments: exported.incompleteDocuments,
    costCeilingUsd: options.costCeilingUsd,
  };
  await writeJsonAtomic(options.summaryFile, summary);
  emitSummary(summary, options.json);
  if (result.failed > 0) process.exitCode = 1;
  return summary;
}

/**
 * CLI 主入口。
 *
 * 用途：解析参数并分派 plan/send/export，统一输出不含密钥的错误信息。
 * 背景：作为脚本直接执行时调用；被测试导入时不自动运行。错误只打印 message 和退出码 1。
 * 参数：argv，可选字符串数组，默认 process.argv.slice(2)；env，可选环境对象，默认 process.env。
 * @param {*} argv 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} env 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<object|null>，help 时返回 null，否则返回命令摘要。
 * 异常：参数或命令失败时设置 process.exitCode=1，不重新抛出，避免测试进程被未处理拒绝终止。
 * 示例：await main(['plan', '--no-write'], {})。
 */
export async function main(argv = process.argv.slice(2), env = process.env) {
  let options;
  try {
    options = parseArgs(argv, env);
    if (options.help) {
      printUsage();
      return null;
    }
    if (options.command === 'plan') return await runPlan(options);
    if (options.command === 'export') return await runExport(options);
    return await runSend(options, env);
  } catch (error) {
    const safeMessage = redact(error?.message || String(error), [env.BETTERSPICE_TRANSLATE_API_KEY]);
    console.error(`翻译命令失败：${safeMessage}`);
    process.exitCode = 1;
    return { error: safeMessage };
  }
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) await main();
