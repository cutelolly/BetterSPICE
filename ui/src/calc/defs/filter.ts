// Low pass / high pass filter: RC and RL first-order sections, and doubly terminated LC ladders (Pi, T), Butterworth or
// Chebyshev 0.5 dB, orders 2 to 7, with exact values or the nearest E12 / E24 ones. The -3 dB point is found on the
// response of the values shown (the ABCD product of the parts, as the AC analysis solves the same circuit), so rounding
// to standard values shows in it. Method: Matthaei, Young and Jones, Microwave Filters (1964), prototype values g.
import { register, type CalcDef, type CalcState, type Solved, type Visual, type CalcContext, type CalcAction, type CalcSuggestion, type CalcOpen } from '../types';
import type { Op } from '../../editor/docops';
import { eng as formatEngineering } from '../../shell/format';
import { ladderH, lcLadder, find3db, cdb, unitOf, type El } from '../lib/num';
import { ladderOps } from '../lib/ladder';
import { ladderSketch } from '../lib/sketch';
import { defaults as advDefaults } from '../adv/filter/defaults';
import { tr, trf } from '@/i18n/tr';

const FULL_TURN_RADIANS = 2 * Math.PI;
const isLadder = (state: CalcState) => state.c.cfg === 'PI' || state.c.cfg === 'T';
const RESISTANCE_UNITS: [string, number][] = [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]];
const CAPACITANCE_UNITS: [string, number][] = [['pF', 1e-12], ['nF', 1e-9], ['µF', 1e-6]];
const INDUCTANCE_UNITS: [string, number][] = [['nH', 1e-9], ['µH', 1e-6], ['mH', 1e-3]];
const FREQUENCY_UNITS: [string, number][] = [['Hz', 1], ['kHz', 1e3], ['MHz', 1e6]];

export interface FilterDesign {
  els: El[]; rs: number; rl: number; fc: number; f3: number; low: boolean; ladder: boolean;
  /** the passband frequency the -3 dB point is measured from (the first point of the AC sweep the action runs) */
  fRef: number;
  /** gain at fRef in dB, absolute (V(OUT) for a 1 V source) */
  gRef: number;
  g?: number[];
}

export function design(state: CalcState): { v: Record<string, number>; d: FilterDesign } {
  const isLowPass = (state.c.tab ?? 'low') !== 'high', values = { ...state.v };
  let elements: El[], sourceResistance = 0, loadResistance = Infinity, cutoffFrequency: number, prototypeCoefficients: number[] | undefined;
  if (!isLadder(state)) {
    const isRc = (state.c.cfg ?? 'RC') === 'RC';
    let solveMode = state.solve ?? 'f';
    if (solveMode === (isRc ? 'l' : 'c')) solveMode = 'f';
    if (isRc) {
      if (solveMode === 'f') values.f = 1 / (FULL_TURN_RADIANS * values.r * values.c); else if (solveMode === 'r') values.r = 1 / (FULL_TURN_RADIANS * values.c * values.f); else values.c = 1 / (FULL_TURN_RADIANS * values.r * values.f);
      elements = isLowPass ? [{ at: 'series', t: 'R', v: values.r, id: 'R1' }, { at: 'shunt', t: 'C', v: values.c, id: 'C1' }] : [{ at: 'series', t: 'C', v: values.c, id: 'C1' }, { at: 'shunt', t: 'R', v: values.r, id: 'R1' }];
    } else {
      if (solveMode === 'f') values.f = values.r / (FULL_TURN_RADIANS * values.l); else if (solveMode === 'r') values.r = FULL_TURN_RADIANS * values.l * values.f; else values.l = values.r / (FULL_TURN_RADIANS * values.f);
      elements = isLowPass ? [{ at: 'series', t: 'L', v: values.l, id: 'L1' }, { at: 'shunt', t: 'R', v: values.r, id: 'R1' }] : [{ at: 'series', t: 'R', v: values.r, id: 'R1' }, { at: 'shunt', t: 'L', v: values.l, id: 'L1' }];
    }
    cutoffFrequency = values.f;
  } else {
    cutoffFrequency = values.fl;
    const filterOrder = Math.min(7, Math.max(2, Math.round(+(state.c.n ?? '3'))));
    const ladderDesign = lcLadder(filterOrder, state.c.apx === 'cheb' ? 'cheb' : 'butter', state.c.cfg === 'PI', isLowPass, cutoffFrequency, values.z, state.c.e ?? 'exact');
    elements = ladderDesign.els; sourceResistance = ladderDesign.rs; loadResistance = ladderDesign.rl; prototypeCoefficients = ladderDesign.g;
  }
  // the first (low pass) or last (high pass) point of the AC sweep the action runs, rounded as the sweep is
  const referenceFrequency = +(isLowPass ? cutoffFrequency / 100 : cutoffFrequency * 100).toPrecision(4);
  const responseMagnitude = (frequency: number) => ladderH(elements, sourceResistance, loadResistance, frequency);
  const minus3dbFrequency = find3db(responseMagnitude, referenceFrequency, cutoffFrequency / 30, cutoffFrequency * 30, isLowPass);
  return { v: values, d: { els: elements, rs: sourceResistance, rl: loadResistance, fc: cutoffFrequency, f3: minus3dbFrequency, low: isLowPass, ladder: isLadder(state), fRef: referenceFrequency, gRef: cdb(responseMagnitude(referenceFrequency)), g: prototypeCoefficients } };
}

