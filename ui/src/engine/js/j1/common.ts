// The shared pieces of J1's ports, line for line from crates/bs-engine/src/devices/msig.rs (Thresh, SupOut, LvlOut,
// SoftDiode, Leak, at_instant, reached, next_after) and circuit.rs Part::num / has / str: the parameter reads of the Rust
// parts, so a port reads every value as its Rust part does (a missing or unreadable value gives the default).
import type { BscPart } from '../../types';
import { partNum } from '../../format';
import { stG, stI, nv, at, Edge, VT, JCapState, type Ctx, type LteRec } from '../devices';
import { pnjlimL } from '../solver';

/** circuit.rs Part::num */
export const num = (part: BscPart, key: string, defaultValue: number) => partNum(part.p?.[key], defaultValue, part.type, key);
/** circuit.rs Part::has: set and not an emptied text field */
export const has = (part: BscPart, key: string) => { const rawValue = part.p?.[key]; return rawValue !== undefined && rawValue !== null && (typeof rawValue !== 'string' || rawValue.trim() !== ''); };
/** circuit.rs Part::str */
export const str = (part: BscPart, key: string): string | undefined => (typeof part.p?.[key] === 'string' ? part.p[key] : undefined);
/** f64::clamp (lo <= hi) and num.rs ClampF::clampf (NaN stays NaN, lo wins when lo > hi) */
export const clampf = (value: number, low: number, high: number) => { if (Number.isNaN(value)) return value; const clampedHigh = value > high ? high : value; return clampedHigh < low ? low : clampedHigh; };
/** Rust f64::max / min: a NaN operand gives the other one */
export const fmax = (first: number, second: number) => (Number.isNaN(first) ? second : Number.isNaN(second) ? first : Math.max(first, second));
export const fmin = (first: number, second: number) => (Number.isNaN(first) ? second : Number.isNaN(second) ? first : Math.min(first, second));
/** num.rs pos: the C1 ramp, 0 below 0, x^2 / 2w up to w, x - w / 2 above */
export const pos = (value: number, width: number) => (value <= 0 ? 0 : value < width ? value * value / (2 * width) : value - 0.5 * width);

/** msig.rs at_instant: the step landed on this instant */
export const atInstant = (time: number, instant: number) => Number.isFinite(instant) && Math.abs(time - instant) <= 1e-12 + 1e-9 * Math.abs(instant);
/** msig.rs reached */
export const reached = (time: number, instant: number) => time >= instant || atInstant(time, instant);
/** msig.rs next_after: the smallest time of the list after t (INFINITY for none) */
export function nextAfter(time: number, candidates: number[]): number {
  let earliest = Infinity;
  for (const candidate of candidates) if (candidate > time && candidate < earliest) earliest = candidate;
  return earliest;
}

/** msig.rs Thresh: a digital input with hysteresis, high above hi, low below lo */
export class Thresh {
  hi: number; lo: number; state = false;
  constructor(threshold: number, hysteresis: number) { const halfWidth = Math.max(hysteresis, 0); this.hi = threshold + 0.5 * halfWidth; this.lo = threshold - 0.5 * halfWidth; }
  static with(low: number, high: number) { const thresholds = new Thresh(0, 0); thresholds.hi = Math.max(high, low); thresholds.lo = Math.min(low, high); return thresholds; }
  want(voltage: number) { return this.state ? voltage > this.lo : voltage >= this.hi; }
  /** the change: true rising, false falling, null none */
  update(voltage: number): boolean | null { const nextState = this.want(voltage); if (nextState !== this.state) { this.state = nextState; return nextState; } return null; }
  init(voltage: number) { this.state = voltage >= 0.5 * (this.hi + this.lo); }
  clone() { const thresholds = new Thresh(0, 0); thresholds.hi = this.hi; thresholds.lo = this.lo; thresholds.state = this.state; return thresholds; }
}

/** msig.rs Leak: a weak resistor between a and b */
export class Leak {
  g: number;
  constructor(public a: number, public b: number, resistance: number) { this.g = 1 / Math.max(resistance, 1e-6); }
  stamp(ctx: Ctx) { stG(ctx, this.a, this.b, this.g); }
  current(ctx: Ctx) { return this.g * (nv(ctx, this.a) - nv(ctx, this.b)); }
}

/** msig.rs LvlOut: an output of level(t) volts relative to the block's gnd pin behind rout (internal supply); the current
 *  returns through the gnd pin */
