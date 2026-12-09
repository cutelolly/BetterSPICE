// Low pass / high pass filter: RC and RL first-order sections, and doubly terminated LC ladders (Pi, T), Butterworth or
// Chebyshev 0.5 dB, orders 2 to 7, with exact values or the nearest E12 / E24 ones. The -3 dB point is found on the
// response of the values shown (the ABCD product of the parts, as the AC analysis solves the same circuit), so rounding
// to standard values shows in it. Method: Matthaei, Young and Jones, Microwave Filters (1964), prototype values g.
import { register, type CalcDef, type CalcState, type Solved, type Visual, type CalcContext, type CalcAction, type CalcSuggestion, type CalcOpen } from '../types';
import type { Op } from '../../editor/docops';
import { eng } from '../../shell/format';
import { ladderH, lcLadder, find3db, cdb, unitOf, type El } from '../lib/num';
import { ladderOps } from '../lib/ladder';
import { ladderSketch } from '../lib/sketch';
import { defaults as advDefaults } from '../adv/filter/defaults';
import { tr, trf } from '@/i18n/tr';

const TWO_PI = 2 * Math.PI;
const isLadder = (s: CalcState) => s.c.cfg === 'PI' || s.c.cfg === 'T';
const RU: [string, number][] = [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]];
const CU: [string, number][] = [['pF', 1e-12], ['nF', 1e-9], ['µF', 1e-6]];
const LU: [string, number][] = [['nH', 1e-9], ['µH', 1e-6], ['mH', 1e-3]];
const FU: [string, number][] = [['Hz', 1], ['kHz', 1e3], ['MHz', 1e6]];

export interface FilterDesign {
  els: El[]; rs: number; rl: number; fc: number; f3: number; low: boolean; ladder: boolean;
  /** the passband frequency the -3 dB point is measured from (the first point of the AC sweep the action runs) */
  fRef: number;
  /** gain at fRef in dB, absolute (V(OUT) for a 1 V source) */
  gRef: number;
  g?: number[];
}

export function design(s: CalcState): { v: Record<string, number>; d: FilterDesign } {
  const low = (s.c.tab ?? 'low') !== 'high', v = { ...s.v };
  let els: El[], rs = 0, rl = Infinity, fc: number, g: number[] | undefined;
  if (!isLadder(s)) {
    const rc = (s.c.cfg ?? 'RC') === 'RC';
    let solve = s.solve ?? 'f';
    if (solve === (rc ? 'l' : 'c')) solve = 'f';
    if (rc) {
      if (solve === 'f') v.f = 1 / (TWO_PI * v.r * v.c); else if (solve === 'r') v.r = 1 / (TWO_PI * v.c * v.f); else v.c = 1 / (TWO_PI * v.r * v.f);
      els = low ? [{ at: 'series', t: 'R', v: v.r, id: 'R1' }, { at: 'shunt', t: 'C', v: v.c, id: 'C1' }] : [{ at: 'series', t: 'C', v: v.c, id: 'C1' }, { at: 'shunt', t: 'R', v: v.r, id: 'R1' }];
    } else {
      if (solve === 'f') v.f = v.r / (TWO_PI * v.l); else if (solve === 'r') v.r = TWO_PI * v.l * v.f; else v.l = v.r / (TWO_PI * v.f);
      els = low ? [{ at: 'series', t: 'L', v: v.l, id: 'L1' }, { at: 'shunt', t: 'R', v: v.r, id: 'R1' }] : [{ at: 'series', t: 'R', v: v.r, id: 'R1' }, { at: 'shunt', t: 'L', v: v.l, id: 'L1' }];
    }
    fc = v.f;
  } else {
    fc = v.fl;
    const n = Math.min(7, Math.max(2, Math.round(+(s.c.n ?? '3'))));
    const lad = lcLadder(n, s.c.apx === 'cheb' ? 'cheb' : 'butter', s.c.cfg === 'PI', low, fc, v.z, s.c.e ?? 'exact');
    els = lad.els; rs = lad.rs; rl = lad.rl; g = lad.g;
  }
  // the first (low pass) or last (high pass) point of the AC sweep the action runs, rounded as the sweep is
  const fRef = +(low ? fc / 100 : fc * 100).toPrecision(4);
  const h = (f: number) => ladderH(els, rs, rl, f);
  const f3 = find3db(h, fRef, fc / 30, fc * 30, low);
  return { v, d: { els, rs, rl, fc, f3, low, ladder: isLadder(s), fRef, gRef: cdb(h(fRef)), g } };
}

