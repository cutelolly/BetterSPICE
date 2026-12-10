// Op-amp gain: inverting, non-inverting, difference and summing (two inputs) stages with resistor pairs from the
// standard series and the closed-loop bandwidth from the gain-bandwidth product. Textbook ideal-op-amp gain
// (Horowitz and Hill, Art of Electronics, ch. 4) with the single-pole model of a compensated op-amp:
//   Aol(f) = A0 / (1 + j f A0 / GBW)  ->  H(f) = G / (1 + NG / Aol(f)),  fc = GBW / NG
// NG is the noise gain 1 / beta, the factor the feedback network gives the op-amp's own error.
import { register, type CalcDef, type CalcOpen, type CalcState, type Solved, type Visual, type CalcContext } from '../types';
import { placePins, defaultVariant } from '../../editor/symbols/catalog';
import type { Op } from '../../editor/docops';
import { defaults as advDefaults } from '../adv/opamp/defaults';
import { tr, trf } from '@/i18n/tr';

type Pt = [number, number];
const E12_SERIES = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
const E24_SERIES = [1.0, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 2.0, 2.2, 2.4, 2.7, 3.0, 3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1];
const E96_SERIES = '1.00 1.02 1.05 1.07 1.10 1.13 1.15 1.18 1.21 1.24 1.27 1.30 1.33 1.37 1.40 1.43 1.47 1.50 1.54 1.58 1.62 1.65 1.69 1.74 1.78 1.82 1.87 1.91 1.96 2.00 2.05 2.10 2.15 2.21 2.26 2.32 2.37 2.43 2.49 2.55 2.61 2.67 2.74 2.80 2.87 2.94 3.01 3.09 3.16 3.24 3.32 3.40 3.48 3.57 3.65 3.74 3.83 3.92 4.02 4.12 4.22 4.32 4.42 4.53 4.64 4.75 4.87 4.99 5.11 5.23 5.36 5.49 5.62 5.76 5.90 6.04 6.19 6.34 6.49 6.65 6.81 6.98 7.15 7.32 7.50 7.68 7.87 8.06 8.25 8.45 8.66 8.87 9.09 9.31 9.53 9.76'.split(' ').map(Number);
const RESISTOR_SERIES: Record<string, number[]> = { E12: E12_SERIES, E24: E24_SERIES, E96: E96_SERIES };
/** every standard value of a series from `lo` to `hi` ohms */
function standardValuesInRange(resistorSeries: string, minimumResistance: number, maximumResistance: number): number[] {
  const seriesValues = RESISTOR_SERIES[resistorSeries] ?? E24_SERIES, standardValues: number[] = [];
  for (let decade = Math.floor(Math.log10(minimumResistance)) - 1; decade <= Math.ceil(Math.log10(maximumResistance)); decade++) for (const standardCoefficient of seriesValues) { const candidateResistance = +(standardCoefficient * Math.pow(10, decade)).toPrecision(6); if (candidateResistance >= minimumResistance * (1 - 1e-9) && candidateResistance <= maximumResistance * (1 + 1e-9)) standardValues.push(candidateResistance); }
  return standardValues;
}
const nearestValueInList = (targetValue: number, allowedValues: number[]) => allowedValues.reduce((bestValue, candidateValue) => Math.abs(Math.log(candidateValue / targetValue)) < Math.abs(Math.log(bestValue / targetValue)) ? candidateValue : bestValue, allowedValues[0]);
const PREFIX: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u'], [1e-9, 'n'], [1e-12, 'p']];
function formatValue(value: number, unit = ''): string {
  if (!isFinite(value)) return '-';
  if (value === 0) return '0 ' + unit;
  const absoluteValue = Math.abs(value);
  const [scale, prefix] = PREFIX.find(([threshold]) => absoluteValue >= threshold * 0.9995) ?? PREFIX[PREFIX.length - 1];
  return `${+(value / scale).toPrecision(3)} ${prefix}${unit}`;
}
const parallelResistance = (resistance1: number, resistance2: number) => resistance1 * resistance2 / (resistance1 + resistance2);

