// LED resistor: series resistor for a supply, an LED (or a string) and a target current.
// The LED model is the engine's own: IS from vf at if_test, N and RS by colour (docs/DEVICES.md), so the calculator
// and a simulation of the placed circuit agree. Method: Ohm's law across the resistor, R = (Vs - N Vf) / I (the
// common LED resistor formula of every LED datasheet), with the forward voltage taken at the working current.
import { register, type CalcDef, type CalcState, type Solved, type Visual, type CalcContext } from '../types';
import { placePins, defaultVariant } from '../../editor/symbols/catalog';
import type { Op } from '../../editor/docops';
import { ledDefaults } from '../adv/led/model';
import { tr, trf } from '@/i18n/tr';

type Pt = [number, number];

/* ---------- small shared helpers (every calculator file keeps its own copy: a file here is self-contained) ---------- */
const E24 = [1.0, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 2.0, 2.2, 2.4, 2.7, 3.0, 3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1];
const E12 = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
const E96 = '1.00 1.02 1.05 1.07 1.10 1.13 1.15 1.18 1.21 1.24 1.27 1.30 1.33 1.37 1.40 1.43 1.47 1.50 1.54 1.58 1.62 1.65 1.69 1.74 1.78 1.82 1.87 1.91 1.96 2.00 2.05 2.10 2.15 2.21 2.26 2.32 2.37 2.43 2.49 2.55 2.61 2.67 2.74 2.80 2.87 2.94 3.01 3.09 3.16 3.24 3.32 3.40 3.48 3.57 3.65 3.74 3.83 3.92 4.02 4.12 4.22 4.32 4.42 4.53 4.64 4.75 4.87 4.99 5.11 5.23 5.36 5.49 5.62 5.76 5.90 6.04 6.19 6.34 6.49 6.65 6.81 6.98 7.15 7.32 7.50 7.68 7.87 8.06 8.25 8.45 8.66 8.87 9.09 9.31 9.53 9.76'.split(' ').map(Number);
const SERIES: Record<string, number[]> = { E12, E24, E96 };
/** the standard values of a series around x: [below or equal, above or equal] (the same value twice when x is one) */
function around(x: number, series: string): [number, number] {
  if (!(x > 0) || !isFinite(x)) return [x, x];
  const m = SERIES[series] ?? E24;
  const dec = Math.floor(Math.log10(x) + 1e-12);
  const vals: number[] = [];
  for (let d = dec - 1; d <= dec + 1; d++) for (const k of m) vals.push(+(k * Math.pow(10, d)).toPrecision(6));
  let lo = vals[0], hi = vals[vals.length - 1];
  for (const v of vals) { if (v <= x * (1 + 1e-9)) lo = v; }
  for (let i = vals.length - 1; i >= 0; i--) { if (vals[i] >= x * (1 - 1e-9)) hi = vals[i]; }
  return [lo, hi];
}
const nearest = (x: number, series: string) => { const [lo, hi] = around(x, series); return Math.abs(Math.log(x / lo)) <= Math.abs(Math.log(hi / x)) ? lo : hi; };
const PREFIX: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u'], [1e-9, 'n'], [1e-12, 'p']];
function fmt(v: number, unit = ''): string {
  if (!isFinite(v)) return '-';
  if (v === 0) return '0 ' + unit;
  const a = Math.abs(v);
  const [m, p] = PREFIX.find(([k]) => a >= k * 0.9995) ?? PREFIX[PREFIX.length - 1];
  return `${+(v / m).toPrecision(3)} ${p}${unit}`;
}
const num = (v: number, d = 3) => +v.toPrecision(d);

/* ---------- LED model: exactly what the engine builds from vf at if_test and the colour's N and RS ---------- */
const VT = 1.380649e-23 * 300.15 / 1.602176634e-19; // tnom 27 C
const COLOUR: Record<string, [n: number, rs: number]> = { red: [1.9, 2], orange: [1.9, 2], yellow: [1.9, 2], green: [2.0, 2], blue: [2.6, 2], white: [2.6, 2], uv: [2.6, 2], ir: [1.6, 1] };
function ledModel(vf0: number, i0: number, colour: string) {
  const [n, rs] = COLOUR[colour] ?? COLOUR.red;
  const is = i0 / (Math.exp((vf0 - i0 * rs) / (n * VT)) - 1);
  return { n, rs, is, v: (i: number) => n * VT * Math.log(i / is + 1) + i * rs };
}
/** the current of the string with the resistor r: Vs = cnt V(I) + I r, by bisection on the (monotone) difference */
function currentWith(vs: number, cnt: number, r: number, m: { v: (i: number) => number }): number {
  let lo = 0, hi = Math.max(vs / Math.max(r, 1e-9), 1e-9) * 1.0001 + 1e-9;
  for (let k = 0; k < 200; k++) { const mid = (lo + hi) / 2; if (cnt * m.v(mid) + mid * r > vs) hi = mid; else lo = mid; }
  return (lo + hi) / 2;
}
const RATINGS = [0.1, 0.125, 0.25, 0.5, 1, 2, 3, 5];

