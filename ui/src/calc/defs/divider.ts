// Voltage divider, two modes.
//   Solve: any three of Vs, R1, R2 and Vout given and the fourth worked out (a SOLVE chip picks the unknown), with the
//   current, the power in each resistor and the output resistance.
//   Pick from a series: the best pairs of standard resistors (E12, E24, E96) for an output from an input, ranked by the
//   error of the output they really give. Every R2 of the series in the chosen total resistance range is tried with the
//   two standard R1 next to the exact one.
// Both take a load on the output. Vout = Vs R2' / (R1 + R2'), R2' = R2 || RL.
import { register, type CalcDef, type CalcState, type Solved, type Visual, type CalcContext, type CalcAction, type CalcSuggestion, type Output } from '../types';
import type { Op } from '../../editor/docops';
import { eng } from '../../shell/format';
import { seriesValues, around, signedFixed, type El } from '../lib/num';
import { ladderOps } from '../lib/ladder';
import { ladderSketch } from '../lib/sketch';
import { defaults as advDefaults } from '../adv/divider/defaults';
import { tr, trf } from '@/i18n/tr';

export interface Pair { r1: number; r2: number; vout: number; err: number; i: number; p: number }
const parallelResistance = (firstResistance: number, secondResistance: number) => (isFinite(secondResistance) ? firstResistance * secondResistance / (firstResistance + secondResistance) : firstResistance);
export function calculateLoadedOutputVoltage(inputVoltage: number, topResistance: number, bottomResistance: number, loadResistance = Infinity) {
  const effectiveBottomResistance = parallelResistance(bottomResistance, loadResistance);
  return inputVoltage * effectiveBottomResistance / (topResistance + effectiveBottomResistance);
}
/** @deprecated 使用 calculateLoadedOutputVoltage。 */
export const vout = calculateLoadedOutputVoltage;

/** Pairs ranked best first: |error|, then how close R1 + R2 is to the total asked for. */
export function bestPairs(inputVoltage: number, requestedOutputVoltage: number, totalResistance: number, seriesName: string, loadResistance = Infinity, pairCount = 10): Pair[] {
  if (!(inputVoltage > 0) || !(requestedOutputVoltage > 0) || requestedOutputVoltage >= inputVoltage || !(totalResistance > 0)) return [];
  const pairs: Pair[] = [], seen = new Set<string>();
  // the half decade either side of the total holds the useful pairs
  for (const bottomResistance of seriesValues(seriesName, totalResistance / 100, totalResistance * 3.2)) {
    const effectiveBottomResistance = parallelResistance(bottomResistance, loadResistance), idealTopResistance = effectiveBottomResistance * (inputVoltage / requestedOutputVoltage - 1);
    if (!(idealTopResistance > 0)) continue;
    for (const topResistance of new Set(around(idealTopResistance, seriesName))) {
      if (topResistance + bottomResistance < totalResistance / 3.17 || topResistance + bottomResistance > totalResistance * 3.17) continue;
      const pairKey = `${topResistance}/${bottomResistance}`;
      if (seen.has(pairKey)) continue;
      seen.add(pairKey);
      const outputVoltage = calculateLoadedOutputVoltage(inputVoltage, topResistance, bottomResistance, loadResistance), dividerCurrent = inputVoltage / (topResistance + effectiveBottomResistance);
      pairs.push({ r1: topResistance, r2: bottomResistance, vout: outputVoltage, err: outputVoltage / requestedOutputVoltage - 1, i: dividerCurrent, p: inputVoltage * dividerCurrent });
    }
  }
  const distanceFromRequestedTotal = (pair: Pair) => Math.abs(Math.log((pair.r1 + pair.r2) / totalResistance));
  pairs.sort((firstPair, secondPair) => Math.abs(firstPair.err) - Math.abs(secondPair.err) || distanceFromRequestedTotal(firstPair) - distanceFromRequestedTotal(secondPair));
  return pairs.slice(0, pairCount);
}

