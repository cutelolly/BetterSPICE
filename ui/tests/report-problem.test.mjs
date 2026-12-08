// Help > Report a problem (M8) and the update-check switch (M9): the diagnostics hold no circuit content unless the box is
// ticked, the issue address stays within its length, the menu has both entries, and the quiet check is off with the switch.
// Run: node --test ui/tests/report-problem.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
register('./ts-hooks.mjs', import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const src = f => fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8');
globalThis.__BS_COMMIT__ = 'abc1234567';

const facts = { version: '1.0.0', commit: 'abc1234567', build: 'desktop app', os: 'windows x86_64', engine: 'bs-engine', ngspice: '45', webview: '130.0', tauri: '2',
  userAgent: 'UA', desktop: true, gpu: 'plot auto', memory: '32 GB', parts: 3, sheets: 0, log: 'line one\nline two' };

test('the diagnostics name the system and the part count, and no circuit content unless ticked', async () => {
  const d = await import('../src/shell/diagnosticsText.ts');
  const t = d.buildDiagnostics(facts, { withParts: false, partsText: 'R1 resistor r=1000' });
  assert.match(t, /Version: 1\.0\.0 \(commit abc1234567\)/);
  assert.match(t, /Open circuit: 3 parts/);
  assert.match(t, /WebView: 130\.0/);
  assert.ok(t.includes('line two'), 'the log tail is in');
  assert.ok(!t.includes('R1 resistor'), 'no part list without the tick');
  const t2 = d.buildDiagnostics(facts, { withParts: true, partsText: 'R1 resistor r=1000' });
  assert.ok(t2.includes('R1 resistor r=1000'));
  assert.ok(!d.buildDiagnostics(facts, { withParts: false, withLog: false }).includes('line one'));
});
test('the part list has no wires, positions or paths', async () => {
  const d = await import('../src/shell/diagnosticsText.ts');
  const s = d.partList({ parts: [{ id: 'R1', type: 'resistor', p: { r: 1000, note: 'x'.repeat(80) }, pins: [[1, 2]] }] });
  assert.equal(s, 'R1 resistor r=1000');
});
test('the issue address is prefilled when it fits, and null (paste it) when it does not', async () => {
  const d = await import('../src/shell/diagnosticsText.ts');
  const q = d.issueQuery('short text');
  assert.ok(q && q.startsWith('body=') && q.length <= d.MAX_URL);
  assert.equal(d.issueQuery('x'.repeat(20000)), null);
  assert.ok(d.ISSUES_URL.startsWith('https://github.com/') && d.ISSUES_URL.endsWith('/issues/new'));
});
test('Help has Report a problem and the automatic-update switch; the backend takes only the issue query', () => {
  const core = src('shell/coreCommands.ts');
  assert.ok(core.includes("menuPath: 'Help/Report a problem'") && core.includes("openDialog('problem')"));
  assert.ok(core.includes("menuPath: 'Help/Check for updates automatically'") && core.includes('checked: () => autoCheck.value'));
  const lib = fs.readFileSync(new URL('../../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  for (const c of ['browser::open_issue_page', 'desktop::log_tail']) assert.ok(lib.includes(c), c);
});
test('the quiet update check at start runs only after explicit opt-in', () => {
  const u = src('shell/Updates.tsx');
  assert.match(u, /const AUTO_KEY = 'bs\.update\.auto\.opt-in'/);
  assert.match(u, /localStorage\.getItem\(AUTO_KEY\) === '1'/);
  assert.match(u, /catch \{ return false; \}/);
  assert.match(u, /if \(autoCheck\.peek\(\)\) setTimeout\(\(\) => \{ void check\(true\)/);
  assert.ok(!u.includes("getItem(AUTO_KEY) !== '0'"), 'the old default-on rule must not return');
  assert.ok(src('tutorial/Tutorial.tsx').includes('<UpdateNote />'), 'the Welcome card says it');
});

test('Windows WebView2 background networking and component updates are disabled for every host window', () => {
  const lib = fs.readFileSync(new URL('../../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  assert.match(lib, /fn offline_webview_args/);
  assert.match(lib, /"--disable-background-networking"/);
  assert.match(lib, /"--disable-component-update"/);
  assert.equal((lib.match(/offline_webview_args\(&mut cfg\)/g) ?? []).length, 2, 'main and browser-mode host');
});

test('automatic update checks default off, ignore the old ambiguous key, and honour explicit opt-in', async () => {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: key => storage.has(key) ? storage.get(key) : null,
    setItem: (key, value) => storage.set(key, String(value)),
  };
  const vite = await createServer({ root: path.join(here, '..'), appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
  let loadCount = 0;
  async function load() {
    return vite.ssrLoadModule(`/src/shell/Updates.tsx?offline-test=${++loadCount}`);
  }
  try {
    let U = await load();
    assert.equal(U.autoCheck.peek(), false, 'clean profile');

    storage.set('bs.update.auto', '1');
    U = await load();
    assert.equal(U.autoCheck.peek(), false, 'old stored value cannot prove opt-in');

    storage.set('bs.update.auto.opt-in', '1');
    U = await load();
    assert.equal(U.autoCheck.peek(), true, 'explicit new opt-in');

    U.setAutoCheck(false);
    assert.equal(storage.get('bs.update.auto.opt-in'), '0');
    U = await load();
    assert.equal(U.autoCheck.peek(), false, 'explicit opt-out is remembered');
  } finally {
    await vite.close();
    delete globalThis.localStorage;
  }
});
