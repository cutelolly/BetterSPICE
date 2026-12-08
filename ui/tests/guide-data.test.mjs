// The guide's text handling (ui/src/guide/data.ts): section ids from "chapter#title" names, the search over the manual's
// sections, entities in plain text. Run: node --test ui/tests/guide-data.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const vite = await createServer({ root: path.join(here, '..'), appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
after(() => vite.close());
const D = await vite.ssrLoadModule('/src/guide/data.ts');
const raw = JSON.parse(readFileSync(path.join(here, '../public/guide/guide.json'), 'utf8'));
// the library the way loadGuide builds it
const byKey = new Map(raw.units.map(u => [u.key, u]));
const unitOfId = new Map();
for (const u of raw.units) { unitOfId.set(u.key, u); for (const m of u.html.matchAll(/\sid="([^"]+)"/g)) if (!unitOfId.has(m[1])) unitOfId.set(m[1], u); }
const lib = { ...raw, language: 'en', byKey, unitOfId };

test('"chapter#title" names resolve to the section, case does not matter, an unknown title falls back to the chapter', () => {
  const id = D.resolveId(lib, 'dev-passive#Resistor');
  assert.match(id, /^s\d+-\d+$/);
  assert.equal(unitOfId.get(id).key, 'dev-passive');
  assert.equal(D.resolveId(lib, 'DEV-PASSIVE#resistor'), id);
  assert.equal(D.resolveId(lib, 'dev-passive#No such section'), 'dev-passive');
  assert.equal(D.resolveId(lib, 's18-2'), 's18-2');
});

test('a diagnostic code row resolves, and a code the manual does not list opens the table of codes', () => {
  assert.equal(D.resolveId(lib, 'code-E_NO_GROUND'), 'code-E_NO_GROUND');
  const t = D.resolveId(lib, 'code-E_NOT_A_CODE');
  assert.equal(unitOfId.get(t).key, 'diagnostics');
});

test('search: all words must appear, titles rank first, the codes are found', () => {
  const top = (q, n = 3) => D.search(lib, q).slice(0, n).map(h => `${h.s.unit.key}: ${h.s.title}`);
  assert.ok(top('resistor').some(t => t.startsWith('dev-passive: Resistor')), top('resistor').join(' | '));
  assert.ok(top('phase margin bode', 5).some(t => /phase margin/i.test(t)), top('phase margin bode', 5).join(' | '));
  assert.ok(top('E_NO_GROUND', 5).some(t => t.startsWith('diagnostics')), top('E_NO_GROUND', 5).join(' | '));
  assert.deepEqual(D.search(lib, 'zzzzqqqq'), []);
  assert.deepEqual(D.search(lib, '   '), []);
  const hit = D.search(lib, 'timebase')[0];
  assert.ok(hit.snippet.toLowerCase().includes('timebase'));
});

test('plain text drops tags and decodes entities', () => {
  assert.equal(D.plain('<b>A &amp; B</b> &lt;x&gt; &#181;s&nbsp;ok'), 'A & B <x> µs ok');
});

test('指南日期仅在中文模式格式化，其他字符串安全回退', () => {
  assert.equal(D.formatGuideDate('6 December 2026', 'zh'), '2026 年 12 月 6 日');
  assert.equal(D.formatGuideDate('6 December 2026', 'en'), '6 December 2026');
  assert.equal(D.formatGuideDate('2026-12-06', 'zh'), '2026-12-06');
  assert.equal(D.formatGuideDate('', 'zh'), '');
});

test('中文指南按中文正文和实际标题建立独立搜索索引', () => {
  const file = path.join(here, '../public/guide/guide-zh.json');
  assert.ok(existsSync(file), 'guide-zh.json is a shipped runtime asset and must be present, not silently skipped');
  const zh = JSON.parse(readFileSync(file, 'utf8'));
  const zhByKey = new Map(zh.units.map(u => [u.key, u]));
  const zhUnitOfId = new Map();
  for (const u of zh.units) { zhUnitOfId.set(u.key, u); for (const m of u.html.matchAll(/\sid="([^"]+)"/g)) if (!zhUnitOfId.has(m[1])) zhUnitOfId.set(m[1], u); }
  const zhLib = { ...zh, language: 'zh', byKey: zhByKey, unitOfId: zhUnitOfId };
  const hits = D.search(zhLib, '原理图', 10);
  assert.ok(hits.length > 0, '中文正文关键词应有结果');
  assert.ok(hits.every(hit => hit.s.low.includes('原理图')), '索引正文应来自中文指南');
  const install = D.sections(zhLib).find(s => s.unit.key === 'install' && s.id === 's01-1');
  assert.ok(install, '安装章节仍可按原 id 找到');
  assert.match(install.title, /安装|Install/);
  const englishHits = D.search(lib, 'resistor', 3);
  assert.ok(englishHits.some(hit => hit.s.low.includes('resistor')), '英文索引不受中文缓存影响');
});

test('中文 sidecar 标题不二次走英文词典，标题中的 code 和链接逐字保留', async () => {
  const html = '<h3 id="x"><span class="m-hn">1.1</span>使用 <code>tour</code> 与 <a href="#y">链接</a></h3>';
  globalThis.window ??= { addEventListener() {}, removeEventListener() {}, location: { href: '', search: '' } };
  const Guide = await vite.ssrLoadModule('/src/guide/Guide.tsx');
  assert.equal(Guide.localizeGuideHeadings(html, () => '不应使用', 'zh'), html);
});

test('中文指南与英文原文同构，锚点、目录、标签和代码块不变', () => {
  const file = path.join(here, '../public/guide/guide-zh.json');
  assert.ok(existsSync(file), 'guide-zh.json is required for the Chinese guide');
  const zh = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(zh.units.length, raw.units.length);
  assert.deepEqual(zh.anchors, raw.anchors);
  assert.deepEqual(zh.parts, raw.parts);
  assert.equal(zh.version, raw.version);
  assert.equal(zh.date, raw.date);
  const tags = html => html.match(/<\/?[A-Za-z][^>]*>/g) ?? [];
  const structuralTags = html => tags(html).map(tag => tag.replace(/\s(alt|title|aria-label)="[^"]*"/gi, ''));
  const code = html => html.match(/<(pre|code)\b[^>]*>[\s\S]*?<\/\1\s*>/gi) ?? [];
  for (let i = 0; i < raw.units.length; i++) {
    const en = raw.units[i];
    const cn = zh.units[i];
    assert.equal(cn.key, en.key, `unit ${i}`);
    assert.equal(cn.title, en.title, `${en.key}: title stays the stable lookup key`);
    assert.deepEqual(cn.subs, en.subs, `${en.key}: subsection ids and numbers`);
    assert.deepEqual(structuralTags(cn.html), structuralTags(en.html), `${en.key}: exact tags, ids, href and image sources; only textual attributes may differ`);
    assert.deepEqual(code(cn.html), code(en.html), `${en.key}: code and pre blocks stay verbatim`);
    assert.doesNotMatch(cn.html, /@@BS[0-9A-F]{6}-[0-9]+@@/, `${en.key}: no unresolved translation token`);
  }
});
