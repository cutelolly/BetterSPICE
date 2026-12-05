#!/usr/bin/env node
// 生成并校验 BetterSPICE 桌面/ Web 共用的法律资源。
// 用途：校验主许可、Commons Clause、额外 Section 7、无保证声明入口、pxfm-fma、ngspice、
// 字体和前端 runtime 许可；从 Cargo 锁定依赖生成 RUST-CRATES.txt，并同步模型许可台账。
// 背景：旧 notices.html 明确写着“完整第三方清单计划中”。本脚本只复制真实存在的文本，
// 对缺少许可文件的 crate 在 manifest 与汇总文本中列缺口，不虚构 license-audit.md。
// 用法：
//   node tools/model-index/third-party-notices.mjs
//   node tools/model-index/third-party-notices.mjs --check
//   node tools/model-index/third-party-notices.mjs --target x86_64-pc-windows-msvc
//   node tools/model-index/third-party-notices.mjs --cargo-metadata <metadata.json>
// 参数：--check 只读比较，不写任何文件；--skip-rust 仅用于无 Cargo 的固定文本检查；
//       --target 传给 cargo metadata --filter-platform；--cargo-metadata 复用已有 JSON。
// 返回值：成功 0；参数、读取、Cargo、文本不一致或必需文件缺失时为 1。
// 异常：main 捕获所有异常并输出到 stderr，不把缺失文本写成空字符串。
// 示例：node tools/model-index/third-party-notices.mjs --check；退出 0 表示已提交资源最新。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readVerified, writeVerified, preflightDir } from './verified-io.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const publicLegal = path.join(root, 'ui', 'public', 'legal');
const resourceLegal = path.join(root, 'src-tauri', 'resources', 'notices');
const modelSource = path.join(root, 'library', 'licenses');
const modelDestination = path.join(publicLegal, 'model-licenses');
const manifestName = 'manifest.json';
const rustNoticeName = 'RUST-CRATES.txt';

/** 随应用发布的固定文本。localSource 存在时生成阶段同步；ngspice 是已核对的上游快照。 */
const FIXED_TEXTS = [
  { id: 'betterspice', file: 'BetterSPICE-LICENSE.txt', localSource: 'LICENSE', name: 'BetterSPICE', licence: 'AGPL-3.0 + Commons Clause v1.0 + additional section 7 terms' },
  { id: 'pxfm-fma-bsd', file: 'pxfm-fma-LICENSE.md', localSource: 'crates/pxfm-fma/LICENSE.md', name: 'pxfm-fma 0.1.30 (BSD-3-Clause option)', licence: 'BSD-3-Clause' },
  { id: 'pxfm-fma-apache', file: 'pxfm-fma-LICENSE-APACHE.md', localSource: 'crates/pxfm-fma/LICENSE-APACHE.md', name: 'pxfm-fma 0.1.30 (Apache-2.0 option)', licence: 'Apache-2.0' },
  { id: 'ngspice', file: 'ngspice-COPYING.txt', source: 'https://raw.githubusercontent.com/imr/ngspice/ngspice-47/COPYING', name: 'ngspice 47', licence: 'Modified BSD and other terms listed in COPYING' },
  { id: 'barlow', file: 'Barlow-OFL.txt', localSource: 'ui/public/fonts/LICENSE-Barlow.txt', name: 'Barlow', licence: 'SIL Open Font License 1.1' },
  { id: 'jetbrains-mono', file: 'JetBrainsMono-OFL.txt', localSource: 'ui/public/fonts/LICENSE-JetBrainsMono.txt', name: 'JetBrains Mono', licence: 'SIL Open Font License 1.1' },
  { id: 'preact', file: 'preact-LICENSE.txt', localSource: 'ui/node_modules/preact/LICENSE', name: 'Preact', licence: 'MIT' },
  { id: 'preact-signals', file: 'preact-signals-LICENSE.txt', localSource: 'ui/node_modules/@preact/signals/LICENSE', name: '@preact/signals', licence: 'MIT' },
  { id: 'tauri-js-mit', file: 'tauri-js-LICENSE-MIT.txt', localSource: 'ui/node_modules/@tauri-apps/api/LICENSE-MIT', name: '@tauri-apps/api (MIT option)', licence: 'MIT' },
  { id: 'tauri-js-apache', file: 'tauri-js-LICENSE-APACHE.txt', localSource: 'ui/node_modules/@tauri-apps/api/LICENSE-APACHE-2.0', name: '@tauri-apps/api (Apache-2.0 option)', licence: 'Apache-2.0' },
];