/** The ideal gain of the stage from its main input (the one that carries the signal in the placed circuit). */
export function idealStageGain(stageMode: string, inputResistanceR1: number, feedbackResistanceRf: number): number {
  return stageMode === 'noninverting' ? 1 + feedbackResistanceRf / inputResistanceR1 : stageMode === 'difference' ? feedbackResistanceRf / inputResistanceR1 : -feedbackResistanceRf / inputResistanceR1;
}
/** @deprecated Use idealStageGain. */
export const idealGain = idealStageGain;
/** The noise gain 1 / beta that sets the bandwidth. */
export function stageNoiseGain(stageMode: string, inputResistanceR1: number, feedbackResistanceRf: number, secondInputResistanceR2 = inputResistanceR1): number {
  return stageMode === 'summing' ? 1 + feedbackResistanceRf / parallelResistance(inputResistanceR1, secondInputResistanceR2) : 1 + feedbackResistanceRf / inputResistanceR1;
}
/** @deprecated Use stageNoiseGain. */
export const noiseGain = stageNoiseGain;
/** Closed loop transfer with a single-pole op-amp (complex). */
export function closedLoopTransfer(stageGain: number, stageNoiseGain: number, openLoopDcGain: number, gainBandwidthProduct: number, frequency: number): [number, number] {
  // H = g / (1 + ng/a0 + j f ng / gbw)
  const realDenominator = 1 + stageNoiseGain / openLoopDcGain, imaginaryDenominator = frequency * stageNoiseGain / gainBandwidthProduct, denominatorMagnitudeSquared = realDenominator * realDenominator + imaginaryDenominator * imaginaryDenominator;
  return [stageGain * realDenominator / denominatorMagnitudeSquared, -stageGain * imaginaryDenominator / denominatorMagnitudeSquared];
}
/** @deprecated Use closedLoopTransfer. */
export const closedLoop = closedLoopTransfer;
/** resistor pairs R1 and Rf from a series whose gain is nearest the target, 1 kΩ to 100 kΩ */
export function nearestGainPairs(targetGain: number, stageMode: string, resistorSeries: string, maximumPairs = 6, preferredInputResistance = 10e3) {
  const standardResistances = standardValuesInRange(resistorSeries, 1e3, 1e5), desiredGainRatio = stageMode === 'noninverting' ? targetGain - 1 : targetGain;
  const pairs: { r1: number; rf: number; gain: number; err: number }[] = [];
  if (desiredGainRatio <= 0) return pairs;
  for (const inputResistanceR1 of standardResistances) {
    const feedbackResistanceRf = nearestValueInList(desiredGainRatio * inputResistanceR1, standardResistances);
    const pairGain = stageMode === 'noninverting' ? 1 + feedbackResistanceRf / inputResistanceR1 : feedbackResistanceRf / inputResistanceR1;
    pairs.push({ r1: inputResistanceR1, rf: feedbackResistanceRf, gain: pairGain, err: (pairGain / targetGain - 1) * 100 });
  }
  // equal errors: the pair whose R1 is nearest the one the user has in mind (default 10 kΩ), spread over the decades
  pairs.sort((firstPair, secondPair) => Math.abs(Math.abs(firstPair.err) - Math.abs(secondPair.err)) > 1e-6 ? Math.abs(firstPair.err) - Math.abs(secondPair.err) : Math.abs(Math.log(firstPair.r1 / preferredInputResistance)) - Math.abs(Math.log(secondPair.r1 / preferredInputResistance)));
  const seenPairKeys = new Set<string>();
  return pairs.filter(pair => { const pairKey = pair.r1 + '/' + pair.rf; if (seenPairKeys.has(pairKey)) return false; seenPairKeys.add(pairKey); return true; }).slice(0, maximumPairs);
}
/** @deprecated Use nearestGainPairs. */
export const bestPairs = nearestGainPairs;