function solve(s: CalcState): Solved {
  const { v, d } = design(s);
  const outputs: Solved['outputs'] = [
    { label: 'Cutoff (design)', value: d.fc, unit: 'Hz', accent: true },
    // the -3 dB point is measured from the passband gain: the gain at DC for a low pass (owner 21 Nov: a Chebyshev's
    // ripple peak is not the reference), the gain at high frequency for a high pass
    { label: d.low ? '−3 dB from the DC gain' : '−3 dB from passband gain', value: d.f3, unit: 'Hz' },
  ];
  const notes: string[] = [], warnings: string[] = [];
  if (!d.ladder) {
    outputs.push({ label: 'Time constant', value: s.c.cfg === 'RL' ? v.l / v.r : v.r * v.c, unit: 's' });
    outputs.push({ label: 'Rolloff', value: 20, unit: '', text: '20 dB/dec' });
  } else {
    outputs.push({ label: 'Rolloff', value: 20 * d.els.length, unit: '', text: `${20 * d.els.length} dB/dec` });
    outputs.push({ label: 'Load', value: d.rl, unit: 'Ω' });
    if (s.c.apx === 'cheb') notes.push(trf('The cutoff of a Chebyshev filter is the edge of its 0.5 dB ripple band. Measured from the gain at {at}, the gain is 3 dB down at {f3}.', { at: d.low ? tr('DC') : tr('high frequency'), f3: eng(d.f3, 'Hz') }));
    if (d.els.length % 2 === 0 && s.c.apx === 'cheb') notes.push(trf('An even-order Chebyshev filter needs a load of {rl} for the response shown.', { rl: eng(d.rl, 'Ω') }));
    if ((s.c.e ?? 'exact') !== 'exact') notes.push(trf('With {series} values the −3 dB point moves {pct} % from the exact design.', { series: s.c.e as string, pct: ((d.f3 / (s.c.apx === 'cheb' ? find3dbExact(s) : d.fc) - 1) * 100).toFixed(1) }));
  }
  if (!(d.fc > 0) || !isFinite(d.fc)) warnings.push('Enter positive values to get a cutoff.');
  return { v, outputs, notes, warnings, extra: d };
}
/** the -3 dB point of the exact-valued ladder (what rounding to a series moves it from) */
function find3dbExact(s: CalcState) { return design({ ...s, c: { ...s.c, e: 'exact' } }).d.f3; }

function visuals(s: CalcState, r: Solved): Visual[] {
  const d: FilterDesign = r.extra;
  if (!(d.fc > 0) || !isFinite(d.fc)) return [];
  const ref = ladderH(d.els, d.rs, d.rl, d.fRef);
  const out: Visual[] = [
    { kind: 'schematic', title: 'Circuit', ...ladderSketch(d.els) },
    {
      kind: 'bode', title: 'Response', fStart: d.fc / 100, fStop: d.fc * 100, minDb: d.els.length > 2 ? -80 : -50,
      h: f => { const x = ladderH(d.els, d.rs, d.rl, f), m = Math.hypot(ref[0], ref[1]); return [x[0] / m, x[1] / m]; },
      markers: [{ f: d.fc, label: `fc ${eng(d.fc, 'Hz')}` }, ...(Math.abs(d.f3 / d.fc - 1) > 0.01 ? [{ f: d.f3, label: `−3 dB ${eng(d.f3, 'Hz')}` }] : [])],
    },
  ];
  if (d.ladder) out.push({ kind: 'table', title: 'Part values', head: ['Part', 'Where', 'Value'], rows: [['RS', 'source', eng(d.rs, 'Ω')], ...d.els.map(e => [e.id!, e.at, eng(e.v, unitOf(e.t))]), ['RL', 'load', eng(d.rl, 'Ω')]] });
  return out;
}

