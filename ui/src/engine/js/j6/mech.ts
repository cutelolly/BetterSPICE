// encoder and solenoid: crates/bs-engine/src/devices/ext/mech.rs Encoder and Solenoid line for line.
// - encoder (3pin: A C B, 5pin: and the push switch S1 S2): two common.rs Contacts A-C and B-C (ron / roff over T_EDGE)
//   follow the shaft in quadrature, the position in electrical cycles e(t) = e0 + rate (t - t0) towards e1, ppr cycles per
//   turn; rpm spins it, a new pos turns it there one detent per 20 ms; every quarter-cycle boundary is a breakpoint, a
//   contact that closes bounces for `bounce`. A value set while running is Encoder::update (pos, rpm, bounce, push).
// - solenoid (+ -): a coil r with the flux L(x) i, L = l_out + (l_in - l_out) x / stroke, x the armature extrapolated
//   linearly inside a step; the armature moves between accepted points under 0.5 i^2 dL/dx against a spring set by i_pull and
//   i_release (semi-implicit Euler in sub-steps of t_move / 100, exact end stops), its mass from t_move at rated current; the
//   start of a stroke is located as an event, the step is t_move / 100 while it moves.
import type { BscPart } from '../../types';
import { Dev, at, row, ag0, qhist, recState, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, Contact } from '../j1/common';

/** mech.rs solenoid_travel, operation for operation: the plunger's travel time at rated voltage for mass m, from the
 *  current reaching i_pull to full stroke (RK4 on the flux linkage, x and v; 4000 steps of t_hint). NaN: never arrives. */
export function solenoidTravel(vRated: number, rCoil: number, stroke: number, lOut: number, dl: number, iPull: number, f0: number, k: number, m: number, tHint: number): number {
  const dt = tHint / 4000;
  const deriv = (y: number[]) => { const current = y[0] / (lOut + dl * y[1]); return [vRated - rCoil * current, y[2], (0.5 * current * current * dl - (f0 + k * y[1])) / m]; };
  let state = [lOut * iPull, 0, 0], time = 0;
  for (let iter = 0; iter < 400000; iter++) {
    const k1 = deriv(state);
    const advance = (delta: number[], scale: number) => [state[0] + scale * delta[0], state[1] + scale * delta[1], state[2] + scale * delta[2]];
    const k2 = deriv(advance(k1, 0.5 * dt)), k3 = deriv(advance(k2, 0.5 * dt)), k4 = deriv(advance(k3, dt));
    const next = [0, 1, 2].map(j => state[j] + dt / 6 * (k1[j] + 2 * k2[j] + 2 * k3[j] + k4[j]));
    if (next[1] >= stroke) return time + dt * (stroke - state[1]) / (next[1] - state[1]);
    if (next[1] < 0) return NaN;
    state = next; time += dt;
  }
  return NaN;
}
/** mech.rs solenoid_mass: the mass whose travel at rated voltage takes t_move (m <- m (t_move / T)^2), m0 if it never arrives. */
export function solenoidMass(vRated: number, rCoil: number, stroke: number, lOut: number, dl: number, iPull: number, f0: number, k: number, tMove: number, m0: number): number {
  let m = m0;
  for (let iter = 0; iter < 40; iter++) {
    const travelTime = solenoidTravel(vRated, rCoil, stroke, lOut, dl, iPull, f0, k, m, tMove);
    if (!(Number.isFinite(travelTime) && travelTime > 0)) return m0;
    const ratio = tMove / travelTime;
    m *= ratio * ratio;
    if (Math.abs(ratio - 1) < 1e-9) break;
  }
  return m;
}

