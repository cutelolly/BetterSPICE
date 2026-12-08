// B3-02 (beta suite, WP3): the owner's UI writing rules, scanned in the syntax tree of every ui/src source file, so the text a
// user reads is checked wherever it sits: string literals, template text, JSX text children, JSX attribute strings
// (aria-label, title, placeholder, alt), and the strings of the JSON data files.
//   no em dash (U+2014), no semicolon between words, no exclamation mark after a word.
// he-ui.test.mjs reads quoted string literals only: JSX text, a lone dash and attribute text escaped it. The two tests that fail
// today fail because of real bugs (D36 in the beta plan): ExportImage.tsx:88 and Tutorial.tsx:244 (semicolons in JSX text) and
// the lone em dash placeholder of ModulePins.tsx. They stay failing until the text is fixed. Run: node --test ui/tests/ui-text-rules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@babel/parser';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, '..', 'src');
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (!/^(wasm|node_modules)$/.test(e.name)) walk(p); } else if (/\.(tsx?|json)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) files.push(p);
  }
})(SRC);

/**
 * 收集源码或 JSON 中所有用户可见文本及其语法上下文。
 *
 * 背景：中文分支把大量 JSX 正文和属性改成了 `{tr('English')}` / `title={trf(...)}`，
 * 若只统计原生 JSXText 和 JSXAttribute 字符串，自检会误以为扫描为空，并漏掉短按钮文案
 * 的标点检查。因此，`tr`/`trf` 的首个字符串参数在 JSX 表达式容器中归类为 `jsx`，
 * 在 JSX 属性中归类为 `attr`；其他字符串仍为 `string`，扫描范围不缩小。
 *
 * @param {string} file 相对或绝对源码路径；JSON 与 TS/TSX 均可。
 * @returns {Array<{at: string, kind: string, s: string, line?: string}>} 文本片段列表，
 * kind 为 `string`、`jsx`、`attr`、`template` 或 `json`。
 * @throws 源码无法按 TypeScript/JSX 解析时抛出包含文件和行号的 Error；JSON 解析失败时返回空列表。
 * @example
 * texts('src/shell/StatusBar.tsx'); // 包含 title={tr(...)} 的 attr 与正文中的 jsx 文本
 */
function texts(file) {
  const rel = path.relative(SRC, file).replace(/\\/g, '/'), code = fs.readFileSync(file, 'utf8'), out = [];
  if (file.endsWith('.json')) {
    let data; try { data = JSON.parse(code); } catch { return out; }
    (function walk(v) { if (typeof v === 'string') out.push({ at: rel, kind: 'json', s: v }); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.values(v).forEach(walk); })(data);
    return out;
  }
  let ast;
  try { ast = parse(code, { sourceType: 'module', plugins: ['typescript', 'jsx'], errorRecovery: true }); } catch (e) { throw new Error(`${rel}: ${e.message}`); }
  const at = n => `${rel}:${n.loc.start.line}`;
  (function walk(n, parent, ancestors) {
    if (!n || typeof n.type !== 'string') return;
    switch (n.type) {
      case 'ImportDeclaration': case 'ExportAllDeclaration': return;
      case 'StringLiteral': {
        const excluded = parent?.type === 'ImportDeclaration' || parent?.type === 'ExportNamedDeclaration' || parent?.type === 'TSLiteralType' || parent?.type === 'ObjectProperty' && parent.key === n && !parent.computed;
        if (!excluded) {
          const localized = parent?.type === 'CallExpression' && parent.callee?.type === 'Identifier'
            && /^(tr|trf)$/.test(parent.callee.name) && parent.arguments[0] === n;
          const inAttribute = localized && ancestors.some(a => a.type === 'JSXAttribute');
          const inJsx = localized && ancestors.some(a => a.type === 'JSXExpressionContainer');
          const kind = parent?.type === 'JSXAttribute' || inAttribute ? 'attr' : inJsx ? 'jsx' : 'string';
          out.push({ at: at(n), kind, s: n.value, parentType: parent?.type, line: code.split('\n')[n.loc.start.line - 1] });
        }
        break;
      }
      case 'TemplateElement': out.push({ at: at(n), kind: 'template', s: n.value.cooked ?? n.value.raw, line: code.split('\n')[n.loc.start.line - 1] }); break;
      case 'JSXText': if (n.value.trim()) out.push({ at: at(n), kind: 'jsx', s: n.value.replace(/\s+/g, ' ').trim() }); break;
      default:
    }
    const chain = [...ancestors, n];
    for (const k of Object.keys(n)) {
      if (k === 'loc' || k === 'leadingComments' || k === 'trailingComments' || k === 'innerComments') continue;
      const v = n[k];
      if (Array.isArray(v)) v.forEach(c => c && typeof c.type === 'string' && walk(c, n, chain)); else if (v && typeof v.type === 'string') walk(v, n, chain);
    }
  })(ast.program, null, []);
  return out;
}