function solve(state: CalcState): Solved {
  const stageMode = state.c.tab || 'inverting', resistorSeries = state.c.series || 'E24';
  const inputValues: Record<string, number> = { ...state.v };
  const warnings: string[] = [];
  const inputResistanceR1 = state.v.r1, secondInputResistanceR2 = stageMode === 'summing' ? state.v.r2 : inputResistanceR1;
  let resistorPairs: ReturnType<typeof nearestGainPairs> = [];
  if (state.solve === 'rf') {
    const desiredGain = stageMode === 'noninverting' ? state.v.gain - 1 : state.v.gain;
    if (desiredGain <= 0) { warnings.push('A non-inverting stage cannot have a gain under 1.'); inputValues.rf = inputResistanceR1; }
    else inputValues.rf = desiredGain * inputResistanceR1;
    resistorPairs = nearestGainPairs(state.v.gain, stageMode, resistorSeries, 6, inputResistanceR1);
  }
  const feedbackResistanceRf = inputValues.rf;
  const stageGain = idealStageGain(stageMode, inputResistanceR1, feedbackResistanceRf);
  const noiseGain = stageNoiseGain(stageMode, inputResistanceR1, feedbackResistanceRf, secondInputResistanceR2);
  const gainBandwidthProduct = state.v.gbw, openLoopDcGain = state.v.a0;
  const cutoffFrequency = gainBandwidthProduct / noiseGain;
  const gainErrorPercent = noiseGain / openLoopDcGain * 100;
  let standardFeedbackResistance = feedbackResistanceRf;
  if (state.solve === 'rf') {
    standardFeedbackResistance = nearestValueInList(feedbackResistanceRf, standardValuesInRange(resistorSeries, 1, 1e8));
    inputValues.gain = Math.abs(stageGain);
  } else inputValues.gain = Math.abs(stageGain);
  const standardStageGain = idealStageGain(stageMode, inputResistanceR1, standardFeedbackResistance);
  const inputImpedance = stageMode === 'inverting' ? inputResistanceR1 : stageMode === 'summing' ? inputResistanceR1 : stageMode === 'difference' ? 2 * inputResistanceR1 : Infinity;
  if (Math.min(inputResistanceR1, feedbackResistanceRf) < 1e3) warnings.push('A resistor under 1 kΩ loads the output hard. Scale both resistors up by the same factor.');
  if (Math.max(inputResistanceR1, feedbackResistanceRf) > 1e6) warnings.push('A resistor over 1 MΩ adds noise and makes the input bias current matter. Scale both down.');
  if (cutoffFrequency < 20e3) warnings.push(trf('The bandwidth is {fc}. A signal near it loses gain and shifts in phase. Use an op-amp with more gain-bandwidth.', { fc: formatValue(cutoffFrequency, 'Hz') }));
  if (gainErrorPercent > 1) warnings.push(trf('The finite open-loop gain costs {err} % of the gain. Use an op-amp with more DC gain or a lower stage gain.', { err: +gainErrorPercent.toPrecision(2) }));
  if (stageMode === 'summing' && Math.abs(inputResistanceR1 - secondInputResistanceR2) / inputResistanceR1 > 0.5) warnings.push(trf('R1 and R2 differ by {pct} %. Input 1 is weighted {w1} V/V and input 2 {w2} V/V. Use equal resistors for an equal sum.', { pct: Math.round(Math.abs(secondInputResistanceR2 / inputResistanceR1 - 1) * 100), w1: +(-feedbackResistanceRf / inputResistanceR1).toPrecision(3), w2: +(-feedbackResistanceRf / secondInputResistanceR2).toPrecision(3) }));
  const outputs: Solved['outputs'] = [
    { label: 'Gain', value: stageGain, unit: 'V/V', accent: true },
    { label: 'Gain in dB', value: 20 * Math.log10(Math.abs(stageGain)), unit: 'dB' },
    ...(state.solve === 'rf' ? [{ label: 'Rf exact', value: feedbackResistanceRf, unit: 'Ω' }, { label: trf('Rf nearest {series}', { series: resistorSeries }), value: standardFeedbackResistance, unit: 'Ω', text: trf('{r} gives {g} V/V', { r: formatValue(standardFeedbackResistance, 'Ω'), g: +Math.abs(standardStageGain).toPrecision(4) }) }] : []),
    { label: 'Noise gain', value: noiseGain, unit: 'V/V' },
    { label: 'Bandwidth (-3 dB)', value: cutoffFrequency, unit: 'Hz' },
    { label: 'Input impedance', value: inputImpedance, unit: 'Ω', text: isFinite(inputImpedance) ? formatValue(inputImpedance, 'Ω') : 'the op-amp input, very high' },
    { label: 'DC gain error', value: gainErrorPercent, unit: '%' },
  ];
  if (stageMode === 'summing') outputs.splice(2, 0, { label: 'Gain from input 2', value: -feedbackResistanceRf / secondInputResistanceR2, unit: 'V/V' });
  return { v: inputValues, outputs, warnings, extra: { mode: stageMode, g: stageGain, ng: noiseGain, fc: cutoffFrequency, r1: inputResistanceR1, r2: secondInputResistanceR2, rf: feedbackResistanceRf, rfStd: standardFeedbackResistance, gbw: gainBandwidthProduct, a0: openLoopDcGain, pairs: resistorPairs, series: resistorSeries, zin: inputImpedance } };
}

