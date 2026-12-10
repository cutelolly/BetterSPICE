// scr, triac, diac (diac / sidac / tss), gdt (2pin / 3pin), mov, crd and the diode variant tvs_bi: the thyristors and surge
// parts of crates/bs-engine/src/devices/ext/prot.rs, line for line.
// - Thyristor: the latching ssr.rs Triac core between the main terminals, fired by its trigger and held until |i| < ih:
//   scr: the gate junction g -> k (vgt at igt) fires it while ig >= igt with v > 0, above vdrm, or above dvdt_crit; it
//   conducts one way. triac: gate junctions g <-> mt1 both ways, fired by |ig| >= igt in the quadrants allowed (the fourth
//   only with quadrants 4), or above vdrm. diac: fired above vbo, on-state von behind ron. gdt: fired above the spark-over
//   v_spark (1 + k_imp log10(max(dv/dt / 100, 1))), dv/dt the secant over the last 100 ns of accepted history, glow at
//   v_glow below i_glow and arc at v_arc above it (back below i_glow / 2), 1 pF across, 50 steps per turn-on or turn-off
//   edge; 3pin: an a - gnd and a b - gnd gap.
// - Mov: i = 1 mA sign(v) (|v| / v1ma)^alpha behind r_bulk on an internal node, c across, the step in the conducting region
//   limited to two exponential scales, the absorbed energy (trapezoidal) with W_RATING once over e_max.
// - Crd: the current regulating diode ip tanh(1.3 v / vk) (1 + v / 1000 V), 1 nS below 0 V, the reverse diode, Newton steps
//   limited to 1.5 vk while forward.
// - tvs_bi: breakdown at +-bv behind rdyn (prot.rs Clamp), cj0 across.
import type { BscPart } from '../../types';
import { Dev, nv, stG, stI, DIODE_ALT, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, str, Cap2, type CLed } from '../j1/common';
import { Clamp, rating, type Wd } from '../j4/bcommon';
import { Triac, led, variantErr, solCtx } from './common-b';

const DIAC_VARIANTS = ['diac', 'sidac', 'tss'];
const GDT_VARIANTS = ['2pin', '3pin'];
/** gdt: the window of accepted history the impulse spark-over takes dv/dt over */
const GDT_DVDT_WIN = 100e-9;
/** gdt: steps per turn-on / turn-off edge */
const GDT_EDGE_STEPS = 50;
const pinCount = (kind: string, variant: string | undefined) => (kind === 'scr' || kind === 'triac' ? 3 : kind === 'gdt' && variant === '3pin' ? 3 : 2);

