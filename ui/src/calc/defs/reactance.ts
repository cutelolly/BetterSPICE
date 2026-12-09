// Reactance: XL = 2π f L and XC = 1 / (2π f C) at a frequency, the part value for a reactance, or the frequency where a
// part has a given reactance. The placed check: the part with a resistor of R = X in front of it, so the output is
// exactly 3.01 dB down (and 45 degrees turned) at the frequency, which the AC analysis measures.
import { register, type CalcDef, type CalcState, type Solved, type Visual, type CalcContext, type CalcAction, type CalcSuggestion } from '../types';
import type { Op } from '../../editor/docops';
import { eng } from '../../shell/format';
import type { El } from '../lib/num';
import { ladderOps } from '../lib/ladder';
import { ladderSketch } from '../lib/sketch';
import { defaultsReact } from '../adv/reactance/data';
import { tr, trf } from '@/i18n/tr';

const TWO_PI = 2 * Math.PI;
const isC = (s: CalcState) => s.c.tab === 'C';

export function reactSolve(s: CalcState) {
  const v = { ...s.v };
  const solve = s.solve ?? 'x';
  if (isC(s)) {
    if (solve === 'f') v.f = 1 / (TWO_PI * v.x * v.c);
    else if (solve === 'c') v.c = 1 / (TWO_PI * v.f * v.x);
    else v.x = 1 / (TWO_PI * v.f * v.c);
  } else {
    if (solve === 'f') v.f = v.x / (TWO_PI * v.l);
    else if (solve === 'l') v.l = v.x / (TWO_PI * v.f);
    else v.x = TWO_PI * v.f * v.l;
  }
  return v;
}

function solve(s: CalcState): Solved {
  const v = reactSolve(s);
  const c = isC(s);
  return {
    v,
    outputs: [
      { label: c ? 'Reactance XC' : 'Reactance XL', value: v.x, unit: 'Ω', accent: true },
      { label: 'Frequency', value: v.f, unit: 'Hz' },
      c ? { label: 'Capacitance', value: v.c, unit: 'F' } : { label: 'Inductance', value: v.l, unit: 'H' },
      { label: 'Admittance', value: 1 / v.x, unit: 'S' },
    ],
    notes: [c ? 'The reactance of a capacitor halves each time the frequency doubles.' : 'The reactance of an inductor doubles each time the frequency doubles.'],
    extra: { v, c },
  };
}

function visuals(s: CalcState, r: Solved): Visual[] {
  const { v, c } = r.extra as { v: Record<string, number>; c: boolean };
  if (!(v.f > 0) || !isFinite(v.f)) return [];
  const pts: [number, number][] = [];
  for (let i = 0; i <= 120; i++) { const f = v.f / 100 * 10 ** (4 * i / 120); pts.push([f, c ? 1 / (TWO_PI * f * v.c) : TWO_PI * f * v.l]); }
  const els: El[] = c ? [{ at: 'series', t: 'R', v: v.x, id: 'R1' }, { at: 'shunt', t: 'C', v: v.c, id: 'C1' }] : [{ at: 'series', t: 'R', v: v.x, id: 'R1' }, { at: 'shunt', t: 'L', v: v.l, id: 'L1' }];
  return [
    { kind: 'xy', title: 'Reactance against frequency', xLabel: 'Frequency (Hz)', yLabel: 'Reactance (Ω)', logX: true, logY: true, series: [{ name: c ? 'XC' : 'XL', pts, color: 'var(--accent)' }], markers: [{ x: v.f, y: v.x, label: `${eng(v.x, 'Ω')} at ${eng(v.f, 'Hz')}` }] } as Visual,
    { kind: 'schematic', title: 'Check circuit: R = X', ...ladderSketch(els, { source: { kind: 'sine', label: 'V1', value: 'AC 1 V' } }) },
  ];
}

