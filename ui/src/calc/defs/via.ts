// Via current and parasitics: barrel resistance, inductance (Howard Johnson), pad capacitance, current capacity, thermal resistance.
import { register } from '../types';
import type { CalcDef, CalcState, Solved, Output, Visual } from '../types';
import { pickWire, seriesOps } from './trace';
import { viDefaults, platingReq } from '../adv/via/model';
import { trf } from '@/i18n/tr';

const METERS_PER_MIL = 2.54e-5, METERS_PER_INCH = 0.0254;
const COPPER_RESISTIVITY_20C = 1.724e-8, COPPER_TEMP_COEFF = 0.00393, COPPER_THERMAL_CONDUCTIVITY = 385; // W/(m K)

const PREFIXES: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
function formatEngineering(value: number, unit: string, digits = 3): string {
  if (!isFinite(value)) return '-';
  if (value === 0) return '0 ' + unit;
  const absoluteValue = Math.abs(value);
  const [scale, prefix] = PREFIXES.find(([threshold]) => absoluteValue >= threshold * 0.9995) || PREFIXES[PREFIXES.length - 1];
  return `${+(value / scale).toPrecision(digits)} ${prefix}${unit}`;
}
const formatNumber = (value: number, digits = 3) => String(+value.toPrecision(digits));

/** Pure via model. All lengths in metres. */
export function calculateViaParasitics(dimensions: { d: number; tp: number; h: number; D1: number; D2: number; er: number; T: number; dT: number }) {
  const barrelArea = Math.PI * dimensions.tp * (dimensions.d + dimensions.tp);                       // barrel copper cross section, m^2
  const barrelResistance = COPPER_RESISTIVITY_20C * (1 + COPPER_TEMP_COEFF * (dimensions.T - 20)) * dimensions.h / barrelArea;              // ohm
  const boardHeightInches = dimensions.h / METERS_PER_INCH, holeDiameterInches = dimensions.d / METERS_PER_INCH;
  const viaInductance = 5.08 * boardHeightInches * (Math.log(4 * boardHeightInches / holeDiameterInches) + 1) * 1e-9;    // H, Johnson: h and d in inches gives nH
  const padCapacitance = 1.41 * dimensions.er * boardHeightInches * (dimensions.D1 / METERS_PER_INCH) / ((dimensions.D2 - dimensions.D1) / METERS_PER_INCH) * 1e-12; // F
  const barrelThermalResistance = dimensions.h / (COPPER_THERMAL_CONDUCTIVITY * barrelArea);                                   // K/W
  const maximumCurrent = 0.048 * Math.pow(dimensions.dT, 0.44) * Math.pow(barrelArea / (METERS_PER_MIL * METERS_PER_MIL), 0.725); // IPC-2221 on the barrel section
  return { A: barrelArea, R: barrelResistance, L: viaInductance, C: padCapacitance, Rth: barrelThermalResistance, Imax: maximumCurrent, Z: Math.sqrt(viaInductance / padCapacitance) };
}
/** @deprecated Use calculateViaParasitics. */
export const viaModel = calculateViaParasitics;

