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

const FULL_TURN_RADIANS = 2 * Math.PI;
const isParallelTank = (state: CalcState) => state.c.tab === 'parallel';

export function solveLcCircuit(state: CalcState) {
  const values = { ...state.v };
  const solveMode = state.solve ?? 'f';
  if (solveMode === 'f') values.f = 1 / (FULL_TURN_RADIANS * Math.sqrt(values.l * values.c));
  else if (solveMode === 'l') values.l = 1 / ((FULL_TURN_RADIANS * values.f) ** 2 * values.c);
  else values.c = 1 / ((FULL_TURN_RADIANS * values.f) ** 2 * values.l);
  const characteristicImpedance = Math.sqrt(values.l / values.c), qualityFactor = isParallelTank(state) ? values.r / characteristicImpedance : characteristicImpedance / values.r;
  // series RLC, output across R (a band pass); a tank fed through R, output across the tank
  const elements: El[] = isParallelTank(state)
    ? [{ at: 'series', t: 'R', v: values.r, id: 'R1' }, { at: 'shunt', t: 'L', v: values.l, id: 'L1' }, { at: 'shunt', t: 'C', v: values.c, id: 'C1' }]
    : [{ at: 'series', t: 'L', v: values.l, id: 'L1' }, { at: 'series', t: 'C', v: values.c, id: 'C1' }, { at: 'shunt', t: 'R', v: values.r, id: 'R1' }];
  return { v: values, f0: values.f, z0: characteristicImpedance, q: qualityFactor, bw: values.f / qualityFactor, els: elements };
}
/** @deprecated Use solveLcCircuit. */
export const lcSolve = solveLcCircuit;

function solve(state: CalcState): Solved {
  const result = solveLcCircuit(state);
  const warnings: string[] = [];
  if (result.q < 0.5) warnings.push(`Q is ${result.q.toPrecision(2)}, below 0.5: the circuit is overdamped and shows no peak.`);
  return {
    v: result.v,
    outputs: [
      { label: 'Resonance f0', value: result.f0, unit: 'Hz', accent: true },
      { label: 'Characteristic Z0', value: result.z0, unit: 'Ω' },
      { label: 'Q', value: result.q, unit: '', digits: 3 },
      { label: 'Bandwidth (−3 dB)', value: result.bw, unit: 'Hz' },
    ],
    warnings,
    notes: [isParallelTank(state) ? 'The tank is fed through R, so R sets its Q (R across an ideal tank does the same).' : 'Series resonance: the output is taken across R, so the plot is a band pass that peaks at f0.'],
    extra: result,
  };
}

function visuals(_state: CalcState, solved: Solved): Visual[] {
  const result = solved.extra as ReturnType<typeof solveLcCircuit>;
  if (!(result.f0 > 0) || !isFinite(result.f0)) return [];
  const frequencySpan = Math.max(10, Math.min(1000, 20 / Math.min(result.q, 20) * 10));
  return [
    { kind: 'schematic', title: 'Circuit', ...ladderSketch(result.els, { source: { kind: 'sine', label: 'V1', value: 'AC 1 V' } }) },
    {
      kind: 'bode', title: 'Response', fStart: result.f0 / frequencySpan, fStop: result.f0 * frequencySpan, minDb: -60,
      h: frequency => ladderH(result.els, 0, Infinity, frequency),
      markers: [{ f: result.f0, label: `f0 ${eng(result.f0, 'Hz')}` }, ...(result.q > 0.6 ? [{ f: result.f0 * (Math.sqrt(1 + 1 / (4 * result.q * result.q)) - 1 / (2 * result.q)), label: '' }, { f: result.f0 * (Math.sqrt(1 + 1 / (4 * result.q * result.q)) + 1 / (2 * result.q)), label: `BW ${eng(result.bw, 'Hz')}` }] : [])],
    },
  ];
}

