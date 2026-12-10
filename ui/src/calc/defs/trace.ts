// PCB trace current and width: IPC-2221 and IPC-2152, resistance, drop, loss, heat. Pure math plus drawings, no DOM.
import { register } from '../types';
import type { CalcDef, CalcState, Solved, Output, CalcContext, Visual } from '../types';
import { crossedAt, type Op as EditOp } from '../../editor/docops';
import { trMods, trDefaults } from '../adv/trace/model';
import { tr, trf } from '@/i18n/tr';

const METERS_PER_MIL = 2.54e-5;            // m
const COPPER_THICKNESS_MIL_PER_OZ = 1.378; // 1 oz copper, mil
const COPPER_RESISTIVITY_20C = 1.724e-8;   // ohm m, annealed copper (ASTM B193 / IACS 100 %)
const COPPER_TEMP_COEFFICIENT = 0.00393;   // copper temperature coefficient per kelvin at 20 C

const UNIT_PREFIXES: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
function formatEngineering(value: number, unit: string, digits = 3): string {
  if (!isFinite(value)) return '-';
  if (value === 0) return '0 ' + unit;
  const magnitude = Math.abs(value);
  const [scale, prefix] = UNIT_PREFIXES.find(([threshold]) => magnitude >= threshold * 0.9995) || UNIT_PREFIXES[UNIT_PREFIXES.length - 1];
  return `${+(value / scale).toPrecision(digits)} ${prefix}${unit}`;
}
const formatNumber = (value: number, digits = 3) => String(+value.toPrecision(digits));

/* ------------------------------------------------------------ physics */

/** IPC-2221 (the old generic charts): I = k dT^0.44 A^0.725, A in mil^2, k 0.048 outer, 0.024 inner. */
export function widthForIpc2221(currentA: number, temperatureRiseC: number, copperThicknessMil: number, innerLayer: boolean): number {
  const chartCoefficient = innerLayer ? 0.024 : 0.048;
  const crossSectionAreaMil2 = Math.pow(currentA / (chartCoefficient * Math.pow(temperatureRiseC, 0.44)), 1 / 0.725);
  return crossSectionAreaMil2 / copperThicknessMil; // mil
}
/** @deprecated Use widthForIpc2221. */
export const width2221 = widthForIpc2221;
export function currentForIpc2221(widthMil: number, temperatureRiseC: number, copperThicknessMil: number, innerLayer: boolean): number {
  const chartCoefficient = innerLayer ? 0.024 : 0.048;
  return chartCoefficient * Math.pow(temperatureRiseC, 0.44) * Math.pow(widthMil * copperThicknessMil, 0.725);
}
/** @deprecated Use currentForIpc2221. */
export const current2221 = currentForIpc2221;

/** IPC-2152 baseline (free board, no plane): dT = K I^a W^b Th^c (Brooks and Adam fit of the IPC-2152 charts).
 *  External: one fit for all weights. Internal: the fit of the nearest copper weight. W, Th in mil. */
const EXTERNAL_IPC2152_FIT: [number, number, number, number] = [215.3, 2, -1.15, -1.0];
/** Internal layers, Brooks and Adam, "Trace Currents and Temperatures Revisited" (2015), Appendix 6: [K by width (mil), a, b, c].
 *  K between the listed widths is interpolated linearly in the width, outside them it stays at the end value. */
