// Time constant: τ = RC or τ = L / R, the step response 1 - e^(-t/τ), the time to reach any percentage of the step
// (t = -τ ln(1 - p)), the 10 to 90 % rise time (τ ln 9) and the 2 % settling time (τ ln 50). The placed check: a step
// into the RC (or L then R), run as a transient with the rise and settling time measured against the calculator.
import { register, type CalcDef, type CalcState, type Solved, type Visual, type CalcContext, type CalcAction, type CalcSuggestion } from '../types';
import type { Op } from '../../editor/docops';
import { eng } from '../../shell/format';
import type { El } from '../lib/num';
import { ladderOps } from '../lib/ladder';
import { ladderSketch } from '../lib/sketch';
import { defaultsTau } from '../adv/tau/data';
import { tr, trf } from '@/i18n/tr';

const isRL = (s: CalcState) => s.c.tab === 'RL';

export function tauSolve(s: CalcState) {
  const v = { ...s.v };
  const solve = s.solve ?? 't';
  if (isRL(s)) {
    if (solve === 't') v.t = v.l / v.r; else if (solve === 'r') v.r = v.l / v.t; else v.l = v.t * v.r;
  } else {
    if (solve === 't') v.t = v.r * v.c; else if (solve === 'r') v.r = v.t / v.c; else v.c = v.t / v.r;
  }
  const tau = v.t, p = Math.min(99.9999, Math.max(0.0001, v.pct)) / 100;
  return { v, tau, tp: -tau * Math.log(1 - p), rise: tau * Math.log(9), settle: tau * Math.log(50), p };
}

function solve(s: CalcState): Solved {
  const x = tauSolve(s);
  return {
    v: x.v,
    outputs: [
      { label: 'Time constant', value: x.tau, unit: 's', accent: true },
      { label: trf('Time to {pct} %', { pct: +(x.p * 100).toPrecision(4) }), value: x.tp, unit: 's' },
      { label: 'Rise time 10 to 90 %', value: x.rise, unit: 's' },
      { label: 'Settling to 2 %', value: x.settle, unit: 's' },
    ],
    notes: [trf('After one τ the {what} is at 63.2 % of the step, after 5 τ at 99.3 %.', { what: tr(isRL(s) ? 'current' : 'capacitor voltage') })],
    extra: x,
  };
}

function els(s: CalcState, v: Record<string, number>): El[] {
  return isRL(s) ? [{ at: 'series', t: 'L', v: +v.l.toPrecision(6), id: 'L1' }, { at: 'shunt', t: 'R', v: +v.r.toPrecision(6), id: 'R1' }]
    : [{ at: 'series', t: 'R', v: +v.r.toPrecision(6), id: 'R1' }, { at: 'shunt', t: 'C', v: +v.c.toPrecision(6), id: 'C1' }];
}

function visuals(s: CalcState, r: Solved): Visual[] {
  const x = r.extra as ReturnType<typeof tauSolve>;
  if (!(x.tau > 0) || !isFinite(x.tau)) return [];
  const pts: [number, number][] = [];
  for (let i = 0; i <= 200; i++) { const t = 6 * x.tau * i / 200; pts.push([t, 100 * (1 - Math.exp(-t / x.tau))]); }
  return [
    { kind: 'schematic', title: 'Circuit', ...ladderSketch(els(s, x.v), { source: { kind: 'step', label: 'V1', value: `step ${eng(x.v.vs, 'V')}` } }) },
    {
      kind: 'xy', title: isRL(s) ? 'Current, % of the final value' : 'Charge curve, % of the step', xLabel: 'Time (s)', yLabel: '%',
      series: [{ name: isRL(s) ? 'I(L)' : 'V(C)', pts, color: 'var(--accent)' }],
      markers: [{ x: x.tau, y: 63.2, label: `τ ${eng(x.tau, 's')}` }, { x: x.tp, y: x.p * 100, label: `${+(x.p * 100).toPrecision(3)} % at ${eng(x.tp, 's')}` }],
    },
  ];
}

function placeOps(s: CalcState, r: Solved, ctx: CalcContext): Op[] {
  const x = r.extra as ReturnType<typeof tauSolve>;
  // one step at t = 0 that stays high for the whole run (a period of 1000 τ)
  const T = +(1000 * x.tau).toPrecision(4);
  return ladderOps({ source: { id: 'V1', type: 'vpulse', p: { v1: 0, v2: x.v.vs, delay: 0, rise: +(x.tau * 1e-4).toPrecision(3), fall: +(x.tau * 1e-4).toPrecision(3), width: T / 2, period: T } }, els: els(s, x.v) }, ctx.placeAt);
}
const actions: CalcAction[] = [
  {
    id: 'tran', label: 'Place and run transient', primary: true, ops: placeOps,
    open: (_s, r) => {
      const x = r.extra as ReturnType<typeof tauSolve>;
      return {
        view: 'split',
        analysis: { kind: 'tran', args: { stop: +(10 * x.tau).toPrecision(4), maxStep: +(x.tau / 200).toPrecision(4) } },
        measurements: [
          { name: 'Rise time 10 to 90 %', kind: 'rise', signal: 'V(OUT)', min: +(x.rise * 0.99).toPrecision(6), max: +(x.rise * 1.01).toPrecision(6) },
          { name: 'Settling to 2 %', kind: 'settling', signal: 'V(OUT)', args: { band: 0.02 }, min: +(x.settle * 0.99).toPrecision(6), max: +(x.settle * 1.01).toPrecision(6) },
        ],
        note: trf('Placed the step and the {parts}, then ran a transient of 10 τ. The rise and settling times are checked against τ = {tau}.', { parts: tr(isRL(_s) ? 'L and R' : 'R and C'), tau: eng(x.tau, 's') }),
      };
    },
  },
  { id: 'place', label: 'Place as circuit', ops: placeOps, open: { view: 'schematic', note: 'Placed the step source and the time constant with probes IN and OUT.' } },
  {
    id: 'apply', label: (s, ctx) => { const a = ctx.selection.find(p => p.type === 'res'), b = ctx.selection.find(p => p.type === (isRL(s) ? 'ind' : 'cap')); return a && b ? trf('Apply to selected parts ({ids})', { ids: `${a.id}, ${b.id}` }) : tr('Apply to selected parts'); },
    when: (s, ctx) => ctx.selection.some(p => p.type === 'res') && ctx.selection.some(p => p.type === (isRL(s) ? 'ind' : 'cap')),
    ops: (s, r, ctx) => {
      const a = ctx.selection.find(p => p.type === 'res')!, b = ctx.selection.find(p => p.type === (isRL(s) ? 'ind' : 'cap'))!;
      return [{ op: 'set', id: a.id, key: 'r', value: +r.v.r.toPrecision(6) }, { op: 'set', id: b.id, key: isRL(s) ? 'l' : 'c', value: +(isRL(s) ? r.v.l : r.v.c).toPrecision(6) }];
    },
  },
];