function solve(state: CalcState): Solved {
  const { v: values, d: filterDesign } = design(state);
  const outputs: Solved['outputs'] = [
    { label: 'Cutoff (design)', value: filterDesign.fc, unit: 'Hz', accent: true },
    // the -3 dB point is measured from the passband gain: the gain at DC for a low pass (owner 21 Nov: a Chebyshev's
    // ripple peak is not the reference), the gain at high frequency for a high pass
    { label: filterDesign.low ? '−3 dB from the DC gain' : '−3 dB from passband gain', value: filterDesign.f3, unit: 'Hz' },
  ];
  const notes: string[] = [], warnings: string[] = [];
  if (!filterDesign.ladder) {
    outputs.push({ label: 'Time constant', value: state.c.cfg === 'RL' ? values.l / values.r : values.r * values.c, unit: 's' });
    outputs.push({ label: 'Rolloff', value: 20, unit: '', text: '20 dB/dec' });
  } else {
    outputs.push({ label: 'Rolloff', value: 20 * filterDesign.els.length, unit: '', text: `${20 * filterDesign.els.length} dB/dec` });
    outputs.push({ label: 'Load', value: filterDesign.rl, unit: 'Ω' });
    if (state.c.apx === 'cheb') notes.push(trf('The cutoff of a Chebyshev filter is the edge of its 0.5 dB ripple band. Measured from the gain at {at}, the gain is 3 dB down at {f3}.', { at: filterDesign.low ? tr('DC') : tr('high frequency'), f3: formatEngineering(filterDesign.f3, 'Hz') }));
    if (filterDesign.els.length % 2 === 0 && state.c.apx === 'cheb') notes.push(trf('An even-order Chebyshev filter needs a load of {rl} for the response shown.', { rl: formatEngineering(filterDesign.rl, 'Ω') }));
    if ((state.c.e ?? 'exact') !== 'exact') notes.push(trf('With {series} values the −3 dB point moves {pct} % from the exact design.', { series: state.c.e as string, pct: ((filterDesign.f3 / (state.c.apx === 'cheb' ? find3dbExact(state) : filterDesign.fc) - 1) * 100).toFixed(1) }));
  }
  if (!(filterDesign.fc > 0) || !isFinite(filterDesign.fc)) warnings.push('Enter positive values to get a cutoff.');
  return { v: values, outputs, notes, warnings, extra: filterDesign };
}
/** the -3 dB point of the exact-valued ladder (what rounding to a series moves it from) */
function find3dbExact(state: CalcState) { return design({ ...state, c: { ...state.c, e: 'exact' } }).d.f3; }