/**
 * 稳定字符串排序，避免不同系统 locale 导致 manifest 顺序变化。
 * 用途：比较依赖名、版本和相对路径。
 * 参数：a、b 为任意可转字符串值。
 * @param {unknown} a 第一个值。
 * @param {unknown} b 第二个值。
 * 返回值：-1、0 或 1。
 * 异常：无。
 * 示例：compareStrings('a', 'b') === -1。
 */
function compareStrings(a, b) {
  const x = String(a), y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * 计算字节串的 SHA-256。
 * 用途：在 manifest 中记录文本和模型许可台账的可复现摘要。
 * 参数：bytes 为 Buffer 或字符串。
 * @param {string|Buffer} bytes 待摘要内容。
 * 返回值：十六进制摘要字符串。
 * 异常：无。
 * 示例：sha256('abc') 返回已知的 64 位十六进制值。
 */
function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/**
 * 解析命令行参数。
 * 用途：区分生成、只读校验、目标平台和复用 Cargo 元数据四种模式。
 * 参数：argv 为 process.argv.slice(2)。
 * @param {string[]} argv 命令行参数。
 * 返回值：{ check, skipRust, target?, cargoMetadata? }。
 * 异常：未知参数或选项缺值时抛出 Error。
 * 示例：parseArgs(['--check']) 返回 check=true、skipRust=false。
 */
function parseArgs(argv) {
  const options = { check: false, skipRust: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check') options.check = true;
    else if (arg === '--skip-rust') options.skipRust = true;
    else if (arg === '--target' || arg === '--cargo-metadata') {
      const value = argv[++i];
      if (!value) throw new Error(`${arg} needs a value`);
      if (arg === '--target') options.target = value;
      else options.cargoMetadata = path.resolve(value);
    } else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

/**
 * 定位 cargo/rustc 可执行文件。
 * 用途：兼容 cargo 不在 PATH 的 Windows 构建环境。
 * 参数：tool 为 'cargo' 或 'rustc'。
 * @param {'cargo'|'rustc'} tool 工具名。
 * 返回值：候选路径数组，按优先级排列。
 * 异常：无；文件是否存在由 spawnSync 结果判断。
 * 示例：cargoCandidates('cargo') 包含 %USERPROFILE%\.cargo\bin\cargo.exe。
 */
function cargoCandidates(tool) {
  const exe = process.platform === 'win32' ? `${tool}.exe` : tool;
  const home = process.env.USERPROFILE || process.env.HOME || '';
  return [process.env.CARGO, tool, home ? path.join(home, '.cargo', 'bin', exe) : ''].filter(Boolean);
}

/**
 * 读取 Cargo 元数据并尽量限定当前安装目标。
 * 用途：获得锁文件对应的依赖、SPDX、仓库地址和本地 crate 包目录，不修改 Cargo.lock。
 * 背景：默认调用 --locked --all-features --filter-platform <host>；提供 metadata JSON 时
 * 直接复用，其平台过滤范围由生成该文件的命令负责。
 * 参数：metadataFile 可选 JSON 路径；target 可选目标三元组。
 * @param {string|undefined} metadataFile 已有 Cargo metadata JSON。
 * @param {string|undefined} target 目标平台三元组。
 * 返回值：{ metadata, target }；target 为实际使用的过滤目标，未知时为 null。
 * 异常：Cargo 全部候选命令失败或 JSON 无效时抛出 Error。
 * 示例：loadMetadata(null, 'x86_64-pc-windows-msvc') 只展开 Windows 目标依赖边。
 */
function loadMetadata(metadataFile, target) {
  if (metadataFile) return { metadata: JSON.parse(fs.readFileSync(metadataFile, 'utf8').replace(/^\uFEFF/, '')), target: target || null };
  let triple = target || process.env.TARGET || null;
  if (!triple) {
    for (const rustc of cargoCandidates('rustc')) {
      const result = spawnSync(rustc, ['-vV'], { encoding: 'utf8' });
      triple = /host:\s*(\S+)/.exec(result.stdout || '')?.[1] || null;
      if (triple) break;
    }
  }
  const args = ['metadata', '--format-version', '1', '--locked', '--all-features'];
  if (triple) args.push('--filter-platform', triple);
  let last = null;
  for (const cargo of cargoCandidates('cargo')) {
    const result = spawnSync(cargo, args, { cwd: root, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
    if (result.status === 0) return { metadata: JSON.parse(result.stdout.replace(/^\uFEFF/, '')), target: triple };
    last = result.error?.message || result.stderr || `cargo exited ${result.status}`;
  }
  throw new Error(`cargo metadata failed: ${last}`);
}

/**
 * 计算 src-tauri 桌面二进制的 normal/build 依赖闭包。
 * 用途：排除 dev-dependencies 和 workspace 中未进入桌面程序的工具包。
 * 背景：正常元数据已按目标过滤；若输入是未过滤 JSON，这里会保守遍历全部 resolve 边。
 * 参数：metadata 为 cargo metadata 对象。
 * @param {object} metadata Cargo 元数据。
 * 返回值：去重后的 package 对象数组。
 * 异常：找不到 betterspice 根包时抛出 Error。
 * 示例：dependencyClosure(metadata) 包含 betterspice、bs-cli、tauri，但不含 bs-verify 的 dev 测试依赖。
 */
function dependencyClosure(metadata) {
  const rootId = metadata.resolve?.root || metadata.packages.find(p => p.name === 'betterspice' && p.manifest_path.replace(/\\/g, '/').endsWith('/src-tauri/Cargo.toml'))?.id;
  if (!rootId) throw new Error('cannot find the betterspice src-tauri package');
  const nodes = new Map((metadata.resolve?.nodes || []).map(n => [n.id, n]));
  const seen = new Set();
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const dependency of nodes.get(id)?.deps || []) {
      if ((dependency.dep_kinds || []).some(k => k.kind === null || k.kind === 'build')) stack.push(dependency.pkg);
    }
  }
  return metadata.packages.filter(p => seen.has(p.id));
}

/**
 * 查找 crate 包根目录中的许可文件。
 * 用途：收集 LICENSE、LICENCE、COPYING 及其 MIT/APACHE 变体的真实原文。
 * 参数：packageDir 为 Cargo.toml 所在目录。
 * @param {string} packageDir crate 包根目录。
 * 返回值：排序后的绝对文件路径数组；不可读或没有文件时为空数组。
 * 异常：目录读取失败被视为“没有找到”，由上层记录为文本缺口。
 * 示例：licenseFiles(dir) 可返回 LICENSE-APACHE 与 LICENSE-MIT。
 */
function licenseFiles(packageDir) {
  try {
    return fs.readdirSync(packageDir, { withFileTypes: true })
      .filter(e => e.isFile() && /^(LICENSE|LICENCE|COPYING)(?:[-._][\w.-]+)?$/i.test(e.name))
      .map(e => path.join(packageDir, e.name))
      .sort(compareStrings);
  } catch { return []; }
}

/**
 * 生成 Rust 依赖许可汇总文本及结构化索引。
 * 用途：把每个实际依赖的 SPDX/来源/仓库和许可原文放进单一离线文本，标出缺失原文的包。
 * 背景：Cargo 的 license 字段只是声明，不能替代许可文本；workspace 包统一使用主 LICENSE。
 * 参数：packages 为依赖闭包；target 为目标三元组或 null；write 为 true 时写入 destination。
 * @param {Array<object>} packages 依赖包闭包。
 * @param {string|null} target 目标平台三元组。
 * @param {boolean} write 是否写入 RUST-CRATES.txt。
 * 返回值：{ rust, text }，rust 是 manifest 字段，text 供 --check 与现有文件逐字比较。
 * 异常：已找到的许可文件读取失败时抛出 Error，避免静默漏文。
 * 示例：generateRustNotices(pkgs, 'x86_64-pc-windows-msvc', false) 不写文件。
 */
function generateRustNotices(packages, target, write) {
  const entries = [];
  const missingFiles = [];
  let text = 'BetterSPICE desktop Rust dependency notices\n';
  text += `Target selection: ${target || 'metadata supplied without an explicit target filter'}\n`;
  text += 'Scope: locked normal/build dependency closure; dev-dependencies excluded. An SPDX expression is not a copy of the licence text.\n';
  text += 'Packages without a detected licence file are listed under "Licence text gaps".\n\n';
  for (const p of [...packages].sort((a, b) => compareStrings(a.name, b.name) || compareStrings(a.version, b.version))) {
    const workspace = !p.source;
    const files = workspace ? [] : licenseFiles(path.dirname(p.manifest_path));
    const names = files.map(f => path.basename(f));
    const missing = !workspace && files.length === 0;
    if (missing) missingFiles.push({ name: p.name, version: p.version, licence: p.license || null, repository: p.repository || null });
    entries.push({ name: p.name, version: p.version, licence: p.license || null, source: p.source || 'workspace', repository: p.repository || null, licenseFiles: names, licenseFileMissing: missing });
    text += `================================================================================\n${p.name} ${p.version}\nLicence (Cargo metadata): ${p.license || 'not specified'}\nSource: ${p.source || 'workspace'}\n`;
    if (p.repository) text += `Repository: ${p.repository}\n`;
    if (workspace) text += 'Licence text: BetterSPICE-LICENSE.txt in this directory (workspace component).\n';
    else if (files.length) text += `Licence texts: ${names.join(', ')}\n`;
    else text += 'Licence text: GAP - no LICENSE/COPYING/LICENCE file was present in the local crate package.\n';
    for (const file of files) {
      const body = readVerified(file, { encoding: 'utf8' });
      text += `\n--- ${path.basename(file)} ---\n${body}\n`;
      if (!body.endsWith('\n')) text += '\n';
    }
    text += '\n';
  }
  if (missingFiles.length) {
    text += '\n================================================================================\nLICENCE TEXT GAPS\n';
    for (const p of missingFiles) text += `${p.name} ${p.version} - ${p.licence || 'no SPDX field'}${p.repository ? ` - ${p.repository}` : ''}\n`;
  }
  const rustPath = path.join(publicLegal, rustNoticeName);
  if (write && (!fs.existsSync(rustPath) || readVerified(rustPath, { encoding: 'utf8' }) !== text)) writeVerified(rustPath, text);
  const rust = {
    target: target || null,
    scope: 'locked normal/build dependency closure; dev-dependencies excluded; target filtering depends on cargo metadata',
    packages: entries,
    missingFiles,
    registryPackages: entries.filter(p => p.source !== 'workspace').length,
    licenseTextCount: entries.reduce((n, p) => n + p.licenseFiles.length, 0),
    notice: rustNoticeName,
    noticeSha256: sha256(text),
  };
  return { rust, text };
}

/**
 * 递归列出目录中的文件及摘要。
 * 用途：比较模型许可台账和 Tauri 资源副本，避免漏复制或残留旧版本。
 * 参数：dir 为要扫描的绝对目录；base 为递归内部使用的相对前缀。
 * @param {string} dir 当前扫描目录。
 * @param {string} [base] 递归相对前缀。
 * 返回值：Map<相对路径, sha256>，路径统一使用 /。
 * 异常：目录不可读时抛出 Error。
 * 示例：treeHashes('library/licenses') 返回 sources.json 等文件的摘要。
 */
function treeHashes(dir, base = '') {
  const result = new Map();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => compareStrings(a.name, b.name))) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) for (const [k, v] of treeHashes(absolute, rel)) result.set(k, v);
    else if (entry.isFile()) result.set(rel, sha256(fs.readFileSync(absolute)));
  }
  return result;
}