function solve(state: CalcState): Solved {
  const values = { ...state.v };
  const model = viaModel({ d: values.d, tp: values.tp, h: values.h, D1: values.D1, D2: values.D2, er: values.er, T: values.Ta + values.dT, dT: values.dT });
  const requiredViaCount = Math.max(1, Math.ceil(values.I / model.Imax - 1e-9));
  if (state.solve === 'n') values.n = requiredViaCount;
  const parallelViaCount = Math.max(1, Math.round(values.n));
  const parallelResistance = model.R / parallelViaCount, parallelInductance = model.L / parallelViaCount, parallelCapacitance = model.C * parallelViaCount;
  const warnings: string[] = [];
  if (values.D2 <= values.D1) warnings.push('The antipad must be larger than the pad, or the capacitance has no meaning.');
  if (values.D1 < values.d + 2 * values.tp) warnings.push('The pad is smaller than the plated hole.');
  if (values.h / values.d > 10) warnings.push('Aspect ratio over 10 to 1. Plating in a hole this deep is hard to make, so ask the fabricator or use a larger hole.');
  if (values.h < values.d) warnings.push('The inductance formula assumes a via longer than it is wide.');
  if (values.I / parallelViaCount > model.Imax) warnings.push(trf('{i} A per via is more than one via carries for +{dT} °C. Use {need} or more.', { i: formatNumber(values.I / parallelViaCount, 3), dT: formatNumber(values.dT, 3), need: requiredViaCount }));
  const requiredPlatingThickness = platingReq('through', state.c.cls ?? '2');
  if (values.tp < requiredPlatingThickness) warnings.push(trf('Plating {tp} µm is under the IPC-6012 class {cls} average of {avg} µm. Specify at least {need} µm in the hole.', { tp: formatNumber(values.tp * 1e6, 3), cls: state.c.cls ?? '2', avg: requiredPlatingThickness * 1e6, need: requiredPlatingThickness * 1e6 }));
  const outputs: Output[] = [
    { label: 'Resistance', value: parallelResistance, unit: 'Ω', accent: true, digits: 3, text: formatEngineering(parallelResistance, 'Ω') + (parallelViaCount > 1 ? trf(' ({n} in parallel)', { n: parallelViaCount }) : '') },
    { label: 'Inductance', value: parallelInductance, unit: 'H', digits: 3, text: formatEngineering(parallelInductance, 'H') },
    { label: 'Capacitance', value: parallelCapacitance, unit: 'F', digits: 3, text: formatEngineering(parallelCapacitance, 'F') },
    { label: 'Current per via', value: model.Imax, unit: 'A', digits: 3, text: formatEngineering(model.Imax, 'A') },
    { label: 'Vias needed', value: requiredViaCount, unit: '', digits: 0, text: String(requiredViaCount) },
    { label: 'Voltage drop', value: values.I * parallelResistance, unit: 'V', digits: 3, text: formatEngineering(values.I * parallelResistance, 'V') },
    { label: 'Thermal resistance', value: model.Rth / parallelViaCount, unit: 'K/W', digits: 3, text: `${formatNumber(model.Rth / parallelViaCount, 3)} K/W` },
    { label: 'Via Z', value: model.Z, unit: 'Ω', digits: 3, text: formatEngineering(model.Z, 'Ω') },
  ];
  return { v: values, outputs, warnings, extra: { ...model, n: parallelViaCount, Rn: parallelResistance, Ln: parallelInductance, Cn: parallelCapacitance, need: requiredViaCount } };
}

function topSvg(holeDiameter: number, platingThickness: number, padDiameter: number, antipadDiameter: number): string {
  const canvasWidth = 360, canvasHeight = 260, centerX = 180, centerY = 125;
  const pixelsPerMeter = 105 / (antipadDiameter / 2);
  const solved = (radiusMeters: number) => Math.max(2, radiusMeters * pixelsPerMeter);
  let svg = `<rect x="6" y="6" width="${canvasWidth - 12}" height="${canvasHeight - 12}" fill="#1B2A1F" stroke="#2A2A2A"/>`;
  svg += `<circle cx="${centerX}" cy="${centerY}" r="${solved(antipadDiameter / 2)}" fill="#0F1712" stroke="#6E6E6E" stroke-dasharray="4 3"/>`;
  svg += `<circle cx="${centerX}" cy="${centerY}" r="${solved(padDiameter / 2)}" fill="#C9A15A"/>`;
  svg += `<circle cx="${centerX}" cy="${centerY}" r="${solved((holeDiameter + 2 * platingThickness) / 2)}" fill="#D58A3A"/>`;
  svg += `<circle cx="${centerX}" cy="${centerY}" r="${solved(holeDiameter / 2)}" fill="#0D0D0D"/>`;
  const dimensionLabel = (radiusPixels: number, yCoordinate: number, labelText: string, colour: string) =>
    `<path d="M${centerX - radiusPixels} ${yCoordinate}H${centerX + radiusPixels}M${centerX - radiusPixels} ${yCoordinate - 5}v10M${centerX + radiusPixels} ${yCoordinate - 5}v10" stroke="${colour}" stroke-width="1.4"/><text x="${centerX}" y="${yCoordinate - 7}" fill="${colour}" font-size="15" text-anchor="middle">${labelText}</text>`;
  svg += dimensionLabel(solved(antipadDiameter / 2), 24, `antipad ${formatNumber(antipadDiameter * 1e3, 3)} mm`, '#888888');
  svg += dimensionLabel(solved(padDiameter / 2), 244, `pad ${formatNumber(padDiameter * 1e3, 3)} mm`, '#FF6B00');
  svg += `<text x="${centerX + 8}" y="${centerY + 4}" fill="#FFFFFF" font-size="15">${formatNumber(holeDiameter * 1e3, 3)}</text>`;
  return svg;
}

