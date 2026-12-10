// Heatsink and junction temperature: the steady-state thermal ladder of a part on a heatsink.
//   Tj = Ta + P (theta_JC + theta_CS + theta_SA),  Tc = Ta + P (theta_CS + theta_SA),  Ts = Ta + P theta_SA
//   theta_SA needed for a junction limit: (Tj,max - Ta) / P - theta_JC - theta_CS
// The thermal resistances add like resistors in series, and heat flow plays the part of current (JEDEC JESD51-1 and the
// semiconductor makers' thermal application notes, for example TI SPRA953).
import { register, type CalcDef, type CalcState, type Solved, type Visual } from '../types';
import type { Op } from '../../editor/docops';
import { thDefaults } from '../adv/thermal/model';
import { tr, trf } from '@/i18n/tr';

const PREFIX: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u']];
function formatValue(value: number, unit = ''): string {
  if (!isFinite(value)) return '-';
  if (value === 0) return '0 ' + unit;
  const absoluteValue = Math.abs(value);
  const [scale, prefix] = PREFIX.find(([threshold]) => absoluteValue >= threshold * 0.9995) ?? PREFIX[PREFIX.length - 1];
  return `${+(value / scale).toPrecision(3)} ${prefix}${unit}`;
}

/** The temperatures of the ladder for a power and the three thermal resistances. */
export function thermalLadder(power: number, ambientTemperature: number, junctionCaseResistance: number, caseHeatsinkResistance: number, heatsinkAmbientResistance: number) {
  return { ts: ambientTemperature + power * heatsinkAmbientResistance, tc: ambientTemperature + power * (caseHeatsinkResistance + heatsinkAmbientResistance), tj: ambientTemperature + power * (junctionCaseResistance + caseHeatsinkResistance + heatsinkAmbientResistance) };
}
/** @deprecated Use thermalLadder. */
export const ladder = thermalLadder;
/** The heatsink thermal resistance that keeps the junction at the maximum. */
export const heatsinkResistanceForLimit = (power: number, ambientTemperature: number, maximumJunctionTemperature: number, junctionCaseResistance: number, caseHeatsinkResistance: number) => (maximumJunctionTemperature - ambientTemperature) / power - junctionCaseResistance - caseHeatsinkResistance;
/** @deprecated Use heatsinkResistanceForLimit. */
export const rsaFor = heatsinkResistanceForLimit;
/** The power a given ladder can dissipate before the junction reaches the limit. */
export const maximumDissipation = (ambientTemperature: number, maximumJunctionTemperature: number, junctionCaseResistance: number, caseHeatsinkResistance: number, heatsinkAmbientResistance: number) => (maximumJunctionTemperature - ambientTemperature) / (junctionCaseResistance + caseHeatsinkResistance + heatsinkAmbientResistance);
/** @deprecated Use maximumDissipation. */
export const powerFor = maximumDissipation;

