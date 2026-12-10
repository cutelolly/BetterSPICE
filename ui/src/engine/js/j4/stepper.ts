// stepper: crates/bs-engine/src/devices/ext/motors.rs Stepper (with Rotor, Coil and coulomb) line for line. Each winding is
// r_phase in series with l_phase as a branch current (common.rs Coil, the flux l i its state): bipolar a+ a- and b+ b-,
// unipolar6 the halves a1-acom, acom-a2, b1-bcom, bcom-b2, unipolar5 a1-com, com-a2, b1-com, com-b2. The rotor is two
// internal unknowns, the speed w and the angle theta: J dw/dt + b w + T_load tanh(w / 0.05) = T, dtheta/dt = w, with
// T = kt (-iA sin te + iB cos te) - t_detent sin(4 te), te = nr theta (nr = steps / 4, kt = t_hold / (sqrt 2 i_rated)); the
// windings see the back-EMF eA = -kt w sin te and eB = kt w cos te. At the DC operating point the rotor is held at w = 0,
// theta = 0 (steppers start at rest).
import type { BscPart } from '../../types';
import { Dev, nv, at, row, ag0, qhist, recState, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num } from './common-d';

const VARIANTS = ['bipolar', 'unipolar6', 'unipolar5'];

/** an integration state (engine.rs LoadCtx::integrate and States::rotate): the charge or flux of the last two accepted points
 *  and the derivative at the last one */
export class QState {
  q1 = 0; q2 = 0; c1 = 0;
  hist(ctx: Ctx) { return qhist(ctx, this.q1, this.q2, this.c1); }
  accept(ctx: Ctx, value: number) {
    if (ctx.dc) { this.q1 = value; this.q2 = value; this.c1 = 0; return; }
    this.c1 = ag0(ctx) * value + qhist(ctx, this.q1, this.q2, this.c1); this.q2 = this.q1; this.q1 = value;
  }
  rec(ctx: Ctx, record: LteRec, value: number, isFlux: boolean) { recState(ctx, record, ctx.dc ? this.q1 : value, ag0(ctx) * value + this.hist(ctx), isFlux); }
  save(): [number, number, number] { return [this.q1, this.q2, this.c1]; }
  load(state: [number, number, number]) { [this.q1, this.q2, this.c1] = state; }
}

interface Winding { a: number; b: number; pa: number; pb: number; phase: number; sign: number; k: number; st: QState }

