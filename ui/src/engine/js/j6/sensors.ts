// The light and field sensors of crates/bs-engine/src/devices/ext/sensors.rs, line for line: photodiode (a common.rs Led
// junction of is = i_dark, n = 1, its capacitance cj0 and the photocurrent s_lux lux from cathode to anode), phototr (a
// common.rs Npn of is 1e-14, bf, br 1, 1 nS base leak, the base current (s_lux lux + i_dark) / bf from collector to base,
// lux following a set value through an exact first-order lag of tr / 2.2), ldr (R(lux) = min(r_dark, r10 (lux / 10)^-gamma),
// log R lagging over t_rise / t_fall) and hall (switch, latch, omni with hysteresis between brp and bop, the output pulled
// low by 25 ohm over a 100 ns edge, push-pull 50 ohm high unless open drain; linear: VCC / 2 + sens B VCC / 5 V behind
// 100 ohm, clamped 0.2 V from the rails; the supply icc tanh(V / 0.2)). A value set while running applies as the Rust
// part's update does (at the next accepted point).
// An optical link (photodiode / phototr `link` naming an led or diode) needs that part's nets appended to the sensor's (Rust
// engine.rs with_link): this engine builds every part from its own pins, so a link reads as no link here (link_nets unset).
import type { BscPart } from '../../types';
import { Dev, Edge, nv, stG, stI, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, has, CLed, Cap2 } from '../j1/common';
import { Npn } from '../j4/bcommon';
import { Lag, OptLink, variantErr, vccs } from './common-f';

export const PD_VARIANTS = ['pin', 'ir', 'uv'];
export const PT_VARIANTS = ['2pin', '3pin'];
export const HALL_VARIANTS = ['switch', 'latch', 'omni', 'linear'];

/** common.rs fmt: a parameter value in a message */
export function rfmt(value: number): string {
  if (value === 0 || (Math.abs(value) >= 1e-3 && Math.abs(value) < 1e6)) return String(Math.round(value * 1e9) / 1e9);
  return value.toExponential().replace('e+', 'e');
}

/** sensors.rs Photodiode */
class Photodiode extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  d!: CLed; cj!: Cap2; cj0 = 70e-12; sLux = 5e-8; lux = 100; link: OptLink | null = null; ok = true;
  setup() {
    const part = this.part;
    this.lux = num(part, 'lux', 100);
    if (this.d) return;
    if (part.variant !== undefined && !PD_VARIANTS.includes(part.variant)) { this.ok = false; this.loadDiags = [variantErr(part, PD_VARIANTS)]; return; }
    this.link = OptLink.from(part, this.n);
    this.d = new CLed(this.n[0], this.n[1], num(part, 'i_dark', 2e-9), 1);
    this.cj = new Cap2(this.n[0], this.n[1]);
    this.cj0 = num(part, 'cj0', 70e-12); this.sLux = num(part, 's_lux', 5e-8);
  }
  iph() { return this.sLux * this.lux; }
  iphLink(c: Ctx): [number, number, number] {
    if (!this.link) return [0, 0, 0];
    const voltage = this.link.v(c), [current, conductance] = this.link.iv(voltage);
    return [this.sLux * this.link.gain * current, this.sLux * this.link.gain * conductance, voltage];
  }
  stampA(c: Ctx) { if (this.ok) this.cj.stampA(c, this.cj0); }
  stampZ(c: Ctx) {
    if (!this.ok) return;
    this.cj.stampZ(c, this.cj0);
    // photocurrent flows cathode -> anode inside the part
    stI(c, this.n[0], this.n[1], -this.iph());
  }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    this.d.stamp(c);
    if (this.link) {
      const [current, conductance, voltage] = this.iphLink(c);
      vccs(c, this.n[0], this.n[1], this.link.a, this.link.k, -conductance);
      stI(c, this.n[0], this.n[1], -(current - conductance * voltage));
    }
  }
  limitLoad(c: Ctx) { return this.ok ? this.d.limit(c) : false; }
  converged(c: Ctx) { return this.ok ? this.d.converged(c) : true; }
  accept(c: Ctx) {
    if (!this.ok) return;
    this.cj.accept(c, this.cj0);
    const current = this.d.current(c) + this.cj.current() - this.iph() - this.iphLink(c)[0];
    this.pinI = this.n.map(() => 0); this.pinI[0] = current; this.pinI[1] = -current;
    this.ex = { lux: this.lux + (this.link ? this.link.gain * this.link.iv(this.link.v(c))[0] : 0), i_ph: this.iph() + this.iphLink(c)[0] };
  }
  ex: Record<string, number> = {};
  lte(c: Ctx, o: LteRec) { if (this.ok) this.cj.rec(c, o, this.cj0); }
  extra() { return this.ok ? this.ex : null; }
  snap() { return this.ok ? this.d.vd : 0; }
  unsnap(saved: any) { if (this.ok) this.d.vd = saved; }
}

