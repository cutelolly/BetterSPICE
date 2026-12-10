// vco and pid: the mixed-signal blocks of crates/bs-engine/src/devices/blocks.rs (Vco, SampleClock, Pid), line for line.
// Voltages are relative to the block's gnd pin, the inputs load their net with 1 GOhm to gnd, the output is a level behind
// rout with an edge of tr (msig.rs LvlOut), powered internally (its current returns through gnd).
import type { BscPart } from '../../types';
import { Dev, nv, stGm, stI, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, clampf, reached, nextAfter, Leak, LvlOut } from './common';

/** blocks.rs Io */
function io(part: BscPart) {
  const vhi = num(part, 'vhi', 5);
  return { vhi, vth: num(part, 'vth', 0.5 * vhi), hyst: Math.max(num(part, 'hyst', 0.02 * Math.abs(vhi)), 0), rout: Math.max(num(part, 'rout', 50), 1e-6), tr: Math.max(num(part, 'tr', 1e-8), 1e-12) };
}
const vrel = (ctx: Ctx, node: number, groundNode: number) => nv(ctx, node) - nv(ctx, groundNode);

/** vco (ctrl, out, gnd): a square wave of f = clamp(f0 + kvco V(ctrl), fmin, fmax) and duty `duty`, the phase integrated
 *  over the accepted steps by the trapezoidal rule, each edge at the phase's crossing predicted from the last frequency
 *  (a breakpoint); the output is vhi or 0 behind rout with edges of tr. */
class Vco extends Dev {
  spec: ParamSpec = {};
  f0 = 1e3; kvco = 1e3; fmin = 1; fmax = Infinity; duty = 0.5; vhi = 5;
  lk!: Leak; out!: LvlOut;
  phase = 0; fLast = 1e3; high = true; t = 0;
  setup() {
    const part = this.part, ioLevels = io(part);
    this.f0 = num(part, 'f0', 1e3); this.kvco = num(part, 'kvco', 1e3);
    this.fmin = Math.max(num(part, 'fmin', 1e-3 * Math.max(Math.abs(this.f0), 1)), 1e-9);
    this.fmax = num(part, 'fmax', Infinity);
    this.duty = Math.min(Math.max(num(part, 'duty', 0.5), 0.01), 0.99);
    this.vhi = ioLevels.vhi;
    this.lk = new Leak(this.n[0], this.n[2], 1e9);
    const previousEdge = this.out?.edge;
    this.out = new LvlOut(this.n[1], this.n[2], ioLevels.rout, ioLevels.tr);
    if (previousEdge) { this.out.edge = previousEdge.clone(); this.out.edge.tr = Math.max(ioLevels.tr, 1e-12); }
    if (!this.started) this.fLast = this.f0;
  }
  started = false;
  freq(ctx: Ctx) { return clampf(this.f0 + this.kvco * vrel(ctx, this.n[0], this.n[2]), this.fmin, Math.max(this.fmax, this.fmin)); }
  target() { return this.high ? this.duty : 1; }
  stampA(ctx: Ctx) { this.lk.stamp(ctx); this.out.stampA(ctx); }
  stampZ(ctx: Ctx) { this.out.stampZ(ctx); }
  accept(ctx: Ctx) {
    this.started = true;
    const frequency = this.freq(ctx);
    if (ctx.dc) {
      this.fLast = frequency; this.t = ctx.t;
      if (this.out.edge.target !== this.vhi && this.high) { this.out.set(ctx.t, this.vhi, true); this.changed = true; }
    } else {
      // a.t_prev, not self.t: a block rebuilt by an edit has seen no earlier time point
      this.phase += 0.5 * (frequency + this.fLast) * Math.max(ctx.t - (ctx.tp ?? ctx.t), 0);
      this.fLast = frequency; this.t = ctx.t;
      const targetPhase = this.target();
      if (this.phase >= targetPhase - 1e-6) {
        if (this.high) { this.high = false; this.phase = Math.max(this.phase, targetPhase); this.out.set(ctx.t, 0, false); }
        else { this.high = true; this.phase = Math.max(this.phase - 1, 0); this.out.set(ctx.t, this.vhi, false); }
        this.changed = true;
      }
    }
    this.pins(ctx);
  }
  pins(ctx: Ctx) {
    const inputCurrent = this.lk.current(ctx), outputCurrent = this.out.current(ctx, this.t);
    this.pinI = [inputCurrent, outputCurrent, -(inputCurrent + outputCurrent)];
  }
  nextBreakpoint(time: number) {
    const phaseTime = Math.max(this.target() - this.phase, 0) / Math.max(this.fLast, 1e-12);
    let breakpoint = this.t + phaseTime;
    if (breakpoint <= time) breakpoint = Infinity;
    return Math.min(breakpoint, this.out.edge.nextBreakpoint(time));
  }
  // the phase integral needs a few points per cycle
  maxStep() { return 0.25 / Math.max(Math.min(this.fmax, Math.max(Math.abs(this.f0), this.fmin) * 4), this.fmin); }
  save() { return [this.phase, this.high ? 1 : 0, this.fLast, this.t]; }
  restore(state: any) {
    if (Array.isArray(state) && state.length === 4) {
      [this.phase, , this.fLast, this.t] = state; this.high = state[1] !== 0; this.started = true;
      this.out.hold(this.high ? this.vhi : 0);
    }
  }
  snap() { return [this.save(), this.out.edge.clone()]; }
  unsnap(snapshot: any) { [this.phase, , this.fLast, this.t] = snapshot[0]; this.high = snapshot[0][1] !== 0; this.out.edge = snapshot[1].clone(); }
  extra() { return { f: this.fLast }; }
}

