// 中英文词典结构、插值、回退和语言偏好的离线测试。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { parse } from '@babel/parser';

const here = path.dirname(fileURLToPath(import.meta.url));
const vite = await createServer({ root: path.join(here, '..'), appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
after(() => vite.close());
const { en } = await vite.ssrLoadModule('/src/i18n/en.ts');
const { zh } = await vite.ssrLoadModule('/src/i18n/zh.ts');
const { formatMessage, readStoredLanguage, hasChosenLanguage, isLanguage, setLanguage, languageChoicePending } = await vite.ssrLoadModule('/src/i18n/core.ts');

/**
 * 提取消息模板中的占位符名称。
 * @param {string} text 词典模板。
 * @returns {string[]} 排序后的占位符列表，保留同一名称的出现次数，便于发现漏译一次重复参数。
 * @example
 * paramsOf('{name} saved {name}'); // ['name', 'name']
 */
function paramsOf(text) {
  return [...text.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map(match => match[1]).sort();
}

/**
 * 递归收集需要检查翻译调用的 UI 源码文件。
 *
 * 背景：只扫描 `ui/src` 下的 TS/TSX，不扫描测试、构建产物、WASM 和 node_modules；
 * `.d.ts` 没有运行时翻译调用，也排除。目录递归不跟随符号链接。
 *
 * @param {string} dir 当前遍历的绝对目录。
 * @returns {string[]} 可交给 Babel 解析的源码绝对路径列表。
 * @example
 * collectSourceFiles(path.join(here, '..', 'src')); // ['.../App.tsx', ...]
 */
function collectSourceFiles(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!/^(wasm|node_modules)$/.test(entry.name)) found.push(...collectSourceFiles(path.join(dir, entry.name)));
    } else if (/\.(tsx?)$/.test(entry.name) && !/\.d\.ts$/.test(entry.name)) {
      found.push(path.join(dir, entry.name));
    }
  }
  return found;
}

/**
 * 读取翻译调用的首个静态字符串参数。
 *
 * 背景：缺译检查只能证明字面量是否收录。变量、模板插值和条件拼接可能是用户电路名、
 * 模型文本或运行时错误，不能安全地当作完整英文原句检查，因此返回 null 并跳过。
 *
 * @param {object} node Babel CallExpression 节点。
 * @returns {{value: string, line: number}|null} 静态字符串及其行号；动态参数返回 null。
 * @example
 * staticFirstArgument({ arguments: [{ type: 'StringLiteral', value: 'Save' }], loc: { start: { line: 1 } } });
 * // { value: 'Save', line: 1 }
 */
function staticFirstArgument(node) {
  const first = node.arguments?.[0];
  if (!first || !node.loc) return null;
  if (first.type === 'StringLiteral') return { value: first.value, line: node.loc.start.line };
  if (first.type === 'TemplateLiteral' && first.expressions.length === 0 && first.quasis.length === 1) {
    return { value: first.quasis[0].value.cooked ?? first.quasis[0].value.raw, line: node.loc.start.line };
  }
  return null;
}

/**
 * 找出已静态接入翻译接口、但目标词典中没有对应条目的调用。
 *
 * 背景：`@/i18n/tr`（以及 main.tsx 的相对路径 `./i18n/tr`）的 `tr/trf` 只查英文原句短语表；
 * `@/i18n` 的 `t` 先查 en/zh 命名键，再回退短语表。必须按每个文件的真实导入和本地别名判断，
 * 不能把 `t as tr` 的 `wizard.*` 命名键误报为缺译。
 *
 * @param {string} srcDir UI 源码根目录。
 * @param {Set<string>} namedKeys en.ts 中的稳定命名键集合。
 * @param {Map<string, string>} phrases 所有 phrases-*.json 合并后的英文原句表。
 * @returns {{missing: string[], untranslatedToasts: string[], checked: number, files: number}}
 * missing 为缺译调用，untranslatedToasts 为直接传入 showToast 的字面量，checked 为调用数，files 为文件数。
 * @throws {Error} 源码存在语法错误时抛出包含相对路径和 Babel 行列信息的异常。
 * @example
 * findMissingPhrases(srcDir, new Set(['common.cancel']), new Map([['Save', '保存']]));
 * // { missing: [], checked: 5500, files: 200 }
 */
