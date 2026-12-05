// BetterSPICE 模型/法律资源生成脚本的验证式 I/O。
// 用途：把“写入成功”定义为临时文件落盘、原子替换并回读哈希一致，避免并发开发服务器或安全软件
// 造成 EPERM/EBUSY 时留下半截 JSON、许可文本或清单。本实现仅使用 Node 内置模块，不依赖另一个仓库。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** 可重试的瞬时文件系统错误；ENOSPC/EISDIR 等逻辑错误立即失败。 */
const RETRY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EAGAIN', 'EMFILE', 'ENFILE', 'EIO', 'ENOTEMPTY', 'ENOENT']);

/**
 * 计算字符串或字节内容的 SHA-256。
 * 用途：给原子写和回读比较提供统一摘要。
 * 背景：只用于完整性校验，不承担密码学签名。
 * @param {string|Buffer} data 要计算的 UTF-8 字符串或二进制内容。
 * @returns {string} 64 位小写十六进制 SHA-256。
 * @throws 数据类型不受 crypto.update 支持时抛出 TypeError。
 * @example digest(Buffer.from('hello'))。
 */
export function digest(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * 按指数退避执行同步文件操作。
 * 用途：在 Windows 文件锁竞争下重试短暂的 EPERM/EBUSY/EACCES。
 * 背景：脚本是同步批处理，使用 Atomics.wait 休眠，不阻塞浏览器 UI；非瞬时错误不重试。
 * @param {string} label 错误消息中使用的操作名称和路径。
 * @param {() => unknown} fn 实际文件操作；抛错时按 errno 决定是否重试。
 * @param {{attempts?:number, baseMs?:number}} [options] 最大尝试次数与起始退避毫秒；默认 5 次、30ms。
 * @returns {unknown} fn 的返回值，原样透传。
 * @throws 重试耗尽或遇到非瞬时错误时抛出包含 label、尝试次数和 errno 的 Error。
 * @example withRetry('write a.json', () => fs.writeFileSync('a.json', '{}'))。
 */
export function withRetry(label, fn, options = {}) {
  const attempts = Math.max(1, options.attempts ?? 5);
  const baseMs = Math.max(1, options.baseMs ?? 30);
  let last;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try { return fn(); } catch (error) {
      last = error;
      const code = error && typeof error === 'object' ? error.code : undefined;
      if (!RETRY_CODES.has(code) || attempt === attempts) break;
      const waitMs = baseMs * 2 ** (attempt - 1);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
  const code = last && typeof last === 'object' ? last.code : undefined;
  const message = last instanceof Error ? last.message : String(last);
  throw new Error(`${label} failed after ${attempts} attempts (errno=${code || 'none'}): ${message}`);
}

/**
 * 读取文件并验证 stat.size 与实际字节数一致。
 * 用途：读取 catalog、许可文本和 Cargo 生成文件时避免把半截内容交给 JSON.parse 或许可同步。
 * 背景：只读操作不会修改文件；文件不存在属于不可恢复错误，重试后明确抛出。
 * @param {string} file 绝对或相对路径。
 * @param {{encoding?:BufferEncoding, attempts?:number}} [options] encoding 缺省为 utf8；attempts 默认 5。
 * @returns {string|Buffer} 指定 encoding 时返回字符串，否则返回 Buffer。
 * @throws stat/read 失败、长度不一致或重试耗尽时抛出 Error。
 * @example readVerified('sources.json') 返回 UTF-8 文本。
 */
export function readVerified(file, options = {}) {
  const result = withRetry(`read ${file}`, () => {
    const stat = fs.statSync(file);
    const data = fs.readFileSync(file, options.encoding ? { encoding: options.encoding } : undefined);
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, options.encoding || 'utf8');
    if (bytes.length !== stat.size) {
      const error = new Error(`short read: ${bytes.length} != stat.size ${stat.size}`);
      error.code = 'EIO';
      throw error;
    }
    return data;
  }, { attempts: options.attempts });
  return result;
}

/**
 * 原子写入文件并回读比较 SHA-256。
 * 用途：写统计 JSON、manifest、Rust 汇总和许可副本，确保调用返回时文件已完整落盘。
 * 背景：先写同目录唯一临时文件并 fsync，再 rename 覆盖，最后回读哈希；失败会清理临时文件并重试。
 * @param {string} file 目标路径；父目录不存在时自动创建。
 * @param {string|Buffer} data 要写入的完整内容；字符串按 UTF-8 编码。
 * @param {{attempts?:number, baseMs?:number}} [options] 整体重试次数和退避基数，默认 5 次、30ms。
 * @returns {{bytes:number, sha256:string, attempts:number}} 实际字节数、内容摘要和成功尝试序号。
 * @throws 写入、fsync、rename 或回读校验失败且重试耗尽时抛出；不会把未验证写入当作成功。
 * @example const result = writeVerified('stats.json', '{}\n')。
 */
export function writeVerified(file, data, options = {}) {
  const absolute = path.resolve(file);
  const body = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  const expected = digest(body);
  const directory = path.dirname(absolute);
  let attempts = 0;
  return withRetry(`write ${absolute}`, () => {
    attempts++;
    fs.mkdirSync(directory, { recursive: true });
    const temporary = path.join(directory, `.${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`);
    let fd;
    try {
      fd = fs.openSync(temporary, 'w');
      try { fs.writeSync(fd, body, 0, body.length, 0); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); fd = undefined; }
      fs.renameSync(temporary, absolute);
    } catch (error) {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* 保留原始写入错误 */ } }
      try { fs.rmSync(temporary, { force: true }); } catch { /* 清理失败不掩盖原始错误 */ }
      throw error;
    }
    const back = readVerified(absolute);
    if (digest(back) !== expected) {
      const error = new Error('read-back SHA-256 mismatch');
      error.code = 'EIO';
      throw error;
    }
    return { bytes: body.length, sha256: expected, attempts };
  }, { attempts: options.attempts, baseMs: options.baseMs });
}

/**
 * 在目录中执行一次临时文件写入、回读、rename 和清理预检。
 * 用途：批量同步法律资源前提前确认目录可写，避免处理到一半才因权限或锁失败。
 * 背景：会创建并删除一个随机临时文件，不改动目录中的既有文件。
 * @param {string} directory 要预检的目录；不存在时递归创建。
 * @returns {{ok:true, directory:string}} 预检成功返回 ok 和绝对目录。
 * @throws 创建、写入、fsync、rename、回读或删除失败时抛出 Error。
 * @example preflightDir('ui/public/legal')。
 */
export function preflightDir(directory) {
  const absolute = path.resolve(directory);
  fs.mkdirSync(absolute, { recursive: true });
  const payload = `preflight-${process.pid}-${Date.now()}\n`;
  const source = path.join(absolute, `.preflight-${crypto.randomBytes(5).toString('hex')}.a`);
  const target = path.join(absolute, `.preflight-${crypto.randomBytes(5).toString('hex')}.b`);
  try {
    writeVerified(source, payload, { attempts: 2, baseMs: 10 });
    fs.renameSync(source, target);
    if (readVerified(target, { encoding: 'utf8' }) !== payload) throw new Error('preflight rename read-back mismatch');
  } finally {
    try { fs.rmSync(source, { force: true }); } catch { /* 预检清理错误由后续目标清理兜底 */ }
    try { fs.rmSync(target, { force: true }); } catch { /* 不覆盖原始异常 */ }
  }
  return { ok: true, directory: absolute };
}