/** sensors.rs Phototr (2pin: an internal base) */
class Phototr extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  q!: Npn; sLux = 1e-6; bf = 500; iDark = 1e-7; tr = 15e-6; lux = new Lag(100); want: number | null = null; tAcc = 0; link: OptLink | null = null; own = 2; ok = true;
  setup() {
    const part = this.part;
    if (this.q) { this.want = num(part, 'lux', 100); return; }
    if (part.variant !== undefined && !PT_VARIANTS.includes(part.variant)) { this.ok = false; this.loadDiags = [variantErr(part, PT_VARIANTS)]; return; }
    this.link = OptLink.from(part, this.n);
    this.own = this.n.length - Math.trunc(num(part, 'link_nets', 0));
    this.nInternal = this.own > 2 ? 0 : 1;
    this.bf = num(part, 'bf', 500);
    this.q = new Npn(this.n[0], -1, this.n[1], 1e-14, this.bf, 1);
    this.q.gbe = 1e-9;
    this.sLux = num(part, 's_lux', 1e-6); this.iDark = num(part, 'i_dark', 1e-7); this.tr = num(part, 'tr', 15e-6);
    this.lux = new Lag(num(part, 'lux', 100));
  }
  b() { return this.own > 2 ? this.n[2] : this.internal[0]; }
  ib(time: number) { return (this.sLux * this.lux.value(time) + this.iDark) / this.bf; }
  ibLink(c: Ctx): [number, number, number] {
    if (!this.link) return [0, 0, 0];
    const voltage = this.link.v(c), [current, conductance] = this.link.iv(voltage), gain = this.sLux * this.link.gain / this.bf;
    return [gain * current, gain * conductance, voltage];
  }
  stampZ(c: Ctx) { if (this.ok) stI(c, this.n[0], this.b(), this.ib(c.t)); }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    this.q.b = this.b();
    this.q.stamp(c);
    if (this.link) {
      const [current, conductance, voltage] = this.ibLink(c);
      vccs(c, this.n[0], this.b(), this.link.a, this.link.k, conductance);
      stI(c, this.n[0], this.b(), current - conductance * voltage);
    }
  }
  limitLoad(c: Ctx) { if (!this.ok) return false; this.q.b = this.b(); return this.q.limit(c); }
  converged(c: Ctx) { return this.ok ? this.q.converged(c) : true; }
  accept(c: Ctx) {
    if (!this.ok) return;
    this.tAcc = c.t;
    if (this.want !== null) {
      const luxWanted = this.want; this.want = null;
      if (c.dc) this.lux.settle(luxWanted); else this.lux.set(c.t, luxWanted, this.tr / 2.2);
      this.changed = true;
    }
    this.q.b = this.b();
    const [iCollector, iBase] = this.q.currents(c), iPhoto = this.ib(this.tAcc) + this.ibLink(c)[0];
    this.pinI = this.n.map(() => 0);
    this.pinI[0] = iCollector + iPhoto; this.pinI[1] = -(iCollector + iBase);
    if (this.pinI.length > 2) this.pinI[2] = iBase - iPhoto;
    this.icNow = iCollector;
  }
  icNow = 0;
  extra() { return this.ok ? { lux: this.lux.to, ic: this.icNow } : null; }
  save() { return this.ok ? [this.lux.from, this.lux.to, this.lux.t0, this.lux.tau] : null; }
  restore(saved: any) { if (this.ok && Array.isArray(saved) && saved.length === 4) [this.lux.from, this.lux.to, this.lux.t0, this.lux.tau] = saved; }
  snap() { return this.ok ? [this.q.vbe, this.q.vbc, this.save(), this.want] : null; }
  unsnap(snapshot: any) { if (this.ok && snapshot) { this.q.vbe = snapshot[0]; this.q.vbc = snapshot[1]; this.restore(snapshot[2]); this.want = snapshot[3]; } }
}

