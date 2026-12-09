// LC resonance and Q: series and parallel (tank) resonance, f0 = 1 / (2π √(LC)), the characteristic impedance
// Z0 = √(L / C) (the reactance of either part at f0) and the Q a resistance gives: in series Q = Z0 / R, across a tank
// Q = R / Z0; the bandwidth between the -3 dB points is f0 / Q. Any two of L, C and f0 give the third.
import { register, type CalcDef, type CalcState, type Solved, type Visual, type CalcContext, type CalcAction, type CalcSuggestion } from '../types';
import type { Op } from '../../editor/docops';
import { eng } from '../../shell/format';
import { ladderH, type El } from '../lib/num';
import { ladderOps } from '../lib/ladder';
import { ladderSketch } from '../lib/sketch';
import { defaultsLC } from '../adv/lc/data';
import { tr, trf } from '@/i18n/tr';

const TWO_PI = 2 * Math.PI;
const parallel = (s: CalcState) => s.c.tab === 'parallel';

export function lcSolve(s: CalcState) {
  const v = { ...s.v };
  const solve = s.solve ?? 'f';
  if (solve === 'f') v.f = 1 / (TWO_PI * Math.sqrt(v.l * v.c));
  else if (solve === 'l') v.l = 1 / ((TWO_PI * v.f) ** 2 * v.c);
  else v.c = 1 / ((TWO_PI * v.f) ** 2 * v.l);
  const z0 = Math.sqrt(v.l / v.c), q = parallel(s) ? v.r / z0 : z0 / v.r;
  // series RLC, output across R (a band pass); a tank fed through R, output across the tank
  const els: El[] = parallel(s)
    ? [{ at: 'series', t: 'R', v: v.r, id: 'R1' }, { at: 'shunt', t: 'L', v: v.l, id: 'L1' }, { at: 'shunt', t: 'C', v: v.c, id: 'C1' }]
    : [{ at: 'series', t: 'L', v: v.l, id: 'L1' }, { at: 'series', t: 'C', v: v.c, id: 'C1' }, { at: 'shunt', t: 'R', v: v.r, id: 'R1' }];
  return { v, f0: v.f, z0, q, bw: v.f / q, els };
}

function solve(s: CalcState): Solved {
  const x = lcSolve(s);
  const warnings: string[] = [];
  if (x.q < 0.5) warnings.push(`Q is ${x.q.toPrecision(2)}, below 0.5: the circuit is overdamped and shows no peak.`);
  return {
    v: x.v,
    outputs: [
      { label: 'Resonance f0', value: x.f0, unit: 'Hz', accent: true },
      { label: 'Characteristic Z0', value: x.z0, unit: 'Ω' },
      { label: 'Q', value: x.q, unit: '', digits: 3 },
      { label: 'Bandwidth (−3 dB)', value: x.bw, unit: 'Hz' },
    ],
    warnings,
    notes: [parallel(s) ? 'The tank is fed through R, so R sets its Q (R across an ideal tank does the same).' : 'Series resonance: the output is taken across R, so the plot is a band pass that peaks at f0.'],
    extra: x,
  };
}

function visuals(_s: CalcState, r: Solved): Visual[] {
  const x = r.extra as ReturnType<typeof lcSolve>;
  if (!(x.f0 > 0) || !isFinite(x.f0)) return [];
  const span = Math.max(10, Math.min(1000, 20 / Math.min(x.q, 20) * 10));
  return [
    { kind: 'schematic', title: 'Circuit', ...ladderSketch(x.els, { source: { kind: 'sine', label: 'V1', value: 'AC 1 V' } }) },
    {
      kind: 'bode', title: 'Response', fStart: x.f0 / span, fStop: x.f0 * span, minDb: -60,
      h: f => ladderH(x.els, 0, Infinity, f),
      markers: [{ f: x.f0, label: `f0 ${eng(x.f0, 'Hz')}` }, ...(x.q > 0.6 ? [{ f: x.f0 * (Math.sqrt(1 + 1 / (4 * x.q * x.q)) - 1 / (2 * x.q)), label: '' }, { f: x.f0 * (Math.sqrt(1 + 1 / (4 * x.q * x.q)) + 1 / (2 * x.q)), label: `BW ${eng(x.bw, 'Hz')}` }] : [])],
    },
  ];
}