/**
 * 同步或逐文件比较两棵目录树。
 * 用途：生成时更新模型许可台账与安装资源；--check 时只读验证完全一致。
 * 参数：source、destination 为绝对目录；write 为 true 时仅复制变化文件并删除目标中多余文件。
 * @param {string} source 源目录。
 * @param {string} destination 目标目录。
 * @param {boolean} write 是否实际同步；false 时只读比较。
 * 返回值：{ files, bytes, treeSha256 }；treeSha256 是“相对路径+文件哈希”列表的总摘要。
 * 异常：check 发现缺失、多余或内容不同，或复制失败时抛出带相对路径的 Error。
 * 示例：syncTree(modelSource, modelDestination, false) 在校验模式不会创建目标目录。
 */
function syncTree(source, destination, write) {
  const expected = treeHashes(source);
  if (write) {
    preflightDir(destination);
    const actual = treeHashes(destination);
    for (const rel of actual.keys()) if (!expected.has(rel)) fs.rmSync(path.join(destination, ...rel.split('/')), { force: true });
    for (const [rel, hash] of expected) {
      const from = path.join(source, ...rel.split('/'));
      const to = path.join(destination, ...rel.split('/'));
      if (actual.get(rel) !== hash) writeVerified(to, readVerified(from));
    }
    // 所有变化文件写完后重新扫描目标，确保整棵目录树与源一致，而不是只相信 copy 的返回码。
    const verified = treeHashes(destination);
    for (const [rel, hash] of expected) if (verified.get(rel) !== hash) throw new Error(`post-write hash mismatch: ${rel}`);
    for (const rel of verified.keys()) if (!expected.has(rel)) throw new Error(`post-write extra file: ${rel}`);
  } else if (fs.existsSync(destination)) {
    const actual = treeHashes(destination);
    for (const [rel, hash] of expected) {
      if (actual.get(rel) !== hash) throw new Error(`directory copy is stale or missing: ${rel} (${destination})`);
    }
    for (const rel of actual.keys()) if (!expected.has(rel)) throw new Error(`stale extra file in directory copy: ${rel} (${destination})`);
  } else throw new Error(`directory copy is missing: ${destination}`);
  const canonical = [...expected.entries()].sort((a, b) => compareStrings(a[0], b[0])).map(([rel, hash]) => `${rel}\0${hash}\n`).join('');
  return { files: expected.size, bytes: [...expected.keys()].reduce((n, rel) => n + fs.statSync(path.join(source, ...rel.split('/'))).size, 0), treeSha256: sha256(canonical) };
}