/* ---------------------------------------------------------------- solving any one of Vs, R1, R2, Vout */
export type Unknown = 'vs' | 'r1' | 'r2' | 'vo';
export interface Known { vs: number; r1: number; r2: number; vo: number }
export type Solution = { ok: true; vs: number; r1: number; r2: number; vo: number } | { ok: false; why: string };
const NAME: Record<Unknown, string> = { vs: 'input voltage (Vs)', r1: 'R1', r2: 'R2', vo: 'output voltage (Vout)' };

/** Any three of Vs, R1, R2 and Vout given, the fourth worked out, with an optional load (Infinity: none) across R2.
 *  The values given are checked: a value that is not a number, a negative one, a resistor of zero, an output that is not
 *  below the input, an output a load makes unreachable. The value of the unknown in `k` is ignored. */
export function solveDivider(unknown: Unknown, knownValues: Known, loadResistance = Infinity): Solution {
  const invalid = (reason: string): Solution => ({ ok: false, why: reason });
  for (const key of ['vs', 'r1', 'r2', 'vo'] as Unknown[]) {
    if (key === unknown) continue;
    const fieldValue = knownValues[key];
    if (!Number.isFinite(fieldValue)) return invalid(trf('The {name} is not a number.', { name: tr(NAME[key]) }));
    if (fieldValue < 0) return invalid(trf('The {name} cannot be negative. Keep the supply positive and swap the resistors if the polarity is the other way.', { name: tr(NAME[key]) }));
    if ((key === 'r1' || key === 'r2') && fieldValue === 0) return invalid(trf('{name} cannot be zero: a resistor of zero ohms is a wire.', { name: tr(NAME[key]) }));
  }
  if (!(loadResistance > 0)) return invalid('The load has to be above zero ohms.');
  const { vs: supplyVoltage, r1: topResistance, r2: bottomResistance, vo: outputVoltage } = knownValues;
  const solution = (values: Partial<Known>): Solution => ({ ok: true, vs: supplyVoltage, r1: topResistance, r2: bottomResistance, vo: outputVoltage, ...values });
  if (unknown !== 'vs' && !(supplyVoltage > 0)) return invalid('The input voltage has to be above zero.');
  if (unknown === 'vo') return solution({ vo: supplyVoltage * parallelResistance(bottomResistance, loadResistance) / (topResistance + parallelResistance(bottomResistance, loadResistance)) });
  if (!(outputVoltage > 0)) return invalid(unknown === 'vs' ? 'The output voltage has to be above zero to work the input out from it.' : 'The output voltage has to be above zero to work a resistor out from it. At zero volts R2 would have to be a short.');
  if (unknown === 'vs') {
    const effectiveBottomResistance = parallelResistance(bottomResistance, loadResistance);
    return solution({ vs: outputVoltage * (topResistance + effectiveBottomResistance) / effectiveBottomResistance });
  }
  if (outputVoltage > supplyVoltage) return invalid(trf('Vout ({vo}) is above Vs ({vs}). A divider only gives an output below its input.', { vo: eng(outputVoltage, 'V'), vs: eng(supplyVoltage, 'V') }));
  if (outputVoltage === supplyVoltage) return invalid('Vout equals Vs. That needs R1 at zero ohms (a wire) or R2 open, so there is no divider to size.');
  if (unknown === 'r1') return solution({ r1: parallelResistance(bottomResistance, loadResistance) * (supplyVoltage / outputVoltage - 1) });
  // R2: the bottom resistance R2' = R1 Vout / (Vs - Vout), then the load taken out of it
  const unloadedBottomResistance = topResistance * outputVoltage / (supplyVoltage - outputVoltage);
  if (!isFinite(loadResistance)) return solution({ r2: unloadedBottomResistance });
  if (!(unloadedBottomResistance < loadResistance)) return invalid(trf('With R1 = {r1} and a load of {rl} the output cannot reach {vo}. The most it gives is {max} with R2 open. Raise the load, lower R1 or ask for a lower output.', { r1: eng(topResistance, 'Ω'), rl: eng(loadResistance, 'Ω'), vo: eng(outputVoltage, 'V'), max: eng(supplyVoltage * loadResistance / (topResistance + loadResistance), 'V') }));
  return solution({ r2: unloadedBottomResistance * loadResistance / (loadResistance - unloadedBottomResistance) });
}

