// buzzer and speaker: crates/bs-engine/src/devices/ext/audio.rs Transducer line for line, electrical equivalent networks
// with exact R, L and C plus the behavioural active buzzers.
// - speaker (Thiele-Small): the voice coil re + le (a branch, a -> m) in series with Res || Lces || Cmes between m and b,
//   Res = re qms / qes, Lces = Res / (2 pi fs qms), Cmes = qms / (2 pi fs Res).
// - magnetic buzzer: r + l in series with a parallel RLC at f0 with quality q (Rm = r, Lm = Rm / (2 pi f0 q), Cm = q / (2 pi
//   f0 Rm)).
// - piezo buzzer: BVD with C0 = c across and a motional series R L (a -> m) and Cm = c / 5 (m -> b), Rm = 2 pi f0 Lm / q.
// - active / active_piezo: polarised, above v_min (a sigmoid of width 50 mV) draws i_rated V / v_rated with a 2 % ripple at
//   f0, 1 nS across; reverse is open.
// Readouts: spl 0..1 from the motional power averaged over 20 ms (speaker: the input power, with p), f for a buzzer.
// W_RATING once the speaker's averaged power passes p_rated.
import type { BscPart } from '../../types';
import { Dev, nv, at, row, stG, stI, ag0, qhist, recState, sigmoid, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, Cap2 } from '../j1/common';
import { rating, type Wd } from '../j4/bcommon';

const BUZ_VARIANTS = ['magnetic', 'piezo', 'active', 'active_piezo'];

/** common.rs Coil: r in series with l as a branch current (from a to b), its flux l i the integration state */
export class Coil {
  br = -1; q1 = 0; q2 = 0; c1 = 0;
  constructor(public a: number, public b: number, public r: number, public l: number) {}
  stampA(c: Ctx) {
    const branch = this.br;
    at(c, row(this.a), branch, 1); at(c, row(this.b), branch, -1); at(c, branch, row(this.a), 1); at(c, branch, row(this.b), -1);
    // tiny series resistance keeps an ideal coil well posed at DC
    at(c, branch, branch, -(Math.max(this.r, 1e-6) + ag0(c) * this.l));
  }
  stampZ(c: Ctx) { c.z[this.br] += qhist(c, this.q1, this.q2, this.c1); }
  i(c: Ctx) { return c.x[this.br]; }
  accept(c: Ctx) {
    const flux = this.l * c.x[this.br];
    if (c.dc) { this.q1 = flux; this.q2 = flux; this.c1 = 0; return; }
    this.c1 = ag0(c) * flux + qhist(c, this.q1, this.q2, this.c1); this.q2 = this.q1; this.q1 = flux;
  }
  rec(c: Ctx, lteRec: LteRec) { const flux = this.l * c.x[this.br]; recState(c, lteRec, c.dc ? this.q1 : flux, ag0(c) * flux + qhist(c, this.q1, this.q2, this.c1), true); }
  save() { return [this.q1, this.q2, this.c1]; }
  restore(saved: number[]) { [this.q1, this.q2, this.c1] = saved; }
}

/** active_iv: (current a -> b, its derivative) of an active buzzer at v and time t */
function activeIv(voltage: number, rEquivalent: number, vMin: number, f0: number, time: number): [number, number] {
  const on = sigmoid((voltage - vMin) / 0.05);
  const dOn = on * (1 - on) / 0.05;
  const ripple = 1 + 0.02 * Math.sin(2 * Math.PI * f0 * time);
  const vPos = Math.max(voltage, 0);
  const current = vPos / rEquivalent * on * ripple + 1e-9 * voltage;
  const dCurrent = (voltage > 0 ? (on + vPos * dOn) / rEquivalent * ripple : 0) + 1e-9;
  return [current, dCurrent];
}

type Kind = 'parallel' | 'bvd' | 'active';