const INTERNAL_IPC2152_FITS: Record<string, { widthCoefficients: [number, number][]; currentExponent: number; widthExponent: number; thicknessExponent: number }> = {
  '0.5': { widthCoefficients: [[20, 130], [50, 125], [100, 110]], currentExponent: 2, widthExponent: -1.10, thicknessExponent: -1.52 },
  '1': { widthCoefficients: [[1, 200]], currentExponent: 1.9, widthExponent: -1.10, thicknessExponent: -1.52 },
  '2': { widthCoefficients: [[1, 300.3]], currentExponent: 2, widthExponent: -1.15, thicknessExponent: -1.52 },
  '3': { widthCoefficients: [[5, 200], [10, 225], [15, 240], [20, 235], [50, 300]], currentExponent: 1.9, widthExponent: -1.15, thicknessExponent: -1.52 },
};
function interpolatedFitCoefficient(widthCoefficients: [number, number][], widthMil: number): number {
  if (widthMil <= widthCoefficients[0][0]) return widthCoefficients[0][1];
  for (let index = 1; index < widthCoefficients.length; index++) {
    if (widthMil <= widthCoefficients[index][0]) {
      const fraction = (widthMil - widthCoefficients[index - 1][0]) / (widthCoefficients[index][0] - widthCoefficients[index - 1][0]);
      return widthCoefficients[index - 1][1] + fraction * (widthCoefficients[index][1] - widthCoefficients[index - 1][1]);
    }
  }
  return widthCoefficients[widthCoefficients.length - 1][1];
}
const nearestInternalCopperWeight = (copperWeightOz: number) => [0.5, 1, 2, 3].reduce((nearest, candidate) => Math.abs(candidate - copperWeightOz) < Math.abs(nearest - copperWeightOz) ? candidate : nearest, 0.5);
function ipc2152Fit(innerLayer: boolean, copperWeightOz: number, widthMil: number): [number, number, number, number] {
  if (!innerLayer) return EXTERNAL_IPC2152_FIT;
  const copperWeights = [0.5, 1, 2, 3];
  const nearestWeight = copperWeights.reduce((nearest, candidate) => Math.abs(candidate - copperWeightOz) < Math.abs(nearest - copperWeightOz) ? candidate : nearest, copperWeights[0]);
  const fit = INTERNAL_IPC2152_FITS[String(nearestWeight)];
  return [interpolatedFitCoefficient(fit.widthCoefficients, widthMil), fit.currentExponent, fit.widthExponent, fit.thicknessExponent];
}
/** IPC-2152 section 5 effects on the temperature rise, as a multiplier on the baseline rise at a fixed width: the board
 *  thickness, the distance to a copper plane and the laminate conductivity, from the IPC-2152 modifier charts as fitted
 *  by NinjaCalc (area multipliers: board 24.93 t^-0.755, plane 0.00313 d + 0.4045, t and d in mil). An area multiplier m
 *  becomes a rise multiplier m^(-b) at a fixed width, b the exponent of the width in the baseline fit. Clamped to the chart
 *  ranges (board 0.72 to 2.36 mm, plane 0.14 to 2.4 mm). A plane 0.2 mm under a 1 oz outer trace gives about x0.38. */
export function ipc2152RiseModifier(planeAdjacent: boolean, boardThicknessM: number, planeDistanceM = 0.2e-3, widthExponent = -1.15): number {
  const areaMultiplier = trMods({ ...trDefaults(), tb: boardThicknessM, pd: planeDistanceM, plane: planeAdjacent ? 'yes' : 'no' }).m;
  return Math.pow(areaMultiplier, -widthExponent);
}
/** @deprecated Use ipc2152RiseModifier. */
export const mod2152 = ipc2152RiseModifier;
export function ipc2152TemperatureRiseC(currentA: number, widthMil: number, copperThicknessMil: number, innerLayer: boolean, copperWeightOz: number, modifierFactor = 1): number {
  const [temperatureCoefficient, currentExponent, widthExponent, thicknessExponent] = ipc2152Fit(innerLayer, copperWeightOz, widthMil);
  return modifierFactor * temperatureCoefficient * Math.pow(currentA, currentExponent) * Math.pow(widthMil, widthExponent) * Math.pow(copperThicknessMil, thicknessExponent);
}
/** @deprecated Use ipc2152TemperatureRiseC. */
export const rise2152 = ipc2152TemperatureRiseC;
export function widthForIpc2152(currentA: number, temperatureRiseC: number, copperThicknessMil: number, innerLayer: boolean, copperWeightOz: number, modifierFactor = 1): number {
  // K depends on the width for internal 0.5 and 3 oz copper, so the width is found on the (falling) rise by bisection
  const widthIndependentCoefficient = ipc2152Fit(innerLayer, copperWeightOz, 100)[0] === ipc2152Fit(innerLayer, copperWeightOz, 1)[0] && ipc2152Fit(innerLayer, copperWeightOz, 1e4)[0] === ipc2152Fit(innerLayer, copperWeightOz, 1)[0];
  if (widthIndependentCoefficient) {
    const [temperatureCoefficient, currentExponent, widthExponent, thicknessExponent] = ipc2152Fit(innerLayer, copperWeightOz, 100);
    return Math.pow(temperatureRiseC / (modifierFactor * temperatureCoefficient * Math.pow(currentA, currentExponent) * Math.pow(copperThicknessMil, thicknessExponent)), 1 / widthExponent);
  }
  let lowerWidthMil = 1e-3, upperWidthMil = 1e6;
  if (!(temperatureRiseC > 0) || !(currentA > 0)) return NaN;
  for (let iteration = 0; iteration < 200; iteration++) {
    const midpointMil = Math.sqrt(lowerWidthMil * upperWidthMil);
    if (ipc2152TemperatureRiseC(currentA, midpointMil, copperThicknessMil, innerLayer, copperWeightOz, modifierFactor) > temperatureRiseC) lowerWidthMil = midpointMil;
    else upperWidthMil = midpointMil;
  }
  return Math.sqrt(lowerWidthMil * upperWidthMil);
}
/** @deprecated Use widthForIpc2152. */
export const width2152 = widthForIpc2152;
export function currentForIpc2152(widthMil: number, temperatureRiseC: number, copperThicknessMil: number, innerLayer: boolean, copperWeightOz: number, modifierFactor = 1): number {
  const [temperatureCoefficient, currentExponent, widthExponent, thicknessExponent] = ipc2152Fit(innerLayer, copperWeightOz, widthMil);
  return Math.pow(temperatureRiseC / (modifierFactor * temperatureCoefficient * Math.pow(widthMil, widthExponent) * Math.pow(copperThicknessMil, thicknessExponent)), 1 / currentExponent);
}
/** @deprecated Use currentForIpc2152. */
export const current2152 = currentForIpc2152;