function findMissingPhrases(srcDir, namedKeys, phrases) {
  const missing = [];
  const untranslatedToasts = [];
  let checked = 0;
  const files = collectSourceFiles(srcDir);
  for (const file of files) {
    const code = fs.readFileSync(file, 'utf8');
    const rel = path.relative(srcDir, file).replace(/\\/g, '/');
    let ast;
    try {
      ast = parse(code, { sourceType: 'module', plugins: ['typescript', 'jsx'], errorRecovery: false });
    } catch (error) {
      throw new Error(`${rel}: ${error.message}`);
    }
    /** @type {Map<string, 'named'|'phrase'>} */
    const callees = new Map();
    for (const node of ast.program.body) {
      if (node.type !== 'ImportDeclaration') continue;
      const source = node.source.value;
      const named = source === '@/i18n' || /(?:^|\/)i18n$/.test(source);
      const phrase = source === '@/i18n/tr' || /(?:^|\/)i18n\/tr$/.test(source);
      if (!named && !phrase) continue;
      for (const specifier of node.specifiers) {
        if (specifier.type !== 'ImportSpecifier') continue;
        const imported = specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value;
        if (named && imported === 't') callees.set(specifier.local.name, 'named');
        if (phrase && (imported === 'tr' || imported === 'trf')) callees.set(specifier.local.name, 'phrase');
      }
    }
    if (!callees.size) continue;
    /**
     * 深度优先遍历当前文件 AST，并检查已识别的翻译调用。
     *
     * 背景：Babel 节点同时含 loc、start/end 等位置字段；跳过这些字段可避免无意义递归。
     * 只处理当前文件导入的翻译函数，因此同名局部变量不会被误判。
     *
     * @param {object} node 当前 Babel AST 节点；为 null 或非节点对象时直接返回。
     * @returns {void} 发现缺译时写入外层 missing 数组，不单独返回结果。
     * @throws 本遍历不主动抛出异常；文件语法错误已在解析阶段报告。
     * @example
     * visit(ast.program); // 检查 program 下所有嵌套函数和 JSX 表达式
     */
    (function visit(node) {
      if (!node || typeof node.type !== 'string') return;
      if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && callees.has(node.callee.name)) {
        const argument = staticFirstArgument(node);
        if (argument) {
          checked++;
          const kind = callees.get(node.callee.name);
          const found = phrases.has(argument.value) || (kind === 'named' && namedKeys.has(argument.value));
          if (!found) missing.push(`${rel}:${argument.line}: ${argument.value}`);
        }
      }
      if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'showToast') {
        const first = node.arguments?.[0];
        const direct = staticFirstArgument(node);
        if (direct && first?.type !== 'CallExpression') untranslatedToasts.push(`${rel}:${direct.line}: ${direct.value}`);
      }
      for (const key of Object.keys(node)) {
        if (key === 'loc' || key === 'start' || key === 'end' || key === 'leadingComments' || key === 'trailingComments') continue;
        const value = node[key];
        if (Array.isArray(value)) {
          for (const child of value) if (child && typeof child.type === 'string') visit(child);
        } else if (value && typeof value.type === 'string') visit(value);
      }
    })(ast.program);
  }
  return { missing, untranslatedToasts, checked, files: files.length };
}

test('中文覆盖全部英文键，没有多余键，插值参数和复数分支一致', () => {
  const enKeys = Object.keys(en).sort();
  const zhKeys = Object.keys(zh).sort();
  assert.deepEqual(zhKeys, enKeys);
  for (const key of enKeys) {
    assert.equal(typeof en[key], 'string', `${key} English`);
    assert.equal(typeof zh[key], 'string', `${key} Chinese`);
    assert.ok(en[key].length > 0 && zh[key].length > 0, `${key} non-empty`);
    assert.deepEqual(paramsOf(zh[key]), paramsOf(en[key]), `${key} placeholders`);
    assert.equal(zh[key].split('|').length, en[key].split('|').length, `${key} plural forms`);
  }
});

