/**
 * 可恢复、批量、受限速的翻译执行管线。
 *
 * 背景：默认 plan 不联网；只有显式 send + allowExternalText + 费用确认才允许调用 translator。
 * 成功一条立即写 JSONL；结构校验失败和非法 JSON 会按次数重试，最终失败留痕且绝不进入成功缓存。
 */
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { preflightDirectory, sha256 } from './io.mjs';
import { validateAndRestore } from './protect.mjs';
import { materializeModelUnits, materializeDocumentUnits } from './manifest.mjs';

/**
 * 将输入单元按近似字符数和条数分成翻译批次。
 *
 * 用途：模型描述可多条一次请求；长文档块通常单独成批，避免请求体过大。
 * 背景：保持输入顺序；单个单元超过 maxChars 时仍单独成批，由模型上下文限制负责，不在此处截断代码或文本。
 * 参数：units，待翻译单元数组；maxBatchItems，每批最多条数；maxBatchChars，每批掩码文本总字符上限。
 * @param {*} units 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} maxBatchItems 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} maxBatchChars 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：object[][]，连续的单元批次数组。
 * 异常：参数不是正整数/正数时抛出 RangeError。
 * 示例：batchUnits(units, 32, 12000)。
 */
export function batchUnits(units, maxBatchItems, maxBatchChars) {
  if (!Number.isInteger(maxBatchItems) || maxBatchItems <= 0) throw new RangeError('maxBatchItems 必须是正整数');
  if (!Number.isFinite(maxBatchChars) || maxBatchChars <= 0) throw new RangeError('maxBatchChars 必须为正数');
  const batches = [];
  let current = [];
  let chars = 0;
  for (const unit of units) {
    const size = unit.maskedSource.length;
    if (current.length > 0 && (current.length >= maxBatchItems || chars + size > maxBatchChars)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(unit);
    chars += size;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * 创建固定并发工作池并处理全部批次。
 *
 * 用途：在保持每批结果独立的前提下限制并发，避免对 endpoint 造成突发压力。
 * 背景：worker 从共享索引原子取下一批；调用方提供的 handler 必须自行处理单批失败。本函数不吞异常。
 * 参数：items，待处理批次数组；concurrency，1–32 的整数；handler，异步处理函数，接收 (batch, index)。
 * @param {*} items 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} concurrency 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} handler 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<void[]>，按 worker 完成顺序返回各批 handler 结果；调用方通常不依赖顺序。
 * 异常：任一批 handler 抛出后停止领取新任务，已在执行的任务完成后以首个错误 reject。
 * 示例：await runPool(batches, 4, async (batch) => processBatch(batch))。
 */
export async function runPool(items, concurrency, handler) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) throw new RangeError('concurrency 必须是 1–32 的整数');
  let nextIndex = 0;
  let firstError = null;
  const results = [];

  /**
   * 从共享索引领取批次并循环处理。
   *
   * 用途：实现固定数量 worker，而不是为所有批次同时创建 Promise。
   * 背景：nextIndex 在 JavaScript 单线程事件循环中递增，领取操作之间没有 await，因此不会重复领取。
   * 参数：workerId，从 0 开始的工作器编号，仅用于调试。
   * @param {*} workerId 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<void>；没有新批次或已有错误时结束。
   * 异常：handler 错误被记录到 firstError 后停止该 worker，其他 worker 不再领取新批次。
   * 示例：await worker(0)。
   */
  async function worker(workerId) {
    void workerId;
    while (!firstError) {
      const index = nextIndex++;
      if (index >= items.length) return;
      try {
        results.push(await handler(items[index], index));
      } catch (error) {
        if (!firstError) firstError = error;
        return;
      }
    }
  }
  const workerCount = Math.min(concurrency, items.length);
  const workers = [];
  for (let index = 0; index < workerCount; index++) workers.push(worker(index));
  await Promise.all(workers);
  if (firstError) throw firstError;
  return results;
}

/**
 * 创建全局速率限制器。
 *
 * 用途：限制每秒请求数，批量请求也按一次 HTTP 请求计数。
 * 背景：使用最小请求间隔而非固定窗口；首个请求无需等待。sleep 由注入函数提供，测试可使用虚拟时钟。
 * 参数：requestsPerSecond，大于 0 的数字；sleepImpl，可选异步休眠函数，默认使用 setTimeout。
 * @param {*} requestsPerSecond 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} sleepImpl 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：{wait:Function}，wait() 在允许下一次请求时完成。
 * 异常：requestsPerSecond 非法时抛出 RangeError；sleepImpl 异常会向 wait 调用方传播。
 * 示例：const limiter = createRateLimiter(2); await limiter.wait();。
 */
