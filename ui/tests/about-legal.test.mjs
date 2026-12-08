// About 法律声明、本地 notices、模型统计与 vref 历史记录的回归测试。
// 运行：node --test ui/tests/about-legal.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ui = path.resolve(here, '..');
const root = path.resolve(ui, '..');
// 使用独立临时目录打包真实组件，避免与正在运行的 Vite dev server 共享 .vite-temp 配置。
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-about-legal-'));
const entry = path.join(out, 'entry.tsx');
fs.writeFileSync(entry, [
  `export * as Legal from '${path.join(ui, 'src/shell/LegalNotices.tsx').replace(/\\/g, '/')}';`,
].join('\n'));
const { build } = await import('vite');
await build({
  configFile: false, root: ui, logLevel: 'silent', publicDir: false, cacheDir: path.join(out, '.vite'),
  resolve: { alias: [{ find: '@', replacement: path.join(ui, 'src') }] },
  ssr: { noExternal: true },
  esbuild: { jsx: 'automatic', jsxImportSource: 'preact' },
  build: { ssr: entry, outDir: path.join(out, 'dist'), emptyOutDir: true, minify: false, rollupOptions: { output: { format: 'es', entryFileNames: '[name].mjs' } } },
});
const modules = await import(pathToFileURL(path.join(out, 'dist', 'entry.mjs')).href);
const load = async file => {
  if (file.includes('LegalNotices')) return modules.Legal;
  throw new Error(`unexpected test module: ${file}`);
};

/**
 * 把 Preact VNode 树转换为可检索的纯文本和元素列表。
 * 用途：不引入 jsdom 或 preact-render-to-string，也能测试真实 About 组件输出。
 * 参数：node 为 VNode、字符串、数字、数组、null 或 signal 计算后的 children。
 * 返回值：{ text, elements }；elements 含 type、props 和 children 文本。
 * 异常：忽略无法识别的函数子节点；测试只渲染同步函数组件。
 * 示例：flatten(<p data-x>hello</p>).text === 'hello'。
 */
function flatten(node) {
  const elements = [];
  const texts = [];
  const walk = value => {
    if (value === null || value === undefined || value === false || value === true) return;
    if (typeof value === 'string' || typeof value === 'number') { texts.push(String(value)); return; }
    if (Array.isArray(value)) { for (const child of value) walk(child); return; }
    if (typeof value === 'function') { walk(value({})); return; }
    if (value && typeof value === 'object') {
      if (Array.isArray(value.props?.children)) for (const child of value.props.children) walk(child);
      else walk(value.props?.children);
      if (typeof value.type === 'function') {
        const rendered = value.type({ ...value.props, children: value.props?.children });
        walk(rendered);
      } else if (typeof value.type === 'string') elements.push({ type: value.type, props: value.props || {} });
    }
  };
  walk(node);
  return { text: texts.join(' ').replace(/\s+/g, ' ').trim(), elements };
}

/**
 * 在元素列表中按属性选择器查找第一个元素。
 * 用途：模拟现有 E2E 的 `[data-about-notices]` 选择器，同时支持其他 data-* 标记。
 * 参数：elements 为 flatten 的结果；attribute 为属性名；value 可选精确值。
 * 返回值：匹配的 props，找不到时返回 undefined。
 * 异常：无。
 * 示例：byData(elements, 'about-notices')?.href。
 */
function byData(elements, attribute, value) {
  return elements.map(e => e.props).find(p => p[`data-${attribute}`] !== undefined && (value === undefined || p[`data-${attribute}`] === value));
}

test.after(() => { fs.rmSync(out, { recursive: true, force: true }); });

test('desktop and web About both show the exact attribution, licence terms, warranty and local entries', async () => {
  const { AboutLegalLinks, ATTRIBUTION, PRIMARY_LICENSE_PATH } = await load('/src/shell/LegalNotices.tsx');
  for (const web of [false, true]) {
    const view = flatten(AboutLegalLinks({ web }));
    assert.ok(view.text.includes(ATTRIBUTION), `attribution missing for web=${web}`);
    assert.ok(view.text.includes('GNU AGPL v3') || view.text.includes('AGPL v3'));
    assert.ok(view.text.includes('Commons Clause'));
    assert.ok(view.text.includes('Section 7'));
    assert.match(view.text, /No warranty/i);
    const attribution = byData(view.elements, 'about-attribution');
    assert.equal(attribution.children, ATTRIBUTION);
    const license = byData(view.elements, 'about-license');
    assert.ok(license.href.includes(PRIMARY_LICENSE_PATH));
    const notices = byData(view.elements, 'about-notices');
    assert.ok(notices, 'existing data-about-notices selector must remain');
    assert.equal(notices.href, web ? '/notices.html' : '/legal/manifest.json');
    assert.equal(notices.target, web ? '_blank' : undefined);
    assert.ok(byData(view.elements, 'about-ngspice'));
  }
});