type Kind = 'scr' | 'triac' | 'diac' | 'gdt';
/** prot.rs Thyristor (without the Device wrapper): one main switch, its gate junctions, a 3pin gdt's second gap */
class Thy {
  kind: Kind; main: Triac; gates: [CLed, number][] = []; a: number; b: number;
  igt = 0; vdrm: number; dvdt: number; q4: boolean; vPrev = 0; tPrev = 0; vSpark: number; kImp: number;
  cap: Cap2 | null; third: Thy | null = null; firedN = 0;
  vGlow: number; vArc: number; iGlow: number; arc = false;
  /** gdt: the accepted (t, v) points covering the last window, oldest first */
  hist: [number, number][] = [];
  constructor(part: BscPart, nets: number[], pinA: number, pinB: number) {
    const kind = part.type as Kind;
    this.kind = kind;
    if (kind === 'scr') {
      const vtm = num(part, 'vtm', 1.4), itm = num(part, 'itm', 5);
      this.main = new Triac(nets[0], nets[1], 0.3 * vtm / itm, 1e9, 0.7 * vtm, num(part, 'ih', 5e-3), null);
      this.main.unidirectional = true;
      this.gates = [[led(nets[2], nets[1], num(part, 'vgt', 0.8), num(part, 'igt', 200e-6), 1.5), 1]];
      this.igt = num(part, 'igt', 200e-6);
    } else if (kind === 'triac') {
      const vtm = num(part, 'vtm', 1.5), itm = num(part, 'itm', 10);
      // main terminals: mt2 (pin 1) -> mt1 (pin 0)
      this.main = new Triac(nets[1], nets[0], 0.3 * vtm / itm, 1e9, 0.7 * vtm, num(part, 'ih', 15e-3), null);
      const vgt = num(part, 'vgt', 1), igt = num(part, 'igt', 10e-3);
      this.gates = [[led(nets[2], nets[0], vgt, igt, 1.5), 1], [led(nets[0], nets[2], vgt, igt, 1.5), -1]];
      this.igt = igt;
    } else if (kind === 'diac') {
      const variant = part.variant ?? 'diac';
      const vbo = num(part, 'vbo', variant === 'sidac' ? 120 : variant === 'tss' ? 58 : 32);
      const von = variant === 'diac' ? vbo - num(part, 'dv', 6) : 2;
      const ron = num(part, 'ron', variant === 'diac' ? 5 : 0.5), ih = num(part, 'ih', variant === 'diac' ? 1e-4 : 0.05);
      this.main = new Triac(nets[0], nets[1], ron, 1e9, von, ih, null);
      this.igt = vbo;
    } else {
      this.main = new Triac(nets[pinA], nets[pinB], 0.5, 1e10, num(part, 'v_arc', 15), num(part, 'i_hold', 0.1), null);
    }
    this.a = nets[pinA]; this.b = nets[pinB];
    this.vdrm = num(part, 'vdrm', 600); this.dvdt = num(part, 'dvdt_crit', 50e6);
    this.q4 = (str(part, 'quadrants') ?? '123').includes('4');
    this.vSpark = num(part, 'v_spark', 90); this.kImp = num(part, 'k_imp', 0.1);
    this.cap = kind === 'gdt' ? new Cap2(nets[pinA], nets[pinB]) : null;
    this.vGlow = num(part, 'v_glow', 0.7 * num(part, 'v_spark', 90)); this.vArc = num(part, 'v_arc', 15); this.iGlow = num(part, 'i_glow', 0.5);
    // a fired gap starts in glow
    if (kind === 'gdt') this.main.vtm = this.vGlow;
  }
  /** gdt mode wanted at the solution: arc above i_glow, back to glow below i_glow / 2 */
  glowArc(c: Ctx, time: number) {
    if (this.kind !== 'gdt' || !this.main.on()) return false;
    const current = Math.abs(this.main.currentAt(c, time));
    return this.arc ? current > 0.5 * this.iGlow : current > this.iGlow;
  }
  gateI(c: Ctx) { let sum = 0; for (const [gate, sign] of this.gates) sum += sign * gate.current(c); return sum; }
  /** the main-terminal voltage (a - b; triac: mt2 - mt1) */
  vmain(c: Ctx) { return this.kind === 'triac' ? nv(c, this.b) - nv(c, this.a) : nv(c, this.a) - nv(c, this.b); }
  trigger(c: Ctx, time: number): boolean {
    const vMain = this.vmain(c);
    switch (this.kind) {
      case 'scr': {
        const iGate = this.gateI(c), dvdt = time > this.tPrev ? (vMain - this.vPrev) / (time - this.tPrev) : 0;
        return (iGate >= this.igt && vMain > 0) || vMain > this.vdrm || dvdt > this.dvdt;
      }
      case 'triac': {
        const iGate = this.gateI(c), quadrant4 = vMain < 0 && iGate > 0;
        return (Math.abs(iGate) >= this.igt && (!quadrant4 || this.q4)) || Math.abs(vMain) > this.vdrm;
      }
      case 'diac': return Math.abs(vMain) > this.igt;
      default: {
        const dvdt = Math.abs(this.dvdtWindow(vMain, time));
        const vSpark = this.vSpark * (1 + this.kImp * Math.log10(Math.max(dvdt / 100, 1)));
        return Math.abs(vMain) > vSpark;
      }
    }
  }
  /** gdt: dv/dt of the gap voltage v at t as (v(t) - v(t - W)) / W, v(t - W) interpolated in the accepted points */
  dvdtWindow(voltage: number, time: number): number {
    const tWindow = time - GDT_DVDT_WIN;
    let tBack = time, vBack = voltage;
    for (let idx = this.hist.length - 1; idx >= 0; idx--) {
      const [tA, vA] = this.hist[idx];
      if (tA >= tBack) return 0;
      if (tA <= tWindow) { const vWindow = vA + (vBack - vA) * (tWindow - tA) / (tBack - tA); return (voltage - vWindow) / GDT_DVDT_WIN; }
      tBack = tA; vBack = vA;
    }
    return time > tBack ? (voltage - vBack) / (time - tBack) : 0;
  }
  pushHist(time: number, voltage: number, dcOp: boolean) {
    const hist = this.hist;
    if (dcOp || (hist.length && time < hist[hist.length - 1][0])) hist.length = 0;
    if (hist.length && time === hist[hist.length - 1][0]) hist.pop();
    hist.push([time, voltage]);
    while (hist.length > 2 && hist[1][0] <= time - GDT_DVDT_WIN) hist.shift();
  }
  edgeStepLimit(time: number): number {
    const edge = this.main.edge;
    const ownLimit = edge.moving(time) && time >= edge.t0 ? edge.tr / GDT_EDGE_STEPS : Infinity;
    return this.third ? Math.min(ownLimit, this.third.edgeStepLimit(time)) : ownLimit;
  }
  stampA(c: Ctx) { this.cap?.stampA(c, 1e-12); this.third?.stampA(c); }
  stampZ(c: Ctx) { this.cap?.stampZ(c, 1e-12); this.third?.stampZ(c); }
  stampNL(c: Ctx) { this.main.stamp(c); for (const [g] of this.gates) g.stamp(c); this.third?.stampNL(c); }
  limit(c: Ctx) { let limited = false; for (const [gate] of this.gates) if (gate.limit(c)) limited = true; return limited; }
  converged(c: Ctx) { return this.gates.every(([gate]) => gate.converged(c)); }
  event(c: Ctx): boolean {
    if (c.dc) return false;
    const command = this.trigger(c, c.t);
    return this.main.event(c, c.t, command) || (this.third !== null && this.third.event(c)) || this.glowArc(c, c.t) !== this.arc;
  }
  /** at the solution `c` (`cl` is the same point: engine.rs load_states_at_solution) */
  accept(c: Ctx, cl: Ctx): boolean {
    const dcOp = !!c.dc, command = this.trigger(c, c.t), wasOn = this.main.on();
    let changed = this.main.accept(c, c.t, command, dcOp);
    if (!wasOn && this.main.on()) this.firedN++;
    if (this.kind === 'gdt') {
      const arc = this.main.on() && this.glowArc(c, c.t);
      if (arc !== this.arc) { this.arc = arc; this.main.vtm = arc ? this.vArc : this.vGlow; changed = true; }
    }
    this.vPrev = this.vmain(c); this.tPrev = c.t;
    if (this.kind === 'gdt') this.pushHist(c.t, this.vPrev, dcOp);
    this.cap?.accept(cl, 1e-12);
    if (this.third && this.third.accept(c, cl)) changed = true;
    return changed;
  }
  lte(c: Ctx, o: LteRec) { this.cap?.rec(c, o, 1e-12); this.third?.lte(c, o); }
  nextBreakpoint(time: number): number { const breakpoint = this.main.nextBreakpoint(time); return this.third ? Math.min(breakpoint, this.third.nextBreakpoint(time)) : breakpoint; }
  save(): number[] {
    const saved = [this.arc ? 1 : 0, this.firedN, this.vPrev, this.tPrev, this.main.vtm];
    this.main.saveInto(saved);
    if (this.third) saved.push(...this.third.save());
    return saved;
  }
  restore(saved: number[]) {
    if (saved.length < 8) return;
    this.arc = saved[0] !== 0; this.firedN = saved[1]; this.vPrev = saved[2]; this.tPrev = saved[3]; this.main.vtm = saved[4];
    this.hist = [];
    if (this.kind === 'gdt') this.hist.push([this.tPrev, this.vPrev]);
    this.main.restoreFrom(saved, 5);
    if (this.third) this.third.restore(saved.slice(8));
  }
}

