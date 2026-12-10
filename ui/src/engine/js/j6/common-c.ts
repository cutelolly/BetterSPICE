// The shared pieces of J6 group C (the mixed-signal blocks of blocks.rs and the analog blocks of ext/analog.rs), line for
// line from crates/bs-engine/src/devices/blocks.rs (Io, vrel, leaks, SampleClock), num.rs and circuit.rs.
import type { BscPart } from '../../types';
import { nv, type Ctx, type ParamSpec } from '../devices';
import { num, reached, nextAfter, Thresh } from '../j1/common';

/** blocks.rs Io: vhi 5 V, vth vhi / 2, hyst 2 % of |vhi|, rout 50 ohm, tr 10 ns */
export interface Io { vhi: number; vth: number; hyst: number; rout: number; tr: number }
export function io(part: BscPart): Io {
  const vhi = num(part, 'vhi', 5);
  return { vhi, vth: num(part, 'vth', 0.5 * vhi), hyst: Math.max(num(part, 'hyst', 0.02 * Math.abs(vhi)), 0), rout: Math.max(num(part, 'rout', 50), 1e-6), tr: Math.max(num(part, 'tr', 1e-8), 1e-12) };
}
export const ioThresh = (cfg: Io) => new Thresh(cfg.vth, cfg.hyst);
/** blocks.rs vrel: V(n) - V(g) */
export const vrel = (c: Ctx, node: number, ground: number) => nv(c, node) - nv(c, ground);
/** f64::round: half away from zero */
export const rround = (value: number) => (value < 0 ? -Math.round(-value) : Math.round(value));

/** blocks.rs SampleClock: a fixed-rate sample clock with exact breakpoints */
export class SampleClock {
  fs: number; next = 0;
  constructor(sampleRate: number) { this.fs = Math.max(sampleRate, 1e-9); }
  /** true when t is a sample instant (advances the clock) */
  due(time: number) {
    if (reached(time, this.next)) { const sampleIndex = Math.floor(time * this.fs + 1e-6) + 1; this.next = sampleIndex / this.fs; return true; }
    return false;
  }
  nextBp(time: number) { return nextAfter(time, [this.next, this.next + 1 / this.fs]); }
}

/** params.rs Spec helpers: the parameter ranges the Rust check_part refuses outside (no default: a key the part does not set
 *  is not checked) */
export const gt0 = { def: undefined, gt: 0 };
export const ge0 = { def: undefined, min: 0 };
export const any = { def: undefined };
export const range = (min: number, max: number) => ({ def: undefined, min, max });
export function specOf(spec: Record<string, { def: undefined; gt?: number; min?: number; max?: number }>): ParamSpec { return spec as ParamSpec; }

/** a JSON number list (serde as_array + as_f64 on every element), or null */
export function nums(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  for (const item of value) if (typeof item !== 'number' || !Number.isFinite(item)) return null;
  return value.slice() as number[];
}
/** msig.rs json_param: a value given as JSON text is parsed, any other value is itself (undefined when missing or unparsable, null for a null) */
export function jsonParam(part: BscPart, key: string): unknown {
  const value = part.p?.[key];
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'string') { try { return JSON.parse(value); } catch { return undefined; } }
  return value;
}
