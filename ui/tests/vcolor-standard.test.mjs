// The default voltage-colour value is 'standard' (0.7.0; it was named after another simulator). A viewer's saved
// `bs.view` from an older version ("vcolor":"standard") opens with the default, 'design' stays 'design'.
// Run: node --test ui/tests/vcolor-standard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
register('./ts-hooks.mjs', import.meta.url);

const store = new Map();
globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), clear: () => store.clear() };
let n = 0;
const load = async saved => {
  store.clear();
  if (saved !== undefined) store.set('bs.view', saved);
  return import(`../src/state/ui.ts?case=${n++}`);
};

test('an old saved "standard" value opens with the default colours, now named standard', async () => {
  const U = await load('{"theme":"dark","vcolor":"standard","look":"new","lookPicked":true}');
  assert.equal(U.voltageColours.value, 'standard');
});
test('the orange and blue choice is kept, no saved view gives the default', async () => {
  assert.equal((await load('{"theme":"light","vcolor":"design"}')).voltageColours.value, 'design');
  assert.equal((await load()).voltageColours.value, 'standard');
});
test('the page and the View menu use the standard name and persist it in the theme bootstrap', () => {
  for (const f of ['../index.html', '../viewer.html', '../src/editor/dev.html', '../src/state/ui.ts', '../src/shell/coreCommands.ts']) {
    const s = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(/standard/i.test(s), `${f} must keep the standard colour choice and its migration name`);
  }
  assert.match(fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /data-vcolor="standard"/);
});
