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

const isRlCircuit = (state: CalcState) => state.c.tab === 'RL';

export function solveTimeConstant(state: CalcState) {
  const values = { ...state.v };
  const solveMode = state.solve ?? 't';
  if (isRlCircuit(state)) {
    if (solveMode === 't') values.t = values.l / values.r; else if (solveMode === 'r') values.r = values.l / values.t; else values.l = values.t * values.r;
  } else {
    if (solveMode === 't') values.t = values.r * values.c; else if (solveMode === 'r') values.r = values.t / values.c; else values.c = values.t / values.r;
  }
  const timeConstant = values.t, targetFraction = Math.min(99.9999, Math.max(0.0001, values.pct)) / 100;
  return { v: values, tau: timeConstant, tp: -timeConstant * Math.log(1 - targetFraction), rise: timeConstant * Math.log(9), settle: timeConstant * Math.log(50), p: targetFraction };
}
/** @deprecated Use solveTimeConstant. */
export const tauSolve = solveTimeConstant;

function solve(state: CalcState): Solved {
  const advancedFieldValue = solveTimeConstant(state);
  return {
    v: advancedFieldValue.v,
    outputs: [
      { label: 'Time constant', value: advancedFieldValue.tau, unit: 's', accent: true },
      { label: trf('Time to {pct} %', { pct: +(advancedFieldValue.p * 100).toPrecision(4) }), value: advancedFieldValue.tp, unit: 's' },
      { label: 'Rise time 10 to 90 %', value: advancedFieldValue.rise, unit: 's' },
      { label: 'Settling to 2 %', value: advancedFieldValue.settle, unit: 's' },
    ],
    notes: [trf('After one τ the {what} is at 63.2 % of the step, after 5 τ at 99.3 %.', { what: tr(isRlCircuit(state) ? 'current' : 'capacitor voltage') })],
    extra: advancedFieldValue,
  };
}

function els(state: CalcState, values: Record<string, number>): El[] {
  return isRlCircuit(state) ? [{ at: 'series', t: 'L', v: +values.l.toPrecision(6), id: 'L1' }, { at: 'shunt', t: 'R', v: +values.r.toPrecision(6), id: 'R1' }]
    : [{ at: 'series', t: 'R', v: +values.r.toPrecision(6), id: 'R1' }, { at: 'shunt', t: 'C', v: +values.c.toPrecision(6), id: 'C1' }];
}

function visuals(state: CalcState, solved: Solved): Visual[] {
  const advancedFieldValue = solved.extra as ReturnType<typeof solveTimeConstant>;
  if (!(advancedFieldValue.tau > 0) || !isFinite(advancedFieldValue.tau)) return [];
  const pts: [number, number][] = [];
  for (let pointIndex = 0; pointIndex <= 200; pointIndex++) { const sampleTime = 6 * advancedFieldValue.tau * pointIndex / 200; pts.push([sampleTime, 100 * (1 - Math.exp(-sampleTime / advancedFieldValue.tau))]); }
  return [
    { kind: 'schematic', title: 'Circuit', ...ladderSketch(els(state, advancedFieldValue.v), { source: { kind: 'step', label: 'V1', value: `step ${eng(advancedFieldValue.v.vs, 'V')}` } }) },
    {
      kind: 'xy', title: isRlCircuit(state) ? 'Current, % of the final value' : 'Charge curve, % of the step', xLabel: 'Time (s)', yLabel: '%',
      series: [{ name: isRlCircuit(state) ? 'I(L)' : 'V(C)', pts, color: 'var(--accent)' }],
      markers: [{ x: advancedFieldValue.tau, y: 63.2, label: `τ ${eng(advancedFieldValue.tau, 's')}` }, { x: advancedFieldValue.tp, y: advancedFieldValue.p * 100, label: `${+(advancedFieldValue.p * 100).toPrecision(3)} % at ${eng(advancedFieldValue.tp, 's')}` }],
    },
  ];
}