/** copper resistance of a strip at temperature T (C): rho(T) L / (w t). SI. */
export function stripResistance(widthM: number, copperThicknessM: number, lengthM: number, temperatureC: number): number {
  return COPPER_RESISTIVITY_20C * (1 + COPPER_TEMP_COEFFICIENT * (temperatureC - 20)) * lengthM / (widthM * copperThicknessM);
}
/** @deprecated Use stripResistance. */
export const stripR = stripResistance;

/* ------------------------------------------------------------ state */

const copperWeightOzOf = (state: CalcState) => parseFloat(state.c.oz || '1');
const isInnerLayer = (state: CalcState) => state.c.layer === 'int';
const usesIpc2152 = (state: CalcState) => state.c.method === 'ipc2152';

/** the rise multiplier of the board and the plane for this state and copper */
function stateRiseModifier(state: CalcState, innerLayer: boolean, copperWeightOz: number): number {
  return ipc2152RiseModifier(state.c.plane === 'adj', state.v.tb ?? 1.6e-3, state.v.pd ?? 0.2e-3, ipc2152Fit(innerLayer, copperWeightOz, 50)[2]);
}

function widthForState(state: CalcState, currentA: number, temperatureRiseC: number): number {
  const copperWeightOz = copperWeightOzOf(state), copperThicknessMil = copperWeightOz * COPPER_THICKNESS_MIL_PER_OZ, innerLayer = isInnerLayer(state);
  if (usesIpc2152(state)) return widthForIpc2152(currentA, temperatureRiseC, copperThicknessMil, innerLayer, copperWeightOz, stateRiseModifier(state, innerLayer, copperWeightOz));
  return widthForIpc2221(currentA, temperatureRiseC, copperThicknessMil, innerLayer);
}
function currentForState(state: CalcState, widthMil: number, temperatureRiseC: number): number {
  const copperWeightOz = copperWeightOzOf(state), copperThicknessMil = copperWeightOz * COPPER_THICKNESS_MIL_PER_OZ, innerLayer = isInnerLayer(state);
  if (usesIpc2152(state)) return currentForIpc2152(widthMil, temperatureRiseC, copperThicknessMil, innerLayer, copperWeightOz, stateRiseModifier(state, innerLayer, copperWeightOz));
  return currentForIpc2221(widthMil, temperatureRiseC, copperThicknessMil, innerLayer);
}