/** What a divider with these values does. */
export function dividerFigures(supplyVoltage: number, topResistance: number, bottomResistance: number, loadResistance = Infinity) {
  const effectiveBottomResistance = parallelResistance(bottomResistance, loadResistance), dividerCurrent = supplyVoltage / (topResistance + effectiveBottomResistance), outputVoltage = supplyVoltage * effectiveBottomResistance / (topResistance + effectiveBottomResistance);
  return {
    vo: outputVoltage, i: dividerCurrent, ratio: outputVoltage / supplyVoltage, unloaded: supplyVoltage * bottomResistance / (topResistance + bottomResistance),
    pR1: dividerCurrent * dividerCurrent * topResistance, pR2: outputVoltage * outputVoltage / bottomResistance, pLoad: isFinite(loadResistance) ? outputVoltage * outputVoltage / loadResistance : 0, pTotal: supplyVoltage * dividerCurrent,
    /** the Thevenin resistance a load on the output sees: R1 in parallel with R2 */
    rout: parallelResistance(topResistance, bottomResistance),
  };
}

/* ---------------------------------------------------------------- the calculator */
const hasLoad = (s: CalcState) => s.c.load === 'yes';
const isPick = (s: CalcState) => s.c.mode === 'pick';
const isSolve = (s: CalcState) => !isPick(s);
const LOADNOTE = 'The load is in parallel with R2.';
const heavy = (rl: number, total: number) => trf('The load of {rl} is close to the divider resistance ({total}), so the output moves with it. A lower total resistance or a buffer keeps it steady.', { rl: eng(rl, 'Ω'), total: eng(total, 'Ω') });

function solvePick(s: CalcState): Solved {
  const rl = hasLoad(s) ? s.v.rl : Infinity;
  const pairs = bestPairs(s.v.vin, s.v.vout, s.v.rtot, s.c.e ?? 'E24', rl);
  const best = pairs[0];
  const warnings: string[] = [];
  if (!(s.v.vout < s.v.vin)) warnings.push('A divider only gives an output below its input.');
  if (best && hasLoad(s) && rl < 10 * (best.r1 + best.r2)) warnings.push(heavy(rl, best.r1 + best.r2));
  const ratio = s.v.vout / s.v.vin;
  return {
    v: s.v,
    outputs: best ? [
      { label: 'R1 (top)', value: best.r1, unit: 'Ω', accent: true },
      { label: 'R2 (bottom)', value: best.r2, unit: 'Ω', accent: true },
      { label: 'Output', value: best.vout, unit: 'V', digits: 5 },
      { label: 'Error', value: best.err * 100, unit: '%', text: `${signedFixed(best.err * 100, 3)} %` },
      { label: 'Divider current', value: best.i, unit: 'A' },
      { label: 'Divider power', value: best.p, unit: 'W' },
    ] : [{ label: 'Ratio', value: ratio, unit: '', digits: 4 }],
    warnings,
    notes: [hasLoad(s)
      ? trf('Ratio Vout / Vin = {ratio}. {note}', { ratio: ratio.toFixed(4), note: tr(LOADNOTE) })
      : trf('Ratio Vout / Vin = {ratio}.', { ratio: ratio.toFixed(4) })],
    extra: { mode: 'pick', pairs, best, rl, vs: s.v.vin },
  };
}