test('HelpDialogs and the Help command retain the existing notices selector and desktop entry', () => {
  const helpSource = fs.readFileSync(path.join(ui, 'src/shell/HelpDialogs.tsx'), 'utf8');
  const commandSource = fs.readFileSync(path.join(ui, 'src/shell/coreCommands.ts'), 'utf8');
  assert.match(helpSource, /aria-label=\{tr\('About BetterSPICE'\)\}/);
  assert.match(helpSource, /<AboutLegalLinks \/>/);
  assert.match(helpSource, /<LegalPanel \/>/);
  assert.match(commandSource, /id: 'help\.notices'[\s\S]*menuPath: 'Help\/Licences and notices'[\s\S]*run: openNoticesCommand/);
  assert.ok(!commandSource.includes("...(IS_WEB_APP ? [{ id: 'help.notices'"), 'desktop must no longer be excluded from the notices command');
});

test('the local manifest contains real texts and explicit dependency gaps, not a fabricated audit', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ui/public/legal/manifest.json'), 'utf8'));
  assert.equal(manifest.attribution, 'Based on BetterSPICE, https://github.com/arwidcool/BetterSPICE');
  for (const id of ['betterspice', 'pxfm-fma-bsd', 'pxfm-fma-apache', 'ngspice', 'barlow', 'jetbrains-mono']) {
    const file = manifest.files.find(f => f.id === id);
    assert.ok(file, `missing ${id}`);
    const text = fs.readFileSync(path.join(root, 'ui/public/legal', file.path), 'utf8');
    assert.ok(text.length > 100);
  }
  const main = fs.readFileSync(path.join(root, 'ui/public/legal/BetterSPICE-LICENSE.txt'), 'utf8');
  assert.ok(main.includes('Commons Clause'));
  assert.ok(main.includes('Additional terms under section 7'));
  assert.ok(main.includes('THERE IS NO WARRANTY FOR THE PROGRAM'));
  assert.ok(fs.existsSync(path.join(root, 'ui/public/legal/RUST-CRATES.txt')));
  assert.ok(manifest.rust.packages.length > 0);
  assert.equal(manifest.gaps.length, manifest.rust.missingFiles.length);
  assert.ok(manifest.gaps.every(gap => !/license-audit\.md/.test(gap)), 'gaps must name real packages, not an invented audit report');
});

test('catalog statistics snapshot matches the current 160784 / 109562 / 583 values and retains unknown sources', () => {
  const stats = JSON.parse(fs.readFileSync(path.join(root, 'library/licenses/catalog-stats.json'), 'utf8'));
  assert.equal(stats.catalog.total, 160784);
  assert.equal(stats.catalog.descriptionNonEmpty, 109562);
  assert.equal(stats.builtinParts.files.length, 38);
  assert.equal(stats.builtinParts.uiLoaded, 23);
  assert.equal(stats.builtinParts.catalogPlusUiLoaded, 160807);
  assert.equal(stats.sources.ledgerSources, 102);
  assert.deepEqual(stats.sources.sourceCounts, { unknown: 71, 'not-allowed': 22, allowed: 9 });
  assert.deepEqual(stats.sources.missingLedgerSources, []);
  assert.equal(stats.web.kept, 583);
  assert.equal(stats.web.excluded, 160201);
  assert.equal(stats.web.allowedByPath, 583);
  assert.equal(stats.web.allowedPathDropped.length, 15);
  assert.equal(stats.web.encryptedAfterPath, 0);
  assert.deepEqual(stats.web.unknownSources, []);
  assert.equal(stats.retiredHistory.historicalBrokenRetired, 10952);
  assert.equal(stats.catalog.statusCounts.b, 66);
  assert.equal(stats.catalog.statusCounts.p, 2938);
  assert.ok(Object.values(stats.consistency).every(Boolean));
});

test('vref failure/partial measurement remains unchanged and dates are not presented as a fresh whole-suite run', () => {
  const status = JSON.parse(fs.readFileSync(path.join(root, 'verification/status.json'), 'utf8'));
  const vref = status.find(s => s.device === 'vref');
  assert.equal(vref.circuits, 2);
  assert.equal(vref.analyses, 2);
  assert.equal(vref.analyses_pass, 1);
  assert.equal(vref.date, '2026-10-18 12:15 UTC');
  assert.match(vref.approx_note, /1 \/ 2 fixtures measured/);
  const doc = fs.readFileSync(path.join(root, 'docs/VERIFICATION.md'), 'utf8');
  assert.match(doc, /57\*\* are dated \*\*2026-10-18/);
  assert.match(doc, /2\*\* \(`isrc` and `vsrc`\)/);
  assert.match(doc, /10,952/);
});
