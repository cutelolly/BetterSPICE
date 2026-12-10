// LED resistor: series resistor for a supply, an LED (or a string) and a target current.
// The LED model is the engine's own: IS from vf at if_test, N and RS by colour (docs/DEVICES.md), so the calculator
// and a simulation of the placed circuit agree. Method: Ohm's law across the resistor, R = (Vs - N Vf) / I (the
// common LED resistor formula of every LED datasheet), with the forward voltage taken at the working current.
import { register, type CalcDef, type CalcState, type Solved, type Visual, type CalcContext } from '../types';
import type { Op } from '../../editor/docops';
import { ledDefaults } from '../adv/led/model';
import { tr, trf } from '@/i18n/tr';

type Pt = [number, number];

/* ---------- small shared helpers (every calculator file keeps its own copy: a file here is self-contained) ---------- */
const E24_SERIES = [1.0, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 2.0, 2.2, 2.4, 2.7, 3.0, 3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1];
const E12_SERIES = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
const E96_SERIES = '1.00 1.02 1.05 1.07 1.10 1.13 1.15 1.18 1.21 1.24 1.27 1.30 1.33 1.37 1.40 1.43 1.47 1.50 1.54 1.58 1.62 1.65 1.69 1.74 1.78 1.82 1.87 1.91 1.96 2.00 2.05 2.10 2.15 2.21 2.26 2.32 2.37 2.43 2.49 2.55 2.61 2.67 2.74 2.80 2.87 2.94 3.01 3.09 3.16 3.24 3.32 3.40 3.48 3.57 3.65 3.74 3.83 3.92 4.02 4.12 4.22 4.32 4.42 4.53 4.64 4.75 4.87 4.99 5.11 5.23 5.36 5.49 5.62 5.76 5.90 6.04 6.19 6.34 6.49 6.65 6.81 6.98 7.15 7.32 7.50 7.68 7.87 8.06 8.25 8.45 8.66 8.87 9.09 9.31 9.53 9.76'.split(' ').map(Number);
const RESISTOR_SERIES: Record<string, number[]> = { E12: E12_SERIES, E24: E24_SERIES, E96: E96_SERIES };
/** the standard values of a series around x: [below or equal, above or equal] (the same value twice when x is one) */
function nearestStandardBrackets(targetValue: number, series: string): [number, number] {
  if (!(targetValue > 0) || !isFinite(targetValue)) return [targetValue, targetValue];
  const seriesValues = RESISTOR_SERIES[series] ?? E24_SERIES;
  const baseDecade = Math.floor(Math.log10(targetValue) + 1e-12);
  const standardValues: number[] = [];
  for (let decade = baseDecade - 1; decade <= baseDecade + 1; decade++) for (const standardCoefficient of seriesValues) standardValues.push(+(standardCoefficient * Math.pow(10, decade)).toPrecision(6));
  let lowerBound = standardValues[0], upperBound = standardValues[standardValues.length - 1];
  for (const candidateValue of standardValues) { if (candidateValue <= targetValue * (1 + 1e-9)) lowerBound = candidateValue; }
  for (let reverseIndex = standardValues.length - 1; reverseIndex >= 0; reverseIndex--) { if (standardValues[reverseIndex] >= targetValue * (1 - 1e-9)) upperBound = standardValues[reverseIndex]; }
  return [lowerBound, upperBound];
}
const nearestStandardValue = (targetValue: number, series: string) => { const [lowerBound, upperBound] = nearestStandardBrackets(targetValue, series); return Math.abs(Math.log(targetValue / lowerBound)) <= Math.abs(Math.log(upperBound / targetValue)) ? lowerBound : upperBound; };
const PREFIX: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u'], [1e-9, 'n'], [1e-12, 'p']];
function formatValue(value: number, unit = ''): string {
  if (!isFinite(value)) return '-';
  if (value === 0) return '0 ' + unit;
  const absoluteValue = Math.abs(value);
  const [scale, prefix] = PREFIX.find(([threshold]) => absoluteValue >= threshold * 0.9995) ?? PREFIX[PREFIX.length - 1];
  return `${+(value / scale).toPrecision(3)} ${prefix}${unit}`;
}