function visuals(_state: CalcState, solved: Solved): Visual[] {
  const filterDesign: FilterDesign = solved.extra;
  if (!(filterDesign.fc > 0) || !isFinite(filterDesign.fc)) return [];
  const passbandReference = ladderH(filterDesign.els, filterDesign.rs, filterDesign.rl, filterDesign.fRef);
  const outputRows: Visual[] = [
    { kind: 'schematic', title: 'Circuit', ...ladderSketch(filterDesign.els) },
    {
      kind: 'bode', title: 'Response', fStart: filterDesign.fc / 100, fStop: filterDesign.fc * 100, minDb: filterDesign.els.length > 2 ? -80 : -50,
      h: frequency => { const x = ladderH(filterDesign.els, filterDesign.rs, filterDesign.rl, frequency), m = Math.hypot(passbandReference[0], passbandReference[1]); return [x[0] / m, x[1] / m]; },
      markers: [{ f: filterDesign.fc, label: `fc ${formatEngineering(filterDesign.fc, 'Hz')}` }, ...(Math.abs(filterDesign.f3 / filterDesign.fc - 1) > 0.01 ? [{ f: filterDesign.f3, label: `−3 dB ${formatEngineering(filterDesign.f3, 'Hz')}` }] : [])],
    },
  ];
  if (filterDesign.ladder) outputRows.push({ kind: 'table', title: 'Part values', head: ['Part', 'Where', 'Value'], rows: [['RS', 'source', formatEngineering(filterDesign.rs, 'Ω')], ...filterDesign.els.map(element => [element.id!, element.at, formatEngineering(element.v, unitOf(element.t))]), ['RL', 'load', formatEngineering(filterDesign.rl, 'Ω')]] });
  return outputRows;
}

function formulas(state: CalcState) {
  if (!isLadder(state)) {
    if ((state.c.cfg ?? 'RC') === 'RC') return { title: 'RC filter formulas', items: [{ lhs: 'f<sub>c</sub>', num: '1', den: '2πRC' }, { lhs: 'C', num: '1', den: '2πRf<sub>c</sub>' }, { lhs: 'R', num: '1', den: '2πCf<sub>c</sub>' }] };
    return { title: 'RL filter formulas', items: [{ lhs: 'f<sub>c</sub>', num: 'R', den: '2πL' }, { lhs: 'L', num: 'R', den: '2πf<sub>c</sub>' }, { lhs: 'R', num: '2πLf<sub>c</sub>' }] };
  }
  const n = Math.round(+(state.c.n ?? '3')), prototypeCoefficients = lcLadder(n, state.c.apx === 'cheb' ? 'cheb' : 'butter', true, true, 1, 1).g;
  return {
    title: trf('{apx} ladder, prototype values g<sub>k</sub>', { apx: state.c.apx === 'cheb' ? tr('Chebyshev 0.5 dB') : tr('Butterworth') }),
    items: (state.c.tab === 'high'
      ? [{ lhs: 'C<sub>k</sub>', num: '1', den: '2πf<sub>c</sub>Z<sub>0</sub>g<sub>k</sub>' }, { lhs: 'L<sub>k</sub>', num: 'Z<sub>0</sub>', den: '2πf<sub>c</sub>g<sub>k</sub>' }]
      : [{ lhs: 'C<sub>k</sub>', num: 'g<sub>k</sub>', den: '2πf<sub>c</sub>Z<sub>0</sub>' }, { lhs: 'L<sub>k</sub>', num: 'g<sub>k</sub>Z<sub>0</sub>', den: '2πf<sub>c</sub>' }] as any[])
      .concat([{ text: `g = ${prototypeCoefficients.slice(1, n + 1).map(prototypeValue => prototypeValue.toFixed(4)).join(', ')}` }]),
  };
}