class Transducer extends Dev {
  spec: ParamSpec = {};
  ok = true; kind: Kind = 'parallel';
  // parallel: coil a -> m, rm, lm m -> b, cm m -> b. bvd: c0 a -> b, mot a -> m, cm m -> b
  coil: Coil | null = null; lm: Coil | null = null; cm: Cap2 | null = null; c0: Cap2 | null = null;
  rm = 1; cmv = 0; c0v = 0; req = 1; vmin = 3; f0 = 1;
  pRef = 1; pRated = Infinity;
  mp = 0; mt = 0; warned = false; tAcc = 0;
  diags: Wd[] = [];
  setup() {
    // a value set while running builds the network again: the flux histories stay (the Rust engine keeps the integration
    // states in its own slots across the rebuild)
    const saved = [this.coil?.save(), this.lm?.save()];
    this.build();
    if (saved[0] && this.coil) this.coil.restore(saved[0]);
    if (saved[1] && this.lm) this.lm.restore(saved[1]);
  }
  private build() {
    const part = this.part, [nodeA, nodeB] = this.n;
    this.loadDiags = [];
    if (part.type === 'speaker') {
      const z = num(part, 'z', 8), re = num(part, 're', 0.8 * z), fs = num(part, 'fs', 150), qms = num(part, 'qms', 3), qes = num(part, 'qes', 0.8);
      const res = re * qms / qes, lces = res / (2 * Math.PI * fs * qms), cmes = qms / (2 * Math.PI * fs * res);
      this.kind = 'parallel'; this.rm = res; this.cmv = cmes; this.f0 = fs;
      this.pRated = num(part, 'p_rated', 1); this.pRef = this.pRated;
      this.nInternal = 1; this.nBranch = 2;
      this.coil = new Coil(nodeA, 0, re, num(part, 'le', 0.1e-3)); this.lm = new Coil(0, nodeB, 0, lces);
      return;
    }
    const variant = part.variant;
    if (variant !== undefined && !BUZ_VARIANTS.includes(variant)) {
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (${part.type}) variant ${variant} is unknown. Allowed values: ${BUZ_VARIANTS.join(', ')}.`, fix: `Set ${this.id} variant to one of ${BUZ_VARIANTS.join(', ')}.` }];
      this.ok = false; this.open = true; return;
    }
    const piezoLike = variant === 'piezo' || variant === 'active_piezo';
    const f0 = num(part, 'f0', piezoLike ? 4000 : 2700), q = num(part, 'q', 8), w0 = 2 * Math.PI * f0;
    const vr = num(part, 'v_rated', 5), ir = num(part, 'i_rated', 30e-3);
    this.f0 = f0; this.pRated = Infinity;
    if (variant === 'piezo') {
      const c = num(part, 'c', 20e-9), cm = c / 5, lm = 1 / (w0 * w0 * cm), rm = w0 * lm / q;
      this.kind = 'bvd'; this.c0v = c; this.cmv = cm; this.nInternal = 1; this.nBranch = 1;
      this.coil = new Coil(nodeA, 0, rm, lm);
      this.pRef = vr * vr / (2 * rm);
    } else if (variant === 'active' || variant === 'active_piezo') {
      this.kind = 'active'; this.req = vr / ir; this.vmin = num(part, 'v_min', 3);
      this.nl = true; this.iter = true; this.rust = true;
      this.pRef = vr * ir;
    } else {
      const r = num(part, 'r', 16), rm = r, lm = rm / (w0 * q), cm = q / (w0 * rm);
      this.kind = 'parallel'; this.rm = rm; this.cmv = cm; this.nInternal = 1; this.nBranch = 2;
      this.coil = new Coil(nodeA, 0, r, num(part, 'l', 1.5e-3)); this.lm = new Coil(0, nodeB, 0, lm);
      this.pRef = 0.5 * ir * ir * rm;
    }
  }
  /** the branch rows and the internal node exist only after setup (the engine numbers them), so the elements get them here */
  private wire() {
    const mid = this.internal[0], nodeB = this.n[1], nodeA = this.n[0];
    if (this.kind === 'parallel') {
      this.coil!.b = mid; this.coil!.br = this.br; this.lm!.a = mid; this.lm!.br = this.br + 1;
      if (!this.cm) this.cm = new Cap2(mid, nodeB);
    } else if (this.kind === 'bvd') {
      this.coil!.b = mid; this.coil!.br = this.br;
      if (!this.c0) this.c0 = new Cap2(nodeA, nodeB);
      if (!this.cm) this.cm = new Cap2(mid, nodeB);
    }
  }
  stampA(c: Ctx) {
    if (!this.ok) return;
    this.wire();
    const mid = this.internal[0], nodeB = this.n[1];
    if (this.kind === 'parallel') {
      this.coil!.stampA(c);
      stG(c, mid, nodeB, 1 / this.rm);
      this.lm!.stampA(c);
      this.cm!.stampA(c, this.cmv);
    } else if (this.kind === 'bvd') {
      this.c0!.stampA(c, this.c0v);
      this.coil!.stampA(c);
      this.cm!.stampA(c, this.cmv);
    }
  }
  stampZ(c: Ctx) {
    if (!this.ok) return;
    if (this.kind === 'parallel') { this.coil!.stampZ(c); this.lm!.stampZ(c); this.cm!.stampZ(c, this.cmv); }
    else if (this.kind === 'bvd') { this.c0!.stampZ(c, this.c0v); this.coil!.stampZ(c); this.cm!.stampZ(c, this.cmv); }
  }
  stampNL(c: Ctx) {
    if (!this.ok || this.kind !== 'active') return;
    const [nodeA, nodeB] = this.n, voltage = nv(c, nodeA) - nv(c, nodeB);
    const [current, conductance] = activeIv(voltage, this.req, this.vmin, this.f0, c.t);
    stG(c, nodeA, nodeB, conductance);
    stI(c, nodeA, nodeB, current - conductance * voltage);
  }
  /** powers: (power into the motional part, total current a -> b) at the solution */
  powers(c: Ctx): [number, number] {
    const [nodeA, nodeB] = this.n;
    if (this.kind === 'parallel') {
      const current = this.coil!.i(c);
      // speaker: real input power, magnetic buzzer: motional power
      const voltage = Number.isFinite(this.pRated) ? nv(c, nodeA) - nv(c, nodeB) : nv(c, this.internal[0]) - nv(c, nodeB);
      return [voltage * current, current];
    }
    if (this.kind === 'bvd') {
      const im = this.coil!.i(c);
      return [im * im * this.coil!.r, im + this.c0!.current()];
    }
    const voltage = nv(c, nodeA) - nv(c, nodeB);
    const [current] = activeIv(voltage, this.req, this.vmin, this.f0, this.tAcc);
    return [voltage * current, current];
  }
  accept(c: Ctx) {
    if (!this.ok) return;
    // an edit records the states at the kept voltages before the first stamp (beta hunt HM1: every edit of a circuit with a
    // speaker or buzzer threw here and in lte, the elements not wired yet)
    this.wire();
    if (this.kind === 'parallel') { this.coil!.accept(c); this.lm!.accept(c); this.cm!.accept(c, this.cmv); }
    else if (this.kind === 'bvd') { this.c0!.accept(c, this.c0v); this.coil!.accept(c); this.cm!.accept(c, this.cmv); }
    this.tAcc = c.t;
    const [power, current] = this.powers(c);
    this.pinI[0] = current; this.pinI[1] = -current;
    if (c.dc) return;
    // Meter::add: an exponential average of the power, tau 20 ms
    const elapsed = Math.max(c.t - this.mt, 0);
    this.mp += (1 - Math.exp(-elapsed / 20e-3)) * (power - this.mp);
    this.mt = c.t;
    if (!this.warned && this.mp > this.pRated) {
      this.warned = true;
      this.diags.push(rating(this.id, 'power', this.mp, 'W', 'p_rated', this.pRated, c.t));
    }
  }
  lte(c: Ctx, o: LteRec) {
    if (!this.ok) return;
    this.wire();
    if (this.kind === 'parallel') { this.coil!.rec(c, o); this.lm!.rec(c, o); this.cm!.rec(c, o, this.cmv); }
    else if (this.kind === 'bvd') { this.c0!.rec(c, o, this.c0v); this.coil!.rec(c, o); this.cm!.rec(c, o, this.cmv); }
  }
  spl() { return Math.min(Math.sqrt(Math.max(this.mp, 0) / this.pRef), 1); }
  extra(): Record<string, number> | null {
    if (!this.ok) return null;
    return Number.isFinite(this.pRated) ? { p: this.mp, spl: this.spl() } : { spl: this.spl(), f: this.f0 };
  }
  takeDiags() { const diags = this.diags; this.diags = []; return diags; }
  /** Transducer save / restore: the meter and the warning (the power meter averages from its last point, not from t = 0) */
  save() { return [this.mp, this.mt, this.warned ? 1 : 0]; }
  restore(saved: any) { if (Array.isArray(saved) && saved.length >= 3) { this.mp = saved[0]; this.mt = saved[1]; this.tAcc = saved[1]; this.warned = saved[2] !== 0; } }
}

export const DEVICES: Record<string, DevCtor> = { buzzer: Transducer, speaker: Transducer };
export const DISCRETE: string[] = [];
/** audio.rs dc_info: both pins joined, except a piezo buzzer (capacitive) */
export function dcGroups(part: BscPart): number[][] | null {
  if (!(part.type in DEVICES)) return null;
  return part.type === 'buzzer' && part.variant === 'piezo' ? [] : [[0, 1]];
}
