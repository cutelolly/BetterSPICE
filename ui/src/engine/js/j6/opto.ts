// opto (transistor, transistor_b, darlington, triac, triac_zc, logic, slot, reflective): the optocouplers and
// opto-interrupters of crates/bs-engine/src/devices/ext/opto.rs Opto, line for line. The input is an LED (n 2, vf at if_test)
// with 30 pF across; its current is low-pass filtered (tau = tr / 2.2) on an internal node holding the current in mA
// (1 V = 1 mA). The transistor outputs are a common.rs Npn (is 1e-14, bf, br 1, 1 nS base-emitter leak) whose collector-base
// photodiode delivers (ctr(if) if k + iceo) / bf (k = 1, 1 - blocked or reflect, the darlington's two transistors 1 / (bf
// (bf + 1))). triac / triac_zc: the ssr.rs triac fired while the LED current is at least ift (zc: only while |v| < vinh),
// held until |i| < ih. logic (6N137): an open-collector output on while the filtered current is at least if_th and EN is
// high (10 k pull-up to VCC), after tp; VCC draws 7 mA. W_RATING once over bvceo.
import type { BscPart } from '../../types';
import { Dev, nv, at, stG, stI, JCapState, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, Cap2, type CLed } from '../j1/common';
import { Npn, rating, type Wd } from '../j4/bcommon';
import { Triac, LedCmd, led, variantErr, solCtx } from './common-b';

const VARIANTS = ['transistor', 'transistor_b', 'darlington', 'triac', 'triac_zc', 'logic', 'slot', 'reflective'];
const pinCount = (v: string | undefined) => (v === 'transistor_b' ? 5 : v === 'logic' ? 6 : 4);

/** opto.rs iph: the photocurrent into the base and its derivative in the filter node (per V) */
function iph(ctr: number, ctrExp: number, ifTest: number, iceo: number, vNode: number, kFactor: number, scale: number): [number, number] {
  // linear through zero (no kink at the dark operating point)
  const iLed = vNode * 1e-3;
  let ctrEff = ctr, dCtrEff = 0;
  if (ctrExp !== 0) {
    const absI = Math.max(Math.abs(iLed), 1e-9 * ifTest), ratio = Math.pow(absI / ifTest, ctrExp);
    ctrEff = ctr * ratio; dCtrEff = ctr * ctrExp * ratio / absI * Math.sign(iLed);
  }
  return [(ctrEff * iLed * kFactor + iceo) * scale, (ctrEff + dCtrEff * iLed) * kFactor * scale * 1e-3];
}

interface Bjt { kind: 'bjt'; q1: Npn; q2: Npn | null; k: number; scale: number; c: number; b: number; bOwn: boolean }
interface Tri { kind: 'triac'; tr: Triac; cmd: LedCmd }
interface Logic { kind: 'logic'; sw: Triac; vcc: number; gnd: number; en: number; on: boolean; pend: [number, boolean] | null; tp: number; ifTh: number }