function solve(s: CalcState): Solved {
  const vs = s.v.vs, vf0 = s.v.vf, i0 = Math.max(s.v.ift, 1e-6), cnt = Math.min(50, Math.max(1, Math.round(s.v.count)));
  const series = s.c.series || 'E24';
  const m = ledModel(vf0, i0, s.c.color || 'red');
  const v: Record<string, number> = { ...s.v, count: cnt };
  let iT: number, rExact: number;
  const warnings: string[] = [];
  if (s.v.count > 50) warnings.push('At most 50 LEDs in one string.');
  if (s.solve === 'i') {
    rExact = Math.max(s.v.r, 1e-6);
    iT = currentWith(vs, cnt, rExact, m);
    v.i = iT;
  } else {
    iT = Math.max(s.v.i, 1e-7);
    rExact = (vs - cnt * m.v(iT)) / iT;
  }
  const vfT = m.v(iT);
  if (rExact <= 0) {
    warnings.push(trf('Supply {vs} is below the string voltage {vf} at {i}. Raise the supply or use fewer LEDs in series.', { vs: fmt(vs, 'V'), vf: fmt(cnt * vfT, 'V'), i: fmt(iT, 'A') }));
    rExact = 0;
  }
  const [lo, hi] = rExact > 0 ? around(rExact, series) : [0, 0];
  const rStd = rExact > 0 ? nearest(rExact, series) : 0;
  const rUsed = s.solve === 'i' ? rExact : rStd;
  const iAct = rUsed > 0 ? currentWith(vs, cnt, rUsed, m) : 0;
  const vfAct = m.v(iAct);
  const pR = iAct * iAct * rUsed;
  const pLed = iAct * vfAct;
  const pTot = vs * iAct;
  if (s.solve !== 'i') v.r = rStd;
  const rating = RATINGS.find(x => x >= pR * 2) ?? RATINGS[RATINGS.length - 1];
  if (pR > 0.25) warnings.push(trf('Resistor {p} is above the 0.25 W of a quarter-watt part. Use a {rating} resistor or lower the supply.', { p: fmt(pR, 'W'), rating: fmt(rating, 'W') }));
  else if (pR > 0.125) warnings.push(trf('Resistor {p}. A 1/8 W part runs hot, use 1/4 W or larger.', { p: fmt(pR, 'W') }));
  if (iAct > 0.03) warnings.push(trf("Current {i} is above the 20 to 30 mA of an indicator LED. Check the LED's absolute maximum current.", { i: fmt(iAct, 'A') }));
  if (rExact > 0 && s.solve !== 'i' && Math.abs(iAct / iT - 1) > 0.1) warnings.push(trf('Nearest {series} value gives {i}, {pct} % off target. Use E96 or two resistors in series.', { series, i: fmt(iAct, 'A'), pct: Math.round(Math.abs(iAct / iT - 1) * 100) }));
  if (cnt * vfT > vs * 0.9 && rExact > 0) warnings.push('The LEDs drop over 90 % of the supply, so the current follows the supply and Vf closely. A current source holds it steadier.');
  const designing = s.solve !== 'i';
  const outputs = [
    designing ? { label: 'Standard value', value: rStd, unit: 'Ω', accent: true } : { label: 'LED current', value: iAct, unit: 'A', accent: true },
    ...(designing ? [{ label: 'Exact value', value: rExact, unit: 'Ω' }] : []),
    ...(!designing || !(rExact > 0) || lo === hi ? [] : [{ label: trf('Neighbours in {series}', { series }), value: lo, unit: 'Ω', text: `${fmt(lo, 'Ω')}${tr(' and ')}${fmt(hi, 'Ω')}` }]),
    ...(designing ? [{ label: 'Current with it', value: iAct, unit: 'A' }] : []),
    { label: 'Vf per LED', value: vfAct, unit: 'V' },
    { label: 'Resistor power', value: pR, unit: 'W' },
    { label: 'Resistor rating', value: rating, unit: 'W', text: pR > 0 ? trf('at least {rating}', { rating: fmt(rating, 'W') }) : '-' },
    { label: 'LED power', value: cnt * pLed, unit: 'W' },
    { label: 'Supply power', value: pTot, unit: 'W' },
  ];
  return { v, outputs, warnings, extra: { m, cnt, rExact, rStd, rUsed, iAct, iT, vfAct, series, colour: s.c.color || 'red', pR } };
}

