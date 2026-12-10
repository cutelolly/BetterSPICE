// Function generator sources (vfunc / ifunc): one waveform definition shared by the JS engine, the inspector's
// preview and the symbol, mirroring crates/bs-engine/src/devices/sources.rs `Wave::func` exactly (same defaults,
// clamps and edge placement), so what the preview draws is what the engines simulate.
import { partNum } from './format';

export type FuncWave = 'square' | 'sine' | 'triangle' | 'sawtooth';
export type FuncLevels = 'from0' | 'centred' | 'custom';
export const FUNC_WAVES: { id: FuncWave; label: string }[] = [
  { id: 'square', label: 'Square' }, { id: 'sine', label: 'Sine' }, { id: 'triangle', label: 'Triangle' }, { id: 'sawtooth', label: 'Sawtooth' },
];
export const FUNC_LEVELS: { id: FuncLevels; label: string }[] = [
  { id: 'from0', label: 'From 0 (0 … Vpp)' }, { id: 'centred', label: 'Centred on 0 (± Vpp/2)' }, { id: 'custom', label: 'Custom offset' },
];

// (text as the engine reads it, Part::num: a file's "1k" was the default here, so the preview was not what is simulated)
const readNumber = (value: unknown, fallback: number) => (typeof value === 'number' && isFinite(value) ? value : typeof value === 'string' ? partNum(value, fallback) : fallback);
const clamp = (value: number, lower: number, upper: number) => Math.min(upper, Math.max(lower, value));
const positiveRemainder = (value: number, modulus: number) => ((value % modulus) + modulus) % modulus;

export function funcWaveOf(parameters: Record<string, any> | undefined, variant?: string): FuncWave {
  const waveName = String(parameters?.wave ?? (variant || 'square'));
  return waveName === 'sin' ? 'sine' : waveName === 'tri' ? 'triangle' : waveName === 'saw' || waveName === 'ramp' ? 'sawtooth' : (['square', 'sine', 'triangle', 'sawtooth'].includes(waveName) ? waveName as FuncWave : 'square');
}

/** Resolved waveform: either a sine or an exact piecewise-linear pulse (like SPICE PULSE). */
export type FuncShape =
  // a sine runs from `delay` on and holds its starting value before (a negative delay is a plain time shift)
  | { kind: 'sin'; amp: number; freq: number; offset: number; phase: number; delay: number; theta?: number }
  | { kind: 'pulse'; v1: number; v2: number; delay: number; rise: number; fall: number; width: number; period: number };

export function funcShape(parameters: Record<string, any> = {}, variant?: string, current = false): FuncShape {
  const wave = funcWaveOf(parameters, variant);
  const frequency = Math.max(1e-12, readNumber(parameters.freq, 1e3));
  const period = 1 / frequency;
  const peakToPeak = Math.abs(readNumber(current ? parameters.ipp : parameters.vpp, current ? 2e-3 : 5));
  const levelMode = String(parameters.levels ?? 'from0');
  const midpoint = levelMode === 'centred' || levelMode === 'centered' ? 0 : levelMode === 'custom' ? readNumber(parameters.offset, 0) : peakToPeak / 2;
  const lowLevel = midpoint - peakToPeak / 2, highLevel = midpoint + peakToPeak / 2;
  const dutyCycle = clamp(readNumber(parameters.duty, 0.5), 0, 1);
  const phaseDegrees = readNumber(parameters.phase, 0);
  const delaySeconds = Math.max(0, readNumber(parameters.delay, 0));
  const startTime = delaySeconds - positiveRemainder(phaseDegrees / 360, 1) * period;
  // starts at the beginning of its period (mid level, rising) at `shift`, like the other waves: a start delay holds the mid level
  if (wave === 'sine') return { kind: 'sin', amp: peakToPeak / 2, freq: frequency, offset: midpoint, phase: 0, delay: startTime };
  if (wave === 'triangle') {
    const rise = clamp(dutyCycle * period, period * 1e-6, period * (1 - 1e-6));
    return { kind: 'pulse', v1: lowLevel, v2: highLevel, delay: startTime, rise, fall: period - rise, width: 0, period };
  }
  if (wave === 'sawtooth') {
    const fall = clamp(readNumber(parameters.fall, period * 1e-3), 1e-12, period * 0.5);
    return { kind: 'pulse', v1: lowLevel, v2: highLevel, delay: startTime, rise: period - fall, fall, width: 0, period };
  }
  const rise = clamp(readNumber(parameters.rise, 1e-9), 1e-12, period * 0.45);
  const fall = clamp(readNumber(parameters.fall, 1e-9), 1e-12, period * 0.45);
  const width = clamp(dutyCycle * period - (rise + fall) / 2, 0, Math.max(0, period - rise - fall));
  return { kind: 'pulse', v1: lowLevel, v2: highLevel, delay: startTime, rise, fall, width, period };
}

