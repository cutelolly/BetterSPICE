/**
 * Task8 可恢复翻译管线的离线固定夹具测试。
 *
 * 背景：所有翻译均由内存 mock 或本地 fetch 替身完成，不访问真实模型服务；真实 catalog
 * 仅执行只读扫描和 plan --no-write。每个临时仓库在系统临时目录创建并在测试后删除。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest, scanModels, verifyManifestHash } from '../../tools/translate/lib/manifest.mjs';
import { TranslationCache, FailureLog, defaultWorkPaths } from '../../tools/translate/lib/cache.mjs';
import { validateAndRestore, maskProtectedText, splitMaskedDocument, maskForChunk } from '../../tools/translate/lib/protect.mjs';
import { prepareUnits, runPipeline, collectExports, batchUnits, createRateLimiter } from '../../tools/translate/lib/pipeline.mjs';
import { OpenAICompatibleTranslator } from '../../tools/translate/lib/translator.mjs';
import { parseArgs, authorizeSend, main } from '../../tools/translate/cli.mjs';
import { sha256 } from '../../tools/translate/lib/io.mjs';

/** 真实 BetterSPICE 仓库根，由测试文件位置推导。 */
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** 固定测试时间，避免清单和缓存时间影响断言。 */
const NOW = '2026-12-05T00:00:00.000Z';

/**
 * 递归创建目录。
 *
 * 用途：在临时仓库中建立 ui/public/catalog/i18n 和 docs/manual 等结构。
 * 背景：只写系统临时目录，不修改真实 catalog/docs；已存在目录可重复使用。
 * 参数：directory，绝对目录路径。
 * @param {*} directory 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<void>；完成后目录存在。
 * 异常：权限不足或路径不是目录时抛出 Error。
 * 示例：await ensureDir('/tmp/case/ui/public/catalog')。
 */
async function ensureDir(directory) {
  await fs.mkdir(directory, { recursive: true });
}

/**
 * 原子性较弱的测试夹具文本写入辅助函数。
 *
 * 用途：仅在新建临时仓库时写入小型 JSON/Markdown，不用于生产缓存或真实 catalog。
 * 背景：目标目录由调用方创建；写入后不用于验证生产 I/O 的原子语义。
 * 参数：file，绝对文件路径；text，UTF-8 文本。
 * @param {*} file 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} text 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<void>；写入完成后返回。
 * 异常：写入失败时 reject。
 * 示例：await writeFixture('/tmp/case/docs/a.md', '# A\n')。
 */
async function writeFixture(file, text) {
  await ensureDir(path.dirname(file));
  await fs.writeFile(file, text, 'utf8');
}

/**
 * 创建最小固定模型 catalog 和文档仓库。
 *
 * 用途：为缓存、重译、导出和文档保护测试提供稳定输入。
 * 背景：模型记录含 id/kind/file/mpn/source/st/encrypted 等不可变字段；其中一条故意无 id，以验证回退身份。
 * 参数：root，已存在的临时仓库根；可选项 description 覆盖第一条描述，documents 覆盖默认文档。
 * @param {*} root 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<void>；所有夹具写入完成。
 * 异常：文件写入失败或 JSON 序列化失败时抛出。
 * 示例：await createFixtureRepo('/tmp/case', { description: 'Negative' })。
 */
async function createFixtureRepo(root, options = {}) {
  const catalogDir = path.join(root, 'ui', 'public', 'catalog');
  const docsDir = path.join(root, 'docs');
  await ensureDir(catalogDir);
  await ensureDir(path.join(docsDir, 'manual'));
  const records = [
    {
      id: 'stable-1', kind: 'diode', mpn: '1N4148', file: 'source/lib.lib', line: 10,
      description: options.description ?? 'Negative', source: 'allowed-source', st: 'w',
      encrypted: false, license: 'license-keep', status: 'verified',
    },
    {
      kind: 'resistor', mpn: 'R1', file: 'source/r.lib', line: 20,
      description: 'Current dependent model', desc: 'Secondary description',
      source: 'allowed-source', st: 'c', license: 'license-keep-2',
    },
    {
      id: 'stable-empty', kind: 'diode', mpn: 'EMPTY', file: 'source/e.lib', line: 30,
      description: '', source: 'allowed-source', st: 'w',
    },
  ];
  await writeFixture(path.join(catalogDir, 'models-fixture.json'), `${JSON.stringify(records, null, 2)}\n`);
  const markdown = options.markdown ?? [
    '# Installation',
    '',
    'Run `bspice --version` and see [guide](https://example.test/docs?token=secret).',
    '',
    '```spice',
    '.tran 1u 10m',
    'V1 IN 0 PULSE(0 5)',
    '```',
    '',
    '- First item',
    '- Second item',
    '',
    '| Name | Value |',
    '| --- | ---: |',
    '| R1 | 10k |',
    '',
    '<span class="x">Hello</span>',
    '',
    '[ref]: https://ref.example.test/target',
    '',
  ].join('\n');
  await writeFixture(path.join(docsDir, 'GUIDE.md'), markdown);
  await writeFixture(path.join(docsDir, 'manual', 'manual.html'), '<!doctype html><html><body><p>Manual</p><script>const u="https://script.test";</script></body></html>\n');
}

/**
 * 按记录序号和字段名查找清单项。
 *
 * 用途：替代测试中的内联 find 回调，定位固定夹具的 description/desc。
 * 背景：只遍历内存清单，不读取或修改 catalog。
 * 参数：items，清单项数组；recordIndex，模型记录序号；field，description 或 desc。
 * @param {*} items 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} recordIndex 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} field 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：object|undefined，第一个匹配项。
 * 异常：items 不可迭代时抛出 TypeError。
 * 示例：findItem(scan.items, 1, 'description')。
 */
function findItem(items, recordIndex, field) {
  for (const item of items) {
    if (item.recordIndex === recordIndex && item.field === field) return item;
  }
  return undefined;
}

/**
 * 按来源路径查找导出文档。
 *
 * 用途：替代测试中的内联 find 回调，保持函数注释可审计。
 * 背景：只遍历内存数组，不访问文件系统。
 * 参数：documents，collectExports 返回的文档数组；sourcePath，仓库相对路径。
 * @param {*} documents 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} sourcePath 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：object|undefined，匹配的文档结果。
 * 异常：documents 不是可迭代数组时抛出 TypeError。
 * 示例：const guide = findDocument(exported.documents, 'docs/GUIDE.md')。
 */
