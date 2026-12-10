// The time function of every independent source, for inspector previews and symbols. Mirrors
// crates/bs-engine/src/devices/sources.rs Wave::from_part (same defaults and clamps), so a preview shows exactly
// what the engines simulate. Function generators delegate to engine/funcgen.ts.
import { funcShape, shapePoints, shapeValue, type FuncShape } from './funcgen';
import { partNum } from './format';

// (text as the engine reads it, Part::num: a file's "1k" was the default here, so the preview was not what is simulated)
const readNumber = (value: unknown, fallback: number) => (typeof value === 'number' && isFinite(value) ? value : typeof value === 'string' ? partNum(value, fallback) : fallback);

export type SourceWave =
  | { kind: 'dc'; v: number; unit: string }
  | { kind: 'shape'; sh: FuncShape; unit: string }
  | { kind: 'pwl'; pts: [number, number][]; unit: string; td: number; r?: number };

/** PWL repeat time `r` when it repeats: a time inside the list, before its last point (else no repeat). */
export function pwlRepeat(points: [number, number][], repeatTime: unknown): number | undefined {
  const repeatSeconds = typeof repeatTime === 'number' ? repeatTime : typeof repeatTime === 'string' && repeatTime.trim() !== '' ? Number(repeatTime) : NaN;
  return isFinite(repeatSeconds) && points.length > 1 && repeatSeconds >= points[0][0] && repeatSeconds < points[points.length - 1][0] ? repeatSeconds : undefined;
}
/** PWL time mapping (bs-engine sources.rs Wave::Pwl): the list starts `td` later; with `r` the section r .. last
 *  point repeats forever after the last point (SPICE PWL r= td=). Returns the time to look up in the list. */
export function pwlLocal(timeSeconds: number, points: [number, number][], delaySeconds = 0, repeatStart?: number): number {
  const localTime = timeSeconds - delaySeconds, lastPointTime = points[points.length - 1][0];
  if (repeatStart === undefined || localTime <= lastPointTime) return localTime;
  // the exact end of every pass is the last point (before the jump back to repeatStart), as at the first end and in ngspice
  const passOffset = (localTime - lastPointTime) % (lastPointTime - repeatStart);
  return passOffset <= 1e-12 * (lastPointTime - repeatStart) ? lastPointTime : repeatStart + passOffset;
}

export const PREVIEW_TYPES = new Set(['vdc', 'battery', 'idc', 'vsin', 'isin', 'vpulse', 'vsquare', 'vpwl', 'vfunc', 'ifunc']);

/** Simple square (vsquare): low / high levels, frequency, duty, start delay, optional rise / fall (default 1 ns edges) inside the period (Rust: same). */
export function squareShape(parameters: Record<string, any> = {}): FuncShape {
  const lowLevel = readNumber(parameters.vlo, 0), highLevel = readNumber(parameters.vhi, 5);
  const period = 1 / Math.max(1e-12, readNumber(parameters.freq, 1e3));
  const dutyCycle = Math.min(1, Math.max(0, readNumber(parameters.duty, 0.5)));
  const defaultEdge = Math.min(1e-9, period * 1e-3);
  // rise / fall are optional: unset they are the 1 ns edge, set they are at most 45 % of the period each
  const edgeSeconds = (value: unknown) => (value === undefined || value === null || value === '' ? defaultEdge : Math.min(period * 0.45, Math.max(1e-12, readNumber(value, defaultEdge))));
  const rise = edgeSeconds(parameters.rise), fall = edgeSeconds(parameters.fall);
  const width = Math.min(Math.max(0, dutyCycle * period - (rise + fall) / 2), Math.max(0, period - rise - fall));
  return { kind: 'pulse', v1: lowLevel, v2: highLevel, delay: Math.max(0, readNumber(parameters.delay, 0)), rise, fall, width, period };
}

/** Open-circuit voltage per cell at state of charge 0, 0.1 … 1 for each chemistry (variant): the table of
 *  crates/bs-engine/src/devices/ext/board.rs `ocv_table` (Li-ion is the default). */
