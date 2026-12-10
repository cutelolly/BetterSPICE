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

const FULL_TURN_RADIANS = 2 * Math.PI;
const isCapacitor = (state: CalcState) => state.c.tab === 'C';

export function solveReactance(state: CalcState) {
  const values = { ...state.v };
  const solveMode = state.solve ?? 'x';
  if (isCapacitor(state)) {
    if (solveMode === 'f') values.f = 1 / (FULL_TURN_RADIANS * values.x * values.c);
    else if (solveMode === 'c') values.c = 1 / (FULL_TURN_RADIANS * values.f * values.x);
    else values.x = 1 / (FULL_TURN_RADIANS * values.f * values.c);
  } else {
    if (solveMode === 'f') values.f = values.x / (FULL_TURN_RADIANS * values.l);
    else if (solveMode === 'l') values.l = values.x / (FULL_TURN_RADIANS * values.f);
    else values.x = FULL_TURN_RADIANS * values.f * values.l;
  }
  return values;
}
/** @deprecated Use solveReactance. */
export const reactSolve = solveReactance;

function solve(state: CalcState): Solved {
  const values = solveReactance(state);
  const capacitorSelected = isCapacitor(state);
  return {
    v: values,
    outputs: [
      { label: capacitorSelected ? 'Reactance XC' : 'Reactance XL', value: values.x, unit: 'Ω', accent: true },
      { label: 'Frequency', value: values.f, unit: 'Hz' },
      capacitorSelected ? { label: 'Capacitance', value: values.c, unit: 'F' } : { label: 'Inductance', value: values.l, unit: 'H' },
      { label: 'Admittance', value: 1 / values.x, unit: 'S' },
    ],
    notes: [capacitorSelected ? 'The reactance of a capacitor halves each time the frequency doubles.' : 'The reactance of an inductor doubles each time the frequency doubles.'],
    extra: { v: values, c: capacitorSelected },
  };
}

function visuals(_state: CalcState, solved: Solved): Visual[] {
  const { v: values, c: isCapacitor } = solved.extra as { v: Record<string, number>; c: boolean };
  if (!(values.f > 0) || !isFinite(values.f)) return [];
  const pts: [number, number][] = [];
  for (let pointIndex = 0; pointIndex <= 120; pointIndex++) { const frequency = values.f / 100 * 10 ** (4 * pointIndex / 120); pts.push([frequency, isCapacitor ? 1 / (FULL_TURN_RADIANS * frequency * values.c) : FULL_TURN_RADIANS * frequency * values.l]); }
  const elements: El[] = isCapacitor ? [{ at: 'series', t: 'R', v: values.x, id: 'R1' }, { at: 'shunt', t: 'C', v: values.c, id: 'C1' }] : [{ at: 'series', t: 'R', v: values.x, id: 'R1' }, { at: 'shunt', t: 'L', v: values.l, id: 'L1' }];
  return [
    { kind: 'xy', title: 'Reactance against frequency', xLabel: 'Frequency (Hz)', yLabel: 'Reactance (Ω)', logX: true, logY: true, series: [{ name: isCapacitor ? 'XC' : 'XL', pts, color: 'var(--accent)' }], markers: [{ x: values.f, y: values.x, label: `${eng(values.x, 'Ω')} at ${eng(values.f, 'Hz')}` }] } as Visual,
    { kind: 'schematic', title: 'Check circuit: R = X', ...ladderSketch(elements, { source: { kind: 'sine', label: 'V1', value: 'AC 1 V' } }) },
  ];
}