function solve(state: CalcState): Solved {
  const values: Record<string, number> = { ...state.v };
  const warnings: string[] = [];
  const { p: power, ta: ambientTemperature, rjc: junctionCaseResistance, rcs: caseHeatsinkResistance, tjmax: maximumJunctionTemperature } = state.v;
  if (state.solve === 'rsa') values.rsa = heatsinkResistanceForLimit(power, ambientTemperature, maximumJunctionTemperature, junctionCaseResistance, caseHeatsinkResistance);
  const heatsinkResistance = values.rsa;
  if (state.solve === 'rsa' && heatsinkResistance <= 0) warnings.push(trf('θJC and θCS alone give Tj {tj} at {p}. No heatsink holds {limit} °C. Lower the power, the ambient or the resistances.', { tj: formatValue(ambientTemperature + power * (junctionCaseResistance + caseHeatsinkResistance), '°C'), p: formatValue(power, 'W'), limit: maximumJunctionTemperature }));
  const temperatures = thermalLadder(power, ambientTemperature, junctionCaseResistance, caseHeatsinkResistance, Math.max(heatsinkResistance, 0));
  const maximumPower = maximumDissipation(ambientTemperature, maximumJunctionTemperature, junctionCaseResistance, caseHeatsinkResistance, Math.max(heatsinkResistance, 0));
  if (state.solve !== 'rsa' && temperatures.tj > maximumJunctionTemperature) warnings.push(trf('Tj {tj} °C is above the {limit} °C limit. Use θSA ≤ {rsa} °C/W or lower the power.', { tj: +temperatures.tj.toFixed(1), limit: maximumJunctionTemperature, rsa: +heatsinkResistanceForLimit(power, ambientTemperature, maximumJunctionTemperature, junctionCaseResistance, caseHeatsinkResistance).toFixed(2) }));
  else if (state.solve !== 'rsa' && temperatures.tj > maximumJunctionTemperature - 15) warnings.push('Tj is within 15 °C of the limit. Keep margin for hot days and for θ rising with age.');
  if (temperatures.ts > 90) warnings.push('Heatsink above 90 °C, hot enough to burn skin and to heat nearby parts.');
  if (caseHeatsinkResistance > 2) warnings.push('θCS above 2 °C/W points to a poor interface. Check the pad or paste and the mounting torque.');
  const outputs: Solved['outputs'] = [
    state.solve === 'rsa' ? { label: 'Heatsink needed', value: heatsinkResistance, unit: '°C/W', accent: true } : { label: 'Junction Tj', value: temperatures.tj, unit: '°C', accent: true },
    ...(state.solve === 'rsa' ? [{ label: 'Junction Tj', value: temperatures.tj, unit: '°C' }] : []),
    { label: 'Case Tc', value: temperatures.tc, unit: '°C' },
    { label: 'Heatsink Ts', value: temperatures.ts, unit: '°C' },
    { label: 'Total θ', value: junctionCaseResistance + caseHeatsinkResistance + Math.max(heatsinkResistance, 0), unit: '°C/W' },
    { label: 'Power limit', value: maximumPower, unit: 'W' },
  ];
  return { v: values, outputs, warnings, extra: { ...temperatures, rsa: heatsinkResistance, p: power, ta: ambientTemperature, rjc: junctionCaseResistance, rcs: caseHeatsinkResistance, tjmax: maximumJunctionTemperature, pMax: maximumPower } };
}

function ladderSvg(thermalResult: any): string {
  const textElement = (xCoordinate: number, yCoordinate: number, text: string, colour = '#D0D0D0', anchor = 'middle', fontSize = 12) => `<text x="${xCoordinate}" y="${yCoordinate}" fill="${colour}" font-size="${fontSize}" font-family="monospace" text-anchor="${anchor}">${text}</text>`;
  const temperatureNodes = [{ x: 40, n: 'Tj', v: thermalResult.tj, c: '#FF6B00' }, { x: 130, n: 'Tc', v: thermalResult.tc, c: '#FFE14D' }, { x: 220, n: 'Ts', v: thermalResult.ts, c: '#FFE14D' }, { x: 310, n: 'Ta', v: thermalResult.ta, c: '#3B82F6' }];
  const resistanceNodes = [{ a: 40, b: 130, n: 'θJC', v: thermalResult.rjc }, { a: 130, b: 220, n: 'θCS', v: thermalResult.rcs }, { a: 220, b: 310, n: 'θSA', v: thermalResult.rsa }];
  let svg = `<g fill="none" stroke="#888" stroke-width="2" stroke-linecap="square">`;
  for (const resistanceNode of resistanceNodes) svg += `<path d="M${resistanceNode.a} 60H${resistanceNode.a + 22}M${resistanceNode.b - 22} 60H${resistanceNode.b}"/><rect x="${resistanceNode.a + 22}" y="52" width="46" height="16" stroke="#888"/>`;
  svg += `<path d="M40 60V30M32 36l8-8 8 8" stroke="#FF6B00"/>`;
  svg += '</g>';
  for (const temperatureNode of temperatureNodes) svg += `<circle cx="${temperatureNode.x}" cy="60" r="5" fill="${temperatureNode.c}"/>` + textElement(temperatureNode.x, 92, `${temperatureNode.n} ${+temperatureNode.v.toFixed(1)} °C`, temperatureNode.c);
  for (const resistanceNode of resistanceNodes) svg += textElement((resistanceNode.a + resistanceNode.b) / 2, 44, resistanceNode.n, '#888') + textElement((resistanceNode.a + resistanceNode.b) / 2, 77, `${+resistanceNode.v.toPrecision(3)}`, '#D0D0D0', 'middle', 10);
  svg += textElement(52, 22, `${formatValue(thermalResult.p, 'W')}`, '#FF6B00', 'start');
  svg += textElement(175, 116, tr('Heat flows left to right: each resistance drops P × θ degrees'), '#6E6E6E', 'middle', 10);
  return svg;
}

