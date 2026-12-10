// Physical quantities as signals (1.0.0): a quantity probe ("kind": "q", `part`, `q`) reads a part's readout (a motor's
// speed, a relay's state, a thermistor's temperature) in the live view and is the engine series `@part[q]` in Simulate;
// its unit is the engine's (crates/bs-engine/src/readouts.rs `unit`, compared here key by key); a file saved before 1.0.0
// opens with its probes as they were. Run: node --test ui/tests/physical-signals.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
const here = path.dirname(fileURLToPath(import.meta.url));
const vite = await createServer({ root: path.join(here, '..'), appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
after(() => vite.close());
const D = await vite.ssrLoadModule('/src/editor/docops.ts');
const P = await vite.ssrLoadModule('/src/engine/probe.ts');
const R = await vite.ssrLoadModule('/src/panels/inspector/ext-readouts.ts');
const T = await vite.ssrLoadModule('/src/panels/analysis/tranCore.ts');
const PS = await vite.ssrLoadModule('/src/panels/analysis/probeSignals.ts');

const motor = () => ({ bsc: 1, name: 'm', sim: {}, parts: [
  { id: 'V1', type: 'vdc', pins: [[0, 0], [0, 4]], p: { v: 12 } },
  { id: 'M1', type: 'dcmotor', pins: [[8, 0], [8, 4]], p: {} },
  { id: 'G1', type: 'gnd', pins: [[0, 4]] }], wires: [[0, 0, 8, 0], [0, 4, 8, 4]], labels: [],
  probes: [{ label: 'rpm M1', kind: 'q', part: 'M1', q: 'rpm', value: true }, { label: 'I M1', kind: 'i', part: 'M1' }] });

test('a quantity probe reads the part readout of the frame, in its unit', () => {
  const d = D.normalizeDoc(motor());
  const q = d.probes[0];
  assert.equal(q.kind, 'q');
  const f = { t: 0, nodeV: [0, 12], pinI: [[-0.05, 0.05], [0.05, -0.05], [0]], netOfPoint: new Map(), extra: { M1: { rpm: 2987.5, angle: 720 } } };
  assert.equal(P.probeValue(q, f, d), 2987.5);
  assert.equal(P.probeUnit(q, d), 'rpm');
  assert.equal(P.probeUnit({ label: 'a', kind: 'q', part: 'M1', q: 'angle' }, d), '°');
  assert.equal(P.probeUnit(d.probes[1], d), 'A');
  // a readout the frame does not have, a bypassed part: no number
  assert.ok(Number.isNaN(P.probeValue({ label: 'x', kind: 'q', part: 'M1', q: 'nope' }, f, d)));
  const by = { ...d, parts: d.parts.map(p => (p.id === 'M1' ? { ...p, bypass: 'open' } : p)) };
  assert.ok(Number.isNaN(P.probeValue(q, f, by)));
  assert.equal(P.probeBypass(q, by), 'open');
});

test('Simulate reads a quantity probe from the engine series @part[q]', () => {
  const d = D.normalizeDoc(motor());
  assert.deepEqual(T.probeSeries(d.probes[0], d, null), { a: '@M1[rpm]', b: null });
  assert.deepEqual(T.requestNames(d.probes, d, null), ['@M1[rpm]', 'I(M1)']);
  const col = new Float64Array([0, 1500, 3000]);
  const v = T.probeFromSeries(d.probes[0], d, null, n => (n === '@M1[rpm]' ? col : null), 3);
  assert.deepEqual(Array.from(v), [0, 1500, 3000]);
  // a probe of a part that is gone resolves to nothing (the run lists it as missing)
  assert.deepEqual(T.probeSeries({ label: 'x', kind: 'q', part: 'M9', q: 'rpm' }, d, null), { a: null, b: null });
  // "All signals": the engine signal is that probe's trace
  const s = { name: 'rpm M1', unit: 'rpm', values: col };
  const m = PS.probeSignalMap([{ name: 'V(N@0,0)', unit: 'V', values: new Float64Array(3) }, { name: '@M1[rpm]', unit: 'rpm', values: col }], [{ s, kind: 'Q' }]);
  assert.equal(m.get('@M1[rpm]'), s);
});

test('the probe op makes a quantity probe, named after the key and the part, its value shown', () => {
  const d = D.normalizeDoc(motor());
  const r = D.applyOp(d, { op: 'probe', probe: { kind: 'q', part: 'M1', q: 'angle' } });
  const p = r.doc.probes.at(-1);
  assert.equal(p.label, 'angle M1');
  assert.equal(p.kind, 'q');
  assert.equal(p.q, 'angle');
  assert.equal(p.value, true);
  assert.equal(p.at, undefined);
  const r2 = D.applyOp(r.doc, { op: 'probe', probe: { kind: 'q', part: 'M1', q: 'angle', value: false } });
  assert.equal(r2.doc.probes.at(-1).label, 'angle M1 2');
  assert.equal(r2.doc.probes.at(-1).value, undefined);
  assert.throws(() => D.applyOp(d, { op: 'probe', probe: { kind: 'q', part: 'M9', q: 'rpm' } }), /needs "part"/);
  assert.throws(() => D.applyOp(d, { op: 'probe', probe: { kind: 'q', part: 'M1' } }), /needs "q"/);
  // renaming the part takes its quantity probes along, deleting it removes them
  const ren = D.applyOp(r.doc, { op: 'set', id: 'M1', key: 'id', value: 'M7' });
  assert.ok(ren.doc.probes.filter(x => x.kind === 'q').every(x => x.part === 'M7'));
  const del = D.applyOp(r.doc, { op: 'del', ids: ['M1'] });
  assert.equal(del.doc.probes.filter(x => x.kind === 'q').length, 0);
});

test('multi-pin current probes expose every engine pin-name alias used by tools', () => {
  const doc = D.normalizeDoc({
    bsc: 1, name: 'bridge aliases', sim: {},
    parts: [{ id: 'U1', type: 'hbridge2', variant: 'in_in', pins: [[0, 0], [0, 4], [0, 8], [0, 12], [4, 16], [8, 16], [12, 16], [16, 16], [20, 0], [20, 12], [10, 20]] }],
    wires: [], labels: [],
    probes: [
      { label: 'first pin', kind: 'i', part: 'U1', pin: 0 },
      { label: 'AIN2 current', kind: 'i', part: 'U1', pin: 1 },
    ],
  });
  const firstName = T.probeEngineNames(doc.probes[0], doc, null);
  assert.ok(firstName.includes('I(U1.'));
  assert.ok(firstName.includes('I(U1.AIN1)'));
  assert.ok(firstName.includes('I(U1.1)'));
  const second = T.probeEngineNames(doc.probes[1], doc, null);
  assert.ok(second.includes('I(U1.#1)') === false, '内部引用本身不应冒充引擎系列名');
  assert.ok(second.includes('I(U1.AIN2)'));
  assert.ok(second.includes('I(U1.ain2)'));
  assert.ok(second.includes('I(U1.2)'));
});

test('differential probes never expose either single-ended net as their alias', () => {
  const doc = D.normalizeDoc({
    bsc: 1, name: 'differential alias guard', sim: {},
    parts: [], wires: [], labels: [],
    probes: [{ label: 'VIN-VOUT', kind: 'vd', at: [2, 2], ref: [8, 2] }],
  });
  const netMap = { netOfPoint: { '2,2': 1, '8,2': 2 }, netNames: ['0', 'VIN', 'VOUT'] };
  assert.deepEqual(T.probeSeries(doc.probes[0], doc, netMap), { a: 'V(VIN)', b: 'V(VOUT)' });
  assert.deepEqual(T.probeEngineNames(doc.probes[0], doc, netMap), []);
});

test('saved and opened again: the quantity probe stays as it was', () => {
  const d = D.normalizeDoc(motor());
  const again = D.normalizeDoc(JSON.parse(JSON.stringify(d)));
  assert.deepEqual(again.probes, d.probes);
  // a "q" probe without its key cannot read anything: it opens as the part's current probe, as before 1.0.0
  const half = D.normalizeDoc({ ...motor(), probes: [{ label: 'x', kind: 'q', part: 'M1' }] });
  assert.equal(half.probes[0].kind, 'i');
});

test('files saved before 1.0.0 open with their probes unchanged (tests/compat)', () => {
  const dir = path.join(here, '..', '..', 'tests', 'compat', 'files');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.bsc'));
  assert.ok(files.length >= 40);
  let probes = 0;
  for (const f of files) {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const doc = D.normalizeDoc(JSON.parse(JSON.stringify(raw)));
    for (const [k, p] of (raw.probes ?? []).entries()) {
      probes++;
      assert.notEqual(doc.probes[k].kind, 'q', `${f} ${p.label}`);
      // the kind is what the pre-1.0.0 rule gives: kept when v / vd / i, else from its fields
      const want = p.kind === 'v' || p.kind === 'vd' || p.kind === 'i' ? p.kind : p.part && !p.at ? 'i' : p.at && p.ref ? 'vd' : 'v';
      assert.equal(doc.probes[k].kind, want, `${f} ${p.label}`);
      assert.equal(doc.probes[k].label, p.label);
    }
  }
  assert.ok(probes > 50, `${probes} probes`);
});

test('every readout unit is the engine one (crates/bs-engine/src/readouts.rs)', () => {
  const src = fs.readFileSync(path.join(here, '..', '..', 'crates', 'bs-engine', 'src', 'readouts.rs'), 'utf8');
  const body = src.slice(src.indexOf('pub fn unit('), src.indexOf('/// Every readout of `c`'));
  const byType = [...body.matchAll(/\("([^"]+)"(?:\s*\|\s*"([^"]+)")*(?:\s*\|\s*"([^"]+)")*,\s*((?:"[^"]+"\s*\|?\s*)+)\)\s*=>\s*return\s*"([^"]*)"/g)];
  const engine = new Map();
  for (const m of byType) {
    const types = m[0].slice(1, m[0].indexOf(',')).split('|').map(x => x.trim().replace(/"/g, ''));
    const keys = m[4].split('|').map(x => x.trim().replace(/"/g, '')).filter(Boolean);
    for (const t of types) for (const k of keys) engine.set(`${t}/${k}`, m[5]);
  }
  const generic = body.slice(body.indexOf('match key {'));
  for (const m of generic.matchAll(/((?:"[^"]+"\s*\|?\s*)+)=>\s*"([^"]*)"/g)) {
    for (const k of m[1].split('|').map(x => x.trim().replace(/"/g, '')).filter(Boolean)) engine.set(`*/${k}`, m[2]);
  }
  assert.ok(engine.size > 60, `${engine.size} engine entries`);
  const unitOf = (t, k) => engine.get(`${t}/${k}`) ?? engine.get(`*/${k}`) ?? '';
  // every key the UI names, for the types the UI singles out and for a plain part
  const cases = [];
  for (const [t, keys] of Object.entries(R.PHYSICAL)) for (const k of keys) cases.push([t, k]);
  for (const k of ['state', 'a', 'i_coil', 'rpm', 'torque', 'angle', 'back_emf', 'tj', 'T', 'r', 'lux', 'i_ph', 'energy', 'f_osc', 'f', 'p', 'v', 'emf', 'force', 'speed', 'dT', 'x']) cases.push(['x', k]);
  for (const [t, k] of [['lamp', 'T'], ['hall', 'b'], ['solar', 'g'], ['display', 'r'], ['ws2812', 'g'], ['xfmr_wdg', 'B'], ['xfmr_wdg', 'Flux'], ['solenoid', 'x']]) cases.push([t, k]);
  const bad = cases.filter(([t, k]) => R.readoutUnit(t, k) !== unitOf(t, k)).map(([t, k]) => `${t}.${k}: UI "${R.readoutUnit(t, k)}" engine "${unitOf(t, k)}"`);
  assert.deepEqual(bad, []);
  assert.equal(R.readoutUnit('dcmotor', 'rpm'), 'rpm');
  assert.equal(R.readoutUnit('lamp', 'T'), 'K');
  assert.equal(R.readoutUnit('ntc', 'T'), '°C');
  assert.equal(R.qtyProbeLabel('M1', 'rpm'), 'rpm M1');
});