function solveTrace(state: CalcState): Solved {
  const values = { ...state.v };
  const copperWeightOz = copperWeightOzOf(state), copperThicknessMil = copperWeightOz * COPPER_THICKNESS_MIL_PER_OZ, copperThicknessM = copperThicknessMil * METERS_PER_MIL;
  const solveMode = state.solve === 'I' ? 'I' : 'w';
  const temperatureRiseC = values.dT;
  if (solveMode === 'w') values.w = widthForState(state, values.I, temperatureRiseC) * METERS_PER_MIL;
  else values.I = currentForState(state, values.w / METERS_PER_MIL, temperatureRiseC);
  const widthMil = values.w / METERS_PER_MIL, widthMm = values.w * 1e3;
  const traceTemperatureC = values.Ta + temperatureRiseC;
  const resistanceOhm = stripResistance(values.w, copperThicknessM, values.L, traceTemperatureC);
  const voltageDropV = values.I * resistanceOhm, powerLossW = values.I * values.I * resistanceOhm;
  const crossSectionAreaMil2 = widthMil * copperThicknessMil;
  const warnings: string[] = [];
  const notes: string[] = [];
  if (usesIpc2152(state) && (state.c.plane === 'adj' || Math.abs((state.v.tb ?? 1.6e-3) - 1.6e-3) > 1e-9)) notes.push('Estimate: the board thickness and the plane distance change the rise by factors fitted to the IPC-2152 modifier charts by a third party. They agree with the Brooks and Adam plane simulation within about 10 %. Check a tight design with a thermal model.');
  if (!usesIpc2152(state)) {
    if (values.I > 35) warnings.push('IPC-2221 charts stop at 35 A. Above that the formula is an extrapolation, check with a thermal model.');
    if (widthMil > 400) warnings.push('IPC-2221 charts stop at 400 mil (10.2 mm) wide. Use a polygon or several traces in parallel.');
    if (temperatureRiseC < 10 || temperatureRiseC > 100) warnings.push('IPC-2221 charts cover 10 to 100 °C of rise. The result outside is an extrapolation.');
    if (crossSectionAreaMil2 < 1 || crossSectionAreaMil2 > 250) warnings.push('IPC-2221 charts cover a cross section of 1 to 250 mil². The result is outside it.');
  } else {
    if (temperatureRiseC > 100 || temperatureRiseC < 1) warnings.push('The IPC-2152 data covers 1 to about 100 °C of rise.');
    if (widthMil < 5 || widthMil > 400) warnings.push('The IPC-2152 fit is documented for traces of about 5 to 400 mil wide.');
    if (values.I > 25) warnings.push('The IPC-2152 data was measured up to about 25 A.');
  }
  if (traceTemperatureC > 105) warnings.push(trf('The trace runs at {t} °C. FR-4 glass transition is about 130 to 170 °C, keep margin and mind nearby parts.', { t: formatNumber(traceTemperatureC, 3) }));
  if (values.w < 0.075e-3) warnings.push('A trace under 3 mil is limited by the fabricator, not by the current.');
  const outputs: Output[] = [
    { label: 'Width', value: widthMm, unit: 'mm', accent: solveMode === 'w', digits: 3, text: `${formatNumber(widthMm, 3)} mm` },
    { label: 'Width', value: widthMil, unit: 'mil', digits: 3, text: `${formatNumber(widthMil, 3)} mil` },
    { label: 'Max current', value: values.I, unit: 'A', accent: solveMode === 'I', digits: 3, text: formatEngineering(values.I, 'A') },
    { label: 'Cross section', value: crossSectionAreaMil2, unit: 'mil²', digits: 3, text: `${formatNumber(crossSectionAreaMil2, 3)} mil²` },
    { label: 'Resistance', value: resistanceOhm, unit: 'Ω', digits: 3, text: formatEngineering(resistanceOhm, 'Ω') },
    { label: 'Voltage drop', value: voltageDropV, unit: 'V', digits: 3, text: formatEngineering(voltageDropV, 'V') },
    { label: 'Power loss', value: powerLossW, unit: 'W', digits: 3, text: formatEngineering(powerLossW, 'W') },
    { label: 'Trace temp', value: traceTemperatureC, unit: '°C', digits: 3, text: `${formatNumber(traceTemperatureC, 3)} °C` },
  ];
  return { v: values, outputs, warnings, notes, extra: { wMil: widthMil, wMm: widthMm, R: resistanceOhm, drop: voltageDropV, loss: powerLossW, Ttr: traceTemperatureC, area: crossSectionAreaMil2, thMil: copperThicknessMil, tM: copperThicknessM, oz: copperWeightOz } };
}

/* ------------------------------------------------------------ pictures */

function heatForTemperatureRise(temperatureRiseC: number) {
  const hotness = Math.min(1, temperatureRiseC / 40);
  return { hotness, color: `rgb(${Math.round(213 + 42 * hotness)},${Math.round(138 - 70 * hotness)},${Math.round(58 - 40 * hotness)})` };
}

