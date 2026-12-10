// Wire gauge and fusing: AWG or mm² (solid or stranded), resistance, drop, ampacity tables, fusing current and time (Onderdonk, Preece).
import { register } from '../types';
import type { CalcDef, CalcState, Solved, Output, Visual } from '../types';
import { pickWire, seriesOps } from './trace';
import { wGeom, wAmp, wTemp, INS, wDefaults } from '../adv/wire/model';
import { tr, trf } from '@/i18n/tr';

const COPPER_RESISTIVITY_20C = 1.7241e-8;       // ohm m, annealed copper 100 % IACS (ASTM B258)
const COPPER_TEMP_COEFF = 0.00393;
const COPPER_MELTING_TEMP_C = 1083;           // C, copper
const CMIL_PER_MM2 = 1973.525; // circular mil in 1 mm²
const METERS_PER_FOOT = 0.3048;

const PREFIXES: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
function formatEngineering(value: number, unit: string, digits = 3): string {
  if (!isFinite(value)) return '-';
  if (value === 0) return '0 ' + unit;
  const absoluteValue = Math.abs(value);
  const [scale, prefix] = PREFIXES.find(([threshold]) => absoluteValue >= threshold * 0.9995) || PREFIXES[PREFIXES.length - 1];
  return `${+(value / scale).toPrecision(digits)} ${prefix}${unit}`;
}
const formatNumber = (value: number, digits = 3) => String(+value.toPrecision(digits));

/** AWG diameter in mm (ASTM B258): 0.127 mm · 92^((36 − n) / 39). 0000 is n = −3, 000 is −2, 00 is −1. */
export const awgDiameterMillimeters = (awgNumber: number) => 0.127 * Math.pow(92, (36 - awgNumber) / 39);
/** @deprecated Use awgDiameterMillimeters. */
export const awgDiaMm = awgDiameterMillimeters;
export const awgAreaSquareMillimeters = (awgNumber: number) => Math.PI / 4 * awgDiameterMillimeters(awgNumber) ** 2;
/** @deprecated Use awgAreaSquareMillimeters. */
export const awgAreaMm2 = awgAreaSquareMillimeters;
export const awgFromArea = (areaSquareMillimeters: number) => 36 - 39 * Math.log(Math.sqrt(4 * areaSquareMillimeters / Math.PI) / 0.127) / Math.log(92);
/** @deprecated Use awgFromArea. */
export const awgOfArea = awgFromArea;

/** Ampacity from a heat balance of the insulated wire in still air (Churchill and Chu convection plus radiation, the wall as a
 *  thermal resistance): the current at which the conductor reaches the rating of the insulation. It follows the ambient, the
 *  insulation class and its wall. Checked against NEC Table 310.17 (single conductor in free air) within 8 %. */
export function wireAmpacity(awg: number, insulationKey: string, insulationWall: number, ambientTemperature: number): number {
  const geometry = wGeom({ cond: 'solid', size: 'awg', awg }), thermalInput = { ins: insulationKey, wall: insulationWall, Ta: ambientTemperature, emis: 0.9 };
  return wAmp(geometry, thermalInput, INS[insulationKey].T);
}
/** @deprecated Use wireAmpacity. */
export const ampacity = wireAmpacity;
/** Onderdonk: I = A √( log10(1 + (Tm − Ta) / (234 + Ta)) / (33 t) ), A in circular mil, t in s (adiabatic heating of copper). */
const onderdonkCoefficient = (ambientTemperature: number) => Math.log10(1 + (COPPER_MELTING_TEMP_C - ambientTemperature) / (234 + ambientTemperature)) / 33;
export function onderdonkFusingCurrent(areaSquareMillimeters: number, fusingTimeSeconds: number, ambientTemperature: number): number { return areaSquareMillimeters * CMIL_PER_MM2 * Math.sqrt(onderdonkCoefficient(ambientTemperature) / fusingTimeSeconds); }
/** @deprecated Use onderdonkFusingCurrent. */
export const onderdonkI = onderdonkFusingCurrent;
export function onderdonkFusingTime(areaSquareMillimeters: number, faultCurrent: number, ambientTemperature: number): number { return Math.pow(areaSquareMillimeters * CMIL_PER_MM2 / faultCurrent, 2) * onderdonkCoefficient(ambientTemperature); }
/** @deprecated Use onderdonkFusingTime. */
export const onderdonkT = onderdonkFusingTime;
/** Preece: the current at which a copper wire eventually melts. */
export function preeceMeltingCurrent(areaSquareMillimeters: number): number { const diameterInches = Math.sqrt(4 * areaSquareMillimeters / Math.PI) / 25.4; return 10244 * Math.pow(diameterInches, 1.5); }
/** @deprecated Use preeceMeltingCurrent. */
export const preeceI = preeceMeltingCurrent;