function visuals(_state: CalcState, solved: Solved): Visual[] {
  const { g: stageGain, ng: noiseGain, fc: cutoffFrequency, gbw: gainBandwidthProduct, a0: openLoopDcGain, pairs: resistorPairs, mode: stageMode } = solved.extra;
  const visuals: Visual[] = [{
    kind: 'bode', title: 'Closed-loop response', fStart: Math.max(cutoffFrequency / 1e4, 0.1), fStop: Math.max(gainBandwidthProduct * 5, cutoffFrequency * 100),
    h: frequency => closedLoopTransfer(stageGain, noiseGain, openLoopDcGain, gainBandwidthProduct, frequency),
    markers: [{ f: cutoffFrequency, label: `-3 dB ${formatValue(cutoffFrequency, 'Hz')}` }, { f: gainBandwidthProduct, label: `GBW ${formatValue(gainBandwidthProduct, 'Hz')}` }], minDb: -20 + 20 * Math.log10(Math.abs(stageGain)) - 40,
  }];
  if (resistorPairs.length) visuals.push({ kind: 'table', title: `Closest ${solved.extra.series} pairs`, head: ['R1', 'Rf', 'Gain', 'Error'], rows: resistorPairs.map((pair: any) => [formatValue(pair.r1, 'Ω'), formatValue(pair.rf, 'Ω'), `${+pair.gain.toPrecision(4)}`, `${pair.err >= 0 ? '+' : ''}${+pair.err.toFixed(2)} %`]), highlight: 0 });
  else visuals.push({ kind: 'schematic', title: 'Stage', svg: stageSvg(stageMode, solved.extra), w: 300, h: 150 });
  return visuals;
}
function stageSvg(stageMode: string, stageResult: any): string {
  const textElement = (advancedFieldValue: number, yCoordinate: number, text: string, colour = '#888', anchor = 'middle') => `<text x="${advancedFieldValue}" y="${yCoordinate}" fill="${colour}" font-size="11" font-family="monospace" text-anchor="${anchor}">${text}</text>`;
  let state = `<g fill="none" stroke="#888" stroke-width="2" stroke-linecap="square"><path d="M150 50v50l50-25z" stroke="#FF6B00"/><path d="M156 62h8M156 88h8M160 84v8" stroke="#888"/>`;
  state += `<path d="M200 75h40M225 75V25H110V62h40M40 62h20M100 62h10"/><rect x="60" y="54" width="40" height="16" stroke="#3B82F6"/><rect x="130" y="17" width="40" height="16" stroke="#3B82F6"/>`;
  state += `<path d="M150 88h-30v18M110 106h20" /></g>`;
  state += textElement(80, 48, 'R1', '#3B82F6') + textElement(150, 12, 'Rf', '#3B82F6') + textElement(80, 83, formatValue(stageResult.r1, 'Ω')) + textElement(150, 46, formatValue(stageResult.rf, 'Ω')) + textElement(240, 100, `${+stageResult.g.toPrecision(3)} V/V`, '#FF6B00', 'end');
  void stageMode; return state;
}

/* ---------- placing the circuit ---------- */
const placePartPins = (partType: string, position: Pt, rotation = 0, partParameters?: Record<string, any>, variant?: string) => placePins(partType, variant ?? defaultVariant(partType), position, { r: rotation, m: false }, partParameters) as Pt[];
const shiftPoint = (point: Pt, deltaX: number, deltaY: number): Pt => [point[0] + deltaX, point[1] + deltaY];

/** The rails: 15 V by default, never under what the stage needs (output swing plus one volt) */
const supplyRailVoltage = (state: CalcState) => Math.max(state.v.vs, 3);