/* ---------- LED model: exactly what the engine builds from vf at if_test and the colour's N and RS ---------- */
const THERMAL_VOLTAGE = 1.380649e-23 * 300.15 / 1.602176634e-19; // tnom 27 C
const COLOUR: Record<string, [n: number, rs: number]> = { red: [1.9, 2], orange: [1.9, 2], yellow: [1.9, 2], green: [2.0, 2], blue: [2.6, 2], white: [2.6, 2], uv: [2.6, 2], ir: [1.6, 1] };
function ledModel(forwardVoltageAtTest: number, testCurrent: number, colour: string) {
  const [idealityFactor, seriesResistance] = COLOUR[colour] ?? COLOUR.red;
  const saturationCurrent = testCurrent / (Math.exp((forwardVoltageAtTest - testCurrent * seriesResistance) / (idealityFactor * THERMAL_VOLTAGE)) - 1);
  return { n: idealityFactor, rs: seriesResistance, is: saturationCurrent, v: (currentAmps: number) => idealityFactor * THERMAL_VOLTAGE * Math.log(currentAmps / saturationCurrent + 1) + currentAmps * seriesResistance };
}
/** the current of the string with the resistor r: Vs = cnt V(I) + I r, by bisection on the (monotone) difference */
function currentForResistor(supplyVoltage: number, ledCount: number, resistance: number, diodeModel: { v: (i: number) => number }): number {
  let lowerBound = 0, upperBound = Math.max(supplyVoltage / Math.max(resistance, 1e-9), 1e-9) * 1.0001 + 1e-9;
  for (let bisectionIndex = 0; bisectionIndex < 200; bisectionIndex++) { const midpointCurrent = (lowerBound + upperBound) / 2; if (ledCount * diodeModel.v(midpointCurrent) + midpointCurrent * resistance > supplyVoltage) upperBound = midpointCurrent; else lowerBound = midpointCurrent; }
  return (lowerBound + upperBound) / 2;
}
const RATINGS = [0.1, 0.125, 0.25, 0.5, 1, 2, 3, 5];

