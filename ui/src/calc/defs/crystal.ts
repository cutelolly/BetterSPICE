// Crystal load capacitors: C1 = C2 = 2 (CL - Cstray), parts per million against hertz, pullability and the critical
// transconductance an oscillator needs. Method of the crystal makers' application notes (Abracon AN "Load capacitance
// and Pierce oscillators", NXP AN2867 and Epson's crystal guide):
//   CL = C1 C2 / (C1 + C2) + Cstray,  pulling = Cm / (2 (C0 + CL)^2),  gm,crit = 4 ESR (2 pi f)^2 (C0 + CL)^2
// The placed circuit is not offered: the amplifier of a Pierce oscillator (gate or transistor, bias, drive resistor) is
// the user's choice, so the calculator writes the load capacitors and the crystal's CL instead.
import { register, type CalcDef, type CalcState, type Solved, type Visual } from '../types';
import type { Op } from '../../editor/docops';
import { defaultsXtal } from '../adv/crystal/data';
import { tr, trf } from '@/i18n/tr';

const E12 = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
const nearestStandardValue = (value: number) => { if (!(value > 0) || !isFinite(value)) return value; const baseDecade = Math.floor(Math.log10(value)); let nearestValue = value, bestLogError = Infinity; for (let decade = baseDecade - 1; decade <= baseDecade + 1; decade++) for (const standardCoefficient of E12) { const candidateValue = +(standardCoefficient * 10 ** decade).toPrecision(3); const logError = Math.abs(Math.log(candidateValue / value)); if (logError < bestLogError) { bestLogError = logError; nearestValue = candidateValue; } } return nearestValue; };
const PREFIX: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u'], [1e-9, 'n'], [1e-12, 'p']];
function formatValue(value: number, unit = ''): string {
  if (!isFinite(value)) return '-';
  if (value === 0) return '0 ' + unit;
  const absoluteValue = Math.abs(value);
  const [scale, prefix] = PREFIX.find(([threshold]) => absoluteValue >= threshold * 0.9995) ?? PREFIX[PREFIX.length - 1];
  return `${+(value / scale).toPrecision(3)} ${prefix}${unit}`;
}

/** load capacitance seen by the crystal for two load capacitors and the stray capacitance */
export const crystalLoadCapacitance = (capacitance1: number, capacitance2: number, strayCapacitance: number) => capacitance1 * capacitance2 / (capacitance1 + capacitance2) + strayCapacitance;
/** @deprecated Use crystalLoadCapacitance. */
export const loadCap = crystalLoadCapacitance;
/** the two equal load capacitors for a load capacitance */
export const equalLoadCapacitors = (loadCapacitance: number, strayCapacitance: number) => 2 * (loadCapacitance - strayCapacitance);
/** @deprecated Use equalLoadCapacitors. */
export const loadCapsFor = equalLoadCapacitors;
/** pulling sensitivity in ppm per pF at the given load capacitance */
export const pullability = (motionalCapacitance: number, shuntCapacitance: number, loadCapacitance: number) => motionalCapacitance / (2 * (shuntCapacitance + loadCapacitance) ** 2) * 1e-6;
/** critical transconductance (S) the amplifier must beat */
export const criticalTransconductance = (equivalentSeriesResistance: number, frequency: number, shuntCapacitance: number, loadCapacitance: number) => 4 * equivalentSeriesResistance * (2 * Math.PI * frequency) ** 2 * (shuntCapacitance + loadCapacitance) ** 2;
/** @deprecated Use criticalTransconductance. */
export const gmCrit = criticalTransconductance;