export class LvlOut {
  edge: Edge; rout: number;
  constructor(public out: number, public gnd: number, outputResistance: number, riseTime: number) { this.edge = new Edge(0, riseTime); this.rout = Math.max(outputResistance, 1e-6); }
  stampA(ctx: Ctx) { stG(ctx, this.out, this.gnd, 1 / this.rout); }
  /** G2::current(-g level): the level's Norton current from gnd into out */
  stampZ(ctx: Ctx) { const conductance = 1 / this.rout; stI(ctx, this.out, this.gnd, -conductance * this.edge.value(ctx.t)); }
  /** the current into the out pin at the solution (the gnd pin carries the negative) */
  current(ctx: Ctx, time: number) { return (nv(ctx, this.out) - nv(ctx, this.gnd) - this.edge.value(time)) / this.rout; }
  set(time: number, voltage: number, dc: boolean) { if (dc) this.edge = new Edge(voltage, this.edge.tr); else this.edge.go(time, voltage); }
  hold(voltage: number) { this.edge = new Edge(voltage, this.edge.tr); }
}

/** msig.rs SupOut: a push-pull output between a high rail node and a low rail node, high side s / rh, low side (1 - s) / rl
 *  (each side ROFF when off), s the edge's value */
export const ROFF = 1e9;
export class SupOut {
  edge: Edge; rh: number; rl: number;
  constructor(public hi: number, public out: number, public lo: number, highResistance: number, lowResistance: number, riseTime: number) { this.edge = new Edge(0, riseTime); this.rh = Math.max(highResistance, 1e-6); this.rl = Math.max(lowResistance, 1e-6); }
  g(time: number): [number, number] { const highSideFraction = this.edge.value(time); return [highSideFraction / this.rh + (1 - highSideFraction) / ROFF, (1 - highSideFraction) / this.rl + highSideFraction / ROFF]; }
  stampA(ctx: Ctx) { const [highConductance, lowConductance] = this.g(ctx.t); stG(ctx, this.hi, this.out, highConductance); stG(ctx, this.out, this.lo, lowConductance); }
  /** currents into (hi, out, lo) at the solution */
  currents(ctx: Ctx, time: number): [number, number, number] {
    const [highConductance, lowConductance] = this.g(time), highCurrent = highConductance * (nv(ctx, this.hi) - nv(ctx, this.out)), lowCurrent = lowConductance * (nv(ctx, this.out) - nv(ctx, this.lo));
    return [highCurrent, lowCurrent - highCurrent, -lowCurrent];
  }
  set(time: number, high: boolean, dc: boolean) { const target = high ? 1 : 0; if (dc) this.edge = new Edge(target, this.edge.tr); else this.edge.go(time, target); }
  setDelayed(time: number, delay: number, high: boolean) { this.edge.goDelayed(time, delay, high ? 1 : 0); }
  high() { return this.edge.target > 0.5; }
}

/** msig.rs SoftDiode: a smooth one-way conductor a -> b, i = pos(v - vf, 0.05) / ron, 1 pS across */
export class SoftDiode {
  ron: number;
  constructor(public a: number, public b: number, public vf: number, onResistance: number) { this.ron = Math.max(onResistance, 1e-6); }
  current(ctx: Ctx) { const voltage = nv(ctx, this.a) - nv(ctx, this.b); return pos(voltage - this.vf, 0.05) / this.ron + 1e-12 * voltage; }
  stamp(ctx: Ctx) {
    const voltage = nv(ctx, this.a) - nv(ctx, this.b), diodeVoltage = voltage - this.vf, softWidth = 0.05;
    let ramp: number, rampDerivative: number;
    if (diodeVoltage <= 0) { ramp = 0; rampDerivative = 0; } else if (diodeVoltage < softWidth) { ramp = diodeVoltage * diodeVoltage / (2 * softWidth); rampDerivative = diodeVoltage / softWidth; } else { ramp = diodeVoltage - 0.5 * softWidth; rampDerivative = 1; }
    const conductance = rampDerivative / this.ron + 1e-12, branchCurrent = ramp / this.ron + 1e-12 * voltage;
    stG(ctx, this.a, this.b, conductance); stI(ctx, this.a, this.b, branchCurrent - conductance * voltage);
  }
}