function solveFree(s: CalcState): Solved {
  const rl = hasLoad(s) ? s.v.rl : Infinity;
  const unknown: Unknown = s.solve === 'vs' || s.solve === 'r1' || s.solve === 'r2' ? s.solve : 'vo';
  const sol = solveDivider(unknown, { vs: s.v.vs, r1: s.v.r1, r2: s.v.r2, vo: s.v.vo }, rl);
  if (!sol.ok) return { v: s.v, outputs: [], warnings: [sol.why], extra: { mode: 'solve', unknown, rl } };
  const f = dividerFigures(sol.vs, sol.r1, sol.r2, rl);
  const warnings: string[] = [];
  if (hasLoad(s) && rl < 10 * (sol.r1 + sol.r2)) warnings.push(heavy(rl, sol.r1 + sol.r2));
  const head: Output[] = unknown === 'vo' ? [] : [unknown === 'vs'
    ? { label: 'Input (Vs)', value: sol.vs, unit: 'V', accent: true, digits: 5 }
    : { label: unknown === 'r1' ? 'R1 (top)' : 'R2 (bottom)', value: sol[unknown], unit: 'Ω', accent: true, digits: 5 }];
  const outputs: Output[] = [
    ...head,
    { label: 'Output (Vout)', value: f.vo, unit: 'V', accent: unknown === 'vo', digits: 5 },
    { label: 'Ratio Vout / Vs', value: f.ratio, unit: '', digits: 5 },
    { label: 'Divider current', value: f.i, unit: 'A' },
    { label: 'Power in R1', value: f.pR1, unit: 'W' },
    { label: 'Power in R2', value: f.pR2, unit: 'W' },
    { label: 'Output resistance', value: f.rout, unit: 'Ω' },
    ...(hasLoad(s) ? [{ label: 'Power in the load', value: f.pLoad, unit: 'W' }, { label: 'Output with no load', value: f.unloaded, unit: 'V', digits: 5 }] : []),
    { label: 'Total power', value: f.pTotal, unit: 'W' },
  ];
  const best: Pair = { r1: sol.r1, r2: sol.r2, vout: f.vo, err: 0, i: f.i, p: f.pTotal };
  return {
    v: { ...s.v, vs: sol.vs, r1: sol.r1, r2: sol.r2, vo: f.vo },
    outputs, warnings,
    notes: [
      ...(unknown === 'r1' || unknown === 'r2' ? [trf('The {part} worked out is not a standard value. The nearest E24 values are {e24}, the nearest E96 {e96}. Pick from a series finds the best pair.', {
        part: unknown === 'r1' ? 'R1' : 'R2',
        e24: around(sol[unknown], 'E24').map(x => eng(x, 'Ω')).join(tr(' and ')),
        e96: around(sol[unknown], 'E96').map(x => eng(x, 'Ω')).join(tr(' and ')),
      })] : []),
      hasLoad(s)
        ? trf('Press SOLVE on the value to work out and fill in the other three. The output resistance is R1 in parallel with R2, the resistance a load on the output sees. {note}', { note: tr(LOADNOTE) })
        : trf('Press SOLVE on the value to work out and fill in the other three. The output resistance is R1 in parallel with R2, the resistance a load on the output sees.', {}),
    ],
    extra: { mode: 'solve', unknown, pairs: [], best, rl, vs: sol.vs },
  };
}

const solve = (s: CalcState): Solved => (isPick(s) ? solvePick(s) : solveFree(s));