function crossSvg(holeDiameter: number, platingThickness: number, boardHeight: number, padDiameter: number): string {
  const canvasWidth = 360, canvasHeight = 230, boardX = 80, boardWidth = 250, boardY = 55, boardHeightPixels = 120;
  const centerX = boardX + boardWidth / 2, pixelsPerMeter = 70 / Math.max(padDiameter, 1e-4);
  const holeRadiusPixels = Math.max(4, holeDiameter * pixelsPerMeter / 2), platingPixels = Math.max(2.5, platingThickness * pixelsPerMeter * 2), padHalfWidthPixels = Math.max(holeRadiusPixels + platingPixels + 6, padDiameter * pixelsPerMeter / 2);
  let svg = `<rect x="${boardX}" y="${boardY}" width="${boardWidth}" height="${boardHeightPixels}" fill="#1F2A1A" stroke="#2A2A2A"/><text x="${boardX + 6}" y="${boardY + boardHeightPixels / 2}" fill="#6E6E6E" font-size="15">FR-4</text>`;
  svg += `<rect x="${boardX}" y="${boardY - 4}" width="${boardWidth}" height="4" fill="#B87333" opacity=".6"/><rect x="${boardX}" y="${boardY + boardHeightPixels}" width="${boardWidth}" height="4" fill="#B87333" opacity=".6"/>`;
  svg += `<rect x="${centerX - holeRadiusPixels}" y="${boardY}" width="${2 * holeRadiusPixels}" height="${boardHeightPixels}" fill="#0D0D0D"/>`;
  svg += `<rect x="${centerX - holeRadiusPixels - platingPixels}" y="${boardY - 4}" width="${platingPixels}" height="${boardHeightPixels + 8}" fill="#D58A3A"/><rect x="${centerX + holeRadiusPixels}" y="${boardY - 4}" width="${platingPixels}" height="${boardHeightPixels + 8}" fill="#D58A3A"/>`;
  svg += `<rect x="${centerX - padHalfWidthPixels}" y="${boardY - 8}" width="${padHalfWidthPixels - holeRadiusPixels - platingPixels}" height="5" fill="#C9A15A"/><rect x="${centerX + holeRadiusPixels + platingPixels}" y="${boardY - 8}" width="${padHalfWidthPixels - holeRadiusPixels - platingPixels}" height="5" fill="#C9A15A"/>`;
  svg += `<rect x="${centerX - padHalfWidthPixels}" y="${boardY + boardHeightPixels + 3}" width="${padHalfWidthPixels - holeRadiusPixels - platingPixels}" height="5" fill="#C9A15A"/><rect x="${centerX + holeRadiusPixels + platingPixels}" y="${boardY + boardHeightPixels + 3}" width="${padHalfWidthPixels - holeRadiusPixels - platingPixels}" height="5" fill="#C9A15A"/>`;
  svg += `<path d="M${boardX - 14} ${boardY}V${boardY + boardHeightPixels}M${boardX - 19} ${boardY}h10M${boardX - 19} ${boardY + boardHeightPixels}h10" stroke="#FF6B00" stroke-width="1.4"/><text x="${boardX - 20}" y="${boardY + boardHeightPixels / 2}" fill="#FF6B00" font-size="15" text-anchor="end">${formatNumber(boardHeight * 1e3, 3)} mm</text>`;
  svg += `<path d="M${centerX - holeRadiusPixels} ${boardY + boardHeightPixels + 24}H${centerX + holeRadiusPixels}M${centerX - holeRadiusPixels} ${boardY + boardHeightPixels + 19}v10M${centerX + holeRadiusPixels} ${boardY + boardHeightPixels + 19}v10" stroke="#FFFFFF" stroke-width="1.2"/><text x="${centerX}" y="${boardY + boardHeightPixels + 40}" fill="#FFFFFF" font-size="15" text-anchor="middle">hole ${formatNumber(holeDiameter * 1e3, 3)} mm, plating ${formatNumber(platingThickness * 1e6, 3)} µm</text>`;
  void canvasWidth; void canvasHeight;
  return svg;
}