export const BAT_OCV: Record<string, number[]> = {
  liion: [3.0, 3.45, 3.6, 3.68, 3.74, 3.79, 3.84, 3.9, 3.97, 4.07, 4.2],
  lifepo4: [2.5, 3.0, 3.2, 3.25, 3.28, 3.3, 3.31, 3.32, 3.33, 3.35, 3.6],
  nimh: [1.0, 1.15, 1.2, 1.22, 1.24, 1.25, 1.26, 1.28, 1.3, 1.33, 1.4],
  alkaline: [0.9, 1.1, 1.2, 1.25, 1.3, 1.35, 1.4, 1.45, 1.5, 1.55, 1.6],
  coin: [2.0, 2.6, 2.8, 2.85, 2.9, 2.92, 2.95, 2.97, 3.0, 3.05, 3.2],
  leadacid: [1.75, 1.9, 1.95, 1.98, 2.0, 2.03, 2.06, 2.08, 2.1, 2.12, 2.15],
};
/** Battery defaults per chemistry that differ from the generic ones (Rust Battery::build). */
export const batCells = (variant?: string) => (variant === 'lipo_pack' ? 3 : 1);
export const batR = (variant?: string) => (variant === 'coin' ? 15 : 0.05);

/** Open-circuit voltage of a battery as the engines build it: a battery without a chemistry (variant) is a fixed
 *  `v` (default 3.7 V); with one, `v` (when set) pins it, else cells x the chemistry curve at `soc`. */
export function batteryVoc(variant: string | undefined, parameters: Record<string, any> = {}): { v: number; curve: boolean } {
  if (variant === undefined || parameters.v !== undefined && parameters.v !== null && parameters.v !== '') return { v: readNumber(parameters.v, 3.7), curve: false };
  // the part's own open-circuit curve [[soc, volts per cell]] replaces the chemistry table (board.rs Battery `ocv`)
  const ownCurve: [number, number][] = Array.isArray(parameters.ocv) ? parameters.ocv.filter((point: any) => Array.isArray(point) && isFinite(Number(point[0])) && isFinite(Number(point[1]))).map((point: any) => [Number(point[0]), Number(point[1])] as [number, number]).sort((first: [number, number], second: [number, number]) => first[0] - second[0]) : [];
  if (ownCurve.length) {
    const stateOfCharge = Math.min(1, Math.max(0, readNumber(parameters.soc, 0.8)));
    let cellVoltage = ownCurve[0][1];
    if (stateOfCharge >= ownCurve[ownCurve.length - 1][0]) cellVoltage = ownCurve[ownCurve.length - 1][1];
    else if (stateOfCharge > ownCurve[0][0]) { let cellIndex = 1; while (ownCurve[cellIndex][0] < stateOfCharge) cellIndex++; cellVoltage = ownCurve[cellIndex - 1][1] + (stateOfCharge - ownCurve[cellIndex - 1][0]) / (ownCurve[cellIndex][0] - ownCurve[cellIndex - 1][0]) * (ownCurve[cellIndex][1] - ownCurve[cellIndex - 1][1]); }
    return { v: readNumber(parameters.cells, batCells(variant)) * cellVoltage, curve: true };
  }
  const chemistryCurve = BAT_OCV[variant] ?? BAT_OCV.liion;
  const scaledStateOfCharge = Math.min(1, Math.max(0, readNumber(parameters.soc, 0.8))) * 10, curveIndex = Math.min(9, Math.floor(scaledStateOfCharge)), fraction = scaledStateOfCharge - curveIndex;
  return { v: readNumber(parameters.cells, batCells(variant)) * (chemistryCurve[curveIndex] + fraction * (chemistryCurve[curveIndex + 1] - chemistryCurve[curveIndex])), curve: true };
}

