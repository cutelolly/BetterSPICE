/**
 * 翻译管线的路径、哈希和经过验证的文件 I/O 基础工具。
 *
 * 背景：Task8 只允许新增翻译工具与独立 sidecar，不能改写 catalog/docs 原文。
 * 本模块不读取 API key，也不输出环境变量；所有文本统一按 UTF-8 处理。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** 瞬时共享冲突 errno；命中这些错误时才允许重试。 */
const TRANSIENT_ERRNOS = new Set(['EBUSY', 'EPERM', 'EACCES', 'EIO', 'EMFILE', 'ENFILE']);

/**
 * 休眠指定毫秒数。
 *
 * 用途：为文件写入重试和请求退避提供可等待延时。
 * 背景：不依赖 Python 或第三方包；定时器只在当前进程内生效，无文件或网络副作用。
 * 参数：milliseconds，非负有限数字，单位毫秒。
 * @param {*} milliseconds 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<void>，定时器结束后完成。
 * 异常：参数非法时抛出 RangeError；正常等待不会拒绝。
 * 示例：await sleep(30) 表示等待 30 毫秒。
 */
export async function sleep(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) {
    throw new RangeError(`sleep 需要非负毫秒数，收到 ${milliseconds}`);
  }
  await delay(milliseconds);
}

/**
 * 计算字符串或字节内容的 SHA-256。
 *
 * 用途：为源文本、文件和缓存键生成稳定摘要。
 * 背景：统一使用 UTF-8 字符串输入；调用方不得把 API key 或密钥材料传给本函数后写入公开清单。
 * 参数：value，string 或 Buffer；字符串按 UTF-8 编码。
 * @param {*} value 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：64 字符小写十六进制 SHA-256 摘要。
 * 异常：输入不是 string/Buffer 时抛出 TypeError。
 * 示例：sha256('Negative') 返回该文本的 64 位十六进制摘要。
 */