/* ---------- actions ---------- */
const names = (filterDesign: FilterDesign) => filterDesign.els.map(element => element.id).join(', ');
function placeOps(_state: CalcState, solved: Solved, context: CalcContext): Op[] {
  const filterDesign: FilterDesign = solved.extra;
  return ladderOps({ source: { id: 'V1', type: 'vsin', p: { amp: 1, freq: +filterDesign.fc.toPrecision(6) } }, rs: filterDesign.ladder ? filterDesign.rs : undefined, els: filterDesign.els, rl: filterDesign.ladder ? filterDesign.rl : undefined }, context.placeAt);
}
/** The AC sweep of the check: from just past the passband point the -3 dB point is measured from (two decades from
 *  fc) to where the response is about 100 dB down (at most two decades on that side), so the plot keeps a readable floor
 *  whatever the order. */
export function acSweep(filterDesign: FilterDesign) {
  const responseDb = (frequency: number) => cdb(ladderH(filterDesign.els, filterDesign.rs, filterDesign.rl, frequency)) - filterDesign.gRef;
  let lowerFrequencyFactor = 1, upperFrequencyFactor = 100;
  if (responseDb(filterDesign.low ? filterDesign.fc * 100 : filterDesign.fc / 100) > -100) lowerFrequencyFactor = upperFrequencyFactor = 100;
  else for (let bisectionIndex = 0; bisectionIndex < 50; bisectionIndex++) { const midpointFactor = Math.sqrt(lowerFrequencyFactor * upperFrequencyFactor); if (responseDb(filterDesign.low ? filterDesign.fc * midpointFactor : filterDesign.fc / midpointFactor) > -100) lowerFrequencyFactor = midpointFactor; else upperFrequencyFactor = midpointFactor; }
  const frequencySpan = Math.max(lowerFrequencyFactor, 2), sweepPoints = filterDesign.ladder ? filterDesign.els.length : 1;
  return { source: 'V1', fStart: +(filterDesign.low ? filterDesign.fRef / 1.01 : filterDesign.fc / frequencySpan).toPrecision(4), fStop: +(filterDesign.low ? filterDesign.fc * frequencySpan : filterDesign.fRef * 1.01).toPrecision(4), ppd: sweepPoints > 3 ? 200 : 100 };
}
/** the measurements that check the placed filter against the calculator: the -3 dB point within 1 %, the passband gain */
export function filterMeasurements(filterDesign: FilterDesign) {
  const measurements: NonNullable<CalcOpen['measurements']> = [];
  if (filterDesign.low) measurements.push({ name: 'Filter -3 dB', kind: 'bw3db', signal: 'V(OUT)', min: +(filterDesign.f3 * 0.99).toPrecision(6), max: +(filterDesign.f3 * 1.01).toPrecision(6) });
  else {
    // a rising edge has no bw3db: the gain at the calculator's -3 dB point, with limits that are 1 % of frequency on the
    // slope there (a steep high pass moves many dB in 1 %)
    const responseDb = (frequency: number) => cdb(ladderH(filterDesign.els, filterDesign.rs, filterDesign.rl, frequency)), slope = Math.abs(responseDb(filterDesign.f3 * 1.001) - responseDb(filterDesign.f3 / 1.001)) / (2 * Math.log(1.001));
    const gainTolerance = Math.max(0.05, slope * Math.log(1.01));
    measurements.push({ name: 'Filter gain at -3 dB point', kind: 'gain', signal: 'V(OUT)', args: { at: +filterDesign.f3.toPrecision(6) }, min: +(filterDesign.gRef - 3.0103 - gainTolerance).toFixed(3), max: +(filterDesign.gRef - 3.0103 + gainTolerance).toFixed(3) });
  }
  measurements.push({ name: 'Filter passband gain', kind: 'gain', signal: 'V(OUT)', args: { at: +filterDesign.fRef.toPrecision(6) }, min: +(filterDesign.gRef - 0.1).toFixed(3), max: +(filterDesign.gRef + 0.1).toFixed(3) });
  return measurements;
}

