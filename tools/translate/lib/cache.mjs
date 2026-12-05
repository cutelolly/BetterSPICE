/**
 * 可恢复的 JSONL 成功缓存与失败记录。
 *
 * 背景：10 万级描述和长文档不能因进程中断而重头付费。每个成功单元追加一行并 fsync，
 * 下次以 sourceHash + 目标语言 + kind + model/endpoint 精确命中；失败不写成成功。
 */
import path from 'node:path';
import { mkdir, open } from 'node:fs/promises';
import { cacheIdentity, readTextVerified, redact, sha256 } from './io.mjs';

/**
 * JSONL 成功缓存结构版本。
 *
 * 背景：v1 允许缺少 translatedHash，无法发现译文被改动；v2 强制每条成功记录携带并匹配
 * SHA-256。旧 v1 按既有“不支持的结构直接拒绝”策略失效，不会被当作可信缓存静默接受。
 * 该哈希只做完整性/一致性检查，不是数字签名，也不提供来源认证。
 */
export const CACHE_SCHEMA_VERSION = 2;

/**
 * 计算单元在指定翻译配置下的缓存键。
 *
 * 用途：源文变化、目标语言变化或模型/endpoint 变化都会得到不同键。
 * 背景：itemKey 固定为空，使完全相同的模型描述可跨条目复用译文；kind 防止模型文本与文档块混用。
 * 参数：unit，含 sourceHash/kind 的待翻译单元；targetLang，语言标签；model，非秘密模型名；endpointId，规范化 endpoint。
 * @param {*} unit 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} targetLang 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} model 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} endpointId 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：string，cacheIdentity 生成的 v1 缓存键。
 * 异常：缺少 sourceHash 等字段时仍会生成键，但调用方应先经过清单校验。
 * 示例：const key = identityForUnit(unit, 'zh-CN', 'test-model', 'https://example.invalid/v1')。
 */
export function identityForUnit(unit, targetLang, model, endpointId) {
  return cacheIdentity({
    sourceHash: unit.sourceHash,
    targetLang,
    kind: unit.kind,
    itemKey: '',
    model,
    endpoint: endpointId,
  });
}

/**
 * 安全解析一行 JSONL。
 *
 * 用途：加载成功缓存或失败记录时给出准确行号，不把损坏行静默忽略。
 * 背景：空行允许跳过；JSON 语法错误会中止加载，避免在错误缓存状态下继续付费请求。
 * 参数：line，一行文本；lineNumber，从 1 开始的行号；file，文件路径，用于错误信息。
 * @param {*} line 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} lineNumber 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} file 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：object|null；空白行返回 null，否则返回解析后的对象。
 * 异常：JSON 或顶层不是对象时抛出 Error，消息只含路径和行号，不包含可能含秘密的整行内容。
 * 示例：parseJsonlLine('{"key":"v1:x"}', 1, 'cache.jsonl')。
 */
function parseJsonlLine(line, lineNumber, file) {
  if (line.trim() === '') return null;
  try {
    const value = JSON.parse(line);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('不是 JSON 对象');
    return value;
  } catch (error) {
    throw new Error(`JSONL 损坏 ${file}:${lineNumber}：${redact(error.message)}`, { cause: error });
  }
}

/**
 * 以追加并回读指定区间的方式写入一条 JSONL 记录。
 *
 * 用途：每条成功/失败记录落盘并校验后才继续，防止进程中断留下“看似已缓存”的半行。
 * 背景：同一实例内通过 writeChain 串行追加；写入后 fsync，并读取新增字节比较 SHA-256。
 * 参数：file，JSONL 绝对路径；record，可 JSON 序列化对象；writeChain，外部传入的 Promise 链对象。
 * @param {*} file 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} record 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} writeChain 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<void>；完成后该行已追加、同步并回读验证。
 * 异常：序列化、打开、写入、fsync、读取或哈希校验失败时抛出 Error；不会返回假成功。
 * 示例：await appendVerifiedJsonl('D:/work/cache.jsonl', { key: 'v1:x' }, { current: Promise.resolve() })。
 */
