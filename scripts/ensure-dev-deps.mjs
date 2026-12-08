/**
 * 开发依赖检查与自动安装。
 *
 * 用途：由 run.bat / setup-env.bat 间接调用。检查 ui/package.json 对应的 npm 依赖和
 * Vite、TypeScript、Tauri 命令是否可用；首次运行或锁文件变化时执行 npm install。
 * 该脚本不会删除 node_modules，也不会修改 package.json 或 package-lock.json。
 *
 * 用法：node scripts/ensure-dev-deps.mjs [--root <仓库根目录>] [--force]
 * 退出码：0 表示依赖就绪；1 表示安装或校验失败；2 表示 Node 版本或参数不符合要求。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 脚本所在目录的上一级即默认仓库根目录。 */
const defaultRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 解析命令行参数。
 *
 * @param {string[]} argv process.argv.slice(2)。
 * @returns {{root: string, force: boolean}} 仓库根目录与是否强制安装。
 */
function parseArgs(argv) {
  let root = defaultRoot;
  let force = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root' && argv[i + 1]) {
      root = resolve(argv[++i]);
    } else if (argv[i] === '--force') {
      force = true;
    } else {
      throw new Error(`未知参数：${argv[i]}`);
    }
  }
  return { root, force };
}

const { root, force } = parseArgs(process.argv.slice(2));
const uiDir = join(root, 'ui');
const lockPath = join(uiDir, 'package-lock.json');
const packagePath = join(uiDir, 'package.json');
const stateDir = join(root, '.toolchain', 'state');
const stampPath = join(stateDir, 'ui-npm-deps.json');

if (!existsSync(packagePath)) {
  console.error(`[deps] 找不到前端清单：${packagePath}`);
  process.exit(2);
}

// Vite 8 要求较新的 Node；提前给出明确提示，避免启动时出现难以理解的语法错误。
const major = Number(process.versions.node.split('.')[0]);
const minor = Number(process.versions.node.split('.')[1]);
if (major < 22 && !(major === 20 && minor >= 19)) {
  console.error(`[deps] 当前 Node ${process.versions.node} 过低，请使用 Node 20.19+ 或 22.12+。`);
  process.exit(2);
}

/**
 * 执行 npm 命令。优先使用当前 node 自带的 npm-cli.js，避免 PATH 中旧 npm 干扰。
 *
 * @param {string[]} args 传给 npm 的参数。
 * @returns {number} 子进程退出码。
 */
function runNpm(args) {
  const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const result = existsSync(npmCli)
    ? spawnSync(process.execPath, [npmCli, ...args], { cwd: uiDir, stdio: 'inherit', env: process.env })
    : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
        cwd: uiDir,
        stdio: 'inherit',
        shell: process.platform === 'win32',
        env: process.env,
      });
  if (result.error) {
    console.error(`[deps] 无法启动 npm：${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

/**
 * 计算依赖清单指纹，只有 package.json 或锁文件改变时才需要重新安装。
 *
 * @returns {string} SHA-256 十六进制摘要。
 */
function dependencyFingerprint() {
  const hash = createHash('sha256');
  for (const file of [packagePath, lockPath]) {
    if (existsSync(file)) hash.update(readFileSync(file));
  }
  return hash.digest('hex');
}

/**
 * 检查本地命令 shim 是否存在。
 *
 * @param {string} name 不带扩展名的命令名。
 * @returns {boolean} 存在返回 true。
 */
function hasBin(name) {
  const suffix = process.platform === 'win32' ? '.cmd' : '';
  return existsSync(join(uiDir, 'node_modules', '.bin', `${name}${suffix}`));
}

const fingerprint = dependencyFingerprint();
let previous = null;
try { previous = JSON.parse(readFileSync(stampPath, 'utf8')); } catch { /* 首次运行或状态文件损坏均视为需要检查。 */ }
const binsReady = hasBin('vite') && hasBin('tsc') && hasBin('tauri');
const upToDate = !force && previous?.fingerprint === fingerprint && binsReady && existsSync(join(uiDir, 'node_modules'));

if (upToDate) {
  console.log('[deps] npm dependencies are ready.');
  process.exit(0);
}

console.log('[deps] Installing ui dependencies from package-lock.json with npm ci...');
const code = runNpm(['ci', '--no-audit', '--no-fund']);
if (code !== 0) {
  console.error(`[deps] npm install failed with exit code ${code}.`);
  process.exit(1);
}
if (!hasBin('vite') || !hasBin('tsc') || !hasBin('tauri')) {
  console.error('[deps] npm install finished, but vite/tsc/tauri command shims are missing.');
  process.exit(1);
}
mkdirSync(stateDir, { recursive: true });
writeFileSync(stampPath, JSON.stringify({ fingerprint, node: process.versions.node, updatedAt: new Date().toISOString() }, null, 2));
console.log('[deps] npm dependencies are ready.');