function solve(state: CalcState): Solved {
  const values: Record<string, number> = { ...state.v };
  const warnings: string[] = [];
  const { cstray: strayCapacitance, freq: frequency, ppm, c0: shuntCapacitance, cm: motionalCapacitance, esr: equivalentSeriesResistance, gm: amplifierTransconductance } = state.v;
  if (state.solve === 'cl') values.cl = loadCap(state.v.c1, state.v.c1, strayCapacitance); else values.c1 = loadCapsFor(state.v.cl, strayCapacitance);
  const loadCapacitance = values.cl;
  const loadCapacitor1 = values.c1;
  if (loadCapacitor1 <= 0) warnings.push('The stray capacitance is as large as the load capacitance, so no positive capacitor gives the wanted CL. Check the crystal CL and the board stray value (2 to 5 pF is usual).');
  const nearestStandardCapacitor = loadCapacitor1 > 0 ? nearestStandardValue(loadCapacitor1) : 0;
  const actualLoadCapacitance = nearestStandardCapacitor > 0 ? loadCap(nearestStandardCapacitor, nearestStandardCapacitor, strayCapacitance) : NaN;
  const pullingSensitivity = pullability(motionalCapacitance, shuntCapacitance, loadCapacitance);
  // a larger load capacitance pulls the crystal below its marked frequency: f = fs (1 + Cm / (2 (C0 + CL))), so the exact
  // error is Cm / 2 (1 / (C0 + CL') - 1 / (C0 + CL)), the relation the engine's xtal uses (the pulling figure is its slope)
  const frequencyErrorPpm = motionalCapacitance / 2 * (1 / (shuntCapacitance + actualLoadCapacitance) - 1 / (shuntCapacitance + loadCapacitance)) * 1e6;
  const toleranceFrequencyHz = frequency * ppm * 1e-6;
  const criticalTransconductance = gmCrit(equivalentSeriesResistance, frequency, shuntCapacitance, loadCapacitance);
  if (loadCapacitor1 > 0 && loadCapacitor1 < 5e-12) warnings.push('Load capacitors under about 5 pF are dominated by the pin and trace capacitance. Treat the result as a starting point and measure the stray capacitance.');
  if (Math.abs(frequencyErrorPpm) > 10) warnings.push(frequencyErrorPpm < 0
    ? trf('The standard E12 capacitor puts the crystal {ppm} ppm below its marked frequency. Use two capacitors in parallel or tune on the board.', { ppm: +Math.abs(frequencyErrorPpm).toFixed(1) })
    : trf('The standard E12 capacitor puts the crystal {ppm} ppm above its marked frequency. Use two capacitors in parallel or tune on the board.', { ppm: +Math.abs(frequencyErrorPpm).toFixed(1) }));
  if (loadCapacitance > 0 && loadCapacitance < 6e-12) warnings.push('Crystals with a CL under 6 pF are very sensitive to stray capacitance.');
  if (amplifierTransconductance / criticalTransconductance < 5) warnings.push(trf('The amplifier gm of {gm} mA/V gives a gain margin of {margin}, below the 5 that AN2867 asks for. Use a crystal with a lower ESR or CL, or an amplifier with at least {need} mA/V.', { gm: +(amplifierTransconductance * 1e3).toPrecision(3), margin: +(amplifierTransconductance / criticalTransconductance).toPrecision(2), need: +(criticalTransconductance * 5e3).toPrecision(3) }));
  if (loadCapacitance > 32e-12) warnings.push('A CL above 32 pF is unusual and makes start-up harder because the amplifier needs more gain.');
  const outputs: Solved['outputs'] = [
    { label: state.solve === 'cl' ? 'Load capacitance CL' : 'C1 = C2', value: state.solve === 'cl' ? loadCapacitance : loadCapacitor1, unit: 'F', accent: true },
    ...(state.solve === 'cl' ? [] : [{ label: 'Nearest E12', value: nearestStandardCapacitor, unit: 'F' }, { label: 'CL with it', value: actualLoadCapacitance, unit: 'F' }, { label: 'Error with it', value: frequencyErrorPpm, unit: 'ppm', digits: 3 }]),
    { label: 'Tolerance', value: toleranceFrequencyHz, unit: 'Hz', text: `±${formatValue(toleranceFrequencyHz, 'Hz')}` },
    { label: 'Pulling', value: pullingSensitivity, unit: 'ppm/pF' },
    { label: 'gm critical', value: criticalTransconductance, unit: 'S', text: `${+(criticalTransconductance * 1e3).toPrecision(3)} mA/V` },
    { label: 'Gain margin', value: amplifierTransconductance / criticalTransconductance, unit: '', text: `${+(amplifierTransconductance / criticalTransconductance).toPrecision(3)}×` },
    { label: 'gm for margin 5', value: criticalTransconductance * 5, unit: 'S', text: `${+(criticalTransconductance * 5e3).toPrecision(3)} mA/V` },
  ];
  return { v: values, outputs, warnings, extra: { cl: loadCapacitance, c1: loadCapacitor1, c1s: nearestStandardCapacitor, cs: strayCapacitance, df: toleranceFrequencyHz, pull: pullingSensitivity, gm: criticalTransconductance, errPpm: frequencyErrorPpm } };
}

