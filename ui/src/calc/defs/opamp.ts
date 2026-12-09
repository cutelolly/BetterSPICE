// Op-amp gain: inverting, non-inverting, difference and summing (two inputs) stages with resistor pairs from the
// standard series and the closed-loop bandwidth from the gain-bandwidth product. Textbook ideal-op-amp gain
// (Horowitz and Hill, Art of Electronics, ch. 4) with the single-pole model of a compensated op-amp:
//   Aol(f) = A0 / (1 + j f A0 / GBW)  ->  H(f) = G / (1 + NG / Aol(f)),  fc = GBW / NG
// NG is the noise gain 1 / beta, the factor the feedback network gives the op-amp's own error.
import { register, type CalcDef, type CalcOpen, type CalcState, type Solved, type Visual, type CalcContext } from '../types';
import { placePins, defaultVariant } from '../../editor/symbols/catalog';
import type { Op } from '../../editor/docops';
import { defaults as advDefaults } from '../adv/opamp/defaults';
import { tr, trf } from '@/i18n/tr';

type Pt = [number, number];
const E12 = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
const E24 = [1.0, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 2.0, 2.2, 2.4, 2.7, 3.0, 3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1];
const E96 = '1.00 1.02 1.05 1.07 1.10 1.13 1.15 1.18 1.21 1.24 1.27 1.30 1.33 1.37 1.40 1.43 1.47 1.50 1.54 1.58 1.62 1.65 1.69 1.74 1.78 1.82 1.87 1.91 1.96 2.00 2.05 2.10 2.15 2.21 2.26 2.32 2.37 2.43 2.49 2.55 2.61 2.67 2.74 2.80 2.87 2.94 3.01 3.09 3.16 3.24 3.32 3.40 3.48 3.57 3.65 3.74 3.83 3.92 4.02 4.12 4.22 4.32 4.42 4.53 4.64 4.75 4.87 4.99 5.11 5.23 5.36 5.49 5.62 5.76 5.90 6.04 6.19 6.34 6.49 6.65 6.81 6.98 7.15 7.32 7.50 7.68 7.87 8.06 8.25 8.45 8.66 8.87 9.09 9.31 9.53 9.76'.split(' ').map(Number);
const SERIES: Record<string, number[]> = { E12, E24, E96 };
/** every standard value of a series from `lo` to `hi` ohms */
function values(series: string, lo: number, hi: number): number[] {
  const m = SERIES[series] ?? E24, out: number[] = [];
  for (let d = Math.floor(Math.log10(lo)) - 1; d <= Math.ceil(Math.log10(hi)); d++) for (const k of m) { const v = +(k * Math.pow(10, d)).toPrecision(6); if (v >= lo * (1 - 1e-9) && v <= hi * (1 + 1e-9)) out.push(v); }
  return out;
}
const nearestIn = (x: number, list: number[]) => list.reduce((b, v) => Math.abs(Math.log(v / x)) < Math.abs(Math.log(b / x)) ? v : b, list[0]);
const PREFIX: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u'], [1e-9, 'n'], [1e-12, 'p']];
function fmt(v: number, unit = ''): string {
  if (!isFinite(v)) return '-';
  if (v === 0) return '0 ' + unit;
  const a = Math.abs(v);
  const [m, p] = PREFIX.find(([k]) => a >= k * 0.9995) ?? PREFIX[PREFIX.length - 1];
  return `${+(v / m).toPrecision(3)} ${p}${unit}`;
}
const par = (a: number, b: number) => a * b / (a + b);

