// bldc: the brushless DC motor, crates/bs-engine/src/devices/ext/motors.rs Bldc line for line (sensorless: u v w, hall: and
// ha hb hc hvcc hgnd). Three windings r_phase, l_phase in star (an internal star point), each with the back-EMF ke w f(pp th
// - k 2 pi / 3), f a smooth trapezoid (tanh(3 sin x) / tanh 3) or a sine; the rotor's speed w and angle th are two internal
// unknowns: J dw/dt + b w + t_load tanh(w / 0.5) = sum ke f i (b 1e-6), dth/dt = w, held at rest at the DC point. ke =
// 60 / (2 pi kv), pp = poles / 2. hall: three open-drain sensors (50 ohm, common.rs Contact over T_EDGE) low while sin(pp th
// - k 2 pi / 3) <= 0, each change an event, the sensors' supply 5 mA tanh(V / 0.2). t_load is set in place while running.
import type { BscPart } from '../../types';
import { Dev, nv, at, row, stG, stI, ag0, qhist, recState, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, str, Contact } from '../j1/common';

const VARIANTS = ['sensorless', 'hall'];
const T_EDGE = 1e-6;
const PI = Math.PI;
/** motors.rs shape: the back-EMF shape and its derivative */
function shape(trap: boolean, x: number): [number, number] {
  if (trap) {
    const steep = 3, sine = Math.sin(x), tanhVal = Math.tanh(steep * sine), tanhNorm = Math.tanh(steep);
    return [tanhVal / tanhNorm, steep * (1 - tanhVal * tanhVal) * Math.cos(x) / tanhNorm];
  }
  return [Math.sin(x), Math.cos(x)];
}
/** one integration state's history: the last two accepted values and the derivative at the last */
class Hist {
  q1 = 0; q2 = 0; c1 = 0;
  /** the derivative the integration rule gives for q at this step */
  cq(c: Ctx, q: number) { return ag0(c) * q + qhist(c, this.q1, this.q2, this.c1); }
  accept(c: Ctx, q: number) { if (c.dc) { this.q1 = q; this.q2 = q; this.c1 = 0; } else { this.c1 = this.cq(c, q); this.q2 = this.q1; this.q1 = q; } }
  rec(c: Ctx, o: LteRec, q: number, flux: boolean) { recState(c, o, c.dc ? this.q1 : q, this.cq(c, q), flux); }
}

