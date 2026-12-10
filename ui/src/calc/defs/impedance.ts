// Trace impedance: microstrip, embedded microstrip, symmetric stripline, edge-coupled differential pairs. Pure math plus drawings.
import { register } from '../types';
import type { CalcDef, CalcState, Solved, Output, Visual } from '../types';
import type { Op as EditOp } from '../../editor/docops';
import { pickWire } from './trace';
import { zLine as advancedLineImpedance, zDefaults } from '../adv/impedance/model';
import { trf } from '@/i18n/tr';

const METERS_PER_MIL = 2.54e-5, METERS_PER_INCH = 0.0254;
const VACUUM_IMPEDANCE_OHM = 376.730313668, SPEED_OF_LIGHT_M_S = 299792458;

const UNIT_PREFIXES: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
function formatEngineering(value: number, unit: string, digits = 3): string {
  if (!isFinite(value)) return '-';
  if (value === 0) return '0 ' + unit;
  const magnitude = Math.abs(value);
  const [scale, prefix] = UNIT_PREFIXES.find(([threshold]) => magnitude >= threshold * 0.9995) || UNIT_PREFIXES[UNIT_PREFIXES.length - 1];
  return `${+(value / scale).toPrecision(digits)} ${prefix}${unit}`;
}
const formatNumber = (value: number, digits = 3) => String(+value.toPrecision(digits));

/* ------------------------------------------------------------ formulas */

/** Z0 of the air-filled microstrip, Hammerstad and Jensen 1980. u = w / h. */
export function airMicrostripImpedance(widthToHeightRatio: number): number {
  const profileFactor = 6 + (2 * Math.PI - 6) * Math.exp(-Math.pow(30.666 / widthToHeightRatio, 0.7528));
  return (VACUUM_IMPEDANCE_OHM / (2 * Math.PI)) * Math.log(profileFactor / widthToHeightRatio + Math.sqrt(1 + (2 / widthToHeightRatio) * (2 / widthToHeightRatio)));
}
/** @deprecated Use airMicrostripImpedance. */
export const z0air = airMicrostripImpedance;
/** Static effective permittivity of a zero-thickness microstrip, Hammerstad and Jensen 1980 (with Kirschning-Jansen's exponent). */
export function hammerstadJensenEffectivePermittivity(widthToHeightRatio: number, relativePermittivityEr: number): number {
  const widthFitCoefficient = 1 + Math.log((Math.pow(widthToHeightRatio, 4) + Math.pow(widthToHeightRatio / 52, 2)) / (Math.pow(widthToHeightRatio, 4) + 0.432)) / 49 + Math.log(1 + Math.pow(widthToHeightRatio / 18.1, 3)) / 18.7;
  const permittivityFitCoefficient = 0.564 * Math.pow((relativePermittivityEr - 0.9) / (relativePermittivityEr + 3), 0.053);
  return (relativePermittivityEr + 1) / 2 + (relativePermittivityEr - 1) / 2 * Math.pow(1 + 10 / widthToHeightRatio, -widthFitCoefficient * permittivityFitCoefficient);
}
/** @deprecated Use hammerstadJensenEffectivePermittivity. */
export const eeffHJ = hammerstadJensenEffectivePermittivity;
/** Surface microstrip with copper thickness (Hammerstad and Jensen 1980, as in Wadell, Transmission Line Design Handbook, 3.2): the thickness
 *  widens the strip electrically, u -> ur, for Z0, which is Z01(ur) / sqrt(eeff(ur)) as in the engine's microstrip tline part. The velocity
 *  uses the effective permittivity with Wadell's thickness term, eeff(ur) - (er - 1) / 4.6 (t / h) / sqrt(u), a little lower on thick copper. */
export function microstripImpedance(widthM: number, dielectricHeightM: number, copperThicknessM: number, relativePermittivityEr: number): { z0: number; eeff: number } {
  const widthToHeightRatio = widthM / dielectricHeightM, thicknessToHeightRatio = copperThicknessM / dielectricHeightM;
  let baseWidthExtension = 0;
  if (thicknessToHeightRatio > 0) {
    const cothSqrtWidth = 1 / Math.tanh(Math.sqrt(6.517 * widthToHeightRatio));
    baseWidthExtension = (thicknessToHeightRatio / Math.PI) * Math.log(1 + 4 * Math.E / (thicknessToHeightRatio * cothSqrtWidth * cothSqrtWidth));
  }
  const dielectricAdjustedWidthExtension = baseWidthExtension * (1 + 1 / Math.cosh(Math.sqrt(relativePermittivityEr - 1))) / 2;
  const effectiveWidthRatio = widthToHeightRatio + dielectricAdjustedWidthExtension;
  const effectivePermittivityWithoutCover = hammerstadJensenEffectivePermittivity(effectiveWidthRatio, relativePermittivityEr);
  return { z0: airMicrostripImpedance(effectiveWidthRatio) / Math.sqrt(effectivePermittivityWithoutCover), eeff: effectivePermittivityWithoutCover - (relativePermittivityEr - 1) / 4.6 * thicknessToHeightRatio / Math.sqrt(widthToHeightRatio) };
}
/** @deprecated Use microstripImpedance. */
export const microstrip = microstripImpedance;
/** Microstrip buried under a dielectric cover of height h2 above the trace (same er): the effective permittivity grows from
 *  the surface value to er as the cover thickens, in the exponential form of IPC-2141 (exp(-1.55 h2 / h)). */