function circuitElements(solved: Solved): El[] {
  const { v: values, c: isCapacitor } = solved.extra as { v: Record<string, number>; c: boolean };
  return isCapacitor ? [{ at: 'series', t: 'R', v: +values.x.toPrecision(6), id: 'R1' }, { at: 'shunt', t: 'C', v: +values.c.toPrecision(6), id: 'C1' }] : [{ at: 'series', t: 'R', v: +values.x.toPrecision(6), id: 'R1' }, { at: 'shunt', t: 'L', v: +values.l.toPrecision(6), id: 'L1' }];
}
function placeOps(_state: CalcState, solved: Solved, context: CalcContext): Op[] {
  return ladderOps({ source: { id: 'V1', type: 'vsin', p: { amp: 1, freq: +solved.extra.v.f.toPrecision(6) } }, els: circuitElements(solved) }, context.placeAt);
}
const actions: CalcAction[] = [
  {
    id: 'ac', label: 'Place the check and run AC analysis', primary: true, ops: placeOps,
    open: (_state, solved) => {
      const values = solved.extra.v as Record<string, number>, analysisFrequency = +values.f.toPrecision(6);
      return {
        view: 'split',
        analysis: { kind: 'ac', args: { source: 'V1', fStart: +(values.f / 100).toPrecision(4), fStop: +(values.f * 100).toPrecision(4), ppd: 100 } },
        measurements: [{ name: 'Reactance check gain', kind: 'gain', signal: 'V(OUT)', args: { at: analysisFrequency }, min: -3.0603, max: -2.9603 }, { name: 'Reactance check phase', kind: 'phase', signal: 'V(OUT)', args: { at: analysisFrequency }, ...(solved.extra.c ? { min: -45.5, max: -44.5 } : { min: 44.5, max: 45.5 }) }],
        note: trf('Placed the part with a {r} resistor in front. Where the reactance equals R the output is 3.01 dB down, and the analysis checks that at {f}.', { r: eng(values.x, 'Ω'), f: eng(values.f, 'Hz') }),
      };
    },
  },
  {
    id: 'apply', label: (state, context) => { const selectedPart = context.selection.find(candidatePart => candidatePart.type === (isCapacitor(state) ? 'cap' : 'ind')); return selectedPart ? trf('Apply to selected part ({id})', { id: selectedPart.id }) : tr('Apply to selected part'); },
    when: (state, context) => context.selection.some(candidatePart => candidatePart.type === (isCapacitor(state) ? 'cap' : 'ind')),
    ops: (state, solved, context) => { const selectedPart = context.selection.find(candidatePart => candidatePart.type === (isCapacitor(state) ? 'cap' : 'ind'))!; return [{ op: 'set', id: selectedPart.id, key: isCapacitor(state) ? 'c' : 'l', value: +(isCapacitor(state) ? solved.v.c : solved.v.l).toPrecision(6) }]; },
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
    { key: 'l', label: 'Inductance', unit: 'H', units: [['nH', 1e-9], ['µH', 1e-6], ['mH', 1e-3]], value: 10e-6, solvable: true, min: 0, when: state => !isCapacitor(state), from: 'part:l' },
    { key: 'c', label: 'Capacitance', unit: 'F', units: [['pF', 1e-12], ['nF', 1e-9], ['µF', 1e-6]], value: 100e-9, solvable: true, min: 0, when: isCapacitor, from: 'part:c' },
    { key: 'x', label: 'Reactance', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 62.83, solvable: true, min: 0 },
  ],
  solveDefault: 'x',
  solve, visuals, actions,
  formulas: state => ({ title: isCapacitor(state) ? 'Capacitive reactance' : 'Inductive reactance', items: isCapacitor(state) ? [{ lhs: 'X<sub>C</sub>', num: '1', den: '2πfC' }, { lhs: 'C', num: '1', den: '2πfX<sub>C</sub>' }, { lhs: 'f', num: '1', den: '2πCX<sub>C</sub>' }] : [{ lhs: 'X<sub>L</sub>', num: '2πfL' }, { lhs: 'L', num: 'X<sub>L</sub>', den: '2πf' }, { lhs: 'f', num: 'X<sub>L</sub>', den: '2πL' }] }),
  advanced: {
    load: () => import('../adv/reactance/view'),
    defaults: defaultsReact,
    links: [{ simple: 'f', adv: 'v.f' }, { simple: 'l', adv: 'v.l' }, { simple: 'c', adv: 'v.c' }, { simple: 'x', adv: 'v.x' }],
    choiceLinks: [{ simple: 'tab', adv: 'head.part', map: { L: 'L', C: 'C' } }],
  },
  related: ['filter', 'lc', 'tau'],
  source: 'Reactance of ideal parts. A real capacitor has ESL and a real inductor winding capacitance: past their self-resonance the curves turn over.',
  suggest: (sel): CalcSuggestion | null => {
    const selectedInductor = sel.find(part => part.type === 'ind'), selectedCapacitor = sel.find(part => part.type === 'cap');
    if (selectedInductor && +selectedInductor.p?.l > 0 && !selectedCapacitor) return { why: trf('{id} {value} selected: XL = {x} at 1 MHz', { id: selectedInductor.id, value: eng(+selectedInductor.p.l, 'H'), x: eng(FULL_TURN_RADIANS * 1e6 * +selectedInductor.p.l, 'Ω') }), v: { l: +selectedInductor.p.l }, c: { tab: 'L' }, solve: 'x', parts: [selectedInductor.id] };
    if (selectedCapacitor && +selectedCapacitor.p?.c > 0 && !selectedInductor) return { why: trf('{id} {value} selected: XC = {x} at 1 MHz', { id: selectedCapacitor.id, value: eng(+selectedCapacitor.p.c, 'F'), x: eng(1 / (FULL_TURN_RADIANS * 1e6 * +selectedCapacitor.p.c), 'Ω') }), v: { c: +selectedCapacitor.p.c }, c: { tab: 'C' }, solve: 'x', parts: [selectedCapacitor.id] };
    return null;
  },
};
register(def);
export default def;