/**
 * 校验/同步固定法律文本并构造完整 manifest。
 * 用途：给 About 和 Web 构建提供署名、摘要、入口和真实缺口；保证主 LICENSE 更新后副本不会过期。
 * 参数：options 为 parseArgs 的结果。
 * @param {ReturnType<typeof parseArgs>} options 生成/校验选项。
 * 返回值：{ manifest, rustText }；rustText 仅供校验 RUST-CRATES.txt，不写入 JSON。
 * 异常：必需文本为空、本地来源不一致、Cargo 失败或目录同步失败时抛出 Error。
 * 示例：buildNotices({ check: true }) 不修改 ui/public 或 src-tauri/resources。
 */
function buildNotices(options) {
  const write = !options.check;
  if (write) preflightDir(publicLegal);
  const files = [];
  for (const item of FIXED_TEXTS) {
    const destination = path.join(publicLegal, item.file);
    const source = item.localSource ? path.join(root, item.localSource) : null;
    const sourceExists = source && fs.existsSync(source);
    if (source && sourceExists) {
      const sourceBytes = fs.readFileSync(source);
      const same = fs.existsSync(destination) && fs.readFileSync(destination).equals(sourceBytes);
      if (options.check) {
        if (!same) throw new Error(`legal text is stale: ${item.file}; rerun third-party-notices.mjs`);
      } else if (!same) {
        // 内容相同则不覆盖：开发服务器可能正在读取 public 资源，避免无意义的写锁竞争。
        writeVerified(destination, sourceBytes);
      }
    } else if (source) throw new Error(`required source legal text is missing: ${source}`);
    if (!fs.existsSync(destination) || fs.statSync(destination).size === 0) throw new Error(`required legal text missing or empty: ${destination}`);
    const bytes = readVerified(destination);
    files.push({ ...item, path: item.file, bytes: bytes.length, sha256: sha256(bytes), sourceAvailable: !!sourceExists });
  }
  let rustText = null;
  let rust = { target: null, scope: 'skipped', packages: [], missingFiles: [], registryPackages: 0, licenseTextCount: 0, notice: rustNoticeName, noticeSha256: null };
  if (!options.skipRust) {
    const { metadata, target } = loadMetadata(options.cargoMetadata, options.target);
    const generated = generateRustNotices(dependencyClosure(metadata), target, write);
    rust = generated.rust;
    rustText = generated.text;
    if (options.check) {
      const current = path.join(publicLegal, rustNoticeName);
      if (!fs.existsSync(current) || readVerified(current, { encoding: 'utf8' }) !== rustText) throw new Error(`${rustNoticeName} is stale; rerun third-party-notices.mjs`);
    }
  }
  const modelLedger = { path: 'model-licenses', source: 'library/licenses', ...syncTree(modelSource, modelDestination, write) };
  const manifest = {
    schema: 1,
    attribution: 'Based on BetterSPICE, https://github.com/arwidcool/BetterSPICE',
    licenseSummary: 'AGPL-3.0 with Commons Clause License Condition v1.0 and additional section 7 terms; see BetterSPICE-LICENSE.txt. No warranty is provided to the extent permitted by law.',
    files,
    modelLedger,
    rust,
    gaps: rust.missingFiles.map(p => `${p.name} ${p.version}: no licence text file in local crate package (SPDX: ${p.licence || 'none'})`),
  };
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  if (options.check) {
    const current = path.join(publicLegal, manifestName);
    if (!fs.existsSync(current) || readVerified(current, { encoding: 'utf8' }) !== manifestText) throw new Error(`${manifestName} is stale; rerun third-party-notices.mjs`);
    syncTree(publicLegal, resourceLegal, false);
  } else {
    const manifestPath = path.join(publicLegal, manifestName);
    if (!fs.existsSync(manifestPath) || readVerified(manifestPath, { encoding: 'utf8' }) !== manifestText) writeVerified(manifestPath, manifestText);
    syncTree(publicLegal, resourceLegal, true);
  }
  return { manifest, rustText };
}

/**
 * 命令行入口。
 * 用途：执行生成/校验并输出包数与真实缺口数，给打包脚本提供退出码。
 * 参数：argv 为命令行参数数组。
 * @param {string[]} argv 命令行参数。
 * 返回值：0 成功；1 任何失败。
 * 异常：捕获所有异常并输出 `[third-party-notices] ...`。
 * 示例：main(['--check'])；不要在测试中依赖进程退出，可直接以子进程运行脚本。
 */
function main(argv) {
  try {
    const options = parseArgs(argv);
    const { manifest } = buildNotices(options);
    console.log(`[third-party-notices] fixed=${manifest.files.length} rustPackages=${manifest.rust.packages.length} gaps=${manifest.gaps.length} modelFiles=${manifest.modelLedger.files}`);
    return 0;
  } catch (error) {
    console.error(`[third-party-notices] ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