export function createRateLimiter(requestsPerSecond, sleepImpl = defaultSleep) {
  if (!Number.isFinite(requestsPerSecond) || requestsPerSecond <= 0) throw new RangeError('requestsPerSecond 必须为正数');
  const interval = 1000 / requestsPerSecond;
  let nextAllowed = 0;
  let tail = Promise.resolve();
  return {
    /**
     * 排队等待当前请求的发送时间片。
     *
     * 用途：并发 worker 共享同一时间轴，避免同时越过速率限制。
     * 背景：通过 Promise 链串行化预约；只在进程内生效，不跨多个 CLI 进程协调。
     * 参数：无。
     * 返回值：Promise<void>，到允许发送时间后完成。
     * 异常：休眠实现失败时 reject，后续预约链可能保持拒绝状态。
     * 示例：await limiter.wait(); await fetch(...)。
     */
    wait() {
      /**
       * 执行一次串行化的速率预约。
       *
       * 用途：等待距上次请求的最小间隔并推进 nextAllowed。
       * 背景：作为 tail 链上的独立命名异步函数，避免未注释的内部箭头函数。
       * 参数：无；时间轴和 sleepImpl 来自 createRateLimiter 闭包。
       * 返回值：Promise<void>，预约完成后 resolve。
       * 异常：sleepImpl 抛错时 reject。
       * 示例：tail.then(reserveSlot)。
       */
      async function reserveSlot() {
        const now = Date.now();
        const waitMs = Math.max(0, nextAllowed - now);
        if (waitMs > 0) await sleepImpl(waitMs);
        nextAllowed = Math.max(now, nextAllowed) + interval;
      }
      const operation = tail.then(reserveSlot);
      tail = operation;
      return operation;
    },
  };
}

/**
 * 默认的毫秒休眠实现。
 *
 * 用途：供 createRateLimiter 和重试退避使用真实定时器。
 * 背景：不读写文件或网络；Node 进程退出时定时器不会阻止已完成任务太久。
 * 参数：milliseconds，非负毫秒数。
 * @param {*} milliseconds 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<void>，计时结束后完成。
 * 异常：负数或非有限数抛出 RangeError。
 * 示例：await defaultSleep(100)。
 */
async function defaultSleep(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) throw new RangeError('休眠毫秒数必须是非负有限数');
  await delay(milliseconds);
}

/**
 * 处理一个批次：缓存、调用、重试、逐项校验并写入成功缓存。
 *
 * 用途：把 HTTP/JSON/结构错误限制在当前批次，按最大尝试次数重试；最终失败写 FailureLog。
 * 背景：每批只发送尚未成功的单元。整批 HTTP/JSON 失败时全部保留待重试；若响应可逐项解析，
 * 则先保存并计数所有校验通过的单元，只把失败项放入下一轮，避免重复翻译已成功内容。
 * 参数：batch，单元数组；deps 含 translator/cache/failures/context/options/metrics。
 * @param {*} batch 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} deps 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<{succeeded:number,cached:number,failed:number}>；失败不会写成成功。
 * 异常：FailureLog 或缓存落盘失败会抛出，调用方应中止管线；translator 缺 key 等不可重试错误会记录后返回 failed。
 * 示例：await processBatch(units, deps)。
 */