function findDocument(documents, sourcePath) {
  for (const document of documents) {
    if (document.sourcePath === sourcePath) return document;
  }
  return undefined;
}

/**
 * 判断缓存记录是否不含原文字段或 API key 字段。
 *
 * 用途：审计成功缓存的白名单边界。
 * 背景：只检查两个禁止字段名，不扫描译文内容。
 * 参数：line，已解析的缓存 JSON 对象。
 * @param {*} line 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：boolean，true 表示没有 sourceText/apiKey 字段。
 * 异常：line 为 null 时由 Object.hasOwn 抛出 TypeError。
 * 示例：cacheLines.every(isMetadataOnly)。
 */
function isMetadataOnly(line) {
  return !Object.hasOwn(line, 'sourceText') && !Object.hasOwn(line, 'apiKey');
}

/**
 * 判断缓存行是否含完整的非秘密身份字段。
 *
 * 用途：验证 sourceHash/targetLang/model/endpoint 均已写入。
 * 参数：line，已解析缓存记录。
 * @param {*} line 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：boolean，四个字段均为真值时返回 true。
 * 异常：line 为 null 时读取属性抛出 TypeError。
 * 示例：assert.ok(cacheLines.every(hasIdentityMetadata))。
 */
function hasIdentityMetadata(line) {
  return Boolean(line.sourceHash && line.targetLang && line.model && line.endpoint);
}

/**
 * 断言译文校验失败且错误消息匹配预期。
 *
 * 用途：替代 assert.throws 的内联箭头回调，验证占位符/结构保护仍然生效。
 * 背景：直接调用生产校验函数并捕获异常；若未抛错则用 assert.fail 明确失败。
 * 参数：maskedSource，掩码原文；translated，待检验译文；mask，局部映射；pattern，错误消息正则。
 * @param {*} maskedSource 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} translated 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} mask 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} pattern 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：void；断言通过时无返回。
 * 异常：未抛错或消息不匹配时抛出 AssertionError。
 * 示例：assertValidationFailure(source, '删掉占位符', mask, /占位符/)。
 */
function assertValidationFailure(maskedSource, translated, mask, pattern) {
  let caught = null;
  try {
    validateAndRestore(maskedSource, translated, mask);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught, '预期 validateAndRestore 抛错');
  assert.match(caught.message, pattern);
}

/**
 * 断言清单自哈希校验失败。
 *
 * 用途：验证篡改 items/sourceHash 后不能复用清单。
 * 参数：manifest，待校验清单；pattern，错误消息正则。
 * @param {*} manifest 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} pattern 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：void。
 * 异常：未抛错或消息不匹配时抛出 AssertionError。
 * 示例：assertHashFailure(tampered, /自哈希不一致/)。
 */
function assertHashFailure(manifest, pattern) {
  let caught = null;
  try {
    verifyManifestHash(manifest);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught, '预期 verifyManifestHash 抛错');
  assert.match(caught.message, pattern);
}

/**
 * 断言发送授权被拒绝。
 *
 * 用途：覆盖缺许可、金额不一致和超过上限等场景，且不发起网络请求。
 * 参数：options，parseArgs 结果；units，待发送单元；pattern，错误消息正则。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} units 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} pattern 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：void。
 * 异常：授权未拒绝或消息不匹配时抛出 AssertionError。
 * 示例：assertAuthorizationFailure(options, [], /allow-external-text/)。
 */
function assertAuthorizationFailure(options, units, pattern) {
  let caught = null;
  try {
    authorizeSend(options, units);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught, '预期 authorizeSend 抛错');
  assert.match(caught.message, pattern);
}

/**
 * 断言 CLI 参数解析失败。
 *
 * 用途：验证未知密钥参数等输入在读取或外发前被拒绝。
 * 参数：argv，参数数组；pattern，错误消息正则。
 * @param {*} argv 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} pattern 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：void。
 * 异常：解析未失败或消息不匹配时抛出 AssertionError。
 * 示例：assertParseFailure(['plan','--api-key','x'], /未知参数/)。
 */
function assertParseFailure(argv, pattern) {
  let caught = null;
  try {
    parseArgs(argv, {});
  } catch (error) {
    caught = error;
  }
  assert.ok(caught, '预期 parseArgs 抛错');
  assert.match(caught.message, pattern);
}

/**
 * 构造测试用翻译上下文。
 *
 * 用途：统一 model、endpoint、目标语言和缓存路径，避免各测试键不一致。
 * 背景：endpoint 使用保留的 .invalid 域名，即使误发也不会到达真实服务；测试同时注入 mock translator。
 * 参数：root，临时仓库根；overrides，可选覆盖字段。
 * @param {*} root 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} overrides 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：object，含 context、paths 和 cacheFile/failureFile。
 * 异常：root 为空时抛出 TypeError。
 * 示例：const { context, paths } = testContext('/tmp/case')。
 */
function testContext(root, overrides = {}) {
  const paths = defaultWorkPaths(path.join(root, '.translation-work'), 'zh-CN');
  const context = {
    targetLang: 'zh-CN',
    model: 'mock-model',
    endpointId: 'https://example.invalid/v1',
    ...overrides,
  };
  return { context, paths };
}

/**
 * 创建可编排结果的 mock translator。
 *
 * 用途：记录调用次数与输入，并按队列返回合法译文或抛出指定错误；不访问网络。
 * 背景：默认 translator 会把每个占位符原样保留，并在文本前加“译:”。返回对象同时包含 calls。
 * 参数：results，数组；每项可以是函数 (texts, callIndex) => string[]，或 Error；options.prefix 可选译文前缀。
 * @param {*} results 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：object，含 translate 方法和 calls 数组。
 * 异常：队列为空时抛出 Error，防止测试意外多调用。
 * 示例：const translator = mockTranslator([['译']])。
 */