/** sensors.rs Ldr */
class Ldr extends Dev {
  spec: ParamSpec = {};
  perStep = true;
  r10 = 15e3; gamma = 0.7; rDark = 1e6; tRise = 20e-3; tFall = 30e-3; lnr = new Lag(0); lux = 100; want: number | null = null; tAcc = 0; built = false;
  setup() {
    const p = this.part;
    if (this.built) { this.want = num(p, 'lux', 100); return; }
    this.r10 = num(p, 'r10', 15e3); this.gamma = num(p, 'gamma', 0.7); this.rDark = num(p, 'r_dark', 1e6);
    this.tRise = num(p, 't_rise', 20e-3); this.tFall = num(p, 't_fall', 30e-3); this.lux = num(p, 'lux', 100);
    this.lnr = new Lag(Math.log(this.rOf(this.lux)));
    this.built = true;
  }
  /** R(lux) = min(r_dark, r10 (lux / 10)^-gamma) */
  rOf(lux: number) { return Math.min(this.r10 * Math.pow(Math.max(lux, 1e-6) / 10, -this.gamma), this.rDark); }
  stampA(c: Ctx) { stG(c, this.n[0], this.n[1], Math.exp(-this.lnr.value(c.t))); }
  accept(c: Ctx) {
    this.tAcc = c.t;
    if (this.want !== null) {
      const luxWanted = this.want; this.want = null;
      this.lux = luxWanted;
      const target = Math.log(this.rOf(luxWanted));
      if (c.dc) this.lnr.settle(target);
      else this.lnr.set(c.t, target, target > this.lnr.value(c.t) ? this.tFall : this.tRise);
      this.changed = true;
    }
    const current = (nv(c, this.n[0]) - nv(c, this.n[1])) * Math.exp(-this.lnr.value(this.tAcc));
    this.pinI = [current, -current];
  }
  extra() { return { lux: this.lux, r: Math.exp(this.lnr.value(this.tAcc)) }; }
  snap() { return [this.lnr.clone(), this.lux, this.want, this.tAcc]; }
  unsnap(snapshot: any) { this.lnr = snapshot[0].clone(); this.lux = snapshot[1]; this.want = snapshot[2]; this.tAcc = snapshot[3]; }
}