function placeOps(state: CalcState, solved: Solved, context: CalcContext): Op[] {
  const stageResult = solved.extra, stageMode: string = stageResult.mode, supplyRail = supplyRailVoltage(state);
  const isSumming = stageMode === 'summing';
  const feedbackY = isSumming ? -15 : -8;
  const centerPoint: Pt = [context.placeAt[0] + 26, context.placeAt[1] + (isSumming ? 19 : 12)];
  const ops: Op[] = [];
  let groundCounter = 0;
  const addPart = (partId: string, partType: string, position: Pt, rotation = 0, partParameters?: Record<string, any>, variant?: string) => ops.push({ op: 'add', part: { id: partId, type: partType, at: position, rot: rotation, p: partParameters, ...(variant ? { variant } : {}) } });
  const addGround = (position: Pt) => addPart(`GND_OA_${++groundCounter}`, 'gnd', position);
  const addWire = (startPoint: Pt, endPoint: Pt) => ops.push({ op: 'wire', a: startPoint, b: endPoint });
  const connectPoints = (...points: Pt[]) => { for (let pointIndex = 0; pointIndex + 1 < points.length; pointIndex++) addWire(points[pointIndex], points[pointIndex + 1]); };
  const pointRelativeToCenter = (deltaX: number, deltaY: number) => shiftPoint(centerPoint, deltaX, deltaY);
  // amplitude of the test sine: a quarter of the rail at the output, at most 0.5 V in
  const gainMagnitude = Math.abs(stageResult.g);
  const sineAmplitude = +Math.min(0.5, supplyRail * 0.25 / gainMagnitude).toPrecision(2);
  const addSineSource = (sourceId: string, position: Pt) => addPart(sourceId, 'vsin', position, 0, { amp: sineAmplitude, freq: 1000 });
  const addZeroDcSource = (sourceId: string, position: Pt) => addPart(sourceId, 'vdc', position, 0, { v: 0 });

  addPart('U_OA', 'opamp', centerPoint, 0, { gbw: stageResult.gbw, gain: stageResult.a0 }, '5pin');
  const [nonInvertingPin, invertingPin, outputPin, positiveSupplyPin, negativeSupplyPin] = placePartPins('opamp', centerPoint, 0, undefined, '5pin');
  // supply flags (an ideal source from the flag's net to ground)
  addWire(positiveSupplyPin, pointRelativeToCenter(0, -4)); ops.push({ op: 'power', net: 'VPOS_OA', at: pointRelativeToCenter(0, -4), v: supplyRail });
  addWire(negativeSupplyPin, pointRelativeToCenter(0, 4)); ops.push({ op: 'power', net: 'VNEG_OA', at: pointRelativeToCenter(0, 4), rot: 2, v: -supplyRail });
  // output, label and load
  addWire(outputPin, pointRelativeToCenter(6, 0)); ops.push({ op: 'label', name: 'OUT', at: pointRelativeToCenter(6, 0) });
  addWire(pointRelativeToCenter(6, 0), pointRelativeToCenter(6, 1)); addPart('R_LOAD_OA', 'res', pointRelativeToCenter(6, 3), 1, { r: 10e3 }); addGround(pointRelativeToCenter(6, 5));
  // feedback over the top
  addPart('RF_OA', 'res', pointRelativeToCenter(0, feedbackY), 0, { r: stageResult.rf });
  connectPoints(pointRelativeToCenter(6, 0), pointRelativeToCenter(6, feedbackY), pointRelativeToCenter(2, feedbackY));
  addWire(pointRelativeToCenter(-2, feedbackY), pointRelativeToCenter(-6, feedbackY));
  const probes: Op[] = [{ op: 'probe', probe: { label: 'V out', kind: 'v', at: pointRelativeToCenter(6, 0) } }];

  if (stageMode === 'inverting') {
    addPart('R1_OA', 'res', pointRelativeToCenter(-12, -3), 0, { r: stageResult.r1 }); addSineSource('V_IN_OA', pointRelativeToCenter(-20, -1)); addGround(pointRelativeToCenter(-20, 1));
    connectPoints(pointRelativeToCenter(-6, feedbackY), pointRelativeToCenter(-6, -3), pointRelativeToCenter(-6, -1)); addWire(invertingPin, pointRelativeToCenter(-6, -1));
    addWire(pointRelativeToCenter(-10, -3), pointRelativeToCenter(-6, -3)); addWire(pointRelativeToCenter(-20, -3), pointRelativeToCenter(-14, -3));
    addWire(nonInvertingPin, pointRelativeToCenter(-5, 1)); addGround(pointRelativeToCenter(-5, 1));
    probes.push({ op: 'probe', probe: { label: 'V in', kind: 'v', at: pointRelativeToCenter(-14, -3) } });
  } else if (stageMode === 'noninverting') {
    addPart('R1_OA', 'res', pointRelativeToCenter(-6, 2), 1, { r: stageResult.r1 }); addGround(pointRelativeToCenter(-6, 4));
    connectPoints(pointRelativeToCenter(-6, feedbackY), pointRelativeToCenter(-6, -1), pointRelativeToCenter(-6, 0)); addWire(invertingPin, pointRelativeToCenter(-6, -1));
    addSineSource('V_IN_OA', pointRelativeToCenter(-20, 11)); addGround(pointRelativeToCenter(-20, 13));
    connectPoints(nonInvertingPin, pointRelativeToCenter(-4, 1), pointRelativeToCenter(-4, 9), pointRelativeToCenter(-20, 9));
    probes.push({ op: 'probe', probe: { label: 'V in', kind: 'v', at: pointRelativeToCenter(-20, 9) } });
  } else if (stageMode === 'difference') {
    // R1 and R3 = R1 at the two inputs, R4 = Rf from the + input to ground. The sine is on the + input.
    addPart('R1_OA', 'res', pointRelativeToCenter(-12, -3), 0, { r: stageResult.r1 });
    addPart('R3_OA', 'res', pointRelativeToCenter(-10, 3), 0, { r: stageResult.r1 });
    addPart('R4_OA', 'res', pointRelativeToCenter(-5, 6), 1, { r: stageResult.rf });
    addZeroDcSource('V_IN1_OA', pointRelativeToCenter(-20, -1)); addGround(pointRelativeToCenter(-20, 1));
    addSineSource('V_IN_OA', pointRelativeToCenter(-16, 6)); addGround(pointRelativeToCenter(-16, 8));
    connectPoints(pointRelativeToCenter(-6, feedbackY), pointRelativeToCenter(-6, -3), pointRelativeToCenter(-6, -1)); addWire(invertingPin, pointRelativeToCenter(-6, -1)); addWire(pointRelativeToCenter(-10, -3), pointRelativeToCenter(-6, -3)); addWire(pointRelativeToCenter(-20, -3), pointRelativeToCenter(-14, -3));
    addWire(nonInvertingPin, pointRelativeToCenter(-5, 1)); addWire(pointRelativeToCenter(-5, 1), pointRelativeToCenter(-5, 3)); addWire(pointRelativeToCenter(-8, 3), pointRelativeToCenter(-5, 3)); addWire(pointRelativeToCenter(-5, 3), pointRelativeToCenter(-5, 4)); addGround(pointRelativeToCenter(-5, 8));
    connectPoints(pointRelativeToCenter(-16, 4), pointRelativeToCenter(-16, 3), pointRelativeToCenter(-12, 3));
    probes.push({ op: 'probe', probe: { label: 'V in', kind: 'v', at: pointRelativeToCenter(-12, 3) } });
  } else {
    // summing: R1 and R2 into the - node, sine on input 1, 0 V on input 2
    addPart('R1_OA', 'res', pointRelativeToCenter(-12, -3), 0, { r: stageResult.r1 });
    addPart('R2_OA', 'res', pointRelativeToCenter(-12, -11), 0, { r: stageResult.r2 });
    addSineSource('V_IN_OA', pointRelativeToCenter(-20, -1)); addGround(pointRelativeToCenter(-20, 1));
    addZeroDcSource('V_IN2_OA', pointRelativeToCenter(-20, -9)); addGround(pointRelativeToCenter(-20, -7));
    connectPoints(pointRelativeToCenter(-6, feedbackY), pointRelativeToCenter(-6, -11), pointRelativeToCenter(-6, -3), pointRelativeToCenter(-6, -1)); addWire(invertingPin, pointRelativeToCenter(-6, -1));
    addWire(pointRelativeToCenter(-10, -3), pointRelativeToCenter(-6, -3)); addWire(pointRelativeToCenter(-20, -3), pointRelativeToCenter(-14, -3));
    addWire(pointRelativeToCenter(-10, -11), pointRelativeToCenter(-6, -11)); addWire(pointRelativeToCenter(-20, -11), pointRelativeToCenter(-14, -11));
    addWire(nonInvertingPin, pointRelativeToCenter(-5, 1)); addGround(pointRelativeToCenter(-5, 1));
    probes.push({ op: 'probe', probe: { label: 'V in', kind: 'v', at: pointRelativeToCenter(-14, -3) } });
  }
  return [...ops, ...probes];
}