function placeOps(_s: CalcState, r: Solved, ctx: CalcContext): Op[] {
  const x = r.extra as ReturnType<typeof lcSolve>;
  return ladderOps({ source: { id: 'V1', type: 'vsin', p: { amp: 1, freq: +x.f0.toPrecision(6) } }, els: x.els }, ctx.placeAt);
}
const actions: CalcAction[] = [
  { id: 'place', label: 'Place as circuit', primary: true, ops: placeOps, open: { view: 'schematic', note: 'Placed the resonant circuit (L1, C1, R1) with source V1 and probes IN and OUT.' } },
  {
    id: 'ac', label: 'Place and run AC analysis', ops: placeOps,
    open: (_s, r) => {
      const x = r.extra as ReturnType<typeof lcSolve>, span = Math.max(10, Math.min(1000, 200 / Math.min(x.q, 20)));
      return {
        view: 'split',
        analysis: { kind: 'ac', args: { source: 'V1', fStart: +(x.f0 / span).toPrecision(4), fStop: +(x.f0 * span).toPrecision(4), ppd: 200 } },
        // at resonance the reactances cancel: the gain is 0 dB and the phase 0 degrees at f0
        measurements: [
          { name: 'Resonance gain at f0', kind: 'gain', signal: 'V(OUT)', args: { at: +x.f0.toPrecision(6) }, min: -0.05, max: 0.05 },
          { name: 'Resonance phase at f0', kind: 'phase', signal: 'V(OUT)', args: { at: +x.f0.toPrecision(6) }, min: -1, max: 1 },
        ],
        note: trf('Placed the resonant circuit and ran the AC analysis. At f0 = {f0} the gain must be 0 dB and the phase 0 degrees.', { f0: eng(x.f0, 'Hz') }),
      };
    },
  },
  {
    id: 'apply', label: (_s, ctx) => { const l = ctx.selection.find(p => p.type === 'ind'), c = ctx.selection.find(p => p.type === 'cap'); return l && c ? trf('Apply to selected parts ({ids})', { ids: `${l.id}, ${c.id}` }) : tr('Apply to selected parts'); },
    when: (_s, ctx) => ctx.selection.some(p => p.type === 'ind') && ctx.selection.some(p => p.type === 'cap'),
    ops: (_s, r, ctx) => {
      const x = r.extra as ReturnType<typeof lcSolve>, l = ctx.selection.find(p => p.type === 'ind')!, c = ctx.selection.find(p => p.type === 'cap')!;
      return [{ op: 'set', id: l.id, key: 'l', value: +x.v.l.toPrecision(6) }, { op: 'set', id: c.id, key: 'c', value: +x.v.c.toPrecision(6) }];
    },
  },
];

const def: CalcDef = {
  id: 'lc', title: 'LC resonance and Q', group: 'Circuit',
  icon: '<path d="M5 5h20M5 25h20"/><path d="M9 5v6c3 0 3 3 0 3c3 0 3 3 0 3v8"/><path d="M21 5v8M17 13h8M17 17h8M21 17v8"/>',
  blurb: 'Tank and series resonance from L and C, the characteristic impedance, and the Q and bandwidth a resistance gives. Enter any two of L, C and f0.',
  keywords: ['lc', 'resonance', 'resonant', 'tank', 'q', 'quality factor', 'bandwidth', 'characteristic impedance', 'z0', 'rlc', 'series', 'parallel', 'f0'],
  choices: [{ key: 'tab', label: 'Circuit', value: 'series', options: [{ value: 'series', label: 'Series' }, { value: 'parallel', label: 'Parallel tank' }] }],
  fields: [
    { key: 'l', label: 'Inductance', unit: 'H', units: [['nH', 1e-9], ['µH', 1e-6], ['mH', 1e-3]], value: 10e-6, solvable: true, min: 0, from: 'part:l' },
    { key: 'c', label: 'Capacitance', unit: 'F', units: [['pF', 1e-12], ['nF', 1e-9], ['µF', 1e-6]], value: 100e-12, solvable: true, min: 0, from: 'part:c' },
    { key: 'f', label: 'Resonant frequency', unit: 'Hz', units: [['Hz', 1], ['kHz', 1e3], ['MHz', 1e6]], value: 5.033e6, solvable: true, min: 0 },
    { key: 'r', label: 'Resistance', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3]], value: 10, min: 0, note: 'In series with L and C, or feeding the tank. The Advanced view separates source, load and part losses.', from: 'part:r' },
  ],
  solveDefault: 'f',
  solve, visuals, actions,
  formulas: s => ({
    title: parallel(s) ? 'Parallel tank' : 'Series resonance',
    items: [
      { lhs: 'f<sub>0</sub>', num: '1', den: '2π√(LC)' },
      { lhs: 'Z<sub>0</sub>', num: '√L', den: '√C' },
      parallel(s) ? { lhs: 'Q', num: 'R', den: 'Z<sub>0</sub>' } : { lhs: 'Q', num: 'Z<sub>0</sub>', den: 'R' },
      { lhs: 'BW', num: 'f<sub>0</sub>', den: 'Q' },
    ],
  }),
  advanced: {
    load: () => import('../adv/lc/view'),
    defaults: defaultsLC,
    links: [{ simple: 'l', adv: 'v.l' }, { simple: 'c', adv: 'v.c' }, { simple: 'f', adv: 'v.f' }],
    choiceLinks: [{ simple: 'tab', adv: 'head.topo', map: { series: 'series', parallel: 'parallel' } }],
  },
  related: ['reactance', 'filter', 'tau', 'atten'],
  source: 'Second-order resonance: textbook formulas (any circuit theory text, e.g. Hayt and Kemmerly). The plot is the response of the circuit placed by the buttons.',
  suggest: (sel): CalcSuggestion | null => {
    const L = sel.find(p => p.type === 'ind'), C = sel.find(p => p.type === 'cap');
    const l = +L?.p?.l, c = +C?.p?.c;
    if (L && C && l > 0 && c > 0) return { why: trf('{l} {lv} and {c} {cv} selected: resonance at {f}', { l: L.id, lv: eng(l, 'H'), c: C.id, cv: eng(c, 'F'), f: eng(1 / (TWO_PI * Math.sqrt(l * c)), 'Hz') }), v: { l, c }, solve: 'f', parts: [L.id, C.id] };
    return null;
  },
};
register(def);
export default def;