function visuals(s: CalcState, r: Solved): Visual[] {
  const { m, cnt, rUsed, iAct, vfAct } = r.extra;
  const vs = s.v.vs;
  const imax = Math.max(iAct * 2.2, 1e-3);
  const vtop = Math.min(m.v(imax), vs / cnt) * 1.02;
  const curve: [number, number][] = [];
  for (let k = 0; k <= 80; k++) { const vv = vtop * (0.5 + 0.5 * k / 80); const i = m.is * (Math.exp((vv - 0) / (m.n * VT)) - 1); /* terminal v with series rs: solve i by fixed point */
    let ii = i; for (let q = 0; q < 40; q++) ii = m.is * (Math.exp((vv - ii * m.rs) / (m.n * VT)) - 1);
    if (ii <= imax) curve.push([vv, ii]); }
  const load: [number, number][] = [];
  if (rUsed > 0) for (let k = 0; k <= 40; k++) { const vv = vtop * (0.5 + 0.5 * k / 40); const i = (vs - cnt * vv) / rUsed; if (i >= 0 && i <= imax) load.push([vv, i]); }
  // circuit sketch: supply, resistor, LED (drawn once, with the count written beside it)
  const h = 130;
  let svg = `<g fill="none" stroke="#888" stroke-width="2" stroke-linecap="square">`;
  svg += `<path d="M40 20H110M170 20H200V44M200 84V110H40V76M40 34V44"/><circle cx="40" cy="60" r="16" stroke="#6E6E6E"/><path d="M34 54h12M40 48v12M34 70h12"/>`;
  svg += `<rect x="110" y="10" width="60" height="20" stroke="#FF6B00"/><path d="M190 44h20L200 64zM190 64h20M200 64V84" stroke="#FFE14D"/><path d="M212 48l8-8M218 54l8-8" stroke="#FFE14D"/></g>`;
  svg += `<text x="60" y="64" fill="#888" font-size="12" font-family="monospace">${fmt(vs, 'V')}</text>`;
  svg += `<text x="140" y="46" fill="#FF6B00" font-size="12" font-family="monospace" text-anchor="middle">${fmt(rUsed, 'Ω')}</text>`;
  svg += `<text x="232" y="68" fill="#FFE14D" font-size="12" font-family="monospace">${cnt > 1 ? cnt + ' LEDs' : 'LED'}</text><text x="232" y="84" fill="#888" font-size="12" font-family="monospace">${fmt(iAct, 'A')}</text>`;
  return [
    { kind: 'schematic', title: 'Circuit', svg, w: 300, h },
    { kind: 'xy', title: 'LED current against voltage', xLabel: 'LED voltage (V)', yLabel: 'Current (A)', series: [{ name: 'LED', pts: curve, color: '#FFE14D' }, { name: 'Resistor line', pts: load, color: '#3B82F6' }], markers: [{ x: vfAct, y: iAct, label: fmt(iAct, 'A') }] },
  ];
}

/* ---------- placing the circuit ---------- */
const pins = (type: string, at: Pt, rot: number, p?: Record<string, any>, variant?: string) => placePins(type, variant ?? defaultVariant(type), at, { r: rot, m: false }, p) as Pt[];
function placeOps(s: CalcState, r: Solved, ctx: CalcContext): Op[] {
  const [ox, oy] = ctx.placeAt, cnt = r.extra.cnt as number;
  const ops: Op[] = [];
  const yl = oy + 4 + 6 * (cnt - 1) + 2, yg = yl + 2;
  ops.push({ op: 'add', part: { id: 'V_LED', type: 'vdc', at: [ox, oy + 2], p: { v: s.v.vs } } });
  ops.push({ op: 'add', part: { id: 'R_LED', type: 'res', at: [ox + 4, oy], p: { r: r.extra.rUsed } } });
  for (let k = 0; k < cnt; k++) ops.push({ op: 'add', part: { id: `D_LED${k + 1}`, type: 'led', at: [ox + 6, oy + 4 + 6 * k], rot: 1, p: { color: r.extra.colour, vf: s.v.vf, if_test: s.v.ift } } });
  ops.push({ op: 'add', part: { id: 'GND_LED', type: 'gnd', at: [ox + 3, yg] } });
  const w = (a: Pt, b: Pt): Op => ({ op: 'wire', a, b });
  ops.push(w([ox, oy], [ox + 2, oy]), w([ox + 6, oy], [ox + 6, oy + 2]));
  for (let k = 0; k + 1 < cnt; k++) ops.push(w([ox + 6, oy + 6 + 6 * k], [ox + 6, oy + 8 + 6 * k]));
  ops.push(w([ox + 6, yl], [ox + 6, yg]), w([ox + 6, yg], [ox + 3, yg]), w([ox + 3, yg], [ox, yg]), w([ox, oy + 4], [ox, yg]));
  ops.push({ op: 'probe', probe: { label: 'I LED', kind: 'i', part: 'D_LED1' } });
  return ops;
}

