// ctrl.rs DutyMeter: the duty cycle and period of a switching output, for the readouts only (V1, 1.0.0: the duty next
// to the period on every PWM output; it changes nothing the engine solves). An edge that turned on or off counts from
// the start of its transition (the 50 % point of a rise and of a fall of equal length lies the same time after it, so
// the high time at the 50 % level is fall start minus rise start). A full cycle (a rise, a fall, the next rise) gives
// the duty (high time / period) and the period; before the first one, and once the output has stood still for three
// periods, the duty is the present level (0 or 1) and the period 0. Line for line the Rust one.
import type { Edge } from './devices';

export class DutyMeter {
  on = false; rise = NaN; fall = NaN; duty = NaN; period = 0;
  /** the output switched to `on`, its transition starting at `startTime` */
  edge(startTime: number, on: boolean) {
    if (on === this.on) return;
    this.on = on;
    if (on) {
      if (Number.isFinite(this.rise) && Number.isFinite(this.fall) && this.fall > this.rise && startTime > this.fall) {
        this.period = startTime - this.rise;
        this.duty = (this.fall - this.rise) / this.period;
      }
      this.rise = startTime;
    } else this.fall = startTime;
  }
  /** after an accepted step: the edge's target against the last level seen (an operating point starts over) */
  watch(edge: Edge, dcOperatingPoint: boolean) {
    const on = edge.target > 0.5;
    if (dcOperatingPoint) this.reset(on);
    else if (on !== this.on) this.edge(edge.t0, on);
  }
  /** the operating point (or a restart): no cycle seen, the present level */
  reset(on: boolean) { this.on = on; this.rise = NaN; this.fall = NaN; this.duty = NaN; this.period = 0; }
  /** [duty 0-1, period s] at time t (Rust f64::max of rise and fall: a NaN one gives way to the other) */
  read(timeSeconds: number): [number, number] {
    const lastEdgeTime = Number.isNaN(this.rise) ? this.fall : Number.isNaN(this.fall) ? this.rise : Math.max(this.rise, this.fall);
    if (this.period > 0 && Number.isFinite(this.duty) && timeSeconds - lastEdgeTime <= 3 * this.period) return [this.duty, this.period];
    return [this.on ? 1 : 0, 0];
  }
  /** `<pin>_duty` and `<pin>_period` into a readout record (the pin names of the symbol) */
  put(timeSeconds: number, pin: string, readouts: Record<string, number>) { const [duty, period] = this.read(timeSeconds); readouts[`${pin}_duty`] = duty; readouts[`${pin}_period`] = period; }
}
