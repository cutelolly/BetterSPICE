// The user's own keys: rebind, conflicts (replace / cancel), clear, reset one, reset all, only the differences are saved,
// the saved keys come back after a restart, and every hint reads the key from the registry.
// Run: node --test ui/tests/keybindings.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
// a storage the app can write its preferences to (node has none)
const store = new Map();
globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
const server = () => createServer({ root: path.join(here, '..'), appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
const vite = await server();
after(() => vite.close());
const K = await vite.ssrLoadModule('/src/shell/commands.ts');
const saved = () => JSON.parse(store.get('bs.prefs') || '{}').keys;

const noop = () => {};
K.registerAll([
  { id: 'edit.rotate', label: 'Rotate', hotkey: 'Space', scope: 'editor', run: noop },
  { id: 'edit.rotateCcw', label: 'Rotate counter-clockwise', hotkey: 'Shift+Space', scope: 'editor', run: noop },
  { id: 'sim.toggle', label: 'Run / pause live simulation', hotkey: 'Ctrl+R', scope: 'editor', run: noop },
  { id: 'edit.redo', label: 'Redo', hotkey: 'Ctrl+Y / Ctrl+Shift+Z', scope: 'editor', run: noop },
  { id: 'place.res', label: 'Resistor', hotkey: 'R', scope: 'editor', run: noop },
  { id: 'place.cap', label: 'Capacitor', hotkey: 'C', scope: 'editor', run: noop },
  { id: 'tool.nokey', label: 'A command without a key', run: noop },
  { id: 'escape', label: 'Close dialog', hotkey: 'Esc', scope: 'dialog', run: noop },
]);
const key = id => K.getCommand(id).hotkey;

test('the defaults are the shipped keys and nothing is saved', () => {
  assert.equal(key('edit.rotate'), 'Space');
  assert.equal(key('sim.toggle'), 'Ctrl+R');
  assert.deepEqual(K.keyOverrides.value, {});
  assert.equal(K.hotkeyOf('sim.toggle'), 'Ctrl+R');
  assert.equal(K.findCommand('Space').id, 'edit.rotate');
  assert.equal(K.findCommand('Shift+Space').id, 'edit.rotateCcw');
});

test('rebinding moves the key, the hint and the lookup', () => {
  assert.deepEqual(K.setBinding('sim.toggle', 'Ctrl+Alt+P'), { ok: true });
  assert.equal(key('sim.toggle'), 'Ctrl+Alt+P');
  assert.equal(K.hotkeyOf('sim.toggle'), 'Ctrl+Alt+P');
  assert.equal(K.hotkeyParen('sim.toggle'), ' (Ctrl+Alt+P)');
  assert.equal(K.findCommand('Ctrl+Alt+P').id, 'sim.toggle');
  assert.equal(K.findCommand('Ctrl+R'), undefined);
  assert.equal(K.bindingChanged('sim.toggle'), true);
  assert.equal(K.getCommand('sim.toggle').defaultHotkey, 'Ctrl+R');
});

test('only the differences are saved, and they survive a restart', async () => {
  assert.deepEqual(saved(), { 'sim.toggle': 'Ctrl+Alt+P' });
  K.setBinding('place.res', 'F2');
  assert.deepEqual(saved(), { 'sim.toggle': 'Ctrl+Alt+P', 'place.res': 'F2' });
  // restart: a new app instance reads the saved preferences before it registers its commands
  const v2 = await server();
  try {
    const K2 = await v2.ssrLoadModule('/src/shell/commands.ts');
    K2.registerAll([
      { id: 'sim.toggle', label: 'Run / pause', hotkey: 'Ctrl+R', run: noop },
      { id: 'place.res', label: 'Resistor', hotkey: 'R', run: noop },
      { id: 'place.cap', label: 'Capacitor', hotkey: 'C', run: noop },
    ]);
    assert.equal(K2.getCommand('sim.toggle').hotkey, 'Ctrl+Alt+P');
    assert.equal(K2.getCommand('place.res').hotkey, 'F2');
    assert.equal(K2.getCommand('place.cap').hotkey, 'C');
    // a later default change reaches whoever did not change that key
    K2.registerAll([{ id: 'place.cap', label: 'Capacitor', hotkey: 'Shift+C', run: noop }]);
    assert.equal(K2.getCommand('place.cap').hotkey, 'Shift+C');
  } finally { await v2.close(); }
});

test('a key another command has: conflict, Cancel leaves both, Replace moves it', () => {
  const r = K.setBinding('place.cap', 'F2');
  assert.equal(r.ok, false);
  assert.deepEqual(r.conflicts.map(c => c.id), ['place.res']);
  assert.equal(key('place.cap'), 'C', 'nothing changed');
  assert.equal(key('place.res'), 'F2');
  assert.deepEqual(K.setBinding('place.cap', 'F2', true), { ok: true });
  assert.equal(key('place.cap'), 'F2');
  assert.equal(key('place.res'), undefined, 'the other command lost it');
  assert.equal(K.findCommand('F2').id, 'place.cap');
  assert.equal(saved()['place.res'], '', 'saved as "no key"');
});

test('replacing one of two keys leaves the other', () => {
  assert.deepEqual(K.setBinding('place.res', 'Ctrl+Y', true), { ok: true });
  assert.equal(key('edit.redo'), 'Ctrl+Shift+Z');
  assert.equal(K.findCommand('Ctrl+Y').id, 'place.res');
  assert.equal(K.findCommand('Ctrl+Shift+Z').id, 'edit.redo');
});

test('clear removes the key, reset brings the default back', () => {
  assert.deepEqual(K.setBinding('sim.toggle', ''), { ok: true });
  assert.equal(key('sim.toggle'), undefined);
  assert.equal(K.hotkeyOf('sim.toggle'), '');
  assert.equal(K.hotkeyParen('sim.toggle'), '');
  assert.equal(saved()['sim.toggle'], '');
  K.resetBinding('sim.toggle');
  assert.equal(key('sim.toggle'), 'Ctrl+R');
  assert.equal('sim.toggle' in saved(), false, 'a key at its default is not stored');
  // setting the default again also stores nothing
  K.setBinding('sim.toggle', 'F3'); K.setBinding('sim.toggle', 'Ctrl+R');
  assert.equal('sim.toggle' in saved(), false);
});

test('reserved keys cannot be taken', () => {
  for (const k of ['Esc', 'F1', 'Ctrl+Shift+R']) {
    const r = K.setBinding('place.cap', k);
    assert.equal(r.ok, false, k);
    assert.ok(r.why, k);
  }
  assert.equal(key('place.cap'), 'F2');
  assert.ok(K.reservedReason('Esc') && K.reservedReason('F1') && !K.reservedReason('F2'));
});

test('a command without a key can be given one', () => {
  assert.equal(K.hotkeyOf('tool.nokey'), '');
  assert.deepEqual(K.setBinding('tool.nokey', 'Ctrl+Alt+K'), { ok: true });
  assert.equal(K.findCommand('Ctrl+Alt+K').id, 'tool.nokey');
});

test('reset all puts every default back', () => {
  assert.ok(Object.keys(saved()).length > 2);
  K.resetAllBindings();
  assert.deepEqual(K.keyOverrides.value, {});
  assert.deepEqual(saved(), {});
  assert.equal(key('place.cap'), 'C');
  assert.equal(key('place.res'), 'R');
  assert.equal(key('edit.redo'), 'Ctrl+Y / Ctrl+Shift+Z');
  assert.equal(key('tool.nokey'), undefined);
});

test('a dialog-only command does not clash with a canvas one', () => {
  assert.equal(K.conflictsFor('place.cap', 'Esc').length, 0);
});

test('the shipped defaults: Space rotates, Shift+Space turns back, Ctrl+R runs, F5 stays Simulate', () => {
  const src = fs.readFileSync(path.join(here, '../src/shell/coreCommands.ts'), 'utf8');
  assert.match(src, /id: 'edit\.rotate'[^\n]*hotkey: 'Space'/);
  assert.match(src, /id: 'edit\.rotateCcw'[^\n]*hotkey: 'Shift\+Space'/);
  assert.match(src, /id: 'sim\.toggle'[^\n]*hotkey: 'Ctrl\+R'/);
  assert.match(src, /id: 'sim\.simulate'[^\n]*hotkey: 'F5'/);
  const keys = fs.readFileSync(path.join(here, '../src/editor/keys.ts'), 'utf8');
  assert.match(keys, /keys: 'Ctrl\+R', action: 'Run \/ pause/);
});

test('hints are read from the registry, not typed', () => {
  const read = f => fs.readFileSync(path.join(here, '../src', f), 'utf8');
  const bar = read('shell/StatusBar.tsx'), tb = read('shell/Toolbar.tsx');
  assert.match(bar, /hotkeyOf\('edit\.rotate'\)/);
  assert.match(bar, /keyed\('sim\.toggle', t\('shell\.run'\)\)/);
  assert.ok(!/Space run|Ctrl\+R rotate/.test(bar));
  assert.match(tb, /hotkeyParen\('sim\.toggle'\)/);
  const tut = read('tutorial/steps-quick.ts') + read('tutorial/steps-full.ts');
  assert.ok(!/<kbd>Space<\/kbd>/.test(tut));
  assert.match(tut, /\{key:sim\.toggle\}/);
});