const usesAwgSize = (state: CalcState) => state.c.size !== 'mm2';
const isStranded = (state: CalcState) => state.c.cond === 'str';

function areaOf(state: CalcState): number {
  if (isStranded(state)) return Math.max(1, Math.round(state.v.ns)) * awgAreaMm2(state.v.sawg);
  return usesAwgSize(state) ? awgAreaMm2(state.v.awg) : state.v.area * 1e6;
}

function solve(state: CalcState): Solved {
  const values = { ...state.v };
  const crossSectionAreaMm2 = areaOf(state);                                    // mm²
  const strandLayFactor = isStranded(state) ? 1.02 : 1;                     // lay of the strands lengthens each one by about 2 %
  const resistivity = COPPER_RESISTIVITY_20C * (1 + COPPER_TEMP_COEFF * (values.T - 20));
  const resistancePerMeter = resistivity * strandLayFactor / (crossSectionAreaMm2 * 1e-6);                      // ohm per metre
  const totalResistance = resistancePerMeter * values.L, voltageDrop = values.I * totalResistance, powerLoss = values.I * values.I * totalResistance;
  const equivalentAwg = awgOfArea(crossSectionAreaMm2);
  const insulationKey = state.c.ins ?? 'pvc105', insulation = INS[insulationKey] ?? INS.pvc105;
  const thermalInput = { size: usesAwgSize(state) ? 'awg' : 'mm2', cond: state.c.cond ?? 'solid', awg: values.awg, mm2: crossSectionAreaMm2, ns: values.ns, sawg: values.sawg, ins: insulationKey, wall: values.wall, Ta: values.Ta, emis: 0.9 };
  const geometry = wGeom(thermalInput), ampacity = wAmp(geometry, thermalInput, insulation.T), conductorTemperature = wTemp(geometry, values.I, thermalInput);
  const preeceMeltingCurrentValue = preeceI(crossSectionAreaMm2);
  const fusingSolveMode = state.solve === 'If' ? 'If' : 'tf';
  if (fusingSolveMode === 'If') values.If = onderdonkI(crossSectionAreaMm2, values.tf, values.Ta); else values.tf = onderdonkT(crossSectionAreaMm2, values.If, values.Ta);
  const warnings: string[] = [];
  if (values.I > ampacity) warnings.push(trf('{i} A is above the ampacity of {amp} A for {ins} at {ta} °C. Use a larger size or a higher insulation class.', { i: formatNumber(values.I, 3), amp: formatNumber(ampacity, 3), ins: tr(insulation.name), ta: formatNumber(values.Ta, 3) }));
  if (values.tf < 0.005) warnings.push('Under 5 ms the heating is not adiabatic for thick wire and Onderdonk is optimistic at the short end. Check the fuse maker curves.');
  if (values.tf > 10) warnings.push('Onderdonk assumes no heat leaves the wire, which fails for long times. Beyond about 10 s use Preece, the steady melting current.');
  if (equivalentAwg < -3 || equivalentAwg > 40) warnings.push('The size is outside the AWG 0000 to 40 range.');
  if (values.T > 105) warnings.push('Above 105 °C most insulation is past its rating.');
  if (values.If < values.I) warnings.push('The fault current is below the operating current.');
  const outputs: Output[] = [
    { label: 'R per length', value: resistancePerMeter, unit: 'Ω/m', accent: true, digits: 3, text: `${formatNumber(resistancePerMeter * 1000, 4)} Ω/km` },
    { label: 'Total resistance', value: totalResistance, unit: 'Ω', digits: 3, text: formatEngineering(totalResistance, 'Ω') },
    { label: 'Voltage drop', value: voltageDrop, unit: 'V', digits: 3, text: formatEngineering(voltageDrop, 'V') },
    { label: 'Power loss', value: powerLoss, unit: 'W', digits: 3, text: formatEngineering(powerLoss, 'W') },
    { label: 'Cross section', value: crossSectionAreaMm2, unit: 'mm²', digits: 3, text: `${formatNumber(crossSectionAreaMm2, 4)} mm²` },
    { label: 'Ampacity', value: ampacity, unit: 'A', digits: 3, text: formatEngineering(ampacity, 'A') },
    { label: 'Conductor temp', value: conductorTemperature, unit: '°C', digits: 3, text: `${formatNumber(conductorTemperature, 3)} °C` },
    { label: 'Fusing current', value: values.If, unit: 'A', accent: fusingSolveMode === 'If', digits: 3, text: formatEngineering(values.If, 'A') },
    { label: 'Fusing time', value: values.tf, unit: 's', accent: fusingSolveMode === 'tf', digits: 3, text: formatEngineering(values.tf, 's') },
    { label: 'Melting current (Preece)', value: preeceMeltingCurrentValue, unit: 'A', digits: 3, text: formatEngineering(preeceMeltingCurrentValue, 'A') },
  ];
  return { v: values, outputs, warnings, extra: { A: crossSectionAreaMm2, Rm: resistancePerMeter, R: totalResistance, drop: voltageDrop, loss: powerLoss, awgEq: equivalentAwg, amp: ampacity, Tc: conductorTemperature, prc: preeceMeltingCurrentValue } };
}