function pcbTopViewSvg(widthMm: number, lengthMm: number, temperatureRiseC: number, currentA: number, resistanceOhm: number, innerLayer: boolean): string {
  const diagramWidth = 560, diagramHeight = 300, padSize = 34, leftX = 80, rightX = diagramWidth - 80, centerY = diagramHeight / 2;
  const tracePixelWidth = Math.max(3, Math.min(diagramHeight * 0.45, widthMm * 16));
  const { hotness, color } = heatForTemperatureRise(temperatureRiseC);
  let svg = `<defs><pattern id="tmask" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="#0f1712"/><circle cx="4" cy="4" r=".7" fill="#1b2a1f"/></pattern>` +
    `<linearGradient id="theat" x1="0" x2="1"><stop offset="0" stop-color="#D58A3A"/><stop offset=".5" stop-color="${color}"/><stop offset="1" stop-color="#D58A3A"/></linearGradient></defs>`;
  svg += `<rect x="6" y="6" width="${diagramWidth - 12}" height="${diagramHeight - 12}" fill="url(#tmask)" stroke="#2A2A2A"/>`;
  if (hotness > 0.05) svg += `<rect x="${leftX}" y="${centerY - tracePixelWidth / 2 - 10 * hotness - 4}" width="${rightX - leftX}" height="${tracePixelWidth + 20 * hotness + 8}" fill="${color}" opacity="${0.10 + 0.12 * hotness}" rx="6"/>`;
  svg += `<rect x="${leftX}" y="${centerY - tracePixelWidth / 2}" width="${rightX - leftX}" height="${tracePixelWidth}" fill="url(#theat)"${innerLayer ? ' opacity=".55" stroke="#D58A3A" stroke-dasharray="4 3"' : ''}/>`;
  for (const [xCoordinate, terminalLabel] of [[leftX, 'A'], [rightX, 'B']] as [number, string][]) {
    svg += `<rect x="${xCoordinate - padSize / 2}" y="${centerY - padSize / 2}" width="${padSize}" height="${padSize}" fill="#C9A15A" rx="2"/><circle cx="${xCoordinate}" cy="${centerY}" r="6" fill="#0f1712"/>` +
      `<text x="${xCoordinate}" y="${centerY + padSize / 2 + 16}" fill="#CCCCCC" font-size="16" text-anchor="middle">${terminalLabel}</text>`;
  }
  svg += `<path d="M${leftX} ${centerY - tracePixelWidth / 2 - 22}H${rightX}M${leftX} ${centerY - tracePixelWidth / 2 - 27}v10M${rightX} ${centerY - tracePixelWidth / 2 - 27}v10" stroke="#FF6B00" stroke-width="1.4"/>` +
    `<text x="${(leftX + rightX) / 2}" y="${centerY - tracePixelWidth / 2 - 30}" fill="#FF6B00" font-size="16" text-anchor="middle">${formatNumber(lengthMm, 3)} mm</text>`;
  svg += `<path d="M${(leftX + rightX) / 2 + 40} ${centerY - tracePixelWidth / 2}v${tracePixelWidth}" stroke="#FFFFFF" stroke-width="1" stroke-dasharray="2 2"/>` +
    `<text x="${(leftX + rightX) / 2 + 46}" y="${centerY + 4}" fill="#FFFFFF" font-size="16" font-weight="600">${formatNumber(widthMm, 3)} mm</text>`;
  svg += `<text x="16" y="${diagramHeight - 16}" fill="#888888" font-size="15">${formatNumber(currentA, 3)} A · +${formatNumber(temperatureRiseC, 3)} °C · ${formatEngineering(resistanceOhm, 'Ω')} · ${tr('drop')} ${formatEngineering(currentA * resistanceOhm, 'V')}</text>`;
  return svg;
}

function crossSectionSvg(widthMm: number, copperWeightOz: number, innerLayer: boolean, planeAdjacent: boolean): string {
  const diagramHeight = 190, centerX = 180;
  const scale = Math.min(60, 240 / Math.max(0.1, widthMm)), drawnWidth = Math.max(6, widthMm * scale);
  const drawnThickness = Math.max(4, copperWeightOz * 0.035 * scale * 3);
  const topY = 70, copperBottomY = innerLayer ? 100 : topY;
  let svg = `<rect x="20" y="${topY}" width="320" height="62" fill="#1F2A1A" stroke="#2A2A2A"/><text x="30" y="${topY + 52}" fill="#6E6E6E" font-size="15">FR-4</text>`;
  if (innerLayer) svg += `<rect x="20" y="${topY}" width="320" height="30" fill="#24301E"/>`;
  if (planeAdjacent || innerLayer) svg += `<rect x="20" y="${topY + 62}" width="320" height="6" fill="#B87333" opacity=".5"/><text x="340" y="${topY + 84}" fill="#6E6E6E" font-size="15" text-anchor="end">plane</text>`;
  svg += `<rect x="${centerX - drawnWidth / 2}" y="${copperBottomY - drawnThickness}" width="${drawnWidth}" height="${drawnThickness}" fill="#D58A3A"/>`;
  svg += `<path d="M${centerX - drawnWidth / 2} ${copperBottomY - drawnThickness - 14}h${drawnWidth}M${centerX - drawnWidth / 2} ${copperBottomY - drawnThickness - 19}v10M${centerX + drawnWidth / 2} ${copperBottomY - drawnThickness - 19}v10" stroke="#FF6B00" stroke-width="1.5"/>`;
  svg += `<text x="${centerX}" y="${copperBottomY - drawnThickness - 24}" fill="#FF6B00" font-size="17" font-weight="600" text-anchor="middle">${formatNumber(widthMm, 3)} mm</text>`;
  svg += `<text x="${centerX + drawnWidth / 2 + 8}" y="${copperBottomY - drawnThickness / 2 + 4}" fill="#888888" font-size="15">${formatNumber(copperWeightOz * 35, 3)} µm</text>`;
  svg += `<text x="20" y="${diagramHeight - 10}" fill="#888888" font-size="15">${innerLayer ? tr('inner layer, inside the board') : tr('outer layer, in air')} ${tr('(thickness drawn 3 times larger)')}</text>`;
  return svg;
}