function placeOps(_state: CalcState, solved: Solved, context: CalcContext): Op[] {
  const result = solved.extra as ReturnType<typeof solveLcCircuit>;
  return ladderOps({ source: { id: 'V1', type: 'vsin', p: { amp: 1, freq: +result.f0.toPrecision(6) } }, els: result.els }, context.placeAt);
}
const actions: CalcAction[] = [
  { id: 'place', label: 'Place as circuit', primary: true, ops: placeOps, open: { view: 'schematic', note: 'Placed the resonant circuit (L1, C1, R1) with source V1 and probes IN and OUT.' } },
  {
    id: 'ac', label: 'Place and run AC analysis', ops: placeOps,
    open: (_state, solved) => {
      const result = solved.extra as ReturnType<typeof solveLcCircuit>, frequencySpan = Math.max(10, Math.min(1000, 200 / Math.min(result.q, 20)));
      return {
        view: 'split',
        analysis: { kind: 'ac', args: { source: 'V1', fStart: +(result.f0 / frequencySpan).toPrecision(4), fStop: +(result.f0 * frequencySpan).toPrecision(4), ppd: 200 } },
        // at resonance the reactances cancel: the gain is 0 dB and the phase 0 degrees at f0
        measurements: [
          { name: 'Resonance gain at f0', kind: 'gain', signal: 'V(OUT)', args: { at: +result.f0.toPrecision(6) }, min: -0.05, max: 0.05 },
          { name: 'Resonance phase at f0', kind: 'phase', signal: 'V(OUT)', args: { at: +result.f0.toPrecision(6) }, min: -1, max: 1 },
        ],
        note: trf('Placed the resonant circuit and ran the AC analysis. At f0 = {f0} the gain must be 0 dB and the phase 0 degrees.', { f0: eng(result.f0, 'Hz') }),
      };
    },
  },
  {
    id: 'apply', label: (_state, context) => { const selectedInductor = context.selection.find(part => part.type === 'ind'), selectedCapacitor = context.selection.find(part => part.type === 'cap'); return selectedInductor && selectedCapacitor ? trf('Apply to selected parts ({ids})', { ids: `${selectedInductor.id}, ${selectedCapacitor.id}` }) : tr('Apply to selected parts'); },
    when: (_state, context) => context.selection.some(part => part.type === 'ind') && context.selection.some(part => part.type === 'cap'),
    ops: (_state, solved, context) => {
      const result = solved.extra as ReturnType<typeof solveLcCircuit>, selectedInductor = context.selection.find(part => part.type === 'ind')!, selectedCapacitor = context.selection.find(part => part.type === 'cap')!;
      return [{ op: 'set', id: selectedInductor.id, key: 'l', value: +result.v.l.toPrecision(6) }, { op: 'set', id: selectedCapacitor.id, key: 'c', value: +result.v.c.toPrecision(6) }];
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
  formulas: state => ({
    title: isParallelTank(state) ? 'Parallel tank' : 'Series resonance',
    items: [
      { lhs: 'f<sub>0</sub>', num: '1', den: '2π√(LC)' },
      { lhs: 'Z<sub>0</sub>', num: '√L', den: '√C' },
      isParallelTank(state) ? { lhs: 'Q', num: 'R', den: 'Z<sub>0</sub>' } : { lhs: 'Q', num: 'Z<sub>0</sub>', den: 'R' },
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
    const selectedInductor = sel.find(part => part.type === 'ind'), selectedCapacitor = sel.find(part => part.type === 'cap');
    const inductance = +selectedInductor?.p?.l, capacitance = +selectedCapacitor?.p?.c;
    if (selectedInductor && selectedCapacitor && inductance > 0 && capacitance > 0) return { why: trf('{l} {lv} and {c} {cv} selected: resonance at {f}', { l: selectedInductor.id, lv: eng(inductance, 'H'), c: selectedCapacitor.id, cv: eng(capacitance, 'F'), f: eng(1 / (FULL_TURN_RADIANS * Math.sqrt(inductance * capacitance)), 'Hz') }), v: { l: inductance, c: capacitance }, solve: 'f', parts: [selectedInductor.id, selectedCapacitor.id] };
    return null;
  },
};
register(def);
export default def;