function els(best: Pair, rl: number): El[] {
  const e: El[] = [{ at: 'series', t: 'R', v: best.r1, id: 'R1' }, { at: 'shunt', t: 'R', v: best.r2, id: 'R2' }];
  return e.concat(isFinite(rl) ? [{ at: 'shunt', t: 'R', v: rl, id: 'RLOAD' }] : []);
}
function visuals(_s: CalcState, r: Solved): Visual[] {
  const { pairs, best, rl, vs, mode } = r.extra as { pairs: Pair[]; best?: Pair; rl: number; vs: number; mode: string };
  if (!best) return [];
  const sketch: Visual = { kind: 'schematic', title: 'Circuit', ...ladderSketch(els(best, rl), { source: { kind: 'dc', label: 'V1', value: eng(vs, 'V') } }) };
  if (mode === 'pick') {
    return [sketch, { kind: 'table', title: `Best ${_s.c.e ?? 'E24'} pairs`, head: ['R1', 'R2', 'Output', 'Error', 'Current', 'Power'], rows: pairs.map(p => [eng(p.r1, 'Ω'), eng(p.r2, 'Ω'), eng(p.vout, 'V', 5), `${signedFixed(p.err * 100, 3)} %`, eng(p.i, 'A'), eng(p.p, 'W')]), highlight: 0 }];
  }
  // the output against R2 over two decades around it, with the point worked out marked
  const pts: [number, number][] = [];
  for (let k = -20; k <= 20; k++) { const r2 = best.r2 * 10 ** (k / 10); pts.push([r2, calculateLoadedOutputVoltage(vs, best.r1, r2, rl)]); }
  return [sketch, { kind: 'xy', title: 'Output against R2', xLabel: 'R2 (Ω)', yLabel: 'Vout (V)', logX: true, series: [{ name: 'Vout', pts }], markers: [{ x: best.r2, y: best.vout, label: `${eng(best.vout, 'V', 4)} at ${eng(best.r2, 'Ω', 4)}` }] }];
}

const has = (s: CalcState) => !!(solve(s).extra?.best);
function placeOps(_s: CalcState, r: Solved, ctx: CalcContext): Op[] {
  const { best, rl, vs } = r.extra as { best?: Pair; rl: number; vs: number };
  if (!best) return [];
  return ladderOps({ source: { id: 'V1', type: 'vdc', p: { v: vs } }, els: els(best, rl), noIn: true }, ctx.placeAt);
}
const actions: CalcAction[] = [
  {
    id: 'live', label: 'Place and run live', primary: true, ops: placeOps, when: has,
    open: (_s, r) => ({ view: 'schematic', live: true, note: trf('Placed the divider ({r1} over {r2}) with OUT probed. The live view shows {vout} on OUT.', { r1: eng(r.extra.best.r1, 'Ω'), r2: eng(r.extra.best.r2, 'Ω'), vout: eng(r.extra.best.vout, 'V', 4) }) }),
  },
  {
    id: 'op', label: 'Place and check the operating point', ops: placeOps, when: has,
    open: (_s, r) => {
      const v = r.extra.best.vout as number;
      return { view: 'split', analysis: { kind: 'op', args: {} }, measurements: [{ name: 'Divider output', kind: 'value', signal: 'V(OUT)', min: +(v * 0.999).toPrecision(6), max: +(v * 1.001).toPrecision(6) }], note: trf('Placed the divider and ran the operating point. OUT must read {v}.', { v: eng(v, 'V', 5) }) };
    },
  },
  {
    id: 'apply', label: (_s, ctx) => { const rs = ctx.selection.filter(p => p.type === 'res'); return rs.length >= 2 ? trf('Apply to selected resistors ({r1} top, {r2} bottom)', { r1: rs[0].id, r2: rs[1].id }) : tr('Apply to selected resistors'); },
    when: (_s, ctx) => ctx.selection.filter(p => p.type === 'res').length >= 2,
    ops: (_s, r, ctx) => { const rs = ctx.selection.filter(p => p.type === 'res'), b = r.extra.best as Pair | undefined; return b ? [{ op: 'set', id: rs[0].id, key: 'r', value: b.r1 }, { op: 'set', id: rs[1].id, key: 'r', value: b.r2 }] : []; },
  },
];