function visuals(_state: CalcState, solved: Solved): Visual[] {
  return [{ kind: 'svg', title: 'Thermal ladder', svg: ladderSvg(solved.extra), w: 350, h: 125 }];
}

const def: CalcDef = {
  id: 'thermal', title: 'Heatsink and junction', group: 'Parts',
  icon: '<path d="M13 4h4v14a5 5 0 1 1-4 0z"/><path d="M21 8h4M21 12h3"/>',
  blurb: 'Junction, case and heatsink temperatures from the power, the thermal resistances and the ambient, or the heatsink needed for a junction limit.',
  keywords: ['thermal', 'heatsink', 'junction', 'temperature', 'theta', 'rth', 'dissipation', 'derating', 'tj', 'power'],
  fields: [
    { key: 'p', label: 'Power dissipated', unit: 'W', value: 5, min: 1e-6, from: 'part:P', note: 'Or take it from the selected part while the live view runs.' },
    { key: 'rjc', label: 'Junction to case θJC', unit: '°C/W', value: 1.5, min: 0, note: 'From the part datasheet.' },
    { key: 'rcs', label: 'Case to heatsink θCS', unit: '°C/W', value: 0.5, min: 0, note: 'Paste or pad. Typical 0.2 to 1.' },
    { key: 'rsa', label: 'Heatsink to ambient θSA', unit: '°C/W', value: 8, min: 0, solvable: true },
    { key: 'ta', label: 'Ambient temperature', unit: '°C', value: 25, min: -55, max: 200 },
    { key: 'tjmax', label: 'Junction limit', unit: '°C', value: 125, min: 40, max: 250, note: 'The datasheet maximum, or a lower design limit.' },
  ],
  solveDefault: undefined,
  solve,
  formulas: () => ({
    title: 'Formulas', items: [
      { lhs: 'T<sub>j</sub>', num: 'T<sub>a</sub> + P · (θ<sub>JC</sub> + θ<sub>CS</sub> + θ<sub>SA</sub>)' },
      { lhs: 'T<sub>c</sub>', num: 'T<sub>a</sub> + P · (θ<sub>CS</sub> + θ<sub>SA</sub>)' },
      { lhs: 'T<sub>s</sub>', num: 'T<sub>a</sub> + P · θ<sub>SA</sub>' },
      { lhs: 'θ<sub>SA</sub>', num: 'T<sub>j,max</sub> − T<sub>a</sub>', den: 'P' },
      { text: tr('minus θJC and θCS for the heatsink needed at the limit.') },
    ],
  }),
  visuals,
  actions: [{
    id: 'note', label: 'Add the result as a note', primary: true,
    ops: (state, solved, context) => {
      const thermalResult = solved.extra;
      const noteText = trf('Thermal: {p} at {ta} °C ambient\nTj {tj} °C, Tc {tc} °C, Ts {ts} °C\nθJC {rjc} + θCS {rcs} + θSA {rsa} °C/W', { p: formatValue(thermalResult.p, 'W'), ta: thermalResult.ta, tj: +thermalResult.tj.toFixed(1), tc: +thermalResult.tc.toFixed(1), ts: +thermalResult.ts.toFixed(1), rjc: thermalResult.rjc, rcs: thermalResult.rcs, rsa: +thermalResult.rsa.toFixed(2) });
      void state;
      return [{ op: 'graphic', g: { kind: 'text', at: context.placeAt, text: noteText } } as Op];
    },
  }],
  advanced: {
    load: () => import('../adv/thermal/view'),
    defaults: thDefaults,
    links: [{ simple: 'p', adv: 'p' }, { simple: 'ta', adv: 'ta' }, { simple: 'tjmax', adv: 'tjDes' }, { simple: 'rsa', adv: 'r75' }, { simple: 'rjc', adv: 'rjc' }, { simple: 'rcs', adv: 'rcsT' }],
  },
  related: ['led', 'buck', 'opamp'],
  source: 'Series thermal resistance model (JEDEC JESD51-1 and semiconductor thermal application notes such as TI SPRA953): the resistances add, temperature rise is power times resistance.',
};
register(def);