function solve(state: CalcState): Solved {
  const supplyVoltage = state.v.vs, forwardVoltageAtTest = state.v.vf, testCurrent = Math.max(state.v.ift, 1e-6), ledCount = Math.min(50, Math.max(1, Math.round(state.v.count)));
  const series = state.c.series || 'E24';
  const diodeModel = ledModel(forwardVoltageAtTest, testCurrent, state.c.color || 'red');
  const values: Record<string, number> = { ...state.v, count: ledCount };
  let targetCurrent: number, exactResistance: number;
  const warnings: string[] = [];
  if (state.v.count > 50) warnings.push('At most 50 LEDs in one string.');
  if (state.solve === 'i') {
    exactResistance = Math.max(state.v.r, 1e-6);
    targetCurrent = currentForResistor(supplyVoltage, ledCount, exactResistance, diodeModel);
    values.i = targetCurrent;
  } else {
    targetCurrent = Math.max(state.v.i, 1e-7);
    exactResistance = (supplyVoltage - ledCount * diodeModel.v(targetCurrent)) / targetCurrent;
  }
  const targetForwardVoltage = diodeModel.v(targetCurrent);
  if (exactResistance <= 0) {
    warnings.push(trf('Supply {vs} is below the string voltage {vf} at {i}. Raise the supply or use fewer LEDs in series.', { vs: formatValue(supplyVoltage, 'V'), vf: formatValue(ledCount * targetForwardVoltage, 'V'), i: formatValue(targetCurrent, 'A') }));
    exactResistance = 0;
  }
  const [lowerBound, upperBound] = exactResistance > 0 ? nearestStandardBrackets(exactResistance, series) : [0, 0];
  const standardResistance = exactResistance > 0 ? nearestStandardValue(exactResistance, series) : 0;
  const usedResistance = state.solve === 'i' ? exactResistance : standardResistance;
  const actualCurrent = usedResistance > 0 ? currentForResistor(supplyVoltage, ledCount, usedResistance, diodeModel) : 0;
  const actualForwardVoltage = diodeModel.v(actualCurrent);
  const resistorPower = actualCurrent * actualCurrent * usedResistance;
  const ledPower = actualCurrent * actualForwardVoltage;
  const supplyPower = supplyVoltage * actualCurrent;
  if (state.solve !== 'i') values.r = standardResistance;
  const rating = RATINGS.find(powerRating => powerRating >= resistorPower * 2) ?? RATINGS[RATINGS.length - 1];
  if (resistorPower > 0.25) warnings.push(trf('Resistor {p} is above the 0.25 W of a quarter-watt part. Use a {rating} resistor or lower the supply.', { p: formatValue(resistorPower, 'W'), rating: formatValue(rating, 'W') }));
  else if (resistorPower > 0.125) warnings.push(trf('Resistor {p}. A 1/8 W part runs hot, use 1/4 W or larger.', { p: formatValue(resistorPower, 'W') }));
  if (actualCurrent > 0.03) warnings.push(trf("Current {i} is above the 20 to 30 mA of an indicator LED. Check the LED's absolute maximum current.", { i: formatValue(actualCurrent, 'A') }));
  if (exactResistance > 0 && state.solve !== 'i' && Math.abs(actualCurrent / targetCurrent - 1) > 0.1) warnings.push(trf('Nearest {series} value gives {i}, {pct} % off target. Use E96 or two resistors in series.', { series, i: formatValue(actualCurrent, 'A'), pct: Math.round(Math.abs(actualCurrent / targetCurrent - 1) * 100) }));
  if (ledCount * targetForwardVoltage > supplyVoltage * 0.9 && exactResistance > 0) warnings.push('The LEDs drop over 90 % of the supply, so the current follows the supply and Vf closely. A current source holds it steadier.');
  const solvingForResistance = state.solve !== 'i';
  const outputs = [
    solvingForResistance ? { label: 'Standard value', value: standardResistance, unit: 'Ω', accent: true } : { label: 'LED current', value: actualCurrent, unit: 'A', accent: true },
    ...(solvingForResistance ? [{ label: 'Exact value', value: exactResistance, unit: 'Ω' }] : []),
    ...(!solvingForResistance || !(exactResistance > 0) || lowerBound === upperBound ? [] : [{ label: trf('Neighbours in {series}', { series }), value: lowerBound, unit: 'Ω', text: `${formatValue(lowerBound, 'Ω')}${tr(' and ')}${formatValue(upperBound, 'Ω')}` }]),
    ...(solvingForResistance ? [{ label: 'Current with it', value: actualCurrent, unit: 'A' }] : []),
    { label: 'Vf per LED', value: actualForwardVoltage, unit: 'V' },
    { label: 'Resistor power', value: resistorPower, unit: 'W' },
    { label: 'Resistor rating', value: rating, unit: 'W', text: resistorPower > 0 ? trf('at least {rating}', { rating: formatValue(rating, 'W') }) : '-' },
    { label: 'LED power', value: ledCount * ledPower, unit: 'W' },
    { label: 'Supply power', value: supplyPower, unit: 'W' },
  ];
  return { v: values, outputs, warnings, extra: { m: diodeModel, cnt: ledCount, rExact: exactResistance, rStd: standardResistance, rUsed: usedResistance, iAct: actualCurrent, iT: targetCurrent, vfAct: actualForwardVoltage, series, colour: state.c.color || 'red', pR: resistorPower } };
}