export function embeddedMicrostripImpedance(widthM: number, dielectricHeightM: number, copperThicknessM: number, relativePermittivityEr: number, coverHeightM: number): { z0: number; eeff: number } {
  const surfaceLine = microstripImpedance(widthM, dielectricHeightM, copperThicknessM, relativePermittivityEr);
  const coverBlendFactor = Math.exp(-1.55 * coverHeightM / dielectricHeightM);
  return blendCoverPermittivity(widthM, dielectricHeightM, copperThicknessM, relativePermittivityEr, coverBlendFactor, surfaceLine);
}
/** @deprecated Use embeddedMicrostripImpedance. */
export const embedded = embeddedMicrostripImpedance;
function blendCoverPermittivity(widthM: number, dielectricHeightM: number, copperThicknessM: number, relativePermittivityEr: number, coverBlendFactor: number, surfaceLine: { z0: number; eeff: number }) {
  const widthToHeightRatio = widthM / dielectricHeightM, thicknessToHeightRatio = copperThicknessM / dielectricHeightM;
  let baseWidthExtension = 0;
  if (thicknessToHeightRatio > 0) {
    const cothSqrtWidth = 1 / Math.tanh(Math.sqrt(6.517 * widthToHeightRatio));
    baseWidthExtension = (thicknessToHeightRatio / Math.PI) * Math.log(1 + 4 * Math.E / (thicknessToHeightRatio * cothSqrtWidth * cothSqrtWidth));
  }
  const effectiveWidthRatio = widthToHeightRatio + baseWidthExtension * (1 + 1 / Math.cosh(Math.sqrt(relativePermittivityEr - 1))) / 2;
  const effectivePermittivityWithoutCover = hammerstadJensenEffectivePermittivity(effectiveWidthRatio, relativePermittivityEr);
  const impedancePermittivity = relativePermittivityEr - (relativePermittivityEr - effectivePermittivityWithoutCover) * coverBlendFactor; // permittivity that sets Z0
  const velocityPermittivity = relativePermittivityEr - (relativePermittivityEr - surfaceLine.eeff) * coverBlendFactor;                  // permittivity that sets the velocity
  return { z0: airMicrostripImpedance(effectiveWidthRatio) / Math.sqrt(impedancePermittivity), eeff: velocityPermittivity };
}
/** Symmetric stripline between two planes, strip centred. h = distance from the strip to each plane, so b = 2h + t.
 *  Wide strips (w / (b - t) >= 0.35): Cohn's thick strip formula (Wadell 4.2). Narrow: Wheeler's round wire equivalent (Wadell 4.3). */
export function striplineImpedance(widthM: number, dielectricHeightM: number, copperThicknessM: number, relativePermittivityEr: number): { z0: number; eeff: number } {
  const planeSpacingM = 2 * dielectricHeightM + copperThicknessM;
  const thicknessRatio = copperThicknessM / planeSpacingM;
  let characteristicImpedanceOhm: number;
  if (widthM / (planeSpacingM - copperThicknessM) >= 0.35) {
    const thicknessFactor = 1 / (1 - thicknessRatio);
    const fringingCapacitanceTerm = (1 / Math.PI) * (2 * thicknessFactor * Math.log(thicknessFactor + 1) - (thicknessFactor - 1) * Math.log(thicknessFactor * thicknessFactor - 1 || 1e-30));
    const effectiveFringingTerm = thicknessRatio > 1e-9 ? fringingCapacitanceTerm : (2 * Math.log(2)) / Math.PI;
    characteristicImpedanceOhm = 94.15 / Math.sqrt(relativePermittivityEr) / (widthM / (planeSpacingM * (1 - thicknessRatio)) + effectiveFringingTerm);
  } else {
    const roundWireEquivalentDiameterM = (widthM / 2) * (1 + (copperThicknessM / (Math.PI * widthM)) * (1 + Math.log(4 * Math.PI * widthM / Math.max(copperThicknessM, 1e-9)) + 0.51 * Math.PI * Math.pow(copperThicknessM / widthM, 2)));
    characteristicImpedanceOhm = (60 / Math.sqrt(relativePermittivityEr)) * Math.log(4 * planeSpacingM / (Math.PI * (copperThicknessM > 0 ? roundWireEquivalentDiameterM : widthM / 2)));
  }
  return { z0: characteristicImpedanceOhm, eeff: relativePermittivityEr };
}
/** @deprecated Use striplineImpedance. */
export const stripline = striplineImpedance;
/** Edge-coupled pair, empirical differential impedance (IPC-2141A, as given by Johnson and Graham):
 *  microstrip Zdiff = 2 Z0 (1 - 0.48 exp(-0.96 s / h)), stripline Zdiff = 2 Z0 (1 - 0.347 exp(-2.9 s / b)). */