function formulas(s: CalcState) {
  if (!isLadder(s)) {
    if ((s.c.cfg ?? 'RC') === 'RC') return { title: 'RC filter formulas', items: [{ lhs: 'f<sub>c</sub>', num: '1', den: '2πRC' }, { lhs: 'C', num: '1', den: '2πRf<sub>c</sub>' }, { lhs: 'R', num: '1', den: '2πCf<sub>c</sub>' }] };
    return { title: 'RL filter formulas', items: [{ lhs: 'f<sub>c</sub>', num: 'R', den: '2πL' }, { lhs: 'L', num: 'R', den: '2πf<sub>c</sub>' }, { lhs: 'R', num: '2πLf<sub>c</sub>' }] };
  }
  const n = Math.round(+(s.c.n ?? '3')), g = lcLadder(n, s.c.apx === 'cheb' ? 'cheb' : 'butter', true, true, 1, 1).g;
  return {
    title: trf('{apx} ladder, prototype values g<sub>k</sub>', { apx: s.c.apx === 'cheb' ? tr('Chebyshev 0.5 dB') : tr('Butterworth') }),
    items: (s.c.tab === 'high'
      ? [{ lhs: 'C<sub>k</sub>', num: '1', den: '2πf<sub>c</sub>Z<sub>0</sub>g<sub>k</sub>' }, { lhs: 'L<sub>k</sub>', num: 'Z<sub>0</sub>', den: '2πf<sub>c</sub>g<sub>k</sub>' }]
      : [{ lhs: 'C<sub>k</sub>', num: 'g<sub>k</sub>', den: '2πf<sub>c</sub>Z<sub>0</sub>' }, { lhs: 'L<sub>k</sub>', num: 'g<sub>k</sub>Z<sub>0</sub>', den: '2πf<sub>c</sub>' }] as any[])
      .concat([{ text: `g = ${g.slice(1, n + 1).map(x => x.toFixed(4)).join(', ')}` }]),
  };
}

/* ---------- actions ---------- */
const names = (d: FilterDesign) => d.els.map(e => e.id).join(', ');
function placeOps(_s: CalcState, r: Solved, ctx: CalcContext): Op[] {
  const d: FilterDesign = r.extra;
  return ladderOps({ source: { id: 'V1', type: 'vsin', p: { amp: 1, freq: +d.fc.toPrecision(6) } }, rs: d.ladder ? d.rs : undefined, els: d.els, rl: d.ladder ? d.rl : undefined }, ctx.placeAt);
}
/** The AC sweep of the check: from just past the passband point the -3 dB point is measured from (two decades from
 *  fc) to where the response is about 100 dB down (at most two decades on that side), so the plot keeps a readable floor
 *  whatever the order. */
export function acSweep(d: FilterDesign) {
  const g = (f: number) => cdb(ladderH(d.els, d.rs, d.rl, f)) - d.gRef;
  let lo = 1, hi = 100;
  if (g(d.low ? d.fc * 100 : d.fc / 100) > -100) lo = hi = 100;
  else for (let i = 0; i < 50; i++) { const m = Math.sqrt(lo * hi); if (g(d.low ? d.fc * m : d.fc / m) > -100) lo = m; else hi = m; }
  const span = Math.max(lo, 2), n = d.ladder ? d.els.length : 1;
  return { source: 'V1', fStart: +(d.low ? d.fRef / 1.01 : d.fc / span).toPrecision(4), fStop: +(d.low ? d.fc * span : d.fRef * 1.01).toPrecision(4), ppd: n > 3 ? 200 : 100 };
}
/** the measurements that check the placed filter against the calculator: the -3 dB point within 1 %, the passband gain */
export function filterMeasurements(d: FilterDesign) {
  const m: NonNullable<CalcOpen['measurements']> = [];
  if (d.low) m.push({ name: 'Filter -3 dB', kind: 'bw3db', signal: 'V(OUT)', min: +(d.f3 * 0.99).toPrecision(6), max: +(d.f3 * 1.01).toPrecision(6) });
  else {
    // a rising edge has no bw3db: the gain at the calculator's -3 dB point, with limits that are 1 % of frequency on the
    // slope there (a steep high pass moves many dB in 1 %)
    const g = (f: number) => cdb(ladderH(d.els, d.rs, d.rl, f)), slope = Math.abs(g(d.f3 * 1.001) - g(d.f3 / 1.001)) / (2 * Math.log(1.001));
    const tol = Math.max(0.05, slope * Math.log(1.01));
    m.push({ name: 'Filter gain at -3 dB point', kind: 'gain', signal: 'V(OUT)', args: { at: +d.f3.toPrecision(6) }, min: +(d.gRef - 3.0103 - tol).toFixed(3), max: +(d.gRef - 3.0103 + tol).toFixed(3) });
  }
  m.push({ name: 'Filter passband gain', kind: 'gain', signal: 'V(OUT)', args: { at: +d.fRef.toPrecision(6) }, min: +(d.gRef - 0.1).toFixed(3), max: +(d.gRef + 0.1).toFixed(3) });
  return m;
}