/* ------------------------------------------------------------ circuit actions */

/** the first selected wire with its two ends on the grid */
export function pickWire(context: CalcContext): [number, number, number, number] | null {
  for (const selectedElement of context.selection) {
    const wireIdMatch = /^w:(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)$/.exec(selectedElement.id);
    if (wireIdMatch) return [+wireIdMatch[1], +wireIdMatch[2], +wireIdMatch[3], +wireIdMatch[4]];
  }
  return null;
}
/** Parts in series along a straight wire: each is 4 grid units long, centred on the wire, or as near the centre as keeps
 *  every pin off the `wires` that cross it (a pin on a crossing wire joins its net). Null: the wire is too short or
 *  slanted, or no such spot. */
export function seriesOps(wire: [number, number, number, number], parts: { type: string; id: string; p: Record<string, any> }[], wires: readonly (readonly number[])[] = []): EditOp[] | null {
  const [startX, startY, endX, endY] = wire;
  const horizontal = startY === endY, vertical = startX === endX;
  if (!horizontal && !vertical) return null;
  const lowerCoordinate = Math.min(horizontal ? startX : startY, horizontal ? endX : endY);
  const upperCoordinate = Math.max(horizontal ? startX : startY, horizontal ? endX : endY);
  const requiredLength = 4 * parts.length;
  if (upperCoordinate - lowerCoordinate < requiredLength) return null;
  const midpointStart = Math.round((lowerCoordinate + upperCoordinate) / 2) - requiredLength / 2;
  const pointAlongWire = (coordinate: number): [number, number] => horizontal ? [coordinate, startY] : [startX, coordinate];
  const spanIsFree = (spanStart: number) => spanStart >= lowerCoordinate && spanStart + requiredLength <= upperCoordinate && parts.every((_, partIndex) => !crossedAt(wires, wire, pointAlongWire(spanStart + 4 * partIndex)) && !crossedAt(wires, wire, pointAlongWire(spanStart + 4 * partIndex + 4)));
  let placementStart: number | null = null;
  for (let offset = 0; placementStart === null && offset <= upperCoordinate - lowerCoordinate; offset++) {
    placementStart = spanIsFree(midpointStart - offset) ? midpointStart - offset : spanIsFree(midpointStart + offset) ? midpointStart + offset : null;
  }
  if (placementStart === null) return null;
  return parts.map((partRequest, partIndex) => {
    const partStart = placementStart + 4 * partIndex, partEnd = partStart + 4;
    const pins = horizontal ? [[partStart, startY], [partEnd, startY]] : [[startX, partStart], [startX, partEnd]];
    return { op: 'add', part: { type: partRequest.type, id: partRequest.id, pins: pins as any, p: partRequest.p } } as EditOp;
  });
}