const def: CalcDef = {
  id: 'tau', title: 'Time constant', group: 'Circuit',
  icon: '<path d="M3 26c6-18 12-20 24-21"/><path d="M3 4v22h26"/><path d="M11 4v22" stroke-dasharray="2 2"/>',
  blurb: 'RC and L/R time constants, the charge curve of a step, and the time to reach any percentage of it. The placed check runs a transient and measures the rise and settling times.',
  keywords: ['time constant', 'tau', 'rc', 'rl', 'l/r', 'charge', 'discharge', 'step', 'rise time', 'settling', 'exponential', 'delay'],
  choices: [{ key: 'tab', label: 'Circuit', value: 'RC', options: [{ value: 'RC', label: 'RC' }, { value: 'RL', label: 'L / R' }] }],
  fields: [
    { key: 'r', label: 'Resistance', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 10e3, solvable: true, min: 0, from: 'part:r' },
    { key: 'c', label: 'Capacitance', unit: 'F', units: [['pF', 1e-12], ['nF', 1e-9], ['µF', 1e-6]], value: 100e-9, solvable: true, min: 0, when: s => !isRL(s), from: 'part:c' },
    { key: 'l', label: 'Inductance', unit: 'H', units: [['µH', 1e-6], ['mH', 1e-3], ['H', 1]], value: 10e-3, solvable: true, min: 0, when: isRL, from: 'part:l' },
    { key: 't', label: 'Time constant', unit: 's', units: [['ns', 1e-9], ['µs', 1e-6], ['ms', 1e-3], ['s', 1]], value: 1e-3, solvable: true, min: 0 },
    { key: 'pct', label: 'Time to reach', unit: '%', value: 90, min: 0, max: 100 },
    { key: 'vs', label: 'Step', unit: 'V', value: 5, min: 0 },
  ],
  solveDefault: 't',
  solve, visuals, actions,
  formulas: s => ({
    title: isRL(s) ? 'L / R step response' : 'RC step response',
    items: [
      isRL(s) ? { lhs: 'τ', num: 'L', den: 'R' } : { lhs: 'τ', num: 'RC' },
      { text: 'v(t) = V (1 − e<sup>−t/τ</sup>)' },
      { lhs: 't<sub>p</sub>', num: '−τ ln(1 − p)' },
      { lhs: 't<sub>r</sub>', num: 'τ ln 9' },
    ],
  }),
  advanced: {
    load: () => import('../adv/tau/view'),
    defaults: defaultsTau,
    links: [
      { simple: 'r', adv: 'p.r', toAdv: (x, s) => (isRL(s) ? NaN : x) }, { simple: 'r', adv: 'l.dcr', toAdv: (x, s) => (isRL(s) ? x : NaN) },
      { simple: 'c', adv: 'p.c' }, { simple: 'l', adv: 'l.l' }, { simple: 'pct', adv: 'd.pct' },
      { simple: 'vs', adv: 'd.v1', toAdv: (x, s) => (isRL(s) ? NaN : x) }, { simple: 'vs', adv: 'l.vs', toAdv: (x, s) => (isRL(s) ? x : NaN) },
    ],
    choiceLinks: [{ simple: 'tab', adv: 'head.ckt', map: { RC: 'RC', RL: 'RL' } }],
  },
  related: ['filter', 'reactance', 'lc', 'divider'],
  source: 'First-order step response (any circuit theory text). The placed check measures the 10 to 90 % rise (τ ln 9) and the 2 % settling time (τ ln 50).',
  suggest: (sel): CalcSuggestion | null => {
    const R = sel.find(p => p.type === 'res'), C = sel.find(p => p.type === 'cap'), L = sel.find(p => p.type === 'ind');
    const r = +R?.p?.r, c = +C?.p?.c, l = +L?.p?.l;
    if (R && C && r > 0 && c > 0) return { why: trf('{r} and {c}: τ = {tau}', { r: R.id, c: C.id, tau: eng(r * c, 's') }), v: { r, c }, c: { tab: 'RC' }, solve: 't', parts: [R.id, C.id] };
    if (R && L && r > 0 && l > 0) return { why: `${R.id} and ${L.id}: τ = ${eng(l / r, 's')}`, v: { r, l }, c: { tab: 'RL' }, solve: 't', parts: [R.id, L.id] };
    return null;
  },
};
register(def);
export default def;