/** the engine's device gmin (engine.rs LoadCtx gmin, Opts::default 1e-12) */
export const GMIN = 1e-12;
/** common.rs Led: a junction i = is (exp(v / (n Vt)) - 1) (exp_lim's linear continuation above 80) with 1 pS across, flat
 *  below -5 n Vt, plus the engine's gmin; pnjlim against the last load's voltage, converged when the current predicted at
 *  the solution is within 1e-3 of the stamped one plus 1 pA. The ESD clamps of the logic chips and switches. */
export class CLed {
  is: number; vte: number; vcrit: number; vd = 0; id = 0; gd = 0;
  constructor(public a: number, public k: number, saturationCurrent: number, emissionCoefficient: number) {
    this.vte = emissionCoefficient * VT; this.is = saturationCurrent;
    this.vcrit = this.vte * Math.log(this.vte / (Math.SQRT2 * saturationCurrent));
  }
  iv(voltage: number): [number, number] {
    if (voltage < -5 * this.vte) return [-this.is + 1e-12 * voltage, 1e-12];
    const normalizedVoltage = voltage / this.vte, exponential = normalizedVoltage > 80 ? Math.exp(80) * (1 + normalizedVoltage - 80) : Math.exp(normalizedVoltage), exponentialDerivative = normalizedVoltage > 80 ? Math.exp(80) : exponential;
    return [this.is * (exponential - 1) + 1e-12 * voltage, this.is * exponentialDerivative / this.vte + 1e-12];
  }
  /** Led::load's limiting: the solution's voltage limited against the last load's (noncon when limited) */
  limit(ctx: Ctx): boolean {
    const [limitedVoltage, limited] = pnjlimL(nv(ctx, this.a) - nv(ctx, this.k), this.vd, this.vte, this.vcrit);
    this.vd = limitedVoltage;
    return limited;
  }
  stamp(ctx: Ctx) {
    const [junctionCurrent, junctionConductance] = this.iv(this.vd), diodeCurrent = junctionCurrent + GMIN * this.vd, diodeConductance = junctionConductance + GMIN;
    this.id = diodeCurrent; this.gd = diodeConductance;
    stG(ctx, this.a, this.k, diodeConductance); stI(ctx, this.a, this.k, diodeCurrent - diodeConductance * this.vd);
  }
  converged(ctx: Ctx) {
    const voltage = nv(ctx, this.a) - nv(ctx, this.k), predictedCurrent = this.id + this.gd * (voltage - this.vd);
    return Math.abs(predictedCurrent - this.id) <= 1e-3 * Math.max(Math.abs(predictedCurrent), Math.abs(this.id)) + 1e-12;
  }
  current(ctx: Ctx) { return this.iv(nv(ctx, this.a) - nv(ctx, this.k))[0]; }
}

/** common.rs Contact: a contact between a and b whose conductance moves exponentially (linear in log g, C1 smoothstep)
 *  between goff and gon over tsw, future moves (bounce, a delayed make) queued; with `flat` the on resistance follows the
 *  voltage of a: ron (1 + flat u^2), u = 2 (V(a) - vmid) / span (analog switches). */
