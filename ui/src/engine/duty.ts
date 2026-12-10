// Duty cycle of the pulse and square sources, in one place: the high time at the 50 % level over the period, as the
// square sources (vsquare, vfunc / ifunc square: funcgen.ts, sourcewave.ts squareShape), the duty measurement and the
// scope's Duty column read it. A pulse source (vpulse) has its width between the edges instead, so its duty is
// (width + (rise + fall) / 2) / period, and a duty typed for it sets the width (the period and edges stay).
// Pure: ui/tests/duty.test.mjs checks it.
import { funcWaveOf } from './funcgen';
import { partNum } from './format';

/** a value as the engines read it ("10u" in a file is 10 µs) */
const readNumber = (value: unknown, fallback: number) => partNum(value, fallback);

export interface PulseTiming { period: number; width: number; rise: number; fall: number }

/** The vpulse timing as the engines run it (sourcewave.ts: period at least 1 fs, edges at least 1 ps, width at least 0). */
export function pulseTiming(parameters: Record<string, unknown> = {}): PulseTiming {
  return { period: Math.max(1e-15, readNumber(parameters.period, 1e-5)), width: Math.max(0, readNumber(parameters.width, 5e-6)), rise: Math.max(1e-12, readNumber(parameters.rise, 1e-9)), fall: Math.max(1e-12, readNumber(parameters.fall, 1e-9)) };
}

/** Duty (0-1) of a vpulse and the range a typed duty may take: from width 0 to the width that leaves only the edges. */
export function pulseDuty(parameters: Record<string, unknown> = {}): { duty: number; min: number; max: number } {
  const timing = pulseTiming(parameters), halfEdgeTime = (timing.rise + timing.fall) / 2;
  return { duty: (timing.width + halfEdgeTime) / timing.period, min: Math.min(1, halfEdgeTime / timing.period), max: Math.max(0, (timing.period - halfEdgeTime) / timing.period) };
}

/** The width that gives `duty` (0-1) with the pulse's period and edges, inside the range of pulseDuty. */
export function pulseWidthFor(parameters: Record<string, unknown>, dutyFraction: number): number {
  const timing = pulseTiming(parameters);
  return Math.min(Math.max(0, dutyFraction * timing.period - (timing.rise + timing.fall) / 2), Math.max(0, timing.period - timing.rise - timing.fall));
}

/** "50 %", "12.5 %": a duty (0-1) as the readouts show it, one decimal at most. */
export function dutyText(dutyFraction: number): string {
  return isFinite(dutyFraction) ? `${Math.round(dutyFraction * 1000) / 10} %` : '–';
}

/** The duty of a square or pulse source (0-1), or NaN when the part has none (a sine, a DC source). */
export function sourceDuty(type: string, variant: string | undefined, parameters: Record<string, unknown> = {}): number {
  if (type === 'vpulse') return pulseDuty(parameters).duty;
  if (type === 'vsquare') return Math.min(1, Math.max(0, readNumber(parameters.duty, 0.5)));
  if (type === 'vfunc' || type === 'ifunc') {
    return funcWaveOf(parameters as Record<string, any>, variant) === 'square' ? Math.min(1, Math.max(0, readNumber(parameters.duty, 0.5))) : NaN;
  }
  return NaN;
}