function mockTranslator(results = [], options = {}) {
  const calls = [];
  let index = 0;
  return {
    calls,
    /**
     * 模拟一次批量翻译。
     *
     * 用途：记录输入并消费下一个预置结果。
     * 背景：不执行 I/O；函数是对象方法，仍提供完整注释以满足函数文档规则。
     * 参数：texts，已掩码文本数组；context，调用上下文。
     * @param {*} texts 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} context 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<string[]>，预置的 protectedTranslation 数组。
     * 异常：预置项为 Error 时抛出；队列耗尽时抛出 Error。
     * 示例：await translator.translate(['Negative'], {})。
     */
    async translate(texts, context) {
      calls.push({ texts: structuredClone(texts), context: { ...context } });
      const current = results[index++];
      if (current === undefined && results.length > 0) throw new Error('mock 翻译结果队列已耗尽');
      if (current instanceof Error) throw current;
      if (typeof current === 'function') return current(texts, index - 1);
      if (Array.isArray(current)) return current;
      const prefix = options.prefix ?? '译:';
      const output = [];
      for (const text of texts) output.push(`${prefix}${text}`);
      return output;
    },
  };
}

/**
 * 初始化缓存和失败日志。
 *
 * 用途：减少各测试重复 new/init，并返回已加载缓存。
 * 背景：缓存文件位于临时目录；不存在时 init 得到空 Map，不创建空文件。
 * 参数：paths，defaultWorkPaths 返回值；secrets，可选脱敏秘密数组。
 * @param {*} paths 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} secrets 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<{cache:TranslationCache,failures:FailureLog}>。
 * 异常：缓存 JSONL 损坏时抛出。
 * 示例：const { cache, failures } = await openCaches(paths)。
 */
async function openCaches(paths, secrets = []) {
  const cache = new TranslationCache(paths.cache);
  await cache.init();
  const failures = new FailureLog(paths.failures, { secrets });
  return { cache, failures };
}

/**
 * 运行仅含模型描述的管线，避免文档块影响调用次数。
 *
 * 用途：缓存命中、原文变化和失败重试测试的公共驱动。
 * 背景：固定 batchItems=100、concurrency=1、requestsPerSecond=1000、重试退避 1ms，确保快速且确定。
 * 参数：root，临时仓库根；manifest，输入清单；context，翻译上下文；translator，mock；cache/failures 为持久化对象；overrides 可覆盖管线选项。
 * @param {*} root 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} manifest 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} context 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} translator 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} cache 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} failures 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} overrides 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<object>，runPipeline 的指标结果。
 * 异常：缓存落盘或输入哈希校验失败时抛出；翻译最终失败计入结果。
 * 示例：const result = await runModelPipeline(root, manifest, context, translator, cache, failures)。
 */
async function runModelPipeline(root, manifest, context, translator, cache, failures, overrides = {}) {
  return runPipeline(manifest, root, {
    translator,
    cache,
    failures,
    context,
    options: {
      kinds: ['model-description'],
      batchItems: 100,
      batchChars: 1000000,
      concurrency: 1,
      requestsPerSecond: 1000,
      retries: 0,
      retryBaseDelayMs: 1,
      ...overrides,
    },
  });
}

test('真实 catalog 只读扫描数量与独立计数一致，描述/ID/许可/status 不变', { timeout: 180000 }, async function testRealCatalogScan() {
  const catalogDir = path.join(REPO_ROOT, 'ui', 'public', 'catalog');
  const entries = await fs.readdir(catalogDir);
  const shardNames = [];
  for (const name of entries) {
    if (/^models-.*\.json$/.test(name)) shardNames.push(name);
  }
  shardNames.sort();
  const before = new Map();
  const originalRecords = new Map();
  let independentCount = 0;
  const independentFields = { description: 0, desc: 0 };
  for (const name of shardNames) {
    const file = path.join(catalogDir, name);
    const text = await fs.readFile(file, 'utf8');
    before.set(name, sha256(text));
    const records = JSON.parse(text);
    originalRecords.set(name, records);
    for (const entry of records) {
      for (const field of ['description', 'desc']) {
        if (typeof entry[field] === 'string' && entry[field].trim() !== '') {
          independentCount++;
          independentFields[field]++;
        }
      }
    }
  }
  const scan = await scanModels(catalogDir, { rootDir: REPO_ROOT });
  assert.equal(scan.summary.nonEmptyDescriptions, independentCount);
  assert.equal(scan.items.length, independentCount);
  assert.deepEqual(scan.summary.fieldCounts, independentFields);
  console.log(`REAL_CATALOG_COUNT ${JSON.stringify({ shards: shardNames.length, nonEmptyDescriptions: independentCount, fields: independentFields })}`);
  const manifest = await buildManifest(REPO_ROOT, { targetLang: 'zh-CN', now: NOW });
  verifyManifestHash(manifest);
  assert.ok(manifest.summary.docs.documents >= 30, 'docs 下至少应发现任务所述 30 份文档');
  console.log(`REAL_DOC_COUNT ${JSON.stringify(manifest.summary.docs)}`);
  for (const name of shardNames) {
    const file = path.join(catalogDir, name);
    const afterText = await fs.readFile(file, 'utf8');
    assert.equal(sha256(afterText), before.get(name), `${name} 字节内容不得变化`);
    const afterRecords = JSON.parse(afterText);
    const beforeRecords = originalRecords.get(name);
    assert.equal(afterRecords.length, beforeRecords.length);
    for (let index = 0; index < beforeRecords.length; index++) {
      const beforeEntry = beforeRecords[index];
      const afterEntry = afterRecords[index];
      assert.equal(afterEntry.description, beforeEntry.description, `${name}#${index} description 不得变化`);
      assert.equal(afterEntry.desc, beforeEntry.desc, `${name}#${index} desc 不得变化`);
      for (const field of ['id', 'kind', 'mpn', 'file', 'line', 'source', 'st', 'status', 'license', 'licenses', 'spdx']) {
        if (Object.hasOwn(beforeEntry, field)) {
          assert.deepEqual(afterEntry[field], beforeEntry[field], `${name}#${index}.${field} 不得变化`);
        }
      }
      assert.deepEqual(afterEntry, beforeEntry, `${name}#${index} 整条模型记录不得变化`);
    }
  }
});