/** blocks.rs SampleClock: a fixed-rate sample clock with exact breakpoints */
class SampleClock {
  fs: number; next = 0;
  constructor(sampleRate: number) { this.fs = Math.max(sampleRate, 1e-9); }
  /** true when t is a sample instant (advances the clock) */
  due(time: number) {
    if (reached(time, this.next)) { const nextSampleIndex = Math.floor(time * this.fs + 1e-6) + 1; this.next = nextSampleIndex / this.fs; return true; }
    return false;
  }
  nextBp(time: number) { return nextAfter(time, [this.next, this.next + 1 / this.fs]); }
}

/** pid (in, sp, out, gnd): a sampled PID controller, e = V(sp) - V(in) at every 1 / fs, u = kp e + integ + kd de / ts
 *  clamped to [out_min, out_max], the integral kept only while it does not push further into a limit (anti-windup); the
 *  output is u behind rout with an edge of tr. The DC point is the loop's steady state: u = clamp(kp e + integ) solved by
 *  Newton with the circuit (integrator held, no derivative), as blocks.rs Pid::load. */
class Pid extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true;
  lastE = NaN;
  kp = 1; ki = 0; kd = 0; lo = 0; hi = 5;
  clk = new SampleClock(1e4);
  lk: Leak[] = []; out!: LvlOut;
  integ = 0; ePrev = 0; u = 0; e = 0; t = 0;
  setup() {
    const part = this.part, sampleRate = num(part, 'fs', 1e4);
    this.kp = num(part, 'kp', 1); this.ki = num(part, 'ki', 0); this.kd = num(part, 'kd', 0);
    this.lo = num(part, 'out_min', 0); this.hi = num(part, 'out_max', 5);
    const previousNextSample = this.clk.next;
    this.clk = new SampleClock(sampleRate); this.clk.next = previousNextSample;
    const previousEdge = this.out?.edge, riseTime = num(part, 'tr', Math.min(0.01 / Math.max(sampleRate, 1e-9), 1e-7));
    this.out = new LvlOut(this.n[2], this.n[3], num(part, 'rout', 1), riseTime);
    if (previousEdge) { this.out.edge = previousEdge.clone(); this.out.edge.tr = Math.max(riseTime, 1e-12); }
    this.lk = [new Leak(this.n[0], this.n[3], 1e9), new Leak(this.n[1], this.n[3], 1e9)];
  }
  stampA(ctx: Ctx) { for (const leak of this.lk) leak.stamp(ctx); this.out.stampA(ctx); }
  stampZ(ctx: Ctx) { if (!ctx.dc) this.out.stampZ(ctx); }
  err(ctx: Ctx) { const groundNode = this.n[3]; return vrel(ctx, this.n[1], groundNode) - vrel(ctx, this.n[0], groundNode); }
  /** the DC output and its slope in kp e: clamp(kp e + integ) */
  dcU(error: number): [number, number] { const unclampedOutput = this.kp * error + this.integ; return unclampedOutput > this.hi ? [this.hi, 0] : unclampedOutput < this.lo ? [this.lo, 0] : [unclampedOutput, 1]; }
  stampNL(ctx: Ctx) {
    if (!ctx.dc) return;
    const error = this.err(ctx), [output, outputSlope] = this.dcU(error), outputConductance = 1 / this.out.rout;
    stI(ctx, this.n[2], this.n[3], -outputConductance * (output - outputSlope * this.kp * error));
    stGm(ctx, this.n[2], this.n[3], this.n[1], this.n[0], -outputConductance * outputSlope * this.kp);
    this.lastE = error;
  }
  update(ctx: Ctx) {
    if (!ctx.dc) return 0;
    const error = this.err(ctx), relativeChange = Math.abs(error - this.lastE) / (1e-6 + 1e-3 * Math.max(Math.abs(error), Math.abs(this.lastE)));
    return relativeChange > 1 ? relativeChange : 0;
  }
  accept(ctx: Ctx) {
    this.t = ctx.t;
    const isDc = !!ctx.dc;
    if (isDc) {
      // the operating point: the output Newton solved (stampNL); the sample grid starts here as before
      this.clk.due(ctx.t);
      const error = this.err(ctx);
      this.ePrev = error; this.e = error; this.u = this.dcU(error)[0];
      this.out.set(ctx.t, this.u, true);
    } else if (this.clk.due(ctx.t)) {
      const groundNode = this.n[3];
      const error = vrel(ctx, this.n[1], groundNode) - vrel(ctx, this.n[0], groundNode);
      const samplePeriod = 1 / this.clk.fs;
      const derivative = isDc ? 0 : this.kd * (error - this.ePrev) / samplePeriod;
      const integralCandidate = this.integ + this.ki * error * samplePeriod;
      const unclampedOutput = this.kp * error + integralCandidate + derivative;
      const output = clampf(unclampedOutput, this.lo, this.hi);
      // anti-windup: only integrate when not pushing further into a limit
      if (output === unclampedOutput || (unclampedOutput > this.hi && error < 0) || (unclampedOutput < this.lo && error > 0)) this.integ = integralCandidate;
      this.ePrev = error; this.e = error; this.u = output;
      this.out.set(ctx.t, output, isDc);
      this.changed = true;
    }
    const inputCurrent = this.lk[0].current(ctx), setpointCurrent = this.lk[1].current(ctx), outputCurrent = this.out.current(ctx, this.t);
    this.pinI = [inputCurrent, setpointCurrent, outputCurrent, -(inputCurrent + setpointCurrent + outputCurrent)];
  }
  nextBreakpoint(time: number) { return Math.min(this.clk.nextBp(time), this.out.edge.nextBreakpoint(time)); }
  // a sample every 1 / fs already ends a step
  maxStep() { return 1 / this.clk.fs; }
  save() { return [this.integ, this.ePrev, this.u, this.e, this.clk.next]; }
  // the integrator and the output level survive a topology edit (and the sample grid stays)
  restore(state: any) { if (Array.isArray(state) && state.length === 5) { [this.integ, this.ePrev, this.u, this.e, this.clk.next] = state; this.out.hold(this.u); } }
  snap() { return [this.save(), this.out.edge.clone()]; }
  unsnap(snapshot: any) { [this.integ, this.ePrev, this.u, this.e, this.clk.next] = snapshot[0]; this.out.edge = snapshot[1].clone(); }
  extra() { return { e: this.e, u: this.u, integ: this.integ }; }
}

export const DEVICES: Record<string, DevCtor> = { vco: Vco, pid: Pid };
export const DISCRETE = ['vco', 'pid'];
/** checks.rs dc_info: every pin of a block in one group */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type in DEVICES ? [Array.from({ length: part.pins.length }, (_, i) => i)] : null;
}