const svgFor = (result: any): string => {
  const text = (xCoordinate: number, yCoordinate: number, label: string, colour = '#888', anchor = 'middle') => `<text x="${xCoordinate}" y="${yCoordinate}" fill="${colour}" font-size="12" font-family="monospace" text-anchor="${anchor}">${label}</text>`;
  const groundSvg = (xCoordinate: number) => `<path d="M${xCoordinate} 76v10M${xCoordinate - 10} 86h20M${xCoordinate - 6} 91h12M${xCoordinate - 2} 96h4"/>`;
  let svg = `<g fill="none" stroke="#888" stroke-width="2" stroke-linecap="square">`;
  svg += `<path d="M30 40H125M175 40H270M60 40v14M60 62v14M240 40v14M240 62v14"/><path d="M50 54h20M50 62h20M230 54h20M230 62h20"/>`;
  svg += `<path d="M125 28v24M175 28v24M135 28v24M165 28v24M125 40h10M165 40h10" stroke="#FF6B00"/><rect x="135" y="30" width="30" height="20" stroke="#FF6B00"/>`;
  svg += groundSvg(60) + groundSvg(240) + '</g>';
  svg += text(150, 66, 'crystal', '#FF6B00') + text(60, 112, `C1 ${formatValue(result.c1, 'F')}`, '#3B82F6') + text(240, 112, `C2 ${formatValue(result.c1, 'F')}`, '#3B82F6');
  svg += text(150, 132, `CL = C1 · C2 / (C1 + C2) + Cstray = ${formatValue(result.cl, 'F')}`, '#888');
  return svg;
};

function visuals(_s: CalcState, solved: Solved): Visual[] {
  const result = solved.extra;
  return [{ kind: 'svg', title: 'Crystal and load capacitors', svg: svgFor(result), w: 300, h: 140 }];
}