const all = files.flatMap(texts);
// code that removes or tests for the characters, and data that is not prose
const CODE_LINE = /fixText|\.replace\(|\.replaceAll\(|\.split\(|\.includes\(|\.indexOf\(|\.test\(|\.match\(|new RegExp|\\u2014|charCodeAt/;
const SEMI_DIRS = ['panels', 'shell', 'tutorial', 'state', 'guide', 'symbol-editor', 'calc'];
const SEMI_SKIP = /mculang|mcuExport|datasheet-mismatch|datasheet-figures|key-figures|placement\.json|plotGl\.ts|rhai\.ts/; // shader and Rhai source are code, not prose
const prose = s => /[A-Za-z]{3}.*\s.*[A-Za-z]{3}/.test(s);
const topOf = at => at.split('/')[0];
const cssLike = s => /[a-z-]+\s*:[^;]*;\s*[a-z-]+\s*:/.test(s) || /[{}]|=>|&\w+;|&#\d+;/.test(s.replace(/\$\{[^}]*\}/g, '')) && /;\s*(const|let|if|for|return|var)\b/.test(s);

const emDash = t => t.s.includes('—') && !CODE_LINE.test(t.line ?? '');
const semi = t => (t.kind === 'jsx' || t.kind === 'attr' || prose(t.s)) && SEMI_DIRS.includes(topOf(t.at)) && !SEMI_SKIP.test(t.at) && !cssLike(t.s) && !CODE_LINE.test(t.line ?? '')
  && /[a-z0-9)\]]\s*;\s*[A-Za-z]/.test(t.s.replace(/&\w+;|&#\d+;/g, ''));
const bang = t => (t.kind === 'jsx' || t.kind === 'attr' || prose(t.s)) && SEMI_DIRS.includes(topOf(t.at)) && !SEMI_SKIP.test(t.at) && /[a-z)\]]!(\s|$)/.test(t.s) && !/!=|!important/.test(t.s) && !/[{}=]/.test(t.s) && !CODE_LINE.test(t.line ?? '');

test('the scan sees the text of the UI (guard against an empty scan)', () => {
  assert.ok(files.length > 300, `${files.length} files`);
  assert.ok(all.filter(t => t.kind === 'jsx').length > 800, 'JSX text children');
  assert.ok(all.filter(t => t.kind === 'attr').length > 300, 'JSX attribute strings');
  assert.ok(all.length > 8000, `${all.length} pieces of text`);
});

test('no em dash inside the words of any UI text, in any folder', () => {
  const bad = all.filter(t => emDash(t) && /[A-Za-z]{2}/.test(t.s)).map(t => `${t.at} ${t.s.slice(0, 70)}`);
  assert.deepEqual(bad, []);
});

test('D36 no semicolon or exclamation mark in the prose of the panels, shell, tutorial, state, guide and calculators (JSX text included)', () => {
  const bad = all.filter(t => semi(t) || bang(t)).map(t => `${t.at} [${t.kind}] ${t.s.slice(0, 80)}`);
  assert.deepEqual(bad, [], 'UI text with a semicolon or exclamation mark');
});

test('D36 no lone em dash as a "no value" placeholder (write the reason, or leave it empty)', () => {
  const bad = all.filter(t => /^\s*—\s*$/.test(t.s) && !CODE_LINE.test(t.line ?? '')).map(t => `${t.at} ${JSON.stringify(t.s)}`);
  assert.deepEqual(bad, [], 'lone em dash in UI text');
});

test('the semicolon and exclamation rules would catch the two known escapes (the scan is not blind to JSX text)', () => {
  const jsxIn = f => all.filter(t => t.at.startsWith(f) && t.kind === 'jsx').length;
  assert.ok(jsxIn('panels/export/ExportImage.tsx') > 0, 'the scan reads the JSX text of ExportImage.tsx');
  assert.ok(jsxIn('tutorial/Tutorial.tsx') > 0, 'the scan reads the JSX text of Tutorial.tsx');
  const probe = parse('const A = () => <p>Sharp at any size; PNG is for chat!</p>;', { sourceType: 'module', plugins: ['typescript', 'jsx'] });
  const jsx = probe.program.body[0].declarations[0].init.body.children[0];
  assert.equal(jsx.type, 'JSXText');
  assert.ok(semi({ at: 'panels/x.tsx:1', kind: 'jsx', s: jsx.value }) && bang({ at: 'panels/x.tsx:1', kind: 'jsx', s: jsx.value }));
});

// V5 (1.0.0): the same punctuation rules over the pages the build and the web worker generate (ui/vite*.ts, web/*.js) and
// over the Rust messages a person reads (tools/voice/texts.mjs reads them; the lexicon lint is ui/tests/voice-lint.test.mjs).
// Semicolons: in the generated pages, and in the Rust messages of the app, the CLI, the importers, the engine's
// diagnostics, the updater and the part builder. The verify reports (bs-verify), the model validate notes stored in the
// catalog (bs-models) and ngspice's own text (bs-ngspice) keep theirs: they are lists of conditions, which the voice
// rules allow there (VOICE.md P3). A SPICE comment line (an exported netlist's "* ...") is netlist text, not a message.
const V = await import('../../tools/voice/texts.mjs');
const { proseOf } = await import('../../tools/voice/lint.mjs');
// A template that begins with executable JavaScript is an inline script, not page prose. Its semicolons are syntax.
const pageT = V.pageTexts().filter(t => V.looksProse(t.s) && !/charset=|^\s*export |createElement\(|^\s*\(\(\)\s*=>|^\s*\(\s*\)\s*=>|^\s*\(\(\)\s*\{/.test(t.s));
const rustT = V.rustTexts().filter(t => V.looksProse(t.s));
const SEMI_RUST = /^(src-tauri\/src|crates\/(bs-cli|bs-import|bs-engine|bs-update|bs-parts)\/src)\//;
// not prose: a PowerShell line bs-patch runs, an HTTP content type
const RUST_CODE = /\$_|\[Console\]::|ForEach-Object|charset=/;
const semiIn = s => /[a-z0-9)\]]\s*;\s+[A-Za-z]/.test(proseOf(s).replace(/&\w+;|&#\d+;/g, ''));

test('V5 no em dash, semicolon or exclamation mark in the prose of the generated pages', () => {
  assert.ok(pageT.length > 150, `${pageT.length} page texts`);
  const bad = pageT.filter(t => t.s.includes('\u2014') || semiIn(t.s) || /[a-z)\]]!(\s|$)/.test(proseOf(t.s))).map(t => `${t.at} ${t.s.replace(/\s+/g, ' ').slice(0, 100)}`);
  assert.deepEqual(bad, []);
});

test('V5 no em dash or exclamation mark in any Rust message, and no semicolon in the app, CLI, import, engine, update and part messages', () => {
  assert.ok(rustT.length > 3000, `${rustT.length} Rust messages`);
  const bad = rustT.filter(t => !RUST_CODE.test(t.s) && (t.s.includes('\u2014') && /[A-Za-z]{2}/.test(t.s)
    || /[a-z)\]]!(\s|$)/.test(t.s) && !/^crates\/bs-ngspice\/src\/crtquiet\.rs/.test(t.at) && !/PASS!/.test(t.s)
    || SEMI_RUST.test(t.at) && !/^\s*\*/.test(t.s) && semiIn(t.s)))
    .map(t => `${t.at} ${t.s.replace(/\s+/g, ' ').slice(0, 110)}`);
  assert.deepEqual(bad, []);
});
