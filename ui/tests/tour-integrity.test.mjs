// B3-04 (beta suite, WP3): the tours are data (tutorial/steps-quick.ts, steps-full.ts). Static integrity, no app needed:
// step ids are unique and shaped alike, every step has a title and a body, every Try-it step has its wait text, done text and
// check, every {key:command} in a text names a registered command, every CSS selector a step points at names a class, id or
// aria-label that exists in the UI sources, and the numbers the guide gives (steps, chapters) match the data.
// Run: node --test ui/tests/tour-integrity.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, '..', 'src');
const read = f => fs.readFileSync(path.join(SRC, f), 'utf8');
const all = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!/^(wasm|node_modules)$/.test(e.name)) walk(p); } else if (/\.(tsx?|css)$/.test(e.name)) all.push([path.relative(SRC, p).replace(/\\/g, '/'), fs.readFileSync(p, 'utf8')]); } })(SRC);
const everything = all.filter(([f]) => !f.startsWith('tutorial/')).map(x => x[1]).join('\n');

// every command id the app registers: `id: 'x.y'` in a command table and register('x.y', ...)
const COMMANDS = new Set();
for (const [, t] of all) {
  for (const m of t.matchAll(/\bid:\s*'([a-zA-Z][\w.]*)'/g)) COMMANDS.add(m[1]);
  for (const m of t.matchAll(/\bregister\(\s*'([a-zA-Z][\w.]*)'/g)) COMMANDS.add(m[1]);
}
const PREFIXES = []; for (const [, t] of all) for (const m of t.matchAll(/(?:register|id:)\(?\s*`([\w.]+)\$\{/g)) PREFIXES.push(m[1]);
// the tour step blocks: from `id: 'q-...'` or `id: 'f-...'` to the next one
function steps(file) {
  const t = read(file), out = [];
  const idx = [...t.matchAll(/(?:\{\s*|^\s{4})id:\s*'([^']+)',?\s*title:/gm)];
  idx.forEach((m, i) => out.push({ id: m[1], text: t.slice(m.index, i + 1 < idx.length ? idx[i + 1].index : t.length), file }));
  return out;
}
const QUICK = steps('tutorial/steps-quick.ts'), ALLF = steps('tutorial/steps-full.ts');
// a chapter is an id with no dash (window, drawing, ...), a step is chapter-letter-name (w-menu)
const CHAPTERS = ALLF.filter(s => !s.id.includes('-')), FULL = ALLF.filter(s => s.id.includes('-'));

test('the tours have their steps (the scan is not empty)', () => {
  assert.ok(QUICK.length >= 8, `quick: ${QUICK.length} steps`);
  assert.ok(FULL.length >= 55, `full: ${FULL.length} steps`);
});

test('step ids are unique and shaped alike', () => {
  const ids = [...QUICK, ...FULL].map(s => s.id);
  const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
  assert.deepEqual(dup, [], 'duplicate step ids');
  const bad = ids.filter(x => !/^[a-z]+-[\w-]+$/.test(x));
  assert.deepEqual(bad, [], 'step ids that do not look like q-name or w-name');
});

test('every step has a title and a body', () => {
  const bad = [...QUICK, ...FULL].filter(s => !/\btitle:\s*['"`]/.test(s.text) || !/\bbody:\s*['"`]/.test(s.text)).map(s => s.id);
  assert.deepEqual(bad, []);
});

test('every Try-it step has its wait text, done text and check', () => {
  const bad = [];
  for (const s of [...QUICK, ...FULL]) {
    if (!/\btryIt:/.test(s.text)) continue;
    for (const k of ['wait', 'done', 'check']) if (!new RegExp(`\\b${k}:`).test(s.text)) bad.push(`${s.id} lacks ${k}`);
  }
  assert.deepEqual(bad, []);
});

test('every {key:command} in a tour text names a registered command', () => {
  const bad = [];
  for (const s of [...QUICK, ...FULL]) for (const m of s.text.matchAll(/\{key:([\w.]+)\}/g)) if (!COMMANDS.has(m[1]) && !PREFIXES.some(p => m[1].startsWith(p))) bad.push(`${s.id}: {key:${m[1]}}`);
  assert.deepEqual(bad, []);
});

test('every selector a step points at names a class, id or label that exists in the UI sources', () => {
  const bad = [];
  for (const s of [...QUICK, ...FULL]) {
    for (const m of s.text.matchAll(/\bsel:\s*'([^']+)'/g)) {
      for (const sel of m[1].split(',')) {
        for (const tok of sel.matchAll(/\.([A-Za-z][\w-]*)|#([A-Za-z][\w-]*)|\[aria-label[*^$]?=["']?([^\]"']+)["']?\]|\[data-([\w-]+)/g)) {
          const word = tok[1] ?? tok[2] ?? tok[3] ?? tok[4];
          if (!word) continue;
          if (!new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(everything)) bad.push(`${s.id}: ${sel.trim()} (no "${word}" in the UI sources)`);
        }
      }
    }
  }
  assert.deepEqual(bad, []);
});

test('the quick tour has its steps and the full tour its eleven chapters', () => {
  assert.equal(CHAPTERS.length, 11, `chapters: ${CHAPTERS.map(c => c.id).join(',')}`);
  assert.equal(QUICK.length, 8, 'steps-quick.ts says eight steps');
  assert.ok(FULL.length >= 55, `the full tour has ${FULL.length} steps`);
});

test('every step and chapter has a Chinese tour-text entry', () => {
  const translations = read('tutorial/tour-text.ts');
  const missing = [...QUICK, ...FULL].filter(s => !new RegExp(`^  '${s.id}': \\{`, 'm').test(translations)).map(s => s.id);
  assert.deepEqual(missing, [], 'steps missing STEP_TEXT_ZH entries');
  const chapterMissing = CHAPTERS.filter(c => !new RegExp(`^  ${c.id}: \\{ title:`, 'm').test(translations)).map(c => c.id);
  assert.deepEqual(chapterMissing, [], 'chapters missing CHAPTER_TEXT_ZH entries');
});