/** the selected parts the values go into: for each element of the design one selected part of its kind, in order */
function targets(r: Solved | null, ctx: CalcContext, s: CalcState): { id: string; key: string; v: number }[] | null {
  const d: FilterDesign | undefined = r?.extra ?? design(s).d;
  if (!d) return null;
  const pool = { R: ctx.selection.filter(p => p.type === 'res'), L: ctx.selection.filter(p => p.type === 'ind'), C: ctx.selection.filter(p => p.type === 'cap') };
  const need = { R: 0, L: 0, C: 0 };
  const out: { id: string; key: string; v: number }[] = [];
  for (const e of d.els) { const p = pool[e.t][need[e.t]++]; if (!p) return null; out.push({ id: p.id, key: e.t === 'R' ? 'r' : e.t === 'L' ? 'l' : 'c', v: +e.v.toPrecision(6) }); }
  return out;
}

const actions: CalcAction[] = [
  { id: 'place', label: 'Place as circuit', primary: true, ops: placeOps, open: (_s, r) => ({ view: 'schematic', note: trf('Placed the filter ({names}) with source V1 and probes IN and OUT.', { names: names(r.extra) }) }) },
  {
    id: 'ac', label: 'Place and run AC analysis', ops: placeOps,
    open: (_s, r) => {
      const d: FilterDesign = r.extra;
      return {
        view: 'split',
        analysis: { kind: 'ac', args: acSweep(d) },
        measurements: filterMeasurements(d),
        note: trf('Placed the filter ({names}) with source V1 and probes IN and OUT, then ran the AC analysis. The −3 dB point is checked against the calculator.', { names: names(d) }),
      };
    },
  },
  {
    id: 'apply', label: (s, ctx) => { const t = targets(null, ctx, s); return t ? trf('Apply to selected parts ({ids})', { ids: t.map(x => x.id).join(', ') }) : tr('Apply to selected parts'); },
    when: (s, ctx) => !!targets(null, ctx, s),
    ops: (s, r, ctx) => (targets(r, ctx, s) ?? []).map(t => ({ op: 'set', id: t.id, key: t.key, value: t.v } as Op)),
  },
];