const openAcAnalysis = (_state: CalcState, solved: Solved): CalcOpen => {
  const stageResult = solved.extra, gainDecibels = 20 * Math.log10(Math.abs(stageResult.g));
  const lowFrequency = Math.min(10, stageResult.fc / 100);
  return {
    view: 'split', analysis: { kind: 'ac', args: { source: 'V_IN_OA', fStart: lowFrequency, fStop: Math.max(stageResult.gbw * 3, stageResult.fc * 30), ppd: 20 } },
    measurements: [
      { name: 'Gain', kind: 'gain', signal: 'V(OUT)', min: gainDecibels - 0.1, max: gainDecibels + 0.1, args: { at: lowFrequency } },
      { name: 'Bandwidth', kind: 'bw3db', signal: 'V(OUT)', min: stageResult.fc * 0.9, max: stageResult.fc * 1.1 },
    ],
    note: trf('Placed the {mode} stage with a 1 kHz test sine and ran an AC analysis. The gain should read {gain} dB and the -3 dB point {fc}.', { mode: tr(stageResult.mode), gain: +gainDecibels.toFixed(2), fc: formatValue(stageResult.fc, 'Hz') }),
  };
};

/** a Simple value that is still the field's default (NaN: not typed, so it does not override the Advanced default) */
const defaultIfUnchanged = (fieldKey: string, advancedFieldValue: number) => (advancedFieldValue === def.fields.find(field => field.key === fieldKey)?.value ? NaN : advancedFieldValue);
const def: CalcDef = {
  id: 'opamp', title: 'Op-amp gain', group: 'Parts',
  icon: '<path d="M6 4v22l20-11z"/><path d="M9 11h3M9 19h3M10.5 17.5v3"/>',
  blurb: 'Gain, input impedance and closed-loop bandwidth of inverting, non-inverting, difference and summing stages, with resistor pairs for a target gain.',
  keywords: ['op amp', 'opamp', 'operational amplifier', 'gain', 'inverting', 'non-inverting', 'difference', 'summing', 'bandwidth', 'gbw', 'feedback', 'resistor pair'],
  choices: [
    { key: 'tab', label: 'Stage', value: 'inverting', options: [{ value: 'inverting', label: 'Inverting' }, { value: 'noninverting', label: 'Non-inverting' }, { value: 'difference', label: 'Difference' }, { value: 'summing', label: 'Summing' }] },
    { key: 'series', label: 'Resistor series', value: 'E24', options: [{ value: 'E12', label: 'E12' }, { value: 'E24', label: 'E24' }, { value: 'E96', label: 'E96' }], when: state => state.solve === 'rf' },
  ],
  fields: [
    { key: 'gain', label: 'Target gain', unit: 'V/V', value: 10, min: 0.001, max: 1e5, when: state => state.solve === 'rf', note: 'Gain magnitude. Inverting and difference stages give 0 or more, non-inverting 1 or more.' },
    { key: 'r1', label: 'R1', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 10e3, min: 1, note: 'Input resistor. In the non-inverting stage, the resistor to ground.' },
    { key: 'r2', label: 'R2', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 10e3, min: 1, when: state => state.c.tab === 'summing', note: 'Second input resistor.' },
    { key: 'rf', label: 'Rf', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 100e3, min: 1, solvable: true, note: 'Feedback resistor. In the difference stage R4 has the same value.' },
    { key: 'gbw', label: 'Gain-bandwidth product', unit: 'Hz', units: [['kHz', 1e3], ['MHz', 1e6]], value: 1e6, min: 1, from: 'part:gbw', note: 'From the op-amp datasheet or the selected op-amp part.' },
    { key: 'a0', label: 'Open-loop DC gain', unit: 'V/V', value: 1e5, min: 10, from: 'part:gain' },
    { key: 'vs', label: 'Supply, plus and minus', unit: 'V', value: 15, min: 1.5, max: 100, note: 'Sets the rails of the placed circuit.' },
  ],
  solve,
  formulas: state => {
    const stageMode = state.c.tab || 'inverting';
    const items: any[] = stageMode === 'inverting' ? [{ lhs: 'G', num: '−Rf', den: 'R1' }, { lhs: 'Zin', num: 'R1' }]
      : stageMode === 'noninverting' ? [{ lhs: 'G', num: '1 + Rf', den: 'R1' }, { text: 'R1 is the resistor from the inverting input to ground.' }]
        : stageMode === 'difference' ? [{ lhs: 'Vout', num: 'Rf', den: 'R1' }, { text: 'times (V+ − V−), with R3 = R1 and R4 = Rf.' }, { lhs: 'Zin', num: '2 · R1' }]
          : [{ lhs: 'Vout', num: '−Rf · (V1 / R1 + V2 / R2)' }];
    items.push({ lhs: 'NG', num: stageMode === 'summing' ? '1 + Rf / (R1 ∥ R2)' : '1 + Rf / R1' }, { lhs: 'fc', num: 'GBW', den: 'NG' }, { lhs: 'H(f)', num: 'G', den: '1 + NG / Aol(f)' });
    return { title: 'Formulas', items };
  },
  visuals,
  actions: [
    {
      id: 'place', label: 'Place and run AC', primary: true,
      ops: placeOps,
      open: openAcAnalysis,
    },
    {
      id: 'apply', label: 'Apply to the selected resistors',
      when: (_state, context) => context.selection.some(part => part.type === 'res'),
      ops: (_state, solved, context) => {
        const selectedResistors = context.selection.filter(part => part.type === 'res').sort((firstResistor, secondResistor) => firstResistor.id.localeCompare(secondResistor.id));
        const resistanceValues = solved.extra.mode === 'summing' ? [solved.extra.r1, solved.extra.r2, solved.extra.rf] : [solved.extra.r1, solved.extra.rf];
        return selectedResistors.slice(0, resistanceValues.length).map((resistor, resistorIndex) => ({ op: 'set', id: resistor.id, key: 'r', value: resistanceValues[resistorIndex] } as Op));
      },
    },
  ],
  related: ['led', 'timer555', 'thermal'],
  source: 'Ideal op-amp gain equations as in the textbooks (Horowitz and Hill, The Art of Electronics). Bandwidth from the single-pole model of a compensated op-amp: fc = GBW / (1 + Rf / R1).',
  advanced: {
    load: () => import('../adv/opamp/view'),
    defaults: () => advDefaults(),
    // values typed in Simple carry over (an untouched Simple default leaves the Advanced default alone); the summing
    // stage has no Advanced view and leaves the Advanced stage as it is
    links: [
      { simple: 'gain', adv: 'gain', toAdv: advancedFieldValue => defaultIfUnchanged('gain', advancedFieldValue) }, { simple: 'r1', adv: 'r1', toAdv: advancedFieldValue => defaultIfUnchanged('r1', advancedFieldValue) }, { simple: 'rf', adv: 'rf', toAdv: advancedFieldValue => defaultIfUnchanged('rf', advancedFieldValue) },
      { simple: 'gbw', adv: 'gbw', toAdv: advancedFieldValue => defaultIfUnchanged('gbw', advancedFieldValue) },
      { simple: 'a0', adv: 'a0db', toAdv: advancedFieldValue => 20 * Math.log10(defaultIfUnchanged('a0', advancedFieldValue)), toSimple: advancedFieldValue => 10 ** (advancedFieldValue / 20) },
      { simple: 'vs', adv: 'vp', toAdv: advancedFieldValue => defaultIfUnchanged('vs', advancedFieldValue) }, { simple: 'vs', adv: 'vn', toAdv: advancedFieldValue => -defaultIfUnchanged('vs', advancedFieldValue), toSimple: () => NaN },
    ],
    choiceLinks: [{ simple: 'tab', adv: 'mode', map: { inverting: 'inv', noninverting: 'noninv', difference: 'diff' } }, { simple: 'series', adv: 'series', map: { E12: 'E12', E96: 'E96' } }],
  },
};
register(def);