function fusingCurrentSeries(crossSectionAreaMm2: number, ambientTemperature: number): [number, number][] {
  const points: [number, number][] = [];
  for (let sampleIndex = 0; sampleIndex <= 40; sampleIndex++) { const fusingTime = Math.pow(10, 1 - 4 * sampleIndex / 40); points.push([fusingTime, onderdonkI(crossSectionAreaMm2, fusingTime, ambientTemperature)]); } // 10 s ... 1 ms
  return points;
}

const def: CalcDef = {
  id: 'wire',
  title: 'Wire gauge and fusing',
  group: 'PCB',
  icon: '<path d="M3 15c6-8 18 8 24 0"/><path d="M3 21c6-8 18 8 24 0"/>',
  blurb: 'Resistance, voltage drop and ampacity of a copper wire by AWG or mm², solid or stranded, with the current and time that fuse it.',
  keywords: ['wire', 'awg', 'gauge', 'mm2', 'resistance', 'ampacity', 'fusing', 'fuse', 'onderdonk', 'preece', 'cable', 'drop', 'stranded'],
  choices: [
    { key: 'size', label: 'Size in', value: 'awg', options: [{ value: 'awg', label: 'AWG' }, { value: 'mm2', label: 'mm²' }], when: state => state.c.cond !== 'str' },
    { key: 'ins', label: 'Insulation', value: 'pvc105', options: Object.entries(INS).map(([value, x]) => ({ value, label: x.name })) },
    { key: 'cond', label: 'Conductor', value: 'solid', options: [{ value: 'solid', label: 'Solid' }, { value: 'str', label: 'Stranded' }] },
  ],
  fields: [
    { key: 'awg', label: 'AWG (0000 = −3, 000 = −2, 00 = −1)', unit: '', value: 22, min: -3, max: 40, when: state => !isStranded(state) && usesAwgSize(state) },
    { key: 'area', label: 'Cross section', unit: 'm²', units: [['mm²', 1e-6]], value: 0.5e-6, min: 1e-9, max: 1e-3, when: state => !isStranded(state) && !usesAwgSize(state) },
    { key: 'ns', label: 'Strands', unit: '', value: 7, min: 2, max: 2000, when: state => isStranded(state) },
    { key: 'sawg', label: 'AWG of one strand', unit: '', value: 30, min: 10, max: 44, when: state => isStranded(state) },
    { key: 'L', label: 'Length', unit: 'm', units: [['m', 1], ['ft', METERS_PER_FOOT], ['cm', 1e-2], ['mm', 1e-3]], value: 1, min: 1e-3, max: 1e5 },
    { key: 'T', label: 'Wire temperature', unit: '°C', value: 20, min: -55, max: 200 },
    { key: 'I', label: 'Operating current', unit: 'A', units: [['A', 1], ['mA', 1e-3]], value: 0.5, min: 0, max: 1000, from: 'signal:I' },
    { key: 'If', label: 'Fault current', unit: 'A', value: 100, solvable: true, min: 0.01, max: 1e5 },
    { key: 'tf', label: 'Time to fuse', unit: 's', units: [['s', 1], ['ms', 1e-3]], value: 0.1, solvable: true, min: 1e-4, max: 100 },
    { key: 'Ta', label: 'Ambient', unit: '°C', value: 25, min: -55, max: 125 },
    { key: 'wall', label: 'Insulation wall', unit: 'm', units: [['mm', 1e-3], ['mil', 2.54e-5]], value: 0.4e-3, min: 0, max: 5e-3 },
  ],
  solve,
  formulas: () => ({
    title: 'Wire formulas',
    items: [
      { lhs: 'd (mm)', num: '0.127 · 92^((36 − AWG) / 39)' },
      { lhs: 'R', num: 'ρ(T) · L', den: 'A' },
      { text: 'ρ(T) = 1.7241e-8 Ω m · (1 + 0.00393 (T − 20))' },
      { lhs: 'I fuse', num: 'A · √( log10(1 + (1083 − Ta) / (234 + Ta)) / (33 t) )' },
      { lhs: 'I melt', num: '10244 · d^1.5 (d in inch)' },
    ],
  }),
  visuals: (state, solved): Visual[] => {
    const result = solved.extra;
    const nearestAwgNumber = Math.round(result.awgEq);
    const tableRows: (string | number)[][] = [];
    // n0 can be huge or not finite for a wild input: n++ would then never move (a hang), so only the sizes of the table are walked
    for (let awgNumber = Math.max(-3, nearestAwgNumber - 3); awgNumber <= Math.min(40, nearestAwgNumber + 3); awgNumber++) {
      const areaMm2 = awgAreaMm2(awgNumber), neighborAmpacity = ampacity(awgNumber, state.c.ins ?? 'pvc105', solved.v.wall, solved.v.Ta);
      tableRows.push([awgNumber < 1 ? ['0', '00', '000', '0000'][-awgNumber] : String(awgNumber), formatNumber(areaMm2, 3), formatNumber(COPPER_RESISTIVITY_20C * (1 + COPPER_TEMP_COEFF * (solved.v.T - 20)) / (areaMm2 * 1e-6) * 1e3, 4), formatNumber(neighborAmpacity, 3)]);
    }
    return [
      {
        kind: 'xy', title: 'Fusing current against time (Onderdonk)', xLabel: 'time to fuse (s)', yLabel: 'fusing current (A)', logX: true,
        series: [{ name: `${formatNumber(result.A, 3)} mm²`, pts: fusingCurrentSeries(result.A, solved.v.Ta), color: '#FF6B00' }],
        markers: [{ x: solved.v.tf, y: solved.v.If, label: trf('{i} fuses in {t}', { i: formatEngineering(solved.v.If, 'A'), t: formatEngineering(solved.v.tf, 's') }) }],
      },
      { kind: 'table', title: 'Neighbouring sizes', head: ['AWG', 'mm²', 'Ω/km', 'Ampacity A'], rows: tableRows, highlight: tableRows.findIndex(row => row[0] === String(nearestAwgNumber)) },
    ];
  },
  actions: [
    {
      id: 'add-wire', label: 'Add the wire as a resistor in series and run', primary: true,
      when: (_state, context) => !!pickWire(context) && !!seriesOps(pickWire(context)!, [{ type: 'res', id: 'R_WIRE', p: {} }], context.wires),
      ops: (_state, solved, context) => seriesOps(pickWire(context)!, [{ type: 'res', id: 'R_WIRE', p: { r: solved.extra.R } }], context.wires) || [],
      open: { view: 'split', live: true, note: 'The wire is in the circuit as R_WIRE, its drop shows in the live view.' },
    },
  ],
  solveDefault: 'tf',
  advanced: {
    load: () => import('../adv/wire/view'),
    defaults: wDefaults,
    links: [
      ...['L', 'I', 'Ta', 'If', 'awg', 'ns', 'sawg', 'wall'].map(k => ({ simple: k, adv: k })),
      { simple: 'area', adv: 'mm2', toAdv: (x: number) => x * 1e6, toSimple: (x: number) => x * 1e-6 },
    ],
    choiceLinks: [{ simple: 'cond', adv: 'cond' }, { simple: 'size', adv: 'size' }, { simple: 'ins', adv: 'ins' }],
  },
  related: ['trace', 'via', 'db'],
  source: 'AWG diameters and copper resistance: ASTM B258 (100 % IACS, 1.7241e-8 Ω m, 0.393 % per K). Ampacity: a heat balance of the insulated wire in still air (Churchill and Chu natural convection, radiation, the wall as a thermal resistance) at the rating of the insulation, within 8 % of NEC Table 310.17 for a single conductor in free air. Fusing: W. M. Onderdonk (adiabatic, I = A √(log10(1 + (Tm − Ta) / (234 + Ta)) / 33 t), A in circular mil) and Preece (I = K d^1.5, K = 10244 for copper, d in inch). Stranded wire: strand area times count, 2 % longer for the lay.',
};
register(def);
export default def;