const RU: [string, number][] = [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]];
/** a Simple value that is still the field's default (NaN: not typed, so it does not override the Advanced default) */
const ty = (k: string, x: number) => (x === def.fields.find(f => f.key === k)?.value ? NaN : x);
const def: CalcDef = {
  id: 'divider', title: 'Voltage divider', group: 'Circuit',
  icon: '<path d="M15 2v6M15 22v6"/><rect x="12" y="8" width="6" height="5"/><rect x="12" y="17" width="6" height="5"/><path d="M18 15h9"/>',
  blurb: 'Fill in any three of the supply, R1, R2 and the output and work out the fourth, with the current, the power in each resistor and the output resistance. Or pick the best standard resistor pair for an output, ranked by the error it gives. A load on the output can be included.',
  keywords: ['divider', 'voltage divider', 'resistor divider', 'ratio', 'feedback', 'e12', 'e24', 'e96', 'potential divider', 'scaling', 'vout', 'output voltage', 'r1', 'r2'],
  choices: [
    { key: 'mode', label: 'Mode', value: 'solve', options: [{ value: 'solve', label: 'Solve for any value' }, { value: 'pick', label: 'Pick from a series' }] },
    { key: 'e', label: 'Series', value: 'E24', when: isPick, options: [{ value: 'E12', label: 'E12' }, { value: 'E24', label: 'E24' }, { value: 'E96', label: 'E96' }] },
    { key: 'load', label: 'Load on the output', value: 'no', options: [{ value: 'no', label: 'None' }, { value: 'yes', label: 'Resistor' }] },
  ],
  fields: [
    { key: 'vs', label: 'Supply voltage (Vs)', unit: 'V', value: 5, min: 0, solvable: true, when: isSolve, note: 'Type 5, 3V3 or 3.3.' },
    { key: 'r1', label: 'R1 (top)', unit: 'Ω', units: RU, value: 4700, min: 0, solvable: true, when: isSolve, from: 'part:r', note: 'Type 4k7, 10k or 1.5M.' },
    { key: 'r2', label: 'R2 (bottom)', unit: 'Ω', units: RU, value: 9100, min: 0, solvable: true, when: isSolve, from: 'part:r:2' },
    { key: 'vo', label: 'Output voltage (Vout)', unit: 'V', value: 3.2971, min: 0, solvable: true, when: isSolve },
    { key: 'vin', label: 'Input voltage', unit: 'V', value: 5, min: 0, when: isPick },
    { key: 'vout', label: 'Output voltage', unit: 'V', value: 3.3, min: 0, when: isPick },
    { key: 'rtot', label: 'Total resistance, about', unit: 'Ω', units: RU, value: 10e3, min: 0, when: isPick, note: 'Sets the current. Pairs within half a decade of it are listed.' },
    { key: 'rl', label: 'Load', unit: 'Ω', units: RU, value: 100e3, min: 0, when: hasLoad },
  ],
  solve, visuals, actions,
  solveDefault: 'vo',
  formulas: s => {
    const loaded = hasLoad(s), q = loaded ? 'R<sub>2</sub>′' : 'R<sub>2</sub>';
    const tail: any[] = loaded ? [{ lhs: 'R<sub>2</sub>′', num: 'R<sub>2</sub> R<sub>L</sub>', den: 'R<sub>2</sub> + R<sub>L</sub>' }] : [];
    if (isPick(s) || !s.solve || s.solve === 'vo') return { title: 'Divider', items: [{ lhs: 'V<sub>out</sub>', num: `V<sub>s</sub> ${q}`, den: `R<sub>1</sub> + ${q}` }, ...tail, { lhs: 'I', num: 'V<sub>s</sub>', den: `R<sub>1</sub> + ${q}` }, { lhs: 'R<sub>out</sub>', num: 'R<sub>1</sub> R<sub>2</sub>', den: 'R<sub>1</sub> + R<sub>2</sub>' }] };
    const own = s.solve === 'vs' ? { lhs: 'V<sub>s</sub>', num: `V<sub>out</sub> (R<sub>1</sub> + ${q})`, den: q }
      : s.solve === 'r1' ? { lhs: 'R<sub>1</sub>', num: `${q} (V<sub>s</sub> − V<sub>out</sub>)`, den: 'V<sub>out</sub>' }
      : { lhs: q, num: 'R<sub>1</sub> V<sub>out</sub>', den: 'V<sub>s</sub> − V<sub>out</sub>' };
    return { title: 'Divider', items: [own, ...(s.solve === 'r2' && loaded ? [{ lhs: 'R<sub>2</sub>', num: `R<sub>2</sub>′ R<sub>L</sub>`, den: `R<sub>L</sub> − R<sub>2</sub>′` }] : tail), { lhs: 'I', num: 'V<sub>s</sub>', den: `R<sub>1</sub> + ${q}` }, { lhs: 'R<sub>out</sub>', num: 'R<sub>1</sub> R<sub>2</sub>', den: 'R<sub>1</sub> + R<sub>2</sub>' }] };
  },
  related: ['atten', 'filter', 'tau'],
  source: 'Standard values from IEC 60063. Every pair is worked out again with the load, so the error is what the circuit gives.',
  advanced: {
    load: () => import('../adv/divider/view'),
    defaults: () => advDefaults(),
    // values typed in Simple carry over (an untouched Simple default leaves the Advanced default alone): the supply of
    // the Solve mode and the input of the Pick mode are the nominal input (min and max ±10 % on the way in); the output,
    // the total, R1, R2 and the load resistor are shared; a solved Simple field is left alone
    links: [
      { simple: 'vs', adv: 'vinNom', toAdv: (x, s) => (isPick(s) ? NaN : ty('vs', x)) },
      { simple: 'vs', adv: 'vinMin', toAdv: (x, s) => (isPick(s) ? NaN : ty('vs', x) * 0.9), toSimple: () => NaN },
      { simple: 'vs', adv: 'vinMax', toAdv: (x, s) => (isPick(s) ? NaN : ty('vs', x) * 1.1), toSimple: () => NaN },
      { simple: 'vin', adv: 'vinNom', toAdv: (x, s) => (isPick(s) ? ty('vin', x) : NaN) },
      { simple: 'vin', adv: 'vinMin', toAdv: (x, s) => (isPick(s) ? ty('vin', x) * 0.9 : NaN), toSimple: () => NaN },
      { simple: 'vin', adv: 'vinMax', toAdv: (x, s) => (isPick(s) ? ty('vin', x) * 1.1 : NaN), toSimple: () => NaN },
      { simple: 'vo', adv: 'voutT', toAdv: (x, s) => (isPick(s) ? NaN : ty('vo', x)) },
      { simple: 'vout', adv: 'voutT', toAdv: (x, s) => (isPick(s) ? ty('vout', x) : NaN) },
      ...['rtot', 'r1', 'r2', 'rl'].map(k => ({ simple: k, adv: k, toAdv: (x: number) => ty(k, x) })),
    ],
    choiceLinks: [{ simple: 'mode', adv: 'mode', map: { pick: 'pick' } }],
  },
  suggest: (sel): CalcSuggestion | null => {
    const rs = sel.filter(p => p.type === 'res' && +p.p?.r > 0);
    if (rs.length < 2) return null;
    const [a, b] = rs, ratio = +b.p.r / (+a.p.r + +b.p.r);
    return { why: trf('{r1} and {r2} selected: ratio {ratio}, {vout} from 5 V', { r1: a.id, r2: b.id, ratio: ratio.toFixed(3), vout: eng(5 * ratio, 'V', 4) }), c: { mode: 'solve' }, v: { vs: 5, r1: +a.p.r, r2: +b.p.r }, solve: 'vo', parts: [a.id, b.id] };
  },
};
register(def);
export default def;