export function differentialMicrostripImpedance(singleEndedImpedanceOhm: number, edgeGapM: number, dielectricHeightM: number): number { return 2 * singleEndedImpedanceOhm * (1 - 0.48 * Math.exp(-0.96 * edgeGapM / dielectricHeightM)); }
/** @deprecated Use differentialMicrostripImpedance. */
export const zdiffMicro = differentialMicrostripImpedance;
export function differentialStriplineImpedance(singleEndedImpedanceOhm: number, edgeGapM: number, planeSpacingM: number): number { return 2 * singleEndedImpedanceOhm * (1 - 0.347 * Math.exp(-2.9 * edgeGapM / planeSpacingM)); }
/** @deprecated Use differentialStriplineImpedance. */
export const zdiffStrip = differentialStriplineImpedance;

/** IPC-2141 closed forms, for comparison. */
export function ipc2141MicrostripImpedance(widthM: number, dielectricHeightM: number, copperThicknessM: number, relativePermittivityEr: number): number { return 87 / Math.sqrt(relativePermittivityEr + 1.41) * Math.log(5.98 * dielectricHeightM / (0.8 * widthM + copperThicknessM)); }
/** @deprecated Use ipc2141MicrostripImpedance. */
export const ipc2141Micro = ipc2141MicrostripImpedance;

type StructureKind = 'micro' | 'emb' | 'strip' | 'dmicro' | 'dstrip';
const structureKindOf = (state: CalcState): StructureKind => (state.c.type as StructureKind) || 'micro';
const isDifferentialPair = (structureKind: StructureKind) => structureKind === 'dmicro' || structureKind === 'dstrip';

/** single-ended Z0, eeff and the differential impedance at width w */
function lineElectrics(state: CalcState, widthM: number): { z0: number; eeff: number; zd: number } {
  const structureKind = structureKindOf(state);
  const { h: dielectricHeightM, t: copperThicknessM, er: relativePermittivityEr, s: edgeGapM, h2: coverHeightM } = state.v;
  let singleEndedLine: { z0: number; eeff: number };
  if (structureKind === 'micro' || structureKind === 'dmicro') singleEndedLine = microstripImpedance(widthM, dielectricHeightM, copperThicknessM, relativePermittivityEr);
  else if (structureKind === 'emb') singleEndedLine = embeddedMicrostripImpedance(widthM, dielectricHeightM, copperThicknessM, relativePermittivityEr, coverHeightM);
  else singleEndedLine = striplineImpedance(widthM, dielectricHeightM, copperThicknessM, relativePermittivityEr);
  // a pair: the engine's coupled-line model (Kirschning-Jansen microstrip, Cohn stripline), Zdiff = 2 Zodd
  const differentialImpedanceOhm = isDifferentialPair(structureKind) ? advancedLineImpedance({ type: structureKind, w: widthM, s: edgeGapM, h: dielectricHeightM, t: copperThicknessM, er: relativePermittivityEr, etch: 0, mask: 0, emask: 1, useMask: false }).z : 0;
  return { ...singleEndedLine, zd: differentialImpedanceOhm };
}
/** width for a target (Z0, or Zdiff for pairs): bisection, impedance falls as the strip widens */
export function solveTargetWidth(state: CalcState, targetImpedanceOhm: number): number | null {
  const structureKind = structureKindOf(state);
  const impedanceAtWidth = (widthM: number) => {
    const line = lineElectrics(state, widthM);
    return isDifferentialPair(structureKind) ? line.zd : line.z0;
  };
  let lowerWidthM = Math.max(state.v.h * 0.005, state.v.t), upperWidthM = state.v.h * 60;
  if (impedanceAtWidth(lowerWidthM) < targetImpedanceOhm || impedanceAtWidth(upperWidthM) > targetImpedanceOhm) return null;
  for (let iteration = 0; iteration < 80; iteration++) {
    const midpointWidthM = (lowerWidthM + upperWidthM) / 2;
    if (impedanceAtWidth(midpointWidthM) > targetImpedanceOhm) lowerWidthM = midpointWidthM;
    else upperWidthM = midpointWidthM;
  }
  return (lowerWidthM + upperWidthM) / 2;
}
/** @deprecated Use solveTargetWidth. */
export const solveWidth = solveTargetWidth;