/** SPICE EXP / SFFM / AM of a sine source (`wave` key; crates/bs-engine/src/devices/sources.rs Wave::Exp, Sffm, Am) */
export function otherWaveAt(wave: string, parameters: Record<string, any>, timeSeconds: number, isCurrent = false): number {
  if (wave === 'exp') {
    const v1 = readNumber(parameters.v1, 0), v2 = readNumber(parameters.v2, isCurrent ? 1e-3 : 5), td1 = Math.max(0, readNumber(parameters.td1, 0)), tau1 = Math.max(1e-15, readNumber(parameters.tau1, 1e-3));
    const td2 = Math.max(td1, readNumber(parameters.td2, td1 + 1e-3)), tau2 = Math.max(1e-15, readNumber(parameters.tau2, 1e-3));
    if (timeSeconds <= td1) return v1;
    const risingPart = (v2 - v1) * (1 - Math.exp(-(timeSeconds - td1) / tau1));
    return timeSeconds <= td2 ? v1 + risingPart : v1 + risingPart + (v1 - v2) * (1 - Math.exp(-(timeSeconds - td2) / tau2));
  }
  if (wave === 'sffm') {
    return readNumber(parameters.offset, 0) + readNumber(parameters.amp, isCurrent ? 1e-3 : 5) * Math.sin(2 * Math.PI * readNumber(parameters.freq, 1e3) * timeSeconds + readNumber(parameters.mdi, 5) * Math.sin(2 * Math.PI * readNumber(parameters.fs, 100) * timeSeconds));
  }
  const delaySeconds = Math.max(0, readNumber(parameters.delay, 0));
  if (timeSeconds <= delaySeconds) return 0;
  const localTime = timeSeconds - delaySeconds;
  return readNumber(parameters.amp, isCurrent ? 1e-3 : 5) * (readNumber(parameters.oc, 0) + Math.sin(2 * Math.PI * readNumber(parameters.fm, 100) * localTime)) * Math.sin(2 * Math.PI * readNumber(parameters.freq, 1e3) * localTime);
}
function otherWave(wave: string, unit: string, parameters: Record<string, any>): SourceWave {
  const isCurrent = unit === 'A';
  const maxFrequency = Math.max(readNumber(parameters.freq, 1e3), readNumber(wave === 'sffm' ? parameters.fs : parameters.fm, 100));
  const timeSpan = wave === 'exp' ? Math.max(readNumber(parameters.td2, readNumber(parameters.td1, 0) + 1e-3), 0) + 4 * Math.max(readNumber(parameters.tau2, 1e-3), readNumber(parameters.tau1, 1e-3)) : 2 / Math.max(wave === 'sffm' ? readNumber(parameters.fs, 100) : readNumber(parameters.fm, 100), 1e-9);
  const sampleCount = Math.min(4000, Math.max(400, Math.ceil(timeSpan * maxFrequency * 20)));
  const points: [number, number][] = [];
  for (let sampleIndex = 0; sampleIndex <= sampleCount; sampleIndex++) { const timeSeconds = (timeSpan * sampleIndex) / sampleCount; points.push([timeSeconds, otherWaveAt(wave, parameters, timeSeconds, isCurrent)]); }
  return { kind: 'pwl', unit, pts: points, td: 0 };
}