test('所有静态 tr/trf 英文原句均有中文短语，t() 命名键或短语二者居一', () => {
  const i18nDir = path.join(here, '..', 'src', 'i18n');
  const phrases = new Map();
  let entries = 0;
  for (const file of fs.readdirSync(i18nDir).filter(name => /^phrases-.*\.json$/.test(name)).sort()) {
    const table = JSON.parse(fs.readFileSync(path.join(i18nDir, file), 'utf8'));
    for (const [english, chinese] of Object.entries(table)) {
      entries++;
      assert.equal(typeof chinese, 'string', `${file}: ${english} Chinese value`);
      assert.ok(chinese.trim(), `${file}: ${english} non-empty Chinese`);
      assert.deepEqual(paramsOf(chinese), paramsOf(english), `${file}: ${english} placeholders`);
      if (!phrases.has(english)) phrases.set(english, chinese);
    }
  }
  const result = findMissingPhrases(path.join(here, '..', 'src'), new Set(Object.keys(en)), phrases);
  assert.ok(result.files > 250, `source scan should cover the UI, got ${result.files} files`);
  assert.ok(result.checked > 5000, `translation call scan should not be empty, got ${result.checked}`);
  assert.deepEqual(result.missing, [], `${entries} phrase entries, ${result.checked} static calls; add the exact English key to phrases-*.json`);
  assert.deepEqual(result.untranslatedToasts, [], 'showToast literal messages must be wrapped in tr()/trf(); dynamic server/error text may stay variable');
});

/**
 * 加载全部英文原句到中文短语映射。
 *
 * 背景：运行时由 Vite 按 glob 顺序加载，同键以先出现者为准；测试只判断键是否存在，
 * 因此这里保留首次出现的值即可，不复制或修改任何 JSON 分片。
 *
 * @returns {Map<string, string>} 英文完整原句到非空中文译文的映射。
 * @throws {SyntaxError} 任一分片不是合法 JSON 时抛出。
 * @example
 * const phrases = loadPhrases();
 * phrases.has('Suggest a feature'); // true
 */
function loadPhrases() {
  const i18nDir = path.join(here, '..', 'src', 'i18n');
  const phrases = new Map();
  for (const file of fs.readdirSync(i18nDir).filter(name => /^phrases-.*\.json$/.test(name))) {
    const table = JSON.parse(fs.readFileSync(path.join(i18nDir, file), 'utf8'));
    for (const [english, chinese] of Object.entries(table)) if (!phrases.has(english)) phrases.set(english, chinese);
  }
  return phrases;
}

test('全部版本更新说明和指南目录标题均有中文短语', async () => {
  const { WHATS_NEW } = await vite.ssrLoadModule('/src/shell/whatsnew.ts');
  const release110 = WHATS_NEW.find(item => item.version === '1.1.0');
  assert.ok(release110, '1.1.0 release notes exist');
  const items = WHATS_NEW.flatMap(release => release.items);
  assert.ok(items.length >= 104, `release notes scan should cover all versions, got ${items.length}`);
  const phrases = loadPhrases();
  const missingTitles = [...new Set(items.map(item => item.title).filter(title => !phrases.has(title)))];
  const missingTexts = [...new Set(items.map(item => item.text).filter(text => !phrases.has(text)))];
  assert.deepEqual(missingTitles, [], `What's new titles (${items.length} items)`);
  assert.deepEqual(missingTexts, [], `What's new texts (${items.length} items)`);
  const guideFile = path.join(here, '..', 'public', 'guide', 'guide.json');
  const guide = JSON.parse(fs.readFileSync(guideFile, 'utf8'));
  const titles = [];
  /**
   * 递归收集指南任意层级的标题。
   *
   * @param {unknown} node guide.json 中的节点、数组或原始值。
   * @returns {void} 标题写入外层 titles；正文 HTML/Markdown 不参与检查。
   * @example
   * collectTitles({ title: 'Learn', subs: [{ title: 'Keys' }] });
   */
  function collectTitles(node) {
    if (Array.isArray(node)) { for (const child of node) collectTitles(child); return; }
    if (!node || typeof node !== 'object') return;
    if (typeof node.title === 'string') titles.push(node.title);
    for (const [key, value] of Object.entries(node)) {
      if (key !== 'title' && value && typeof value === 'object') collectTitles(value);
    }
  }
  collectTitles(guide);
  assert.ok(titles.length > 500, `guide title scan should cover subsections, got ${titles.length}`);
  titles.push(...guide.parts.map(part => part.blurb));
  const missing = [...new Set(titles)].filter(title => !phrases.has(title));
  assert.deepEqual(missing, [], 'guide part, unit, subsection titles and part introductions');
});