export async function processBatch(batch, deps) {
  const { translator, cache, failures, context, options, metrics } = deps;
  const pending = [];
  const cachedRecords = new Map();
  for (const unit of batch) {
    const hit = cache.get(unit, context.model, context.endpointId, context.targetLang);
    if (hit) cachedRecords.set(unit.key, hit);
    else pending.push(unit);
  }
  if (pending.length === 0) {
    metrics.cacheHits += batch.length;
    return { succeeded: 0, cached: batch.length, failed: 0 };
  }
  const initialPendingCount = pending.length;
  const errors = new Map();
  let lastAttempt = 0;
  let fatalBatchError = null;
  for (let attempt = 1; attempt <= options.retries + 1 && pending.length > 0; attempt++) {
    lastAttempt = attempt;
    try {
      await options.limiter.wait();
      metrics.requests++;
      const texts = [];
      for (const unit of pending) texts.push(unit.maskedSource);
      const protectedTranslations = await translator.translate(texts, {
        targetLang: context.targetLang,
        kind: pending.length === 1 ? pending[0].kind : 'mixed',
        attempt,
      });
      const retryUnits = [];
      for (let index = 0; index < pending.length; index++) {
        const unit = pending[index];
        try {
          const translated = validateAndRestore(unit.maskedSource, protectedTranslations[index], unit.mask);
          await cache.set(unit, context, translated, protectedTranslations[index], attempt);
          metrics.translated++;
          errors.delete(unit.key);
        } catch (error) {
          error.unitKey = unit.key;
          errors.set(unit.key, error);
          retryUnits.push(unit);
        }
      }
      if (retryUnits.length === 0) {
        metrics.cacheHits += cachedRecords.size;
        return { succeeded: initialPendingCount, cached: cachedRecords.size, failed: 0 };
      }
      // 先把 pending 收缩为本轮实际失败项，再判断是否还有重试机会。否则最后一轮若只有
      // 部分项失败，已成功项仍留在旧 pending 中，会被重复记失败并写入误导性失败日志。
      pending.splice(0, pending.length, ...retryUnits);
      const retryable = attempt <= options.retries;
      if (!retryable) break;
      metrics.retries++;
      await defaultSleep(options.retryBaseDelayMs * 2 ** (attempt - 1));
    } catch (error) {
      fatalBatchError = error;
      const retryable = error?.retryable !== false && attempt <= options.retries;
      if (!retryable) break;
      metrics.retries++;
      await defaultSleep(options.retryBaseDelayMs * 2 ** (attempt - 1));
    }
  }
  for (const unit of pending) {
    const error = errors.get(unit.key) || fatalBatchError || new Error('未知翻译失败');
    await failures.record(unit, context, error, lastAttempt);
    metrics.failed++;
  }
  metrics.cacheHits += cachedRecords.size;
  return { succeeded: initialPendingCount - pending.length, cached: cachedRecords.size, failed: pending.length };
}

/**
 * 物化本次选择的全部翻译单元。
 *
 * 用途：在真正发送前精确统计待翻译条数、字符数与文档块数，供费用和硬上限门禁使用。
 * 背景：只读 catalog/docs；会重新计算哈希并检查清单是否过期，不调用 translator、不访问网络。
 * 参数：manifest，输入清单；rootDir，仓库根；options 可含 sourcePaths、kinds、chunkChars。
 * @param {*} manifest 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} rootDir 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<object[]>，模型描述与文档块单元的稳定顺序数组。
 * 异常：原文哈希变化、JSON 损坏或文档切块不连续时抛出 Error。
 * 示例：const units = await prepareUnits(manifest, root, { kinds:['model-description'] })。
 */
export async function prepareUnits(manifest, rootDir, options = {}) {
  const sourcePaths = options.sourcePaths || [];
  const kinds = new Set(options.kinds || ['model-description', 'document']);
  const units = [];
  if (kinds.has('model-description')) {
    units.push(...await materializeModelUnits(manifest, rootDir, { sourcePaths }));
  }
  if (kinds.has('document')) {
    units.push(...await materializeDocumentUnits(manifest, rootDir, {
      sourcePaths,
      chunkChars: options.chunkChars ?? 12000,
    }));
  }
  return units;
}

/**
 * 执行完整翻译管线。
 *
 * 用途：在已授权 send 模式下物化单元、分批、并发、限速并保存成功/失败记录。
 * 背景：本函数不再次解析 CLI，也不自行读取 API key；调用方必须完成费用与上限门禁。
 * 参数：manifest，输入清单；rootDir，仓库根；deps 含 translator/cache/failures/context/options；options 可含 sourcePaths、kinds、chunkChars、batchItems、batchChars、concurrency、retries、retryBaseDelayMs、workDir。
 * @param {*} manifest 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} rootDir 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} deps 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<object>，包含扫描单元数、缓存命中、实际翻译、失败、请求数和逐文档待导出信息。
 * 异常：输入哈希变化、文件读取或缓存落盘失败时抛出；单批翻译最终失败计入 failed，不伪造成成功。
 * 示例：const result = await runPipeline(manifest, root, deps)。
 */