export function sourceWave(type: string, variant: string | undefined, parameters: Record<string, any> = {}): SourceWave | null {
  if ((type === 'vsin' || type === 'isin') && (parameters.wave === 'exp' || parameters.wave === 'sffm' || parameters.wave === 'am')) return otherWave(parameters.wave, type === 'vsin' ? 'V' : 'A', parameters);
  switch (type) {
    case 'vdc': return { kind: 'dc', v: readNumber(parameters.v, 5), unit: 'V' };
    case 'battery': return { kind: 'dc', v: batteryVoc(variant, parameters).v, unit: 'V' };
    case 'idc': return { kind: 'dc', v: readNumber(parameters.i, 1e-3), unit: 'A' };
    case 'vsin': return { kind: 'shape', unit: 'V', sh: { kind: 'sin', amp: readNumber(parameters.amp, 5), freq: readNumber(parameters.freq, 50), offset: readNumber(parameters.offset, 0), phase: readNumber(parameters.phase, 0), delay: Math.max(0, readNumber(parameters.delay, 0)), theta: readNumber(parameters.theta, 0) } };
    case 'isin': return { kind: 'shape', unit: 'A', sh: { kind: 'sin', amp: readNumber(parameters.amp, 1e-3), freq: readNumber(parameters.freq, 50), offset: readNumber(parameters.offset, 0), phase: readNumber(parameters.phase, 0), delay: Math.max(0, readNumber(parameters.delay, 0)), theta: readNumber(parameters.theta, 0) } };
    case 'vpulse': {
      const period = Math.max(1e-15, readNumber(parameters.period, 1e-5));
      return { kind: 'shape', unit: 'V', sh: { kind: 'pulse', v1: readNumber(parameters.v1, 0), v2: readNumber(parameters.v2, 5), delay: Math.max(0, readNumber(parameters.delay, 0)), rise: Math.max(1e-12, readNumber(parameters.rise, 1e-9)), fall: Math.max(1e-12, readNumber(parameters.fall, 1e-9)), width: Math.max(0, readNumber(parameters.width, 5e-6)), period } };
    }
    case 'vsquare': return { kind: 'shape', unit: 'V', sh: squareShape(parameters) };
    case 'vfunc': return { kind: 'shape', unit: 'V', sh: funcShape(parameters, variant) };
    case 'ifunc': return { kind: 'shape', unit: 'A', sh: funcShape(parameters, variant, true) };
    case 'vpwl': {
      const points: [number, number][] = Array.isArray(parameters.points) ? parameters.points.filter((point: any) => Array.isArray(point) && point.length >= 2).map((point: any) => [readNumber(point[0], 0), readNumber(point[1], 0)] as [number, number]) : [];
      const sortedPoints: [number, number][] = points.length ? [...points].sort((first, second) => first[0] - second[0]) : [[0, 0]];
      return { kind: 'pwl', unit: 'V', pts: sortedPoints, td: readNumber(parameters.td, 0), r: pwlRepeat(sortedPoints, parameters.r) };
    }
  }
  return null;
}

/** Points to draw (corners included) and the time span shown. */
export function wavePoints(wave: SourceWave, sampleCount = 400): { pts: [number, number][]; span: number } {
  if (wave.kind === 'dc') return { pts: [[0, wave.v], [1, wave.v]], span: 1 };
  if (wave.kind === 'pwl') {
    // the list shifted by td; a repeating list shows two more passes of its repeated section
    const delaySeconds = wave.td || 0, lastPointTime = wave.pts[wave.pts.length - 1][0];
    const shiftedPoints: [number, number][] = wave.pts.map(point => [point[0] + delaySeconds, point[1]]);
    if (wave.r !== undefined) {
      const repeatedSection = wave.pts.filter(point => point[0] >= wave.r!), repeatPeriod = lastPointTime - wave.r;
      for (let passIndex = 0; passIndex < 2; passIndex++) for (const point of repeatedSection) shiftedPoints.push([delaySeconds + lastPointTime + passIndex * repeatPeriod + (point[0] - wave.r) + (point[0] === wave.r ? 1e-12 * repeatPeriod : 0), point[1]]);
    }
    const endTime = Math.max(shiftedPoints[shiftedPoints.length - 1][0], 0);
    const span = endTime > 0 ? endTime * 1.15 : 1;
    const points: [number, number][] = [];
    if (shiftedPoints[0][0] > 0) points.push([0, shiftedPoints[0][1]]);
    points.push(...shiftedPoints, [span, shiftedPoints[shiftedPoints.length - 1][1]]);
    return { pts: points, span };
  }
  const shape = wave.sh;
  const wavePeriod = shape.kind === 'sin' ? 1 / Math.max(shape.freq, 1e-12) : shape.period;
  // a start delay shows the delay plus two periods
  const startTime = 0, periods = shape.delay > 0 ? 2 + shape.delay / wavePeriod : 2;
  const points = shapePoints(shape, startTime, periods, sampleCount);
  return { pts: points, span: periods * wavePeriod };
}

export { shapeValue };