class Opto extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  ok = true; built = false; variant: string | undefined;
  led!: CLed; cj = new Cap2(0, 0); filt = new JCapState(); tau = 1e-6;
  ctr = 1; ctrExp = 0; ifTest = 10e-3; iceo = 1e-8; bvceo = 70;
  out!: Bjt | Tri | Logic; warned = false;
  diags: Wd[] = [];
  setup() {
    const part = this.part, variant = part.variant, nets = this.n;
    this.loadDiags = [];
    if (variant !== undefined && !VARIANTS.includes(variant)) { this.loadDiags = [variantErr(this.id, 'opto', variant, VARIANTS)]; this.ok = false; this.open = true; return; }
    if (nets.length !== pinCount(variant)) { this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for opto variant ${variant ?? 'transistor'} with ${nets.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }]; this.ok = false; this.open = true; return; }
    // Opto::update: a slot's blocked or a reflective sensor's reflect changes in place
    if (this.built && this.ok && this.variant === variant && this.out.kind === 'bjt' && (variant === 'slot' || variant === 'reflective')) {
      this.out.k = variant === 'slot' ? 1 - num(part, 'blocked', 0) : num(part, 'reflect', 1);
      return;
    }
    const prev = this.built && this.ok ? this.save() : null;
    this.ok = true; this.variant = variant;
    this.ifTest = num(part, 'if_test', 10e-3);
    const vForward = num(part, 'vf', 1.2);
    this.led = led(nets[0], nets[1], vForward, this.ifTest, 2);
    // a rebuilt part keeps the charge of its LED capacitance and filter (the integration goes on from them)
    const cjSaved = this.built ? this.cj.s : null;
    this.cj = new Cap2(nets[0], nets[1]);
    if (cjSaved) this.cj.s = cjSaved;
    const darlington = variant === 'darlington';
    const ctrDefault = darlington ? 5 : variant === 'slot' ? 0.2 : variant === 'reflective' ? 0.05 : 1;
    const tr = num(part, 'tr', darlington ? 60e-6 : 4e-6), bf = num(part, 'bf', 300);
    this.tau = tr / 2.2;
    this.ctr = num(part, 'ctr', ctrDefault); this.ctrExp = num(part, 'ctr_exp', 0); this.iceo = num(part, 'iceo', 1e-8); this.bvceo = num(part, 'bvceo', 70);
    this.nInternal = 1;
    if (variant === 'triac' || variant === 'triac_zc') {
      const vtm = num(part, 'vtm', 1.8), zc = variant === 'triac_zc' ? num(part, 'vinh', 20) : null, ift = num(part, 'ift', 10e-3);
      const cmd = new LedCmd(led(nets[0], nets[1], vForward, this.ifTest, 2), ift, 0.5 * ift, 0, 0);
      // on-state: 0.85 vtm knee + resistance so that v(100 mA) = vtm
      this.out = { kind: 'triac', tr: new Triac(nets[3], nets[2], 0.15 * vtm / 0.1, 1e9, 0.85 * vtm, num(part, 'ih', 1e-4), zc), cmd };
    } else if (variant === 'logic') {
      const sw = new Triac(nets[3], nets[4], 10, 1e9, 0.4, Infinity, null);
      sw.unidirectional = true;
      this.out = { kind: 'logic', sw, vcc: nets[2], gnd: nets[4], en: nets[5], on: false, pend: null, tp: num(part, 'tp', 50e-9), ifTh: num(part, 'if_th', 5e-3) };
    } else {
      const c = nets[2], emitter = nets[3], bOwn = variant === 'transistor_b';
      const k = variant === 'slot' ? 1 - num(part, 'blocked', 0) : variant === 'reflective' ? num(part, 'reflect', 1) : 1;
      const q1 = new Npn(c, bOwn ? nets[4] : 0, emitter, 1e-14, bf, 1); q1.gbe = 1e-9;
      let q2: Npn | null = null;
      if (darlington) { q2 = new Npn(c, 0, emitter, 1e-14, bf, 1); q2.gbe = 1e-9; }
      // the internal nodes in opto.rs setup order: the filter node, the base (unless it is a pin), the darlington emitter
      this.nInternal = 1 + (bOwn ? 0 : 1) + (darlington ? 1 : 0);
      this.out = { kind: 'bjt', q1, q2, k, scale: darlington ? 1 / (bf * (bf + 1)) : 1 / bf, c, b: bOwn ? nets[4] : 0, bOwn };
    }
    // the LED capacitance's and the filter's charges, the discrete decisions and the pin currents are the solution's
    // (engine.rs load_states_at_solution; xs is the stamp context's x)
    this.warned = false;
    this.pinI = this.n.map(() => 0);
    this.wired = false;
    if (prev) this.restore(prev);
    this.built = true;
  }
  /** the internal nodes are numbered after setup: put them into the transistors once */
  wired = false;
  get f() { return this.internal[0]; }
  wire() {
    if (this.wired || !this.internal.length) return;
    const output = this.out;
    if (output.kind === 'bjt') {
      let idx = 1;
      if (!output.bOwn) { output.b = this.internal[idx++]; }
      output.q1.b = output.b;
      if (output.q2) { const darlingtonBase = this.internal[idx++]; output.q1.e = darlingtonBase; output.q2.b = darlingtonBase; }
    }
    this.wired = true;
  }
  stampA(c: Ctx) {
    if (!this.ok) return;
    this.wire();
    this.cj.stampA(c, 30e-12);
    const fNode = this.f;
    // row f: v + tau dv/dt - 1000 (id + gd (vak - vd)) = 0, the integration part here
    at(c, fNode - 1, fNode - 1, 1 + this.filt.k(c) * this.tau);
    if (this.out.kind === 'logic') stG(c, this.out.en, this.out.vcc, 1e-4);
  }
  stampZ(c: Ctx) {
    if (!this.ok) return;
    this.cj.stampZ(c, 30e-12);
    c.z[this.f - 1] -= this.filt.hist(c, this.tau * this.filt.v);
  }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    this.wire();
    this.xs = c.x;
    const led = this.led, fNode = this.f;
    led.stamp(c);
    const vd = led.vd, id = led.id, gd = led.gd;
    at(c, fNode - 1, led.a - 1, -1000 * gd);
    at(c, fNode - 1, led.k - 1, 1000 * gd);
    c.z[fNode - 1] += 1000 * (id - gd * vd);
    const filterVoltage = c.x[fNode - 1], output = this.out;
    if (output.kind === 'bjt') {
      output.q1.stamp(c);
      output.q2?.stamp(c);
      // photocurrent c -> b inside the part
      const [photoCurrent, dPhotoCurrent] = iph(this.ctr, this.ctrExp, this.ifTest, this.iceo, filterVoltage, output.k, output.scale);
      at(c, output.c - 1, fNode - 1, dPhotoCurrent);
      at(c, output.b - 1, fNode - 1, -dPhotoCurrent);
      if (output.c > 0) c.z[output.c - 1] -= photoCurrent - dPhotoCurrent * filterVoltage;
      if (output.b > 0) c.z[output.b - 1] += photoCurrent - dPhotoCurrent * filterVoltage;
    } else if (output.kind === 'triac') output.tr.stamp(c);
    else {
      output.sw.stamp(c);
      // 7 mA supply current, smooth at low voltage
      const voltage = nv(c, output.vcc) - nv(c, output.gnd), tanhV = Math.tanh(voltage / 0.5), current = 7e-3 * tanhV, conductance = 7e-3 * (1 - tanhV * tanhV) / 0.5;
      stG(c, output.vcc, output.gnd, conductance); stI(c, output.vcc, output.gnd, current - conductance * voltage);
    }
  }
  limitLoad(c: Ctx, _pred: boolean) {
    if (!this.ok) return false;
    this.wire();
    let limited = this.led.limit(c);
    const output = this.out;
    if (output.kind === 'bjt') { if (output.q1.limit(c)) limited = true; if (output.q2 && output.q2.limit(c)) limited = true; }
    return limited;
  }
  converged(c: Ctx) {
    if (!this.ok) return true;
    const o = this.out;
    return this.led.converged(c) && (o.kind !== 'bjt' || (o.q1.converged(c) && (!o.q2 || o.q2.converged(c))));
  }
  /** the filtered LED current (A) */
  iF(c: Ctx) { return c.x[this.f - 1] * 1e-3; }
  event(c: Ctx) {
    if (!this.ok || c.dc) return false;
    const output = this.out;
    if (output.kind === 'triac') return output.cmd.event(c) || output.tr.event(c, c.t, output.cmd.cmd);
    if (output.kind === 'logic') {
      const want = this.iF(c) >= output.ifTh && nv(c, output.en) - nv(c, output.gnd) > 2;
      return output.pend ? want !== output.pend[1] : want !== output.on;
    }
    return false;
  }
  accept(cl: Ctx) {
    if (!this.ok) return;
    const sol = solCtx(cl, this.xs), time = sol.t, dcOp = !!sol.dc, output = this.out;
    let changed = false;
    if (output.kind === 'bjt') {
      const emitterNode = output.q2 ? output.q2.e : output.q1.e, vce = nv(sol, output.c) - nv(sol, emitterNode);
      if (!this.warned && vce > this.bvceo) { this.warned = true; this.diags.push(rating(this.id, 'collector-emitter voltage', vce, 'V', 'bvceo', this.bvceo, time)); }
    } else if (output.kind === 'triac') {
      if (output.cmd.accept(sol, time, dcOp)) changed = true;
      if (output.tr.accept(sol, time, output.cmd.cmd, dcOp)) changed = true;
    } else {
      const want = this.iF(sol) >= output.ifTh && nv(sol, output.en) - nv(sol, output.gnd) > 2;
      if (dcOp) { if (want !== output.on) { output.on = want; changed = true; } output.pend = null; }
      else if (output.pend ? want !== output.pend[1] : want !== output.on) { output.pend = want === output.on ? null : [time + output.tp, want]; changed = true; }
      if (output.pend) { const [pendTime, pendState] = output.pend; if (time >= pendTime - 1e-15 - pendTime * 1e-13) { output.on = pendState; output.pend = null; changed = true; } }
      if (output.sw.accept(sol, time, output.on, dcOp)) changed = true;
    }
    this.cj.accept(cl, 30e-12);
    const filterVoltage = cl.x[this.f - 1];
    if (dcOp) { this.filt.v = filterVoltage; this.filt.i = 0; } else this.filt.accept(cl, this.tau * filterVoltage, this.tau * this.filt.v, filterVoltage);
    if (changed) this.changed = true;
    this.pins(sol);
  }
  lte(c: Ctx, o: LteRec) {
    if (!this.ok) return;
    this.cj.rec(c, o, 30e-12);
    const filterVoltage = c.x[this.f - 1];
    this.filt.rec(c, o, this.tau * filterVoltage, this.tau * this.filt.v);
  }
  nextBreakpoint(time: number) {
    if (!this.ok) return Infinity;
    const output = this.out;
    if (output.kind === 'triac') return Math.min(output.tr.nextBreakpoint(time), output.cmd.nextBreakpoint(time));
    if (output.kind === 'logic') return Math.min(output.pend && output.pend[0] > time ? output.pend[0] : Infinity, output.sw.nextBreakpoint(time));
    return Infinity;
  }
  ic = 0; xs: Float64Array | null = null;
  pins(c: Ctx) {
    const pinCurrents = this.n.map(() => 0), output = this.out;
    const iLed = this.led.current(c) + this.cj.current();
    pinCurrents[0] = iLed; pinCurrents[1] = -iLed;
    if (output.kind === 'bjt') {
      const [iPhoto] = iph(this.ctr, this.ctrExp, this.ifTest, this.iceo, c.x[this.f - 1], output.k, output.scale);
      const [iC1, iB1] = output.q1.currents(c);
      let iC: number, iE: number;
      if (output.q2) { const [iC2, iB2] = output.q2.currents(c); iC = iC1 + iC2 + iPhoto; iE = -(iC2 + iB2); }
      else { iC = iC1 + iPhoto; iE = -(iC1 + iB1); }
      pinCurrents[2] = iC; pinCurrents[3] = iE;
      // base pin: the external base current ib1 - ip
      if (pinCurrents.length > 4) { pinCurrents[4] = iB1 - iPhoto; pinCurrents[3] = -(iC1 + iB1); }
      this.ic = iC1 + (output.q2 ? output.q2.currents(c)[0] : 0) + iPhoto;
    } else if (output.kind === 'triac') { const iOut = output.tr.current(c); pinCurrents[3] = iOut; pinCurrents[2] = -iOut; }
    else {
      const iOut = output.sw.current(c), iPullUp = (nv(c, output.en) - nv(c, output.vcc)) * 1e-4, iSupply = 7e-3 * Math.tanh((nv(c, output.vcc) - nv(c, output.gnd)) / 0.5);
      pinCurrents[3] = iOut; pinCurrents[4] = -iOut - iSupply; pinCurrents[5] = iPullUp; pinCurrents[2] = iSupply - iPullUp;
    }
    this.pinI = pinCurrents;
    this.ifNow = this.iF(c);
  }
  ifNow = 0;
  /** a turned-down step goes back to the junctions' load points before it */
  snap() {
    if (!this.ok) return null;
    const output = this.out;
    return output.kind === 'bjt' ? [this.led.vd, output.q1.vbe, output.q1.vbc, output.q2?.vbe ?? 0, output.q2?.vbc ?? 0] : [this.led.vd];
  }
  unsnap(snapshot: any) {
    if (!this.ok || !snapshot) return;
    this.led.vd = snapshot[0];
    const output = this.out;
    if (output.kind === 'bjt') { output.q1.vbe = snapshot[1]; output.q1.vbc = snapshot[2]; if (output.q2) { output.q2.vbe = snapshot[3]; output.q2.vbc = snapshot[4]; } }
  }
  /** triac / logic outputs latch: they are kept across a topology edit */
  save() {
    if (!this.ok) return null;
    const saved = [this.warned ? 1 : 0], output = this.out;
    if (output.kind === 'triac') { output.tr.saveInto(saved); output.cmd.saveInto(saved); }
    else if (output.kind === 'logic') { output.sw.saveInto(saved); saved.push(output.on ? 1 : 0, output.pend ? output.pend[0] : -1, output.pend && output.pend[1] ? 1 : 0); }
    return saved;
  }
  restore(saved: any) {
    if (!this.ok || !Array.isArray(saved) || !saved.length) return;
    this.warned = saved[0] !== 0;
    const output = this.out;
    if (output.kind === 'triac' && saved.length >= 8) { output.tr.restoreFrom(saved, 1); output.cmd.restoreFrom(saved, 4); }
    else if (output.kind === 'logic' && saved.length >= 7) { output.sw.restoreFrom(saved, 1); output.on = saved[4] !== 0; output.pend = saved[5] >= 0 ? [saved[5], saved[6] !== 0] : null; }
  }
  takeDiags() { const diags = this.diags; this.diags = []; return diags; }
  extra(): Record<string, number> | null {
    if (!this.ok) return null;
    const output = this.out;
    if (output.kind === 'bjt') return { if: this.ifNow, ic: this.ic };
    return { if: this.ifNow, state: (output.kind === 'triac' ? output.tr.on() : output.on) ? 1 : 0 };
  }
}

export const DEVICES: Record<string, DevCtor> = { opto: Opto };
export const DISCRETE: string[] = ['opto'];
/** opto.rs dc_info: the LED pair, and the output pins together */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'opto') return null;
  const n = part.pins.length;
  return [[0, 1], Array.from({ length: n - 2 }, (_, i) => i + 2)];
}