export async function runPipeline(manifest, rootDir, deps) {
  const { context, options } = deps;
  if (options.workDir) await preflightDirectory(options.workDir);
  const sourcePaths = options.sourcePaths || [];
  const kinds = new Set(options.kinds || ['model-description', 'document']);
  const allUnits = await prepareUnits(manifest, rootDir, {
    sourcePaths,
    kinds: [...kinds],
    chunkChars: options.chunkChars ?? 12000,
  });
  const batches = batchUnits(allUnits, options.batchItems ?? 32, options.batchChars ?? 12000);
  const metrics = { units: allUnits.length, cacheHits: 0, translated: 0, failed: 0, requests: 0, retries: 0 };
  const limiter = options.limiter || createRateLimiter(options.requestsPerSecond ?? 2);
  const batchDeps = {
    ...deps,
    metrics,
    options: {
      retries: options.retries ?? 2,
      retryBaseDelayMs: options.retryBaseDelayMs ?? 500,
      limiter,
    },
  };
  /**
   * 处理一个已分好的批次。
   *
   * 用途：把 runPool 的批次回调绑定到本次运行的 cache、translator 和指标。
   * 背景：仅转发调用，不额外捕获异常或记录秘密。
   * 参数：batch，单元数组；batchIndex，批次序号，仅用于保持 handler 签名。
   * 返回值：Promise<object>，processBatch 的成功/缓存/失败计数。
   * 异常：缓存或失败日志落盘错误会向 runPool 抛出。
   * 示例：await handleBatch(firstBatch, 0)。
   */
  async function handleBatch(batch, batchIndex) {
    void batchIndex;
    return processBatch(batch, batchDeps);
  }
  await runPool(batches, options.concurrency ?? 2, handleBatch);
  let modelUnits = 0;
  let documentChunks = 0;
  for (const unit of allUnits) {
    if (unit.kind === 'model-description') modelUnits++;
    if (unit.kind === 'document-chunk') documentChunks++;
  }
  return {
    ...metrics,
    batches: batches.length,
    modelUnits,
    documentChunks,
    cacheFile: deps.cache.file,
    failureFile: deps.failures.file,
    selectedSourcePaths: sourcePaths,
  };
}

/**
 * 根据缓存记录导出模型描述 sidecar 和文档译文到工作目录。
 *
 * 用途：把成功译文与原 catalog 解耦；sidecar 仅通过稳定模型身份和字段关联，不复制或修改 ID/许可/status。
 * 背景：只导出当前清单中已命中缓存的单元；未完成条目不会填入原文或伪造译文。文档按 chunkIndex 拼接，缺块时不导出该文档。
 * 参数：manifest，输入清单；cache，已 init 的 TranslationCache；context 含 targetLang/model/endpointId；outputDir，输出目录；options 必须含 rootDir，可含 sourcePaths/kinds/chunkChars/now/existingSidecar。指定 sourcePaths 和 existingSidecar 时，非本次来源的 entry 原样保留，本次结果按 key 替换，再由有效 entry 重建 translations；语言、schema、manifest 或结构不匹配时拒绝合并。只导出选定 kind；未选模型时 sidecar 为 null，避免清空已有 sidecar。
 * @param {*} manifest 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} cache 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} context 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} outputDir 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<{sidecar:object|null,documents:object[],missingModelItems:number,completeDocumentCount:number,incompleteDocuments:string[]}>；本函数只构造结果，实际写盘由调用方决定。
 * 异常：缓存未初始化、文档哈希变化或同一模型身份出现冲突译文时抛出 Error。
 * 示例：const exported = await collectExports(manifest, cache, context, '/tmp/out', { rootDir:'D:/repo' })。
 */