class Stepper extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true; nInternal = 2;
  ok = true; wd: Winding[] = [];
  r = 2.8; l = 3e-3; kt = 0; nr = 50; tDetent = 0.02; tLoad = 0; gear = 1; J = 5.4e-6; b = 1e-4;
  stW = new QState(); stTh = new QState();
  built = false;
  setup() {
    const part = this.part, variant = part.variant;
    this.ok = variant === undefined || variant === null || VARIANTS.includes(variant);
    if (!this.ok) {
      this.open = true; this.nBranch = 0; this.nInternal = 0;
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for stepper variant ${variant} (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      return;
    }
    const nodes = this.n;
    this.r = num(part, 'r_phase', 2.8); this.l = num(part, 'l_phase', 3e-3);
    this.kt = num(part, 't_hold', 0.4) / (Math.SQRT2 * num(part, 'i_rated', 1));
    // (pin a, pin b, phase, sign)
    const defs: [number, number, number, number][] = variant === 'unipolar6' ? [[0, 1, 0, 1], [1, 2, 0, 1], [3, 4, 1, 1], [4, 5, 1, 1]]
      // com, a1, b1, a2, b2: halves a1 -> com and com -> a2
      : variant === 'unipolar5' ? [[1, 0, 0, 1], [0, 3, 0, 1], [2, 0, 1, 1], [0, 4, 1, 1]]
      : [[0, 1, 0, 1], [2, 3, 1, 1]];
    // a value set on a built stepper keeps its integration states (the rotor speed and angle and the winding currents are
    // unknowns of the solution, kept by the engine)
    const old = this.built ? this.wd.map(winding => winding.st) : [];
    this.wd = defs.map(([pinA, pinB, phase, sign], k) => ({ a: nodes[pinA], b: nodes[pinB], pa: pinA, pb: pinB, phase, sign, k, st: old[k] ?? new QState() }));
    this.nBranch = this.wd.length;
    this.gear = num(part, 'gear', 1);
    this.J = num(part, 'j', 5.4e-6); this.b = num(part, 'b', 1e-4);
    this.nr = num(part, 'steps', 200) / 4; this.tDetent = num(part, 't_detent', 0.02); this.tLoad = num(part, 't_load', 0) / this.gear;
    this.built = true;
  }
  get w() { return this.internal[0]; }
  get th() { return this.internal[1]; }
  ib(windingIndex: number) { return this.br + windingIndex; }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    const speedRow = row(this.w), angleRow = row(this.th);
    // Rotor::load: locked at the DC point, else J dw/dt + b w, dtheta / dt = w
    if (ctx.dc) { at(ctx, speedRow, speedRow, 1); at(ctx, angleRow, angleRow, 1); }
    else { at(ctx, speedRow, speedRow, this.b + ag0(ctx) * this.J); at(ctx, angleRow, angleRow, ag0(ctx)); at(ctx, angleRow, speedRow, -1); }
    // Coil::load: V(a) - V(b) - (r + ag0 l) i = hist of the flux l i (a tiny r keeps an ideal coil well posed at DC)
    for (const winding of this.wd) {
      const branchRow = this.ib(winding.k);
      at(ctx, row(winding.a), branchRow, 1); at(ctx, row(winding.b), branchRow, -1); at(ctx, branchRow, row(winding.a), 1); at(ctx, branchRow, row(winding.b), -1);
      at(ctx, branchRow, branchRow, -(Math.max(this.r, 1e-6) + ag0(ctx) * this.l));
    }
  }
  stampZ(ctx: Ctx) {
    if (!this.ok) return;
    if (!ctx.dc) { ctx.z[row(this.w)] -= this.stW.hist(ctx); ctx.z[row(this.th)] -= this.stTh.hist(ctx); }
    for (const winding of this.wd) ctx.z[this.ib(winding.k)] += winding.st.hist(ctx);
  }
  /** the engine's solution array (the x every Newton load reads): accept() and the pin currents are the solution's
   *  (engine.rs load_states_at_solution, Device::pin_currents) */
  xs: Float64Array | null = null;
  stampNL(ctx: Ctx) {
    this.xs = ctx.x;
    if (!this.ok || ctx.dc) return;
    const speedRow = row(this.w), angleRow = row(this.th), omega = nv(ctx, this.w), theta = nv(ctx, this.th), electricalAngle = this.nr * theta;
    const sinTe = Math.sin(electricalAngle), cosTe = Math.cos(electricalAngle), torqueConst = this.kt;
    const phaseCurrents = [0, 0];
    for (const winding of this.wd) phaseCurrents[winding.phase] += winding.sign * ctx.x[this.ib(winding.k)];
    for (const winding of this.wd) {
      const branchRow = this.ib(winding.k);
      // e = sign * phase EMF: eA = -kt w sin(te), eB = kt w cos(te)
      let emf: number, dEmfDw: number, dEmfDth: number;
      if (winding.phase === 0) { emf = -torqueConst * omega * sinTe; dEmfDw = -torqueConst * sinTe; dEmfDth = -torqueConst * omega * cosTe * this.nr; }
      else { emf = torqueConst * omega * cosTe; dEmfDw = torqueConst * cosTe; dEmfDth = -torqueConst * omega * sinTe * this.nr; }
      emf *= winding.sign; dEmfDw *= winding.sign; dEmfDth *= winding.sign;
      at(ctx, branchRow, speedRow, -dEmfDw); at(ctx, branchRow, angleRow, -dEmfDth);
      ctx.z[branchRow] += emf - dEmfDw * omega - dEmfDth * theta;
      // torque per winding current
      const torquePerCurrent = winding.sign * (winding.phase === 0 ? -torqueConst * sinTe : torqueConst * cosTe);
      at(ctx, speedRow, branchRow, -torquePerCurrent);
    }
    // T = kt (-iA sin + iB cos) - td sin(4 te): the current part is in the matrix, the theta part linearised here
    const torqueDerivative = this.nr * (torqueConst * (-phaseCurrents[0] * cosTe - phaseCurrents[1] * sinTe) - 4 * this.tDetent * Math.cos(4 * electricalAngle));
    at(ctx, speedRow, angleRow, -torqueDerivative);
    ctx.z[speedRow] += -this.tDetent * Math.sin(4 * electricalAngle) - torqueDerivative * theta;
    // coulomb(t_load, w, 0.05)
    if (this.tLoad !== 0) {
      const tanhW = Math.tanh(omega / 0.05), coulombTorque = this.tLoad * tanhW, coulombSlope = this.tLoad * (1 - tanhW * tanhW) / 0.05;
      at(ctx, speedRow, speedRow, coulombSlope);
      ctx.z[speedRow] -= coulombTorque - coulombSlope * omega;
    }
  }
  accept(ctx: Ctx) {
    if (!this.ok) { this.pinI = this.n.map(() => 0); return; }
    this.stW.accept(ctx, this.J * nv(ctx, this.w));
    this.stTh.accept(ctx, nv(ctx, this.th));
    for (const winding of this.wd) winding.st.accept(ctx, this.l * ctx.x[this.ib(winding.k)]);
    const solution = this.xs ?? ctx.x, pinCurrents = this.n.map(() => 0);
    for (const winding of this.wd) { const windingCurrent = solution[this.ib(winding.k)]; pinCurrents[winding.pa] += windingCurrent; pinCurrents[winding.pb] -= windingCurrent; }
    this.pinI = pinCurrents;
    this.om = solution[this.w - 1]; this.ang = solution[this.th - 1];
    // the torque readout (motors.rs Stepper): kt (-iA sin te + iB cos te) - t_detent sin 4 te at the output shaft
    const phaseCurrents = [0, 0];
    for (const winding of this.wd) phaseCurrents[winding.phase] += winding.sign * solution[this.ib(winding.k)];
    const electricalAngle = this.nr * this.ang;
    this.tq = (this.kt * (-phaseCurrents[0] * Math.sin(electricalAngle) + phaseCurrents[1] * Math.cos(electricalAngle)) - this.tDetent * Math.sin(4 * electricalAngle)) * this.gear;
  }
  om = 0; ang = 0; tq = 0;
  lte(ctx: Ctx, record: LteRec) {
    if (!this.ok) return;
    this.stW.rec(ctx, record, this.J * nv(ctx, this.w), false);
    this.stTh.rec(ctx, record, nv(ctx, this.th), false);
    for (const winding of this.wd) winding.st.rec(ctx, record, this.l * ctx.x[this.ib(winding.k)], true);
  }
  extra() {
    if (!this.ok) return null;
    return { angle: this.ang * 180 / Math.PI / this.gear, rpm: this.om * 60 / (2 * Math.PI) / this.gear, step: Math.round(this.ang * this.nr / (Math.PI / 2)), torque: this.tq };
  }
}

export const DEVICES: Record<string, DevCtor> = { stepper: Stepper };
export const DISCRETE: string[] = [];
/** motors.rs dc_info */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'stepper') return null;
  return part.variant === 'unipolar6' ? [[0, 1, 2], [3, 4, 5]] : part.variant === 'unipolar5' ? [[0, 1, 2, 3, 4]] : [[0, 1], [2, 3]];
}
