// Plain wire (wireseg): resistance and self-inductance from length, size, material and temperature. Mirrors
// crates/bs-engine/src/devices/wireseg.rs (same constants and precedence: mm2, then awg, then d).
import { partNum } from './format';

// (text as the engine reads it, Part::num: a file's "1k" was the default here, so the preview was not what is simulated)
const readNumber = (value: unknown, fallback: number) => (typeof value === 'number' && isFinite(value) ? value : typeof value === 'string' ? partNum(value, fallback) : fallback);

export const awgDiameter = (gauge: number) => 0.127e-3 * Math.pow(92, (36 - gauge) / 39);
/** Nearest AWG gauge for a diameter (m). */
export const awgOf = (diameterMeters: number) => Math.round(36 - 39 * Math.log(diameterMeters / 0.127e-3) / Math.log(92));
export const METRIC_MM2 = [0.14, 0.25, 0.34, 0.5, 0.75, 1, 1.5, 2.5, 4, 6, 10, 16, 25, 35, 50, 70, 95, 120];
export const AWG_LIST = [4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30];

export interface WireGeom { len: number; d: number; mm2: number; awg: number; r: number; l: number; ok: boolean; error?: string }

export function wireGeom(parameters: Record<string, any> = {}): WireGeom {
  const lengthM = readNumber(parameters.len, 1);
  let diameterM: number;
  if (parameters.mm2 !== undefined && parameters.mm2 !== null) diameterM = 2 * Math.sqrt(readNumber(parameters.mm2, 0.5) * 1e-6 / Math.PI);
  else if (parameters.awg !== undefined && parameters.awg !== null) diameterM = awgDiameter(readNumber(parameters.awg, 20));
  else if (parameters.d !== undefined && parameters.d !== null) diameterM = readNumber(parameters.d, 0.8e-3);
  else diameterM = 2 * Math.sqrt(0.5e-6 / Math.PI);
  const invalid = (error: string): WireGeom => ({ len: lengthM, d: diameterM, mm2: NaN, awg: NaN, r: NaN, l: NaN, ok: false, error });
  if (!(lengthM > 0)) return invalid('Length must be greater than 0.');
  if (!(diameterM > 0)) return invalid('Wire size must be greater than 0.');
  const isAluminium = ['al', 'aluminium', 'aluminum'].includes(String(parameters.material ?? 'cu'));
  const [resistivityAt20C, temperatureCoefficient] = isAluminium ? [2.82e-8, 0.00403] : [1.724e-8, 0.00393];
  const resistivity = resistivityAt20C * Math.max(0.05, 1 + temperatureCoefficient * (readNumber(parameters.temp, 20) - 20));
  const crossSectionAreaM2 = Math.PI * diameterM * diameterM / 4;
  const resistanceOhm = resistivity * lengthM / crossSectionAreaM2;
  const inductanceH = Math.max(2e-7 * lengthM * (Math.log(2 * lengthM / (diameterM / 2)) - 0.75), 2e-7 * lengthM * 0.1);
  return { len: lengthM, d: diameterM, mm2: crossSectionAreaM2 * 1e6, awg: awgOf(diameterM), r: resistanceOhm, l: inductanceH, ok: true };
}
