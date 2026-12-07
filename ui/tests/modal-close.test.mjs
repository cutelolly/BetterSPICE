import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dialogCloseBlocked } from '../src/shell/modalClose.ts';

test('等待回答或忙碌时禁止关闭', () => {
  assert.equal(dialogCloseBlocked(true, false), true);
  assert.equal(dialogCloseBlocked(false, true), true);
  assert.equal(dialogCloseBlocked(true, true), true);
});

test('普通对话框允许关闭', () => {
  assert.equal(dialogCloseBlocked(false, false), false);
});