const ENC_VARIANTS = ['3pin', '5pin'];
const SOL_VARIANTS = ['pull', 'push', 'valve', 'lock'];
/** common.rs T_EDGE: a contact moves over 1 us */
const T_EDGE = 1e-6;
/** one detent click takes 20 ms */
const T_CLICK = 20e-3;
const variantErr = (id: string, kind: string, variant: string, allowed: string[]) => ({ code: 'E_PARAM', message: `${id} (${kind}) variant ${variant} is unknown. Allowed values: ${allowed.join(', ')}.`, fix: `Set ${id} variant to one of ${allowed.join(', ')}.`, severity: 'error' as const });
const noModel = (dev: Dev) => ({ code: 'E_MODEL', message: `The JS live engine has no model for ${dev.part.type} variant ${dev.part.variant} with ${dev.n.length} pins (${dev.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' as const });

class Encoder extends Dev {
  spec: ParamSpec = {};
  perStep = true;
  ok = true; built = false;
  a = new Contact(0, 0, 2, 1e9, T_EDGE, false); b = new Contact(0, 0, 2, 1e9, T_EDGE, false); push: Contact | null = null;
  e0 = 0; t0 = 0; rate = 0; e1 = 0; cpd = 1; ppr = 20; bounce = 0; pos = 0; want: number | null = null; wantPush: boolean | null = null; tAcc = 0;
  setup() {
    const part = this.part, variant = part.variant, nets = this.n;
    if (variant !== undefined && !ENC_VARIANTS.includes(variant)) { this.ok = false; this.loadDiags = [variantErr(this.id, 'encoder', variant, ENC_VARIANTS)]; this.open = true; return; }
    this.ok = this.n.length === (variant === '5pin' ? 5 : 3);
    if (!this.ok) { this.loadDiags = [noModel(this)]; this.open = true; return; }
    if (this.built) { this.applyUpdate(part); return; }
    const ron = num(part, 'ron', 2), roff = num(part, 'roff', 1e9);
    this.cpd = num(part, 'ppr', 20) / num(part, 'detents', 20);
    this.pos = num(part, 'pos', 0);
    const electrical = this.pos * this.cpd, rpm = num(part, 'rpm', 0);
    this.rate = rpm / 60 * num(part, 'ppr', 20);
    const [closedA, closedB] = Encoder.closedAt(electrical);
    this.push = variant === '5pin' ? new Contact(nets[3], nets[4], ron, roff, T_EDGE, num(part, 'push', 0) >= 0.5) : null;
    this.a = new Contact(nets[0], nets[1], ron, roff, T_EDGE, closedA);
    this.b = new Contact(nets[2], nets[1], ron, roff, T_EDGE, closedB);
    this.e0 = electrical; this.t0 = 0; this.e1 = this.rate !== 0 ? Infinity : electrical;
    this.ppr = num(part, 'ppr', 20); this.bounce = num(part, 'bounce', 0); this.want = null; this.wantPush = null; this.tAcc = 0;
    this.built = true;
  }
  /** Encoder::update: a new pos turns the shaft there, rpm spins or stops it, bounce, the push switch */
  applyUpdate(part: BscPart) {
    const pos = num(part, 'pos', 0);
    if (pos !== this.pos) { this.pos = pos; this.want = pos; }
    const rpm = num(part, 'rpm', 0), rate = rpm / 60 * this.ppr, spinning = !Number.isFinite(this.e1);
    if (rpm !== 0 && (!spinning || Math.abs(rate - this.rate) > 1e-12)) {
      const electrical = this.eAt(this.tAcc);
      this.e0 = electrical; this.t0 = this.tAcc; this.rate = rate; this.e1 = Infinity;
    } else if (rpm === 0 && spinning) {
      const electrical = this.eAt(this.tAcc);
      this.e0 = electrical; this.e1 = electrical; this.rate = 0;
    }
    this.bounce = num(part, 'bounce', 0);
    if (this.push) this.wantPush = num(part, 'push', 0) >= 0.5;
  }
  /** (A-C closed, B-C closed) at electrical position e (cycles) */
  static closedAt(cycles: number): [boolean, boolean] {
    const phase = cycles - Math.floor(cycles), closedA = phase >= 0.25 && phase < 0.75;
    const phaseB = (phase - 0.25) - Math.floor(phase - 0.25), closedB = phaseB >= 0.25 && phaseB < 0.75;
    return [closedA, closedB];
  }
  eAt(time: number) {
    const electrical = this.e0 + this.rate * Math.max(time - this.t0, 0);
    if (Number.isFinite(this.e1)) return this.rate > 0 ? Math.min(electrical, this.e1) : this.rate < 0 ? Math.max(electrical, this.e1) : this.e1;
    return electrical;
  }
  stampA(c: Ctx) { if (this.ok) { this.a.stamp(c); this.b.stamp(c); this.push?.stamp(c); } }
  accept(c: Ctx) {
    if (!this.ok) return;
    const time = c.t;
    this.tAcc = time;
    let changed = false;
    if (this.want !== null) {
      const posWanted = this.want; this.want = null;
      const electrical = this.eAt(time), target = posWanted * this.cpd;
      this.e0 = electrical; this.t0 = time; this.e1 = target;
      const clicks = Math.max(Math.abs((target - electrical) / this.cpd), 1e-9);
      this.rate = (target - electrical) / (clicks * T_CLICK);
      changed = true;
    }
    if (this.wantPush !== null && this.push) { const pushWanted = this.wantPush; this.push.go(time, pushWanted, pushWanted ? this.bounce : 0); changed = true; }
    this.wantPush = null;
    // e slightly ahead so a contact flips on the breakpoint that reaches its edge
    const [closedA, closedB] = Encoder.closedAt(this.eAt(time + 1e-12));
    for (const [contact, closed] of [[this.a, closedA], [this.b, closedB]] as [Contact, boolean][]) {
      if (contact.closed() !== closed) { if (c.dc) contact.setNow(closed); else contact.go(time, closed, closed ? this.bounce : 0); changed = true; }
    }
    if (this.a.accept(time)) changed = true;
    if (this.b.accept(time)) changed = true;
    if (this.push && this.push.accept(time)) changed = true;
    if (changed) { this.changed = true; this.matrixChanged = true; }
    const iA = this.a.current(c), iB = this.b.current(c), pinCurrents = this.n.map(() => 0);
    pinCurrents[0] = iA; pinCurrents[2] = iB; pinCurrents[1] = -iA - iB;
    if (this.push) { const iPush = this.push.current(c); pinCurrents[3] = iPush; pinCurrents[4] = -iPush; }
    this.pinI = pinCurrents;
  }
  nextBreakpoint(time: number) {
    if (!this.ok) return Infinity;
    let breakpoint = Math.min(this.a.nextBreakpoint(time), this.b.nextBreakpoint(time));
    if (this.push) breakpoint = Math.min(breakpoint, this.push.nextBreakpoint(time));
    if (this.rate !== 0) {
      const electrical = this.eAt(time), moving = !Number.isFinite(this.e1) || Math.abs(this.e1 - electrical) > 1e-12;
      if (moving) {
        // the next quarter-cycle boundary in the direction of motion
        const quarter = 4 * electrical;
        let nextBoundary = (this.rate > 0 ? Math.floor(quarter + 1e-9) + 1 : Math.ceil(quarter - 1e-9) - 1) / 4;
        if (Number.isFinite(this.e1)) nextBoundary = this.rate > 0 ? Math.min(nextBoundary, this.e1) : Math.max(nextBoundary, this.e1);
        const tBoundary = this.t0 + (nextBoundary - this.e0) / this.rate;
        if (tBoundary > time) breakpoint = Math.min(breakpoint, tBoundary);
      }
    }
    return breakpoint;
  }
  extra() { return this.ok ? { pos: this.pos, angle: this.eAt(this.tAcc) * 360 / this.ppr } : null; }
  /** the contacts and the shaft change only at accepted points: nothing for a turned-down step to undo */
  snap(): any { return undefined; }
  unsnap(_s: any) {}
}

class Solenoid extends Dev {
  spec: ParamSpec = {};
  perStep = true; nBranch = 1;
  ok = true; built = false;
  r = 24; stroke = 5e-3; lOut = 20e-3; dl = 8; f0 = 0; k = 0; m = 1; x = 0; v = 0; tAcc = 0; tMove = 10e-3;
  q1 = 0; q2 = 0; c1 = 0;
  setup() {
    const part = this.part, variant = part.variant;
    if (variant !== undefined && !SOL_VARIANTS.includes(variant)) { this.ok = false; this.loadDiags = [variantErr(this.id, 'solenoid', variant, SOL_VARIANTS)]; this.open = true; this.nBranch = 0; return; }
    this.ok = this.n.length === 2;
    if (!this.ok) { this.loadDiags = [noModel(this)]; this.open = true; this.nBranch = 0; return; }
    // a value set on a built part rebuilds it with its state (live.rs set_param: Solenoid has no update)
    const prev = this.built ? this.save() : null;
    const vRated = num(part, 'v_rated', 12), r = num(part, 'r', 24), stroke = num(part, 'stroke', 5e-3);
    const lOut = num(part, 'l_out', 20e-3), lIn = num(part, 'l_in', 60e-3), dl = (lIn - lOut) / stroke;
    const iPull = num(part, 'i_pull', 0.7 * vRated / r), iRelease = num(part, 'i_release', 0.3 * vRated / r);
    const f0 = 0.5 * iPull * iPull * dl, k = (0.5 * iRelease * iRelease * dl - f0) / stroke, iRated = vRated / r;
    const forceNet = Math.max(0.5 * iRated * iRated * dl - f0, 1e-9), tMove = num(part, 't_move', 10e-3);
    Object.assign(this, { r, stroke, lOut, dl, f0, k, m: solenoidMass(vRated, r, stroke, lOut, dl, iPull, f0, k, tMove, forceNet * tMove * tMove / (2 * stroke)), x: 0, v: 0, tAcc: 0, tMove });
    if (prev) this.restore(prev);
    this.built = true;
  }
  xAt(time: number) { return Math.min(Math.max(this.x + this.v * Math.max(time - this.tAcc, 0), 0), this.stroke); }
  force(i: number, x: number) { return 0.5 * i * i * this.dl - (this.f0 + this.k * x); }
  l(time: number) { return this.lOut + this.dl * this.xAt(time); }
  i(c: Ctx) { return c.x[this.br]; }
  stampA(c: Ctx) {
    if (!this.ok) return;
    const branch = this.br, rowA = row(this.n[0]), rowB = row(this.n[1]);
    at(c, rowA, branch, 1); at(c, rowB, branch, -1); at(c, branch, rowA, 1); at(c, branch, rowB, -1);
    // tiny series resistance keeps an ideal coil well posed at DC
    at(c, branch, branch, -(Math.max(this.r, 1e-6) + ag0(c) * this.l(c.t)));
  }
  stampZ(c: Ctx) { if (this.ok) c.z[this.br] += qhist(c, this.q1, this.q2, this.c1); }
  event(c: Ctx) {
    // a stroke starts inside the step: land on its start (the step is not limited at rest)
    if (!this.ok || c.dc || this.v !== 0) return false;
    const current = this.i(c);
    return (this.x <= 0 && this.force(current, 0) > 0) || (this.x >= this.stroke && this.force(current, this.stroke) < 0);
  }
  accept(c: Ctx) {
    if (!this.ok) return;
    const current = this.i(c), elapsed = c.t - (c.tp ?? c.t);
    // the coil's flux history at the inductance of this step (the armature extrapolated to its end)
    const flux = this.l(c.t) * current;
    if (c.dc) { this.q1 = flux; this.q2 = flux; this.c1 = 0; }
    else { this.c1 = ag0(c) * flux + qhist(c, this.q1, this.q2, this.c1); this.q2 = this.q1; this.q1 = flux; }
    if (c.dc) {
      // steady state: in when the magnet beats the spring at either end
      const forceOut = this.force(current, 0), forceIn = this.force(current, this.stroke);
      this.x = forceOut > 0 || (this.x >= this.stroke && forceIn > 0) ? this.stroke : 0;
      this.v = 0;
    } else if (elapsed > 0) {
      // the step that starts a stroke can be long: the armature in sub-steps of t_move / 100 (at most 200)
      const steps = Math.min(Math.max(Math.ceil(elapsed / (this.tMove / 100)), 1), 200), dt = elapsed / steps;
      let pos = this.x, vel = this.v;
      for (let substep = 0; substep < steps; substep++) {
        const forceNow = this.force(current, pos);
        vel += forceNow / this.m * dt;
        pos += vel * dt;
        if (pos <= 0) { pos = 0; vel = Math.max(vel, 0); if (forceNow <= 0) vel = 0; }
        if (pos >= this.stroke) { pos = this.stroke; if (vel > 0) vel = 0; }
      }
      this.x = pos; this.v = vel;
    }
    this.tAcc = c.t;
    this.pinI = [current, -current];
  }
  /** the coil current at the last accepted point (the pull readout) */
  get iNow() { return this.pinI[0] ?? 0; }
  lte(c: Ctx, o: LteRec) { if (this.ok) { const flux = this.l(c.t) * this.i(c); recState(c, o, c.dc ? this.q1 : flux, ag0(c) * flux + qhist(c, this.q1, this.q2, this.c1), true); } }
  /** mech.rs step_limit: the stroke resolved while the armature moves, the circuit's step at an end stop */
  maxStep() { return this.ok && (this.v !== 0 || (this.x > 0 && this.x < this.stroke)) ? this.tMove / 100 : Infinity; }
  extra() { return this.ok ? { x: this.x * 1e3, state: this.x > 0.5 * this.stroke ? 1 : 0, force: 0.5 * this.iNow * this.iNow * this.dl, speed: this.v } : null; }
  save() { return this.ok ? [this.x, this.v, this.tAcc] : null; }
  restore(saved: any) { if (this.ok && Array.isArray(saved) && saved.length >= 3) { this.x = saved[0]; this.v = saved[1]; this.tAcc = saved[2]; } }
  snap(): any { return undefined; }
  unsnap(_s: any) {}
}

export const DEVICES: Record<string, DevCtor> = { encoder: Encoder, solenoid: Solenoid };
export const DISCRETE = ['encoder', 'solenoid'];
/** mech.rs dc_info: the solenoid's two pins, every encoder pin */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type === 'solenoid') return [[0, 1]];
  if (part.type === 'encoder') return [Array.from({ length: part.pins.length }, (_, pin) => pin)];
  return null;
}