async function appendVerifiedJsonl(file, record, writeChain) {
  /**
   * 在前一条追加完成后执行当前记录的写入和校验。
   *
   * 用途：串行化同一 JSONL 文件的 append/fsync/read-back，避免并发写交叉。
   * 背景：file 和 record 来自外层 appendVerifiedJsonl；每次调用只处理一条记录。
   * 参数：无。
   * 返回值：Promise<void>，写入并回读一致后完成。
   * 异常：文件打开、写入、同步、关闭或哈希校验失败时抛出。
   * 示例：writeChain.current.then(appendOperation)。
   */
  async function appendOperation() {
    const line = `${JSON.stringify(record)}\n`;
    const buffer = Buffer.from(line, 'utf8');
    let handle;
    try {
      await mkdir(path.dirname(file), { recursive: true });
      handle = await open(file, 'a+');
      const before = await handle.stat();
      const start = before.size;
      await handle.write(buffer, 0, buffer.length, null);
      await handle.sync();
      const after = await handle.stat();
      if (after.size < start + buffer.length) throw new Error(`追加后长度不足: ${after.size} < ${start + buffer.length}`);
      const readBuffer = Buffer.alloc(buffer.length);
      const { bytesRead } = await handle.read(readBuffer, 0, buffer.length, start);
      if (bytesRead !== buffer.length || sha256(readBuffer) !== sha256(buffer)) {
        throw new Error('JSONL 追加回读长度或 SHA-256 不一致');
      }
    } finally {
      if (handle) await handle.close();
    }
  }
  const operation = writeChain.current.then(appendOperation);
  writeChain.current = operation.catch(resolveBrokenWriteChain);
  return operation;
}

/**
 * 将写入链上的失败转换为已处理状态，避免后续追加被永久短路。
 *
 * 用途：operation 本身仍返回原始 rejection 给调用方；仅额外的链尾 Promise 吞掉同一错误，防止未处理拒绝。
 * 背景：下一次 append 会从已解决的 writeChain.current 继续，失败不会被误记为成功。
 * 参数：error，上一条追加的错误；本函数不读取、不打印、不持久化它。
 * @param {*} error 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：undefined，表示链尾已处理；原始 operation 仍保持 rejected。
 * 异常：无。
 * 示例：operation.catch(resolveBrokenWriteChain)。
 */
function resolveBrokenWriteChain(error) {
  void error;
  return undefined;
}

/** JSONL 成功缓存类。 */
export class TranslationCache {
  /**
   * 创建或加载成功缓存。
   *
   * 用途：按缓存键恢复已完成译文，避免命中时调用 translator。
   * 背景：构造函数不执行 I/O；必须 await init()。缓存文件只存成功记录，不存 API key 或原文。
   * 参数：file，JSONL 文件路径；options 可含 targetLang/model/endpointId（仅用于记录默认值）。
   * @param {*} file 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：新的 TranslationCache 实例。
   * 异常：参数缺失时抛出 TypeError；实际文件损坏错误在 init() 抛出。
   * 示例：const cache = new TranslationCache('/tmp/cache.jsonl'); await cache.init()。
   */
  constructor(file, options = {}) {
    if (!file) throw new TypeError('TranslationCache 需要 file');
    this.file = file;
    this.targetLang = options.targetLang || 'zh-CN';
    this.model = options.model || '';
    this.endpointId = options.endpointId || '';
    this.records = new Map();
    this.writeChain = { current: Promise.resolve() };
    this.loaded = false;
  }

