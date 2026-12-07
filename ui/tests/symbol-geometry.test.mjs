import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('CAP3 的 bbox 覆盖贯通导体两端', async () => {
  const src = await readFile(new URL('../src/editor/symbols/ext-draw.ts', import.meta.url), 'utf8');
  const start = src.indexOf('const CAP3: SymDef = {');
  const end = src.indexOf('const XFMR_MULTI', start);
  assert.ok(start >= 0 && end > start, '找不到 CAP3 定义');
  const block = src.slice(start, end);
  const m = block.match(/bbox: \(\) => \[(-?\d+), (-?\d+), (-?\d+), (-?\d+)\]/);
  assert.ok(m, '找不到 CAP3 bbox');
  const [x0, , x2] = m.slice(1).map(Number);
  assert.ok(x0 <= -20 && x2 >= 20, `bbox 未覆盖 x=±20 的贯通导体: ${x0}..${x2}`);
  assert.match(block, /\[-20, 0\], \[20, 0\]/, 'draw 应绘制 -20 到 20 的贯通导体');
});