class Thyristor extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  ok = true; th!: Thy; built = false;
  diags: Wd[] = [];
  /** a gas tube's capacitor charge, its discrete decisions and its pin currents are the solution's (engine.rs
   *  load_states_at_solution; xs is the stamp context's x) */
  xs: Float64Array | null = null;
  setup() {
    const part = this.part, variant = part.variant;
    const prev = this.built && this.ok ? this.save() : null;
    this.loadDiags = [];
    const allowed = part.type === 'diac' ? DIAC_VARIANTS : part.type === 'gdt' ? GDT_VARIANTS : null;
    if (allowed && !allowed.includes(variant ?? allowed[0])) { this.loadDiags = [variantErr(this.id, part.type, variant, allowed)]; this.ok = false; this.open = true; return; }
    if (part.type === 'triac') {
      const quadrants = str(part, 'quadrants');
      if (quadrants !== undefined && (quadrants === '' || ![...quadrants].every(digit => digit >= '1' && digit <= '4'))) {
        this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (triac) parameter quadrants = ${quadrants} must list the trigger quadrants, e.g. 123 or 1234.`, fix: `Set ${this.id} quadrants to digits 1 to 4.` }];
        this.ok = false; this.open = true; return;
      }
    }
    if (this.n.length !== pinCount(part.type, variant)) {
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for ${part.type} variant ${variant} with ${this.n.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      this.ok = false; this.open = true; return;
    }
    this.ok = true;
    if (part.type === 'gdt' && this.n.length === 3) { this.th = new Thy(part, this.n, 0, 2); this.th.third = new Thy(part, this.n, 1, 2); }
    else this.th = new Thy(part, this.n, 0, 1);
    this.pinI = this.n.map(() => 0);
    if (prev) this.restore(prev);
    this.built = true;
  }
  stampA(c: Ctx) { if (this.ok) this.th.stampA(c); }
  stampZ(c: Ctx) { if (this.ok) this.th.stampZ(c); }
  stampNL(c: Ctx) { if (this.ok) { this.xs = c.x; this.th.stampNL(c); } }
  limitLoad(c: Ctx, _pred: boolean) { return this.ok ? this.th.limit(c) : false; }
  converged(c: Ctx) { return !this.ok || this.th.converged(c); }
  event(c: Ctx) { return this.ok && this.th.event(c); }
  accept(cl: Ctx) {
    if (!this.ok) return;
    const c = solCtx(cl, this.xs);
    if (this.th.accept(c, cl)) this.changed = true;
    this.pins(c);
  }
  lte(c: Ctx, o: LteRec) { if (this.ok) this.th.lte(c, o); }
  nextBreakpoint(t: number) { return this.ok ? this.th.nextBreakpoint(t) : Infinity; }
  /** gdt: 50 steps per moving edge (prot.rs step_limit from the last accepted point) */
  maxStep() { return this.ok && this.part.type === 'gdt' ? this.th.edgeStepLimit(this.th.main.tAcc) : Infinity; }
  pins(c: Ctx) {
    const th = this.th, pinCurrents = this.n.map(() => 0), current = th.main.current(c);
    switch (th.kind) {
      case 'triac': {
        pinCurrents[1] += current; pinCurrents[0] -= current;
        const iGate1 = th.gates[0][0].current(c), iGate2 = th.gates[1][0].current(c);
        pinCurrents[2] += iGate1 - iGate2; pinCurrents[0] += iGate2 - iGate1;
        break;
      }
      case 'scr': { pinCurrents[0] += current; pinCurrents[1] -= current; const iGate = th.gates[0][0].current(c); pinCurrents[2] += iGate; pinCurrents[1] -= iGate; break; }
      case 'diac': pinCurrents[0] += current; pinCurrents[1] -= current; break;
      default: {
        const iCap = th.cap ? th.cap.current() : 0;
        if (th.third) {
          const thirdThy = th.third, iSecond = thirdThy.main.current(c) + (thirdThy.cap ? thirdThy.cap.current() : 0);
          pinCurrents[0] += current + iCap; pinCurrents[2] -= current + iCap + iSecond; pinCurrents[1] += iSecond;
        } else { pinCurrents[0] += current + iCap; pinCurrents[1] -= current + iCap; }
      }
    }
    this.pinI = pinCurrents;
  }
  /** a turned-down step goes back to the gate junctions' load points before it */
  snap() { return this.ok ? this.th.gates.map(([gate]) => gate.vd) : null; }
  unsnap(snapshot: any) { if (this.ok && snapshot) this.th.gates.forEach(([gate], idx) => { gate.vd = snapshot[idx]; }); }
  /** a latched SCR / triac / gas tube keeps conducting across a topology edit */
  save() { return this.ok ? this.th.save() : null; }
  restore(saved: any) { if (this.ok && Array.isArray(saved)) this.th.restore(saved); }
  takeDiags() { const diags = this.diags; this.diags = []; return diags; }
  extra() { return this.ok ? { state: this.th.kind === 'gdt' && this.th.arc ? 2 : this.th.main.on() ? 1 : 0 } : null; }
}

/** prot.rs Mov: a metal-oxide varistor */
class Mov extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  nInternal = 1;
  cv = 100e-12; v1 = 470; alpha = 30; rb = 1; eMax = 10; vlast = 0; energy = 0; pAcc = 0; warned = false;
  cap!: Cap2; diags: Wd[] = [];
  setup() {
    const p = this.part;
    this.cv = num(p, 'c', 100e-12); this.v1 = num(p, 'v1ma', 470); this.alpha = num(p, 'alpha', 30); this.rb = num(p, 'r_bulk', 1); this.eMax = num(p, 'e_max', 10);
    this.cap = new Cap2(this.n[0], this.n[1]);
  }
  get m() { return this.internal[0]; }
  /** i = 1 mA sign(v) (|v| / v1)^alpha and its derivative */
  iv(voltage: number): [number, number] {
    const absV = Math.max(Math.abs(voltage), 1e-30), exponent = Math.min(this.alpha * Math.log(absV / this.v1), 80), current = 1e-3 * Math.exp(exponent);
    return [current * Math.sign(voltage) + 1e-12 * voltage, this.alpha * current / absV + 1e-12];
  }
  stampA(c: Ctx) { stG(c, this.n[0], this.m, 1 / this.rb); this.cap.stampA(c, this.cv); }
  stampZ(c: Ctx) { this.cap.stampZ(c, this.cv); }
  limitLoad(c: Ctx, _pred: boolean) {
    let voltage = nv(c, this.m) - nv(c, this.n[1]), limited = false;
    // limit the step in the conducting region to two exponential scales (v1 / alpha)
    const vStep = this.v1 / this.alpha;
    if (Math.abs(voltage) > 0.9 * this.v1 && Math.abs(voltage - this.vlast) > 2 * vStep) { voltage = this.vlast + 2 * vStep * Math.sign(voltage - this.vlast); limited = true; }
    this.vlast = voltage;
    return limited;
  }
  xs: Float64Array | null = null;
  stampNL(c: Ctx) { this.xs = c.x; const voltage = this.vlast, [current, conductance] = this.iv(voltage); stG(c, this.m, this.n[1], conductance); stI(c, this.m, this.n[1], current - conductance * voltage); }
  converged(c: Ctx) { return Math.abs(nv(c, this.m) - nv(c, this.n[1]) - this.vlast) < 1e-3 * this.v1 / this.alpha; }
  accept(c0: Ctx) {
    // the energy, the pin currents and the capacitor's charge at the solution
    const sol = solCtx(c0, this.xs), voltage = nv(sol, this.m) - nv(sol, this.n[1]), power = voltage * this.iv(voltage)[0], elapsed = sol.t - (sol.tp ?? sol.t);
    if (!sol.dc && elapsed > 0) this.energy += 0.5 * (power + this.pAcc) * elapsed;
    this.pAcc = power;
    if (!this.warned && this.energy > this.eMax) { this.warned = true; this.diags.push(rating(this.id, 'absorbed energy', this.energy, 'J', 'e_max', this.eMax, sol.t)); }
    this.cap.accept(c0, this.cv);
    const current = (nv(sol, this.n[0]) - nv(sol, this.m)) / this.rb + this.cap.current();
    this.pinI = [current, -current];
  }
  lte(c: Ctx, o: LteRec) { this.cap.rec(c, o, this.cv); }
  snap() { return this.vlast; }
  unsnap(saved: any) { this.vlast = saved; }
  save() { return [this.energy, this.pAcc, this.warned ? 1 : 0]; }
  restore(saved: any) { if (Array.isArray(saved) && saved.length >= 3) { [this.energy, this.pAcc] = [saved[0], saved[1]]; this.warned = saved[2] !== 0; } }
  takeDiags() { const diags = this.diags; this.diags = []; return diags; }
  extra() { return { energy: this.energy }; }
}

/** prot.rs Crd: a current regulating diode */
class Crd extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  ip = 10e-3; vk = 2.5; vlast = 0; rev!: CLed;
  setup() {
    // Crd::update: ip and vk change in place, the reverse junction keeps its load point
    this.ip = num(this.part, 'ip', 10e-3); this.vk = num(this.part, 'vk', 2.5);
    if (!this.rev) this.rev = led(this.n[1], this.n[0], 0.7, 10e-3, 1.5);
  }
  iv(voltage: number): [number, number] {
    if (voltage <= 0) return [1e-9 * voltage, 1e-9];
    const tanhV = Math.tanh(1.3 * voltage / this.vk), dTanh = 1.3 / this.vk * (1 - tanhV * tanhV), factor = 1 + voltage / 1000;
    return [this.ip * tanhV * factor, this.ip * (dTanh * factor + tanhV / 1000)];
  }
  v(c: Ctx) { return nv(c, this.n[0]) - nv(c, this.n[1]); }
  limitLoad(c: Ctx, _pred: boolean) {
    let voltage = this.v(c), limited = false;
    // in regulation the curve is flat: move at most 1.5 knee voltages per iteration while the forward side is involved
    const step = 1.5 * this.vk;
    if ((voltage > 0 || this.vlast > 0) && Math.abs(voltage - this.vlast) > step) { voltage = this.vlast + step * Math.sign(voltage - this.vlast); limited = true; }
    // approach zero from above instead of jumping across it
    if (voltage <= 0 && this.vlast > 1e-3 * this.vk) { voltage = 0.1 * this.vlast; limited = true; }
    this.vlast = voltage;
    if (this.rev.limit(c)) limited = true;
    return limited;
  }
  xs: Float64Array | null = null;
  stampNL(c: Ctx) {
    this.xs = c.x;
    const voltage = this.vlast, [current, conductance] = this.iv(voltage), gSafe = Math.max(conductance, 1e-12);
    stG(c, this.n[0], this.n[1], gSafe); stI(c, this.n[0], this.n[1], current - gSafe * voltage);
    this.rev.stamp(c);
  }
  converged(c: Ctx) { return Math.abs(this.v(c) - this.vlast) <= 1e-6 + 1e-3 * this.vk && this.rev.converged(c); }
  accept(c0: Ctx) { const sol = solCtx(c0, this.xs), current = this.iv(this.v(sol))[0] - this.rev.current(sol); this.pinI = [current, -current]; this.inReg = this.v(sol) > this.vk ? 1 : 0; this.iNow = current; }
  iNow = 0; inReg = 0;
  snap() { return [this.vlast, this.rev.vd]; }
  unsnap(saved: any) { [this.vlast, this.rev.vd] = saved; }
  extra() { return { i: this.iNow, in_reg: this.inReg }; }
}

/** prot.rs Network for the diode variant tvs_bi: breakdown at +-bv behind rdyn, no forward region, cj0 across */
class TvsBi extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  cl!: Clamp; cap!: Cap2; cj = 100e-12;
  setup() {
    const part = this.part, bv = num(part, 'bv', 6.8);
    this.cl = new Clamp(this.n[0], this.n[1], bv, bv, num(part, 'rdyn', 0.5));
    this.cj = num(part, 'cj0', 100e-12);
    this.cap = new Cap2(this.n[0], this.n[1]);
  }
  stampA(c: Ctx) { if (this.cj > 0) this.cap.stampA(c, this.cj); }
  stampZ(c: Ctx) { if (this.cj > 0) this.cap.stampZ(c, this.cj); }
  stampNL(c: Ctx) { this.cl.stamp(c); }
  accept(c: Ctx) {
    if (this.cj > 0) this.cap.accept(c, this.cj);
    const current = this.cl.current(c) + (this.cj > 0 ? this.cap.current() : 0);
    this.pinI = [current, -current];
  }
  lte(c: Ctx, o: LteRec) { if (this.cj > 0) this.cap.rec(c, o, this.cj); }
  snap() { return null; }
  unsnap(_s: any) {}
}
DIODE_ALT.tvs_bi = TvsBi;

export const DEVICES: Record<string, DevCtor> = { scr: Thyristor, triac: Thyristor, diac: Thyristor, gdt: Thyristor, mov: Mov, crd: Crd };
export const DISCRETE: string[] = ['scr', 'triac', 'diac', 'gdt'];
/** prot.rs dc_info: every pin in one group */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type in DEVICES ? [Array.from({ length: part.pins.length }, (_, pin) => pin)] : null;
}