  /**
   * 从磁盘加载全部成功记录。
   *
   * 用途：支持进程重启后的断点续跑；同键后写记录覆盖先写记录。
   * 背景：文件不存在视为空缓存；重复键允许，最后一条有效记录生效。加载只读，不改写文件。
   * 参数：无。
   * 返回值：Promise<this>，加载完成后可查询。
   * 异常：读取失败、某行 JSON 损坏或记录缺少 key 时抛出 Error。
   * 示例：await cache.init();。
   */
  async init() {
    let text = '';
    try {
      text = await readTextVerified(this.file);
    } catch (error) {
      if (/errno=ENOENT/.test(error.message) || error?.cause?.code === 'ENOENT') {
        this.loaded = true;
        return this;
      }
      throw error;
    }
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      const record = parseJsonlLine(lines[index], index + 1, this.file);
      if (!record) continue;
      if (record.schemaVersion !== CACHE_SCHEMA_VERSION || typeof record.key !== 'string') {
        throw new Error(`缓存记录结构不受支持 ${this.file}:${index + 1}`);
      }
      if (typeof record.translated !== 'string' || record.translated.length === 0) {
        throw new Error(`成功缓存缺少译文 ${this.file}:${index + 1}`);
      }
      if (typeof record.sourceHash !== 'string' || !/^[0-9a-f]{64}$/.test(record.sourceHash)) {
        throw new Error(`成功缓存 sourceHash 无效 ${this.file}:${index + 1}`);
      }
      if (record.key !== cacheIdentity({
        sourceHash: record.sourceHash,
        targetLang: record.targetLang,
        kind: record.kind,
        itemKey: '',
        model: record.model,
        endpoint: record.endpoint,
      })) {
        throw new Error(`成功缓存 key 与内容不一致 ${this.file}:${index + 1}`);
      }
      if (typeof record.translatedHash !== 'string' || record.translatedHash !== sha256(record.translated)) {
        // 哈希用于检测意外损坏/手工误改，不是签名或恶意篡改防护。缺少字段的旧缓存不再静默接受，
        // 因为删除可选哈希曾让被修改的译文绕过完整性检查；需要重新翻译或由可信迁移流程补齐。
        throw new Error(`成功缓存缺少有效的 translatedHash 或译文哈希不一致 ${this.file}:${index + 1}`);
      }
      this.records.set(record.key, record);
    }
    this.loaded = true;
    return this;
  }

  /**
   * 查询与当前单元和翻译配置完全匹配的成功记录。
   *
   * 用途：实现缓存命中不调用 translator，并在原文变化后自然失效。
   * 背景：只检查内存 Map，不访问网络；调用前必须 init。
   * 参数：unit，含 sourceHash/kind 的单元；model，当前模型；endpointId，当前安全 endpoint；targetLang，可选语言。
   * @param {*} unit 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} model 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} endpointId 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} targetLang 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：object|null；命中返回缓存记录，否则 null。
   * 异常：未 init 时抛出 Error。
   * 示例：const hit = cache.get(unit, 'm', 'https://host/v1');。
   */
  get(unit, model, endpointId, targetLang = this.targetLang) {
    if (!this.loaded) throw new Error('TranslationCache 尚未 init');
    const key = identityForUnit(unit, targetLang, model, endpointId);
    const record = this.records.get(key);
    if (!record) return null;
    if (record.sourceHash !== unit.sourceHash || record.targetLang !== targetLang) return null;
    if (record.model !== model || record.endpoint !== endpointId) return null;
    return record;
  }

  /**
   * 追加一条已通过结构校验的成功译文。
   *
   * 用途：每完成一个单元立即持久化，后续中断可从下一项继续。
   * 背景：不保存原文和 API key；只保存 sourceHash、安全 endpoint/model、明文译文与时间。
   * 参数：unit，待翻译单元；context 含 targetLang/model/endpointId；translated，恢复保护内容后的译文；protectedTranslation，含原占位符且校验通过的译文；attempts，实际尝试次数。
   * @param {*} unit 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} context 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} translated 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} protectedTranslation 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} attempts 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<object>，已写入的完整记录。
   * 异常：文件追加/校验失败时抛出 Error，且不会把该记录当作已持久化成功。
   * 示例：await cache.set(unit, context, '译文', '译文 @@BS...@@', 1)。
   */
  async set(unit, context, translated, protectedTranslation, attempts) {
    const key = identityForUnit(unit, context.targetLang, context.model, context.endpointId);
    const record = {
      schemaVersion: CACHE_SCHEMA_VERSION,
      key,
      sourceHash: unit.sourceHash,
      targetLang: context.targetLang,
      kind: unit.kind,
      model: context.model,
      endpoint: context.endpointId,
      itemKey: unit.key,
      translated,
      protectedTranslation,
      translatedHash: sha256(translated),
      createdAt: new Date().toISOString(),
      attempts,
    };
    await appendVerifiedJsonl(this.file, record, this.writeChain);
    this.records.set(key, record);
    return record;
  }

  /**
   * 导出当前全部成功记录数量，供计划和汇总使用。
   *
   * 用途：让 CLI 报告缓存规模而不读取或打印译文正文。
   * 背景：只统计内存 Map；不会触发磁盘写入。
   * 参数：无。
   * 返回值：number，唯一缓存键数量。
   * 异常：未 init 时抛出 Error。
   * 示例：console.log(cache.size)。
   */
  get size() {
    if (!this.loaded) throw new Error('TranslationCache 尚未 init');
    return this.records.size;
  }
}