/** the selected parts the values go into: for each element of the design one selected part of its kind, in order */
function targets(solved: Solved | null, context: CalcContext, state: CalcState): { id: string; key: string; v: number }[] | null {
  const filterDesign: FilterDesign | undefined = solved?.extra ?? design(state).d;
  if (!filterDesign) return null;
  const selectedPartsByKind = { R: context.selection.filter(part => part.type === 'res'), L: context.selection.filter(part => part.type === 'ind'), C: context.selection.filter(part => part.type === 'cap') };
  const nextPartIndices = { R: 0, L: 0, C: 0 };
  const outputRows: { id: string; key: string; v: number }[] = [];
  for (const element of filterDesign.els) { const part = selectedPartsByKind[element.t][nextPartIndices[element.t]++]; if (!part) return null; outputRows.push({ id: part.id, key: element.t === 'R' ? 'r' : element.t === 'L' ? 'l' : 'c', v: +element.v.toPrecision(6) }); }
  return outputRows;
}

const actions: CalcAction[] = [
  { id: 'place', label: 'Place as circuit', primary: true, ops: placeOps, open: (_state, r) => ({ view: 'schematic', note: trf('Placed the filter ({names}) with source V1 and probes IN and OUT.', { names: names(r.extra) }) }) },
  {
    id: 'ac', label: 'Place and run AC analysis', ops: placeOps,
    open: (_state, solved) => {
      const filterDesign: FilterDesign = solved.extra;
      return {
        view: 'split',
        analysis: { kind: 'ac', args: acSweep(filterDesign) },
        measurements: filterMeasurements(filterDesign),
        note: trf('Placed the filter ({names}) with source V1 and probes IN and OUT, then ran the AC analysis. The −3 dB point is checked against the calculator.', { names: names(filterDesign) }),
      };
    },
  },
  {
    id: 'apply', label: (state, context) => { const target = targets(null, context, state); return target ? trf('Apply to selected parts ({ids})', { ids: target.map(selectedTarget => selectedTarget.id).join(', ') }) : tr('Apply to selected parts'); },
    when: (state, context) => !!targets(null, context, state),
    ops: (state, solved, context) => (targets(solved, context, state) ?? []).map(target => ({ op: 'set', id: target.id, key: target.key, value: target.v } as Op)),
  },
];