function solveImpedance(state: CalcState): Solved {
  const values = { ...state.v };
  const structureKind = structureKindOf(state);
  const warnings: string[] = [];
  let targetWidthM = solveTargetWidth({ ...state, v: values }, values.zt);
  if (state.solve === 'w') {
    if (targetWidthM == null) warnings.push('No width gives that impedance with these dimensions. Change the height or the spacing.');
    else values.w = targetWidthM;
  }
  const line = lineElectrics({ ...state, v: values }, values.w);
  const mainImpedanceOhm = isDifferentialPair(structureKind) ? line.zd : line.z0;
  const propagationDelayPerMeter = Math.sqrt(line.eeff) / SPEED_OF_LIGHT_M_S; // s/m
  const inductancePerLengthHPerM = line.z0 * Math.sqrt(line.eeff) / SPEED_OF_LIGHT_M_S;
  const capacitancePerLengthFPerM = Math.sqrt(line.eeff) / (SPEED_OF_LIGHT_M_S * line.z0);
  const widthToHeightRatio = values.w / values.h;
  if (structureKind === 'micro' || structureKind === 'dmicro' || structureKind === 'emb') {
    if (widthToHeightRatio < 0.01 || widthToHeightRatio > 100) warnings.push('Width over height is outside 0.01 to 100, where the Hammerstad-Jensen formula is documented.');
    if (values.t / values.h > 0.2) warnings.push('The copper is thick against the dielectric (t / h over 0.2), the thickness correction loses accuracy.');
    if (values.er > 128) warnings.push('εr over 128 is outside the formula.');
  } else {
    const planeSpacingM = 2 * values.h + values.t;
    if (values.t / planeSpacingM > 0.25) warnings.push('t / b over 0.25 is outside the stripline formula.');
    if (values.w / (planeSpacingM - values.t) < 0.1) warnings.push('A very narrow stripline (w / (b - t) under 0.1) is at the edge of the formula.');
  }
  if (isDifferentialPair(structureKind)) {
    const spacingToHeightRatio = structureKind === 'dmicro' ? values.s / values.h : values.s / (2 * values.h + values.t);
    if (spacingToHeightRatio > 4) warnings.push('The pair is so far apart that it is nearly two single lines, the coupling formula is least reliable there.');
    warnings.push('Estimate within a few percent: the pair uses the Kirschning-Jansen (microstrip) and Cohn (stripline) coupled-line model of the engine tline_diff part. Check a tight design with a field solver.');
  }
  if (structureKind === 'emb') warnings.push('Estimate: the buried microstrip cover correction blends the surface value into the fully covered one with an exponential in the cover thickness (IPC-2141 form), it is not a closed-form solution.');
  if (structureKind === 'emb' && values.h2 < 0.2 * values.h) warnings.push('A thin cover behaves almost like a surface trace, solder mask is not a full dielectric cover.');
  if (targetWidthM == null && state.solve !== 'w') targetWidthM = null;
  const delayPsPerMm = propagationDelayPerMeter * 1e-3 * 1e12, delayPsPerInch = propagationDelayPerMeter * METERS_PER_INCH * 1e12;
  const outputs: Output[] = [
    { label: isDifferentialPair(structureKind) ? 'Single-ended Z0' : 'Z0', value: line.z0, unit: 'Ω', accent: !isDifferentialPair(structureKind), digits: 3, text: `${formatNumber(line.z0, 3)} Ω` },
  ];
  if (isDifferentialPair(structureKind)) {
    outputs.push({ label: 'Differential Zdiff', value: line.zd, unit: 'Ω', accent: true, digits: 3, text: `${formatNumber(line.zd, 3)} Ω` });
    outputs.push({ label: 'Odd mode Zodd', value: line.zd / 2, unit: 'Ω', digits: 3, text: `${formatNumber(line.zd / 2, 3)} Ω` });
  }
  outputs.push(
    { label: 'Effective εr', value: line.eeff, unit: '', digits: 3, text: formatNumber(line.eeff, 3) },
    { label: 'Delay per mm', value: delayPsPerMm, unit: 'ps/mm', digits: 3, text: `${formatNumber(delayPsPerMm, 3)} ps/mm` },
    { label: 'Delay per inch', value: delayPsPerInch, unit: 'ps/in', digits: 3, text: `${formatNumber(delayPsPerInch, 3)} ps/in` },
    { label: trf('Delay of {len}', { len: formatEngineering(values.len, 'm') }), value: propagationDelayPerMeter * values.len, unit: 's', digits: 3, text: formatEngineering(propagationDelayPerMeter * values.len, 's') },
    { label: 'L per length', value: inductancePerLengthHPerM, unit: 'H/m', digits: 3, text: `${formatNumber(inductancePerLengthHPerM * 1e6, 3)} nH/mm` },
    { label: 'C per length', value: capacitancePerLengthFPerM, unit: 'F/m', digits: 3, text: `${formatNumber(capacitancePerLengthFPerM * 1e-3 * 1e12, 3)} pF/mm` },
    { label: 'Width for target', value: targetWidthM ?? NaN, unit: 'mm', accent: state.solve === 'w', digits: 3, text: targetWidthM == null ? 'not reachable' : `${formatNumber(targetWidthM * 1e3, 3)} mm` },
  );
  void mainImpedanceOhm;
  return { v: values, outputs, warnings, extra: { ...line, kind: structureKind, tpd: propagationDelayPerMeter, Lp: inductancePerLengthHPerM, Cp: capacitancePerLengthFPerM, wt: targetWidthM } };
}

/* ------------------------------------------------------------ pictures */