const def: CalcDef = {
  id: 'led', title: 'LED resistor', group: 'Parts',
  icon: '<path d="M5 15h6M19 15h6"/><path d="M11 9l8 6-8 6z"/><path d="M19 9v12"/><path d="M15 6l3-4M19 7l3-4"/>',
  blurb: 'Series resistor for a supply, an LED or a string of LEDs and the current you want, with the nearest standard value and what it dissipates.',
  keywords: ['led', 'resistor', 'series', 'forward voltage', 'current limit', 'indicator', 'diode', 'e24', 'e12'],
  choices: [
    { key: 'color', label: 'LED colour', value: 'red', options: ['red', 'orange', 'yellow', 'green', 'blue', 'white', 'uv', 'ir'].map(x => ({ value: x, label: x })) },
    { key: 'series', label: 'Resistor series', value: 'E24', options: [{ value: 'E12', label: 'E12' }, { value: 'E24', label: 'E24' }, { value: 'E96', label: 'E96' }] },
  ],
  fields: [
    { key: 'vs', label: 'Supply voltage', unit: 'V', value: 5, min: 0, max: 1000, note: 'The voltage across the resistor and the LEDs together.' },
    { key: 'vf', label: 'LED forward voltage', unit: 'V', value: 2.0, min: 0.5, max: 10, from: 'part:vf', note: 'At the LED test current below. Red about 2, green 2.1, blue and white 3.2.' },
    { key: 'ift', label: 'LED test current', unit: 'A', units: [['mA', 1e-3], ['A', 1]], value: 0.02, min: 1e-5, max: 5, from: 'part:if_test', note: 'The current the datasheet gives the forward voltage at.' },
    { key: 'count', label: 'LEDs in series', unit: '', value: 1, min: 1, max: 20 },
    { key: 'i', label: 'LED current', unit: 'A', units: [['mA', 1e-3], ['A', 1]], value: 0.01, min: 1e-6, max: 5, solvable: true, note: 'The current you want, or the current a given resistor gives when this field is solved.' },
    { key: 'r', label: 'Resistor', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3]], value: 330, min: 0.01, solvable: true, note: 'Solved to the nearest standard value, or the resistor you have when the current is solved.' },
  ],
  solveDefault: 'r',
  solve,
  formulas: s => ({
    title: 'Formulas', items: [
      { lhs: 'R', num: 'Vs − N · Vf', den: 'I' },
      { lhs: 'Vf(I)', num: 'n · Vt · ln(I / IS + 1) + I · Rs' },
      { lhs: 'P(R)', num: 'I² · R' },
      { lhs: 'P(LED)', num: 'Vf · I' },
      { text: 'Vf is taken at the working current from the datasheet value at the test current, with the LED model of the simulator.' },
    ],
  }),
  visuals,
  actions: [
    { id: 'place', label: 'Place as circuit', primary: true, ops: placeOps, open: { view: 'schematic', live: true, note: 'Placed the supply, the resistor and the LED string with a probe on the LED current. The live view runs it.' } },
    {
      id: 'apply', label: 'Apply to the selected resistor', when: (_s, c) => c.selection.some(p => p.type === 'res'),
      ops: (_s, r, c) => c.selection.filter(p => p.type === 'res').map(p => ({ op: 'set', id: p.id, key: 'r', value: r.extra.rUsed } as Op)),
    },
  ],
  advanced: {
    load: () => import('../adv/led/view'),
    defaults: ledDefaults,
    links: [{ simple: 'vs', adv: 'vsNom' }, { simple: 'vf', adv: 'vfTyp' }, { simple: 'ift', adv: 'ift' }, { simple: 'count', adv: 'n' }, { simple: 'i', adv: 'iT' }],
    choiceLinks: [{ simple: 'color', adv: 'color' }, { simple: 'series', adv: 'series' }],
  },
  related: ['timer555', 'opamp', 'thermal'],
  source: 'Ohm\'s law across the series resistor. LED forward voltage by the Shockley equation fitted to the datasheet Vf at the test current, as the BetterSPICE LED part does (docs/DEVICES.md). Standard values from IEC 60063.',
};
register(def);
