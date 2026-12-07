import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlApiWarning } from '../src/agent/controlStatus.ts';

test('控制 API 启动中不误报已关闭', () => {
  assert.equal(controlApiWarning({ listening: false, starting: true, enabled: true }), false);
});

test('用户主动关闭“随应用启动”时不误报', () => {
  assert.equal(controlApiWarning({ listening: false, enabled: false }), false);
});

test('用户期望运行但 API 已停止时报警', () => {
  assert.equal(controlApiWarning({ listening: false, enabled: true }), true);
  assert.equal(controlApiWarning({ listening: false }), true);
});

test('正在监听或没有状态快照时不报警', () => {
  assert.equal(controlApiWarning({ listening: true, enabled: true }), false);
  assert.equal(controlApiWarning(null), false);
  assert.equal(controlApiWarning(undefined), false);
});