function crossSectionSvg(structureKind: StructureKind, widthM: number, dielectricHeightM: number, copperThicknessM: number, edgeGapM: number, coverHeightM: number, relativePermittivityEr: number, mainImpedanceOhm: number): string {
  const diagramWidth = 400, leftX = 30, rightX = diagramWidth - 30;
  const stackHeightM = structureKind === 'strip' || structureKind === 'dstrip' ? 2 * dielectricHeightM + copperThicknessM : structureKind === 'emb' ? dielectricHeightM + copperThicknessM + coverHeightM : dielectricHeightM + copperThicknessM;
  const spanWidthM = isDifferentialPair(structureKind) ? 2 * widthM + edgeGapM : widthM;
  const pixelsPerMeter = Math.min(110 / Math.max(stackHeightM, 1e-6), 300 / Math.max(spanWidthM, 1e-6) * 0.8);
  const dielectricPixelHeight = dielectricHeightM * pixelsPerMeter, copperPixelHeight = Math.max(3, copperThicknessM * pixelsPerMeter), planePixelHeight = 5;
  const centerX = diagramWidth / 2, topY = 60;
  let svg = '';
  const dimensionColor = '#FF6B00', secondaryDimensionColor = '#888888';
  const drawPlane = (yCoordinate: number) => `<rect x="${leftX}" y="${yCoordinate}" width="${rightX - leftX}" height="${planePixelHeight}" fill="#B87333" opacity=".7"/>`;
  const drawCopper = (xCenter: number, yCoordinate: number, pixelWidth: number) => `<rect x="${xCenter - pixelWidth / 2}" y="${yCoordinate}" width="${pixelWidth}" height="${copperPixelHeight}" fill="#D58A3A"/>`;
  const horizontalDimension = (startX: number, endX: number, yCoordinate: number, label: string, color = dimensionColor) => `<path d="M${startX} ${yCoordinate}H${endX}M${startX} ${yCoordinate - 4}v8M${endX} ${yCoordinate - 4}v8" stroke="${color}" stroke-width="1.3"/><text x="${(startX + endX) / 2}" y="${yCoordinate - 6}" fill="${color}" font-size="15" text-anchor="middle">${label}</text>`;
  const verticalDimension = (xCoordinate: number, startY: number, endY: number, label: string) => `<path d="M${xCoordinate} ${startY}V${endY}M${xCoordinate - 4} ${startY}h8M${xCoordinate - 4} ${endY}h8" stroke="#FFFFFF" stroke-width="1.2"/><text x="${xCoordinate + 6}" y="${(startY + endY) / 2 + 4}" fill="#FFFFFF" font-size="15">${label}</text>`;
  const tracePixelWidth = widthM * pixelsPerMeter, gapPixelWidth = edgeGapM * pixelsPerMeter;
  const traceCenters = (_yCoordinate: number) => isDifferentialPair(structureKind) ? [centerX - (gapPixelWidth + tracePixelWidth) / 2, centerX + (gapPixelWidth + tracePixelWidth) / 2] : [centerX];
  if (structureKind === 'strip' || structureKind === 'dstrip') {
    const topPlaneY = topY, traceY = topPlaneY + planePixelHeight + dielectricPixelHeight, bottomPlaneY = traceY + copperPixelHeight + dielectricPixelHeight;
    svg += `<rect x="${leftX}" y="${topPlaneY + planePixelHeight}" width="${rightX - leftX}" height="${bottomPlaneY - topPlaneY - planePixelHeight}" fill="#1F2A1A"/>` + drawPlane(topPlaneY) + drawPlane(bottomPlaneY);
    for (const traceCenterX of traceCenters(traceY)) svg += drawCopper(traceCenterX, traceY, tracePixelWidth);
    svg += verticalDimension(rightX - 6, topPlaneY + planePixelHeight, traceY, `h ${formatNumber(dielectricHeightM * 1e3, 3)}`);
    svg += verticalDimension(rightX - 6, traceY + copperPixelHeight, bottomPlaneY, `h ${formatNumber(dielectricHeightM * 1e3, 3)}`);
    svg += `<text x="${leftX + 6}" y="${traceY + copperPixelHeight / 2 + 4}" fill="#6E6E6E" font-size="15">εr ${formatNumber(relativePermittivityEr, 3)}</text>`;
    svg += horizontalDimension(traceCenters(traceY)[0] - tracePixelWidth / 2, traceCenters(traceY)[0] + tracePixelWidth / 2, topPlaneY - 12, `w ${formatNumber(widthM * 1e3, 3)} mm`);
    if (isDifferentialPair(structureKind)) svg += horizontalDimension(traceCenters(traceY)[0] + tracePixelWidth / 2, traceCenters(traceY)[1] - tracePixelWidth / 2, bottomPlaneY + 22, `s ${formatNumber(edgeGapM * 1e3, 3)}`, secondaryDimensionColor);
    svg += `<text x="${centerX}" y="${bottomPlaneY + 44}" fill="${dimensionColor}" font-size="17" font-weight="600" text-anchor="middle">${isDifferentialPair(structureKind) ? 'Zdiff' : 'Z0'} ${formatNumber(mainImpedanceOhm, 3)} Ω</text>`;
  } else {
    const planeY = topY + 20 + (structureKind === 'emb' ? coverHeightM * pixelsPerMeter : 0) + copperPixelHeight + dielectricPixelHeight;
    const traceY = planeY - dielectricPixelHeight - copperPixelHeight;
    const dielectricTopY = structureKind === 'emb' ? traceY - coverHeightM * pixelsPerMeter : traceY;
    svg += `<rect x="${leftX}" y="${dielectricTopY}" width="${rightX - leftX}" height="${planeY - dielectricTopY}" fill="#1F2A1A"/>` + drawPlane(planeY);
    for (const traceCenterX of traceCenters(traceY)) svg += drawCopper(traceCenterX, traceY, tracePixelWidth);
    svg += verticalDimension(rightX - 6, traceY + copperPixelHeight, planeY, `h ${formatNumber(dielectricHeightM * 1e3, 3)}`);
    if (structureKind === 'emb') svg += verticalDimension(rightX - 6, dielectricTopY, traceY, `h2 ${formatNumber(coverHeightM * 1e3, 3)}`);
    svg += `<text x="${leftX + 6}" y="${planeY - dielectricPixelHeight / 2 + 4}" fill="#6E6E6E" font-size="15">εr ${formatNumber(relativePermittivityEr, 3)}</text>`;
    svg += horizontalDimension(traceCenters(traceY)[0] - tracePixelWidth / 2, traceCenters(traceY)[0] + tracePixelWidth / 2, dielectricTopY - 14, `w ${formatNumber(widthM * 1e3, 3)} mm`);
    if (isDifferentialPair(structureKind)) svg += horizontalDimension(traceCenters(traceY)[0] + tracePixelWidth / 2, traceCenters(traceY)[1] - tracePixelWidth / 2, planeY + 26, `s ${formatNumber(edgeGapM * 1e3, 3)}`, secondaryDimensionColor);
    svg += `<text x="${centerX}" y="${planeY + 50}" fill="${dimensionColor}" font-size="17" font-weight="600" text-anchor="middle">${isDifferentialPair(structureKind) ? 'Zdiff' : 'Z0'} ${formatNumber(mainImpedanceOhm, 3)} Ω</text>`;
  }
  return svg;
}