function els(r: Solved): El[] {
  const { v, c } = r.extra as { v: Record<string, number>; c: boolean };
  return c ? [{ at: 'series', t: 'R', v: +v.x.toPrecision(6), id: 'R1' }, { at: 'shunt', t: 'C', v: +v.c.toPrecision(6), id: 'C1' }] : [{ at: 'series', t: 'R', v: +v.x.toPrecision(6), id: 'R1' }, { at: 'shunt', t: 'L', v: +v.l.toPrecision(6), id: 'L1' }];
}
function placeOps(_s: CalcState, r: Solved, ctx: CalcContext): Op[] {
  return ladderOps({ source: { id: 'V1', type: 'vsin', p: { amp: 1, freq: +r.extra.v.f.toPrecision(6) } }, els: els(r) }, ctx.placeAt);
}
const actions: CalcAction[] = [
  {
    id: 'ac', label: 'Place the check and run AC analysis', primary: true, ops: placeOps,
    open: (_s, r) => {
      const v = r.extra.v as Record<string, number>, f = +v.f.toPrecision(6);
      return {
        view: 'split',
        analysis: { kind: 'ac', args: { source: 'V1', fStart: +(v.f / 100).toPrecision(4), fStop: +(v.f * 100).toPrecision(4), ppd: 100 } },
        measurements: [{ name: 'Reactance check gain', kind: 'gain', signal: 'V(OUT)', args: { at: f }, min: -3.0603, max: -2.9603 }, { name: 'Reactance check phase', kind: 'phase', signal: 'V(OUT)', args: { at: f }, ...(r.extra.c ? { min: -45.5, max: -44.5 } : { min: 44.5, max: 45.5 }) }],
        note: trf('Placed the part with a {r} resistor in front. Where the reactance equals R the output is 3.01 dB down, and the analysis checks that at {f}.', { r: eng(v.x, 'Ω'), f: eng(v.f, 'Hz') }),
      };
    },
  },
  {
    id: 'apply', label: (s, ctx) => { const p = ctx.selection.find(q => q.type === (isC(s) ? 'cap' : 'ind')); return p ? trf('Apply to selected part ({id})', { id: p.id }) : tr('Apply to selected part'); },
    when: (s, ctx) => ctx.selection.some(q => q.type === (isC(s) ? 'cap' : 'ind')),
    ops: (s, r, ctx) => { const p = ctx.selection.find(q => q.type === (isC(s) ? 'cap' : 'ind'))!; return [{ op: 'set', id: p.id, key: isC(s) ? 'c' : 'l', value: +(isC(s) ? r.v.c : r.v.l).toPrecision(6) }]; },
  },
];

const def: CalcDef = {
  id: 'reactance', title: 'Reactance', group: 'Circuit',
  icon: '<path d="M3 27L27 3"/><path d="M3 3v24h24"/><path d="M27 3l-5 0M27 3v5"/>',
  blurb: 'XL and XC at a frequency, the part value for a reactance, and the frequency where a part has a given reactance.',
  keywords: ['reactance', 'xl', 'xc', 'impedance', 'inductor', 'capacitor', 'frequency', 'ohms', 'admittance'],
  choices: [{ key: 'tab', label: 'Part', value: 'L', options: [{ value: 'L', label: 'Inductor' }, { value: 'C', label: 'Capacitor' }] }],
  fields: [
    { key: 'f', label: 'Frequency', unit: 'Hz', units: [['Hz', 1], ['kHz', 1e3], ['MHz', 1e6]], value: 1e6, solvable: true, min: 0 },
    { key: 'l', label: 'Inductance', unit: 'H', units: [['nH', 1e-9], ['µH', 1e-6], ['mH', 1e-3]], value: 10e-6, solvable: true, min: 0, when: s => !isC(s), from: 'part:l' },
    { key: 'c', label: 'Capacitance', unit: 'F', units: [['pF', 1e-12], ['nF', 1e-9], ['µF', 1e-6]], value: 100e-9, solvable: true, min: 0, when: isC, from: 'part:c' },
    { key: 'x', label: 'Reactance', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 62.83, solvable: true, min: 0 },
  ],
  solveDefault: 'x',
  solve, visuals, actions,
  formulas: s => ({ title: isC(s) ? 'Capacitive reactance' : 'Inductive reactance', items: isC(s) ? [{ lhs: 'X<sub>C</sub>', num: '1', den: '2πfC' }, { lhs: 'C', num: '1', den: '2πfX<sub>C</sub>' }, { lhs: 'f', num: '1', den: '2πCX<sub>C</sub>' }] : [{ lhs: 'X<sub>L</sub>', num: '2πfL' }, { lhs: 'L', num: 'X<sub>L</sub>', den: '2πf' }, { lhs: 'f', num: 'X<sub>L</sub>', den: '2πL' }] }),
  advanced: {
    load: () => import('../adv/reactance/view'),
    defaults: defaultsReact,
    links: [{ simple: 'f', adv: 'v.f' }, { simple: 'l', adv: 'v.l' }, { simple: 'c', adv: 'v.c' }, { simple: 'x', adv: 'v.x' }],
    choiceLinks: [{ simple: 'tab', adv: 'head.part', map: { L: 'L', C: 'C' } }],
  },
  related: ['filter', 'lc', 'tau'],
  source: 'Reactance of ideal parts. A real capacitor has ESL and a real inductor winding capacitance: past their self-resonance the curves turn over.',
  suggest: (sel): CalcSuggestion | null => {
    const L = sel.find(p => p.type === 'ind'), C = sel.find(p => p.type === 'cap');
    if (L && +L.p?.l > 0 && !C) return { why: trf('{id} {value} selected: XL = {x} at 1 MHz', { id: L.id, value: eng(+L.p.l, 'H'), x: eng(TWO_PI * 1e6 * +L.p.l, 'Ω') }), v: { l: +L.p.l }, c: { tab: 'L' }, solve: 'x', parts: [L.id] };
    if (C && +C.p?.c > 0 && !L) return { why: trf('{id} {value} selected: XC = {x} at 1 MHz', { id: C.id, value: eng(+C.p.c, 'F'), x: eng(1 / (TWO_PI * 1e6 * +C.p.c), 'Ω') }), v: { c: +C.p.c }, c: { tab: 'C' }, solve: 'x', parts: [C.id] };
    return null;
  },
};
register(def);
export default def;