const CQN = 8;
export class Contact {
  lon: number; loff: number; edge: Edge; q: [number, number][] = []; tAcc = 0; flat = 0; vmid = 0; span = 1;
  constructor(public a: number, public b: number, onResistance: number, offResistance: number, switchingTime: number, closed: boolean) {
    this.lon = -Math.log(onResistance); this.loff = -Math.log(offResistance); this.edge = new Edge(closed ? 1 : 0, switchingTime);
  }
  setR(onResistance: number, offResistance: number) { this.lon = -Math.log(onResistance); this.loff = -Math.log(offResistance); }
  gAt(time: number) { const closure = this.edge.value(time); return Math.exp(this.loff + closure * (this.lon - this.loff)); }
  /** (g, dg / dV(a)) with the signal-dependent on resistance */
  gx(time: number, analogVoltage: number): [number, number] {
    if (this.flat === 0) return [this.gAt(time), 0];
    const closure = this.edge.value(time), normalizedVoltage = 2 * (analogVoltage - this.vmid) / this.span, resistanceFactor = 1 + this.flat * normalizedVoltage * normalizedVoltage;
    const logOnConductance = this.lon - Math.log(resistanceFactor), logOnDerivative = -(this.flat * 2 * normalizedVoltage * 2 / this.span) / resistanceFactor;
    const conductance = Math.exp(this.loff + closure * (logOnConductance - this.loff));
    return [conductance, conductance * closure * logOnDerivative];
  }
  /** Contact::load: the conductance at c.t, with flat its Jacobian in V(a) at the iterate */
  stamp(ctx: Ctx) {
    if (this.flat === 0) { stG(ctx, this.a, this.b, this.gAt(ctx.t)); return; }
    const voltageA = nv(ctx, this.a), voltageAB = voltageA - nv(ctx, this.b), [conductance, conductanceDerivative] = this.gx(ctx.t, voltageA);
    stG(ctx, this.a, this.b, conductance);
    const jacobianCurrent = voltageAB * conductanceDerivative;
    if (this.a > 0) { at(ctx, this.a - 1, this.a - 1, jacobianCurrent); if (this.b > 0) at(ctx, this.b - 1, this.a - 1, -jacobianCurrent); }
    stI(ctx, this.a, this.b, -jacobianCurrent * voltageA);
  }
  /** the current a -> b at the last accepted point */
  current(ctx: Ctx) { const voltageA = nv(ctx, this.a); return (voltageA - nv(ctx, this.b)) * this.gx(this.tAcc, voltageA)[0]; }
  closed() { return this.finalTarget() > 0.5; }
  finalTarget() { return this.q.length ? this.q[this.q.length - 1][1] : this.edge.target; }
  setNow(closed: boolean) { this.q = []; this.edge = new Edge(closed ? 1 : 0, this.edge.tr); }
  cancel() { this.q = []; }
  push(time: number, target: number) { if (this.q.length < CQN) this.q.push([time, target]); }
  /** a move to `closed` from t; a closing move with bounce > 0 chatters for bounce seconds, then stays closed */
  go(time: number, closed: boolean, bounce: number) {
    this.q = [];
    const target = closed ? 1 : 0;
    if (!closed || bounce <= 0) { this.push(time, target); return; }
    for (const [delayFraction, bounceTarget] of [[0, 1], [0.1, 0], [0.25, 1], [0.45, 0], [0.55, 1], [0.75, 0], [0.8, 1]]) this.push(time + delayFraction * bounce, bounceTarget);
  }
  /** the due moves at the accepted time t; true = the state changed */
  accept(time: number): boolean {
    this.tAcc = time;
    let changed = false, queueIndex = 0;
    const epsilon = 1e-15 + Math.abs(time) * 1e-13;
    while (queueIndex < this.q.length && this.q[queueIndex][0] <= time + epsilon) { const target = this.q[queueIndex][1]; if (target !== this.edge.target) { this.edge.go(time, target); changed = true; } queueIndex++; }
    if (queueIndex > 0) this.q.splice(0, queueIndex);
    return changed;
  }
  nextBreakpoint(time: number) {
    let breakpoint = this.edge.nextBreakpoint(time);
    if (this.q.length && this.q[0][0] > time && this.q[0][0] < breakpoint) breakpoint = this.q[0][0];
    return breakpoint;
  }
  closure() { return this.edge.value(this.tAcc); }
  /** the state a turned-down step goes back to (the edge in progress and the queue) */
  snap(): [Edge, [number, number][], number] { return [this.edge.clone(), this.q.map(queuedMove => [queuedMove[0], queuedMove[1]] as [number, number]), this.tAcc]; }
  unsnap(snapshot: [Edge, [number, number][], number]) { this.edge = snapshot[0].clone(); this.q = snapshot[1].map(queuedMove => [queuedMove[0], queuedMove[1]] as [number, number]); this.tAcc = snapshot[2]; }
}