class Bldc extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  ok = true; built = false;
  r = 0.1; l = 20e-6; j = 2e-6; b = 1e-6; ke = 1; pp = 7; trap = true; tLoad = 0;
  halls: [Contact, number][] = []; hallBits = 0; hall = false;
  hw = new Hist(); hth = new Hist(); hl = [new Hist(), new Hist(), new Hist()];
  setup() {
    const p = this.part, variant = p.variant, nodes = this.n;
    if (variant !== undefined && !VARIANTS.includes(variant)) {
      this.ok = false; this.open = true; this.nInternal = 0; this.nBranch = 0;
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (bldc) variant ${variant} is unknown. Allowed values: ${VARIANTS.join(', ')}.`, fix: `Set ${this.id} variant to one of ${VARIANTS.join(', ')}.`, severity: 'error' }];
      return;
    }
    const hallVariant = variant === 'hall';
    this.ok = nodes.length === (hallVariant ? 8 : 3);
    if (!this.ok) {
      this.open = true; this.nInternal = 0; this.nBranch = 0;
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for bldc variant ${variant} with ${nodes.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      return;
    }
    // Bldc::update: a value set while running changes only the load torque
    if (this.built) { this.tLoad = num(p, 't_load', 0); return; }
    // internal unknowns: speed, angle, star point; a branch per winding
    this.nInternal = 3; this.nBranch = 3;
    this.r = num(p, 'r_phase', 0.1); this.l = num(p, 'l_phase', 20e-6); this.j = num(p, 'j', 2e-6); this.b = 1e-6;
    // kv per volt of line-to-line back-EMF (motors.rs bldc_ke): the phase constant is the line-to-line one over the
    // line-to-line peak of the shape (sqrt 3 for a sine, 2 tanh(3 sqrt 3 / 2) / tanh 3 for the trapezoid)
    this.trap = (str(p, 'emf') ?? 'trap') === 'trap'; this.tLoad = num(p, 't_load', 0);
    this.ke = 60 / (2 * PI * num(p, 'kv', 1000)) / (this.trap ? 1.9878008365912798 : Math.sqrt(3)); this.pp = num(p, 'poles', 14) / 2;
    this.hall = hallVariant;
    this.halls = hallVariant ? [0, 1, 2].map(k => [new Contact(nodes[3 + k], nodes[7], 50, 1e9, T_EDGE, false), 3 + k] as [Contact, number]) : [];
    this.hallBits = 0;
    this.built = true;
  }
  get wn() { return this.internal[0]; }
  get thn() { return this.internal[1]; }
  get star() { return this.internal[2]; }
  bits(c: Ctx) {
    const elecAngle = this.pp * nv(c, this.thn);
    let bits = 0;
    for (let k = 0; k < 3; k++) if (Math.sin(elecAngle - k * 2 * PI / 3) > 0) bits |= 1 << k;
    return bits;
  }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    const rw = row(this.wn), rt = row(this.thn), omega = nv(c, this.wn), theta = nv(c, this.thn), atRest = !!c.dc;
    // the rotor: J dw/dt + b w (held at rest at the DC point), dth/dt = w
    if (atRest) at(c, rw, rw, 1);
    else {
      const flux = this.j * omega, a0 = ag0(c);
      at(c, rw, rw, this.b + a0 * this.j);
      c.z[rw] -= this.hw.cq(c, flux) - a0 * flux;
    }
    if (c.dc) at(c, rt, rt, 1);
    else {
      const a0 = ag0(c);
      at(c, rt, rt, a0); at(c, rt, rw, -1);
      c.z[rt] -= this.hth.cq(c, theta) - a0 * theta;
    }
    let torqueTh = 0, torque = 0;
    for (let k = 0; k < 3; k++) {
      const branch = this.br + k, rowA = row(this.n[k]), rowStar = row(this.star);
      // the winding (common.rs Coil): V(a) - V(star) - r i - L di/dt
      at(c, rowA, branch, 1); at(c, rowStar, branch, -1); at(c, branch, rowA, 1); at(c, branch, rowStar, -1);
      const phaseI = c.x[branch], flux0 = this.l * phaseI, a0 = c.dc ? 0 : ag0(c);
      at(c, branch, branch, -(Math.max(this.r, 1e-6) + a0 * this.l));
      if (!c.dc) c.z[branch] += this.hl[k].cq(c, flux0) - a0 * flux0;
      if (atRest) continue;
      const ang = this.pp * theta - k * 2 * PI / 3, [emf, emfDot] = shape(this.trap, ang);
      // e = ke w f(x)
      const emf0 = this.ke * omega * emf, dEmfDw = this.ke * emf, dEmfDth = this.ke * omega * emfDot * this.pp;
      at(c, branch, rw, -dEmfDw); at(c, branch, rt, -dEmfDth);
      c.z[branch] += emf0 - dEmfDw * omega - dEmfDth * theta;
      // the torque ke f i
      at(c, rw, branch, -this.ke * emf);
      torque += this.ke * emf * phaseI;
      torqueTh += this.ke * emfDot * this.pp * phaseI;
    }
    if (!atRest) {
      // the angle's part of the torque (the current's is in the matrix)
      at(c, rw, rt, -torqueTh);
      c.z[rw] += torque - torqueTh * theta - torque;
      if (this.tLoad !== 0) {
        const tanhW = Math.tanh(omega / 0.5), loadT = this.tLoad * tanhW, dLoadT = this.tLoad * (1 - tanhW * tanhW) / 0.5;
        at(c, rw, rw, dLoadT);
        c.z[rw] -= loadT - dLoadT * omega;
      }
    }
    // motors.rs Bldc::load: the Hall sensors and their supply load the DC point too (only the rotor is held there)
    for (const [sw] of this.halls) sw.stamp(c);
    if (this.hall) {
      const aPin = this.n[6], gPin = this.n[7], volt = nv(c, aPin) - nv(c, gPin), tanhV = Math.tanh(volt / 0.2), conductance = 5e-3 * (1 - tanhV * tanhV) / 0.2;
      stG(c, aPin, gPin, conductance); stI(c, aPin, gPin, 5e-3 * tanhV - conductance * volt);
    }
  }
  event(c: Ctx) { return this.ok && !c.dc && this.hall && this.bits(c) !== this.hallBits; }
  accept(c: Ctx) {
    if (!this.ok) return;
    this.hw.accept(c, this.j * nv(c, this.wn));
    this.hth.accept(c, nv(c, this.thn));
    for (let k = 0; k < 3; k++) this.hl[k].accept(c, this.l * c.x[this.br + k]);
    let changed = false;
    if (this.hall) {
      const bits = this.bits(c);
      if (bits !== this.hallBits || c.dc) {
        // Rust reports a change on every accept at the DC point (its op_from then solves the same point again up to 20
        // times, its cycle check skipped when no part has a saved state); here only a real one, so the rounds end at the
        // same point without the JS engine's cycle warning
        changed = bits !== this.hallBits || this.halls.some(([sw], idx) => sw.closed() !== (((bits >> idx) & 1) === 0));
        this.hallBits = bits;
        this.halls.forEach(([sw], idx) => {
          // open drain: low (closed) when the sensor reads 0
          const closed = ((bits >> idx) & 1) === 0;
          if (c.dc) sw.setNow(closed); else if (sw.closed() !== closed) sw.go(c.t, closed, 0);
        });
      }
      for (const [sw] of this.halls) if (sw.accept(c.t)) changed = true;
    }
    if (changed) this.changed = true;
    const out = this.n.map(() => 0);
    for (let k = 0; k < 3; k++) out[k] = c.x[this.br + k];
    for (const [sw, pin] of this.halls) { const i = sw.current(c); out[pin] += i; out[7] -= i; }
    if (this.hall) { const i = 5e-3 * Math.tanh((nv(c, this.n[6]) - nv(c, this.n[7])) / 0.2); out[6] += i; out[7] -= i; }
    this.pinI = out;
    const theta = nv(c, this.thn);
    let torque = 0;
    for (let k = 0; k < 3; k++) torque += this.ke * shape(this.trap, this.pp * theta - k * 2 * PI / 3)[0] * c.x[this.br + k];
    this.ex = { rpm: nv(c, this.wn) * 60 / (2 * PI), torque, angle: theta * 180 / PI };
  }
  lte(c: Ctx, o: LteRec) {
    if (!this.ok) return;
    // motors.rs Rotor::setup then the windings: the speed's and the angle's states, then each winding's flux
    this.hw.rec(c, o, this.j * nv(c, this.wn), false);
    this.hth.rec(c, o, nv(c, this.thn), false);
    for (let k = 0; k < 3; k++) this.hl[k].rec(c, o, this.l * c.x[this.br + k], true);
  }
  nextBreakpoint(t: number) { return this.hall ? Math.min(...this.halls.map(([k]) => k.nextBreakpoint(t))) : Infinity; }
  ex: Record<string, number> = { rpm: 0, torque: 0 };
  extra() { return this.ok ? this.ex : null; }
  /** the hall state as the part's signature in the operating point's rounds (JsEngine compares the saved states to find
   *  a cycle, so a part whose discrete state changed must show it); an edit rebuilds the motor at rest as Rust (no restore) */
  save(): any { return this.hall ? [this.hallBits] : null; }
  restore(_s: any) {}
  snap(): any { return undefined; }
  unsnap(_s: any) {}
}

export const DEVICES: Record<string, DevCtor> = { bldc: Bldc };
export const DISCRETE = ['bldc'];
/** motors.rs dc_info: the windings joined, the hall sensors' pins apart */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'bldc') return null;
  return part.pins.length === 8 ? [[0, 1, 2], [3, 4, 5, 6, 7]] : [[0, 1, 2]];
}
