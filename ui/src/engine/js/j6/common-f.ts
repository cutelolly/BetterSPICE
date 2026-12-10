// The shared pieces of J6 group F (the board parts, the sensors, the RF parts and modules), line for line from
// crates/bs-engine/src/devices/ext/common.rs (Coil, variant_err), sensors.rs (OptLink, Lag) and modules.rs / models_b.rs
// (the supply current i0 tanh(v / w)).
import type { BscPart } from '../../types';
import { nv, stG, stI, at, row, ag0, qhist, recState, VT, type Ctx, type LteRec } from '../devices';
import { num } from '../j1/common';

/** common.rs variant_err: the E_PARAM text of an unknown variant */
export function variantErr(part: BscPart, allowed: string[]) {
  const variant = part.variant ?? '';
  return { code: 'E_PARAM', message: `${part.id} (${part.type}) variant ${variant} is unknown. Allowed values: ${allowed.join(', ')}.`, fix: `Set ${part.id} variant to one of ${allowed.join(', ')}.`, severity: 'error' as const };
}

/** common.rs Coil: r in series with L as a branch current (the branch row `br`, a system index); the flux L i is the
 *  integration state (a changing L acts as d(L i) / dt), so the history is the flux of the accepted points */
export class Coil {
  br = -1; q1 = 0; q2 = 0; c1 = 0;
  constructor(public a: number, public b: number, public r: number, public l: number) {}
  /** Coil::load_l's matrix part with inductance l */
  stampA(c: Ctx, inductance = this.l) {
    const branch = this.br;
    at(c, row(this.a), branch, 1); at(c, row(this.b), branch, -1); at(c, branch, row(this.a), 1); at(c, branch, row(this.b), -1);
    // tiny series resistance keeps an ideal coil well posed at DC
    at(c, branch, branch, -(Math.max(this.r, 1e-6) + ag0(c) * inductance));
  }
  /** the flux history on the branch row */
  stampZ(c: Ctx) { c.z[this.br] += qhist(c, this.q1, this.q2, this.c1); }
  i(c: Ctx) { return c.x[this.br]; }
  accept(c: Ctx, inductance = this.l) {
    const flux = inductance * c.x[this.br];
    if (c.dc) { this.q1 = flux; this.q2 = flux; this.c1 = 0; return; }
    this.c1 = ag0(c) * flux + qhist(c, this.q1, this.q2, this.c1); this.q2 = this.q1; this.q1 = flux;
  }
  rec(c: Ctx, lteRec: LteRec, inductance = this.l) { const flux = inductance * c.x[this.br]; recState(c, lteRec, c.dc ? this.q1 : flux, ag0(c) * flux + qhist(c, this.q1, this.q2, this.c1), true); }
  save() { return [this.q1, this.q2, this.c1]; }
  restore(saved: number[]) { [this.q1, this.q2, this.c1] = saved; }
}

/** A flux or charge state of its own (LoadCtx::integrate of a state the part stamps itself): q of the last two accepted
 *  points and the derivative at the last one. dq/dt = ag0 q + hist. */
export class State {
  q1 = 0; q2 = 0; c1 = 0;
  constructor(public flux = true) {}
  hist(c: Ctx) { return qhist(c, this.q1, this.q2, this.c1); }
  accept(c: Ctx, charge: number) {
    if (c.dc) { this.q1 = charge; this.q2 = charge; this.c1 = 0; return; }
    this.c1 = ag0(c) * charge + qhist(c, this.q1, this.q2, this.c1); this.q2 = this.q1; this.q1 = charge;
  }
  rec(c: Ctx, lteRec: LteRec, charge: number) { recState(c, lteRec, c.dc ? this.q1 : charge, ag0(c) * charge + qhist(c, this.q1, this.q2, this.c1), this.flux); }
  save() { return [this.q1, this.q2, this.c1]; }
  restore(saved: number[]) { [this.q1, this.q2, this.c1] = saved; }
}