/** a Simple value that is still the field's default (NaN: not typed, so it does not override the Advanced default) */
const ty = (k: string, x: number) => (x === def.fields.find(f => f.key === k)?.value ? NaN : x);
const def: CalcDef = {
  id: 'filter', title: 'Low pass / high pass filter', group: 'Circuit',
  icon: '<path d="M3 6h9c4 0 6 10 15 10" /><path d="M3 4v22h26" /><path d="M14 4v22" stroke-dasharray="2 2"/>',
  blurb: 'Pick the type and the parts, enter any two values and the third follows. Ladder filters (Pi, T) are designed from the cutoff and the line impedance. The plot is the response of the values shown, worked out the way the AC analysis does it.',
  keywords: ['filter', 'low pass', 'high pass', 'lowpass', 'highpass', 'rc', 'rl', 'lc', 'butterworth', 'chebyshev', 'cutoff', 'corner', 'bode', '-3 db', 'pi', 't', 'ladder'],
  choices: [
    { key: 'tab', label: 'Pass', value: 'low', options: [{ value: 'low', label: 'Low pass' }, { value: 'high', label: 'High pass' }] },
    { key: 'cfg', label: 'Configuration', value: 'RC', options: [{ value: 'RC', label: 'RC' }, { value: 'RL', label: 'RL' }, { value: 'PI', label: 'LC Pi' }, { value: 'T', label: 'LC T' }] },
    { key: 'apx', label: 'Response', value: 'butter', when: isLadder, options: [{ value: 'butter', label: 'Butterworth' }, { value: 'cheb', label: 'Chebyshev 0.5 dB' }] },
    { key: 'n', label: 'Order', value: '3', when: isLadder, options: ['2', '3', '4', '5', '6', '7'].map(x => ({ value: x, label: x })) },
    { key: 'e', label: 'Part values', value: 'exact', when: isLadder, options: [{ value: 'exact', label: 'Exact' }, { value: 'E12', label: 'Nearest E12' }, { value: 'E24', label: 'Nearest E24' }] },
  ],
  fields: [
    { key: 'r', label: 'Resistance', unit: 'Ω', units: RU, value: 22, solvable: true, min: 0, when: s => !isLadder(s), from: 'part:r' },
    { key: 'c', label: 'Capacitance', unit: 'F', units: CU, value: 10e-9, solvable: true, min: 0, when: s => !isLadder(s) && (s.c.cfg ?? 'RC') === 'RC', from: 'part:c' },
    { key: 'l', label: 'Inductance', unit: 'H', units: LU, value: 10e-6, solvable: true, min: 0, when: s => s.c.cfg === 'RL', from: 'part:l' },
    { key: 'f', label: '−3 dB cutoff frequency', unit: 'Hz', units: FU, value: 723.4e3, solvable: true, min: 0, when: s => !isLadder(s) },
    { key: 'fl', label: 'Cutoff frequency', unit: 'Hz', units: FU, value: 10e6, min: 0, when: isLadder },
    { key: 'z', label: 'Line impedance', unit: 'Ω', value: 50, min: 0, when: isLadder },
  ],
  solveDefault: 'f',
  solve, formulas, visuals, actions,
  related: ['reactance', 'tau', 'atten', 'divider', 'lc'],
  source: 'RC and RL: first-order sections into an open output. Ladders: prototype values of Matthaei, Young and Jones (1964), between a source and a load of the line impedance. The plot and the −3 dB point come from the parts as placed.',
  advanced: {
    load: () => import('../adv/filter/view'),
    defaults: () => advDefaults(),
    // the active filter of the Advanced view shares the pass, the response and the cutoff a value typed in Simple sets
    // (the RC / RL cutoff, or the ladder cutoff); an untouched Simple default leaves the Advanced default alone
    links: [
      { simple: 'f', adv: 'fc', toAdv: (x, s) => (isLadder(s) ? NaN : ty('f', x)) },
      { simple: 'fl', adv: 'fc', toAdv: (x, s) => (isLadder(s) ? ty('fl', x) : NaN) },
    ],
    choiceLinks: [{ simple: 'tab', adv: 'pass' }, { simple: 'apx', adv: 'apx', map: { butter: 'butter', cheb: 'cheb' } }],
  },
  suggest: (sel): CalcSuggestion | null => {
    const R = sel.find(p => p.type === 'res'), C = sel.find(p => p.type === 'cap'), L = sel.find(p => p.type === 'ind');
    const r = +R?.p?.r, c = +C?.p?.c, l = +L?.p?.l;
    if (R && C && r > 0 && c > 0) return { why: trf('{r} {rv} and {c} {cv} selected: RC low pass at {f}', { r: R.id, rv: eng(r, 'Ω'), c: C.id, cv: eng(c, 'F'), f: eng(1 / (TWO_PI * r * c), 'Hz') }), v: { r, c }, c: { cfg: 'RC' }, solve: 'f', parts: [R.id, C.id] };
    if (R && L && r > 0 && l > 0) return { why: trf('{r} {rv} and {l} {lv} selected: RL low pass at {f}', { r: R.id, rv: eng(r, 'Ω'), l: L.id, lv: eng(l, 'H'), f: eng(r / (TWO_PI * l), 'Hz') }), v: { r, l }, c: { cfg: 'RL' }, solve: 'f', parts: [R.id, L.id] };
    return null;
  },
};
register(def);
export default def;