/** 失败 JSONL 记录器。 */
export class FailureLog {
  /**
   * 创建失败日志记录器。
   *
   * 用途：保存最终失败的 unit 定位、哈希、尝试次数和脱敏错误，供后续运行排查与重试。
   * 背景：构造不写文件；失败记录不是成功缓存，下次运行仍会自动重试。
   * 参数：file，失败 JSONL 路径；options.secrets 为可选原始秘密数组，仅保存在内存中用于错误脱敏。
   * @param {*} file 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：新的 FailureLog 实例。
   * 异常：file 为空时抛出 TypeError。
   * 示例：const failures = new FailureLog('/tmp/failures.jsonl', { secrets: [process.env.BETTERSPICE_TRANSLATE_API_KEY] })。
   */
  constructor(file, options = {}) {
    if (!file) throw new TypeError('FailureLog 需要 file');
    this.file = file;
    this.secrets = [];
    if (Array.isArray(options.secrets)) {
      for (const value of options.secrets) {
        if (typeof value === 'string') this.secrets.push(value);
      }
    }
    this.writeChain = { current: Promise.resolve() };
  }

  /**
   * 追加一条最终失败记录。
   *
   * 用途：失败后保留可恢复证据，不把校验失败或非法 JSON 写成成功。
   * 背景：只记录错误消息的脱敏文本和安全定位；不记录请求头、API key 或完整响应体。
   * 参数：unit，失败单元；context 含 targetLang/model/endpointId；error，Error 或字符串；attempts，总尝试次数。
   * @param {*} unit 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} context 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} error 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} attempts 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<object>，已写入的失败记录。
   * 异常：JSONL 落盘或回读校验失败时抛出 Error。
   * 示例：await failures.record(unit, context, new Error('bad json'), 3)。
   */
  async record(unit, context, error, attempts) {
    const record = {
      schemaVersion: CACHE_SCHEMA_VERSION,
      key: unit.key,
      sourceHash: unit.sourceHash,
      targetLang: context.targetLang,
      kind: unit.kind,
      model: context.model,
      endpoint: context.endpointId,
      attempts,
      failedAt: new Date().toISOString(),
      errorCode: error?.code || 'TRANSLATION_FAILED',
      error: redact(error instanceof Error ? error.message : String(error), this.secrets).slice(0, 1000),
    };
    await appendVerifiedJsonl(this.file, record, this.writeChain);
    return record;
  }
}

/**
 * 根据工作目录生成默认缓存、失败和清单路径。
 *
 * 用途：CLI 与测试使用同一套可恢复文件布局，避免把缓存写进 catalog/docs。
 * 背景：纯路径函数，不创建目录；workDir 应由 --work-dir 指定并加入 .gitignore。
 * 参数：workDir，工作目录绝对路径；targetLang，语言标签，用于隔离不同语言文件。
 * @param {*} workDir 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} targetLang 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：{manifest,cache,failures,translatedDocs,sidecar}，均为绝对路径。
 * 异常：workDir 或 targetLang 为空时抛出 TypeError。
 * 示例：const paths = defaultWorkPaths('/repo/.translation-work', 'zh-CN')。
 */
export function defaultWorkPaths(workDir, targetLang) {
  if (!workDir || !targetLang) throw new TypeError('defaultWorkPaths 需要 workDir 和 targetLang');
  const safeLang = String(targetLang).replace(/[^A-Za-z0-9_-]/g, '-');
  return {
    manifest: path.join(workDir, 'input-manifest.json'),
    cache: path.join(workDir, `${safeLang}.cache.jsonl`),
    failures: path.join(workDir, `${safeLang}.failures.jsonl`),
    translatedDocs: path.join(workDir, 'translated-docs'),
    sidecar: path.join(workDir, `${safeLang}-descriptions.json`),
    summary: path.join(workDir, `${safeLang}-run-summary.json`),
  };
}