/** modules.rs supply / models_b.rs sup_load: the quiescent current i0 tanh(v / w) between a and b, stamped at the
 *  iterate (models_b.rs adds 1 pS, `gx`) */
export function supStamp(c: Ctx, nodeA: number, nodeB: number, iQuiescent: number, wScale = 0.3, gExtra = 0) {
  const voltage = nv(c, nodeA) - nv(c, nodeB), tanhV = Math.tanh(voltage / wScale), gDiff = iQuiescent * (1 - tanhV * tanhV) / wScale;
  stG(c, nodeA, nodeB, gDiff + gExtra); stI(c, nodeA, nodeB, iQuiescent * tanhV - gDiff * voltage);
}
export const supI = (c: Ctx, nodeA: number, nodeB: number, iQuiescent: number, wScale = 0.3, gExtra = 0) => { const voltage = nv(c, nodeA) - nv(c, nodeB); return iQuiescent * Math.tanh(voltage / wScale) + gExtra * voltage; };

/** sensors.rs Lag: a first-order lag of a value that changes at discrete times */
export class Lag {
  from: number; to: number; t0 = 0; tau = 1;
  constructor(value: number) { this.from = value; this.to = value; }
  value(time: number) { const elapsed = Math.max(time - this.t0, 0); return this.to + (this.from - this.to) * Math.exp(-elapsed / this.tau); }
  set(time: number, target: number, tau: number) { this.from = this.value(time); this.to = target; this.t0 = time; this.tau = Math.max(tau, 1e-12); }
  settle(value: number) { this.from = value; this.to = value; }
  clone() { const copy = new Lag(0); Object.assign(copy, this); return copy; }
}

/** sensors.rs OptLink / models_b.rs Emitter: the linked emitter (its nets appended to the part's, link_nets = 2), its diode
 *  current from its terminal voltage with the series rs solved inline */
export class OptLink {
  a: number; k: number; is: number; vte: number; rs: number; gain: number;
  constructor(part: BscPart, nets: number[]) {
    this.a = nets[nets.length - 2]; this.k = nets[nets.length - 1];
    this.is = num(part, 'link_is', 1e-18); this.vte = num(part, 'link_n', 2) * VT; this.rs = num(part, 'link_rs', 0); this.gain = num(part, 'link_gain', 1e5);
  }
  static from(part: BscPart, nets: number[]): OptLink | null { return num(part, 'link_nets', 0) < 1.5 ? null : new OptLink(part, nets); }
  /** (I, dI/dV) of the emitter at terminal voltage v */
  iv(voltage: number): [number, number] {
    if (voltage <= 0) return [0, 0];
    let vJunction = Math.min(voltage, this.vte * Math.log(1 / this.is));
    for (let iter = 0; iter < 30; iter++) {
      const expTerm = Math.exp(Math.min(vJunction / this.vte, 80)), diodeI = this.is * (expTerm - 1);
      const residual = vJunction + diodeI * this.rs - voltage, dResidual = 1 + this.rs * this.is * expTerm / this.vte, step = residual / dResidual;
      vJunction -= step;
      if (Math.abs(step) < 1e-12) break;
    }
    const expTerm = Math.exp(Math.min(vJunction / this.vte, 80)), diodeI = this.is * (expTerm - 1), gJunction = this.is * expTerm / this.vte;
    return [Math.max(diodeI, 0), gJunction / (1 + this.rs * gJunction)];
  }
  v(c: Ctx) { return nv(c, this.a) - nv(c, this.k); }
}
/** device.rs Vccs::stamp: a current g (V(cp) - V(cn)) from a to b inside the part */
export function vccs(c: Ctx, nodeA: number, nodeB: number, controlP: number, controlN: number, g: number) {
  const S = c.S, A = c.A;
  const add = (rowIdx: number, colIdx: number, value: number) => { if (rowIdx > 0 && colIdx > 0) at(c, rowIdx - 1, colIdx - 1, value); };
  add(nodeA, controlP, g); add(nodeA, controlN, -g); add(nodeB, controlP, -g); add(nodeB, controlN, g);
  void S; void A;
}