test('稳定 ID 不依赖描述，空描述不入清单且模型原文不参与回退身份', async function testStableIdsAndManifest() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-translate-stable-'));
  try {
    await createFixtureRepo(root);
    const catalogDir = path.join(root, 'ui', 'public', 'catalog');
    const first = await scanModels(catalogDir, { rootDir: root });
    const noIdItem = findItem(first.items, 1, 'description');
    assert.ok(noIdItem);
    assert.match(noIdItem.modelId, /^fallback:[0-9a-f]{24}$/);
    assert.equal(findItem(first.items, 2, 'description'), undefined);
    assert.equal(first.summary.nonEmptyDescriptions, 3);
    const recordsPath = path.join(catalogDir, 'models-fixture.json');
    const records = JSON.parse(await fs.readFile(recordsPath, 'utf8'));
    records[1].description = 'Changed text cannot affect identity';
    await fs.writeFile(recordsPath, JSON.stringify(records), 'utf8');
    const second = await scanModels(catalogDir, { rootDir: root });
    const changedNoId = findItem(second.items, 1, 'description');
    assert.equal(changedNoId.modelId, noIdItem.modelId);
    assert.notEqual(changedNoId.sourceHash, noIdItem.sourceHash);
    assert.equal(findItem(second.items, 1, 'desc').key, findItem(first.items, 1, 'desc').key);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('缓存命中不调用 translator，原文变化后重译且旧缓存不匹配', async function testCacheHitAndSourceChange() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-translate-cache-'));
  try {
    await createFixtureRepo(root);
    let manifest = await buildManifest(root, { now: NOW });
    const { context, paths } = testContext(root);
    let caches = await openCaches(paths);
    const firstTranslator = mockTranslator();
    const first = await runModelPipeline(root, manifest, context, firstTranslator, caches.cache, caches.failures);
    assert.equal(first.translated, 3, first.failed ? await fs.readFile(paths.failures, 'utf8') : '');
    assert.equal(first.requests, 1);
    assert.equal(first.failed, 0);
    assert.equal(firstTranslator.calls.length, 1);
    caches = await openCaches(paths);
    const secondTranslator = mockTranslator();
    const second = await runModelPipeline(root, manifest, context, secondTranslator, caches.cache, caches.failures);
    assert.equal(second.cacheHits, 3);
    assert.equal(second.translated, 0);
    assert.equal(second.requests, 0);
    assert.equal(secondTranslator.calls.length, 0);
    const recordsPath = path.join(root, 'ui', 'public', 'catalog', 'models-fixture.json');
    const records = JSON.parse(await fs.readFile(recordsPath, 'utf8'));
    records[0].description = 'Changed source description';
    await fs.writeFile(recordsPath, JSON.stringify(records), 'utf8');
    manifest = await buildManifest(root, { now: NOW });
    caches = await openCaches(paths);
    const changedTranslator = mockTranslator();
    const third = await runModelPipeline(root, manifest, context, changedTranslator, caches.cache, caches.failures);
    assert.equal(third.cacheHits, 2);
    assert.equal(third.translated, 1);
    assert.equal(third.requests, 1);
    assert.equal(changedTranslator.calls.length, 1);
    const cacheLines = (await fs.readFile(paths.cache, 'utf8')).trim().split('\n').map(JSON.parse);
    for (const line of cacheLines) {
      assert.ok(isMetadataOnly(line));
      assert.ok(hasIdentityMetadata(line));
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('首次失败第二次成功，失败记录不是成功缓存', async function testFailureThenSuccess() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-translate-retry-'));
  try {
    await createFixtureRepo(root);
    const manifest = await buildManifest(root, { now: NOW });
    const { context, paths } = testContext(root);
    let caches = await openCaches(paths);
    const failing = mockTranslator([new Error('temporary outage')]);
    const first = await runModelPipeline(root, manifest, context, failing, caches.cache, caches.failures);
    assert.equal(first.failed, 3);
    assert.equal(first.translated, 0);
    assert.equal(first.requests, 1);
    assert.equal(caches.cache.size, 0);
    const failureText = await fs.readFile(paths.failures, 'utf8');
    assert.match(failureText, /temporary outage/);
    caches = await openCaches(paths);
    const success = mockTranslator();
    const second = await runModelPipeline(root, manifest, context, success, caches.cache, caches.failures);
    assert.equal(second.failed, 0);
    assert.equal(second.translated, 3);
    assert.equal(success.calls.length, 1);
    assert.equal(caches.cache.size, 3);
    const failureLines = (await fs.readFile(paths.failures, 'utf8')).trim().split('\n');
    assert.equal(failureLines.length, 3);
    for (const line of failureLines) assert.ok(JSON.parse(line).failedAt);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('非法 JSON 和破坏占位符的响应会重试，最终失败不保存成功译文', async function testInvalidJsonRetriesAndValidation() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-translate-invalid-'));
  try {
    await createFixtureRepo(root);
    const manifest = await buildManifest(root, { now: NOW });
    const units = await prepareUnits(manifest, root, { kinds: ['model-description'] });
    const { context, paths } = testContext(root);
    const caches = await openCaches(paths, ['super-secret-key']);
    const invalidJsonError = Object.assign(new Error('模型 content 不是合法 JSON'), { code: 'INVALID_TRANSLATION_JSON', retryable: true });
    /**
     * 第二次响应让首项返回未知占位符，其余项合法。
     *
     * 用途：验证结构校验失败项不会进入成功缓存。
     * 参数：texts，已掩码模型文本数组。
     * @param {*} texts 参数含义、约束和异常见上方中文“参数”段。
     * 返回值：string[]，首项为伪造 token，其余保留原文。
     * 异常：texts 不是数组时由 map 抛出。
     * 示例：invalidSecondResponse(texts)。
     */
    function invalidSecondResponse(texts) {
      const output = [];
      for (let index = 0; index < texts.length; index++) {
        output.push(index === 0 ? '@@BSABC123-0000@@' : `译:${texts[index]}`);
      }
      return output;
    }
    const translator = mockTranslator([invalidJsonError, invalidSecondResponse]);
    const result = await runModelPipeline(root, manifest, context, translator, caches.cache, caches.failures, { retries: 1 });
    assert.equal(result.requests, 2);
    assert.equal(result.retries, 1);
    assert.ok(result.failed >= 1);
    assert.equal(caches.cache.size, 2, '同批合法的两项应已成功，只有坏占位符项不得缓存');
    const failureText = await fs.readFile(paths.failures, 'utf8');
    assert.match(failureText, /占位符|JSON/);
    assert.doesNotMatch(failureText, /super-secret-key/);
    const masked = maskProtectedText('Run `code` and [x](https://target.test)');
    const good = validateAndRestore(masked.masked, `译 ${masked.masked}`, masked);
    assert.equal(good, '译 Run `code` and [x](https://target.test)');
    assertValidationFailure(masked.masked, '删掉占位符', masked, /占位符序列不一致/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('OpenAI 客户端解析 content JSON，HTTP 错误和非法 JSON 可重试且密钥不落盘', async function testOpenAIClientAndSecretRedaction() {
  const secret = 'sk-test-super-secret-123456789';
  const requests = [];
  /**
   * 返回非法 content JSON 的响应替身。
   *
   * 用途：模拟 HTTP 200 但模型内容无法解析。
   * 参数：无。
   * 返回值：Promise<object>，含 choices[0].message.content 的响应。
   * 异常：无。
   * 示例：await invalidJsonResponse()。
   */
  async function invalidJsonResponse() {
    return { choices: [{ message: { content: '{not-json' } }] };
  }
  /**
   * 返回 HTTP 429 响应体替身。
   *
   * 用途：确保客户端不会读取或打印可能含秘密的错误正文。
   * 参数：无。
   * 返回值：Promise<object>，含 error 字段的对象。
   * 异常：无。
   * 示例：await rateLimitJson()。
   */
  async function rateLimitJson() {
    return { error: secret };
  }
  /**
   * 模拟 fetch 响应并记录请求头。
   *
   * 用途：验证 Authorization 只存在内存请求中，且错误不回显响应体或密钥。
   * 背景：不建立真实网络连接；返回 Response 风格对象。
   * 参数：url，请求地址；init，fetch 初始化参数。
   * @param {*} url 参数含义、约束和异常见上方中文“参数”段。
   * @param {*} init 参数含义、约束和异常见上方中文“参数”段。
   * 返回值：Promise<object>，含 ok/status/json 方法的响应替身。
   * 异常：无。
   * 示例：global.fetch = fakeFetch。
   */
  async function fakeFetch(url, init) {
    requests.push({ url, init });
    if (requests.length === 1) {
      return { ok: true, status: 200, statusText: 'OK', json: invalidJsonResponse };
    }
    return { ok: false, status: 429, statusText: 'Too Many Requests', json: rateLimitJson };
  }
  const translator = new OpenAICompatibleTranslator({
    endpoint: 'https://example.invalid/v1?api_key=query-secret',
    model: 'mock',
    env: { BETTERSPICE_TRANSLATE_API_KEY: secret },
    fetchImpl: fakeFetch,
    timeoutMs: 1000,
  });
  /**
   * 判断非法 content JSON 错误是否符合预期。
   *
   * 用途：作为 assert.rejects 的错误谓词。
   * 参数：error，捕获的异常。
   * @param {*} error 参数含义、约束和异常见上方中文“参数”段。
   * 返回值：boolean，code 和 retryable 均匹配时为 true。
   * 异常：error 为 null 时可选链返回 undefined，不抛错。
   * 示例：assert.rejects(promise, isInvalidJsonError)。
   */
  function isInvalidJsonError(error) {
    return error?.code === 'INVALID_TRANSLATION_JSON' && error.retryable === true;
  }
  /**
   * 判断 HTTP 429 错误是否可重试。
   *
   * 用途：作为第二次 assert.rejects 的错误谓词。
   * 参数：error，捕获的异常。
   * @param {*} error 参数含义、约束和异常见上方中文“参数”段。
   * 返回值：boolean，code 和 retryable 均匹配时为 true。
   * 异常：error 为 null 时返回 false。
   * 示例：assert.rejects(promise, isRateLimitError)。
   */
  function isRateLimitError(error) {
    return error?.code === 'HTTP_429' && error.retryable === true;
  }
  await assert.rejects(
    translator.translate(['Negative'], { targetLang: 'zh-CN', kind: 'model-description' }),
    isInvalidJsonError,
  );
  await assert.rejects(
    translator.translate(['Negative'], { targetLang: 'zh-CN', kind: 'model-description' }),
    isRateLimitError,
  );
  assert.equal(requests.length, 2);
  assert.equal(requests[0].init.headers.authorization, `Bearer ${secret}`);
  assert.equal(requests[0].url, 'https://example.invalid/v1/chat/completions');
  assert.doesNotMatch(requests[0].url, /api_key|query-secret/);
  const unit = { key: 'unit', sourceHash: 'h', kind: 'model-description' };
  const context = { targetLang: 'zh-CN', model: 'm', endpointId: 'https://example.invalid/v1' };
  const secretDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-translate-secret-'));
  try {
    const file = path.join(secretDir, 'failures.jsonl');
    const localFailures = new FailureLog(file, { secrets: [secret] });
    await localFailures.record(unit, context, new Error(`upstream said ${secret}`), 1);
    const onDisk = await fs.readFile(file, 'utf8');
    assert.doesNotMatch(onDisk, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(onDisk, /\[REDACTED\]/);
  } finally {
    await fs.rm(secretDir, { recursive: true, force: true });
  }
});

test('文档代码、链接、HTML、SPICE 与 Markdown 结构在译文后完整保留', async function testDocumentProtectionAndExport() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-translate-doc-'));
  try {
    await createFixtureRepo(root);
    const manifest = await buildManifest(root, { now: NOW });
    const { context, paths } = testContext(root);
    const { cache, failures } = await openCaches(paths);
    const translator = mockTranslator([
      /**
       * 模拟保留 Markdown/HTML 结构的合规译文。
       *
       * 用途：只替换自然语言单词，不在标题或列表标记前插入字符。
       * 背景：输入已完成掩码，因此不会接触代码、URL、标签或 SPICE 原文。
       * 参数：texts，已掩码文档块数组。
       * 返回值：string[]，逐块替换少量英文后的文本。
       * 异常：texts 不是数组时由 map 抛出。
       * 示例：documentTranslation(texts)。
       */
      function documentTranslation(texts) {
        const output = [];
        for (const source of texts) {
          output.push(source
            .replace('Installation', '安装')
            .replace('Run', '运行')
            .replace('Hello', '你好')
            .replace('Manual', '手册'));
        }
        return output;
      },
    ]);
    const result = await runPipeline(manifest, root, {
      translator,
      cache,
      failures,
      context,
      options: {
        kinds: ['document'],
        chunkChars: 4000,
        batchItems: 10,
        batchChars: 100000,
        concurrency: 1,
        requestsPerSecond: 1000,
        retries: 0,
        retryBaseDelayMs: 1,
      },
    });
    assert.equal(result.failed, 0, result.failed ? await fs.readFile(paths.failures, 'utf8') : '');
    assert.equal(result.documentChunks, 2);
    const exported = await collectExports(manifest, cache, context, paths.translatedDocs, { rootDir: root });
    const guide = findDocument(exported.documents, 'docs/GUIDE.md');
    const html = findDocument(exported.documents, 'docs/manual/manual.html');
    assert.equal(guide.complete, true);
    assert.equal(html.complete, true);
    for (const expected of [
      '`bspice --version`',
      'https://example.test/docs?token=secret',
      '```spice\n.tran 1u 10m\nV1 IN 0 PULSE(0 5)\n```',
      '- First item\n- Second item',
      '| Name | Value |\n| --- | ---: |',
      '<span class="x">你好</span>',
      '[ref]: https://ref.example.test/target',
    ]) {
      assert.ok(guide.translated.includes(expected), `译文必须保留 ${expected}`);
    }
    assert.ok(html.translated.includes('<script>const u="https://script.test";</script>'));
    assert.ok(guide.translated.includes('安装'));
    assert.ok(html.translated.includes('手册'));
    const original = await fs.readFile(path.join(root, 'docs', 'GUIDE.md'), 'utf8');
    assert.ok(original.startsWith('# Installation'));
    assert.ok(!original.includes('译:'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('五位以上占位符和真实 .step/.noise 指令均完整保护并恢复', function testLargeTokenIndicesAndAnalysisDirectives() {
  const directives = '.step dec param freq 10k 1Meg 10\n.noise V(out) V1 dec 100 1 1Meg\n';
  const manyRanges = Array.from({ length: 10005 }, (_, index) => `\`code-${index}\``).join(' ');
  const source = `${manyRanges}\n${directives}`;
  const mask = maskProtectedText(source);
  const tokens = [...mask.masked.matchAll(/@@BS[A-F0-9]{6}-([0-9]+)@@/g)];
  assert.ok(tokens.length >= 10005);
  assert.ok(tokens.some(match => Number(match[1]) >= 10000), '必须实际产生五位序号');
  assert.ok(!mask.masked.includes('.step dec') && !mask.masked.includes('.noise V(out)'));
  const restored = validateAndRestore(mask.masked, mask.masked, mask);
  assert.equal(restored, source);
  assert.ok(restored.includes(directives));
  assertValidationFailure(mask.masked, mask.masked.replace(tokens.at(-1)[0], 'deleted'), mask, /占位符/);
});

test('长文档切块连续且不切断占位符，结构签名能发现标题/列表丢失', function testChunkingAndStructureValidation() {
  const text = `# Title\n\n${'A'.repeat(300)}\n\n- one\n- two\n\n[link](https://example.test)\n\n\`\`\`\n.tran 1u 10m\n\`\`\`\n`;
  const mask = maskProtectedText(text, { markdown: true });
  const chunks = splitMaskedDocument(mask.masked, 128, mask.nonce);
  assert.ok(chunks.length >= 3);
  assert.equal(chunks.join(''), mask.masked);
  const tokenRegex = /@@BS[A-F0-9]{6}-[0-9]+@@/g;
  for (const chunk of chunks) {
    const local = maskForChunk(mask, chunk);
    for (const match of chunk.matchAll(tokenRegex)) assert.ok(local.byToken.has(match[0]));
  }
  const first = chunks[0];
  const local = maskForChunk(mask, first);
  assertValidationFailure(first, 'no heading or list', local, /结构签名|占位符序列/);
});

test('授权门禁在网络前拒绝缺许可、缺上限、金额不一致和超量任务', function testSendAuthorizationGate() {
  const base = [
    'send', '--send', '--allow-external-text', '--max-units', '1', '--max-input-chars', '1000',
    '--cost-ceiling-usd', '2.50', '--confirm-cost-usd', '2.50',
  ];
  const units = [{ maskedSource: 'x'.repeat(20) }];
  const valid = parseArgs(base, {});
  assert.equal(authorizeSend(valid, units).pendingUnits.length, 1);
  const noPermission = parseArgs(['send', '--send', '--max-units', '1', '--max-input-chars', '1000',
    '--cost-ceiling-usd', '1', '--confirm-cost-usd', '1'], {});
  assertAuthorizationFailure(noPermission, units, /allow-external-text/);
  const mismatch = parseArgs(['send', '--send', '--allow-external-text', '--max-units', '1', '--max-input-chars', '1000',
    '--cost-ceiling-usd', '2', '--confirm-cost-usd', '3'], {});
  assertAuthorizationFailure(mismatch, units, /费用确认不一致/);
  const tooMany = parseArgs(base, {});
  assertAuthorizationFailure(tooMany, [{ maskedSource: 'a' }, { maskedSource: 'b' }], /超过 --max-units/);
  const tooManyChars = parseArgs(base, {});
  assertAuthorizationFailure(tooManyChars, [{ maskedSource: 'x'.repeat(1001) }], /超过 --max-input-chars/);
  assertParseFailure(['plan', '--api-key=should-not-be-accepted'], /未知参数 --api-key（参数值已隐藏）/);
});

test('默认 plan 不联网且 no-write 不创建工作目录，CLI 密钥错误脱敏', async function testCliPlanSafety() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-translate-cli-'));
  try {
    await createFixtureRepo(root);
    const result = await main(['plan', '--root', root, '--no-write', '--json'], {});
    assert.equal(result.command, 'plan');
    assert.equal(result.catalog.nonEmptyDescriptions, 3);
    assert.equal(result.docs.documents, 2);
    await assert.rejects(fs.stat(path.join(root, '.translation-work')), /ENOENT/);
    const secret = 'cli-secret-key-123456789';
    const options = parseArgs(['send', '--root', root, '--endpoint', 'https://example.invalid/v1', '--model', 'm',
      '--send', '--allow-external-text', '--max-units', '1', '--max-input-chars', '1000000',
      '--cost-ceiling-usd', '1', '--confirm-cost-usd', '1', '--retries', '0'], { BETTERSPICE_TRANSLATE_API_KEY: secret });
    assert.equal(options.sourcePaths.length, 0);
    assert.equal(options.send, true);
    const bad = await main(['send', '--root', root, '--endpoint', 'https://example.invalid/v1', '--model', 'm',
      '--send', '--allow-external-text', '--max-units', '0', '--json'], { BETTERSPICE_TRANSLATE_API_KEY: secret });
    assert.match(bad.error, /正整数/);
    assert.doesNotMatch(JSON.stringify(bad), new RegExp(secret));
    process.exitCode = 0;
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('批次和速率限制参数确定性生效', async function testBatchingAndRateLimiter() {
  const units = [
    { maskedSource: 'a'.repeat(60) },
    { maskedSource: 'b'.repeat(60) },
    { maskedSource: 'c'.repeat(60) },
  ];
  const batches = batchUnits(units, 2, 100);
  assert.equal(batches.length, 3);
  assert.equal(batches[0].length, 1);
  assert.equal(batches[1].length, 1);
  assert.equal(batches[2].length, 1);
  const waits = [];
  /**
   * 记录速率限制器请求的虚拟等待时间。
   *
   * 用途：避免真实定时器并验证第二次请求至少等待一个间隔。
   * 背景：只向 waits 数组追加毫秒数，不执行 I/O。
   * 参数：milliseconds，计划等待毫秒数。
   * @param {*} milliseconds 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<void>，立即完成。
   * 异常：无。
   * 示例：const limiter = createRateLimiter(1000, fakeSleep)。
   */
  async function fakeSleep(milliseconds) {
    waits.push(milliseconds);
  }
  let fakeNow = 100000;
  const limiter = createRateLimiter(1, fakeSleep);
  const originalNow = Date.now;
  /**
   * 返回测试注入的虚拟当前时间。
   *
   * 用途：控制速率限制器的时间轴，避免真实等待。
   * 背景：只替换测试进程内的 Date.now，测试结束在 finally 中恢复。
   * 参数：无。
   * 返回值：number，当前 fakeNow 毫秒时间戳。
   * 异常：无。
   * 示例：Date.now = fakeDateNow。
   */
  function fakeDateNow() {
    return fakeNow;
  }
  Date.now = fakeDateNow;
  try {
    await limiter.wait();
    fakeNow += 1000;
    await limiter.wait();
    assert.equal(waits.length, 0, '虚拟时间前进一个间隔后无需等待');
    fakeNow = 100000;
    const secondLimiter = createRateLimiter(1, fakeSleep);
    await secondLimiter.wait();
    await secondLimiter.wait();
    assert.equal(waits.length, 1);
    assert.equal(waits[0], 1000);
  } finally {
    Date.now = originalNow;
  }
});

test('同批部分合法译文先落盘，重试只发送失败单元', async function testPartialSuccessRetrySubset() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-translate-subset-'));
  try {
    await createFixtureRepo(root);
    const manifest = await buildManifest(root, { now: NOW });
    const { context, paths } = testContext(root);
    const { cache, failures } = await openCaches(paths);
    const translator = mockTranslator([
      /**
       * 首次响应只破坏第二项。
       *
       * 用途：验证其他合法项在同一轮先保存。
       * 参数：texts，本批三个模型文本。
       * 返回值：string[]，第二项缺少其应有内容。
       * 异常：无。
       * 示例：firstResponse(texts)。
       */
      function firstResponse(texts) {
        const output = [];
        for (let index = 0; index < texts.length; index++) output.push(index === 1 ? '' : `译:${texts[index]}`);
        return output;
      },
      /**
       * 第二次仅应对失败项发起请求。
       *
       * 用途：断言 texts 长度为 1，并返回合法译文。
       * 参数：texts，重试单元数组。
       * 返回值：string[]，与输入等长的译文。
       * 异常：长度不是 1 时抛出 Error。
       * 示例：secondResponse(texts)。
       */
      function secondResponse(texts) {
        if (texts.length !== 1) throw new Error(`重试应只含失败项，实际 ${texts.length}`);
        const output = [];
        for (const text of texts) output.push(`译:${text}`);
        return output;
      },
    ]);
    const result = await runModelPipeline(root, manifest, context, translator, cache, failures, { retries: 1 });
    assert.equal(result.failed, 0);
    assert.equal(result.translated, 3);
    assert.equal(translator.calls.length, 2);
    assert.equal(translator.calls[1].texts.length, 1);
    assert.equal(cache.size, 3);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('最后一轮同批部分成功时只计失败项且不重复写成功项失败日志', async function testFinalRoundPartialSuccessCount() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-translate-final-partial-'));
  try {
    await createFixtureRepo(root);
    const manifest = await buildManifest(root, { now: NOW });
    const { context, paths } = testContext(root);
    const { cache, failures } = await openCaches(paths);
    const translator = mockTranslator([
      /**
       * 在唯一一轮中返回两项合法译文和一项空译文。
       *
       * 用途：验证最终 pending 已收缩为本轮失败项，成功项不会被再次计数或记录失败。
       * 参数：texts，本批三个模型文本。
       * 返回值：string[]，第二项为空，其余保留掩码并添加前缀。
       * 异常：无。
       * 示例：finalPartialResponse(texts)。
       */
      function finalPartialResponse(texts) {
        return texts.map((text, index) => index === 1 ? '' : `译:${text}`);
      },
    ]);
    const result = await runModelPipeline(root, manifest, context, translator, cache, failures, { retries: 0 });
    assert.equal(result.translated, 2);
    assert.equal(result.failed, 1);
    assert.equal(result.requests, 1);
    assert.equal(cache.size, 2);
    const failureText = await fs.readFile(paths.failures, 'utf8');
    const failureLines = failureText.trim().split('\n').filter(Boolean);
    assert.equal(failureLines.length, 1);
    const failure = JSON.parse(failureLines[0]);
    const successfulKeys = manifest.items
      .filter(item => item.kind === 'model-description')
      .map(item => item.key);
    assert.ok(successfulKeys.includes(failure.key));
    assert.equal(failure.key, successfulKeys[1]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('篡改缓存 key/译文和复用清单哈希会被拒绝', async function testTamperDetection() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-translate-tamper-'));
  try {
    await createFixtureRepo(root);
    const manifest = await buildManifest(root, { now: NOW });
    verifyManifestHash(manifest);
    const tamperedManifest = structuredClone(manifest);
    tamperedManifest.items[0].sourceHash = '0'.repeat(64);
    assertHashFailure(tamperedManifest, /自哈希不一致/);
    const { context, paths } = testContext(root);
    const { cache, failures } = await openCaches(paths);
    const translator = mockTranslator();
    await runModelPipeline(root, manifest, context, translator, cache, failures);
    const lines = (await fs.readFile(paths.cache, 'utf8')).trim().split('\n');
    const record = JSON.parse(lines[0]);
    record.translated = 'tampered translation';
    await fs.writeFile(paths.cache, `${JSON.stringify(record)}\n`, 'utf8');
    const reopened = new TranslationCache(paths.cache);
    await assert.rejects(reopened.init(), /译文哈希不一致/);

    delete record.translatedHash;
    await fs.writeFile(paths.cache, `${JSON.stringify(record)}\n`, 'utf8');
    const missingHash = new TranslationCache(paths.cache);
    await assert.rejects(missingHash.init(), /缺少有效的 translatedHash/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('局部导出合并 sidecar 时保留其他分片', async function testPartialSidecarMerge() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-translate-sidecar-merge-'));
  try {
    await createFixtureRepo(root);
    const catalogDir = path.join(root, 'ui', 'public', 'catalog');
    const other = [{ id: 'other-1', kind: 'capacitor', mpn: 'C1', file: 'c.lib', line: 4, description: 'Other source', source: 's', st: 'w' }];
    await fs.writeFile(path.join(catalogDir, 'models-other.json'), JSON.stringify(other), 'utf8');
    const manifest = await buildManifest(root, { now: NOW });
    const { context, paths } = testContext(root);
    const { cache, failures } = await openCaches(paths);
    const result = await runModelPipeline(root, manifest, context, mockTranslator(), cache, failures);
    assert.equal(result.failed, 0, result.failed ? await fs.readFile(paths.failures, 'utf8') : '');
    const items = manifest.items.filter(item => item.kind === 'model-description');
    const first = items.find(item => item.modelId === 'id:stable-1' && item.field === 'description');
    const otherItem = items.find(item => item.modelId === 'id:other-1');
    assert.ok(first && otherItem && first.sourcePath !== otherItem.sourcePath);
    const full = await collectExports(manifest, cache, context, paths.translatedDocs, { rootDir: root, kinds: ['model-description'] });
    const previous = full.sidecar;
    const otherFields = structuredClone(previous.translations[otherItem.modelId]);
    const otherEntries = previous.entries.filter(entry => entry.sourcePath === otherItem.sourcePath);
    const partial = await collectExports(manifest, cache, context, paths.translatedDocs, {
      rootDir: root, kinds: ['model-description'], sourcePaths: [first.sourcePath], existingSidecar: previous,
    });
    assert.equal(partial.sidecar.entries.length, previous.entries.length);
    assert.deepEqual(partial.sidecar.translations[otherItem.modelId], otherFields);
    assert.deepEqual(partial.sidecar.entries.filter(entry => entry.sourcePath === otherItem.sourcePath), otherEntries);
    await assert.rejects(collectExports(manifest, cache, context, paths.translatedDocs, {
      rootDir: root, kinds: ['model-description'], sourcePaths: [first.sourcePath], existingSidecar: { ...previous, targetLang: 'en' },
    }), /目标语言不一致/);
    // 本次筛选范围内但缓存未命中的旧 key（例如缓存被清理）必须保留旧译文，而不是被静默删除。
    const pending = structuredClone(previous);
    pending.entries.push({ key: 'pending-key', modelId: 'id:stable-1', field: 'pending', sourcePath: first.sourcePath });
    pending.translations['id:stable-1'] = { ...pending.translations['id:stable-1'], pending: '旧译文仍有效' };
    const kept = await collectExports(manifest, cache, context, paths.translatedDocs, {
      rootDir: root, kinds: ['model-description'], sourcePaths: [first.sourcePath], existingSidecar: pending,
    });
    assert.ok(kept.sidecar.entries.some(entry => entry.key === 'pending-key'));
    assert.equal(kept.sidecar.translations['id:stable-1'].pending, '旧译文仍有效');
    // 缺失或不合法的 manifest 哈希不能被当作“一致”，否则会把其他清单译文挂到当前哈希下。
    await assert.rejects(collectExports(manifest, cache, context, paths.translatedDocs, {
      rootDir: root, kinds: ['model-description'], sourcePaths: [first.sourcePath], existingSidecar: { ...previous, sourceManifestHash: null },
    }), /manifest 哈希/);
    await assert.rejects(collectExports(manifest, cache, context, paths.translatedDocs, {
      rootDir: root, kinds: ['model-description'], sourcePaths: [first.sourcePath], existingSidecar: { ...previous, sourceManifestHash: 'not-a-hash' },
    }), /manifest 哈希/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('仅文档导出不生成 sidecar，仅模型导出不扫描或导出文档', async function testScopedExport() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-translate-scope-'));
  try {
    await createFixtureRepo(root);
    const manifest = await buildManifest(root, { now: NOW });
    const { context, paths } = testContext(root);
    const { cache, failures } = await openCaches(paths);
    const translator = mockTranslator([
      /**
       * 返回保留文档结构的译文。
       *
       * 用途：让两份文档均完成，以便验证只导出文档时 sidecar 为 null。
       * 参数：texts，文档块数组。
       * 返回值：string[]，原样返回输入（视为未改自然语言的合法译文）。
       * 异常：无。
       * 示例：identityDocuments(texts)。
       */
      function identityDocuments(texts) {
        return [...texts];
      },
    ]);
    await runPipeline(manifest, root, {
      translator, cache, failures, context,
      options: { kinds: ['document'], concurrency: 1, requestsPerSecond: 1000, retries: 0, retryBaseDelayMs: 1 },
    });
    const docOnly = await collectExports(manifest, cache, context, paths.translatedDocs, {
      rootDir: root, kinds: ['document'],
    });
    assert.equal(docOnly.sidecar, null);
    assert.equal(docOnly.completeDocumentCount, 2);
    const modelOnly = await collectExports(manifest, cache, context, paths.translatedDocs, {
      rootDir: root, kinds: ['model-description'],
    });
    assert.equal(modelOnly.documents.length, 0);
    assert.equal(modelOnly.sidecar.entries.length, 0, '未翻译模型时不得伪造条目');
    assert.equal(modelOnly.missingModelItems, 3);
    await fs.writeFile(paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    process.exitCode = 0;
    const cliExport = await main([
      'export', '--root', root, '--reuse-manifest', '--kind', 'document',
      '--work-dir', path.join(root, '.translation-work'),
      '--endpoint', context.endpointId, '--model', context.model, '--json',
    ], {});
    assert.equal(cliExport.command, 'export');
    assert.equal(cliExport.sidecar, null);
    assert.equal(cliExport.completeDocuments, 2);
    assert.equal(process.exitCode, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