/** common.rs Family: the logic families' levels, output resistances, edges, delays, supply current and range */
export type Family = 'hc' | 'hct' | 'ahc' | 'lvc' | 'cd4000' | 'ls';
export const FAMILIES: Family[] = ['hc', 'hct', 'ahc', 'lvc', 'cd4000', 'ls'];
export const family = (part: BscPart, defaultFamily: Family): Family => { const familyValue = str(part, 'family'); return familyValue !== undefined && (FAMILIES as string[]).includes(familyValue) ? familyValue as Family : defaultFamily; };
export const FAM = {
  levels(familyName: Family, supplyVoltage: number): [number, number] {
    if (familyName === 'hc' || familyName === 'ahc' || familyName === 'cd4000') return [0.3 * supplyVoltage, 0.7 * supplyVoltage];
    if (familyName === 'lvc' && supplyVoltage < 2.7) return [0.35 * supplyVoltage, 0.65 * supplyVoltage];
    return [0.8, 2.0];
  },
  vth(familyName: Family, supplyVoltage: number) { const [lowThreshold, highThreshold] = FAM.levels(familyName, supplyVoltage); return 0.5 * (lowThreshold + highThreshold); },
  rout(familyName: Family, supplyVoltage: number): [number, number] {
    switch (familyName) {
      case 'hc': case 'hct': return [50, 40];
      case 'ahc': return [25, 20];
      case 'lvc': return [15, 12];
      case 'cd4000': { const resistance = 500 * 5 / Math.max(supplyVoltage, 1); return [resistance, resistance]; }
      default: return [100, 25];
    }
  },
  tr(familyName: Family, supplyVoltage: number) { return familyName === 'hc' || familyName === 'hct' ? 6e-9 : familyName === 'ahc' ? 3e-9 : familyName === 'lvc' ? 2e-9 : familyName === 'cd4000' ? 50e-9 * 5 / Math.max(supplyVoltage, 1) : 8e-9; },
  tpd(familyName: Family, supplyVoltage: number) { return familyName === 'hc' ? 9e-9 : familyName === 'hct' ? 12e-9 : familyName === 'ahc' ? 5e-9 : familyName === 'lvc' ? 4e-9 : familyName === 'cd4000' ? 100e-9 * 5 / Math.max(supplyVoltage, 1) : 10e-9; },
  icc(familyName: Family) { return familyName === 'hc' || familyName === 'hct' || familyName === 'ahc' ? 2e-6 : familyName === 'ls' ? 4e-3 : 1e-6; },
  tolerant(familyName: Family) { return familyName === 'lvc' || familyName === 'ls'; },
  vrange(familyName: Family): [number, number] {
    switch (familyName) { case 'hc': return [2, 6]; case 'hct': return [4.5, 5.5]; case 'ahc': return [2, 5.5]; case 'lvc': return [1.65, 5.5]; case 'cd4000': return [3, 18]; default: return [4.75, 5.25]; }
  },
};

/** diag.rs eng(v, unit): three decimals in the engineering prefix, trailing zeros dropped */
export function eng(value: number, unit: string): string {
  const magnitude = Math.abs(value);
  if (!Number.isFinite(value)) return `${value} ${unit}`;
  if (magnitude === 0) return `0 ${unit}`;
  for (const [scale, prefix] of [[1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f']] as [number, string][]) {
    if (magnitude >= scale * 0.9995) return `${(value / scale).toFixed(3).replace(/0+$/, '').replace(/\.$/, '')} ${prefix}${unit}`;
  }
  return `${value.toExponential(2)} ${unit}`;
}
/** common.rs supply_warn: W_SUPPLY when a part's supply is outside its range */
export function supplyWarn(id: string, voltage: number, minimum: number, maximum: number) {
  const below = voltage < minimum, violatedLimit = below ? minimum : maximum;
  return { code: 'W_SUPPLY', message: `${id} supply is ${eng(voltage, 'V')}, ${below ? 'below its minimum' : 'above its maximum'} ${eng(violatedLimit, 'V')}.`, fix: `Power ${id} from ${eng(minimum, 'V')} to ${eng(maximum, 'V')}.`, severity: 'warning' as const };
}

/** device.rs Cap2 on the JS integrator (the capacitor state of the Gate part, devices.ts JCapState): C between a and b */
export class Cap2 {
  s = new JCapState();
  constructor(public a: number, public b: number) {}
  v(ctx: Ctx) { return nv(ctx, this.a) - nv(ctx, this.b); }
  stampA(ctx: Ctx, capacitance: number) { stG(ctx, this.a, this.b, this.s.k(ctx) * capacitance); }
  stampZ(ctx: Ctx, capacitance: number) { stI(ctx, this.a, this.b, this.s.hist(ctx, capacitance * this.s.v)); }
  accept(ctx: Ctx, capacitance: number) { const voltage = this.v(ctx); if (!ctx.dc) this.s.accept(ctx, capacitance * voltage, capacitance * this.s.v, voltage); else { this.s.v = voltage; this.s.i = 0; } }
  rec(ctx: Ctx, lteRecord: LteRec, capacitance: number) { this.s.rec(ctx, lteRecord, capacitance * this.v(ctx), capacitance * this.s.v); }
  /** the current into a at the last accepted point */
  current() { return this.s.i; }
}