function visuals(state: CalcState, solved: Solved): Visual[] {
  const { m: diodeModel, cnt: ledCount, rUsed: usedResistance, iAct: actualCurrent, vfAct: actualForwardVoltage } = solved.extra;
  const supplyVoltage = state.v.vs;
  const maximumPlotCurrent = Math.max(actualCurrent * 2.2, 1e-3);
  const topPlotVoltage = Math.min(diodeModel.v(maximumPlotCurrent), supplyVoltage / ledCount) * 1.02;
  const curve: [number, number][] = [];
  for (let pointIndex = 0; pointIndex <= 80; pointIndex++) { const ledVoltage = topPlotVoltage * (0.5 + 0.5 * pointIndex / 80); const estimatedDiodeCurrent = diodeModel.is * (Math.exp((ledVoltage - 0) / (diodeModel.n * THERMAL_VOLTAGE)) - 1); /* terminal v with series rs: solve i by fixed point */
    let diodeCurrent = estimatedDiodeCurrent; for (let fixedPointIndex = 0; fixedPointIndex < 40; fixedPointIndex++) diodeCurrent = diodeModel.is * (Math.exp((ledVoltage - diodeCurrent * diodeModel.rs) / (diodeModel.n * THERMAL_VOLTAGE)) - 1);
    if (diodeCurrent <= maximumPlotCurrent) curve.push([ledVoltage, diodeCurrent]); }
  const load: [number, number][] = [];
  if (usedResistance > 0) for (let pointIndex = 0; pointIndex <= 40; pointIndex++) { const ledVoltage = topPlotVoltage * (0.5 + 0.5 * pointIndex / 40); const loadCurrent = (supplyVoltage - ledCount * ledVoltage) / usedResistance; if (loadCurrent >= 0 && loadCurrent <= maximumPlotCurrent) load.push([ledVoltage, loadCurrent]); }
  // circuit sketch: supply, resistor, LED (drawn once, with the count written beside it)
  const schematicHeight = 130;
  let svg = `<g fill="none" stroke="#888" stroke-width="2" stroke-linecap="square">`;
  svg += `<path d="M40 20H110M170 20H200V44M200 84V110H40V76M40 34V44"/><circle cx="40" cy="60" r="16" stroke="#6E6E6E"/><path d="M34 54h12M40 48v12M34 70h12"/>`;
  svg += `<rect x="110" y="10" width="60" height="20" stroke="#FF6B00"/><path d="M190 44h20L200 64zM190 64h20M200 64V84" stroke="#FFE14D"/><path d="M212 48l8-8M218 54l8-8" stroke="#FFE14D"/></g>`;
  svg += `<text x="60" y="64" fill="#888" font-size="12" font-family="monospace">${formatValue(supplyVoltage, 'V')}</text>`;
  svg += `<text x="140" y="46" fill="#FF6B00" font-size="12" font-family="monospace" text-anchor="middle">${formatValue(usedResistance, 'Ω')}</text>`;
  svg += `<text x="232" y="68" fill="#FFE14D" font-size="12" font-family="monospace">${ledCount > 1 ? ledCount + ' LEDs' : 'LED'}</text><text x="232" y="84" fill="#888" font-size="12" font-family="monospace">${formatValue(actualCurrent, 'A')}</text>`;
  return [
    { kind: 'schematic', title: 'Circuit', svg, w: 300, h: schematicHeight },
    { kind: 'xy', title: 'LED current against voltage', xLabel: 'LED voltage (V)', yLabel: 'Current (A)', series: [{ name: 'LED', pts: curve, color: '#FFE14D' }, { name: 'Resistor line', pts: load, color: '#3B82F6' }], markers: [{ x: actualForwardVoltage, y: actualCurrent, label: formatValue(actualCurrent, 'A') }] },
  ];
}

/* ---------- placing the circuit ---------- */
function placeOps(state: CalcState, r: Solved, context: CalcContext): Op[] {
  const [originX, originY] = context.placeAt, ledCount = r.extra.cnt as number;
  const ops: Op[] = [];
  const ledChainY = originY + 4 + 6 * (ledCount - 1) + 2, groundY = ledChainY + 2;
  ops.push({ op: 'add', part: { id: 'V_LED', type: 'vdc', at: [originX, originY + 2], p: { v: state.v.vs } } });
  ops.push({ op: 'add', part: { id: 'R_LED', type: 'res', at: [originX + 4, originY], p: { r: r.extra.rUsed } } });
  for (let ledIndex = 0; ledIndex < ledCount; ledIndex++) ops.push({ op: 'add', part: { id: `D_LED${ledIndex + 1}`, type: 'led', at: [originX + 6, originY + 4 + 6 * ledIndex], rot: 1, p: { color: r.extra.colour, vf: state.v.vf, if_test: state.v.ift } } });
  ops.push({ op: 'add', part: { id: 'GND_LED', type: 'gnd', at: [originX + 3, groundY] } });
  const addWire = (startPoint: Pt, endPoint: Pt): Op => ({ op: 'wire', a: startPoint, b: endPoint });
  ops.push(addWire([originX, originY], [originX + 2, originY]), addWire([originX + 6, originY], [originX + 6, originY + 2]));
  for (let wireIndex = 0; wireIndex + 1 < ledCount; wireIndex++) ops.push(addWire([originX + 6, originY + 6 + 6 * wireIndex], [originX + 6, originY + 8 + 6 * wireIndex]));
  ops.push(addWire([originX + 6, ledChainY], [originX + 6, groundY]), addWire([originX + 6, groundY], [originX + 3, groundY]), addWire([originX + 3, groundY], [originX, groundY]), addWire([originX, originY + 4], [originX, groundY]));
  ops.push({ op: 'probe', probe: { label: 'I LED', kind: 'i', part: 'D_LED1' } });
  return ops;
}