/* ------------------------------------------------------------ actions */

function lineDelayForState(solved: Solved, state: CalcState) { return solved.extra.tpd * state.v.len; }
/** impedance of the placed line: Z0, or the odd mode (Zdiff / 2) of a pair */
const placedLineImpedance = (solved: Solved) => isDifferentialPair(solved.extra.kind) ? solved.extra.zd / 2 : solved.extra.z0;

/** source (Rs = Z0), ideal line, matched load, probes: delay and level show at once */
function testCircuit(state: CalcState, solved: Solved, placementOrigin: [number, number]): EditOp[] {
  const [originX, originY] = placementOrigin;
  const characteristicImpedanceOhm = placedLineImpedance(solved), lineDelayS = lineDelayForState(solved, state);
  const addResistor = (id: string, startPin: [number, number], endPin: [number, number], partParameters: any): EditOp => ({ op: 'add', part: { type: 'res', id, pins: [startPin, endPin] as any, p: partParameters } });
  return [
    { op: 'add', part: { type: 'vpulse', id: 'V1', pins: [[originX, originY + 2], [originX, originY + 6]] as any, p: { v1: 0, v2: 1, rise: lineDelayS / 10, fall: lineDelayS / 10, width: 20 * lineDelayS, period: 50 * lineDelayS } } },
    addResistor('RS', [originX + 4, originY + 2], [originX + 8, originY + 2], { r: characteristicImpedanceOhm }),
    { op: 'add', part: { type: 'tline', id: 'TL1', variant: 'ideal', pins: [[originX + 8, originY + 2], [originX + 8, originY + 4], [originX + 14, originY + 2], [originX + 14, originY + 4]] as any, p: { z0: characteristicImpedanceOhm, td: lineDelayS } } },
    addResistor('RL', [originX + 18, originY + 2], [originX + 18, originY + 6], { r: characteristicImpedanceOhm }),
    { op: 'wire', a: [originX, originY + 2], b: [originX + 4, originY + 2] },
    { op: 'wire', a: [originX + 14, originY + 2], b: [originX + 18, originY + 2] },
    { op: 'wire', a: [originX, originY + 6], b: [originX, originY + 8] },
    { op: 'wire', a: [originX, originY + 8], b: [originX + 8, originY + 8] },
    { op: 'wire', a: [originX + 8, originY + 4], b: [originX + 8, originY + 8] },
    { op: 'wire', a: [originX + 8, originY + 8], b: [originX + 14, originY + 8] },
    { op: 'wire', a: [originX + 14, originY + 4], b: [originX + 14, originY + 8] },
    { op: 'wire', a: [originX + 14, originY + 8], b: [originX + 18, originY + 8] },
    { op: 'wire', a: [originX + 18, originY + 6], b: [originX + 18, originY + 8] },
    { op: 'add', part: { type: 'gnd', id: 'GND1', pins: [[originX + 8, originY + 8]] as any } },
    { op: 'label', name: 'IN', at: [originX + 8, originY + 2] },
    { op: 'label', name: 'OUT', at: [originX + 14, originY + 2] },
    { op: 'probe', probe: { label: 'V in', kind: 'v', at: [originX + 8, originY + 2] } as any },
    { op: 'probe', probe: { label: 'V out', kind: 'v', at: [originX + 14, originY + 2] } as any },
  ];
}