export async function collectExports(manifest, cache, context, outputDir, options = {}) {
  const selectedKinds = new Set(options.kinds || ['model-description', 'document']);
  const wantModels = selectedKinds.has('model-description');
  const wantDocuments = selectedKinds.has('document');
  const descriptions = {};
  const modelEntries = [];
  const wantedSources = new Set(options.sourcePaths || []);
  let missingModelItems = 0;
  for (const item of manifest.items) {
    if (!wantModels || item.kind !== 'model-description') continue;
    if (wantedSources.size > 0 && !wantedSources.has(item.sourcePath)) continue;
    const unit = { sourceHash: item.sourceHash, kind: item.kind };
    const hit = cache.get(unit, context.model, context.endpointId, context.targetLang);
    if (!hit) {
      missingModelItems++;
      continue;
    }
    const fieldKey = item.field;
    if (!descriptions[item.modelId]) descriptions[item.modelId] = {};
    if (descriptions[item.modelId][fieldKey] && descriptions[item.modelId][fieldKey] !== hit.translated) {
      throw new Error(`同一模型字段出现冲突译文: ${item.key}`);
    }
    descriptions[item.modelId][fieldKey] = hit.translated;
    modelEntries.push({
      key: item.key,
      modelId: item.modelId,
      field: item.field,
      sourcePath: item.sourcePath,
      recordIndex: item.recordIndex,
      sourceHash: item.sourceHash,
      translatedHash: sha256(hit.translated),
    });
  }
  let mergedDescriptions = descriptions;
  let mergedEntries = modelEntries;
  if (wantModels && wantedSources.size > 0 && options.existingSidecar) {
    const previous = options.existingSidecar;
    if (previous.schemaVersion !== 1 || previous.targetLang !== context.targetLang) {
      throw new Error('现有 sidecar 的 schema 或目标语言不一致，拒绝合并局部导出');
    }
    // 只有两侧 manifest 哈希都存在、格式合法且完全相等时才允许合并；缺失哈希不能当成“一致”，
    // 否则会把其他清单的旧译文挂到当前哈希下。
    const currentManifestHash = manifest.manifestHash;
    if (typeof currentManifestHash !== 'string' || !/^[0-9a-f]{64}$/.test(currentManifestHash)
      || previous.sourceManifestHash !== currentManifestHash) {
      throw new Error('现有 sidecar 的 manifest 哈希缺失或不一致，拒绝自动合并；请先重新生成完整导出');
    }
    if (!previous.translations || typeof previous.translations !== 'object' || Array.isArray(previous.translations)
      || !Array.isArray(previous.entries)) {
      throw new Error('现有 sidecar 缺少有效的 translations 或 entries，拒绝合并');
    }
    // entry 是导出译文的稳定索引：先保留全部旧 entry（包括本次筛选范围内但缓存暂时缺失的 key，
    // 其源文哈希未变时旧译文仍然有效），再用本次命中项按 key 覆盖，最后由有效 entry 重建 translations。
    const entriesByKey = new Map();
    for (const entry of previous.entries) {
      if (!entry || typeof entry.key !== 'string' || typeof entry.modelId !== 'string'
        || typeof entry.field !== 'string' || typeof entry.sourcePath !== 'string') {
        throw new Error('现有 sidecar 含无效 entry，拒绝合并');
      }
      if (entriesByKey.has(entry.key)) throw new Error(`现有 sidecar 含重复 entry key：${entry.key}`);
      entriesByKey.set(entry.key, entry);
    }
    for (const entry of modelEntries) entriesByKey.set(entry.key, entry);
    mergedEntries = [...entriesByKey.values()];
    mergedDescriptions = {};
    for (const entry of mergedEntries) {
      // 本次缓存命中优先；未命中则沿用旧 sidecar 中同一 key 的译文。
      const translated = descriptions[entry.modelId]?.[entry.field]
        ?? previous.translations[entry.modelId]?.[entry.field];
      if (typeof translated !== 'string' || translated.length === 0) {
        throw new Error(`现有 sidecar entry 缺少对应译文，拒绝合并：${entry.key}`);
      }
      if (!mergedDescriptions[entry.modelId]) mergedDescriptions[entry.modelId] = {};
      mergedDescriptions[entry.modelId][entry.field] = translated;
    }
    mergedEntries.sort((a, b) => a.key.localeCompare(b.key));
  }
  const sidecar = wantModels ? {
    schemaVersion: 1,
    generatedAt: options.now || new Date().toISOString(),
    targetLang: context.targetLang,
    sourceManifestHash: manifest.manifestHash || null,
    descriptionField: 'translations',
    note: 'Independent translations only. Source catalog fields are immutable; missing keys mean not translated.',
    translations: mergedDescriptions,
    entries: mergedEntries,
  } : null;
  if (!options.rootDir) throw new Error('collectExports 需要 options.rootDir 以重新计算文档块哈希');
  const documentUnits = wantDocuments ? await materializeDocumentUnits(manifest, options.rootDir, {
    sourcePaths: options.sourcePaths || [],
    chunkChars: options.chunkChars ?? 12000,
  }) : [];
  const documentGroups = new Map();
  for (const unit of documentUnits) {
    if (!documentGroups.has(unit.sourcePath)) documentGroups.set(unit.sourcePath, { chunks: [], complete: true });
    const group = documentGroups.get(unit.sourcePath);
    const hit = cache.get(unit, context.model, context.endpointId, context.targetLang);
    if (!hit) {
      group.complete = false;
      continue;
    }
    group.chunks[unit.chunkIndex] = hit.translated;
  }
  const documents = [];
  for (const [sourcePath, group] of documentGroups) {
    let allChunksPresent = group.chunks.length > 0;
    for (const chunk of group.chunks) {
      if (typeof chunk !== 'string') allChunksPresent = false;
    }
    const complete = group.complete && allChunksPresent;
    documents.push({
      sourcePath,
      complete,
      outputPath: path.join(outputDir, context.targetLang, sourcePath),
      translated: complete ? group.chunks.join('') : null,
    });
  }
  const incompleteDocuments = [];
  let completeDocumentCount = 0;
  for (const document of documents) {
    if (document.complete) completeDocumentCount++;
    else incompleteDocuments.push(document.sourcePath);
  }
  return {
    sidecar,
    documents,
    missingModelItems,
    completeDocumentCount,
    incompleteDocuments,
  };
}
