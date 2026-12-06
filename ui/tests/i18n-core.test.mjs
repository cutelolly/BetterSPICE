// 中英文词典结构、插值、回退和语言偏好的离线测试。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const vite = await createServer({ root: path.join(here, '..'), appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
after(() => vite.close());
const { en } = await vite.ssrLoadModule('/src/i18n/en.ts');
const { zh } = await vite.ssrLoadModule('/src/i18n/zh.ts');
const { formatMessage, readStoredLanguage, hasChosenLanguage, isLanguage, setLanguage, languageChoicePending } = await vite.ssrLoadModule('/src/i18n/core.ts');

/**
 * 提取消息模板中的占位符名称。
 * @param {string} text 词典模板。
 * @returns {string[]} 去重后的占位符列表。
 */
function paramsOf(text) {
  return [...new Set([...text.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map(m => m[1]))].sort();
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