const def: CalcDef = {
  id: 'via',
  title: 'Via current and parasitics',
  group: 'PCB',
  icon: '<circle cx="15" cy="15" r="9"/><circle cx="15" cy="15" r="4"/><path d="M3 15h3M24 15h3"/>',
  blurb: 'Resistance, inductance, capacitance, current capacity and thermal resistance of a plated through via, and how many vias a current needs.',
  keywords: ['via', 'plated', 'hole', 'barrel', 'parasitic', 'inductance', 'capacitance', 'current', 'thermal', 'pcb'],
  choices: [{ key: 'cls', label: 'IPC-6012 class', options: [{ value: '2', label: 'Class 2' }, { value: '3', label: 'Class 3' }], value: '2' }],
  fields: [
    { key: 'd', label: 'Hole diameter (finished)', unit: 'm', units: [['mm', 1e-3], ['mil', METERS_PER_MIL]], value: 0.3e-3, min: 5e-5, max: 5e-3 },
    { key: 'tp', label: 'Plating thickness', unit: 'm', units: [['µm', 1e-6], ['mil', METERS_PER_MIL]], value: 25e-6, min: 1e-6, max: 1e-4 },
    { key: 'h', label: 'Via length (board thickness)', unit: 'm', units: [['mm', 1e-3], ['mil', METERS_PER_MIL]], value: 1.6e-3, min: 1e-4, max: 1e-2 },
    { key: 'D1', label: 'Pad diameter', unit: 'm', units: [['mm', 1e-3], ['mil', METERS_PER_MIL]], value: 0.6e-3, min: 1e-4, max: 5e-3 },
    { key: 'D2', label: 'Antipad diameter', unit: 'm', units: [['mm', 1e-3], ['mil', METERS_PER_MIL]], value: 1.0e-3, min: 1e-4, max: 8e-3 },
    { key: 'er', label: 'Board εr', unit: '', value: 4.5, min: 1, max: 20 },
    { key: 'I', label: 'Current', unit: 'A', units: [['A', 1], ['mA', 1e-3]], value: 2, min: 0, max: 200, from: 'signal:I' },
    { key: 'dT', label: 'Temperature rise', unit: '°C', value: 10, min: 1, max: 100 },
    { key: 'Ta', label: 'Ambient', unit: '°C', value: 25, min: -55, max: 125 },
    { key: 'n', label: 'Vias in parallel', unit: '', value: 1, solvable: true, min: 1, max: 1000, note: 'Solve gives the number a current needs' },
  ],
  solve,
  formulas: () => ({
    title: 'Via formulas',
    items: [
      { lhs: 'A', num: 'π · t · (d + t)' },
      { lhs: 'R', num: 'ρ(T) · h', den: 'A' },
      { lhs: 'L', num: '5.08 · h · [ln(4 h / d) + 1] nH (h and d in inch)' },
      { lhs: 'C', num: '1.41 · εr · T · D1', den: 'D2 − D1' + ' pF (inch)' },
      { lhs: 'Rθ', num: 'h', den: 'k · A' },
      { text: 'Current: IPC-2221 on the barrel section A, k = 0.048' },
    ],
  }),
  visuals: (_state, solved): Visual[] => [
    { kind: 'pcb', title: 'Top view', svg: topSvg(solved.v.d, solved.v.tp, solved.v.D1, solved.v.D2), w: 360, h: 260 },
    { kind: 'svg', title: 'Cross section of the barrel', svg: crossSvg(solved.v.d, solved.v.tp, solved.v.h, solved.v.D1), w: 360, h: 230 },
  ],
  actions: [
    {
      id: 'add-via', label: 'Add the via R and L in series and run', primary: true,
      when: (_state, context) => !!pickWire(context) && !!seriesOps(pickWire(context)!, [{ type: 'res', id: 'R_VIA', p: {} }, { type: 'ind', id: 'L_VIA', p: {} }], context.wires),
      ops: (_state, solved, context) => seriesOps(pickWire(context)!, [{ type: 'res', id: 'R_VIA', p: { r: solved.extra.Rn } }, { type: 'ind', id: 'L_VIA', p: { l: solved.extra.Ln } }], context.wires) || [],
      open: { view: 'split', live: true, note: 'The via is in the circuit as R_VIA and L_VIA.' },
    },
  ],
  solveDefault: 'n',
  advanced: {
    load: () => import('../adv/via/view'),
    defaults: viDefaults,
    links: [['d', 'd'], ['tp', 'tp'], ['h', 'h'], ['D1', 'pad'], ['D2', 'anti'], ['er', 'er'], ['I', 'I'], ['dT', 'dT'], ['Ta', 'Ta']].map(([simple, adv]) => ({ simple, adv })),
    choiceLinks: [{ simple: 'cls', adv: 'cls' }],
  },
  related: ['trace', 'impedance', 'wire'],
  source: 'Barrel resistance and thermal resistance from the copper cross section of the plated wall (ρ = 1.724e-8 Ω m, k = 385 W/(m K)). Inductance and capacitance: Howard Johnson and Martin Graham, High-Speed Digital Design, chapter on vias (L = 5.08 h [ln(4h/d) + 1] nH, C = 1.41 εr T D1 / (D2 − D1) pF, lengths in inch). Current capacity: IPC-2221 chart fit I = 0.048 ΔT^0.44 A^0.725 on the barrel section. Plating: IPC-6012 class 2 average 20 µm, class 3 25 µm. Several vias in parallel divide R and L and add their capacitance.',
};
register(def);
export default def;