export function shapeValue(shape: FuncShape, timeSeconds: number): number {
  // theta: the SPICE SIN damping, amplitude x exp(-theta (t - delay))
  if (shape.kind === 'sin') return shape.offset + shape.amp * (shape.theta ? Math.exp(-shape.theta * Math.max(0, timeSeconds - shape.delay)) : 1) * Math.sin(2 * Math.PI * shape.freq * Math.max(0, timeSeconds - shape.delay) + (shape.phase * Math.PI) / 180);
  if (timeSeconds < shape.delay) return shape.v1;
  const phaseInPeriod = (timeSeconds - shape.delay) % shape.period;
  if (phaseInPeriod < shape.rise) return shape.v1 + ((shape.v2 - shape.v1) * phaseInPeriod) / shape.rise;
  if (phaseInPeriod < shape.rise + shape.width) return shape.v2;
  if (phaseInPeriod < shape.rise + shape.width + shape.fall) return shape.v2 + ((shape.v1 - shape.v2) * (phaseInPeriod - shape.rise - shape.width)) / shape.fall;
  return shape.v1;
}

/** Points of `periods` periods starting at t0, with every corner included (exact polyline for previews). */
export function shapePoints(shape: FuncShape, startTime: number, periods = 2, sampleCount = 400): [number, number][] {
  const wavePeriod = shape.kind === 'sin' ? 1 / shape.freq : shape.period, endTime = startTime + periods * wavePeriod;
  const timePoints: number[] = [];
  if (shape.kind === 'sin' && shape.delay > startTime) {
    // a sine holds flat until its start delay: sample only the running part (a long delay spread the points over
    // it, a few per period, and the preview drew an aliased beat instead of the sine)
    timePoints.push(startTime);
    const sampleStart = Math.min(shape.delay, endTime), cornerSampleCount = Math.min(4000, Math.max(sampleCount, Math.ceil(((endTime - sampleStart) / wavePeriod) * 40)));
    for (let sampleIndex = 0; sampleIndex <= cornerSampleCount; sampleIndex++) timePoints.push(sampleStart + ((endTime - sampleStart) * sampleIndex) / cornerSampleCount);
  } else for (let sampleIndex = 0; sampleIndex <= sampleCount; sampleIndex++) timePoints.push(startTime + ((endTime - startTime) * sampleIndex) / sampleCount);
  if (shape.kind === 'pulse') {
    const firstPeriodIndex = Math.floor((startTime - shape.delay) / wavePeriod) - 1, lastPeriodIndex = Math.ceil((endTime - shape.delay) / wavePeriod) + 1;
    for (let periodIndex = firstPeriodIndex; periodIndex <= lastPeriodIndex; periodIndex++) {
      const periodStart = shape.delay + periodIndex * wavePeriod;
      for (const cornerOffset of [0, shape.rise, shape.rise + shape.width, shape.rise + shape.width + shape.fall]) { const cornerTime = periodStart + cornerOffset; if (cornerTime >= startTime && cornerTime <= endTime) timePoints.push(cornerTime); }
    }
  }
  timePoints.sort((first, second) => first - second);
  return timePoints.map(timeSeconds => [timeSeconds, shapeValue(shape, timeSeconds)]);
}

/** Breakpoints (corners) strictly after t, for the JS engine's step control. */
export function shapeNextBreak(shape: FuncShape, timeSeconds: number): number {
  if (shape.kind === 'sin') return timeSeconds < shape.delay ? shape.delay : Infinity;
  if (timeSeconds < shape.delay) return shape.delay;
  const periodStart = shape.delay + Math.floor((timeSeconds - shape.delay) / shape.period) * shape.period;
  for (const cornerOffset of [0, shape.rise, shape.rise + shape.width, shape.rise + shape.width + shape.fall, shape.period, shape.period + shape.rise]) { const cornerTime = periodStart + cornerOffset; if (cornerTime > timeSeconds + 1e-18) return cornerTime; }
  return periodStart + 2 * shape.period;
}