export function sha256(value) {
  if (typeof value !== 'string' && !Buffer.isBuffer(value)) {
    throw new TypeError('sha256 只接受 string 或 Buffer');
  }
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * 生成不含密钥的缓存身份。
 *
 * 用途：把源文哈希、目标语言、内容种类和模型/endpoint 标识组合成稳定缓存键。
 * 背景：模型或 endpoint 改变时必须重新翻译；这里只哈希非秘密标识，不接触 API key。
 * 参数：parts，可 JSON 序列化的对象，通常含 sourceHash、targetLang、kind、model、endpoint。
 * @param {*} parts 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：形如 v1:<64 位十六进制> 的缓存键；规范化 JSON 的键顺序固定由调用对象构造。
 * 异常：parts 含循环引用或 BigInt 时由 JSON.stringify 抛出 TypeError。
 * 示例：cacheIdentity({ sourceHash, targetLang: 'zh-CN', model: 'm', endpoint: 'https://host/v1' })。
 */
export function cacheIdentity(parts) {
  const canonical = JSON.stringify({
    version: 1,
    sourceHash: parts.sourceHash,
    targetLang: parts.targetLang,
    kind: parts.kind,
    itemKey: parts.itemKey || '',
    model: parts.model,
    endpoint: parts.endpoint,
  });
  return `v1:${sha256(canonical)}`;
}

/**
 * 将任意仓库相对路径规范化为正斜杠形式。
 *
 * 用途：让 Windows 与 POSIX 生成的清单路径可比较、可移植。
 * 背景：仅处理已解析的相对路径，不访问文件系统，也不把路径写入日志以外的位置。
 * 参数：relativePath，string，相对仓库根或 catalog 根的路径。
 * @param {*} relativePath 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：string，分隔符统一为 '/'，并移除开头的 './'。
 * 异常：非字符串输入时抛出 TypeError。
 * 示例：toPosix('docs\\manual\\manual.html') 返回 'docs/manual/manual.html'。
 */
export function toPosix(relativePath) {
  if (typeof relativePath !== 'string') throw new TypeError('路径必须是字符串');
  return relativePath.split(path.sep).join('/').replace(/^\.\//, '');
}

/**
 * 把可能含敏感信息的文本做日志脱敏。
 *
 * 用途：避免异常消息、HTTP 响应或调用参数把 API key 带入控制台和失败记录。
 * 背景：只识别显式密钥头/字段和 Bearer 令牌；调用方仍应优先只记录状态码与安全错误码。
 * 参数：value，任意值；Error 会使用 message，其他值转成字符串；secrets 为可选的额外原始秘密字符串数组（例如当前 API key），只用于本次替换，不落盘。
 * @param {*} value 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} secrets 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：string，替换常见密钥模式和显式秘密后的文本；空值返回空字符串。
 * 异常：Symbol 等无法安全字符串化的值可能由 String 抛出，调用方无需特殊处理。
 * 示例：redact('token=abc', ['abc']) 返回不含 abc 的文本。
 */
export function redact(value, secrets = []) {
  let text = value instanceof Error ? value.message : String(value ?? '');
  text = text
    .replace(/(authorization\s*:\s*bearer\s+)[^\s,"']+/gi, '$1[REDACTED]')
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    .replace(/(BETTERSPICE_TRANSLATE_API_KEY\s*[=:]\s*)[^\s,"']+/g, '$1[REDACTED]')
    .replace(/("api[_-]?key"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) text = text.split(secret).join('[REDACTED]');
  }
  return text;
}

/**
 * 读取 UTF-8 文本并校验字节长度，必要时对瞬时错误退避重试。
 *
 * 用途：满足 Task8 对可靠读取的要求，避免把被其他进程截断的 JSON 当成有效输入。
 * 背景：只读，不修改原文；重试只针对 EBUSY/EPERM/EACCES/EIO 等瞬时 errno。
 * 参数：file，绝对或相对文件路径；options 可含 attempts（默认 5）、baseDelayMs（默认 30）。
 * @param {*} file 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<string>，完整 UTF-8 文本；成功时字节数与 stat.size 一致。
 * 异常：路径不存在、字节长度持续不一致、JSON 由调用方解析失败或重试耗尽时抛出带 errno/次数的 Error。
 * 示例：const text = await readTextVerified('D:/repo/ui/public/catalog/models-diode.json')。
 */
export async function readTextVerified(file, options = {}) {
  const attempts = options.attempts ?? 5;
  const baseDelayMs = options.baseDelayMs ?? 30;
  let lastError;
  let actualAttempts = 0;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    actualAttempts = attempt;
    try {
      const stat = await fs.promises.stat(file);
      if (!stat.isFile()) throw Object.assign(new Error(`不是普通文件: ${file}`), { code: 'ENOTFILE' });
      const buffer = await fs.promises.readFile(file);
      if (buffer.length !== stat.size) {
        throw Object.assign(new Error(`读取长度 ${buffer.length} 与 stat.size ${stat.size} 不一致: ${file}`), { code: 'ESHORTREAD' });
      }
      return buffer.toString('utf8');
    } catch (error) {
      lastError = error;
      const transient = TRANSIENT_ERRNOS.has(error?.code) || error?.code === 'ESHORTREAD';
      if (!transient || attempt === attempts) break;
      await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }
  const errno = lastError?.code || 'UNKNOWN';
  throw new Error(`读取失败 ${file}，errno=${errno}，尝试=${actualAttempts}/${attempts}：${redact(lastError)}`, { cause: lastError });
}

/**
 * 原子写入 UTF-8 文本，回读比较 SHA-256 后才算成功。
 *
 * 用途：写清单、sidecar、缓存和失败记录时防止半截文件进入后续流程。
 * 背景：在同目录创建唯一临时文件，fsync 后 rename 覆盖目标；不删除无关文件。
 * 参数：file，目标路径；text，完整文本；options 可含 attempts（默认 5）、baseDelayMs（默认 30）。
 * @param {*} file 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} text 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<{sha256:string, bytes:number}>，回读摘要和 UTF-8 字节数。
 * 异常：目录不存在、写入/rename 重试耗尽或回读哈希不一致时抛出包含路径、errno 和次数的 Error。
 * 示例：const proof = await writeTextAtomic('D:/work/manifest.json', JSON.stringify(doc))。
 */
export async function writeTextAtomic(file, text, options = {}) {
  if (typeof text !== 'string') throw new TypeError('writeTextAtomic 的 text 必须是字符串');
  const attempts = options.attempts ?? 5;
  const baseDelayMs = options.baseDelayMs ?? 30;
  const directory = path.dirname(file);
  await fs.promises.mkdir(directory, { recursive: true });
  const buffer = Buffer.from(text, 'utf8');
  const expected = sha256(buffer);
  let lastError;
  let actualAttempts = 0;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    actualAttempts = attempt;
    const temporary = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    let handle;
    try {
      handle = await fs.promises.open(temporary, 'wx');
      await handle.writeFile(buffer);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await fs.promises.rename(temporary, file);
      const actualBuffer = await fs.promises.readFile(file);
      const actual = sha256(actualBuffer);
      if (actual !== expected || actualBuffer.length !== buffer.length) {
        throw Object.assign(new Error('回读哈希或长度不一致'), { code: 'EVERIFY' });
      }
      return { sha256: actual, bytes: actualBuffer.length };
    } catch (error) {
      lastError = error;
      if (handle) {
        try {
          await handle.close();
        } catch {
          // 原始写入错误优先；关闭失败只忽略，临时文件仍会在下面尝试删除。
        }
      }
      try {
        await fs.promises.unlink(temporary);
      } catch {
        // 临时文件可能已被 rename 移走；保留原始错误，不掩盖写入失败。
      }
      const transient = TRANSIENT_ERRNOS.has(error?.code) || error?.code === 'EVERIFY';
      if (!transient || attempt === attempts) break;
      await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }
  throw new Error(`写入失败 ${file}，errno=${lastError?.code || 'UNKNOWN'}，尝试=${actualAttempts}/${attempts}：${redact(lastError)}`, { cause: lastError });
}

/**
 * 在输出目录执行一次完整的临时文件写入/读取/重命名预检。
 *
 * 用途：批量扫描或翻译开始前暴露目录权限、安全软件拦截和共享冲突。
 * 背景：只在指定目录创建并立即删除一个带随机名的小文件，不触碰现有产物。
 * 参数：directory，目标工作目录；options 可含 attempts 和 baseDelayMs，语义同 writeTextAtomic。
 * @param {*} directory 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<{ok:true, directory:string, sha256:string}>，预检成功证明该目录可写且回读一致。
 * 异常：目录创建或预检写入失败时抛出与 writeTextAtomic 相同的错误。
 * 示例：await preflightDirectory('D:/repo/.translation-work')。
 */
export async function preflightDirectory(directory, options = {}) {
  await fs.promises.mkdir(directory, { recursive: true });
  const file = path.join(directory, `.preflight-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
  const payload = `betterspice-translate-preflight ${new Date().toISOString()}\n`;
  try {
    const proof = await writeTextAtomic(file, payload, options);
    return { ok: true, directory, sha256: proof.sha256 };
  } finally {
    try {
      await fs.promises.unlink(file);
    } catch {
      // 预检临时文件已不存在时无需处理；其他清理失败也不改变预检结论。
    }
  }
}

/**
 * 读取 JSON 文件；文件不存在时返回 null。
 *
 * 用途：加载独立 sidecar 或失败记录，并允许首次运行时尚无文件。
 * 背景：读取经过字节长度校验，但 JSON 语法错误不会被吞掉，以免使用残缺缓存继续翻译。
 * 参数：file，JSON 路径；options 透传给 readTextVerified。
 * @param {*} file 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<any|null>，解析后的 JSON；文件不存在（ENOENT）时返回 null。
 * 异常：JSON 解析失败、读取失败或非 ENOENT I/O 错误时抛出带文件路径的 Error。
 * 示例：const doc = await readJsonIfExists('D:/repo/ui/public/catalog/i18n/zh-CN-descriptions.json')。
 */
export async function readJsonIfExists(file, options = {}) {
  let text;
  try {
    text = await readTextVerified(file, options);
  } catch (error) {
    if (error?.cause?.code === 'ENOENT' || /errno=ENOENT/.test(error.message)) return null;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`JSON 解析失败 ${file}：${redact(error)}`, { cause: error });
  }
}

/**
 * 把对象序列化为末尾带换行的稳定缩进 JSON 并原子写入。
 *
 * 用途：生成人类可检查的清单、空 sidecar 和汇总报告。
 * 背景：只序列化调用方提供的非秘密字段；函数本身不会扫描或删除任何键。
 * 参数：file，目标路径；value，可 JSON 序列化对象；options 透传写入重试参数。
 * @param {*} file 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} value 参数含义、约束和异常见上方中文“参数”段。
 * @param {*} options 参数含义、约束和异常见上方中文“参数”段。
 * 返回值：Promise<{sha256:string, bytes:number}>，由 writeTextAtomic 返回的落盘证明。
 * 异常：循环引用、BigInt 或写入/回读失败时抛出 Error。
 * 示例：await writeJsonAtomic('D:/tmp/manifest.json', { schemaVersion: 1, entries: [] })。
 */
export async function writeJsonAtomic(file, value, options = {}) {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  return writeTextAtomic(file, text, options);
}