/** a Simple value that is still the field's default (NaN: not typed, so it does not override the Advanced default) */
const defaultIfUnchanged = (fieldKey: string, fieldValue: number) => (fieldValue === def.fields.find(frequency => frequency.key === fieldKey)?.value ? NaN : fieldValue);
const def: CalcDef = {
  id: 'filter', title: 'Low pass / high pass filter', group: 'Circuit',
  icon: '<path d="M3 6h9c4 0 6 10 15 10" /><path d="M3 4v22h26" /><path d="M14 4v22" stroke-dasharray="2 2"/>',
  blurb: 'Pick the type and the parts, enter any two values and the third follows. Ladder filters (Pi, T) are designed from the cutoff and the line impedance. The plot is the response of the values shown, worked out the way the AC analysis does it.',
  keywords: ['filter', 'low pass', 'high pass', 'lowpass', 'highpass', 'rc', 'rl', 'lc', 'butterworth', 'chebyshev', 'cutoff', 'corner', 'bode', '-3 db', 'pi', 't', 'ladder'],
  choices: [
    { key: 'tab', label: 'Pass', value: 'low', options: [{ value: 'low', label: 'Low pass' }, { value: 'high', label: 'High pass' }] },
    { key: 'cfg', label: 'Configuration', value: 'RC', options: [{ value: 'RC', label: 'RC' }, { value: 'RL', label: 'RL' }, { value: 'PI', label: 'LC Pi' }, { value: 'T', label: 'LC T' }] },
    { key: 'apx', label: 'Response', value: 'butter', when: isLadder, options: [{ value: 'butter', label: 'Butterworth' }, { value: 'cheb', label: 'Chebyshev 0.5 dB' }] },
    { key: 'n', label: 'Order', value: '3', when: isLadder, options: ['2', '3', '4', '5', '6', '7'].map(orderValue => ({ value: orderValue, label: orderValue })) },
    { key: 'e', label: 'Part values', value: 'exact', when: isLadder, options: [{ value: 'exact', label: 'Exact' }, { value: 'E12', label: 'Nearest E12' }, { value: 'E24', label: 'Nearest E24' }] },
  ],
  fields: [
    { key: 'r', label: 'Resistance', unit: 'Ω', units: RESISTANCE_UNITS, value: 22, solvable: true, min: 0, when: state => !isLadder(state), from: 'part:r' },
    { key: 'c', label: 'Capacitance', unit: 'F', units: CAPACITANCE_UNITS, value: 10e-9, solvable: true, min: 0, when: state => !isLadder(state) && (state.c.cfg ?? 'RC') === 'RC', from: 'part:c' },
    { key: 'l', label: 'Inductance', unit: 'H', units: INDUCTANCE_UNITS, value: 10e-6, solvable: true, min: 0, when: state => state.c.cfg === 'RL', from: 'part:l' },
    { key: 'f', label: '−3 dB cutoff frequency', unit: 'Hz', units: FREQUENCY_UNITS, value: 723.4e3, solvable: true, min: 0, when: state => !isLadder(state) },
    { key: 'fl', label: 'Cutoff frequency', unit: 'Hz', units: FREQUENCY_UNITS, value: 10e6, min: 0, when: isLadder },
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
      { simple: 'f', adv: 'fc', toAdv: (advancedFieldValue, state) => (isLadder(state) ? NaN : defaultIfUnchanged('f', advancedFieldValue)) },
      { simple: 'fl', adv: 'fc', toAdv: (advancedFieldValue, state) => (isLadder(state) ? defaultIfUnchanged('fl', advancedFieldValue) : NaN) },
    ],
    choiceLinks: [{ simple: 'tab', adv: 'pass' }, { simple: 'apx', adv: 'apx', map: { butter: 'butter', cheb: 'cheb' } }],
  },
  suggest: (sel): CalcSuggestion | null => {
    const selectedResistor = sel.find(part => part.type === 'res'), selectedCapacitor = sel.find(part => part.type === 'cap'), selectedInductor = sel.find(part => part.type === 'ind');
    const resistance = +selectedResistor?.p?.r, capacitance = +selectedCapacitor?.p?.c, inductance = +selectedInductor?.p?.l;
    if (selectedResistor && selectedCapacitor && resistance > 0 && capacitance > 0) return { why: trf('{r} {rv} and {c} {cv} selected: RC low pass at {f}', { r: selectedResistor.id, rv: formatEngineering(resistance, 'Ω'), c: selectedCapacitor.id, cv: formatEngineering(capacitance, 'F'), f: formatEngineering(1 / (FULL_TURN_RADIANS * resistance * capacitance), 'Hz') }), v: { r: resistance, c: capacitance }, c: { cfg: 'RC' }, solve: 'f', parts: [selectedResistor.id, selectedCapacitor.id] };
    if (selectedResistor && selectedInductor && resistance > 0 && inductance > 0) return { why: trf('{r} {rv} and {l} {lv} selected: RL low pass at {f}', { r: selectedResistor.id, rv: formatEngineering(resistance, 'Ω'), l: selectedInductor.id, lv: formatEngineering(inductance, 'H'), f: formatEngineering(resistance / (FULL_TURN_RADIANS * inductance), 'Hz') }), v: { r: resistance, l: inductance }, c: { cfg: 'RL' }, solve: 'f', parts: [selectedResistor.id, selectedInductor.id] };
    return null;
  },
};
register(def);
export default def;