const def: CalcDef = {
  id: 'impedance',
  title: 'Trace impedance',
  group: 'PCB',
  icon: '<path d="M3 24h24"/><path d="M3 9h24" stroke-dasharray="2 2"/><rect x="11" y="13" width="8" height="3"/><path d="M15 16v8"/>',
  blurb: 'Characteristic impedance, effective permittivity and delay of microstrip, buried microstrip, stripline and edge-coupled differential pairs, with the width for a target impedance.',
  keywords: ['impedance', 'microstrip', 'stripline', 'differential', 'z0', 'delay', 'transmission line', 'controlled impedance', 'pcb', 'width', 'tline', 'hammerstad'],
  choices: [
    { key: 'type', label: 'Structure', value: 'micro', options: [
      { value: 'micro', label: 'Microstrip' }, { value: 'emb', label: 'Buried microstrip' }, { value: 'strip', label: 'Stripline' },
      { value: 'dmicro', label: 'Diff microstrip' }, { value: 'dstrip', label: 'Diff stripline' }],
      // a pair is usually routed for 90 or 100 Ω differential, a single trace for 50 Ω
      defaults: choiceValues => ({ zt: choiceValues.type === 'dmicro' || choiceValues.type === 'dstrip' ? 100 : 50 }) },
  ],
  fields: [
    { key: 'w', label: 'Trace width', unit: 'm', units: [['mm', 1e-3], ['mil', METERS_PER_MIL]], value: 0.35e-3, solvable: true, min: 2e-5, max: 0.05 },
    { key: 'h', label: 'Dielectric height (to the plane)', unit: 'm', units: [['mm', 1e-3], ['mil', METERS_PER_MIL]], value: 0.2e-3, min: 2e-5, max: 0.02, note: 'Stripline: from the trace to each plane' },
    { key: 't', label: 'Copper thickness', unit: 'm', units: [['µm', 1e-6], ['mil', METERS_PER_MIL], ['oz', 35e-6]], value: 35e-6, min: 0, max: 2e-4 },
    { key: 'er', label: 'Dielectric εr', unit: '', value: 4.3, min: 1, max: 30 },
    { key: 's', label: 'Spacing between the pair (edge to edge)', unit: 'm', units: [['mm', 1e-3], ['mil', METERS_PER_MIL]], value: 0.2e-3, min: 2e-5, max: 0.02, when: state => isDifferentialPair(structureKindOf(state)) },
    { key: 'h2', label: 'Cover above the trace', unit: 'm', units: [['mm', 1e-3], ['mil', METERS_PER_MIL]], value: 0.2e-3, min: 0, max: 0.02, when: state => structureKindOf(state) === 'emb' },
    { key: 'zt', label: 'Target impedance', unit: 'Ω', value: 50, min: 5, max: 300, note: 'The differential impedance for pairs, 90 or 100 Ω usually' },
    { key: 'len', label: 'Line length', unit: 'm', units: [['mm', 1e-3], ['in', METERS_PER_INCH], ['cm', 1e-2]], value: 0.1, min: 1e-4, max: 5 },
  ],
  solve: solveImpedance,
  formulas: state => {
    const structureKind = structureKindOf(state);
    if (structureKind === 'strip' || structureKind === 'dstrip') return { title: 'Stripline (Cohn, Wheeler)', items: [
      { lhs: 'Z0', num: '94.15 / √εr', den: 'w / (b (1 − t/b)) + Cf' },
      { text: 'w / (b − t) under 0.35: Z0 = 60 / √εr · ln(4 b / (π d)), d the round wire equivalent' },
      ...(structureKind === 'dstrip' ? [{ lhs: 'Zdiff', num: '2 Zodd (Cohn coupled stripline)' } as const] : []),
      { text: 'b = 2 h + t, delay = √εr / c' },
    ] };
    return { title: structureKind === 'emb' ? 'Buried microstrip (Hammerstad-Jensen, cover)' : 'Microstrip (Hammerstad-Jensen)', items: [
      { lhs: 'Z0', num: '60 ln(F / u + √(1 + (2 / u)²))', den: '√εeff' },
      { lhs: 'εeff', num: '(εr + 1) / 2 + (εr − 1) / 2 · (1 + 10 / u)^(−a b)' },
      { text: 'u = w / h, the copper thickness widens u a little (Δu). F is a fit in u' },
      ...(structureKind === 'emb' ? [{ text: 'cover: εeff goes to εr as 1 − e^(−1.55 h2 / h) (IPC-2141 form)' } as const] : []),
      ...(structureKind === 'dmicro' ? [{ lhs: 'Zdiff', num: '2 Zodd (Kirschning-Jansen coupled microstrip)' } as const] : []),
      { text: 'delay = √εeff / c' },
    ] };
  },
  visuals: (state, solved): Visual[] => {
    const structureKind = structureKindOf(state), mainImpedanceOhm = isDifferentialPair(structureKind) ? solved.extra.zd : solved.extra.z0;
    const widthSweepRows = [0.5, 0.75, 1, 1.25, 1.5, 2].map(widthFactor => {
      const line = lineElectrics(state, solved.v.w * widthFactor);
      return [`${formatNumber(solved.v.w * widthFactor * 1e3, 3)} mm (${formatNumber(solved.v.w * widthFactor / METERS_PER_MIL, 3)} mil)`, `${formatNumber(isDifferentialPair(structureKind) ? line.zd : line.z0, 3)} Ω`, formatNumber(line.eeff, 3)];
    });
    return [
      { kind: 'svg', title: 'Cross section', svg: crossSectionSvg(structureKind, solved.v.w, solved.v.h, solved.v.t, solved.v.s, solved.v.h2, solved.v.er, mainImpedanceOhm), w: 400, h: 240 },
      { kind: 'table', title: trf('{z} against trace width', { z: isDifferentialPair(structureKind) ? 'Zdiff' : 'Z0' }), head: ['Width', isDifferentialPair(structureKind) ? 'Zdiff' : 'Z0', 'εeff'], rows: widthSweepRows, highlight: 2 },
    ];
  },
  actions: [
    {
      id: 'place-line', label: 'Place line test and run', primary: true,
      ops: (state, solved, context) => testCircuit(state, solved, context.placeAt),
      open: { view: 'split', live: true, note: 'A pulse through the line, source and load matched to Z0: V out follows V in after the delay.' },
    },
    {
      id: 'series-line', label: 'Put the line in series with the selected wire',
      when: (_state, context) => { const wire = pickWire(context); return !!wire && wire[1] === wire[3] && Math.abs(wire[2] - wire[0]) >= 6; },
      ops: (state, solved, context) => {
        const [startX, wireY, endX] = pickWire(context)!;
        const lowerX = Math.min(startX, endX), upperX = Math.max(startX, endX);
        const lineStartX = Math.round((lowerX + upperX) / 2) - 3, lineEndX = lineStartX + 6;
        const lineDelayS = lineDelayForState(solved, state);
        return [
          { op: 'add', part: { type: 'tline', id: 'TL1', variant: 'ideal', pins: [[lineStartX, wireY], [lineStartX, wireY + 2], [lineEndX, wireY], [lineEndX, wireY + 2]] as any, p: { z0: placedLineImpedance(solved), td: lineDelayS } } },
          { op: 'wire', a: [lineStartX, wireY + 2], b: [lineStartX, wireY + 4] }, { op: 'wire', a: [lineEndX, wireY + 2], b: [lineEndX, wireY + 4] },
          { op: 'wire', a: [lineStartX, wireY + 4], b: [lineStartX + 3, wireY + 4] }, { op: 'wire', a: [lineStartX + 3, wireY + 4], b: [lineEndX, wireY + 4] },
          { op: 'add', part: { type: 'gnd', id: 'GND_TL', pins: [[lineStartX + 3, wireY + 4]] as any } },
        ] as EditOp[];
      },
      open: { view: 'split', live: true },
    },
    {
      id: 'apply-line', label: 'Apply Z0 and delay to the selected line',
      when: (_state, context) => context.selection.some(selectedElement => selectedElement.type === 'tline'),
      ops: (state, solved, context) => context.selection.filter(selectedElement => selectedElement.type === 'tline').flatMap(selectedElement => [
        { op: 'set', id: selectedElement.id, key: 'variant', value: 'ideal' }, { op: 'set', id: selectedElement.id, key: 'z0', value: placedLineImpedance(solved) }, { op: 'set', id: selectedElement.id, key: 'td', value: lineDelayForState(solved, state) },
      ] as EditOp[]),
      open: { view: 'split', live: true },
    },
  ],
  solveDefault: 'w',
  advanced: {
    load: () => import('../adv/impedance/view'),
    defaults: zDefaults,
    links: [['w', 'w'], ['h', 'h'], ['t', 't'], ['er', 'er'], ['s', 's'], ['h2', 'h2'], ['zt', 'zt'], ['len', 'len']].map(([simpleKey, advancedPath]) => ({ simple: simpleKey, adv: advancedPath })),
    choiceLinks: [{ simple: 'type', adv: 'type' }],
  },
  related: ['trace', 'via', 'wire'],
  source: 'Microstrip: E. Hammerstad and O. Jensen, "Accurate models for microstrip computer-aided design", IEEE MTT-S 1980, with the thickness correction, as in Brian Wadell, Transmission Line Design Handbook (1991), 3.2. Stripline: Cohn (1955) thick strip formula and Wheeler (1978) round wire form, Wadell chapter 4. Buried microstrip: the cover blend uses the exp(-1.55 h2 / h) form of IPC-2141 (Controlled Impedance Circuit Boards and High Speed Logic Design). Differential: Kirschning and Jansen (IEEE MTT-32, 1984) coupled microstrip and Cohn (1955) coupled stripline, as in the engine tline_diff part. The line test places the ideal tline part with the Z0 and delay found here.',
};
register(def);
export default def;
