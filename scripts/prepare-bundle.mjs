// Prepares what the installer ships besides the app (run by `tauri build --config src-tauri/tauri.bundle.json`):
// - bspice.exe (the CLI / MCP server) built in release and copied to src-tauri/binaries/bspice-<target triple>.exe,
//   which Tauri's externalBin installs next to betterspice.exe as bspice.exe;
// - checks that ngspice (vendor/ngspice/bin/ngspice.dll, scripts/fetch-ngspice.ps1) is there, since the bundle copies
//   that folder to <install>/vendor/ngspice/bin, where bs-ngspice finds it next to the exe.
// Stops the build with the reason when either is missing: an installer without them used to be built silently.
import { existsSync, mkdirSync, copyFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fail = m => { console.error(`[prepare-bundle] ${m}`); process.exit(1); };

// 安装包必须携带与 About/Web 相同的本地法律文本。这里按当前宿主目标重新生成 Rust 依赖汇总，
// 同时校验固定文本和模型许可台账；只做只读校验时可单独运行 third-party-notices.mjs --check。
const notices = spawnSync(process.execPath, [join(root, 'tools', 'model-index', 'third-party-notices.mjs')], { cwd: root, stdio: 'inherit' });
if (notices.status !== 0) fail('local licence notices could not be generated or validated; see the message above and review the listed gaps.');

const dll = join(root, 'vendor', 'ngspice', 'bin', process.platform === 'win32' ? 'ngspice.dll' : process.platform === 'darwin' ? 'libngspice.dylib' : 'libngspice.so');
if (!existsSync(dll)) fail(`ngspice is missing (${dll}). Run scripts/fetch-ngspice.ps1 first; the installer bundles that folder.`);

const triple = (() => {
  const r = spawnSync('rustc', ['-vV'], { encoding: 'utf8' });
  const m = /host:\s*(\S+)/.exec(r.stdout || '');
  if (!m) fail(`cannot read the target triple from rustc -vV: ${r.stderr || r.error}`);
  return m[1];
})();
console.log('[prepare-bundle] building bspice (release)...');
const b = spawnSync('cargo', ['build', '--release', '-p', 'bs-cli'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
if (b.status !== 0) fail('cargo build -p bs-cli --release failed (see above).');
const target = process.env.CARGO_TARGET_DIR || join(root, 'target');
const exe = join(target, 'release', process.platform === 'win32' ? 'bspice.exe' : 'bspice');
if (!existsSync(exe)) fail(`built bspice not found at ${exe}`);
const out = join(root, 'src-tauri', 'binaries');
mkdirSync(out, { recursive: true });
const dest = join(out, `bspice-${triple}${process.platform === 'win32' ? '.exe' : ''}`);
copyFileSync(exe, dest);
console.log(`[prepare-bundle] ${dest} (${(statSync(dest).size / 1048576).toFixed(1)} MB), ngspice ${dll}`);