type HallKind = 'switch' | 'latch' | 'omni' | 'linear';
/** sensors.rs Hall (pins VCC, GND, OUT) */
class Hall extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true; perStep = true;
  kind: HallKind = 'switch'; outEdge = new Edge(0, 1e-7); b = 0; bop = 10; brp = 7; sens = 14; icc = 4e-3; od = true; on = false; k = 0.5; want = false; ok = true; built = false;
  setup() {
    const p = this.part;
    if (this.built) { if (this.ok) { this.b = num(p, 'b', 0); this.want = true; } return; }
    this.built = true;
    const v = p.variant;
    if (v !== undefined && !HALL_VARIANTS.includes(v)) { this.ok = false; this.loadDiags = [variantErr(p, HALL_VARIANTS)]; return; }
    this.kind = (v ?? 'switch') as HallKind;
    this.bop = num(p, 'bop', 10);
    this.b = num(p, 'b', 0);
    this.brp = num(p, 'brp', this.kind === 'latch' ? -this.bop : 7);
    this.sens = num(p, 'sens', 14); this.icc = num(p, 'icc', 4e-3);
    this.od = num(p, 'od', this.kind === 'omni' ? 0 : 1) >= 0.5;
    if (v === undefined || v === 'switch' || v === 'omni') {
      const lo = num(p, 'brp', 7), hi = num(p, 'bop', 10);
      if (lo >= hi) { this.ok = false; this.loadDiags = [{ code: 'E_PARAM', message: `${p.id} (${p.type}) parameter brp = ${rfmt(lo)} must be below bop = ${rfmt(hi)}.`, fix: `Set ${p.id} brp below ${rfmt(hi)}.`, severity: 'error' }]; return; }
    }
    this.on = this.nextState(false);
    this.outEdge = new Edge(this.on ? 1 : 0, 1e-7);
  }
  nextState(previous: boolean) { const field = this.kind === 'omni' ? Math.abs(this.b) : this.b; return field >= this.bop ? true : field <= this.brp ? false : previous; }
  stampA(c: Ctx) {
    if (!this.ok) return;
    const [vcc, gnd, out] = this.n;
    if (this.kind === 'linear') { const gg = 1 / 100; stG(c, out, vcc, gg * this.k); stG(c, out, gnd, gg * (1 - this.k)); }
    else {
      const blend = this.outEdge.value(c.t);
      stG(c, out, gnd, blend / 25 + 1e-9);
      if (!this.od) stG(c, out, vcc, (1 - blend) / 50 + 1e-9);
    }
  }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    const [vcc, gnd] = this.n, voltage = nv(c, vcc) - nv(c, gnd), tanhV = Math.tanh(voltage / 0.2), conductance = this.icc * (1 - tanhV * tanhV) / 0.2;
    stG(c, vcc, gnd, conductance); stI(c, vcc, gnd, this.icc * tanhV - conductance * voltage);
  }
  accept(c: Ctx) {
    if (!this.ok) return;
    const [vcc, gnd, out] = this.n;
    if (this.kind === 'linear') {
      const vccLevel = Math.max(nv(c, vcc) - nv(c, gnd), 0.5);
      const kOut = Math.min(Math.max(Math.min(Math.max(0.5 + this.sens * 1e-3 * this.b / 5, 0.2 / vccLevel), 1 - 0.2 / vccLevel), 0), 1);
      if (Math.abs(kOut - this.k) > 1e-9) { this.k = kOut; this.changed = true; }
    } else if (this.want) {
      this.want = false;
      const onNow = this.nextState(this.on);
      if (onNow !== this.on) {
        this.on = onNow;
        const level = onNow ? 1 : 0;
        if (c.dc) this.outEdge = new Edge(level, 1e-7); else this.outEdge.go(c.t, level);
        this.changed = true;
      }
    }
    // the pin currents of the solution, the output conductances at the edge's target (sensors.rs pin_currents)
    const iSupply = this.icc * Math.tanh((nv(c, vcc) - nv(c, gnd)) / 0.2);
    let gLow: number, gHigh: number;
    if (this.kind === 'linear') { gLow = 0.01 * (1 - this.k); gHigh = 0.01 * this.k; }
    else { const blend = this.outEdge.target; gLow = blend / 25 + 1e-9; gHigh = this.od ? 0 : (1 - blend) / 50 + 1e-9; }
    const iLow = (nv(c, out) - nv(c, gnd)) * gLow, iHigh = (nv(c, out) - nv(c, vcc)) * gHigh;
    this.pinI = [-iHigh + iSupply, -iLow - iSupply, iLow + iHigh];
  }
  nextBreakpoint(time: number) { return this.ok ? this.outEdge.nextBreakpoint(time) : Infinity; }
  extra() { return this.ok ? { b: this.b, state: this.on ? 1 : 0 } : null; }
  save() { return this.ok ? [this.on ? 1 : 0, this.k, this.outEdge.from, this.outEdge.target, this.outEdge.t0] : null; }
  restore(saved: any) { if (this.ok && Array.isArray(saved) && saved.length >= 5) { this.on = saved[0] !== 0; this.k = saved[1]; this.outEdge.from = saved[2]; this.outEdge.target = saved[3]; this.outEdge.t0 = saved[4]; } }
  snap() { return this.ok ? [this.save(), this.want] : null; }
  unsnap(snapshot: any) { if (this.ok && snapshot) { this.restore(snapshot[0]); this.want = snapshot[1]; } }
}

export const DEVICES: Record<string, DevCtor> = { photodiode: Photodiode, phototr: Phototr, ldr: Ldr, hall: Hall };
export const DISCRETE: string[] = ['phototr', 'ldr', 'hall'];
/** sensors.rs dc_info: every pin in one group */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type in DEVICES ? [Array.from({ length: part.pins.length }, (_, pin) => pin)] : null;
}
void has;