const def: CalcDef = {
  id: 'trace',
  title: 'Trace current and width',
  group: 'PCB',
  icon: '<path d="M3 24h24"/><rect x="9" y="17" width="12" height="4"/><path d="M9 12h12M9 10v4M21 10v4"/>',
  blurb: 'Width of a copper trace for a current and a temperature rise (IPC-2221 or IPC-2152), with its resistance, voltage drop and heat over the length.',
  keywords: ['trace', 'track', 'width', 'current', 'ipc-2221', 'ipc-2152', 'copper', 'pcb', 'temperature rise', 'ampacity', 'resistance', 'drop'],
  choices: [
    { key: 'method', label: 'Method', options: [{ value: 'ipc2221', label: 'IPC-2221' }, { value: 'ipc2152', label: 'IPC-2152' }], value: 'ipc2221' },
    { key: 'layer', label: 'Layer', options: [{ value: 'ext', label: 'Outer' }, { value: 'int', label: 'Inner' }], value: 'ext' },
    { key: 'oz', label: 'Copper', options: [{ value: '0.5', label: '0.5 oz' }, { value: '1', label: '1 oz' }, { value: '2', label: '2 oz' }, { value: '3', label: '3 oz' }, { value: '4', label: '4 oz' }], value: '1' },
    { key: 'plane', label: 'Copper plane next to the trace', options: [{ value: 'none', label: 'No plane' }, { value: 'adj', label: 'Plane under it' }], value: 'none', when: state => state.c.method === 'ipc2152' },
  ],
  fields: [
    { key: 'I', label: 'Current', unit: 'A', units: [['A', 1], ['mA', 1e-3]], value: 3, solvable: true, min: 0.001, max: 200, from: 'signal:I' },
    { key: 'w', label: 'Trace width', unit: 'm', units: [['mm', 1e-3], ['mil', METERS_PER_MIL], ['µm', 1e-6]], value: 1.5e-3, solvable: true, min: 5e-5, max: 0.05 },
    { key: 'dT', label: 'Temperature rise', unit: '°C', value: 10, min: 1, max: 150 },
    { key: 'L', label: 'Trace length', unit: 'm', units: [['mm', 1e-3], ['in', 0.0254], ['mil', METERS_PER_MIL], ['cm', 1e-2]], value: 0.05, min: 1e-4, max: 5 },
    { key: 'Ta', label: 'Ambient', unit: '°C', value: 25, min: -55, max: 125 },
    { key: 'tb', label: 'Board thickness', unit: 'm', units: [['mm', 1e-3], ['mil', METERS_PER_MIL]], value: 1.6e-3, min: 2e-4, max: 6e-3, when: state => state.c.method === 'ipc2152', note: 'Thin boards run hotter. Chart range 0.72 to 2.36 mm.' },
    { key: 'pd', label: 'Distance to the plane', unit: 'm', units: [['mm', 1e-3], ['mil', METERS_PER_MIL]], value: 0.2e-3, min: 5e-5, max: 5e-3, when: state => state.c.method === 'ipc2152' && state.c.plane === 'adj', note: 'Chart range 0.14 to 2.4 mm.' },
  ],
  solve: solveTrace,
  formulas: state => usesIpc2152(state)
    ? { title: 'IPC-2152 fit (Brooks and Adam)', items: [
      { lhs: 'ΔT', num: 'K · I^a · W^b · Th^c' },
      { text: trf('a, b, c = {abc}, K = {k} (W and Th in mil, K by width for internal 0.5 and 3 oz, Appendix 6)', { abc: ipc2152Fit(isInnerLayer(state), copperWeightOzOf(state), 50).slice(1).join(', '), k: isInnerLayer(state) ? INTERNAL_IPC2152_FITS[String(nearestInternalCopperWeight(copperWeightOzOf(state)))].widthCoefficients.map(coefficient => coefficient[1]).filter((coefficient, coefficientIndex, coefficients) => coefficients.indexOf(coefficient) === coefficientIndex).join(tr(' to ')) : '215.3' }) },
      { text: 'board and plane: area × 24.93 t^−0.755 (board, mil) × (0.00313 d + 0.4045) (plane distance d, mil), ΔT × area^(−b)' },
      { lhs: 'R', num: 'ρ(T) · L', den: 'W · t' },
      { text: 'ρ(T) = 1.724e-8 Ω m · (1 + 0.00393 (T − 20))' },
    ] }
    : { title: 'IPC-2221 formulas', items: [
      { lhs: 'I', num: trf('k · ΔT^0.44 · A^0.725 (k = {k}, A in mil²)', { k: isInnerLayer(state) ? tr('0.024 inner') : tr('0.048 outer') }) },
      { lhs: 'W', num: 'A', den: 't · 1.378 mil/oz' },
      { lhs: 'R', num: 'ρ(T) · L', den: 'W · t' },
      { text: 'ρ(T) = 1.724e-8 Ω m · (1 + 0.00393 (T − 20))' },
    ] },
  visuals: (state, solved) => {
    const extra = solved.extra, copperWeightOz = extra.oz;
    const innerLayer = isInnerLayer(state), methodUsesIpc2152 = usesIpc2152(state);
    const widthByCopperRows = [0.5, 1, 2, 3, 4].map(weightOz => {
      const thicknessMil = weightOz * COPPER_THICKNESS_MIL_PER_OZ, planeAdjacent = state.c.plane === 'adj', boardThicknessM = state.v.tb ?? 1.6e-3, planeDistanceM = state.v.pd ?? 0.2e-3;
      const outerWidthMil = methodUsesIpc2152 ? widthForIpc2152(solved.v.I, solved.v.dT, thicknessMil, false, weightOz, ipc2152RiseModifier(planeAdjacent, boardThicknessM, planeDistanceM, ipc2152Fit(false, weightOz, 50)[2])) : widthForIpc2221(solved.v.I, solved.v.dT, thicknessMil, false);
      const innerWidthMil = methodUsesIpc2152 ? widthForIpc2152(solved.v.I, solved.v.dT, thicknessMil, true, weightOz, ipc2152RiseModifier(planeAdjacent, boardThicknessM, planeDistanceM, ipc2152Fit(true, weightOz, 50)[2])) : widthForIpc2221(solved.v.I, solved.v.dT, thicknessMil, true);
      return [`${weightOz} oz (${formatNumber(weightOz * 35, 3)} µm)`, `${formatNumber(outerWidthMil * METERS_PER_MIL * 1e3, 3)} mm / ${formatNumber(outerWidthMil, 3)} mil`, `${formatNumber(innerWidthMil * METERS_PER_MIL * 1e3, 3)} mm / ${formatNumber(innerWidthMil, 3)} mil`];
    });
    const visuals: Visual[] = [
      { kind: 'pcb', title: 'Top view', svg: pcbTopViewSvg(extra.wMm, solved.v.L * 1e3, solved.v.dT, solved.v.I, extra.R, innerLayer), w: 560, h: 300 },
      { kind: 'svg', title: 'Cross section', svg: crossSectionSvg(extra.wMm, copperWeightOz, innerLayer, state.c.plane === 'adj'), w: 360, h: 190 },
      { kind: 'table', title: trf('Width for {i} and +{dT} °C, by copper', { i: formatEngineering(solved.v.I, 'A'), dT: formatNumber(solved.v.dT, 3) }), head: ['Copper', 'Outer layer', 'Inner layer'], rows: widthByCopperRows, highlight: [0.5, 1, 2, 3, 4].indexOf(copperWeightOz) },
    ];
    return visuals;
  },
  actions: [
    {
      id: 'add-trace', label: 'Add the trace to the circuit and run', primary: true,
      when: (_state, context) => !!pickWire(context) && !!seriesOps(pickWire(context)!, [{ type: 'res', id: 'R_TRACE', p: {} }], context.wires),
      ops: (_state, solved, context) => seriesOps(pickWire(context)!, [{ type: 'res', id: 'R_TRACE', p: { r: solved.extra.R } }], context.wires) || [],
      open: { view: 'split', live: true, note: 'The trace is in the circuit as R_TRACE, its drop shows in the live view.' },
    },
    {
      id: 'note-trace', label: "Note on the trace's wire",
      when: (_state, context) => !!pickWire(context),
      ops: (state, solved, context) => {
        const wire = pickWire(context)!;
        const noteText = trf('PCB trace {w} mm ({mil} mil) x {len} mm, {oz} oz {layer}, {r}, {i} for +{dT} °C', { w: formatNumber(solved.extra.wMm, 3), mil: formatNumber(solved.extra.wMil, 3), len: formatNumber(solved.v.L * 1e3, 3), oz: solved.extra.oz, layer: tr(isInnerLayer(state) ? 'inner' : 'outer'), r: formatEngineering(solved.extra.R, 'Ω'), i: formatEngineering(solved.v.I, 'A'), dT: formatNumber(solved.v.dT, 3) });
        return [{ op: 'graphic', g: { kind: 'text', at: [Math.min(wire[0], wire[2]), Math.min(wire[1], wire[3]) - 3], text: noteText } as any }];
      },
    },
  ],
  solveDefault: 'w',
  advanced: {
    load: () => import('../adv/trace/view'),
    defaults: trDefaults,
    links: ['I', 'w', 'dT', 'L', 'Ta', 'tb'].map(linkKey => ({ simple: linkKey, adv: linkKey })),
    choiceLinks: [{ simple: 'layer', adv: 'layer' }, { simple: 'oz', adv: 'oz', map: { '0.5': '0.5', '1': '1', '2': '2', '3': '3', '4': '3' } }, { simple: 'plane', adv: 'plane', map: { none: 'no', adj: 'yes' } }],
  },
  related: ['via', 'impedance', 'wire', 'thermal'],
  source: 'IPC-2221 (generic standard on printed board design, section 6.2 and chart 6-4, the I = k dT^0.44 A^0.725 fit). IPC-2152 (Standard for determining current-carrying capacity in printed board design, 2009): the baseline curves are charts, this uses the Brooks and Adam closed-form fit of them ("Trace Currents and Temperatures Revisited", 2015). The board thickness and plane distance factors are the IPC-2152 section 5 modifier charts as fitted by NinjaCalc. Copper: 1 oz = 1.378 mil, ρ = 1.724e-8 Ω m, 0.393 % per K.',
};
register(def);
export default def;