const def: CalcDef = {
  id: 'crystal', title: 'Crystal load capacitors', group: 'Parts',
  icon: '<rect x="11" y="7" width="8" height="16"/><path d="M7 7v16M23 7v16M3 15h4M23 15h4"/>',
  blurb: 'The two load capacitors for a crystal, the frequency tolerance in hertz, pulling and the transconductance an oscillator needs.',
  keywords: ['crystal', 'xtal', 'load capacitor', 'oscillator', 'pierce', 'ppm', 'cl', 'quartz', 'stray', 'pullability', 'resonator'],
  fields: [
    { key: 'cl', label: 'Crystal load capacitance CL', unit: 'F', units: [['pF', 1e-12]], value: 18e-12, min: 1e-12, max: 100e-12, from: 'part:cl', when: state => state.solve !== 'cl', note: 'From the crystal datasheet.' },
    { key: 'cstray', label: 'Stray capacitance', unit: 'F', units: [['pF', 1e-12]], value: 3e-12, min: 0, max: 50e-12, note: 'Pins, traces and the amplifier input. 2 to 5 pF is typical.' },
    { key: 'c1', label: 'C1 = C2', unit: 'F', units: [['pF', 1e-12]], value: 30e-12, min: 1e-13, max: 200e-12, solvable: true },
    { key: 'freq', label: 'Frequency', unit: 'Hz', units: [['kHz', 1e3], ['MHz', 1e6]], value: 16e6, min: 1e3, from: 'part:freq' },
    { key: 'ppm', label: 'Tolerance', unit: 'ppm', value: 20, min: 0, note: 'Plus and minus, including stability if the datasheet adds it.' },
    { key: 'c0', label: 'Shunt capacitance C0', unit: 'F', units: [['pF', 1e-12]], value: 3e-12, min: 1e-13, from: 'part:c0' },
    { key: 'cm', label: 'Motional capacitance C1 of the crystal', unit: 'F', units: [['fF', 1e-15]], value: 7e-15, min: 1e-16, from: 'part:cm' },
    { key: 'esr', label: 'ESR', unit: 'Ω', value: 40, min: 1, from: 'part:esr' },
    { key: 'gm', label: 'Amplifier gm', unit: 'A/V', units: [['µA/V', 1e-6], ['mA/V', 1e-3]], value: 5e-3, min: 1e-7, note: 'From the MCU datasheet. The gain margin is gm over gm critical and must be 5 or more.' },
  ],
  solveDefault: 'c1',
  solve,
  formulas: () => ({
    title: 'Formulas', items: [
      { lhs: 'CL', num: 'C1 · C2 / (C1 + C2) + Cstray' },
      { lhs: 'C1 = C2', num: '2 · (CL − Cstray)' },
      { lhs: 'Δf', num: 'f · ppm', den: '10<sup>6</sup>' },
      { lhs: 'pulling', num: 'Cm', den: '2 · (C0 + CL)<sup>2</sup>' },
      { lhs: 'gm<sub>crit</sub>', num: '4 · ESR · (2π f)<sup>2</sup> · (C0 + CL)<sup>2</sup>' },
    ],
  }),
  visuals,
  actions: [
    {
      id: 'apply', label: (_s, context) => { const caps = context.selection.filter(part => part.type === 'cap').length; return caps >= 2 ? tr('Apply to the selected load capacitors') : tr('Apply to the selected crystal and capacitors'); },
      primary: true,
      when: (_s, context) => context.selection.some(part => part.type === 'cap' || part.type === 'xtal'),
      ops: (_s, solved, context) => {
        const out: Op[] = [];
        for (const part of context.selection) {
          if (part.type === 'cap') out.push({ op: 'set', id: part.id, key: 'c', value: solved.extra.c1s > 0 ? solved.extra.c1s : solved.extra.c1 });
          else if (part.type === 'xtal') out.push({ op: 'set', id: part.id, key: 'cl', value: solved.extra.cl });
        }
        return out;
      },
    },
  ],
  advanced: {
    load: () => import('../adv/crystal/view'),
    defaults: defaultsXtal,
    links: [
      { simple: 'cl', adv: 'x.cl' }, { simple: 'cstray', adv: 'b.cs' }, { simple: 'c1', adv: 'b.c1' }, { simple: 'freq', adv: 'x.f' }, { simple: 'ppm', adv: 'x.tol' },
      { simple: 'c0', adv: 'x.c0' }, { simple: 'cm', adv: 'x.cm' }, { simple: 'esr', adv: 'x.esr' }, { simple: 'gm', adv: 'o.gm' },
    ],
  },
  related: ['timer555', 'led', 'thermal'],
  source: 'Crystal makers\' application notes (Abracon, NXP AN2867, Epson): CL = C1 C2 / (C1 + C2) + Cstray, pulling from the motional capacitance, critical transconductance 4 ESR (2 pi f)^2 (C0 + CL)^2.',
};
register(def);