/** The ideal gain of the stage from its main input (the one that carries the signal in the placed circuit). */
export function idealGain(mode: string, r1: number, rf: number): number {
  return mode === 'noninverting' ? 1 + rf / r1 : mode === 'difference' ? rf / r1 : -rf / r1;
}
/** The noise gain 1 / beta that sets the bandwidth. */
export function noiseGain(mode: string, r1: number, rf: number, r2 = r1): number {
  return mode === 'summing' ? 1 + rf / par(r1, r2) : 1 + rf / r1;
}
/** Closed loop transfer with a single-pole op-amp (complex). */
export function closedLoop(g: number, ng: number, a0: number, gbw: number, f: number): [number, number] {
  // H = g / (1 + ng/a0 + j f ng / gbw)
  const re = 1 + ng / a0, im = f * ng / gbw, d = re * re + im * im;
  return [g * re / d, -g * im / d];
}
/** resistor pairs R1 and Rf from a series whose gain is nearest the target, 1 kΩ to 100 kΩ */
export function bestPairs(target: number, mode: string, series: string, n = 6, prefer = 10e3) {
  const list = values(series, 1e3, 1e5), want = mode === 'noninverting' ? target - 1 : target;
  const out: { r1: number; rf: number; gain: number; err: number }[] = [];
  if (want <= 0) return out;
  for (const r1 of list) {
    const rf = nearestIn(want * r1, list);
    const gain = mode === 'noninverting' ? 1 + rf / r1 : rf / r1;
    out.push({ r1, rf, gain, err: (gain / target - 1) * 100 });
  }
  // equal errors: the pair whose R1 is nearest the one the user has in mind (default 10 kΩ), spread over the decades
  out.sort((a, b) => Math.abs(Math.abs(a.err) - Math.abs(b.err)) > 1e-6 ? Math.abs(a.err) - Math.abs(b.err) : Math.abs(Math.log(a.r1 / prefer)) - Math.abs(Math.log(b.r1 / prefer)));
  const seen = new Set<string>();
  return out.filter(p => { const k = p.r1 + '/' + p.rf; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, n);
}

function solve(s: CalcState): Solved {
  const mode = s.c.tab || 'inverting', series = s.c.series || 'E24';
  const v: Record<string, number> = { ...s.v };
  const warnings: string[] = [];
  const r1 = s.v.r1, r2 = mode === 'summing' ? s.v.r2 : r1;
  let pairs: ReturnType<typeof bestPairs> = [];
  if (s.solve === 'rf') {
    const want = mode === 'noninverting' ? s.v.gain - 1 : s.v.gain;
    if (want <= 0) { warnings.push('A non-inverting stage cannot have a gain under 1.'); v.rf = r1; }
    else v.rf = want * r1;
    pairs = bestPairs(s.v.gain, mode, series, 6, r1);
  }
  const rf = v.rf;
  const g = idealGain(mode, r1, rf);
  const ng = noiseGain(mode, r1, rf, r2);
  const gbw = s.v.gbw, a0 = s.v.a0;
  const fc = gbw / ng;
  const gErr = ng / a0 * 100;
  let rfStd = rf;
  if (s.solve === 'rf') {
    rfStd = nearestIn(rf, values(series, 1, 1e8));
    v.gain = Math.abs(g);
  } else v.gain = Math.abs(g);
  const gStd = idealGain(mode, r1, rfStd);
  const zin = mode === 'inverting' ? r1 : mode === 'summing' ? r1 : mode === 'difference' ? 2 * r1 : Infinity;
  if (Math.min(r1, rf) < 1e3) warnings.push('A resistor under 1 kΩ loads the output hard. Scale both resistors up by the same factor.');
  if (Math.max(r1, rf) > 1e6) warnings.push('A resistor over 1 MΩ adds noise and makes the input bias current matter. Scale both down.');
  if (fc < 20e3) warnings.push(trf('The bandwidth is {fc}. A signal near it loses gain and shifts in phase. Use an op-amp with more gain-bandwidth.', { fc: fmt(fc, 'Hz') }));
  if (gErr > 1) warnings.push(trf('The finite open-loop gain costs {err} % of the gain. Use an op-amp with more DC gain or a lower stage gain.', { err: +gErr.toPrecision(2) }));
  if (mode === 'summing' && Math.abs(r1 - r2) / r1 > 0.5) warnings.push(trf('R1 and R2 differ by {pct} %. Input 1 is weighted {w1} V/V and input 2 {w2} V/V. Use equal resistors for an equal sum.', { pct: Math.round(Math.abs(r2 / r1 - 1) * 100), w1: +(-rf / r1).toPrecision(3), w2: +(-rf / r2).toPrecision(3) }));
  const outputs: Solved['outputs'] = [
    { label: 'Gain', value: g, unit: 'V/V', accent: true },
    { label: 'Gain in dB', value: 20 * Math.log10(Math.abs(g)), unit: 'dB' },
    ...(s.solve === 'rf' ? [{ label: 'Rf exact', value: rf, unit: 'Ω' }, { label: trf('Rf nearest {series}', { series }), value: rfStd, unit: 'Ω', text: trf('{r} gives {g} V/V', { r: fmt(rfStd, 'Ω'), g: +Math.abs(gStd).toPrecision(4) }) }] : []),
    { label: 'Noise gain', value: ng, unit: 'V/V' },
    { label: 'Bandwidth (-3 dB)', value: fc, unit: 'Hz' },
    { label: 'Input impedance', value: zin, unit: 'Ω', text: isFinite(zin) ? fmt(zin, 'Ω') : 'the op-amp input, very high' },
    { label: 'DC gain error', value: gErr, unit: '%' },
  ];
  if (mode === 'summing') outputs.splice(2, 0, { label: 'Gain from input 2', value: -rf / r2, unit: 'V/V' });
  return { v, outputs, warnings, extra: { mode, g, ng, fc, r1, r2, rf, rfStd, gbw, a0, pairs, series, zin } };
}

function visuals(s: CalcState, r: Solved): Visual[] {
  const { g, ng, fc, gbw, a0, pairs, mode } = r.extra;
  const out: Visual[] = [{
    kind: 'bode', title: 'Closed-loop response', fStart: Math.max(fc / 1e4, 0.1), fStop: Math.max(gbw * 5, fc * 100),
    h: f => closedLoop(g, ng, a0, gbw, f),
    markers: [{ f: fc, label: `-3 dB ${fmt(fc, 'Hz')}` }, { f: gbw, label: `GBW ${fmt(gbw, 'Hz')}` }], minDb: -20 + 20 * Math.log10(Math.abs(g)) - 40,
  }];
  if (pairs.length) out.push({ kind: 'table', title: `Closest ${r.extra.series} pairs`, head: ['R1', 'Rf', 'Gain', 'Error'], rows: pairs.map((p: any) => [fmt(p.r1, 'Ω'), fmt(p.rf, 'Ω'), `${+p.gain.toPrecision(4)}`, `${p.err >= 0 ? '+' : ''}${+p.err.toFixed(2)} %`]), highlight: 0 });
  else out.push({ kind: 'schematic', title: 'Stage', svg: stageSvg(mode, r.extra), w: 300, h: 150 });
  return out;
}
function stageSvg(mode: string, e: any): string {
  const t = (x: number, y: number, txt: string, col = '#888', a = 'middle') => `<text x="${x}" y="${y}" fill="${col}" font-size="11" font-family="monospace" text-anchor="${a}">${txt}</text>`;
  let s = `<g fill="none" stroke="#888" stroke-width="2" stroke-linecap="square"><path d="M150 50v50l50-25z" stroke="#FF6B00"/><path d="M156 62h8M156 88h8M160 84v8" stroke="#888"/>`;
  s += `<path d="M200 75h40M225 75V25H110V62h40M40 62h20M100 62h10"/><rect x="60" y="54" width="40" height="16" stroke="#3B82F6"/><rect x="130" y="17" width="40" height="16" stroke="#3B82F6"/>`;
  s += `<path d="M150 88h-30v18M110 106h20" /></g>`;
  s += t(80, 48, 'R1', '#3B82F6') + t(150, 12, 'Rf', '#3B82F6') + t(80, 83, fmt(e.r1, 'Ω')) + t(150, 46, fmt(e.rf, 'Ω')) + t(240, 100, `${+e.g.toPrecision(3)} V/V`, '#FF6B00', 'end');
  void mode; return s;
}

/* ---------- placing the circuit ---------- */
const pins = (type: string, at: Pt, rot = 0, p?: Record<string, any>, variant?: string) => placePins(type, variant ?? defaultVariant(type), at, { r: rot, m: false }, p) as Pt[];
const sh = (c: Pt, dx: number, dy: number): Pt => [c[0] + dx, c[1] + dy];

/** The rails: 15 V by default, never under what the stage needs (output swing plus one volt) */
const railOf = (s: CalcState) => Math.max(s.v.vs, 3);

function placeOps(s: CalcState, r: Solved, ctx: CalcContext): Op[] {
  const e = r.extra, mode: string = e.mode, rail = railOf(s);
  const sum = mode === 'summing';
  const yL = sum ? -15 : -8;
  const c: Pt = [ctx.placeAt[0] + 26, ctx.placeAt[1] + (sum ? 19 : 12)];
  const ops: Op[] = [];
  let g = 0;
  const add = (id: string, type: string, at: Pt, rot = 0, p?: Record<string, any>, variant?: string) => ops.push({ op: 'add', part: { id, type, at, rot, p, ...(variant ? { variant } : {}) } });
  const gnd = (at: Pt) => add(`GND_OA_${++g}`, 'gnd', at);
  const w = (a: Pt, b: Pt) => ops.push({ op: 'wire', a, b });
  const chain = (...pts: Pt[]) => { for (let i = 0; i + 1 < pts.length; i++) w(pts[i], pts[i + 1]); };
  const u = (dx: number, dy: number) => sh(c, dx, dy);
  // amplitude of the test sine: a quarter of the rail at the output, at most 0.5 V in
  const gabs = Math.abs(e.g);
  const amp = +Math.min(0.5, rail * 0.25 / gabs).toPrecision(2);
  const sine = (id: string, at: Pt) => add(id, 'vsin', at, 0, { amp, freq: 1000 });
  const dc0 = (id: string, at: Pt) => add(id, 'vdc', at, 0, { v: 0 });

  add('U_OA', 'opamp', c, 0, { gbw: e.gbw, gain: e.a0 }, '5pin');
  const [pInP, pInN, pOut, pVp, pVn] = pins('opamp', c, 0, undefined, '5pin');
  // supply flags (an ideal source from the flag's net to ground)
  w(pVp, u(0, -4)); ops.push({ op: 'power', net: 'VPOS_OA', at: u(0, -4), v: rail });
  w(pVn, u(0, 4)); ops.push({ op: 'power', net: 'VNEG_OA', at: u(0, 4), rot: 2, v: -rail });
  // output, label and load
  w(pOut, u(6, 0)); ops.push({ op: 'label', name: 'OUT', at: u(6, 0) });
  w(u(6, 0), u(6, 1)); add('R_LOAD_OA', 'res', u(6, 3), 1, { r: 10e3 }); gnd(u(6, 5));
  // feedback over the top
  add('RF_OA', 'res', u(0, yL), 0, { r: e.rf });
  chain(u(6, 0), u(6, yL), u(2, yL));
  w(u(-2, yL), u(-6, yL));
  const probes: Op[] = [{ op: 'probe', probe: { label: 'V out', kind: 'v', at: u(6, 0) } }];

  if (mode === 'inverting') {
    add('R1_OA', 'res', u(-12, -3), 0, { r: e.r1 }); sine('V_IN_OA', u(-20, -1)); gnd(u(-20, 1));
    chain(u(-6, yL), u(-6, -3), u(-6, -1)); w(pInN, u(-6, -1));
    w(u(-10, -3), u(-6, -3)); w(u(-20, -3), u(-14, -3));
    w(pInP, u(-5, 1)); gnd(u(-5, 1));
    probes.push({ op: 'probe', probe: { label: 'V in', kind: 'v', at: u(-14, -3) } });
  } else if (mode === 'noninverting') {
    add('R1_OA', 'res', u(-6, 2), 1, { r: e.r1 }); gnd(u(-6, 4));
    chain(u(-6, yL), u(-6, -1), u(-6, 0)); w(pInN, u(-6, -1));
    sine('V_IN_OA', u(-20, 11)); gnd(u(-20, 13));
    chain(pInP, u(-4, 1), u(-4, 9), u(-20, 9));
    probes.push({ op: 'probe', probe: { label: 'V in', kind: 'v', at: u(-20, 9) } });
  } else if (mode === 'difference') {
    // R1 and R3 = R1 at the two inputs, R4 = Rf from the + input to ground. The sine is on the + input.
    add('R1_OA', 'res', u(-12, -3), 0, { r: e.r1 });
    add('R3_OA', 'res', u(-10, 3), 0, { r: e.r1 });
    add('R4_OA', 'res', u(-5, 6), 1, { r: e.rf });
    dc0('V_IN1_OA', u(-20, -1)); gnd(u(-20, 1));
    sine('V_IN_OA', u(-16, 6)); gnd(u(-16, 8));
    chain(u(-6, yL), u(-6, -3), u(-6, -1)); w(pInN, u(-6, -1)); w(u(-10, -3), u(-6, -3)); w(u(-20, -3), u(-14, -3));
    w(pInP, u(-5, 1)); w(u(-5, 1), u(-5, 3)); w(u(-8, 3), u(-5, 3)); w(u(-5, 3), u(-5, 4)); gnd(u(-5, 8));
    chain(u(-16, 4), u(-16, 3), u(-12, 3));
    probes.push({ op: 'probe', probe: { label: 'V in', kind: 'v', at: u(-12, 3) } });
  } else {
    // summing: R1 and R2 into the - node, sine on input 1, 0 V on input 2
    add('R1_OA', 'res', u(-12, -3), 0, { r: e.r1 });
    add('R2_OA', 'res', u(-12, -11), 0, { r: e.r2 });
    sine('V_IN_OA', u(-20, -1)); gnd(u(-20, 1));
    dc0('V_IN2_OA', u(-20, -9)); gnd(u(-20, -7));
    chain(u(-6, yL), u(-6, -11), u(-6, -3), u(-6, -1)); w(pInN, u(-6, -1));
    w(u(-10, -3), u(-6, -3)); w(u(-20, -3), u(-14, -3));
    w(u(-10, -11), u(-6, -11)); w(u(-20, -11), u(-14, -11));
    w(pInP, u(-5, 1)); gnd(u(-5, 1));
    probes.push({ op: 'probe', probe: { label: 'V in', kind: 'v', at: u(-14, -3) } });
  }
  return [...ops, ...probes];
}

const openFor = (_s: CalcState, r: Solved): CalcOpen => {
  const e = r.extra, gdb = 20 * Math.log10(Math.abs(e.g));
  const fLow = Math.min(10, e.fc / 100);
  return {
    view: 'split', analysis: { kind: 'ac', args: { source: 'V_IN_OA', fStart: fLow, fStop: Math.max(e.gbw * 3, e.fc * 30), ppd: 20 } },
    measurements: [
      { name: 'Gain', kind: 'gain', signal: 'V(OUT)', min: gdb - 0.1, max: gdb + 0.1, args: { at: fLow } },
      { name: 'Bandwidth', kind: 'bw3db', signal: 'V(OUT)', min: e.fc * 0.9, max: e.fc * 1.1 },
    ],
    note: trf('Placed the {mode} stage with a 1 kHz test sine and ran an AC analysis. The gain should read {gain} dB and the -3 dB point {fc}.', { mode: tr(e.mode), gain: +gdb.toFixed(2), fc: fmt(e.fc, 'Hz') }),
  };
};

/** a Simple value that is still the field's default (NaN: not typed, so it does not override the Advanced default) */
const ty = (k: string, x: number) => (x === def.fields.find(f => f.key === k)?.value ? NaN : x);
const def: CalcDef = {
  id: 'opamp', title: 'Op-amp gain', group: 'Parts',
  icon: '<path d="M6 4v22l20-11z"/><path d="M9 11h3M9 19h3M10.5 17.5v3"/>',
  blurb: 'Gain, input impedance and closed-loop bandwidth of inverting, non-inverting, difference and summing stages, with resistor pairs for a target gain.',
  keywords: ['op amp', 'opamp', 'operational amplifier', 'gain', 'inverting', 'non-inverting', 'difference', 'summing', 'bandwidth', 'gbw', 'feedback', 'resistor pair'],
  choices: [
    { key: 'tab', label: 'Stage', value: 'inverting', options: [{ value: 'inverting', label: 'Inverting' }, { value: 'noninverting', label: 'Non-inverting' }, { value: 'difference', label: 'Difference' }, { value: 'summing', label: 'Summing' }] },
    { key: 'series', label: 'Resistor series', value: 'E24', options: [{ value: 'E12', label: 'E12' }, { value: 'E24', label: 'E24' }, { value: 'E96', label: 'E96' }], when: s => s.solve === 'rf' },
  ],
  fields: [
    { key: 'gain', label: 'Target gain', unit: 'V/V', value: 10, min: 0.001, max: 1e5, when: s => s.solve === 'rf', note: 'Gain magnitude. Inverting and difference stages give 0 or more, non-inverting 1 or more.' },
    { key: 'r1', label: 'R1', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 10e3, min: 1, note: 'Input resistor. In the non-inverting stage, the resistor to ground.' },
    { key: 'r2', label: 'R2', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 10e3, min: 1, when: s => s.c.tab === 'summing', note: 'Second input resistor.' },
    { key: 'rf', label: 'Rf', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 100e3, min: 1, solvable: true, note: 'Feedback resistor. In the difference stage R4 has the same value.' },
    { key: 'gbw', label: 'Gain-bandwidth product', unit: 'Hz', units: [['kHz', 1e3], ['MHz', 1e6]], value: 1e6, min: 1, from: 'part:gbw', note: 'From the op-amp datasheet or the selected op-amp part.' },
    { key: 'a0', label: 'Open-loop DC gain', unit: 'V/V', value: 1e5, min: 10, from: 'part:gain' },
    { key: 'vs', label: 'Supply, plus and minus', unit: 'V', value: 15, min: 1.5, max: 100, note: 'Sets the rails of the placed circuit.' },
  ],
  solve,
  formulas: s => {
    const m = s.c.tab || 'inverting';
    const items: any[] = m === 'inverting' ? [{ lhs: 'G', num: '−Rf', den: 'R1' }, { lhs: 'Zin', num: 'R1' }]
      : m === 'noninverting' ? [{ lhs: 'G', num: '1 + Rf', den: 'R1' }, { text: 'R1 is the resistor from the inverting input to ground.' }]
        : m === 'difference' ? [{ lhs: 'Vout', num: 'Rf', den: 'R1' }, { text: 'times (V+ − V−), with R3 = R1 and R4 = Rf.' }, { lhs: 'Zin', num: '2 · R1' }]
          : [{ lhs: 'Vout', num: '−Rf · (V1 / R1 + V2 / R2)' }];
    items.push({ lhs: 'NG', num: m === 'summing' ? '1 + Rf / (R1 ∥ R2)' : '1 + Rf / R1' }, { lhs: 'fc', num: 'GBW', den: 'NG' }, { lhs: 'H(f)', num: 'G', den: '1 + NG / Aol(f)' });
    return { title: 'Formulas', items };
  },
  visuals,
  actions: [
    {
      id: 'place', label: 'Place and run AC', primary: true,
      ops: placeOps,
      open: openFor,
    },
    {
      id: 'apply', label: 'Apply to the selected resistors',
      when: (_s, c) => c.selection.some(p => p.type === 'res'),
      ops: (_s, r, c) => {
        const res = c.selection.filter(p => p.type === 'res').sort((a, b) => a.id.localeCompare(b.id));
        const vals = r.extra.mode === 'summing' ? [r.extra.r1, r.extra.r2, r.extra.rf] : [r.extra.r1, r.extra.rf];
        return res.slice(0, vals.length).map((p, i) => ({ op: 'set', id: p.id, key: 'r', value: vals[i] } as Op));
      },
    },
  ],
  related: ['led', 'timer555', 'thermal'],
  source: 'Ideal op-amp gain equations as in the textbooks (Horowitz and Hill, The Art of Electronics). Bandwidth from the single-pole model of a compensated op-amp: fc = GBW / (1 + Rf / R1).',
  advanced: {
    load: () => import('../adv/opamp/view'),
    defaults: () => advDefaults(),
    // values typed in Simple carry over (an untouched Simple default leaves the Advanced default alone); the summing
    // stage has no Advanced view and leaves the Advanced stage as it is
    links: [
      { simple: 'gain', adv: 'gain', toAdv: x => ty('gain', x) }, { simple: 'r1', adv: 'r1', toAdv: x => ty('r1', x) }, { simple: 'rf', adv: 'rf', toAdv: x => ty('rf', x) },
      { simple: 'gbw', adv: 'gbw', toAdv: x => ty('gbw', x) },
      { simple: 'a0', adv: 'a0db', toAdv: x => 20 * Math.log10(ty('a0', x)), toSimple: x => 10 ** (x / 20) },
      { simple: 'vs', adv: 'vp', toAdv: x => ty('vs', x) }, { simple: 'vs', adv: 'vn', toAdv: x => -ty('vs', x), toSimple: () => NaN },
    ],
    choiceLinks: [{ simple: 'tab', adv: 'mode', map: { inverting: 'inv', noninverting: 'noninv', difference: 'diff' } }, { simple: 'series', adv: 'series', map: { E12: 'E12', E96: 'E96' } }],
  },
};
register(def);