const def: CalcDef = {
  id: 'led', title: 'LED resistor', group: 'Parts',
  icon: '<path d="M5 15h6M19 15h6"/><path d="M11 9l8 6-8 6z"/><path d="M19 9v12"/><path d="M15 6l3-4M19 7l3-4"/>',
  blurb: 'Series resistor for a supply, an LED or a string of LEDs and the current you want, with the nearest standard value and what it dissipates.',
  keywords: ['led', 'resistor', 'series', 'forward voltage', 'current limit', 'indicator', 'diode', 'e24', 'e12'],
  choices: [
    { key: 'color', label: 'LED colour', value: 'red', options: ['red', 'orange', 'yellow', 'green', 'blue', 'white', 'uv', 'ir'].map(colour => ({ value: colour, label: colour })) },
    { key: 'series', label: 'Resistor series', value: 'E24', options: [{ value: 'E12', label: 'E12' }, { value: 'E24', label: 'E24' }, { value: 'E96', label: 'E96' }] },
  ],
  fields: [
    { key: 'vs', label: 'Supply voltage', unit: 'V', value: 5, min: 0, max: 1000, note: 'The voltage across the resistor and the LEDs together.' },
    { key: 'vf', label: 'LED forward voltage', unit: 'V', value: 2.0, min: 0.5, max: 10, from: 'part:vf', note: 'At the LED test current below. Red about 2, green 2.1, blue and white 3.2.' },
    { key: 'ift', label: 'LED test current', unit: 'A', units: [['mA', 1e-3], ['A', 1]], value: 0.02, min: 1e-5, max: 5, from: 'part:if_test', note: 'The current the datasheet gives the forward voltage at.' },
    { key: 'count', label: 'LEDs in series', unit: '', value: 1, min: 1, max: 20 },
    { key: 'i', label: 'LED current', unit: 'A', units: [['mA', 1e-3], ['A', 1]], value: 0.01, min: 1e-6, max: 5, solvable: true, note: 'The current you want, or the current a given resistor gives when this field is solved.' },
    { key: 'r', label: 'Resistor', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3]], value: 330, min: 0.01, solvable: true, note: 'Solved to the nearest standard value, or the resistor you have when the current is solved.' },
  ],
  solveDefault: 'r',
  solve,
  formulas: _state => ({
    title: 'Formulas', items: [
      { lhs: 'R', num: 'Vs − N · Vf', den: 'I' },
      { lhs: 'Vf(I)', num: 'n · Vt · ln(I / IS + 1) + I · Rs' },
      { lhs: 'P(R)', num: 'I² · R' },
      { lhs: 'P(LED)', num: 'Vf · I' },
      { text: 'Vf is taken at the working current from the datasheet value at the test current, with the LED model of the simulator.' },
    ],
  }),
  visuals,
  actions: [
    { id: 'place', label: 'Place as circuit', primary: true, ops: placeOps, open: { view: 'schematic', live: true, note: 'Placed the supply, the resistor and the LED string with a probe on the LED current. The live view runs it.' } },
    {
      id: 'apply', label: 'Apply to the selected resistor', when: (_state, context) => context.selection.some(part => part.type === 'res'),
      ops: (_state, solved, context) => context.selection.filter(part => part.type === 'res').map(part => ({ op: 'set', id: part.id, key: 'r', value: solved.extra.rUsed } as Op)),
    },
  ],
  advanced: {
    load: () => import('../adv/led/view'),
    defaults: ledDefaults,
    links: [{ simple: 'vs', adv: 'vsNom' }, { simple: 'vf', adv: 'vfTyp' }, { simple: 'ift', adv: 'ift' }, { simple: 'count', adv: 'n' }, { simple: 'i', adv: 'iT' }],
    choiceLinks: [{ simple: 'color', adv: 'color' }, { simple: 'series', adv: 'series' }],
  },
  related: ['timer555', 'opamp', 'thermal'],
  source: 'Ohm\'s law across the series resistor. LED forward voltage by the Shockley equation fitted to the datasheet Vf at the test current, as the BetterSPICE LED part does (docs/DEVICES.md). Standard values from IEC 60063.',
};
register(def);