test('消息插值、count 复数和缺参数行为稳定', () => {
  assert.match(formatMessage('en', 'toast.copiedItems', { count: 1 }), /^Copied 1 item$/);
  assert.match(formatMessage('en', 'toast.copiedItems', { count: 2 }), /^Copied 2 items$/);
  assert.match(formatMessage('zh', 'toast.copiedItems', { count: 2 }), /2/);
  assert.equal(formatMessage('zh', 'not.registered'), 'not.registered');
  const key = Object.keys(en).find(k => paramsOf(en[k]).length > 0);
  assert.ok(key, 'at least one parameterized message');
  assert.ok(formatMessage('en', key).includes('{'), 'missing parameter keeps placeholder');
});

test('非法存储语言回退英文，合法值读取；e2e 始终英文', () => {
  assert.equal(isLanguage('zh'), true);
  assert.equal(isLanguage('fr'), false);
  assert.equal(readStoredLanguage({ getItem: () => JSON.stringify({ language: 'fr' }) }), 'en');
  assert.equal(readStoredLanguage({ getItem: () => '{bad json' }), 'en');
  assert.equal(readStoredLanguage({ getItem: () => JSON.stringify({ language: 'zh' }) }), 'zh');
  assert.equal(hasChosenLanguage({ getItem: () => '{}' }), false);
  assert.equal(hasChosenLanguage({ getItem: () => JSON.stringify({ language: 'zh' }) }), true, '旧版合法 language 视为已有偏好');
  assert.equal(hasChosenLanguage({ getItem: () => JSON.stringify({ language: 'zh', languageChosen: true }) }), true);
  assert.equal(hasChosenLanguage({ getItem: () => '{bad json' }), false);
  // 首次语言页直接接受默认英语也必须结束待选择状态，否则每次启动都会重新弹卡。
  setLanguage('en');
  assert.equal(languageChoicePending.peek(), false);
});

test('中文错误 Toast 保持 error 级别，显式 kind 优先', async () => {
  const ui = await vite.ssrLoadModule('/src/state/ui.ts');
  setLanguage('zh');
  ui.showToast('保存失败：无法写入用户库');
  assert.equal(ui.toasts.peek().at(-1).kind, 'error');
  assert.equal(ui.toasts.peek().at(-1).text, '保存失败：无法写入用户库');
  ui.showToast('Saved demo.lib');
  assert.equal(ui.toasts.peek().at(-1).kind, 'info');
  ui.showToast('Unknown result', 2400, { kind: 'warn' });
  assert.equal(ui.toasts.peek().at(-1).kind, 'warn');
  setLanguage('en');
});

test('成功文案提到 error-amp 不误判为错误，复数 failures 仍判错误', async () => {
  const ui = await vite.ssrLoadModule('/src/state/ui.ts');
  setLanguage('zh');
  ui.showToast('Saved error-amp.lib');
  assert.equal(ui.toasts.peek().at(-1).kind, 'info');
  ui.showToast('2 failures while saving');
  assert.equal(ui.toasts.peek().at(-1).kind, 'error');
  setLanguage('en');
});