function placeOps(state: CalcState, solved: Solved, context: CalcContext): Op[] {
  const advancedFieldValue = solved.extra as ReturnType<typeof solveTimeConstant>;
  // one step at t = 0 that stays high for the whole run (a period of 1000 τ)
  const pulsePeriod = +(1000 * advancedFieldValue.tau).toPrecision(4);
  return ladderOps({ source: { id: 'V1', type: 'vpulse', p: { v1: 0, v2: advancedFieldValue.v.vs, delay: 0, rise: +(advancedFieldValue.tau * 1e-4).toPrecision(3), fall: +(advancedFieldValue.tau * 1e-4).toPrecision(3), width: pulsePeriod / 2, period: pulsePeriod } }, els: els(state, advancedFieldValue.v) }, context.placeAt);
}
const actions: CalcAction[] = [
  {
    id: 'tran', label: 'Place and run transient', primary: true, ops: placeOps,
    open: (_state, solved) => {
      const advancedFieldValue = solved.extra as ReturnType<typeof solveTimeConstant>;
      return {
        view: 'split',
        analysis: { kind: 'tran', args: { stop: +(10 * advancedFieldValue.tau).toPrecision(4), maxStep: +(advancedFieldValue.tau / 200).toPrecision(4) } },
        measurements: [
          { name: 'Rise time 10 to 90 %', kind: 'rise', signal: 'V(OUT)', min: +(advancedFieldValue.rise * 0.99).toPrecision(6), max: +(advancedFieldValue.rise * 1.01).toPrecision(6) },
          { name: 'Settling to 2 %', kind: 'settling', signal: 'V(OUT)', args: { band: 0.02 }, min: +(advancedFieldValue.settle * 0.99).toPrecision(6), max: +(advancedFieldValue.settle * 1.01).toPrecision(6) },
        ],
        note: trf('Placed the step and the {parts}, then ran a transient of 10 τ. The rise and settling times are checked against τ = {tau}.', { parts: tr(isRlCircuit(_state) ? 'L and R' : 'R and C'), tau: eng(advancedFieldValue.tau, 's') }),
      };
    },
  },
  { id: 'place', label: 'Place as circuit', ops: placeOps, open: { view: 'schematic', note: 'Placed the step source and the time constant with probes IN and OUT.' } },
  {
    id: 'apply', label: (state, context) => { const selectedResistor = context.selection.find(candidatePart => candidatePart.type === 'res'), selectedReactivePart = context.selection.find(p => p.type === (isRlCircuit(state) ? 'ind' : 'cap')); return selectedResistor && selectedReactivePart ? trf('Apply to selected parts ({ids})', { ids: `${selectedResistor.id}, ${selectedReactivePart.id}` }) : tr('Apply to selected parts'); },
    when: (state, context) => context.selection.some(candidatePart => candidatePart.type === 'res') && context.selection.some(candidatePart => candidatePart.type === (isRlCircuit(state) ? 'ind' : 'cap')),
    ops: (state, solved, context) => {
      const selectedResistor = context.selection.find(candidatePart => candidatePart.type === 'res')!, selectedReactivePart = context.selection.find(p => p.type === (isRlCircuit(state) ? 'ind' : 'cap'))!;
      return [{ op: 'set', id: selectedResistor.id, key: 'r', value: +solved.v.r.toPrecision(6) }, { op: 'set', id: selectedReactivePart.id, key: isRlCircuit(state) ? 'l' : 'c', value: +(isRlCircuit(state) ? solved.v.l : solved.v.c).toPrecision(6) }];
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
    { key: 'c', label: 'Capacitance', unit: 'F', units: [['pF', 1e-12], ['nF', 1e-9], ['µF', 1e-6]], value: 100e-9, solvable: true, min: 0, when: state => !isRlCircuit(state), from: 'part:c' },
    { key: 'l', label: 'Inductance', unit: 'H', units: [['µH', 1e-6], ['mH', 1e-3], ['H', 1]], value: 10e-3, solvable: true, min: 0, when: isRlCircuit, from: 'part:l' },
    { key: 't', label: 'Time constant', unit: 's', units: [['ns', 1e-9], ['µs', 1e-6], ['ms', 1e-3], ['s', 1]], value: 1e-3, solvable: true, min: 0 },
    { key: 'pct', label: 'Time to reach', unit: '%', value: 90, min: 0, max: 100 },
    { key: 'vs', label: 'Step', unit: 'V', value: 5, min: 0 },
  ],
  solveDefault: 't',
  solve, visuals, actions,
  formulas: state => ({
    title: isRlCircuit(state) ? 'L / R step response' : 'RC step response',
    items: [
      isRlCircuit(state) ? { lhs: 'τ', num: 'L', den: 'R' } : { lhs: 'τ', num: 'RC' },
      { text: 'v(t) = V (1 − e<sup>−t/τ</sup>)' },
      { lhs: 't<sub>p</sub>', num: '−τ ln(1 − p)' },
      { lhs: 't<sub>r</sub>', num: 'τ ln 9' },
    ],
  }),
  advanced: {
    load: () => import('../adv/tau/view'),
    defaults: defaultsTau,
    links: [
      { simple: 'r', adv: 'p.r', toAdv: (advancedFieldValue, state) => (isRlCircuit(state) ? NaN : advancedFieldValue) }, { simple: 'r', adv: 'l.dcr', toAdv: (advancedFieldValue, state) => (isRlCircuit(state) ? advancedFieldValue : NaN) },
      { simple: 'c', adv: 'p.c' }, { simple: 'l', adv: 'l.l' }, { simple: 'pct', adv: 'd.pct' },
      { simple: 'vs', adv: 'd.v1', toAdv: (advancedFieldValue, state) => (isRlCircuit(state) ? NaN : advancedFieldValue) }, { simple: 'vs', adv: 'l.vs', toAdv: (advancedFieldValue, state) => (isRlCircuit(state) ? advancedFieldValue : NaN) },
    ],
    choiceLinks: [{ simple: 'tab', adv: 'head.ckt', map: { RC: 'RC', RL: 'RL' } }],
  },
  related: ['filter', 'reactance', 'lc', 'divider'],
  source: 'First-order step response (any circuit theory text). The placed check measures the 10 to 90 % rise (τ ln 9) and the 2 % settling time (τ ln 50).',
  suggest: (sel): CalcSuggestion | null => {
    const selectedResistor = sel.find(part => part.type === 'res'), selectedCapacitor = sel.find(part => part.type === 'cap'), selectedInductor = sel.find(part => part.type === 'ind');
    const resistance = +selectedResistor?.p?.resistance, capacitance = +selectedCapacitor?.p?.capacitance, inductance = +selectedInductor?.p?.inductance;
    if (selectedResistor && selectedCapacitor && resistance > 0 && capacitance > 0) return { why: trf('{r} and {c}: τ = {tau}', { r: selectedResistor.id, c: selectedCapacitor.id, tau: eng(resistance * capacitance, 's') }), v: { r: resistance, c: capacitance }, c: { tab: 'RC' }, solve: 't', parts: [selectedResistor.id, selectedCapacitor.id] };
    if (selectedResistor && selectedInductor && resistance > 0 && inductance > 0) return { why: `${selectedResistor.id} and ${selectedInductor.id}: τ = ${eng(inductance / resistance, 's')}`, v: { r: resistance, l: inductance }, c: { tab: 'RL' }, solve: 't', parts: [selectedResistor.id, selectedInductor.id] };
    return null;
  },
};
register(def);
export default def;
