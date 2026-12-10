// Device models for the JS live engine. Backward-Euler companion models, Newton for junctions.
// Pin currents are reported INTO the part (docs/DEVICES.md).
import type { BscPart } from '../types';
import { gndDomain, regKind } from '../types';
import { pnjlim, pnjlimL } from './solver';
import { funcShape, shapeValue, type FuncShape } from '../funcgen';
import { squareShape, batteryVoc, batR, pwlRepeat, pwlLocal, otherWaveAt } from '../sourcewave';
import { wireGeom } from '../wiregeom';
import { Script, ScriptError } from './rhai';
import { engineValue } from '../format';
import { DioModel, type DioT } from './dioModel';

// the thermal voltage at 300.15 K, the Rust engine's num::VT (k / q x 300.15): 0.025852 (300 K) put every junction about 0.05 % off
export const VT = 1.38064852e-23 / 1.6021766208e-19 * 300.15;

export interface Ctx {
  S: number;
  A: Float64Array;
  z: Float64Array;
  x: Float64Array;
  t: number;
  dt: number;
  /** trapezoidal integration for C and L (else backward Euler) */
  trap?: boolean;
  /** Gear-2 (variable-step BDF2, engine.rs gear_c) weights [a0, a1, a2] of the step: dq/dt = a0 q + a1 q[-1] + a2 q[-2];
   *  undefined unless the step uses Gear-2 (the ringing guard's window), trap is then false */
  gear?: [number, number, number];
  /** a step of the DC operating point (Rust Mode::Dc / AcceptCtx dc) */
  dc?: boolean;
  /** the live max step (Rust LoadCtx max_step) */
  ms?: number;
  /** the solution and time at the start of this step (Rust AcceptCtx x_prev, t_prev) */
  xp?: Float64Array;
  tp?: number;
  /** the share of the independent sources of the DC solve's source stepping (Rust LoadCtx srcfact): 1 but there */
  sf?: number;
}

/** The integration states of a solved step (engine.rs States: q[0] and c[0]): every charge or flux of the parts with its
 *  value and its derivative (dq/dt, the current of a charge, the voltage of a flux) at the solution of the step, in the
 *  same order on every step. The engine keeps their history and estimates the truncation error from them (lte_step). */
export interface LteRec { q: number[]; c: number[]; flux: boolean[]; /** the states recorded so far (the arrays may be longer: the engine trims them) */ n?: number }
/** Record one state: charge or flux q and its derivative cq (0 at the DC point, as LoadCtx::integrate in Mode::Dc); `flux`
 *  for a flux (engine.rs StKind::Flux, whose derivative is a voltage), else a charge. */
export function recState(c: Ctx, o: LteRec, q: number, cq: number, flux = false) {
  // written in place (the engine records about every step; emptying the arrays first made them grow again each time)
  const k = o.n ?? o.q.length;
  o.q[k] = q; o.c[k] = c.dc ? 0 : cq; o.flux[k] = flux;
  if (o.n !== undefined) o.n = k + 1;
}
/** The integration rule of a step for a charge q with derivative cq: dq/dt = ag0 q + hist(q1, q2, c1), where q1, q2 are
 *  the charges of the last two accepted points and c1 the derivative at the last one (engine.rs LoadCtx::integrate):
 *  trapezoidal 2 / h, backward Euler 1 / h, Gear-2 its weights. */
export function ag0(c: Ctx) { return c.gear ? c.gear[0] : c.trap ? 2 / c.dt : 1 / c.dt; }
export function qhist(c: Ctx, q1: number, q2: number, c1: number) { return c.gear ? c.gear[1] * q1 + c.gear[2] * q2 : -ag0(c) * q1 - (c.trap ? c1 : 0); }

export const nv = (c: Ctx, n: number) => (n > 0 ? c.x[n - 1] : 0);
/** The stamp guard of the sparse LU (solver.ts Lu): while it is on, the mask marks the positions outside the pattern of
 *  A, and a stamp that leaves a nonzero at one of them is noted, so the engine knows whether the matrix it factors is
 *  zero there without reading every such position. Every write into a matrix in this file goes through gw() (each one is
 *  `A[i] += v` or `A[i] -= v`, then gw(A, i)); Lu.verify checks it in the tests. */
let GMASK: Uint8Array | null = null, GHIT = false;
export function guardOn(mask: Uint8Array | null) { GMASK = mask; GHIT = false; }
/** The guard off; whether a stamp left a nonzero outside the pattern since guardOn. */
export function guardOff(): boolean { GMASK = null; return GHIT; }
const gw = (A: Float64Array, i: number) => { if (GMASK !== null && GMASK[i] === 1 && A[i] !== 0) GHIT = true; };
/** Conductance g between nodes a and b. */
export function stG(c: Ctx, a: number, b: number, g: number) {
  const S = c.S, A = c.A;
  if (a > 0) { const i = (a - 1) * S + a - 1; A[i] += g; gw(A, i); }
  if (b > 0) { const i = (b - 1) * S + b - 1; A[i] += g; gw(A, i); }
  if (a > 0 && b > 0) { const i = (a - 1) * S + b - 1, j = (b - 1) * S + a - 1; A[i] -= g; gw(A, i); A[j] -= g; gw(A, j); }
}
/** Current i flowing from a to b inside the element (leaves node a, enters node b). */
export function stI(c: Ctx, a: number, b: number, i: number) {
  if (a > 0) c.z[a - 1] -= i;
  if (b > 0) c.z[b - 1] += i;
}
/** Transconductance: current gm*(V(cp)-V(cn)) flowing from a to b inside the element. */
export function stGm(c: Ctx, a: number, b: number, cp: number, cn: number, gm: number) {
  const S = c.S, A = c.A;
  const add = (r: number, col: number, v: number) => { if (r > 0 && col > 0) { const i = (r - 1) * S + col - 1; A[i] += v; gw(A, i); } };
  add(a, cp, gm); add(a, cn, -gm); add(b, cp, -gm); add(b, cn, gm);
}
/** Matrix entry by raw row/col index (0-based system rows). */
export const at = (c: Ctx, r: number, col: number, v: number) => { if (r >= 0 && col >= 0) { const A = c.A, i = r * c.S + col; A[i] += v; gw(A, i); } };
export const row = (n: number) => n - 1; // node -> system row (-1 for ground)

/** Highest source frequency (Hz): the WASM engine refuses more (crates/bs-engine/src/params.rs MAX_FREQ), the JS fallback must too. */
export const MAX_FREQ = 1e15;

export type ParamSpec = Record<string, { def: any; min?: number; max?: number; gt?: number; str?: boolean; unit?: string }>;

export abstract class Dev {
  /** stamps the matrix on every Newton iteration */
  nl = false;
  /** needs Newton iterations (rhs depends on the solution) */
  iter = false;
  /** matrix depends on state that changes between steps */
  perStep = false;
  nBranch = 0;
  br = -1;
  nInternal = 0;
  internal: number[] = [];
  pinI: number[];
  p: Record<string, any> = {};
  /** set by models that change their matrix in accept() */
  matrixChanged = false;
  /** a part this engine leaves open (no model for its variant, E_MODEL): it joins no nets for gmin (JsEngine weak nets) */
  open = false;
  events: string[] = [];
  /** extra diagnostics found while loading (e.g. E_SCRIPT compile errors) */
  loadDiags: { code: string; message: string; fix: string; severity?: 'error' | 'warning' }[] = [];
  /** set when the device cannot continue (runtime script error); the engine halts with this diag */
  fatal: { code: string; message: string; fix: string } | null = null;
  abstract spec: ParamSpec;

  constructor(public part: BscPart, public n: number[]) {
    this.pinI = n.map(() => 0);
  }
  get id() { return this.part.id; }

  init(): string[] {
    const errs: string[] = [];
    const src = this.part.p || {};
    for (const [k, s] of Object.entries(this.spec)) {
      let v = src[k] !== undefined ? src[k] : s.def;
      if (!s.str && typeof v === 'boolean') v = v ? 1 : 0;
      // an emptied text field is no value (Part::has): the default, as the engine
      if (!s.str && typeof v === 'string' && !v.trim()) v = s.def;
      if (!s.str && v !== undefined && v !== null && typeof v !== 'number' && !Array.isArray(v)) {
        // text reads as the engine reads it (params.rs part_value: "10k", "4k7" on a resistor), not as JS Number ("10k" was
        // "not a number" here and ran the default)
        const f = typeof v === 'string' ? engineValue(v, this.part.type, k) : Number(v);
        if (isNaN(f)) { errs.push(`${this.id}: ${k} = ${JSON.stringify(v)} is not a number.`); v = s.def; } else v = f;
      }
      if (typeof v === 'number') {
        const bad = !isFinite(v) && v !== Infinity ? true
          : (s.gt !== undefined && !(v > s.gt)) || (s.min !== undefined && v < s.min) || (s.max !== undefined && v > s.max);
        if (bad || isNaN(v)) {
          if (typeof v === 'number' && isFinite(v) && s.max !== undefined && v > s.max && k === 'freq') {
            // the WASM engine's wording (params.rs): "<id> parameter freq = 1e16 is out of range. Allowed values: 0 to 1e15."
            const fmt = (x: number) => (x === 0 || (Math.abs(x) >= 1e-3 && Math.abs(x) < 1e6) ? String(x) : x.toExponential().replace('e+', 'e'));
            errs.push(`${this.id} parameter ${k} = ${fmt(v)} is out of range. Allowed values: ${fmt(s.gt ?? s.min ?? 0)} to ${fmt(s.max)}.`);
            v = s.def;
            this.p[k] = v;
            continue;
          }
          const range = s.gt !== undefined ? `${k} > ${s.gt}` : [s.min !== undefined ? `${k} ≥ ${s.min}` : '', s.max !== undefined ? `${k} ≤ ${s.max}` : ''].filter(Boolean).join(' and ');
          errs.push(`${this.id}: ${k} = ${v} is invalid. Allowed range: ${range}.`);
          v = s.def;
        }
      }
      this.p[k] = v;
    }
    // the values were set by key: past a dozen V8 keeps such an object as a hash table, whose every read in the parts'
    // equations (an op-amp block's 5 evaluations a Newton iteration) costs a lookup; a copy has fixed fields, the same values
    this.p = { ...this.p };
    this.setup();
    return errs;
  }
  setup() {}
  stampA(_c: Ctx) {}
  stampZ(_c: Ctx) {}
  stampNL(_c: Ctx) {}
  /** After a Newton solve: update iteration variables, return the size of the change (0 = converged). */
  update(_c: Ctx): number { return 0; }
  /** The part follows engine.rs newton with the Rust device interface: limitLoad before its stamps, converged after the
   *  solve, instead of update(). */
  rust = false;
  /** Whether the part has a discrete state (an own event()): its accept() decides at the solution, so it keeps c.x. */
  get discrete(): boolean { return this.event !== Dev.prototype.event; }
  /** Whether the part gives frame extras (an own extra()). */
  get hasExtra(): boolean { return this.extra !== Dev.prototype.extra; }
  /** The limiting of the Rust part's load (Device::load): the solution in c.x limited against the point of the last load,
   *  kept as the point the next stamps linearise at. `pred`: the first iteration of a transient point takes the solution
   *  as it is (ngspice MODEINITPRED). Returns noncon, whether a junction was limited. */
  limitLoad(_c: Ctx, _pred: boolean): boolean { return false; }
  /** Device::converged at the solution in c.x (ngspice DEVconvTest: the currents predicted there from the last stamps'
   *  linearisation against the currents stamped), with the tolerances in CONV. */
  converged(_c: Ctx): boolean { return true; }
  /** The largest change of the part's pin voltages between two iterates (the worst part of an E_NEWTON message). */
  moved(c: Ctx, xo: Float64Array): number { let m = 0; for (const n of this.n) if (n > 0) m = Math.max(m, Math.abs(c.x[n - 1] - xo[n - 1])); return m; }
  accept(_c: Ctx) {}
  /** The part's integration states at the solution in c.x, before accept() (Rust: the charges and fluxes its load gave
   *  LoadCtx::integrate): what accept() would store, without storing it. With c.dc (the history frozen after the DC point,
   *  a start at rest or an edit) the charges the part holds, as uic_start records C ic. Parts without a charge or flux
   *  record nothing. */
  lte(_c: Ctx, _o: LteRec) {}
  /** Whether accept() would change a discrete state for the solution in c.x (Rust Device::event): the engine then cuts
   *  the step until it ends within EVENT_TOL of the crossing, so the state changes there and not at the end of the step. */
  event(_c: Ctx): boolean { return false; }
  /** Set by accept() when a discrete state changed (Rust accept returning true): the engine restarts the integration. */
  changed = false;
  /** accept() at the DC operating point (Rust AcceptCtx dc: true): no clock edges, no heating. */
  dcAccept(c: Ctx) { this.accept(c); }
  /** The next corner of this part's waveform after t (Rust Device::next_breakpoint): a step ends exactly there. */
  nextBreakpoint(_t: number): number { return Infinity; }
  /** The largest step this part allows (Rust Device::max_step). */
  maxStep(): number { return Infinity; }
  save(): any { return null; }
  restore(_s: any) {}
  /** The state a step the engine turns down (Newton failure, event, truncation error) goes back to: save() by default.
   *  A part whose restore() rebuilds its output edges at their end (a load or an edit) keeps them as they were here
   *  instead: a turned-down step must leave a transition in progress as it was (engine.rs keeps device state across a
   *  rejected step). */
  snap(): any { return this.save(); }
  unsnap(s: any) { this.restore(s); }
  /** Description of the iteration state for E_NEWTON messages. */
  nlDesc(c: Ctx): string { return this.n.map((n, i) => `pin ${i + 1} ${nv(c, n).toFixed(3)} V`).join(', '); }
  extra(): Record<string, number> | null { return null; }
}

/* ------------------------------------------------------------ passives */
class Res extends Dev {
  spec: ParamSpec = { r: { def: 1000, gt: 0 } };
  stampA(ctx: Ctx) { stG(ctx, this.n[0], this.n[1], 1 / this.p.r); }
  accept(ctx: Ctx) { const current = (nv(ctx, this.n[0]) - nv(ctx, this.n[1])) / this.p.r; this.pinI[0] = current; this.pinI[1] = -current; }
}
/** First symbol of an isolated ground domain: r_iso in parallel with c_iso (backward Euler) to the main ground.
 *  JsEngine creates it for one symbol per domain. */
export class IsoGnd extends Dev {
  spec: ParamSpec = { r_iso: { def: 1e9, gt: 0 }, c_iso: { def: 1e-11, min: 0 } };
  // passive.rs IsoGnd: c_iso is a Cap2, integrated by the engine's rule like every capacitor (trapezoidal; it was backward
  // Euler here), and one of the engine's integration states
  cs = new JCapState();
  stampA(ctx: Ctx) { stG(ctx, this.n[0], 0, 1 / this.p.r_iso + this.cs.k(ctx) * this.p.c_iso); }
  stampZ(ctx: Ctx) { if (this.p.c_iso > 0) stI(ctx, this.n[0], 0, this.cs.hist(ctx, this.p.c_iso * this.cs.v)); }
  accept(ctx: Ctx) {
    const voltage = nv(ctx, this.n[0]), capacitance = this.p.c_iso;
    this.cs.accept(ctx, capacitance * voltage, capacitance * this.cs.v, voltage);
    this.pinI[0] = voltage / this.p.r_iso + (capacitance > 0 ? this.cs.i : 0);
  }
  lte(ctx: Ctx, record: LteRec) { if (this.p.c_iso > 0) { const voltage = nv(ctx, this.n[0]); this.cs.rec(ctx, record, this.p.c_iso * voltage, this.p.c_iso * this.cs.v); } }
  save() { return [this.cs.v, this.cs.i]; }
  restore(state: any) { if (Array.isArray(state)) { this.cs.v = state[0]; this.cs.i = state[1] ?? 0; } }
}
class Pot extends Dev {
  spec: ParamSpec = { r: { def: 10000, gt: 0 }, pos: { def: 0.5, min: 0, max: 1 }, r_end: { def: undefined } };
  r1 = 0; r2 = 0;
  // Rust passive.rs pot_split: the taper of the variant (log, rlog, else linear) and the end resistance r_end (0.5 % of r
  // by default) on both sides; the JS split had no end resistance, so a 10 k pot at 0.7 was 7000 / 3000 ohm, not 7050 / 3050
  setup() {
    const position = Math.min(1, Math.max(0, this.p.pos)), totalResistance = this.p.r;
    const logTaper = (fraction: number) => (Math.pow(10, 2 * fraction) - 1) / 99;
    const variant = this.part.variant, fraction = variant === 'log' ? logTaper(position) : variant === 'rlog' ? 1 - logTaper(1 - position) : position;
    const endResistanceParam = Number(this.p.r_end), endResistance = Number.isFinite(endResistanceParam) && this.p.r_end !== undefined && this.p.r_end !== null && this.p.r_end !== '' ? Math.max(0, endResistanceParam) : 0.005 * totalResistance;
    this.r1 = Math.max(totalResistance * fraction + endResistance, 1e-3); this.r2 = Math.max(totalResistance * (1 - fraction) + endResistance, 1e-3);
  }
  stampA(ctx: Ctx) { stG(ctx, this.n[0], this.n[2], 1 / this.r1); stG(ctx, this.n[2], this.n[1], 1 / this.r2); }
  accept(ctx: Ctx) {
    const voltageA = nv(ctx, this.n[0]), voltageB = nv(ctx, this.n[1]), wiperVoltage = nv(ctx, this.n[2]);
    const current1 = (voltageA - wiperVoltage) / this.r1, current2 = (wiperVoltage - voltageB) / this.r2;
    this.pinI[0] = current1; this.pinI[1] = -current2; this.pinI[2] = current2 - current1;
  }
}
class Cap extends Dev {
  spec: ParamSpec = { c: { def: 1e-6, gt: 0 }, ic: { def: undefined }, esr: { def: 0, min: 0 } };
  /** vprev: the voltage of the capacitance itself (behind the ESR), iprev: its current, v2: its voltage one accepted point
   *  before vprev (Gear-2) */
  vprev = 0; iprev = 0; v2 = 0;
  /** `ic` seeds the voltage once: a later value edit (setParam re-runs setup) keeps the voltage the part holds. */
  seeded = false;
  setup() {
    this.p.c = capValue(this.part, this.p.c); if (!this.seeded && typeof this.p.ic === 'number') this.vprev = this.p.ic; this.seeded = true;
    // passive.rs Cap: the ESR is a resistor to an internal node (esr), the capacitance behind it (Newton tests that node as
    // engine.rs does; the ESR was folded into one Norton branch before)
    this.nInternal = this.p.esr > 0 ? 1 : 0;
  }
  /** the node the capacitance's upper plate sits on (after the ESR) */
  top() { return this.p.esr > 0 ? this.internal[0] : this.n[0]; }
  // trapezoidal (as the Rust engine integrates every capacitor); backward Euler only when the circuit asks for it (an ESR
  // used to switch this part to backward Euler, which damps ringing: an LC tank with a 0.1 ohm loss decayed in a few cycles
  // instead of hundreds); the capacitance's voltage vc = hist + k i: i = C (ag0 vc + (a1 vprev + a2 v2)) for Gear-2
  k(ctx: Ctx) { return ctx.gear ? 1 / (this.p.c * ctx.gear[0]) : ctx.trap ? ctx.dt / (2 * this.p.c) : ctx.dt / this.p.c; }
  geq(ctx: Ctx) { return 1 / this.k(ctx); }
  hist(ctx: Ctx) { return ctx.gear ? -(ctx.gear[1] * this.vprev + ctx.gear[2] * this.v2) / ctx.gear[0] : this.vprev + (ctx.trap ? this.k(ctx) * this.iprev : 0); }
  stampA(ctx: Ctx) {
    if (this.p.esr > 0) stG(ctx, this.n[0], this.top(), 1 / this.p.esr);
    stG(ctx, this.top(), this.n[1], this.geq(ctx));
  }
  stampZ(ctx: Ctx) { stI(ctx, this.top(), this.n[1], -this.geq(ctx) * this.hist(ctx)); }
  accept(ctx: Ctx) {
    const voltage = nv(ctx, this.top()) - nv(ctx, this.n[1]), historyScale = this.k(ctx), historyVoltage = this.hist(ctx);
    const current = this.geq(ctx) * (voltage - historyVoltage);
    this.v2 = this.vprev;
    this.vprev = historyVoltage + historyScale * current;
    this.iprev = current;
    this.pinI[0] = this.iprev; this.pinI[1] = -this.iprev;
  }
  /** passive.rs Cap2 / Cap: the charge C v of the capacitance itself (behind the ESR) and its current */
  lte(ctx: Ctx, record: LteRec) {
    const voltage = nv(ctx, this.top()) - nv(ctx, this.n[1]);
    if (ctx.dc) { recState(ctx, record, this.p.c * this.vprev, 0); return; }
    const historyVoltage = this.hist(ctx), current = this.geq(ctx) * (voltage - historyVoltage);
    recState(ctx, record, this.p.c * (historyVoltage + this.k(ctx) * current), current);
  }
  save() { return [this.vprev, this.iprev]; }
  restore(state: any) { if (Array.isArray(state)) { this.vprev = state[0]; this.iprev = state[1]; } else if (typeof state === 'number') this.vprev = state; }
}
class Ind extends Dev {
  spec: ParamSpec = { l: { def: 1e-3, gt: 0 }, ic: { def: undefined }, dcr: { def: 0, min: 0 } };
  /** iprev: the current, vprev: the voltage across the inductance itself (without the DCR drop, the flux's derivative),
   *  i2: the current one accepted point before iprev (Gear-2) */
  iprev = 0; vprev = 0; i2 = 0;
  /** `ic` seeds the current once: a later value edit (setParam re-runs setup) keeps the current the part carries. */
  seeded = false;
  /** passive.rs Ind: a branch current unknown (MNA), so Newton tests the current as engine.rs does (reltol of it plus
   *  abstol); the Norton companion before had no unknown for it */
  nBranch = 1;
  setup() { if (!this.seeded && typeof this.p.ic === 'number') this.iprev = this.p.ic; this.seeded = true; }
  // passive.rs Ind load: va - vb - (dcr + ag0 L) i = the flux history (trapezoidal, Gear-2 or backward Euler by the step)
  stampA(ctx: Ctx) {
    const [positiveRow, negativeRow] = this.n.map(row), branchRow = this.br;
    at(ctx, positiveRow, branchRow, 1); at(ctx, negativeRow, branchRow, -1); at(ctx, branchRow, positiveRow, 1); at(ctx, branchRow, negativeRow, -1); at(ctx, branchRow, branchRow, -(this.p.dcr + ag0(ctx) * this.p.l));
  }
  stampZ(ctx: Ctx) { ctx.z[this.br] += qhist(ctx, this.p.l * this.iprev, this.p.l * this.i2, this.vprev); }
  /** the flux's derivative at current i (LoadCtx::integrate of L i): ag0 L i + its history */
  vl(ctx: Ctx, current: number) { return ag0(ctx) * this.p.l * current + qhist(ctx, this.p.l * this.iprev, this.p.l * this.i2, this.vprev); }
  accept(ctx: Ctx) {
    const current = ctx.x[this.br], inductorVoltage = this.vl(ctx, current);
    this.i2 = this.iprev;
    this.iprev = current; this.vprev = inductorVoltage; this.pinI[0] = current; this.pinI[1] = -current;
  }
  /** passive.rs Ind: the flux L i and the voltage across the inductance (without the DCR drop) */
  lte(ctx: Ctx, record: LteRec) {
    const current = ctx.dc ? this.iprev : ctx.x[this.br];
    recState(ctx, record, this.p.l * current, ctx.dc ? 0 : this.vl(ctx, current), true);
  }
  save() { return [this.iprev, this.vprev, this.i2]; }
  restore(state: any) { if (Array.isArray(state)) { this.iprev = state[0]; this.vprev = state[1]; if (state.length >= 3) this.i2 = state[2]; } else if (typeof state === 'number') this.iprev = state; }
}
class Xfmr extends Dev {
  spec: ParamSpec = { lp: { def: 1e-3, gt: 0 }, ratio: { def: 1, gt: 0 }, k: { def: 0.999, min: 0, max: 0.99999 } };
  nBranch = 2;
  i1 = 0; i2 = 0;
  L1 = 0; L2 = 0; M = 0;
  // passive.rs Xfmr: the fluxes f1 = L1 i1 + M i2 and f2 = M i1 + L2 i2 are integration states (trapezoidal by the engine's
  // rule; this model was backward Euler), and a winding resistance of 1 uOhm keeps DC well posed
  f1 = new JFlux(); f2 = new JFlux();
  setup() { this.L1 = this.p.lp; this.L2 = this.p.lp * this.p.ratio * this.p.ratio; this.M = this.p.k * Math.sqrt(this.L1 * this.L2); }
  stampA(ctx: Ctx) {
    const [primaryPositive, primaryNegative, secondaryPositive, secondaryNegative] = this.n.map(row), primaryRow = this.br, secondaryRow = this.br + 1, integrationScale = this.f1.k(ctx), windingResistance = 1e-6;
    at(ctx, primaryPositive, primaryRow, 1); at(ctx, primaryNegative, primaryRow, -1); at(ctx, secondaryPositive, secondaryRow, 1); at(ctx, secondaryNegative, secondaryRow, -1);
    at(ctx, primaryRow, primaryPositive, 1); at(ctx, primaryRow, primaryNegative, -1); at(ctx, primaryRow, primaryRow, -(integrationScale * this.L1 + windingResistance)); at(ctx, primaryRow, secondaryRow, -integrationScale * this.M);
    at(ctx, secondaryRow, secondaryPositive, 1); at(ctx, secondaryRow, secondaryNegative, -1); at(ctx, secondaryRow, secondaryRow, -(integrationScale * this.L2 + windingResistance)); at(ctx, secondaryRow, primaryRow, -integrationScale * this.M);
  }
  stampZ(ctx: Ctx) { ctx.z[this.br] += this.f1.hist(ctx); ctx.z[this.br + 1] += this.f2.hist(ctx); }
  flux(ctx: Ctx): [number, number] { const primaryCurrent = ctx.x[this.br], secondaryCurrent = ctx.x[this.br + 1]; return [this.L1 * primaryCurrent + this.M * secondaryCurrent, this.M * primaryCurrent + this.L2 * secondaryCurrent]; }
  accept(ctx: Ctx) {
    this.i1 = ctx.x[this.br]; this.i2 = ctx.x[this.br + 1];
    const [primaryFlux, secondaryFlux] = this.flux(ctx);
    this.f1.accept(ctx, primaryFlux); this.f2.accept(ctx, secondaryFlux);
    this.pinI = [this.i1, -this.i1, this.i2, -this.i2];
  }
  lte(ctx: Ctx, record: LteRec) { const [primaryFlux, secondaryFlux] = this.flux(ctx); this.f1.rec(ctx, record, primaryFlux); this.f2.rec(ctx, record, secondaryFlux); }
  save() { return [this.i1, this.i2, this.f1.q, this.f1.v, this.f2.q, this.f2.v]; }
  restore(state: any) {
    if (!Array.isArray(state)) return;
    this.i1 = state[0]; this.i2 = state[1];
    if (state.length >= 6) [this.f1.q, this.f1.v, this.f2.q, this.f2.v] = state.slice(2, 6);
    else { this.f1.q = this.L1 * this.i1 + this.M * this.i2; this.f2.q = this.M * this.i1 + this.L2 * this.i2; this.f1.v = this.f2.v = 0; }
  }
}
class Switch extends Dev {
  spec: ParamSpec = { closed: { def: 1 }, ron: { def: 0.01, gt: 0 }, roff: { def: 1e9, gt: 0 } };
  g() { return this.p.closed ? 1 / this.p.ron : 1 / this.p.roff; }
  stampA(ctx: Ctx) { stG(ctx, this.n[0], this.n[1], this.g()); }
  accept(ctx: Ctx) { const current = (nv(ctx, this.n[0]) - nv(ctx, this.n[1])) * this.g(); this.pinI[0] = current; this.pinI[1] = -current; }
}
class Fuse extends Dev {
  spec: ParamSpec = { r: { def: undefined }, itrip: { def: undefined }, irated: { def: 1, gt: 0 }, i2t: { def: undefined }, imag: { def: undefined },
    k_body: { def: undefined }, tau_body: { def: undefined }, blown: { def: 0 }, replaced: { def: 0 }, r_hot: { def: undefined }, roff: { def: 1e9, gt: 0 }, t_arc: { def: 0, min: 0 } };
  blown = false;
  /** thermal.rs: the element's conductance follows an edge (1 closed, 0 open) over T_EDGE (1 us) or the arcing time t_arc,
   *  in log(g) between 1 / r_now and 1 / roff; r_now rises from r to r_hot x r (4) with the melting energy */
  edge = new Edge(1, 1e-6);
  rHot = 4;
  perStep = true;
  // Rust thermal.rs Fuse: a fuse with a variant follows its rating, irated, and its family (fuse_family): itrip
  // (very fast 1.6, fast 1.9, slow 1.9, breaker 1.3 x irated), melting I2t (0.15, 0.7, 6.5, 20 x irated^2), a time-lag
  // fuse's body node (k_body 0.3, tau_body 200 s); cold resistance 0.1 / irated^1.3; one thermal node: melting energy
  // W with tau = i2t / itrip^2 (never blows below itrip); without a variant (older documents) a fixed 10 mOhm that
  // blows at once above itrip (1 A). Replace fuse / Reset breaker counts `replaced` up: a blown fuse closes, cold.
  legacy = true; thermal = false; w = 0; wb = 0; i2 = 0; tau = 1; i2t = 1; imag = Infinity; k = 0; taub = 0;
  replaced: number | null = null; startsBlown = false;
  setup() {
    const variant = this.part.variant, ratedCurrent = this.p.irated;
    this.legacy = !variant; this.thermal = variant === 'thermal' || variant === 'thermostat';
    const hasParam = (key: string) => this.p[key] !== undefined && this.p[key] !== null;
    const family = variant === 'veryfast' ? [1.6, 0.15, 0, 0] : variant === 'fast' ? [1.9, 0.7, 0, 0] : variant === 'slow' ? [1.9, 6.5, 0.3, 200] : variant === 'breaker' ? [1.3, 20, 0, 0] : [1.5, 20, 0, 0];
    if (!hasParam('r')) this.p.r = this.legacy ? 0.01 : 0.1 / ratedCurrent ** 1.3;
    if (!hasParam('itrip')) this.p.itrip = this.legacy ? 1 : family[0] * ratedCurrent;
    this.i2t = hasParam('i2t') ? this.p.i2t : family[1] * ratedCurrent * ratedCurrent;
    this.tau = this.i2t / (this.p.itrip * this.p.itrip);
    this.imag = variant === 'breaker' ? (hasParam('imag') ? this.p.imag : 10 * ratedCurrent) : Infinity;
    this.taub = hasParam('tau_body') ? this.p.tau_body : family[3];
    this.k = this.legacy || this.thermal || !(this.taub > 0) ? 0 : Math.min(0.95, Math.max(0, hasParam('k_body') ? this.p.k_body : family[2]));
    const replacedCount = Number(this.p.replaced) || 0, startsBlown = Number(this.p.blown) >= 0.5;
    const arcTime = this.p.t_arc > 1e-6 ? this.p.t_arc : 1e-6;
    if (this.replaced === null) { this.blown = startsBlown; this.edge = new Edge(startsBlown ? 0 : 1, arcTime); }
    // a blown fuse is closed by Replace fuse (`replaced` counted up) or by taking "Starts blown" off, not by any other edit of the part
    else if ((replacedCount !== this.replaced || (this.startsBlown && !startsBlown)) && this.blown) { this.blown = false; this.w = 0; this.wb = 0; this.i2 = 0; this.matrixChanged = true; this.edge = new Edge(1, arcTime); }
    this.edge.tr = arcTime;
    this.replaced = replacedCount; this.startsBlown = startsBlown;
    this.rHot = this.legacy ? 1 : this.p.r_hot ?? 4;
  }
  rNow() { return this.p.r * (1 + (this.rHot - 1) * Math.min(this.w / this.i2t, 1)); }
  /** the conductance at time t (thermal.rs g_at) */
  g(time: number) { const edgeFraction = this.edge.value(time), logOn = -Math.log(this.rNow()), logOff = -Math.log(this.p.roff); return Math.exp(logOff + edgeFraction * (logOn - logOff)); }
  stampA(ctx: Ctx) { stG(ctx, this.n[0], this.n[1], this.g(ctx.t)); }
  nextBreakpoint(time: number) { return this.edge.nextBreakpoint(time); }
  /** element (w = C1 th1) and body (wb) after h s with the mean i^2 u as the source, exact two-node response */
  step2(stepSeconds: number, meanCurrentSquared: number) {
    const k = this.k, f = 1 - k, c1 = this.tau, c2 = this.taub / k;
    const a11 = -1 / (c1 * f), a12 = 1 / (c1 * f), a21 = 1 / (c2 * f), a22 = -(1 / f + 1 / k) / c2;
    const d1 = this.w / c1 - meanCurrentSquared, d2 = this.wb - k * meanCurrentSquared, tr = a11 + a22, det = a11 * a22 - a12 * a21;
    const disc = Math.sqrt(Math.max(0, 0.25 * tr * tr - det)), l1 = 0.5 * tr + disc, l2 = 0.5 * tr - disc, dl = l1 - l2;
    const e1 = Math.exp(l1 * stepSeconds), e2 = Math.exp(l2 * stepSeconds);
    const m11 = (e1 * (a11 - l2) - e2 * (a11 - l1)) / dl, m12 = (e1 - e2) * a12 / dl, m21 = (e1 - e2) * a21 / dl, m22 = (e1 * (a22 - l2) - e2 * (a22 - l1)) / dl;
    this.w = c1 * (meanCurrentSquared + m11 * d1 + m12 * d2); this.wb = k * meanCurrentSquared + m21 * d1 + m22 * d2;
  }
  /** thermal.rs Fuse::event: the current over itrip (legacy), the melting energy reaching i2t or a breaker's magnetic trip */
  event(ctx: Ctx) {
    if (this.blown || this.thermal) return false;
    const current = (nv(ctx, this.n[0]) - nv(ctx, this.n[1])) * this.g(ctx.t);
    if (this.legacy) return Math.abs(current) > this.p.itrip;
    if (Math.abs(current) >= this.imag) return true;
    const savedThermalState = [this.w, this.wb];
    this.heatStep(ctx, current * current);
    const meltEnergy = this.w;
    this.w = savedThermalState[0]; this.wb = savedThermalState[1];
    return meltEnergy >= this.i2t;
  }
  dcAccept(ctx: Ctx) {
    const current = (nv(ctx, this.n[0]) - nv(ctx, this.n[1])) * this.g(ctx.t);
    this.pinI[0] = current; this.pinI[1] = -current;
    if (this.blown || this.thermal || this.legacy) { this.i2 = this.blown ? 0 : current * current; return; }
    const steadyMeltEnergy = this.tau * current * current;
    if (steadyMeltEnergy >= this.i2t * (1 - 1e-9) || Math.abs(current) >= this.imag) {
      // thermal.rs: no steady state holds over the fusing current: the operating point is the instant the overload starts,
      // the element still cold, and the transient melts it after its I2t
      if (this.w !== 0 || this.wb !== 0) this.changed = true;
      this.w = 0; this.wb = 0;
    } else {
      if (Math.abs(steadyMeltEnergy - this.w) > 1e-9 * this.i2t) this.changed = true;
      this.w = steadyMeltEnergy; this.wb = this.k * current * current;
    }
    this.i2 = current * current;
  }
  heatStep(ctx: Ctx, currentSquared: number) {
    const stepSeconds = Math.max(0, ctx.dt);
    if (this.k > 0) this.step2(stepSeconds, 0.5 * (this.i2 + currentSquared));
    else { const decay = Math.exp(-stepSeconds / this.tau); this.w = this.w * decay + 0.5 * (this.i2 + currentSquared) * this.tau * (1 - decay); }
  }
  accept(ctx: Ctx) {
    const current = (nv(ctx, this.n[0]) - nv(ctx, this.n[1])) * this.g(ctx.t);
    this.pinI[0] = current; this.pinI[1] = -current;
    if (this.thermal) return;
    // a blown element cools (thermal.rs: w with i^2 = 0)
    if (this.blown) { if (!this.legacy) { this.heatStep(ctx, 0); } this.i2 = 0; return; }
    const currentSquared = current * current;
    if (!this.legacy) this.heatStep(ctx, currentSquared);
    this.i2 = currentSquared;
    const blow = this.legacy ? Math.abs(current) > this.p.itrip : Math.abs(current) >= this.imag || this.w >= this.i2t * (1 - 1e-9);
    if (blow) {
      this.blown = true; this.matrixChanged = true; this.changed = true;
      this.edge.go(ctx.t, 0);
      this.events.push(this.legacy ? `${this.id} blew at ${Math.abs(current).toPrecision(3)} A (itrip ${this.p.itrip} A).`
        : `${this.id} ${this.part.variant === 'breaker' ? 'tripped' : 'blew'} at ${Math.abs(current).toPrecision(3)} A (I²t ${this.w.toPrecision(3)} A²s).`);
    }
  }
  save() { return [this.blown, this.w, this.i2, this.wb, this.replaced]; }
  restore(state: any) {
    if (Array.isArray(state)) {
      // a rebuild after Replace fuse (`replaced` counted up since the state was kept): the new fuse, cold
      if (state.length > 4 && state[4] !== this.replaced) return;
      this.blown = !!state[0]; this.w = +state[1] || 0; this.i2 = +state[2] || 0; this.wb = +state[3] || 0;
    } else this.blown = !!state;
    this.edge = new Edge(this.blown ? 0 : 1, this.edge.tr);
  }
  snap() { return [this.save(), this.edge.clone()]; }
  unsnap(state: any) { this.restore(state[0]); this.edge = state[1].clone(); }
  extra() { return { blown: this.blown ? 1 : 0, w: Math.min(1, this.w / this.i2t) }; }
}
class VSwitch extends Dev {
  spec: ParamSpec = { von: { def: 1 }, voff: { def: 0 }, ron: { def: 0.01, gt: 0 }, roff: { def: 1e9, gt: 0 } };
  // passive.rs VSwitch: smooth in log(g) between voff and von, solved by Newton with the control voltage (its g and
  // dg/dvc in the same solve). The conductance used to be taken from the last accepted step, so the switch moved a step late.
  nl = true; iter = true;
  /** the voltages of the last linearisation (across, control) */
  lv = [NaN, NaN];
  /** (g, dg/dvc) at control voltage vc */
  g(controlVoltage: number): [number, number] {
    let span = this.p.von - this.p.voff;
    if (Math.abs(span) < 1e-9) span = span + 1e-30 < 0 ? -1e-9 : 1e-9;
    const normalizedControl = (controlVoltage - this.p.voff) / span, clampedControl = Math.max(0, Math.min(1, normalizedControl)), smoothStep = clampedControl * clampedControl * (3 - 2 * clampedControl);
    const smoothStepDerivative = normalizedControl >= 0 && normalizedControl <= 1 ? 6 * normalizedControl * (1 - normalizedControl) / span : 0;
    const logOn = -Math.log(this.p.ron), logOff = -Math.log(this.p.roff);
    const conductance = Math.exp(logOff + smoothStep * (logOn - logOff));
    return [conductance, conductance * (logOn - logOff) * smoothStepDerivative];
  }
  stampNL(ctx: Ctx) {
    const [positiveNode, negativeNode, controlPositive, controlNegative] = this.n;
    const voltageAcross = nv(ctx, positiveNode) - nv(ctx, negativeNode), controlVoltage = nv(ctx, controlPositive) - nv(ctx, controlNegative);
    const [conductance, conductanceDerivative] = this.g(controlVoltage), transconductance = conductanceDerivative * voltageAcross;
    stG(ctx, positiveNode, negativeNode, conductance);
    stGm(ctx, positiveNode, negativeNode, controlPositive, controlNegative, transconductance);
    stI(ctx, positiveNode, negativeNode, -transconductance * controlVoltage);
    this.lv = [voltageAcross, controlVoltage];
  }
  update(ctx: Ctx) {
    const voltageAcross = nv(ctx, this.n[0]) - nv(ctx, this.n[1]), controlVoltage = nv(ctx, this.n[2]) - nv(ctx, this.n[3]);
    // the Rust engine's Newton tolerance on both voltages: reltol 1e-3 of the larger value plus vntol 1 uV
    const change = Math.max(Math.abs(voltageAcross - this.lv[0]) / (1e-6 + 1e-3 * Math.max(Math.abs(voltageAcross), Math.abs(this.lv[0]))), Math.abs(controlVoltage - this.lv[1]) / (1e-6 + 1e-3 * Math.max(Math.abs(controlVoltage), Math.abs(this.lv[1]))));
    return change > 1 ? change : 0;
  }
  accept(ctx: Ctx) {
    const voltageAcross = nv(ctx, this.n[0]) - nv(ctx, this.n[1]), current = voltageAcross * this.g(nv(ctx, this.n[2]) - nv(ctx, this.n[3]))[0];
    this.pinI = [current, -current, 0, 0];
  }
}

/* ------------------------------------------------------------ sources */
/** A periodic source whose frequency (or period) is edited while running goes on from where it is in its cycle: its time is
 *  shifted so the angle (or the place in the period) stays, the same as Rust Wave::continue_from. Never edited: shift 0. */
function retuneShift(parameters: Record<string, number>, timeShift: number, key: string, newValue: number, time: number): number {
  const oldValue = parameters[key];
  if (!(oldValue > 0) || !(newValue > 0) || oldValue === newValue || !isFinite(oldValue + newValue + time) || !(time > (parameters.delay || 0))) return timeShift;
  return key === 'freq' ? oldValue * (time + timeShift) / newValue - time : newValue / oldValue * (time + timeShift) - time;
}
/** The next corner of a pulse after t (sources.rs Wave::next_breakpoint, Pulse). */
function pulseBp(parameters: { delay: number; rise: number; fall: number; width: number; period: number }, time: number): number {
  const { delay, rise, fall, width, period } = parameters;
  if (time < delay) return delay;
  if (!(period > 0)) return Infinity;
  const baseTime = delay + Math.floor((time - delay) / period) * period;
  for (const offset of [0, rise, rise + width, rise + width + fall, period, period + rise]) { const breakpoint = baseTime + offset; if (breakpoint > time) return breakpoint; }
  return baseTime + 2 * period;
}
/** The next corner of a PWL list after t (sources.rs Wave::next_breakpoint, Pwl). */
function pwlBp(points: [number, number][], delaySeconds: number, repeatStart: number | undefined, time: number): number {
  const localTime = time - delaySeconds, lastPointTime = points[points.length - 1][0];
  if (repeatStart !== undefined && localTime >= lastPointTime) {
    const repeatPeriod = lastPointTime - repeatStart, baseTime = lastPointTime + Math.floor((localTime - lastPointTime) / repeatPeriod) * repeatPeriod;
    for (const point of points) { if (point[0] < repeatStart) continue; const breakpoint = baseTime + (point[0] - repeatStart) + delaySeconds; if (breakpoint > time && point[0] > repeatStart) return breakpoint; }
    return baseTime + repeatPeriod + delaySeconds;
  }
  for (const point of points) if (point[0] > localTime) return point[0] + delaySeconds;
  return repeatStart !== undefined ? lastPointTime + delaySeconds : Infinity;
}
/** The corners and the step limit of a function-generator shape (a pulse, or a sine from its delay on). */
const shapeBp = (shape: FuncShape, time: number) => (shape.kind === 'pulse' ? pulseBp(shape, time) : time < shape.delay ? shape.delay : Infinity);
const shapeMax = (shape: FuncShape) => (shape.kind === 'pulse' ? (shape.period > 0 ? shape.period : Infinity) : shape.freq > 0 ? 1 / (20 * shape.freq) : Infinity);
abstract class VSrc extends Dev {
  tshift = 0;
  retune(key: string, newValue: number, time: number) { this.tshift = retuneShift(this.p, this.tshift, key, newValue, time); }
  nBranch = 1;
  abstract value(time: number): number;
  /** series resistance `rs` of a real source (0 = ideal): v(+) - v(-) - rs i = V */
  rs() { const resistance = Number(this.part.p?.rs); return isFinite(resistance) && resistance > 0 ? resistance : 0; }
  stampA(ctx: Ctx) {
    const positiveRow = row(this.n[0]), negativeRow = row(this.n[1]), branchRow = this.br;
    at(ctx, positiveRow, branchRow, 1); at(ctx, branchRow, positiveRow, 1); at(ctx, negativeRow, branchRow, -1); at(ctx, branchRow, negativeRow, -1);
    const seriesResistance = this.rs();
    if (seriesResistance) at(ctx, branchRow, branchRow, -seriesResistance);
  }
  stampZ(ctx: Ctx) { ctx.z[this.br] += this.value(ctx.t + this.tshift) * (ctx.sf ?? 1); }
  accept(ctx: Ctx) { const current = ctx.x[this.br]; this.pinI[0] = current; this.pinI[1] = -current; }
  /** the wave's own corner after its local time u (none for a DC source) */
  waveBp(_localTime: number): number { return Infinity; }
  nextBreakpoint(time: number) { return this.waveBp(time + this.tshift) - this.tshift; }
}
class Vdc extends VSrc { spec: ParamSpec = { v: { def: 5 } }; value() { return this.p.v; } }
// sine from `delay` on, holding its starting value before (Rust Wave::Sin)
const sinAt = (parameters: Record<string, number>, time: number) => parameters.theta
  ? parameters.offset + parameters.amp * Math.exp(-parameters.theta * Math.max(0, time - parameters.delay)) * Math.sin(2 * Math.PI * parameters.freq * Math.max(0, time - parameters.delay) + parameters.phase * Math.PI / 180)
  : parameters.offset + parameters.amp * Math.sin(2 * Math.PI * parameters.freq * Math.max(0, time - parameters.delay) + parameters.phase * Math.PI / 180);
const otherWave = (bscPart: BscPart): string | null => { const waveform = bscPart.p?.wave; return waveform === 'exp' || waveform === 'sffm' || waveform === 'am' ? waveform : null; };
/** sources.rs Wave breakpoints and step limits of a sine source: a sine's delay; an EXP's td1 and td2; SFFM / AM and a
 *  sine at 20 steps per period of their fastest frequency */
function sinBp(bscPart: BscPart, parameters: Record<string, any>, time: number): number {
  const waveform = otherWave(bscPart), partParameters = bscPart.p ?? {};
  if (waveform === 'exp') { const firstDelay = Math.max(0, Number(partParameters.td1 ?? 0) || 0), secondDelay = Math.max(firstDelay, partParameters.td2 !== undefined ? Number(partParameters.td2) : firstDelay + 1e-3); return firstDelay > time ? firstDelay : secondDelay > time ? secondDelay : Infinity; }
  if (waveform) return Infinity;
  return time < parameters.delay ? parameters.delay : Infinity;
}
function sinMax(bscPart: BscPart, parameters: Record<string, any>): number {
  const waveform = otherWave(bscPart), partParameters = bscPart.p ?? {}, readNumber = (key: string, defaultValue: number) => (partParameters[key] !== undefined && isFinite(Number(partParameters[key])) ? Number(partParameters[key]) : defaultValue);
  if (waveform === 'exp') return Infinity;
  if (waveform === 'sffm') { const carrierFrequency = readNumber('freq', 1e3); return carrierFrequency > 0 ? 1 / (20 * Math.max(carrierFrequency, readNumber('fs', 100))) : Infinity; }
  if (waveform === 'am') { const carrierFrequency = readNumber('freq', 1e3); return carrierFrequency > 0 ? 1 / (20 * Math.max(carrierFrequency, readNumber('fm', 100))) : Infinity; }
  return parameters.freq > 0 ? 1 / (20 * parameters.freq) : Infinity;
}
class Vsin extends VSrc {
  spec: ParamSpec = { amp: { def: 5 }, freq: { def: 50, min: 0, max: MAX_FREQ }, offset: { def: 0 }, phase: { def: 0 }, delay: { def: 0, min: 0 }, theta: { def: 0 } };
  value(time: number) { const waveform = otherWave(this.part); return waveform ? otherWaveAt(waveform, this.part.p ?? {}, time) : sinAt(this.p, time); }
  waveBp(localTime: number) { return sinBp(this.part, this.p, localTime); }
  maxStep() { return sinMax(this.part, this.p); }
}
function pulse(parameters: Record<string, number>, time: number) {
  const { v1, v2, delay, rise, fall, width, period } = parameters;
  if (time < delay) return v1;
  let localTime = time - delay;
  if (period > 0) localTime = localTime % period;
  if (localTime < rise) return v1 + (v2 - v1) * localTime / rise;
  if (localTime < rise + width) return v2;
  if (localTime < rise + width + fall) return v2 + (v1 - v2) * (localTime - rise - width) / fall;
  return v1;
}
class Vpulse extends VSrc {
  spec: ParamSpec = { v1: { def: 0 }, v2: { def: 5 }, delay: { def: 0, min: 0 }, rise: { def: 1e-9, gt: 0 }, fall: { def: 1e-9, gt: 0 }, width: { def: 5e-6, min: 0 }, period: { def: 1e-5, gt: 0 } };
  value(time: number) { return pulse(this.p, time); }
  waveBp(localTime: number) { return pulseBp(this.p as any, localTime); }
  maxStep() { return this.p.period; }
}
// function generator: the waveform comes from engine/funcgen.ts (shared with the inspector preview and the Rust engine)
const FUNC_SPEC = (currentSource: boolean): ParamSpec => ({
  wave: { def: 'square', str: true }, levels: { def: 'from0', str: true }, freq: { def: 1e3, gt: 0, max: MAX_FREQ },
  [currentSource ? 'ipp' : 'vpp']: { def: currentSource ? 2e-3 : 5 }, offset: { def: 0 }, duty: { def: 0.5, min: 0 },
  rise: { def: 1e-9, min: 0 }, fall: { def: 1e-9, min: 0 }, phase: { def: 0 }, delay: { def: 0, min: 0 },
});
// plain wire: an inductor with series resistance, both from the geometry (engine/wiregeom.ts = Rust wireseg.rs)
class Wireseg extends Ind {
  spec: ParamSpec = { len: { def: 1, gt: 0 }, mm2: { def: undefined }, awg: { def: undefined }, d: { def: undefined }, material: { def: 'cu', str: true }, temp: { def: 20 }, l: { def: 1e-6 }, dcr: { def: 0 }, ic: { def: undefined } };
  setup() { const geometry = wireGeom(this.part.p ?? {}); if (geometry.ok) { this.p.l = geometry.l; this.p.dcr = geometry.r; } super.setup(); }
}
// rise / fall unset keep the generator's own defaults (sources.rs Wave::func: a square's 1 ns edges, a sawtooth's fall of
// period / 1000): the spec's 1 ns default made every sawtooth fall in 1 ns
class Vfunc extends VSrc {
  spec = FUNC_SPEC(false);
  private sh: FuncShape | null = null; private shp: unknown = null;
  // init() runs again after a live edit (the same p object): the shape is rebuilt then
  setup() { this.shp = null; }
  shape() { if (this.shp !== this.p) { this.shp = this.p; this.sh = funcShape({ ...this.part.p, ...this.p, wave: this.part.p?.wave, rise: this.part.p?.rise, fall: this.part.p?.fall }, this.part.variant); } return this.sh!; }
  value(time: number) { return shapeValue(this.shape(), time); }
  waveBp(localTime: number) { return shapeBp(this.shape(), localTime); }
  maxStep() { return shapeMax(this.shape()); }
}
function pwl(points: any, time: number): number {
  if (!Array.isArray(points) || !points.length) return 0;
  if (time <= points[0][0]) return +points[0][1];
  for (let pointIndex = 1; pointIndex < points.length; pointIndex++) {
    const [nextTime, nextValue] = points[pointIndex];
    if (time <= nextTime) { const [previousTime, previousValue] = points[pointIndex - 1]; return nextTime > previousTime ? previousValue + (nextValue - previousValue) * (time - previousTime) / (nextTime - previousTime) : nextValue; }
  }
  return +points[points.length - 1][1];
}
class Vpwl extends VSrc {
  spec: ParamSpec = { points: { def: [[0, 0]], str: true }, td: { def: 0 }, r: { def: undefined } };
  private list: [number, number][] = [[0, 0]];
  private rep: number | undefined;
  setup() {
    const parsedPoints = Array.isArray(this.p.points) ? this.p.points.filter((point: any) => Array.isArray(point) && point.length >= 2).map((point: any) => [+point[0], +point[1]] as [number, number]) : [];
    this.list = parsedPoints.length ? parsedPoints.sort((first: [number, number], second: [number, number]) => first[0] - second[0]) : [[0, 0]];
    this.rep = pwlRepeat(this.list, this.p.r);
  }
  value(time: number) { return pwl(this.list, pwlLocal(time, this.list, +this.p.td || 0, this.rep)); }
  waveBp(localTime: number) { return pwlBp(this.list, +this.p.td || 0, this.rep, localTime); }
}
class Battery extends Dev {
  spec: ParamSpec = { v: { def: undefined }, r: { def: undefined }, soc: { def: undefined }, cells: { def: undefined }, capacity_ah: { def: 2, gt: 0 }, r1: { def: undefined }, c1: { def: undefined } };
  // without a chemistry (variant): a fixed `v` (3.7 V) behind `r` (Rust: a voltage source). With one, board.rs Battery: the
  // open-circuit voltage of the chemistry table (or the part's `ocv` curve) at the state of charge, which the current
  // moves (capacity_ah), behind r and the polarisation network r1 || c1 (exact over a step); `v` pins the voltage.
  chem = false; r = 0.05; r1 = 0.02; c1 = 2000; capAs = 7200; soc = 0.8; socParam: number | undefined = undefined; vFixed: number | null = null;
  vp = 0; iAcc = 0; gLast = 0; emfLast = 0;
  setup() {
    const { v, soc, cells, r } = this.p, chemistry = this.part.variant;
    this.chem = chemistry !== undefined;
    this.r = Math.max(1e-4, r ?? batR(chemistry));
    if (!this.chem) { this.p.v = batteryVoc(chemistry, { v, soc, cells, ocv: this.part.p?.ocv }).v; this.p.r = this.r; return; }
    this.r1 = Math.max(0, this.p.r1 ?? 0.02); this.c1 = Math.max(0, this.p.c1 ?? 2000);
    this.capAs = this.p.capacity_ah * 3600;
    this.vFixed = v !== undefined && v !== null && v !== '' ? Number(v) : null;
    // a live edit of another key keeps the charge (board.rs update: only an edited soc sets it)
    const initialSoc = soc ?? 0.8;
    if (initialSoc !== this.socParam) { this.socParam = initialSoc; this.soc = Math.min(1, Math.max(0, initialSoc)); }
  }
  ocv(stateOfCharge: number) {
    if (this.vFixed !== null) return this.vFixed;
    const { cells } = this.p;
    return batteryVoc(this.part.variant, { soc: Math.min(1, Math.max(0, stateOfCharge)), cells, ocv: this.part.p?.ocv }).v;
  }
  decay(stepSeconds: number) { const tau = this.r1 * this.c1; return stepSeconds > 0 && tau > 0 ? Math.exp(-stepSeconds / tau) : 0; }
  ge(ctx: Ctx) { const decayFactor = ctx.dc ? 0 : this.decay(ctx.dt); return [1 / (this.r + this.r1 * (1 - decayFactor)), decayFactor]; }
  // Norton equivalent: emf / r in parallel with r
  stampA(ctx: Ctx) { stG(ctx, this.n[0], this.n[1], this.chem ? this.ge(ctx)[0] : 1 / this.p.r); }
  stampZ(ctx: Ctx) {
    if (!this.chem) { stI(ctx, this.n[1], this.n[0], this.p.v * (ctx.sf ?? 1) / this.p.r); return; }
    const [conductance, decayFactor] = this.ge(ctx), sourceVoltage = this.ocv(this.soc) * (ctx.sf ?? 1) + this.vp * decayFactor;
    this.gLast = conductance; this.emfLast = sourceVoltage;
    stI(ctx, this.n[1], this.n[0], conductance * sourceVoltage);
  }
  accept(ctx: Ctx) {
    if (!this.chem) { const current = (nv(ctx, this.n[0]) - nv(ctx, this.n[1]) - this.p.v) / this.p.r; this.pinI[0] = current; this.pinI[1] = -current; return; }
    // current into + (charging positive), of the solution's branch
    const current = (nv(ctx, this.n[0]) - nv(ctx, this.n[1]) - this.emfLast) * this.gLast, stepSeconds = ctx.dt;
    const decayFactor = ctx.dc ? 0 : this.decay(stepSeconds);
    this.vp = this.vp * decayFactor + current * this.r1 * (1 - decayFactor);
    if (!ctx.dc && stepSeconds > 0 && this.vFixed === null) this.soc = Math.min(1, Math.max(0, this.soc + 0.5 * (current + this.iAcc) * stepSeconds / this.capAs));
    this.iAcc = current;
    this.pinI[0] = current; this.pinI[1] = -current;
  }
  save() { return [this.soc, this.iAcc, this.vp]; }
  restore(state: any) { if (Array.isArray(state) && state.length >= 3) { [this.soc, this.iAcc, this.vp] = state; } }
  extra() { return this.chem ? { soc: this.soc } : null; }
}
abstract class ISrc extends Dev {
  tshift = 0;
  retune(key: string, newValue: number, time: number) { this.tshift = retuneShift(this.p, this.tshift, key, newValue, time); }
  abstract value(time: number): number;
  cur = 0;
  /** parallel (output) resistance `rp` of a real current source (0 = ideal) */
  rp() { const resistance = Number(this.part.p?.rp); return isFinite(resistance) && resistance > 0 ? resistance : 0; }
  stampA(ctx: Ctx) { const parallelResistance = this.rp(); if (parallelResistance) stG(ctx, this.n[0], this.n[1], 1 / parallelResistance); }
  // current leaves the + pin into the circuit: flows - -> + inside the source
  stampZ(ctx: Ctx) { this.cur = this.value(ctx.t + this.tshift) * (ctx.sf ?? 1); stI(ctx, this.n[1], this.n[0], this.cur); }
  waveBp(_localTime: number): number { return Infinity; }
  nextBreakpoint(time: number) { return this.waveBp(time + this.tshift) - this.tshift; }
  accept(ctx: Ctx) {
    const parallelResistance = this.rp(), resistorCurrent = parallelResistance ? (nv(ctx, this.n[0]) - nv(ctx, this.n[1])) / parallelResistance : 0;
    this.pinI[0] = resistorCurrent ? -this.cur + resistorCurrent : -this.cur; this.pinI[1] = resistorCurrent ? this.cur - resistorCurrent : this.cur;
  }
}
class Idc extends ISrc { spec: ParamSpec = { i: { def: 1e-3 } }; value() { return this.p.i; } }
class Isin extends ISrc {
  spec: ParamSpec = { amp: { def: 1e-3 }, freq: { def: 50, min: 0, max: MAX_FREQ }, offset: { def: 0 }, phase: { def: 0 }, delay: { def: 0, min: 0 }, theta: { def: 0 } };
  value(time: number) { const waveform = otherWave(this.part); return waveform ? otherWaveAt(waveform, this.part.p ?? {}, time, true) : sinAt(this.p, time); }
  waveBp(localTime: number) { return sinBp(this.part, this.p, localTime); }
  maxStep() { return sinMax(this.part, this.p); }
}
class Vsquare extends VSrc {
  spec: ParamSpec = { vlo: { def: 0 }, vhi: { def: 5 }, freq: { def: 1e3, gt: 0, max: MAX_FREQ }, duty: { def: 0.5, min: 0 }, rise: { def: 1e-9, min: 0 }, fall: { def: 1e-9, min: 0 }, delay: { def: 0, min: 0 } };
  private sh: FuncShape | null = null; private shp: unknown = null;
  // rise / fall unset keep the 1 ns edge (the spec's default would otherwise count as set); init() runs again after a live edit
  setup() { this.shp = null; }
  shape() { if (this.shp !== this.p) { this.shp = this.p; this.sh = squareShape({ ...this.p, rise: this.part.p?.rise, fall: this.part.p?.fall }); } return this.sh!; }
  value(time: number) { return shapeValue(this.shape(), time); }
  waveBp(localTime: number) { return shapeBp(this.shape(), localTime); }
  maxStep() { return shapeMax(this.shape()); }
}
class Ifunc extends ISrc {
  spec = FUNC_SPEC(true);
  private sh: FuncShape | null = null; private shp: unknown = null;
  // init() runs again after a live edit (the same p object): the shape is rebuilt then
  setup() { this.shp = null; }
  shape() { if (this.shp !== this.p) { this.shp = this.p; this.sh = funcShape({ ...this.part.p, ...this.p, wave: this.part.p?.wave, rise: this.part.p?.rise, fall: this.part.p?.fall }, this.part.variant, true); } return this.sh!; }
  value(time: number) { return shapeValue(this.shape(), time); }
  waveBp(localTime: number) { return shapeBp(this.shape(), localTime); }
  maxStep() { return shapeMax(this.shape()); }
}
/** output limits of a controlled source (keys `lo` / `hi`: vmin vmax, or imin imax); null when it sets neither */
function outLimits(parameters: Record<string, any>, lowerKey: string, upperKey: string): [number, number] | null {
  const hasLimit = (key: string) => parameters[key] !== undefined && parameters[key] !== null && parameters[key] !== '' && isFinite(Number(parameters[key]));
  if (!hasLimit(lowerKey) && !hasLimit(upperKey)) return null;
  const lowerValue = hasLimit(lowerKey) ? Number(parameters[lowerKey]) : -Infinity, upperValue = hasLimit(upperKey) ? Number(parameters[upperKey]) : Infinity;
  return [Math.min(lowerValue, upperValue), Math.max(lowerValue, upperValue)];
}
class Vcvs extends Dev {
  spec: ParamSpec = { gain: { def: 1 } };
  nBranch = 1;
  lim: [number, number] | null = null; sat = 0;
  setup() { this.lim = outLimits(this.part.p ?? {}, 'vmin', 'vmax'); this.nl = this.iter = !!this.lim; }
  stampA(ctx: Ctx) {
    const [positiveRow, negativeRow, controlPositive, controlNegative] = this.n.map(row), outputRow = this.br, gain = this.p.gain;
    at(ctx, positiveRow, outputRow, 1); at(ctx, negativeRow, outputRow, -1);
    at(ctx, outputRow, positiveRow, 1); at(ctx, outputRow, negativeRow, -1);
    if (!this.lim) { at(ctx, outputRow, controlPositive, -gain); at(ctx, outputRow, controlNegative, gain); }
  }
  // limited: the gain terms (in range) or the bound (saturated) are chosen from the last iterate
  stampNL(ctx: Ctx) {
    const [, , controlPositive, controlNegative] = this.n.map(row), gain = this.p.gain;
    if (this.sat === 0) { at(ctx, this.br, controlPositive, -gain); at(ctx, this.br, controlNegative, gain); } else ctx.z[this.br] += this.sat > 0 ? this.lim![1] : this.lim![0];
  }
  update(ctx: Ctx) {
    const linearOutput = this.p.gain * (nv(ctx, this.n[2]) - nv(ctx, this.n[3]));
    const saturation = linearOutput > this.lim![1] ? 1 : linearOutput < this.lim![0] ? -1 : 0, stateChanged = saturation !== this.sat ? 1 : 0;
    this.sat = saturation;
    return stateChanged;
  }
  accept(ctx: Ctx) { const current = ctx.x[this.br]; this.pinI = [current, -current, 0, 0]; }
}
class Vccs extends Dev {
  spec: ParamSpec = { gm: { def: 1e-3 } };
  lim: [number, number] | null = null; sat = 0;
  setup() { this.lim = outLimits(this.part.p ?? {}, 'imin', 'imax'); this.nl = this.iter = !!this.lim; }
  stampA(ctx: Ctx) { if (!this.lim) stGm(ctx, this.n[0], this.n[1], this.n[2], this.n[3], this.p.gm); }
  stampNL(ctx: Ctx) {
    if (this.sat === 0) stGm(ctx, this.n[0], this.n[1], this.n[2], this.n[3], this.p.gm);
    else stI(ctx, this.n[0], this.n[1], this.sat > 0 ? this.lim![1] : this.lim![0]);
  }
  update(ctx: Ctx) {
    const linearOutput = this.p.gm * (nv(ctx, this.n[2]) - nv(ctx, this.n[3]));
    const saturation = linearOutput > this.lim![1] ? 1 : linearOutput < this.lim![0] ? -1 : 0, stateChanged = saturation !== this.sat ? 1 : 0;
    this.sat = saturation;
    return stateChanged;
  }
  accept(ctx: Ctx) { let current = this.p.gm * (nv(ctx, this.n[2]) - nv(ctx, this.n[3])); if (this.lim) current = Math.min(this.lim[1], Math.max(this.lim[0], current)); this.pinI = [current, -current, 0, 0]; }
}
/** CCVS (H): V(+, −) = rt · I(sense); the sense port s+ -> s− is a 0 V branch (bs-engine sources.rs Ccvs). */
class Ccvs extends Dev {
  spec: ParamSpec = { rt: { def: 1000 } };
  nBranch = 2;
  stampA(ctx: Ctx) {
    const [positiveRow, negativeRow, sensePositive, senseNegative] = this.n.map(row), senseRow = this.br, outputRow = this.br + 1;
    at(ctx, sensePositive, senseRow, 1); at(ctx, senseNegative, senseRow, -1); at(ctx, senseRow, sensePositive, 1); at(ctx, senseRow, senseNegative, -1);
    at(ctx, positiveRow, outputRow, 1); at(ctx, negativeRow, outputRow, -1); at(ctx, outputRow, positiveRow, 1); at(ctx, outputRow, negativeRow, -1); at(ctx, outputRow, senseRow, -this.p.rt);
  }
  accept(ctx: Ctx) { const outputCurrent = ctx.x[this.br + 1], senseCurrent = ctx.x[this.br]; this.pinI = [outputCurrent, -outputCurrent, senseCurrent, -senseCurrent]; }
}
/** CCCS (F): gain · I(sense) flows into + through the part to − (as a VCCS); the sense port is a 0 V branch. */
class Cccs extends Dev {
  spec: ParamSpec = { gain: { def: 1 } };
  nBranch = 1;
  stampA(ctx: Ctx) {
    const [positiveRow, negativeRow, sensePositive, senseNegative] = this.n.map(row), senseRow = this.br, gain = this.p.gain;
    at(ctx, sensePositive, senseRow, 1); at(ctx, senseNegative, senseRow, -1); at(ctx, senseRow, sensePositive, 1); at(ctx, senseRow, senseNegative, -1);
    at(ctx, positiveRow, senseRow, gain); at(ctx, negativeRow, senseRow, -gain);
  }
  accept(ctx: Ctx) { const senseCurrent = ctx.x[this.br], outputCurrent = this.p.gain * senseCurrent; this.pinI = [outputCurrent, -outputCurrent, senseCurrent, -senseCurrent]; }
}
/* ------------------------------------------------------------ POLY sources (bs-engine devices/poly.rs) */
const SI: Record<string, number> = { f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, m: 1e-3, k: 1e3, meg: 1e6, g: 1e9, t: 1e12 };
/** The coefficients of a `poly` value: a list of numbers or text separated by spaces and commas (SI suffixes allowed). */
export function polyCoef(rawValue: unknown): number[] | null {
  const coefficientItems = Array.isArray(rawValue) ? rawValue : typeof rawValue === 'string' ? rawValue.split(/[\s,;]+/).filter(Boolean) : typeof rawValue === 'number' ? [rawValue] : null;
  if (!coefficientItems) return null;
  const coefficients: number[] = [];
  for (const item of coefficientItems) {
    let coefficient = typeof item === 'number' ? item : NaN;
    if (typeof item === 'string') { const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(meg|[fpnuµmkgt])?$/i.exec(item.trim()); if (match) coefficient = parseFloat(match[1]) * (match[2] ? SI[match[2].toLowerCase()] : 1); }
    if (!isFinite(coefficient)) return null;
    coefficients.push(coefficient);
  }
  return coefficients;
}
/** Exponents of the first `count` monomials of `dim` variables in ngspice's order. */
function polyTerms(dimension: number, termCount: number): number[][] {
  const exponents = (variableCount: number, totalDegree: number): number[][] => {
    if (variableCount === 1) return [[totalDegree]];
    const monomials: number[][] = [];
    for (let firstExponent = totalDegree; firstExponent >= 0; firstExponent--) for (const remainingExponents of exponents(variableCount - 1, totalDegree - firstExponent)) monomials.push([firstExponent, ...remainingExponents]);
    return monomials;
  };
  const monomials: number[][] = [];
  for (let degree = 0; monomials.length < termCount; degree++) monomials.push(...exponents(dimension, degree));
  return monomials.slice(0, termCount);
}
const polyWants = (parameters: Record<string, any>) => parameters.poly !== undefined && parameters.poly !== null && String(parameters.poly).trim() !== '';
/** E, G, F, H with `poly` coefficients of one to four controls (the extra controls are the extra pin pairs): the output is the
 *  polynomial of the control voltages (E, G) or sense currents (F, H), linearised at the last iterate. */
class PolySrc extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true;
  coef: number[] = [];
  terms: number[][] = [];
  dim = 1;
  xl: number[] = [];
  g: number[] = [];
  c0 = 0;
  setup() {
    const partType = this.part.type;
    this.dim = Math.max(1, Math.min(4, Math.floor((this.n.length - 2) / 2)));
    this.coef = polyCoef(this.part.p?.poly) ?? [];
    this.terms = polyTerms(this.dim, this.coef.length);
    this.xl = new Array(this.dim).fill(0);
    this.g = new Array(this.dim).fill(0);
    this.nBranch = (partType === 'vcvs' ? 1 : partType === 'vccs' ? 0 : partType === 'cccs' ? this.dim : this.dim + 1);
  }
  private sensed() { return this.part.type === 'ccvs' || this.part.type === 'cccs'; }
  private volt() { return this.part.type === 'vcvs' || this.part.type === 'ccvs'; }
  private ctl(ctx: Ctx, controlIndex: number) { return this.sensed() ? ctx.x[this.br + controlIndex] : nv(ctx, this.n[2 + 2 * controlIndex]) - nv(ctx, this.n[3 + 2 * controlIndex]); }
  private eval(controlValues: number[]) {
    let polynomialValue = 0; this.g.fill(0);
    this.coef.forEach((coefficient, termIndex) => {
      const exponents = this.terms[termIndex];
      let termValue = coefficient; for (let variableIndex = 0; variableIndex < this.dim; variableIndex++) termValue *= Math.pow(controlValues[variableIndex], exponents[variableIndex]);
      polynomialValue += termValue;
      for (let variableIndex = 0; variableIndex < this.dim; variableIndex++) {
        if (!exponents[variableIndex]) continue;
        let derivative = coefficient * exponents[variableIndex] * Math.pow(controlValues[variableIndex], exponents[variableIndex] - 1);
        for (let otherIndex = 0; otherIndex < this.dim; otherIndex++) if (otherIndex !== variableIndex) derivative *= Math.pow(controlValues[otherIndex], exponents[otherIndex]);
        this.g[variableIndex] += derivative;
      }
    });
    return polynomialValue;
  }
  stampA(ctx: Ctx) {
    const [positiveRow, negativeRow] = this.n.map(row);
    const outputRow = this.sensed() ? this.br + this.dim : this.br;
    if (this.volt()) { at(ctx, positiveRow, outputRow, 1); at(ctx, negativeRow, outputRow, -1); at(ctx, outputRow, positiveRow, 1); at(ctx, outputRow, negativeRow, -1); }
    if (this.sensed()) for (let controlIndex = 0; controlIndex < this.dim; controlIndex++) {
      const sensePositive = row(this.n[2 + 2 * controlIndex]), senseNegative = row(this.n[3 + 2 * controlIndex]), senseRow = this.br + controlIndex;
      at(ctx, sensePositive, senseRow, 1); at(ctx, senseNegative, senseRow, -1); at(ctx, senseRow, sensePositive, 1); at(ctx, senseRow, senseNegative, -1);
    }
  }
  stampNL(ctx: Ctx) {
    const polynomialValue = this.eval(this.xl);
    const intercept = polynomialValue - this.g.reduce((sum, derivative, controlIndex) => sum + derivative * this.xl[controlIndex], 0);
    const [positiveRow, negativeRow] = this.n.map(row);
    const outputRow = this.sensed() ? this.br + this.dim : this.br;
    if (this.volt()) ctx.z[outputRow] += intercept; else stI(ctx, this.n[0], this.n[1], intercept);
    for (let controlIndex = 0; controlIndex < this.dim; controlIndex++) {
      const derivative = this.g[controlIndex];
      if (this.sensed()) {
        const senseRow = this.br + controlIndex;
        if (this.volt()) at(ctx, outputRow, senseRow, -derivative); else { at(ctx, positiveRow, senseRow, derivative); at(ctx, negativeRow, senseRow, -derivative); }
      } else {
        const controlPositive = row(this.n[2 + 2 * controlIndex]), controlNegative = row(this.n[3 + 2 * controlIndex]);
        if (this.volt()) { at(ctx, outputRow, controlPositive, -derivative); at(ctx, outputRow, controlNegative, derivative); } else { at(ctx, positiveRow, controlPositive, derivative); at(ctx, positiveRow, controlNegative, -derivative); at(ctx, negativeRow, controlPositive, -derivative); at(ctx, negativeRow, controlNegative, derivative); }
      }
    }
  }
  update(ctx: Ctx) {
    let maxChange = 0;
    for (let controlIndex = 0; controlIndex < this.dim; controlIndex++) { const controlValue = this.ctl(ctx, controlIndex); maxChange = Math.max(maxChange, Math.abs(controlValue - this.xl[controlIndex]) - 1e-9 - 1e-6 * Math.abs(controlValue)); this.xl[controlIndex] = controlValue; }
    return maxChange > 0 ? maxChange : 0;
  }
  accept(ctx: Ctx) {
    const controlValues = Array.from({ length: this.dim }, (_, controlIndex) => this.ctl(ctx, controlIndex));
    const polynomialValue = this.eval(controlValues);
    const outputCurrent = this.volt() ? ctx.x[this.br + (this.sensed() ? this.dim : 0)] : polynomialValue;
    this.pinI = this.n.map(() => 0);
    this.pinI[0] = outputCurrent; this.pinI[1] = -outputCurrent;
    if (this.sensed()) for (let controlIndex = 0; controlIndex < this.dim; controlIndex++) { this.pinI[2 + 2 * controlIndex] = controlValues[controlIndex]; this.pinI[3 + 2 * controlIndex] = -controlValues[controlIndex]; }
  }
}

/** y of a stored curve (array of [x, y], any order) at x: linear, flat beyond the ends (Rust devices/curve.rs `Curve::at`) */
function curveAt(rawCurve: unknown, x: number): number {
  const points = (Array.isArray(rawCurve) ? rawCurve : []).filter((point: any) => Array.isArray(point) && isFinite(+point[0]) && isFinite(+point[1])).map((point: any) => [+point[0], +point[1]] as [number, number]).sort((first, second) => first[0] - second[0]);
  if (!points.length) return NaN;
  if (x <= points[0][0]) return points[0][1];
  if (x >= points[points.length - 1][0]) return points[points.length - 1][1];
  let intervalIndex = 1; while (points[intervalIndex][0] < x) intervalIndex++;
  const [x0, y0] = points[intervalIndex - 1], [x1, y1] = points[intervalIndex];
  return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
}
/** the temperature factor of an output voltage: 1 + 1e-6 (tc dT + tc2 dT^2), times the voltage-against-temperature curve (ics.rs Vref::read) */
function tempFactor(parameters: any): number {
  const temperatureDelta = (parameters.temp ?? 25) - (parameters.tnom ?? 25);
  let factor = parameters.tc || parameters.tc2 ? 1 + 1e-6 * ((parameters.tc ?? 0) * temperatureDelta + (parameters.tc2 ?? 0) * temperatureDelta * temperatureDelta) : 1;
  if (Array.isArray(parameters.vt_curve) && parameters.vt_curve.length) { const curveVoltage = curveAt(parameters.vt_curve, parameters.temp ?? 25), nominalCurveVoltage = curveAt(parameters.vt_curve, parameters.tnom ?? 25); if (nominalCurveVoltage && isFinite(curveVoltage) && isFinite(nominalCurveVoltage)) factor *= curveVoltage / nominalCurveVoltage; }
  return factor;
}
class Vref extends Dev {
  spec: ParamSpec = {
    v: { def: 2.5 }, rout: { def: 0.1, gt: 0 }, tc: { def: 0 }, tc2: { def: 0 }, temp: { def: 25 }, tnom: { def: 25 }, vt_curve: { def: undefined, str: true },
    zka: { def: undefined, gt: 0 }, iref: { def: 0 }, vkmin: { def: 1 }, ikmin: { def: 1e-5, gt: 0 }, ilim: { def: undefined, gt: 0 },
  };
  veff() { return this.p.v * tempFactor(this.p); }
  // shunt variant (TL431 style: cathode, anode, ref): it sinks cathode -> anode until ref - anode = v (Rust ics.rs
  // Vref::shunt_currents). It used to be a 2.5 V source from cathode to anode, ignoring the ref divider.
  shunt = false;
  vka = 0; vra = 0;
  setup() { this.shunt = this.part.variant === 'shunt' && this.n.length >= 3; this.nl = this.iter = this.shunt; }
  /** cathode -> anode current and its derivatives against vka and vra */
  ika(cathodeAnodeVoltage: number, referenceAnodeVoltage: number): [number, number, number] {
    const transconductance = this.p.zka ? 1 / this.p.zka : 50, referenceDrive = transconductance * (referenceAnodeVoltage - this.veff()), minimumCurrent = this.p.ikmin;
    const referenceShape = referenceDrive <= 0 ? 0 : referenceDrive < minimumCurrent ? (referenceDrive * referenceDrive) / (2 * minimumCurrent) : referenceDrive - 0.5 * minimumCurrent, referenceShapeDerivative = referenceDrive <= 0 ? 0 : referenceDrive < minimumCurrent ? referenceDrive / minimumCurrent : 1;
    const kneeSmoothing = 1 / (1 + Math.exp(-(cathodeAnodeVoltage - this.p.vkmin) / 0.1)), kneeDerivative = (kneeSmoothing * (1 - kneeSmoothing)) / 0.1;
    const reverseExponential = Math.exp(Math.min(-cathodeAnodeVoltage / 0.0259, 80)), reverseCurrent = 1e-12 * (reverseExponential - 1), reverseDerivative = (-1e-12 * reverseExponential) / 0.0259;
    // cathode current limit: x / (1 + (x / ilim)^4)^(1/4), slope (1 + u)^(-5/4)
    let cathodeCurrent = referenceShape * kneeSmoothing, limitFactor = 1;
    if (this.p.ilim) { const limitPower = Math.pow(cathodeCurrent / this.p.ilim, 4); cathodeCurrent = cathodeCurrent / Math.pow(1 + limitPower, 0.25); limitFactor = Math.pow(1 + limitPower, -1.25); }
    return [cathodeCurrent + 1e-9 * cathodeAnodeVoltage - reverseCurrent, limitFactor * referenceShape * kneeDerivative + 1e-9 - reverseDerivative, limitFactor * referenceShapeDerivative * transconductance * kneeSmoothing];
  }
  stampA(ctx: Ctx) { if (!this.shunt) stG(ctx, this.n[0], this.n[1], 1 / this.p.rout); }
  stampZ(ctx: Ctx) {
    if (!this.shunt) stI(ctx, this.n[1], this.n[0], this.veff() * (ctx.sf ?? 1) / this.p.rout);
    else if (this.p.iref) stI(ctx, this.n[2], this.n[1], this.p.iref); // the ref pin draws its bias current, out of the anode
  }
  stampNL(ctx: Ctx) {
    if (!this.shunt) return;
    const [cathodeNode, anodeNode, referenceNode] = this.n, [current, cathodeConductance, referenceTransconductance] = this.ika(this.vka, this.vra);
    stG(ctx, cathodeNode, anodeNode, cathodeConductance);
    stGm(ctx, cathodeNode, anodeNode, referenceNode, anodeNode, referenceTransconductance);
    stI(ctx, cathodeNode, anodeNode, current - cathodeConductance * this.vka - referenceTransconductance * this.vra);
  }
  update(ctx: Ctx) {
    if (!this.shunt) return 0;
    const [cathodeNode, anodeNode, referenceNode] = this.n;
    const cathodeAnodeVoltage = nv(ctx, cathodeNode) - nv(ctx, anodeNode), referenceAnodeVoltage = nv(ctx, referenceNode) - nv(ctx, anodeNode);
    // the reverse diode: limit the step like a junction
    const limitedVoltage = cathodeAnodeVoltage < 0 ? pnjlim(-cathodeAnodeVoltage, -this.vka, 0.0259, 0.6) : cathodeAnodeVoltage;
    const limitedCathodeVoltage = cathodeAnodeVoltage < 0 ? -limitedVoltage : limitedVoltage, maxChange = Math.max(Math.abs(limitedCathodeVoltage - this.vka), Math.abs(referenceAnodeVoltage - this.vra));
    this.vka = limitedCathodeVoltage; this.vra = referenceAnodeVoltage;
    return maxChange > 1e-6 + 1e-4 * Math.max(Math.abs(limitedCathodeVoltage), Math.abs(referenceAnodeVoltage)) ? maxChange : 0;
  }
  accept(ctx: Ctx) {
    if (this.shunt) {
      const [cathodeNode, anodeNode, referenceNode] = this.n, [current] = this.ika(nv(ctx, cathodeNode) - nv(ctx, anodeNode), nv(ctx, referenceNode) - nv(ctx, anodeNode));
      this.pinI[0] = current; this.pinI[1] = -current - this.p.iref; this.pinI[2] = this.p.iref;
      return;
    }
    const current = (nv(ctx, this.n[0]) - nv(ctx, this.n[1]) - this.veff()) / this.p.rout; this.pinI[0] = current; this.pinI[1] = -current;
  }
  save() { return [this.vka, this.vra]; }
  restore(state: any) { if (Array.isArray(state)) [this.vka, this.vra] = state; }
}

/* ------------------------------------------------------------ junctions */
/** The convergence tolerances of a device test (bs-engine num.rs conv_tol): reltol and abstol, the engine raises abstol to
 *  the KCL rows' round-off floor for a second try (engine.rs newton). */
export const CONV = { reltol: 1e-3, abstol: 1e-12 };
const MAX_EXP_ARG = 709;
/** semi.rs exp_c */
export const expc = (exponent: number) => Math.exp(Math.min(exponent, MAX_EXP_ARG));
/** The junction of a diode as semi/diode.rs (ngspice dioload.c, DIOtemp at 27 C): IS, N and the breakdown BV / IBV. */
export class Junction {
  is = 1e-14; nvt = VT; vcrit = 0.6; bv = Infinity;
  /** reverse current at v = -bv (SPICE IBV: the zener voltage is where the breakdown current reaches ibv) */
  ibv = 1e-3;
  /** diotemp.c: the breakdown voltage solved so the reverse current at -bv is ibv (tbv), Infinity without bv */
  tbv = Infinity;
  vd = 0;
  set(saturationCurrent: number, emissionCoefficient: number, breakdownVoltage: number, breakdownCurrent = 1e-3) {
    this.is = saturationCurrent; this.nvt = emissionCoefficient * VT; this.bv = breakdownVoltage; this.ibv = breakdownCurrent > 0 ? breakdownCurrent : 1e-3;
    this.vcrit = this.nvt * Math.log(this.nvt / (Math.SQRT2 * saturationCurrent));
    this.tbv = Infinity;
    if (isFinite(breakdownVoltage)) {
      // diode.rs temp_update: cbv < total tbv0 / vt keeps bv, else 25 rounds of the fixed point xbv
      const totalSaturationCurrent = saturationCurrent, targetBreakdownCurrent = this.ibv, thermalVoltage = VT, breakdownEmissionCoefficient = emissionCoefficient;
      if (targetBreakdownCurrent < totalSaturationCurrent * breakdownVoltage / thermalVoltage) this.tbv = breakdownVoltage;
      else {
        const breakdownTolerance = CONV.reltol * targetBreakdownCurrent;
        let iteratedBreakdownVoltage = breakdownVoltage - breakdownEmissionCoefficient * thermalVoltage * Math.log(1 + targetBreakdownCurrent / totalSaturationCurrent);
        for (let iteration = 0; iteration < 25; iteration++) {
          iteratedBreakdownVoltage = breakdownVoltage - breakdownEmissionCoefficient * thermalVoltage * Math.log(targetBreakdownCurrent / totalSaturationCurrent + 1 - iteratedBreakdownVoltage / thermalVoltage);
          const computedBreakdownCurrent = totalSaturationCurrent * (Math.exp((breakdownVoltage - iteratedBreakdownVoltage) / (breakdownEmissionCoefficient * thermalVoltage)) - 1 + iteratedBreakdownVoltage / thermalVoltage);
          if (Math.abs(computedBreakdownCurrent - targetBreakdownCurrent) <= breakdownTolerance) break;
        }
        this.tbv = iteratedBreakdownVoltage;
      }
    }
  }
  /** diode.rs load: the breakdown limiting below min(0, -tbv + 10 n vt), else pnjlim (with its reverse branch) */
  limit(newVoltage: number): number { return this.limitL(newVoltage)[0]; }
  limitL(newVoltage: number): [number, boolean] {
    if (isFinite(this.tbv) && newVoltage < Math.min(0, -this.tbv + 10 * this.nvt)) {
      const [reverseVoltage, limited] = pnjlimL(-(newVoltage + this.tbv), -(this.vd + this.tbv), this.nvt, this.vcrit);
      return [-(reverseVoltage + this.tbv), limited];
    }
    return pnjlimL(newVoltage, this.vd, this.nvt, this.vcrit);
  }
  /** current and conductance at v (diode.rs dc): the exponential above -3 n vt, the cubic tail below it, the breakdown
   *  exponential below -tbv; gmin across the junction in the current and the conductance (ngspice dioload.c cd + gmin vd:
   *  in the conductance alone a node held only by off junctions, between the LEDs of a string, had no defined voltage) */
  ig(diodeVoltage: number): [number, number] { this.igTo(diodeVoltage); return [this.gi, this.gg]; }
  /** ig() into gi, gg (no array: the Newton loop's stamps) */
  gi = 0; gg = 0;
  igTo(diodeVoltage: number) {
    const thermalVoltage = this.nvt;
    let junctionCurrent: number, junctionConductance: number;
    if (diodeVoltage >= -3 * thermalVoltage) { const exponentialFactor = expc(diodeVoltage / thermalVoltage); junctionCurrent = this.is * (exponentialFactor - 1); junctionConductance = this.is * exponentialFactor / thermalVoltage; }
    else if (!isFinite(this.tbv) || diodeVoltage >= -this.tbv) { let reverseCubicTerm = 3 * thermalVoltage / (diodeVoltage * Math.E); reverseCubicTerm = reverseCubicTerm * reverseCubicTerm * reverseCubicTerm; junctionCurrent = -this.is * (1 + reverseCubicTerm); junctionConductance = this.is * 3 * reverseCubicTerm / diodeVoltage; }
    else { const reverseExponential = expc(-(this.tbv + diodeVoltage) / thermalVoltage); junctionCurrent = -this.is * reverseExponential; junctionConductance = this.is * reverseExponential / thermalVoltage; }
    this.gi = junctionCurrent + 1e-12 * diodeVoltage; this.gg = junctionConductance + 1e-12;
  }
}
/** The junction of a `diode` on the diode.rs model: dc() for the current, the breakdown limiting on NBV vt, vcrit from
 *  the temperature-adjusted saturation currents */
class ModelJunction extends Junction {
  nvtb: number;
  constructor(readonly md: DioModel, readonly T: DioT) {
    super();
    this.is = T.tsat + T.tsatsw; this.nvt = md.n * T.vt; this.nvtb = (md.nbv ?? md.n) * T.vt;
    this.vcrit = T.tvcrit; this.tbv = T.tbv ?? Infinity; this.bv = md.bv ?? Infinity; this.ibv = md.ibv;
  }
  limitL(newVoltage: number): [number, boolean] {
    if (isFinite(this.tbv) && newVoltage < Math.min(0, -this.tbv + 10 * this.nvtb)) {
      const [reverseVoltage, limited] = pnjlimL(-(newVoltage + this.tbv), -(this.vd + this.tbv), this.nvtb, this.vcrit);
      return [-(reverseVoltage + this.tbv), limited];
    }
    return pnjlimL(newVoltage, this.vd, this.nvt, this.vcrit);
  }
  igTo(diodeVoltage: number) { const [junctionCurrent, junctionConductance] = this.md.dc(this.T, diodeVoltage, 1e-12); this.gi = junctionCurrent; this.gg = junctionConductance; }
}
class Diode extends Dev {
  spec: ParamSpec = { is: { def: 1e-14, gt: 0 }, n: { def: 1, gt: 0 }, rs: { def: 0, min: 0 }, bv: { def: Infinity, gt: 0 }, ibv: { def: 1e-3 }, cj0: { def: 0 }, tt: { def: 0 } };
  nl = true; iter = true;
  j = new Junction();
  vlast = 0;
  /** datasheet reverse leakage `ir` (A): the Rust engine uses the recombination current ISR, flat in reverse; here the same flat
   *  current, smoothed over 3 Vt, as an extra junction branch */
  gleak = 0;
  setup() {
    const rawParameters = this.part.p ?? {};
    let saturationCurrent = this.p.is;
    // datasheet Vf at a test current sets IS when it is not given (devices/semi/datasheet.rs); the LED does its own in Led.setup
    if (this.part.type === 'diode' && rawParameters.is === undefined && rawParameters.js === undefined && Number(rawParameters.vf) > 0) {
      const testCurrent = Number(rawParameters.if_test) > 0 ? Number(rawParameters.if_test) : 0.01, junctionVoltage = Number(rawParameters.vf) - testCurrent * (this.p.rs || 0);
      if (junctionVoltage > 0) saturationCurrent = testCurrent / (Math.exp(junctionVoltage / (this.p.n * VT)) - 1);
    }
    this.gleak = this.part.type === 'diode' && Number(rawParameters.ir) > 0 ? Number(rawParameters.ir) : 0;
    this.j.set(saturationCurrent, this.p.n, this.p.bv, this.p.ibv);
    this.nInternal = this.p.rs > 0 ? 1 : 0;
    this.md = null; this.T = null;
    if (this.part.type === 'diode') {
      // the whole ngspice level-1 diode of diode.rs (temperature, area, multiplier, ISR, IKF, sidewall, tunnelling)
      this.md = DioModel.from(rawParameters, saturationCurrent, this.p.n, this.p.rs);
      this.T = this.md.tempUpdate(CONV.reltol);
      const previousJunctionVoltage = this.j.vd;
      this.j = new ModelJunction(this.md, this.T);
      this.j.vd = previousJunctionVoltage;
      this.rr = this.md.revrec(this.T);
      this.nInternal = (this.md.rs !== 0 ? 1 : 0) + (this.rr ? 1 : 0);
      this.qv = NaN;
      return;
    }
    // junction charge (semi/diode.rs, SPICE): depletion cjo, vj, m with the linear extension above fc vj, diffusion tt i(v)
    const numericParam = (keys: string[], defaultValue: number) => { for (const key of keys) { const value = Number(rawParameters[key]); if (rawParameters[key] !== undefined && rawParameters[key] !== null && isFinite(value)) return value; } return defaultValue; };
    this.cjo = Math.max(0, numericParam(['cjo', 'cj0', 'cj'], 0)); this.vjn = Math.max(0.01, numericParam(['vj', 'pb'], 1));
    this.mj = Math.min(0.9, Math.max(0.01, numericParam(['m', 'mj'], 0.5))); this.fcj = Math.min(0.95, Math.max(0, numericParam(['fc'], 0.5)));
    this.tt = Math.max(0, Number(this.p.tt) || 0);
    this.qv = NaN;
  }
  /** the junction capacitance and transit time (D49: without them a bridge's AC nodes, held only by the reverse-biased
   *  junctions, sat 38 to 41 % of their range away from the WASM engine's) */
  cjo = 0; vjn = 1; mj = 0.5; fcj = 0.5; tt = 0;
  /** the diode.rs model of a `diode` and its temperature-adjusted values (null: the LED's own junction) */
  md: DioModel | null = null; T: DioT | null = null;
  /** soft reverse recovery (diode.rs, VP): the node QP after the anode' node, its TT charge state */
  rr = false; qps = new JCapState();
  qpN() { return this.internal[this.md && this.md.rs !== 0 ? 1 : 0]; }
  /** the reverse-recovery current (1 - VP) / TT * (TT / VP cd - vqp / VP) at junction current cd */
  irr(junctionCurrent: number, qpVoltage: number) { const thermal = this.T!, reverseRecoveryFactor = this.md!.vp; return (1 - reverseRecoveryFactor) / thermal.ttt * (thermal.ttt / reverseRecoveryFactor * junctionCurrent - qpVoltage / reverseRecoveryFactor); }
  qs = new JCapState();

  /** junction charge and capacitance at v */
  qc(diodeVoltage: number): [number, number] { this.qcTo(diodeVoltage); return [this.qq, this.qcap]; }
  /** qc() into qq, qcap */
  qq = 0; qcap = 0;
  qcTo(diodeVoltage: number) {
    // with soft reverse recovery the diffusion charge is the QP node's
    if (this.md && this.T) { if (this.rr) [this.qq, this.qcap] = this.md.charge(this.T, diodeVoltage, 0, 0); else { this.j.igTo(diodeVoltage); [this.qq, this.qcap] = this.md.charge(this.T, diodeVoltage, this.j.gi, this.j.gg); } return; }
    let charge = 0, capacitance = 0;
    if (this.cjo > 0) {
      const { vjn: junctionPotential, mj: gradingCoefficient, fcj: forwardCriticalFactor, cjo: zeroBiasCapacitance } = this;
      if (diodeVoltage < forwardCriticalFactor * junctionPotential) { const depletionVoltageFactor = 1 - diodeVoltage / junctionPotential; charge = zeroBiasCapacitance * junctionPotential / (1 - gradingCoefficient) * (1 - Math.pow(depletionVoltageFactor, 1 - gradingCoefficient)); capacitance = zeroBiasCapacitance * Math.pow(depletionVoltageFactor, -gradingCoefficient); }
      else {
        const f1 = junctionPotential / (1 - gradingCoefficient) * (1 - Math.pow(1 - forwardCriticalFactor, 1 - gradingCoefficient)), f2 = Math.pow(1 - forwardCriticalFactor, 1 + gradingCoefficient), f3 = 1 - forwardCriticalFactor * (1 + gradingCoefficient), forwardExtensionStartVoltage = forwardCriticalFactor * junctionPotential;
        charge = zeroBiasCapacitance * (f1 + (f3 * (diodeVoltage - forwardExtensionStartVoltage) + gradingCoefficient / (2 * junctionPotential) * (diodeVoltage * diodeVoltage - forwardExtensionStartVoltage * forwardExtensionStartVoltage)) / f2); capacitance = zeroBiasCapacitance / f2 * (f3 + gradingCoefficient * diodeVoltage / junctionPotential);
      }
    }
    if (this.tt > 0) { this.j.igTo(diodeVoltage); const junctionCurrent = this.j.gi, junctionConductance = this.j.gg; charge += this.tt * junctionCurrent; capacitance += this.tt * junctionConductance; }
    this.qq = charge; this.qcap = capacitance;
  }
  hasQ() { return this.md ? this.md.hasCharge() : this.cjo > 0 || this.tt > 0; }
  /** the charge at the last accepted voltage, computed once per voltage (the step's Newton iterations all need it) */
  qv = NaN; qp = 0; capLin = 0;
  qPrev() { if (!Object.is(this.qv, this.qs.v)) { this.qv = this.qs.v; this.qp = this.qc(this.qs.v)[0]; } return this.qp; }
  ja() { return this.nInternal ? this.internal[0] : this.n[0]; }
  stampA(ctx: Ctx) {
    if (this.nInternal) stG(ctx, this.n[0], this.internal[0], this.T ? this.T.gspr : 1 / this.p.rs);
  }
  /** the junction current (with the leakage and the charge current) and its conductance the last stamps linearised at
   *  this.j.vd (diode.rs load: cd, gd, which DIOconvTest reads) */
  cdL = 0; gdL = 0;
  /** the QP voltage of the last stamps and the junction current's slope in it (diode.rs converged) */
  vqpL = 0; gqL = 0;
  stampNL(ctx: Ctx) {
    this.j.igTo(this.j.vd);
    const junctionCurrent = this.j.gi, junctionConductance = this.j.gg;
    let diodeCurrent = junctionCurrent, diodeConductance = junctionConductance;
    if (this.gleak) {
      // -ir (1 - exp(v / 3 vt)) for v < 0
      const clampedJunctionVoltage = Math.min(0, this.j.vd), leakageExponential = Math.exp(clampedJunctionVoltage / (3 * this.j.nvt)), leakageCurrent = -this.gleak * (1 - leakageExponential), leakageConductance = this.gleak * leakageExponential / (3 * this.j.nvt);
      stG(ctx, this.ja(), this.n[1], leakageConductance);
      stI(ctx, this.ja(), this.n[1], leakageCurrent - leakageConductance * this.j.vd);
      diodeCurrent += leakageCurrent; diodeConductance += leakageConductance;
    }
    stG(ctx, this.ja(), this.n[1], junctionConductance);
    stI(ctx, this.ja(), this.n[1], junctionCurrent - junctionConductance * this.j.vd);
    if (this.hasQ()) {
      this.qcTo(this.j.vd);
      const junctionCharge = this.qq, junctionCapacitance = this.qcap, integrationGain = this.qs.k(ctx);
      stG(ctx, this.ja(), this.n[1], integrationGain * junctionCapacitance);
      this.capLin = junctionCapacitance;
      const chargeCurrent = integrationGain * junctionCharge + this.qs.hist(ctx, this.qPrev());
      stI(ctx, this.ja(), this.n[1], chargeCurrent - integrationGain * junctionCapacitance * this.j.vd);
      diodeCurrent += chargeCurrent; diodeConductance += integrationGain * junctionCapacitance;
    }
    if (this.rr) {
      // diode.rs load, ngspice 47 VP: vqp / VP + d(TT vqp)/dt = TT / VP cd(vd) at the node QP, and (1 - VP) / TT (TT / VP cd
      // - vqp / VP) more junction current (cd, g: the junction's own current and conductance at this.j.vd)
      const thermal = this.T!, reverseRecoveryFactor = this.md!.vp, qpNode = this.qpN(), transitTime = thermal.ttt, currentTransferFactor = transitTime / reverseRecoveryFactor, qpConductance = 1 / reverseRecoveryFactor, reverseRecoveryGain = (1 - reverseRecoveryFactor) / transitTime;
      // the DC point (the operating point's pseudo-transient included) has no charge on QP: vqp = TT cd exactly (diode.rs
      // integrate in DC), else the steps of the pseudo-transient leave a QP current that the gain (1 - VP) / (TT VP) turns
      // into junction current (a bridge's operating point moved with VP, and failed at 10 V reverse)
      const qpIntegrationGain = ctx.dc ? 0 : this.qps.k(ctx);
      stG(ctx, qpNode, 0, qpConductance + qpIntegrationGain * transitTime);
      if (!ctx.dc) stI(ctx, qpNode, 0, this.qps.hist(ctx, transitTime * this.qps.v));
      // fac cd(vd) into QP, linearised at vd
      stGm(ctx, 0, qpNode, this.ja(), this.n[1], currentTransferFactor * junctionConductance);
      stI(ctx, 0, qpNode, currentTransferFactor * (junctionCurrent - junctionConductance * this.j.vd));
      // the reverse-recovery current from anode' to the cathode; none at a DC point (there it is (1 - VP) / TT times the QP
      // row's own residual: stamped, its gain (1 - VP) / (TT VP^2), 6e7 S at VP 0.1, kept a bridge's operating point from
      // converging)
      if (!ctx.dc) {
        const reverseRecoveryJunctionConductance = reverseRecoveryGain * currentTransferFactor * junctionConductance;
        stG(ctx, this.ja(), this.n[1], reverseRecoveryJunctionConductance);
        stGm(ctx, this.ja(), this.n[1], qpNode, 0, -reverseRecoveryGain * qpConductance);
        stI(ctx, this.ja(), this.n[1], reverseRecoveryGain * currentTransferFactor * (junctionCurrent - junctionConductance * this.j.vd));
        const qpVoltage = nv(ctx, qpNode);
        diodeCurrent += this.irr(junctionCurrent, qpVoltage); diodeConductance += reverseRecoveryJunctionConductance;
        this.vqpL = qpVoltage; this.gqL = -reverseRecoveryGain * qpConductance;
      } else { this.vqpL = nv(ctx, qpNode); this.gqL = 0; }
    }
    this.cdL = diodeCurrent; this.gdL = diodeConductance;
  }
  rust = true;
  /** diode.rs load: the junction voltage at the solution, limited against the last load's (pnjlim with its reverse branch,
   *  the breakdown limiting below min(0, -tbv + 10 n vt)); the first iteration of a time point takes it as it is */
  limitLoad(ctx: Ctx, usePredictedVoltage: boolean) {
    const solutionJunctionVoltage = nv(ctx, this.ja()) - nv(ctx, this.n[1]);
    if (usePredictedVoltage) this.j.vd = solutionJunctionVoltage;
    const [limitedVoltage, limited] = this.j.limitL(solutionJunctionVoltage);
    this.j.vd = limitedVoltage;
    return limited;
  }
  /** ngspice DIOconvTest (diode.rs converged): the current predicted at the solution from the last linearisation is within
   *  reltol of the stamped one, plus abstol */
  converged(ctx: Ctx) {
    const solutionJunctionVoltage = nv(ctx, this.ja()) - nv(ctx, this.n[1]);
    let predictedCurrent = this.cdL + this.gdL * (solutionJunctionVoltage - this.j.vd);
    // the QP node moves the reverse-recovery current too (diode.rs converged)
    if (this.rr) predictedCurrent += this.gqL * (nv(ctx, this.qpN()) - this.vqpL);
    return Math.abs(predictedCurrent - this.cdL) <= CONV.reltol * Math.max(Math.abs(predictedCurrent), Math.abs(this.cdL)) + CONV.abstol;
  }
  accept(ctx: Ctx) {
    const junctionVoltage = nv(ctx, this.ja()) - nv(ctx, this.n[1]);
    const [intrinsicCurrent] = this.j.ig(junctionVoltage);
    let terminalCurrent = this.gleak ? intrinsicCurrent - this.gleak * (1 - Math.exp(Math.min(0, junctionVoltage) / (3 * this.j.nvt))) : intrinsicCurrent;
    if (this.hasQ()) { this.qs.accept(ctx, this.qc(junctionVoltage)[0], this.qPrev(), junctionVoltage); terminalCurrent += this.qs.i; }
    if (this.rr) {
      const qpVoltage = nv(ctx, this.qpN()), transitTime = this.T!.ttt;
      if (!ctx.dc) terminalCurrent += this.irr(intrinsicCurrent, qpVoltage);
      if (ctx.dc) { this.qps.v = qpVoltage; this.qps.i = 0; this.qps.q2 = transitTime * qpVoltage; } else this.qps.accept(ctx, transitTime * qpVoltage, transitTime * this.qps.v, qpVoltage);
    }
    this.pinI[0] = terminalCurrent; this.pinI[1] = -terminalCurrent;
  }
  lte(ctx: Ctx, record: LteRec) {
    if (!this.hasQ()) return;
    const junctionVoltage = nv(ctx, this.ja()) - nv(ctx, this.n[1]);
    this.qs.rec(ctx, record, this.qc(junctionVoltage)[0], this.qPrev());
    if (this.rr) { const transitTime = this.T!.ttt; this.qps.rec(ctx, record, transitTime * nv(ctx, this.qpN()), transitTime * this.qps.v); }
  }
  save() { return this.rr ? [this.j.vd, this.qs.v, this.qs.i, this.qps.v, this.qps.i, this.qps.q2] : this.hasQ() ? [this.j.vd, this.qs.v, this.qs.i] : this.j.vd; }
  restore(state: any) {
    if (typeof state === 'number') this.j.vd = state;
    else if (Array.isArray(state)) { this.j.vd = state[0]; this.qs.v = state[1]; this.qs.i = state[2]; if (state.length >= 6) { this.qps.v = state[3]; this.qps.i = state[4]; this.qps.q2 = state[5]; } }
  }
  nlDesc(ctx: Ctx) { return `anode ${nv(ctx, this.n[0]).toFixed(3)} V, cathode ${nv(ctx, this.n[1]).toFixed(3)} V`; }
}
/** LED IS, N, RS by colour when not set (about 1.9 / 2.0 / 2.2 / 3.2 V at 20 mA; Rust DiodeModel::from_part). */
function ledDefaults(color: unknown): [number, number, number] {
  switch (String(color ?? 'red').toLowerCase()) {
    case 'orange': case 'yellow': case 'amber': return [1e-19, 1.9, 2];
    case 'green': return [1e-20, 2.0, 2];
    case 'blue': case 'white': case 'uv': case 'violet': case 'pink': return [1e-22, 2.6, 2];
    case 'ir': case 'infrared': return [1e-16, 1.6, 1];
    default: return [1e-18, 1.9, 2];
  }
}
class Led extends Diode {
  spec: ParamSpec = { is: { def: 1e-18, gt: 0 }, n: { def: 1.9, gt: 0 }, rs: { def: 2, min: 0 }, color: { def: 'red', str: true }, bv: { def: Infinity, gt: 0 } };
  setup() {
    // a white or blue LED is not a red one: the colour picks the defaults of the parameters left unset
    const [defaultSaturationCurrent, defaultEmissionCoefficient, defaultSeriesResistance] = ledDefaults(this.p.color), rawParameters = this.part.p || {};
    const unset = (parameterName: string) => rawParameters[parameterName] === undefined || rawParameters[parameterName] === null || rawParameters[parameterName] === '';
    if (unset('is')) this.p.is = defaultSaturationCurrent;
    if (unset('n')) this.p.n = defaultEmissionCoefficient;
    if (unset('rs')) this.p.rs = defaultSeriesResistance;
    // datasheet Vf at a test current, or the IV curve, sets IS (and N) when IS is not given (devices/semi/datasheet.rs)
    if (unset('is') && unset('js')) {
      const seriesResistance = Number(this.p.rs) || 0;
      const curvePoints = pcurveOf(rawParameters, 'iv').filter(point => point[1] > 0).map(point => [point[0] - point[1] * seriesResistance, Math.log(point[1])]);
      if (curvePoints.length >= 2) {
        const pointCount = curvePoints.length, meanJunctionVoltage = curvePoints.reduce((sum, point) => sum + point[0], 0) / pointCount, meanLogCurrent = curvePoints.reduce((sum, point) => sum + point[1], 0) / pointCount;
        if (!unset('n')) this.p.is = Math.exp(curvePoints.reduce((sum, point) => sum + point[1] - point[0] / (this.p.n * VT), 0) / pointCount);
        else {
          const voltageSquaredDeviationSum = curvePoints.reduce((sum, point) => sum + (point[0] - meanJunctionVoltage) ** 2, 0), voltageLogCurrentCovarianceSum = curvePoints.reduce((sum, point) => sum + (point[0] - meanJunctionVoltage) * (point[1] - meanLogCurrent), 0);
          if (voltageSquaredDeviationSum > 0 && voltageLogCurrentCovarianceSum > 0) { const logCurrentSlope = voltageLogCurrentCovarianceSum / voltageSquaredDeviationSum; this.p.n = 1 / (logCurrentSlope * VT); this.p.is = Math.exp(meanLogCurrent - logCurrentSlope * meanJunctionVoltage); }
        }
      } else if (Number(rawParameters.vf) > 0) {
        const testCurrent = Number(rawParameters.if_test) > 0 ? Number(rawParameters.if_test) : 0.02, junctionVoltage = Number(rawParameters.vf) - testCurrent * seriesResistance;
        if (junctionVoltage > 0) this.p.is = testCurrent / (Math.exp(junctionVoltage / (this.p.n * VT)) - 1);
      }
    }
    super.setup();
  }
}

/** ngspice bjtload.c jdiode as bs-engine bjt.rs: exponential above -3 nVt, the cubic reverse tail below. */
function bjtDiode(diodeVoltage: number, saturationCurrent: number, emissionThermalVoltage: number): [number, number] {
  if (diodeVoltage >= -3 * emissionThermalVoltage) { const exponentialFactor = Math.exp(Math.min(diodeVoltage / emissionThermalVoltage, 80)); return [saturationCurrent * (exponentialFactor - 1), saturationCurrent * exponentialFactor / emissionThermalVoltage]; }
  let reverseCubicTerm = 3 * emissionThermalVoltage / (diodeVoltage * Math.E); reverseCubicTerm = reverseCubicTerm * reverseCubicTerm * reverseCubicTerm;
  return [-saturationCurrent * (1 + reverseCubicTerm), saturationCurrent * 3 * reverseCubicTerm / diodeVoltage];
}
/** Depletion charge and capacitance of a junction (bjt.rs: SPICE with the linear extension above fc pot). */
function depletion(junctionVoltage: number, zeroBiasCapacitance: number, junctionPotential: number, gradingCoefficient: number, forwardCriticalFactor: number): [number, number] {
  if (!(zeroBiasCapacitance > 0)) return [0, 0];
  const forwardExtensionStartVoltage = forwardCriticalFactor * junctionPotential;
  if (junctionVoltage < forwardExtensionStartVoltage) { const depletionVoltageFactor = 1 - junctionVoltage / junctionPotential, depletionPowerFactor = Math.exp(-gradingCoefficient * Math.log(depletionVoltageFactor)); return [junctionPotential * zeroBiasCapacitance * (1 - depletionVoltageFactor * depletionPowerFactor) / (1 - gradingCoefficient), zeroBiasCapacitance * depletionPowerFactor]; }
  const f1 = junctionPotential * (1 - Math.pow(1 - forwardCriticalFactor, 1 - gradingCoefficient)) / (1 - gradingCoefficient), f2 = Math.pow(1 - forwardCriticalFactor, 1 + gradingCoefficient), f3 = 1 - forwardCriticalFactor * (1 + gradingCoefficient);
  return [zeroBiasCapacitance * f1 + zeroBiasCapacitance / f2 * (f3 * (junctionVoltage - forwardExtensionStartVoltage) + (gradingCoefficient / (2 * junctionPotential)) * (junctionVoltage * junctionVoltage - forwardExtensionStartVoltage * forwardExtensionStartVoltage)), zeroBiasCapacitance / f2 * (f3 + gradingCoefficient * junctionVoltage / junctionPotential)];
}
class Bjt extends Dev {
  // The Gummel-Poon subset of the Rust engine (devices/semi/bjt.rs, ngspice bjtload.c) at the nominal temperature:
  // IS, BF, BR, NF, NR, VAF, VAR, IKF, IKR, ISE / NE, ISC / NC, RB, RE, RC, depletion charges CJE / VJE / MJE and
  // CJC / VJC / MJC with FC, transit times TF and TR, gmin across both junctions. The JS model before had no Early
  // effect, no high injection, no series resistances and constant junction capacitances (VAF is set on 90 of the 106
  // example transistors).
  spec: ParamSpec = {
    is: { def: 1e-14, gt: 0 }, bf: { def: 100, gt: 0 }, br: { def: 1, gt: 0 }, nf: { def: 1, gt: 0 }, nr: { def: 1, gt: 0 },
    vaf: { def: Infinity, gt: 0 }, var: { def: Infinity, gt: 0 }, ikf: { def: Infinity, gt: 0 }, ikr: { def: Infinity, gt: 0 },
    ise: { def: 0, min: 0 }, ne: { def: 1.5, gt: 0 }, isc: { def: 0, min: 0 }, nc: { def: 2, gt: 0 },
    rb: { def: 0, min: 0 }, re: { def: 0, min: 0 }, rc: { def: 0, min: 0 },
    cje: { def: 0, min: 0 }, vje: { def: 0.75, gt: 0 }, mje: { def: 0.33, min: 0 }, cjc: { def: 0, min: 0 }, vjc: { def: 0.75, gt: 0 }, mjc: { def: 0.33, min: 0 },
    fc: { def: 0.5, min: 0 }, tf: { def: 0, min: 0 }, tr: { def: 0, min: 0 },
    // variant prebias (DTC114 / MMUN2211, DEVICES_EXT.md): R1 in the base lead, R2 from the inner base to the emitter
    r1: { def: 10e3, min: 0 }, r2: { def: 10e3, min: 0 },
  };
  nl = true; iter = true;
  pol = 1;
  /** variant prebias as bjt.rs PreBias: the transistor's base is an inner node behind R1 (rb not used), R2 (0 = none)
   *  from it to the emitter pin. The JS model ran the plain transistor, without either resistor (the 1.6 parity run). */
  pb = false; g1 = 0; g2 = 0;
  be = new Junction(); bc = new Junction();
  cbe = new JCapState(); cbc = new JCapState();
  ivaf = 0; ivar = 0; iikf = 0; iikr = 0;
  /** ISE / ISC in amperes: a value above 1e-4 is a multiplier of IS (SPICE2 C2 / C4; PSpice and ngspice-47 read it so),
   *  as bjt.rs leak_be / leak_bc. The JS model took 10.9 (`C2=10.9`, SDT13305) as 10.9 A: 4.7 A collector current at
   *  IB = 100 uA where WASM and ngspice give 1.24 mA (AT1). */
  ise = 0; isc = 0;
  /** charges at the last accepted point (polarity frame) */
  qprev: [number, number] = [0, 0];
  setup() {
    this.pol = this.part.type === 'pnp' ? -1 : 1;
    const finiteInverse = (value: number) => (Number.isFinite(value) && value !== 0 && Math.abs(value) < 1e30 ? 1 / value : 0);
    this.ivaf = finiteInverse(this.p.vaf); this.ivar = finiteInverse(this.p.var); this.iikf = finiteInverse(this.p.ikf); this.iikr = finiteInverse(this.p.ikr);
    // SPICE2's names C2 / C4 for ISE / ISC (bjt.rs r.or(&["ise", "c2"]), r.or(&["isc", "c4"]): the first key the part has)
    const rawParameters = this.part.p ?? {}, hasParameter = (parameterName: string) => rawParameters[parameterName] !== undefined && rawParameters[parameterName] !== null && !(typeof rawParameters[parameterName] === 'string' && !rawParameters[parameterName].trim());
    const aliasValue = (parameterName: string, aliasName: string) => { if (hasParameter(parameterName) || !hasParameter(aliasName)) return this.p[parameterName]; const numericValue = typeof rawParameters[aliasName] === 'number' ? rawParameters[aliasName] : engineValue(String(rawParameters[aliasName]), this.part.type, parameterName); return Number.isFinite(numericValue) && numericValue >= 0 ? numericValue : this.p[parameterName]; };
    const emitterLeakageCurrent = aliasValue('ise', 'c2'), collectorLeakageCurrent = aliasValue('isc', 'c4');
    this.ise = emitterLeakageCurrent > 1e-4 ? emitterLeakageCurrent * this.p.is : emitterLeakageCurrent;
    this.isc = collectorLeakageCurrent > 1e-4 ? collectorLeakageCurrent * this.p.is : collectorLeakageCurrent;
    this.p.fc = Math.min(this.p.fc, 0.9999);
    this.be.set(this.p.is, this.p.nf, Infinity); this.bc.set(this.p.is, this.p.nr, Infinity);
    this.vcritB = VT * Math.log(VT / (Math.SQRT2 * this.p.is));
    this.pb = this.part.variant === 'prebias';
    if (this.pb) { this.g1 = 1 / Math.max(this.p.r1, 1e-3); this.g2 = this.p.r2 > 0 ? 1 / this.p.r2 : 0; }
    this.nInternal = (this.p.rc > 0 ? 1 : 0) + (this.p.rb > 0 && !this.pb ? 1 : 0) + (this.p.re > 0 ? 1 : 0) + (this.pb ? 1 : 0);
  }
  /** the intrinsic collector, base and emitter (internal nodes behind RC, RB, RE) */
  nodes(): [number, number, number] {
    let internalIndex = 0;
    const collectorNode = this.p.rc > 0 ? this.internal[internalIndex++] : this.n[0];
    const baseNode = this.pb ? -1 : this.p.rb > 0 ? this.internal[internalIndex++] : this.n[1];
    const emitterNode = this.p.re > 0 ? this.internal[internalIndex++] : this.n[2];
    return [collectorNode, this.pb ? this.internal[internalIndex] : baseNode, emitterNode];
  }
  /** bjt.rs eval: collector and base currents, their derivatives and the charges at the junction voltages (polarity frame) */
  op(baseEmitterVoltage: number, baseCollectorVoltage: number) {
    const parameters = this.p, minimumConductance = 1e-12;
    const [baseEmitterDiodeCurrent, baseEmitterDiodeConductance] = bjtDiode(baseEmitterVoltage, parameters.is, parameters.nf * VT);
    let [emitterLeakageDiodeCurrent, emitterLeakageConductance] = this.ise > 0 ? bjtDiode(baseEmitterVoltage, this.ise, parameters.ne * VT) : [0, 0];
    emitterLeakageConductance += minimumConductance; emitterLeakageDiodeCurrent += minimumConductance * baseEmitterVoltage;
    const [baseCollectorDiodeCurrent, baseCollectorDiodeConductance] = bjtDiode(baseCollectorVoltage, parameters.is, parameters.nr * VT);
    let [collectorLeakageDiodeCurrent, collectorLeakageConductance] = this.isc > 0 ? bjtDiode(baseCollectorVoltage, this.isc, parameters.nc * VT) : [0, 0];
    collectorLeakageConductance += minimumConductance; collectorLeakageDiodeCurrent += minimumConductance * baseCollectorVoltage;
    const earlyVoltageFactor = 1 / (1 - this.ivaf * baseCollectorVoltage - this.ivar * baseEmitterVoltage);
    let baseChargeFactor: number, baseChargeVoltageDerivativeBe: number, baseChargeVoltageDerivativeBc: number;
    if (this.iikf === 0 && this.iikr === 0) { baseChargeFactor = earlyVoltageFactor; baseChargeVoltageDerivativeBe = earlyVoltageFactor * baseChargeFactor * this.ivar; baseChargeVoltageDerivativeBc = earlyVoltageFactor * baseChargeFactor * this.ivaf; }
    else {
      const highInjectionTerm = this.iikf * baseEmitterDiodeCurrent + this.iikr * baseCollectorDiodeCurrent, highInjectionDiscriminant = Math.max(1 + 4 * highInjectionTerm, 0), highInjectionRoot = highInjectionDiscriminant !== 0 ? Math.sqrt(highInjectionDiscriminant) : 1;
      baseChargeFactor = earlyVoltageFactor * (1 + highInjectionRoot) / 2;
      baseChargeVoltageDerivativeBe = earlyVoltageFactor * (baseChargeFactor * this.ivar + this.iikf * baseEmitterDiodeConductance / highInjectionRoot); baseChargeVoltageDerivativeBc = earlyVoltageFactor * (baseChargeFactor * this.ivaf + this.iikr * baseCollectorDiodeConductance / highInjectionRoot);
    }
    const collectorCurrent = (baseEmitterDiodeCurrent - baseCollectorDiodeCurrent) / baseChargeFactor - baseCollectorDiodeCurrent / parameters.br - collectorLeakageDiodeCurrent, baseCurrent = baseEmitterDiodeCurrent / parameters.bf + emitterLeakageDiodeCurrent + baseCollectorDiodeCurrent / parameters.br + collectorLeakageDiodeCurrent;
    const inputConductance = baseEmitterDiodeConductance / parameters.bf + emitterLeakageConductance, reverseTransconductanceConductance = baseCollectorDiodeConductance / parameters.br + collectorLeakageConductance;
    const outputConductance = (baseCollectorDiodeConductance + (baseEmitterDiodeCurrent - baseCollectorDiodeCurrent) * baseChargeVoltageDerivativeBc / baseChargeFactor) / baseChargeFactor, forwardTransconductance = (baseEmitterDiodeConductance - (baseEmitterDiodeCurrent - baseCollectorDiodeCurrent) * baseChargeVoltageDerivativeBe / baseChargeFactor) / baseChargeFactor - outputConductance;
    // charges: transit (TF on the forward current over qb, TR on the reverse) and depletion
    let emitterDiffusionCharge = 0, emitterDiffusionCapacitance = 0;
    if (parameters.tf > 0) { if (baseEmitterVoltage > 0) { emitterDiffusionCharge = parameters.tf * baseEmitterDiodeCurrent / baseChargeFactor; emitterDiffusionCapacitance = parameters.tf * (baseEmitterDiodeConductance - baseEmitterDiodeCurrent / baseChargeFactor * baseChargeVoltageDerivativeBe) / baseChargeFactor; } else { emitterDiffusionCharge = parameters.tf * baseEmitterDiodeCurrent; emitterDiffusionCapacitance = parameters.tf * baseEmitterDiodeConductance; } }
    const [emitterDepletionCharge, emitterDepletionCapacitance] = depletion(baseEmitterVoltage, parameters.cje, parameters.vje, parameters.mje, parameters.fc), [collectorDepletionCharge, collectorDepletionCapacitance] = depletion(baseCollectorVoltage, parameters.cjc, parameters.vjc, parameters.mjc, parameters.fc);
    return { cc: collectorCurrent, cb: baseCurrent, gpi: inputConductance, gmu: reverseTransconductanceConductance, gm: forwardTransconductance, go: outputConductance, qbe: emitterDiffusionCharge + emitterDepletionCharge, capbe: emitterDiffusionCapacitance + emitterDepletionCapacitance, qbc: parameters.tr * baseCollectorDiodeCurrent + collectorDepletionCharge, capbc: parameters.tr * baseCollectorDiodeConductance + collectorDepletionCapacitance };
  }
  hasQ() { return this.p.cje > 0 || this.p.cjc > 0 || this.p.tf > 0 || this.p.tr > 0; }
  stampA(ctx: Ctx) {
    const [collectorNode, baseNode, emitterNode] = this.nodes();
    if (this.p.rc > 0) stG(ctx, this.n[0], collectorNode, 1 / this.p.rc);
    if (this.pb) { stG(ctx, this.n[1], baseNode, this.g1); if (this.g2 > 0) stG(ctx, baseNode, this.n[2], this.g2); }
    else if (this.p.rb > 0) stG(ctx, this.n[1], baseNode, 1 / this.p.rb);
    if (this.p.re > 0) stG(ctx, this.n[2], emitterNode, 1 / this.p.re);
  }
  stampNL(ctx: Ctx) {
    const [collectorNode, baseNode, emitterNode] = this.nodes(), polarity = this.pol;
    const baseEmitterVoltage = this.be.vd, baseCollectorVoltage = this.bc.vd;
    const operatingPoint = this.op(baseEmitterVoltage, baseCollectorVoltage);
    const matrixSize = ctx.S, matrix = ctx.A;
    const addMatrixEntry = (rowNode: number, columnNode: number, value: number) => { if (rowNode > 0 && columnNode > 0) { const matrixIndex = (rowNode - 1) * matrixSize + columnNode - 1; matrix[matrixIndex] += value; gw(matrix, matrixIndex); } };
    // current into the part at `node` = sign P (I0 + dvbe (vbe - vbe0) + dvbc (vbc - vbc0)), vbe = P (Vb - Ve), vbc = P (Vb - Vc)
    const stampCurrent = (node: number, sign: number, currentAtOperatingPoint: number, baseEmitterDerivative: number, baseCollectorDerivative: number) => {
      const equivalentCurrent = currentAtOperatingPoint - baseEmitterDerivative * baseEmitterVoltage - baseCollectorDerivative * baseCollectorVoltage;
      addMatrixEntry(node, baseNode, sign * (baseEmitterDerivative + baseCollectorDerivative));
      addMatrixEntry(node, emitterNode, sign * -baseEmitterDerivative);
      addMatrixEntry(node, collectorNode, sign * -baseCollectorDerivative);
      if (node > 0) ctx.z[node - 1] -= sign * polarity * equivalentCurrent;
    };
    // charges: the integrated current k (q(v) - q_prev) + history, linearised at the junction voltage
    let emitterChargeCurrent = 0, emitterChargeConductance = 0, collectorChargeCurrent = 0, collectorChargeConductance = 0;
    if (this.hasQ()) {
      const integrationGain = this.cbe.k(ctx);
      emitterChargeCurrent = integrationGain * operatingPoint.qbe + this.cbe.hist(ctx, this.qprev[0]); emitterChargeConductance = integrationGain * operatingPoint.capbe;
      collectorChargeCurrent = integrationGain * operatingPoint.qbc + this.cbc.hist(ctx, this.qprev[1]); collectorChargeConductance = integrationGain * operatingPoint.capbc;
    }
    // collector: cc minus the b-c charge current; base: cb plus both charge currents; emitter: the rest
    stampCurrent(collectorNode, 1, operatingPoint.cc - collectorChargeCurrent, operatingPoint.gm + operatingPoint.go, -operatingPoint.go - operatingPoint.gmu - collectorChargeConductance);
    stampCurrent(baseNode, 1, operatingPoint.cb + emitterChargeCurrent + collectorChargeCurrent, operatingPoint.gpi + emitterChargeConductance, operatingPoint.gmu + collectorChargeConductance);
    stampCurrent(emitterNode, -1, operatingPoint.cc + operatingPoint.cb + emitterChargeCurrent, operatingPoint.gm + operatingPoint.go + operatingPoint.gpi + emitterChargeConductance, -operatingPoint.go);
    // bjt.rs load: what BJTconvTest reads (the charge currents in cc and cb, ag0 times the capacitances in gpi and gmu)
    this.lcc = operatingPoint.cc - collectorChargeCurrent; this.lcb = operatingPoint.cb + emitterChargeCurrent + collectorChargeCurrent; this.lgpi = operatingPoint.gpi + emitterChargeConductance; this.lgmu = operatingPoint.gmu + collectorChargeConductance; this.lgm = operatingPoint.gm; this.lgo = operatingPoint.go;
  }
  lcc = 0; lcb = 0; lgpi = 0; lgmu = 0; lgm = 0; lgo = 0;
  /** bjt.rs temp_update tvcrit: vt ln(vt / (sqrt 2 IS)), with the thermal voltage itself (not N vt) */
  vcritB = 0.6;
  rust = true;
  /** bjt.rs load: vbe and vbc at the solution, each limited by pnjlim with vt and tvcrit against the last load's */
  limitLoad(ctx: Ctx, usePredictedVoltage: boolean) {
    const [collectorNode, baseNode, emitterNode] = this.nodes(), polarity = this.pol;
    const baseEmitterVoltage = polarity * (nv(ctx, baseNode) - nv(ctx, emitterNode)), baseCollectorVoltage = polarity * (nv(ctx, baseNode) - nv(ctx, collectorNode));
    if (usePredictedVoltage) { this.be.vd = baseEmitterVoltage; this.bc.vd = baseCollectorVoltage; }
    const [limitedBaseEmitterVoltage, baseEmitterLimited] = pnjlimL(baseEmitterVoltage, this.be.vd, VT, this.vcritB), [limitedBaseCollectorVoltage, baseCollectorLimited] = pnjlimL(baseCollectorVoltage, this.bc.vd, VT, this.vcritB);
    this.be.vd = limitedBaseEmitterVoltage; this.bc.vd = limitedBaseCollectorVoltage;
    return baseEmitterLimited || baseCollectorLimited;
  }
  /** ngspice BJTconvTest (bjt.rs converged): the collector and base currents predicted at the solution */
  converged(ctx: Ctx) {
    const [collectorNode, baseNode, emitterNode] = this.nodes(), polarity = this.pol;
    const baseEmitterVoltageChange = polarity * (nv(ctx, baseNode) - nv(ctx, emitterNode)) - this.be.vd, baseCollectorVoltageChange = polarity * (nv(ctx, baseNode) - nv(ctx, collectorNode)) - this.bc.vd;
    const predictedCollectorCurrent = this.lcc + (this.lgm + this.lgo) * baseEmitterVoltageChange - (this.lgo + this.lgmu) * baseCollectorVoltageChange;
    const predictedBaseCurrent = this.lcb + this.lgpi * baseEmitterVoltageChange + this.lgmu * baseCollectorVoltageChange;
    const { reltol: relativeTolerance, abstol: absoluteTolerance } = CONV;
    if (Math.abs(predictedCollectorCurrent - this.lcc) > relativeTolerance * Math.max(Math.abs(predictedCollectorCurrent), Math.abs(this.lcc)) + absoluteTolerance) return false;
    return Math.abs(predictedBaseCurrent - this.lcb) <= relativeTolerance * Math.max(Math.abs(predictedBaseCurrent), Math.abs(this.lcb)) + absoluteTolerance;
  }
  accept(ctx: Ctx) {
    const [collectorNode, baseNode, emitterNode] = this.nodes(), polarity = this.pol;
    const baseEmitterVoltage = polarity * (nv(ctx, baseNode) - nv(ctx, emitterNode)), baseCollectorVoltage = polarity * (nv(ctx, baseNode) - nv(ctx, collectorNode));
    const operatingPoint = this.op(baseEmitterVoltage, baseCollectorVoltage);
    let emitterChargeCurrent = 0, collectorChargeCurrent = 0;
    if (this.hasQ()) {
      this.cbe.accept(ctx, operatingPoint.qbe, this.qprev[0], baseEmitterVoltage); this.cbc.accept(ctx, operatingPoint.qbc, this.qprev[1], baseCollectorVoltage);
      this.qprev = [operatingPoint.qbe, operatingPoint.qbc]; emitterChargeCurrent = this.cbe.i; collectorChargeCurrent = this.cbc.i;
    }
    // pin currents into the part (the series resistances carry the same currents)
    this.pinI = [polarity * (operatingPoint.cc - collectorChargeCurrent), polarity * (operatingPoint.cb + emitterChargeCurrent + collectorChargeCurrent), -polarity * (operatingPoint.cc + operatingPoint.cb + emitterChargeCurrent)];
    // prebias: the base pin carries R1's current, the emitter pin also R2's (bjt.rs PreBias pin_currents)
    if (this.pb) { const internalBaseVoltage = nv(ctx, baseNode), emitterBiasCurrent = this.g2 * (internalBaseVoltage - nv(ctx, this.n[2])); this.pinI[1] = this.g1 * (nv(ctx, this.n[1]) - internalBaseVoltage); this.pinI[2] -= emitterBiasCurrent; }
  }
  lte(ctx: Ctx, record: LteRec) {
    if (!this.hasQ()) return;
    const [collectorNode, baseNode, emitterNode] = this.nodes(), polarity = this.pol;
    const operatingPoint = this.op(polarity * (nv(ctx, baseNode) - nv(ctx, emitterNode)), polarity * (nv(ctx, baseNode) - nv(ctx, collectorNode)));
    this.cbe.rec(ctx, record, operatingPoint.qbe, this.qprev[0]); this.cbc.rec(ctx, record, operatingPoint.qbc, this.qprev[1]);
  }
  save() { return [this.be.vd, this.bc.vd, this.cbe.v, this.cbe.i, this.cbc.v, this.cbc.i, this.qprev[0], this.qprev[1]]; }
  restore(state: any) {
    if (!Array.isArray(state)) return;
    this.be.vd = state[0]; this.bc.vd = state[1];
    if (state.length >= 6) [this.cbe.v, this.cbe.i, this.cbc.v, this.cbc.i] = state.slice(2, 6);
    if (state.length >= 8) this.qprev = [state[6], state[7]];
    else { const operatingPoint = this.op(this.be.vd, this.bc.vd); this.qprev = [operatingPoint.qbe, operatingPoint.qbc]; }
  }
}

/** ngspice DEVfetlim / DEVlimvds (bs-engine num.rs fetlim, limvds; BSD-3). */
export function fetlim(newVoltage: number, oldVoltage: number, thresholdVoltage: number): number {
  const highVoltageStep = Math.abs(2 * (oldVoltage - thresholdVoltage)) + 2, lowVoltageStep = 0.5 * highVoltageStep + 2, highThresholdVoltage = thresholdVoltage + 3.5, voltageChange = newVoltage - oldVoltage;
  let limitedVoltage = newVoltage;
  if (oldVoltage >= thresholdVoltage) {
    if (oldVoltage >= highThresholdVoltage) {
      if (voltageChange <= 0) { if (newVoltage >= highThresholdVoltage) { if (-voltageChange > lowVoltageStep) limitedVoltage = oldVoltage - lowVoltageStep; } else limitedVoltage = Math.max(newVoltage, thresholdVoltage + 2); }
      else if (voltageChange >= highVoltageStep) limitedVoltage = oldVoltage + highVoltageStep;
    } else if (voltageChange <= 0) limitedVoltage = Math.max(newVoltage, thresholdVoltage - 0.5);
    else limitedVoltage = Math.min(newVoltage, thresholdVoltage + 4);
  } else if (voltageChange <= 0) { if (-voltageChange > highVoltageStep) limitedVoltage = oldVoltage - highVoltageStep; }
  else { const transitionVoltage = thresholdVoltage + 0.5; if (newVoltage <= transitionVoltage) { if (voltageChange > lowVoltageStep) limitedVoltage = oldVoltage + lowVoltageStep; } else limitedVoltage = transitionVoltage; }
  return limitedVoltage;
}
export function limvds(newVoltage: number, oldVoltage: number): number {
  if (oldVoltage >= 3.5) { if (newVoltage > oldVoltage) return Math.min(newVoltage, 3 * oldVoltage + 2); if (newVoltage < 3.5) return Math.max(newVoltage, 2); return newVoltage; }
  return newVoltage > oldVoltage ? Math.min(newVoltage, 4) : Math.max(newVoltage, -0.5);
}
/* ------------------------------------------------------------ MOSFET (semi/mos.rs level 1, ngspice mos1) */
const M_CHARGE = 1.6021766208e-19, M_BOLTZ = 1.38064852e-23, M_KOQ = M_BOLTZ / M_CHARGE, M_CTOK = 273.15, M_REFTEMP = 27 + M_CTOK;
const M_EPSOX = 3.9 * 8.854214871e-12, M_EPSSIL = 11.7 * 8.854214871e-12;
/** semi.rs Pr: the part's numeric parameters by lower-case ngspice name ("given" = present), with the datasheet figures
 *  (datasheet.rs mosfet: Rds(on) sets KP or RD, a second Rds(on) VTO) solved in */
function mosPr(part: BscPart): Map<string, number> {
  const parameterValues = new Map<string, number>();
  for (const [rawName, rawValue] of Object.entries(part.p ?? {})) {
    if (rawValue === null || rawValue === undefined || (typeof rawValue === 'string' && !rawValue.trim())) continue;
    const numericValue = typeof rawValue === 'number' ? rawValue : typeof rawValue === 'boolean' ? (rawValue ? 1 : 0) : typeof rawValue === 'string' ? Number(rawValue) : NaN;
    if (!Number.isFinite(numericValue)) continue;
    const lowerCaseName = rawName.toLowerCase();
    if (!parameterValues.has(lowerCaseName)) parameterValues.set(lowerCaseName, numericValue);
  }
  const getGiven = (parameterNames: string[]) => { for (const name of parameterNames) if (parameterValues.has(name)) return parameterValues.get(name)!; return undefined; };
  const rdsOn = getGiven(['rdson']);
  if (rdsOn !== undefined && rdsOn > 0) {
    const rd = getGiven(['rd']) ?? 0, rs = getGiven(['rs']) ?? 0, pmos = part.type === 'pmos';
    const vgsAtRdsOn1 = Math.abs(getGiven(['vgs_rds']) ?? 10), vgsAtRdsOn2 = Math.abs(getGiven(['vgs_rds2']) ?? 4.5);
    const adjustedRdsOn1 = Math.max(rdsOn - rd - rs, 1e-9), rdsOn2 = getGiven(['rdson2']), adjustedRdsOn2 = rdsOn2 !== undefined ? Math.max(rdsOn2 - rd - rs, 1e-9) : undefined;
    let vto = getGiven(['vto', 'vt0', 'vth0']);
    if (vto !== undefined) vto = Math.abs(vto);
    else if (adjustedRdsOn2 !== undefined && adjustedRdsOn2 > adjustedRdsOn1 && vgsAtRdsOn1 > vgsAtRdsOn2) {
      const inferredThresholdVoltage = (adjustedRdsOn1 * vgsAtRdsOn1 - adjustedRdsOn2 * vgsAtRdsOn2) / (adjustedRdsOn1 - adjustedRdsOn2);
      if (inferredThresholdVoltage > 0 && inferredThresholdVoltage < vgsAtRdsOn2) { vto = inferredThresholdVoltage; parameterValues.set('vto', pmos ? -inferredThresholdVoltage : inferredThresholdVoltage); }
    }
    const gateOverdriveVoltage = vgsAtRdsOn1 - (vto ?? 2);
    if (gateOverdriveVoltage > 0) {
      const mult = getGiven(['mult', 'm']) ?? 1, theta = (getGiven(['level']) ?? 1) === 3 ? getGiven(['theta']) ?? 0 : 0, widthLengthRatio = (getGiven(['w']) ?? 1e-4) / (getGiven(['l']) ?? 1e-4);
      const givenKp = getGiven(['kp']);
      let solvedDrainResistance = false;
      if (givenKp !== undefined && givenKp > 0) {
        const updatedDrainResistance = rdsOn - rs - (1 + theta * gateOverdriveVoltage) / (givenKp * gateOverdriveVoltage * mult * widthLengthRatio);
        if (updatedDrainResistance >= 0 && Number.isFinite(updatedDrainResistance)) { parameterValues.set('rd', updatedDrainResistance); solvedDrainResistance = true; }
      }
      if (!solvedDrainResistance) { const kp = (1 + theta * gateOverdriveVoltage) / (adjustedRdsOn1 * gateOverdriveVoltage * mult * widthLengthRatio); if (Number.isFinite(kp) && kp > 0) parameterValues.set('kp', kp); }
    }
  }
  return parameterValues;
}
/** One integration state as engine.rs States keeps it: q0 and its derivative c0 recorded by the present load
 *  (LoadCtx::integrate), q1 and c1 of the last accepted point, q2 one before (Gear-2) */
class QSt {
  q0 = 0; c0 = 0; q1 = 0; c1 = 0; q2 = 0;
  /** LoadCtx::integrate: records q, returns dq/dt (0 at the DC point) */
  integ(ctx: Ctx, charge: number): number {
    this.q0 = charge;
    if (ctx.dc) { this.c0 = 0; return 0; }
    const chargeDerivative = ctx.gear ? ctx.gear[0] * charge + ctx.gear[1] * this.q1 + ctx.gear[2] * this.q2 : ag0(ctx) * (charge - this.q1) - (ctx.trap ? this.c1 : 0);
    this.c0 = chargeDerivative;
    return chargeDerivative;
  }
  /** States::rotate at an accepted point */
  accept() { this.q2 = this.q1; this.q1 = this.q0; this.c1 = this.c0; }
}
/** The (row, column) terminals of every matrix entry ngspice's MOS load touches, terminals d g s b d' s' as 0 to 5 (mos.rs
 *  STAMPS) */
const MOS_STAMPS: [number, number][] = [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [0, 4], [1, 3], [1, 4], [1, 5], [2, 5], [3, 1], [3, 4], [3, 5], [4, 0], [4, 1], [4, 3], [4, 5], [5, 1], [5, 2], [5, 3], [5, 4]];
/** The MOSFET as bs-engine devices/semi/mos.rs, level 1 (Shichman-Hodges) from ngspice mos1 (MOS1temp, MOS1load,
 *  MOS1convTest, DEVqmeyer; BSD-3): VTO, KP, GAMMA, PHI, LAMBDA, RD / RS or RSH NRD / NRS (internal drain' and source'),
 *  IS / JS AD / AS bulk junctions with gmin, CBD / CBS or CJ AD / AS + CJSW PD / PS depletion charges with MJ, MJSW, PB,
 *  FC, Meyer gate capacitances with TOX and CGSO / CGDO / CGBO, NSUB / NSS / TPG, UO, LD, L, W, M, TNOM and TEMP / DTEMP;
 *  the BetterSPICE extras cgs / cgd (fixed capacitors between the pins) and the body diode (IS 1 pA, N 1) of the power
 *  variants; the legacy defaults VTO 2 V, KP 0.1, LAMBDA 0.01, Rds(on) from the datasheet figures. ngspice's limiting
 *  (DEVfetlim on vgs or vgd, DEVlimvds, pnjlim on the bulk junction) in the load, MOS1convTest on the drain and bulk
 *  currents in Newton. Levels 2 (Grove-Frohman, mos2load.c) and 3 (semi-empirical, mos3load.c) as mos.rs ids2 / ids3 with
 *  their temperature update (beta J1; they ran on the level 1 equations before). The model before F17 had the channel, a
 *  body diode and the gate capacitors only: no bulk junctions, no RD from Rds(on), a voltage test of its own in Newton. */
class Mos extends Dev {
  spec: ParamSpec = { vto: { def: 2 }, kp: { def: 0.1, gt: 0 }, lambda: { def: 0.01, min: 0 }, bodyDiode: { def: 0 }, cgs: { def: 0 }, cgd: { def: 0 }, rds_on: { def: undefined } };
  nl = true; iter = true; rust = true;
  ty = 1;
  /** the model (mos.rs MosModel, NaN = not given) and its temperature-adjusted values (MosT) */
  md: Record<string, number> = {};
  T: Record<string, number> = {};
  /** d g s b d' s' as nodes of this engine (0 = ground) */
  n6 = [0, 0, 0, 0, 0, 0];
  // the last load (ngspice state0)
  vgs = 0; vds = 0; vbs = 0; von = 0; cd = 0; gm = 0; gds = 0; gmbs = 0; gbd = 0; gbs = 0; cbd = 0; cbs = 0; mode = 1;
  cap = [0, 0, 0];
  // the last accepted point (ngspice state1) for the Meyer charges
  vgs1 = 0; vds1 = 0; vbs1 = 0; cap1 = [0, 0, 0];
  /** qgs qgd qgb qbd qbs */
  qs = [new QSt(), new QSt(), new QSt(), new QSt(), new QSt()];
  hasQ = false;
  sv = new Float64Array(22);
  rhs = new Float64Array(6);
  body: Diode | null = null;
  ccgs = new JCapState(); ccgd = new JCapState();
  cgsX = 0; cgdX = 0;
  private started = false;
  setup() {
    const part = this.part, isPChannel = part.type === 'pmos';
    this.ty = isPChannel ? -1 : 1;
    const parameters = mosPr(part);
    const getGiven = (parameterNames: string[]) => { for (const name of parameterNames) if (parameters.has(name)) return parameters.get(name)!; return undefined; };
    const getOrDefault = (parameterNames: string[], defaultValue: number) => getGiven(parameterNames) ?? defaultValue;
    let vto = getGiven(['vto', 'vt0']), kp = getGiven(['kp']), lambda = getGiven(['lambda']);
    const givenOxideThickness = getGiven(['tox']), tox = givenOxideThickness !== undefined && givenOxideThickness !== 0 ? givenOxideThickness : undefined, nsub = getGiven(['nsub']);
    // mos.rs from_part: LEVEL 2 or 3 picks that level, anything else level 1
    const requestedLevel = Math.trunc(getOrDefault(['level'], 1)), level = requestedLevel === 2 || requestedLevel === 3 ? requestedLevel : 1;
    if (level === 1) {
      // the legacy part defaults (a plain schematic MOSFET without a model card)
      if (vto === undefined && nsub === undefined) vto = isPChannel ? -2 : 2;
      if (kp === undefined && tox === undefined) {
        const partParameters = part.p ?? {}, rawRdsOn = partParameters.rds_on, hasRdsOn = rawRdsOn !== undefined && rawRdsOn !== null && !(typeof rawRdsOn === 'string' && !rawRdsOn.trim());
        const rdsOn = Number(rawRdsOn);
        kp = hasRdsOn ? 1 / (Math.max(Number.isFinite(rdsOn) ? rdsOn : 0.1, 1e-6) * Math.max(10 - Math.abs(vto ?? 0), 1)) : 0.1;
      }
      if (lambda === undefined) lambda = 0.01;
    }
    if (lambda === undefined) lambda = 0;
    if (part.variant === 'dep' && vto !== undefined) vto = isPChannel ? Math.abs(vto) : -Math.abs(vto);
    const powerVariant = part.variant === 'power' || part.variant === 'gan' || part.variant === 'sic';
    const nominalTemperatureCelsius = getGiven(['tnom', 'tref']), temperatureCelsius = getGiven(['temp']);
    this.md = {
      vto: vto ?? NaN, vtoG: vto !== undefined ? 1 : 0, kp: kp ?? NaN, kpG: kp !== undefined ? 1 : 0, lambda,
      gamma: getGiven(['gamma']) ?? NaN, phi: getGiven(['phi']) ?? NaN, rd: getGiven(['rd']) ?? NaN, rs: getGiven(['rs']) ?? NaN, rsh: getGiven(['rsh']) ?? NaN,
      cbd: getGiven(['cbd']) ?? NaN, cbs: getGiven(['cbs']) ?? NaN, is: getOrDefault(['is'], 1e-14), pb: getOrDefault(['pb'], 0.8), cgso: getOrDefault(['cgso'], 0), cgdo: getOrDefault(['cgdo'], 0), cgbo: getOrDefault(['cgbo'], 0),
      cj: getGiven(['cj']) ?? NaN, mj: getOrDefault(['mj'], 0.5), cjsw: getGiven(['cjsw']) ?? NaN, mjsw: getOrDefault(['mjsw'], level === 1 ? 0.5 : 0.33), js: getOrDefault(['js'], 0), tox: tox ?? NaN, ld: getOrDefault(['ld'], 0),
      level, delta: getOrDefault(['delta'], 0), uexp: getOrDefault(['uexp'], 0), ucrit: getOrDefault(['ucrit'], 1e4), vmax: getOrDefault(['vmax'], 0), xj: getOrDefault(['xj'], 0), neff: getOrDefault(['neff'], 1), nfs: getOrDefault(['nfs'], 0),
      theta: getOrDefault(['theta'], 0), eta: getOrDefault(['eta'], 0), kappa: getOrDefault(['kappa'], 0.2), xl: getOrDefault(['xl'], 0), wd: getOrDefault(['wd'], 0), xw: getOrDefault(['xw'], 0), delvto: getOrDefault(['delvto', 'delvt0'], 0),
      uo: getGiven(['uo', 'u0']) ?? NaN, fc: getOrDefault(['fc'], 0.5), nsub: nsub ?? NaN, tpg: getGiven(['tpg']) ?? NaN, nss: getGiven(['nss']) ?? NaN,
      l: getOrDefault(['l'], 1e-4), w: getOrDefault(['w'], 1e-4), ad: getOrDefault(['ad'], 0), as: getOrDefault(['as'], 0), pd: getOrDefault(['pd'], 0), ps: getOrDefault(['ps'], 0), nrd: getOrDefault(['nrd'], 1), nrs: getOrDefault(['nrs'], 1),
      mult: getOrDefault(['mult', 'm'], 1), tnom: nominalTemperatureCelsius !== undefined ? nominalTemperatureCelsius + M_CTOK : NaN, temp: temperatureCelsius !== undefined ? temperatureCelsius + M_CTOK : NaN, dtemp: getOrDefault(['dtemp'], 0),
    };
    const numericPartParameter = (name: string) => { const raw = (part.p ?? {})[name], value = typeof raw === 'boolean' ? (raw ? 1 : 0) : Number(raw); return Number.isFinite(value) ? value : 0; };
    this.cgsX = numericPartParameter('cgs'); this.cgdX = numericPartParameter('cgd');
    const bodyDiodeRaw = (part.p ?? {}).bodyDiode;
    const includeBodyDiode = (bodyDiodeRaw === undefined || bodyDiodeRaw === null ? (powerVariant ? 1 : 0) : numericPartParameter('bodyDiode')) !== 0;
    this.level = level;
    this.T = this.temp();
    this.nInternal = (this.T.gdr !== 0 ? 1 : 0) + (this.T.gsr !== 0 ? 1 : 0);
    if (includeBodyDiode) {
      if (!this.body) { this.body = new Diode({ id: part.id, type: 'diode', pins: [], p: { is: 1e-12, n: 1 } } as unknown as BscPart, [0, 0]); this.body.init(); }
    } else this.body = null;
    const temperatureValues = this.T;
    this.hasQ = temperatureValues.oxcap !== 0 || temperatureValues.cgs_ov !== 0 || temperatureValues.cgd_ov !== 0 || temperatureValues.cgb_ov !== 0 || temperatureValues.czbd !== 0 || temperatureValues.czbdsw !== 0 || temperatureValues.czbs !== 0 || temperatureValues.czbssw !== 0;
    // mos.rs Mos::new: von starts at the threshold
    if (!this.started) { this.von = this.ty * temperatureValues.tvto; this.started = true; }
  }
  /** mos.rs temp_update (ngspice mos1temp.c, mos2temp.c, mos3temp.c) */
  temp(): Record<string, number> {
    const model = this.md, polarity = this.ty, level = model.level;
    const nominalTemperature = Number.isFinite(model.tnom) ? model.tnom : M_REFTEMP;
    const temperature = Number.isFinite(model.temp) ? model.temp : M_REFTEMP + model.dtemp;
    const fact1 = nominalTemperature / M_REFTEMP, vtnom = nominalTemperature * M_KOQ, kt1 = M_BOLTZ * nominalTemperature;
    const egfet1 = 1.16 - (7.02e-4 * nominalTemperature * nominalTemperature) / (nominalTemperature + 1108);
    const arg1 = -egfet1 / (kt1 + kt1) + 1.1150877 / (M_BOLTZ * (M_REFTEMP + M_REFTEMP));
    const pbfact1 = -2 * vtnom * (1.5 * Math.log(fact1) + M_CHARGE * arg1);
    let phi = Number.isFinite(model.phi) ? model.phi : 0.6, gamma = Number.isFinite(model.gamma) ? model.gamma : 0, vt0 = model.vtoG ? model.vto : 0;
    // levels 2 and 3: TOX 1e-7 by default
    const effectiveOxideThickness = level === 1 ? model.tox : Number.isFinite(model.tox) ? model.tox : 1e-7;
    const oxideCapacitance = Number.isFinite(effectiveOxideThickness) ? M_EPSOX / effectiveOxideThickness : 0;
    const mobility = Number.isFinite(model.uo) ? model.uo : 600;
    let kp = model.kpG ? model.kp : 2e-5;
    let xd = 0, alpha = 0, coeffDep = 0;
    if (oxideCapacitance !== 0) {
      if (!model.kpG) kp = mobility * oxideCapacitance * 1e-4;
      if (Number.isFinite(model.nsub)) {
        const substrateDoping = model.nsub;
        const ni = level === 3 ? 1.45e16 * ((nominalTemperature / 300) * Math.sqrt(nominalTemperature / 300) * Math.exp(0.5 * egfet1 * ((1 / 300) - (1 / nominalTemperature)) / M_KOQ)) : 1.45e16;
        if (substrateDoping * 1e6 > ni) {
          if (!Number.isFinite(model.phi)) phi = Math.max(2 * vtnom * Math.log(substrateDoping * 1e6 / ni), 0.1);
          const fermis = polarity * 0.5 * phi;
          let wkfng = 3.2;
          const tpg = Number.isFinite(model.tpg) ? model.tpg : 1;
          if (tpg !== 0) { const fermig = polarity * tpg * 0.5 * egfet1; wkfng = 3.25 + 0.5 * egfet1 - fermig; }
          const wkfngs = wkfng - (3.25 + 0.5 * egfet1 + fermis);
          if (!Number.isFinite(model.gamma)) {
            gamma = Math.sqrt(2 * 11.70 * 8.854214871e-12 * M_CHARGE * substrateDoping * 1e6) / oxideCapacitance;
            if (level === 3) gamma = Math.sqrt(2 * M_EPSSIL * M_CHARGE * substrateDoping * 1e6) / oxideCapacitance;
          }
          if (!model.vtoG) { const nss = Number.isFinite(model.nss) ? model.nss : 0, flatBandVoltage = wkfngs - nss * 1e4 * M_CHARGE / oxideCapacitance; vt0 = flatBandVoltage + polarity * (gamma * Math.sqrt(phi) + phi); }
          if (level === 2) xd = Math.sqrt((M_EPSSIL + M_EPSSIL) / (M_CHARGE * substrateDoping * 1e6));
          if (level === 3) { alpha = (M_EPSSIL + M_EPSSIL) / (M_CHARGE * substrateDoping * 1e6); coeffDep = Math.sqrt(alpha); }
        }
      }
    }
    const hasCj = Number.isFinite(model.cj), hasCjsw = Number.isFinite(model.cjsw), hasCbd = Number.isFinite(model.cbd), hasCbs = Number.isFinite(model.cbs);
    const vt = temperature * M_KOQ, ratio = temperature / nominalTemperature, fact2 = temperature / M_REFTEMP, kt = temperature * M_BOLTZ;
    const egfet = 1.16 - (7.02e-4 * temperature * temperature) / (temperature + 1108);
    const arg = -egfet / (kt + kt) + 1.1150877 / (M_BOLTZ * (M_REFTEMP + M_REFTEMP));
    const pbfact = -2 * vt * (1.5 * Math.log(fact2) + M_CHARGE * arg);
    const ratio4 = ratio * Math.sqrt(ratio), tkp = kp / ratio4, tuo = mobility / ratio4;
    const narrow3 = model.delta * 0.5 * Math.PI * M_EPSSIL / oxideCapacitance;
    const phio = (phi - pbfact1) / fact1, tphi = fact2 * phio + pbfact;
    const delv = level === 3 ? model.delvto : 0;
    const tvbi = delv + vt0 - polarity * (gamma * Math.sqrt(phi)) + 0.5 * (egfet1 - egfet) + polarity * 0.5 * (tphi - phi);
    const tvto = tvbi + polarity * gamma * Math.sqrt(tphi);
    const tsat = model.is * Math.exp(-egfet / vt + egfet1 / vtnom), tsatd = model.js * Math.exp(-egfet / vt + egfet1 / vtnom);
    const pbo = (model.pb - pbfact1) / fact1, gmaold = (model.pb - pbo) / pbo;
    let capfact = 1 / (1 + model.mj * (4e-4 * (nominalTemperature - M_REFTEMP) - gmaold));
    let temperatureCbd = (hasCbd ? model.cbd : 0) * capfact, temperatureCbs = (hasCbs ? model.cbs : 0) * capfact, temperatureCj = (hasCj ? model.cj : 0) * capfact;
    capfact = 1 / (1 + model.mjsw * (4e-4 * (nominalTemperature - M_REFTEMP) - gmaold));
    let temperatureCjsw = (hasCjsw ? model.cjsw : 0) * capfact;
    const tbulkpot = fact2 * pbo + pbfact, gmanew = (tbulkpot - pbo) / pbo;
    capfact = 1 + model.mj * (4e-4 * (temperature - M_REFTEMP) - gmanew);
    temperatureCbd *= capfact; temperatureCbs *= capfact; temperatureCj *= capfact;
    temperatureCjsw *= 1 + model.mjsw * (4e-4 * (temperature - M_REFTEMP) - gmanew);
    const tdepcap = model.fc * tbulkpot, multiplier = model.mult;
    const useSaturationCurrentDensity = level === 3 ? model.js !== 0 : tsatd !== 0, useJunctionAreaCurrents = useSaturationCurrentDensity && model.ad !== 0 && model.as !== 0;
    let criticalDrainVoltage: number, criticalSourceVoltage: number;
    if (!useJunctionAreaCurrents) { const junctionVoltage = vt * Math.log(vt / (Math.SQRT2 * multiplier * tsat)); criticalDrainVoltage = junctionVoltage; criticalSourceVoltage = junctionVoltage; }
    else { criticalDrainVoltage = vt * Math.log(vt / (Math.SQRT2 * multiplier * tsatd * model.ad)); criticalSourceVoltage = vt * Math.log(vt / (Math.SQRT2 * multiplier * tsatd * model.as)); }
    const junctionCapacitances = (hasJunctionCap: boolean, temperatureCap: number, area: number, perimeter: number): [number, number] => [hasJunctionCap ? temperatureCap * multiplier : hasCj ? temperatureCj * area * multiplier : 0, hasCjsw ? temperatureCjsw * perimeter * multiplier : 0];
    const [czbd, czbdsw] = junctionCapacitances(hasCbd, temperatureCbd, model.ad, model.pd), [czbs, czbssw] = junctionCapacitances(hasCbs, temperatureCbs, model.as, model.ps);
    const a = 1 - model.fc, sarg = Math.exp(-model.mj * Math.log(a)), sargsw = Math.exp(-model.mjsw * Math.log(a));
    const depletionCoefficients = (bottomCapacitance: number, sidewallCapacitance: number): [number, number, number] => {
      const f2 = bottomCapacitance * (1 - model.fc * (1 + model.mj)) * sarg / a + sidewallCapacitance * (1 - model.fc * (1 + model.mjsw)) * sargsw / a;
      const f3 = bottomCapacitance * model.mj * sarg / a / tbulkpot + sidewallCapacitance * model.mjsw * sargsw / a / tbulkpot;
      const f4 = bottomCapacitance * tbulkpot * (1 - a * sarg) / (1 - model.mj) + sidewallCapacitance * tbulkpot * (1 - a * sargsw) / (1 - model.mjsw) - f3 / 2 * (tdepcap * tdepcap) - tdepcap * f2;
      return [f2, f3, f4];
    };
    const [f2d, f3d, f4d] = depletionCoefficients(czbd, czbdsw), [f2s, f3s, f4s] = depletionCoefficients(czbs, czbssw);
    const seriesConductance = (resistance: number, squares: number) => Number.isFinite(resistance) ? (resistance !== 0 ? multiplier / resistance : 0) : (Number.isFinite(model.rsh) && model.rsh !== 0 && squares !== 0 ? multiplier / (model.rsh * squares) : 0);
    const effectiveLength = level === 3 ? model.l - 2 * model.ld + model.xl : model.l - 2 * model.ld, effectiveWidth = level === 3 ? model.w - 2 * model.wd + model.xw : model.w;
    const drainSaturationCurrent = useJunctionAreaCurrents ? tsatd * multiplier * model.ad : multiplier * tsat, sourceSaturationCurrent = useJunctionAreaCurrents ? tsatd * multiplier * model.as : multiplier * tsat;
    return {
      vt, tphi, tvbi, tvto, tbulkpot, tdepcap, gamma, dsat: drainSaturationCurrent, ssat: sourceSaturationCurrent, vcrit_d: criticalDrainVoltage, vcrit_s: criticalSourceVoltage, czbd, czbdsw, czbs, czbssw, f2d, f3d, f4d, f2s, f3s, f4s,
      gdr: seriesConductance(model.rd, model.nrd), gsr: seriesConductance(model.rs, model.nrs), beta: tkp * multiplier * effectiveWidth / effectiveLength, oxcap: oxideCapacitance * effectiveLength * multiplier * effectiveWidth,
      leff: effectiveLength, weff: effectiveWidth, cox: oxideCapacitance, tuo, xd, alpha, coeffDep, narrow3,
      cgs_ov: model.cgso * multiplier * effectiveWidth, cgd_ov: model.cgdo * multiplier * effectiveWidth, cgb_ov: model.cgbo * multiplier * effectiveLength,
    };
  }
  /** the nodes d g s b d' s' (the internal d' and s' behind RD and RS, mos.rs setup) */
  nodes6(): number[] {
    const externalNodes = this.n, internalNodes = this.n6;
    let internalIndex = 0;
    internalNodes[0] = externalNodes[0]; internalNodes[1] = externalNodes[1]; internalNodes[2] = externalNodes[2]; internalNodes[3] = externalNodes.length >= 4 ? externalNodes[3] : externalNodes[2];
    internalNodes[4] = this.T.gdr !== 0 ? this.internal[internalIndex++] : externalNodes[0];
    internalNodes[5] = this.T.gsr !== 0 ? this.internal[internalIndex++] : externalNodes[2];
    return internalNodes;
  }
  /** (vgs, vds, vbs) in the n-type frame at the internal nodes (mos.rs volts) */
  volts(ctx: Ctx): [number, number, number] { this.voltsTo(ctx); return [this.uGs, this.uDs, this.uBs]; }
  /** volts() into uGs, uDs, uBs (the Newton loop's calls make no array) */
  uGs = 0; uDs = 0; uBs = 0;
  voltsTo(ctx: Ctx) {
    const nodes = this.nodes6(), polarity = this.ty, sourceVoltage = nv(ctx, nodes[5]);
    this.uGs = polarity * (nv(ctx, nodes[1]) - sourceVoltage); this.uDs = polarity * (nv(ctx, nodes[4]) - sourceVoltage); this.uBs = polarity * (nv(ctx, nodes[3]) - sourceVoltage);
  }
  /** the model level (a field: the level 1 drain current is on every Newton iteration's path) */
  level = 1;
  /** mos.rs ids: the drain current (cdrain, gm, gds, gmbs, von, vdsat), level 1 here (mos1load.c Shichman-Hodges), levels 2
   *  and 3 in mosIds2 / mosIds3 */
  ids(gateSourceVoltage: number, drainSourceVoltage: number, bulkSourceVoltage: number): [number, number, number, number, number, number] {
    if (this.level !== 1) return this.level === 2 ? mosIds2(this.md, this.T, this.ty, gateSourceVoltage, drainSourceVoltage, bulkSourceVoltage) : mosIds3(this.md, this.T, this.ty, gateSourceVoltage, drainSourceVoltage, bulkSourceVoltage);
    const temperatureValues = this.T;
    let bulkDepletionFactor: number;
    if (bulkSourceVoltage <= 0) bulkDepletionFactor = Math.sqrt(temperatureValues.tphi - bulkSourceVoltage);
    else { const squareRootPhi = Math.sqrt(temperatureValues.tphi); bulkDepletionFactor = Math.max(squareRootPhi - bulkSourceVoltage / (squareRootPhi + squareRootPhi), 0); }
    const von = temperatureValues.tvbi * this.ty + temperatureValues.gamma * bulkDepletionFactor, gateOverdriveVoltage = gateSourceVoltage - von, saturationVoltage = Math.max(gateOverdriveVoltage, 0);
    // gmbs = gm gamma (-d sarg / d vbs): 1 / (2 sarg) on the square-root branch, 1 / (2 sqrt(phi)) on the linearised one of
    // a forward-biased bulk (mos.rs ids1, OR1-4; ngspice's mos1load.c keeps 1 / (2 sarg) there)
    const bulkTransconductanceFactor = bulkDepletionFactor <= 0 ? 0 : bulkSourceVoltage <= 0 ? temperatureValues.gamma / (bulkDepletionFactor + bulkDepletionFactor) : temperatureValues.gamma / (2 * Math.sqrt(temperatureValues.tphi));
    if (gateOverdriveVoltage <= 0) return [0, 0, 0, 0, von, saturationVoltage];
    const beta = temperatureValues.beta, lambda = this.md.lambda, channelConductanceFactor = beta * (1 + lambda * drainSourceVoltage);
    if (gateOverdriveVoltage <= drainSourceVoltage) { const transconductance = channelConductanceFactor * gateOverdriveVoltage; return [channelConductanceFactor * gateOverdriveVoltage * gateOverdriveVoltage * 0.5, transconductance, lambda * beta * gateOverdriveVoltage * gateOverdriveVoltage * 0.5, transconductance * bulkTransconductanceFactor, von, saturationVoltage]; }
    const transconductance = channelConductanceFactor * drainSourceVoltage;
    return [channelConductanceFactor * drainSourceVoltage * (gateOverdriveVoltage - 0.5 * drainSourceVoltage), transconductance, channelConductanceFactor * (gateOverdriveVoltage - drainSourceVoltage) + lambda * beta * drainSourceVoltage * (gateOverdriveVoltage - 0.5 * drainSourceVoltage), transconductance * bulkTransconductanceFactor, von, saturationVoltage];
  }
  /** the body diode's nodes: anode the source, cathode the drain for an n-channel, the other way round for a p-channel */
  bodyNodes(bodyDiode: Diode) { const externalNodes = this.n; bodyDiode.n[0] = this.ty > 0 ? externalNodes[2] : externalNodes[0]; bodyDiode.n[1] = this.ty > 0 ? externalNodes[0] : externalNodes[2]; }
  /** mos.rs load, its limiting: fetlim on vgs (vds >= 0) or vgd, limvds, pnjlim on the bulk junction (noncon) */
  limitLoad(ctx: Ctx, predictedPoint: boolean) {
    this.voltsTo(ctx);
    let gateSourceVoltage = this.uGs, drainSourceVoltage = this.uDs, bulkSourceVoltage = this.uBs;
    if (predictedPoint) { this.vgs = gateSourceVoltage; this.vds = drainSourceVoltage; this.vbs = bulkSourceVoltage; }
    let gateDrainVoltage = gateSourceVoltage - drainSourceVoltage;
    const previousGateDrainVoltage = this.vgs - this.vds, thresholdVoltage = this.von * this.ty, temperatureValues = this.T;
    if (this.vds >= 0) { gateSourceVoltage = fetlim(gateSourceVoltage, this.vgs, thresholdVoltage); drainSourceVoltage = gateSourceVoltage - gateDrainVoltage; drainSourceVoltage = limvds(drainSourceVoltage, this.vds); gateDrainVoltage = gateSourceVoltage - drainSourceVoltage; }
    else { gateDrainVoltage = fetlim(gateDrainVoltage, previousGateDrainVoltage, thresholdVoltage); drainSourceVoltage = gateSourceVoltage - gateDrainVoltage; drainSourceVoltage = -limvds(-drainSourceVoltage, -this.vds); gateSourceVoltage = gateDrainVoltage + drainSourceVoltage; }
    let limited: boolean;
    if (drainSourceVoltage >= 0) { const limitResult = pnjlimL(bulkSourceVoltage, this.vbs, temperatureValues.vt, temperatureValues.vcrit_s); bulkSourceVoltage = limitResult[0]; limited = limitResult[1]; }
    else { const limitResult = pnjlimL(bulkSourceVoltage - drainSourceVoltage, this.vbs - this.vds, temperatureValues.vt, temperatureValues.vcrit_d); bulkSourceVoltage = limitResult[0] + drainSourceVoltage; limited = limitResult[1]; }
    this.vgs = gateSourceVoltage; this.vds = drainSourceVoltage; this.vbs = bulkSourceVoltage;
    const bodyDiode = this.body;
    if (bodyDiode) { this.bodyNodes(bodyDiode); if (bodyDiode.limitLoad(ctx, predictedPoint)) limited = true; }
    return limited;
  }
  /** mos.rs junction: a bulk junction's current and conductance with gmin */
  static junction(junctionVoltage: number, saturationCurrent: number, thermalVoltage: number, minimumConductance: number): [number, number] {
    if (junctionVoltage <= -3 * thermalVoltage) return [minimumConductance * junctionVoltage - saturationCurrent, minimumConductance];
    const exponential = expc(junctionVoltage / thermalVoltage);
    return [saturationCurrent * (exponential - 1) + minimumConductance * junctionVoltage, saturationCurrent * exponential / thermalVoltage + minimumConductance];
  }
  /** junction() into jI, jG */
  jI = 0; jG = 0;
  junctionTo(junctionVoltage: number, saturationCurrent: number, thermalVoltage: number, minimumConductance: number) {
    if (junctionVoltage <= -3 * thermalVoltage) { this.jI = minimumConductance * junctionVoltage - saturationCurrent; this.jG = minimumConductance; return; }
    const exponential = expc(junctionVoltage / thermalVoltage);
    this.jI = saturationCurrent * (exponential - 1) + minimumConductance * junctionVoltage; this.jG = saturationCurrent * exponential / thermalVoltage + minimumConductance;
  }
  /** mos.rs bulk_charge */
  bulkQ(junctionVoltage: number, bottomCapacitance: number, sidewallCapacitance: number, f2: number, f3: number, f4: number): [number, number] {
    if (bottomCapacitance === 0 && sidewallCapacitance === 0) return [0, 0];
    const temperatureValues = this.T, mj = this.md.mj, mjsw = this.md.mjsw;
    if (junctionVoltage < temperatureValues.tdepcap) {
      const potentialRatio = 1 - junctionVoltage / temperatureValues.tbulkpot;
      const sarg = mj === 0.5 ? 1 / Math.sqrt(potentialRatio) : Math.exp(-mj * Math.log(potentialRatio)), sargsw = mjsw === 0.5 ? 1 / Math.sqrt(potentialRatio) : Math.exp(-mjsw * Math.log(potentialRatio));
      return [temperatureValues.tbulkpot * (bottomCapacitance * (1 - potentialRatio * sarg) / (1 - mj) + sidewallCapacitance * (1 - potentialRatio * sargsw) / (1 - mjsw)), bottomCapacitance * sarg + sidewallCapacitance * sargsw];
    }
    return [f4 + junctionVoltage * (f2 + junctionVoltage * (f3 / 2)), f2 + f3 * junctionVoltage];
  }
  /** mos.rs load: the equations at the point limitLoad left (vgs, vds, vbs), stamped as ngspice's 22 entries */
  stampNL(ctx: Ctx) {
    const polarity = this.ty, temperatureValues = this.T, thermalVoltage = temperatureValues.vt, minimumConductance = 1e-12;
    const gateSourceVoltage = this.vgs, drainSourceVoltage = this.vds, bulkSourceVoltage = this.vbs;
    const bulkDrainVoltage = bulkSourceVoltage - drainSourceVoltage, gateDrainVoltage = gateSourceVoltage - drainSourceVoltage, gateBulkVoltage = gateSourceVoltage - bulkSourceVoltage;
    this.junctionTo(bulkSourceVoltage, temperatureValues.ssat, thermalVoltage, minimumConductance);
    let sourceJunctionCurrent = this.jI, sourceJunctionConductance = this.jG;
    this.junctionTo(bulkDrainVoltage, temperatureValues.dsat, thermalVoltage, minimumConductance);
    let drainJunctionCurrent = this.jI, drainJunctionConductance = this.jG;
    const channelMode = drainSourceVoltage >= 0 ? 1 : -1;
    const [channelDrainCurrent, transconductance, drainSourceConductance, bulkTransconductance, von, saturationVoltage] = channelMode > 0 ? this.ids(gateSourceVoltage, drainSourceVoltage, bulkSourceVoltage) : this.ids(gateDrainVoltage, -drainSourceVoltage, bulkDrainVoltage);
    let drainCurrent = channelMode * channelDrainCurrent - drainJunctionCurrent;
    let gateSourceCapacitanceConductance = 0, gateDrainCapacitanceConductance = 0, gateBulkCapacitanceConductance = 0, gateSourceEquivalentCurrent = 0, gateDrainEquivalentCurrent = 0, gateBulkEquivalentCurrent = 0;
    if (this.hasQ) {
      // bulk junction charges and the Meyer gate charges (half from this point, half from the last accepted one)
      const [drainBulkCharge, drainBulkCapacitance] = this.bulkQ(bulkDrainVoltage, temperatureValues.czbd, temperatureValues.czbdsw, temperatureValues.f2d, temperatureValues.f3d, temperatureValues.f4d), [sourceBulkCharge, sourceBulkCapacitance] = this.bulkQ(bulkSourceVoltage, temperatureValues.czbs, temperatureValues.czbssw, temperatureValues.f2s, temperatureValues.f3s, temperatureValues.f4s);
      const operatingPoint = !!ctx.dc, integrationConductanceFactor = operatingPoint ? 0 : ag0(ctx);
      const drainBulkChargeCurrent = this.qs[3].integ(ctx, drainBulkCharge), sourceBulkChargeCurrent = this.qs[4].integ(ctx, sourceBulkCharge);
      drainJunctionConductance += integrationConductanceFactor * drainBulkCapacitance; drainJunctionCurrent += drainBulkChargeCurrent; drainCurrent -= drainBulkChargeCurrent; sourceJunctionConductance += integrationConductanceFactor * sourceBulkCapacitance; sourceJunctionCurrent += sourceBulkChargeCurrent;
      const meyerCapacitances = channelMode > 0 ? qmeyer(gateSourceVoltage, gateDrainVoltage, von, saturationVoltage, temperatureValues.tphi, temperatureValues.oxcap) : qmeyer(gateDrainVoltage, gateSourceVoltage, von, saturationVoltage, temperatureValues.tphi, temperatureValues.oxcap);
      const meyerGateSourceCapacitance = channelMode > 0 ? meyerCapacitances[0] : meyerCapacitances[1], meyerGateDrainCapacitance = channelMode > 0 ? meyerCapacitances[1] : meyerCapacitances[0], meyerGateBulkCapacitance = meyerCapacitances[2];
      this.cap[0] = meyerGateSourceCapacitance; this.cap[1] = meyerGateDrainCapacitance; this.cap[2] = meyerGateBulkCapacitance;
      const gateCapacitances = operatingPoint ? [2 * meyerGateSourceCapacitance + temperatureValues.cgs_ov, 2 * meyerGateDrainCapacitance + temperatureValues.cgd_ov, 2 * meyerGateBulkCapacitance + temperatureValues.cgb_ov] : [meyerGateSourceCapacitance + this.cap1[0] + temperatureValues.cgs_ov, meyerGateDrainCapacitance + this.cap1[1] + temperatureValues.cgd_ov, meyerGateBulkCapacitance + this.cap1[2] + temperatureValues.cgb_ov];
      const previousGateSourceVoltage = this.vgs1, previousGateDrainVoltage = previousGateSourceVoltage - this.vds1, previousGateBulkVoltage = previousGateSourceVoltage - this.vbs1;
      const terminalVoltages = [gateSourceVoltage, gateDrainVoltage, gateBulkVoltage], previousTerminalVoltages = [previousGateSourceVoltage, previousGateDrainVoltage, previousGateBulkVoltage], gateConductances = [0, 0, 0], equivalentCurrents = [0, 0, 0];
      for (let capacitorIndex = 0; capacitorIndex < 3; capacitorIndex++) {
        const gateCharge = operatingPoint ? terminalVoltages[capacitorIndex] * gateCapacitances[capacitorIndex] : (terminalVoltages[capacitorIndex] - previousTerminalVoltages[capacitorIndex]) * gateCapacitances[capacitorIndex] + this.qs[capacitorIndex].q1;
        const gateChargeCurrent = this.qs[capacitorIndex].integ(ctx, gateCharge);
        gateConductances[capacitorIndex] = integrationConductanceFactor * gateCapacitances[capacitorIndex]; equivalentCurrents[capacitorIndex] = gateChargeCurrent - gateConductances[capacitorIndex] * terminalVoltages[capacitorIndex];
      }
      gateSourceCapacitanceConductance = gateConductances[0]; gateDrainCapacitanceConductance = gateConductances[1]; gateBulkCapacitanceConductance = gateConductances[2]; gateSourceEquivalentCurrent = equivalentCurrents[0]; gateDrainEquivalentCurrent = equivalentCurrents[1]; gateBulkEquivalentCurrent = equivalentCurrents[2];
    }
    this.von = polarity * von; this.mode = channelMode; this.cd = drainCurrent; this.gm = transconductance; this.gds = drainSourceConductance; this.gmbs = bulkTransconductance;
    this.gbd = drainJunctionConductance; this.gbs = sourceJunctionConductance; this.cbd = drainJunctionCurrent; this.cbs = sourceJunctionCurrent;
    const sourceBulkEquivalentCurrent = polarity * (sourceJunctionCurrent - sourceJunctionConductance * bulkSourceVoltage), drainBulkEquivalentCurrent = polarity * (drainJunctionCurrent - drainJunctionConductance * bulkDrainVoltage);
    let forwardModeWeight: number, reverseModeWeight: number, drainEquivalentCurrent: number;
    if (channelMode >= 0) { forwardModeWeight = 1; reverseModeWeight = 0; drainEquivalentCurrent = polarity * (channelDrainCurrent - drainSourceConductance * drainSourceVoltage - transconductance * gateSourceVoltage - bulkTransconductance * bulkSourceVoltage); }
    else { forwardModeWeight = 0; reverseModeWeight = 1; drainEquivalentCurrent = -polarity * (channelDrainCurrent - drainSourceConductance * (-drainSourceVoltage) - transconductance * gateDrainVoltage - bulkTransconductance * bulkDrainVoltage); }
    const rightHandSide = this.rhs;
    rightHandSide[0] = 0; rightHandSide[2] = 0;
    rightHandSide[1] = -(polarity * (gateSourceEquivalentCurrent + gateBulkEquivalentCurrent + gateDrainEquivalentCurrent));
    rightHandSide[3] = -(sourceBulkEquivalentCurrent + drainBulkEquivalentCurrent - polarity * gateBulkEquivalentCurrent);
    rightHandSide[4] = drainBulkEquivalentCurrent - drainEquivalentCurrent + polarity * gateDrainEquivalentCurrent;
    rightHandSide[5] = drainEquivalentCurrent + sourceBulkEquivalentCurrent + polarity * gateSourceEquivalentCurrent;
    const drainSeriesConductance = temperatureValues.gdr, sourceSeriesConductance = temperatureValues.gsr, stampValues = this.sv;
    stampValues[0] = drainSeriesConductance; stampValues[1] = gateDrainCapacitanceConductance + gateSourceCapacitanceConductance + gateBulkCapacitanceConductance; stampValues[2] = sourceSeriesConductance; stampValues[3] = drainJunctionConductance + sourceJunctionConductance + gateBulkCapacitanceConductance;
    stampValues[4] = drainSeriesConductance + drainSourceConductance + drainJunctionConductance + reverseModeWeight * (transconductance + bulkTransconductance) + gateDrainCapacitanceConductance; stampValues[5] = sourceSeriesConductance + drainSourceConductance + sourceJunctionConductance + forwardModeWeight * (transconductance + bulkTransconductance) + gateSourceCapacitanceConductance;
    stampValues[6] = -drainSeriesConductance; stampValues[7] = -gateBulkCapacitanceConductance; stampValues[8] = -gateDrainCapacitanceConductance; stampValues[9] = -gateSourceCapacitanceConductance; stampValues[10] = -sourceSeriesConductance; stampValues[11] = -gateBulkCapacitanceConductance; stampValues[12] = -drainJunctionConductance; stampValues[13] = -sourceJunctionConductance; stampValues[14] = -drainSeriesConductance;
    stampValues[15] = (forwardModeWeight - reverseModeWeight) * transconductance - gateDrainCapacitanceConductance; stampValues[16] = -drainJunctionConductance + (forwardModeWeight - reverseModeWeight) * bulkTransconductance; stampValues[17] = -drainSourceConductance - forwardModeWeight * (transconductance + bulkTransconductance);
    stampValues[18] = -(forwardModeWeight - reverseModeWeight) * transconductance - gateSourceCapacitanceConductance; stampValues[19] = -sourceSeriesConductance; stampValues[20] = -sourceJunctionConductance - (forwardModeWeight - reverseModeWeight) * bulkTransconductance; stampValues[21] = -drainSourceConductance - reverseModeWeight * (transconductance + bulkTransconductance);
    const nodes = this.nodes6(), matrixSize = ctx.S, matrix = ctx.A;
    for (let stampIndex = 0; stampIndex < 22; stampIndex++) {
      const rowNode = nodes[MOS_STAMPS[stampIndex][0]], columnNode = nodes[MOS_STAMPS[stampIndex][1]];
      if (rowNode > 0 && columnNode > 0) { const matrixIndex = (rowNode - 1) * matrixSize + columnNode - 1; matrix[matrixIndex] += stampValues[stampIndex]; gw(matrix, matrixIndex); }
    }
    for (let terminalIndex = 0; terminalIndex < 6; terminalIndex++) if (nodes[terminalIndex] > 0) ctx.z[nodes[terminalIndex] - 1] += rightHandSide[terminalIndex];
    const bodyDiode = this.body;
    if (bodyDiode) { this.bodyNodes(bodyDiode); bodyDiode.stampNL(ctx); }
  }
  /** ngspice MOS1convTest (mos.rs converged): the drain and bulk currents predicted at the solution, then the body diode */
  converged(ctx: Ctx) {
    this.voltsTo(ctx);
    const gateSourceVoltage = this.uGs, drainSourceVoltage = this.uDs, bulkSourceVoltage = this.uBs;
    const bulkDrainVoltage = bulkSourceVoltage - drainSourceVoltage, gateDrainVoltage = gateSourceVoltage - drainSourceVoltage, previousGateDrainVoltage = this.vgs - this.vds;
    const bulkSourceVoltageChange = bulkSourceVoltage - this.vbs, bulkDrainVoltageChange = bulkDrainVoltage - (this.vbs - this.vds), gateSourceVoltageChange = gateSourceVoltage - this.vgs, drainSourceVoltageChange = drainSourceVoltage - this.vds, gateDrainVoltageChange = gateDrainVoltage - previousGateDrainVoltage;
    const predictedDrainCurrent = this.mode >= 0 ? this.cd - this.gbd * bulkDrainVoltageChange + this.gmbs * bulkSourceVoltageChange + this.gm * gateSourceVoltageChange + this.gds * drainSourceVoltageChange
      : this.cd - (this.gbd - this.gmbs) * bulkDrainVoltageChange - this.gm * gateDrainVoltageChange + this.gds * drainSourceVoltageChange;
    const predictedBulkCurrent = this.cbs + this.cbd + this.gbd * bulkDrainVoltageChange + this.gbs * bulkSourceVoltageChange;
    const relativeTolerance = CONV.reltol, absoluteTolerance = CONV.abstol;
    if (Math.abs(predictedDrainCurrent - this.cd) >= relativeTolerance * Math.max(Math.abs(predictedDrainCurrent), Math.abs(this.cd)) + absoluteTolerance) return false;
    const bulkCurrent = this.cbs + this.cbd;
    if (Math.abs(predictedBulkCurrent - bulkCurrent) > relativeTolerance * Math.max(Math.abs(predictedBulkCurrent), Math.abs(bulkCurrent)) + absoluteTolerance) return false;
    const bodyDiode = this.body;
    if (bodyDiode) { this.bodyNodes(bodyDiode); return bodyDiode.converged(ctx); }
    return true;
  }
  stampA(ctx: Ctx) {
    const [drainNode, gateNode, sourceNode] = this.n;
    if (this.cgsX > 0) stG(ctx, gateNode, sourceNode, this.ccgs.k(ctx) * this.cgsX);
    if (this.cgdX > 0) stG(ctx, gateNode, drainNode, this.ccgd.k(ctx) * this.cgdX);
  }
  stampZ(ctx: Ctx) {
    const [drainNode, gateNode, sourceNode] = this.n;
    if (this.cgsX > 0) stI(ctx, gateNode, sourceNode, this.ccgs.hist(ctx, this.cgsX * this.ccgs.v));
    if (this.cgdX > 0) stI(ctx, gateNode, drainNode, this.ccgd.hist(ctx, this.cgdX * this.ccgd.v));
  }
  accept(ctx: Ctx) {
    // mos.rs pin_currents: the current into each terminal from the last load's linearisation (exact at convergence)
    const nodes = this.nodes6(), terminalCurrents = [0, 0, 0, 0, 0, 0], stampValues = this.sv;
    for (let stampIndex = 0; stampIndex < 22; stampIndex++) terminalCurrents[MOS_STAMPS[stampIndex][0]] += stampValues[stampIndex] * nv(ctx, nodes[MOS_STAMPS[stampIndex][1]]);
    for (let terminalIndex = 0; terminalIndex < 6; terminalIndex++) terminalCurrents[terminalIndex] -= this.rhs[terminalIndex];
    const [drainNode, gateNode, sourceNode] = this.n;
    let drainCurrent = terminalCurrents[0] + (nodes[4] === drainNode ? terminalCurrents[4] : 0), sourceCurrent = terminalCurrents[2] + (nodes[5] === sourceNode ? terminalCurrents[5] : 0), gateCurrent = terminalCurrents[1];
    const bulkCurrent = terminalCurrents[3];
    if (this.cgsX > 0) { const capacitorVoltage = nv(ctx, gateNode) - nv(ctx, sourceNode); this.ccgs.accept(ctx, this.cgsX * capacitorVoltage, this.cgsX * this.ccgs.v, capacitorVoltage); gateCurrent += this.ccgs.i; sourceCurrent -= this.ccgs.i; }
    if (this.cgdX > 0) { const capacitorVoltage = nv(ctx, gateNode) - nv(ctx, drainNode); this.ccgd.accept(ctx, this.cgdX * capacitorVoltage, this.cgdX * this.ccgd.v, capacitorVoltage); gateCurrent += this.ccgd.i; drainCurrent -= this.ccgd.i; }
    const bodyDiode = this.body;
    if (bodyDiode) {
      this.bodyNodes(bodyDiode); bodyDiode.accept(ctx);
      if (this.ty < 0) { drainCurrent += bodyDiode.pinI[0]; sourceCurrent += bodyDiode.pinI[1]; } else { sourceCurrent += bodyDiode.pinI[0]; drainCurrent += bodyDiode.pinI[1]; }
    }
    // the converged point becomes ngspice's state1 for the Meyer charges
    this.vgs1 = this.vgs; this.vds1 = this.vds; this.vbs1 = this.vbs; this.cap1[0] = this.cap[0]; this.cap1[1] = this.cap[1]; this.cap1[2] = this.cap[2];
    if (this.hasQ) for (const chargeState of this.qs) chargeState.accept();
    if (this.n.length >= 4) { this.pinI[0] = drainCurrent; this.pinI[1] = gateCurrent; this.pinI[2] = sourceCurrent; this.pinI[3] = bulkCurrent; }
    else { this.pinI[0] = drainCurrent; this.pinI[1] = gateCurrent; this.pinI[2] = sourceCurrent + bulkCurrent; }
  }
  lte(ctx: Ctx, record: LteRec) {
    if (this.hasQ) for (const chargeState of this.qs) recState(ctx, record, ctx.dc ? chargeState.q1 : chargeState.q0, chargeState.c0);
    const bodyDiode = this.body;
    if (bodyDiode) { this.bodyNodes(bodyDiode); bodyDiode.lte(ctx, record); }
    const [drainNode, gateNode, sourceNode] = this.n;
    if (this.cgsX > 0) this.ccgs.rec(ctx, record, this.cgsX * (nv(ctx, gateNode) - nv(ctx, sourceNode)), this.cgsX * this.ccgs.v);
    if (this.cgdX > 0) this.ccgd.rec(ctx, record, this.cgdX * (nv(ctx, gateNode) - nv(ctx, drainNode)), this.cgdX * this.ccgd.v);
  }
  save() {
    return {
      v: [this.vgs, this.vds, this.vbs, this.von, this.vgs1, this.vds1, this.vbs1, this.cap1[0], this.cap1[1], this.cap1[2], this.ccgs.v, this.ccgs.i, this.ccgs.q2, this.ccgd.v, this.ccgd.i, this.ccgd.q2],
      q: this.qs.map(q => [q.q1, q.c1, q.q2]), b: this.body ? this.body.save() : null,
    };
  }
  restore(s: any) {
    if (!s || !Array.isArray(s.v)) return;
    [this.vgs, this.vds, this.vbs, this.von, this.vgs1, this.vds1, this.vbs1] = s.v;
    this.cap1 = s.v.slice(7, 10);
    [this.ccgs.v, this.ccgs.i, this.ccgs.q2, this.ccgd.v, this.ccgd.i, this.ccgd.q2] = s.v.slice(10, 16);
    if (Array.isArray(s.q)) s.q.forEach((x: number[], k: number) => { if (this.qs[k]) [this.qs[k].q1, this.qs[k].c1, this.qs[k].q2] = x; });
    if (this.body && s.b !== null && s.b !== undefined) this.body.restore(s.b);
  }
  /** the state a turned-down step goes back to: what save() holds, in one kept array (the engine takes it at the start
   *  of every try of a step and uses it only within that try; save() made eight arrays and an object each time) */
  private sb = new Float64Array(31);
  snap(): any {
    const b = this.sb, q = this.qs;
    b[0] = this.vgs; b[1] = this.vds; b[2] = this.vbs; b[3] = this.von; b[4] = this.vgs1; b[5] = this.vds1; b[6] = this.vbs1;
    b[7] = this.cap1[0]; b[8] = this.cap1[1]; b[9] = this.cap1[2];
    b[10] = this.ccgs.v; b[11] = this.ccgs.i; b[12] = this.ccgs.q2; b[13] = this.ccgd.v; b[14] = this.ccgd.i; b[15] = this.ccgd.q2;
    for (let k = 0; k < 5; k++) { b[16 + 3 * k] = q[k].q1; b[17 + 3 * k] = q[k].c1; b[18 + 3 * k] = q[k].q2; }
    return this.body ? [b, this.body.snap()] : [b, null];
  }
  unsnap(s: any) {
    const b = s[0] as Float64Array, q = this.qs;
    this.vgs = b[0]; this.vds = b[1]; this.vbs = b[2]; this.von = b[3]; this.vgs1 = b[4]; this.vds1 = b[5]; this.vbs1 = b[6];
    this.cap1 = [b[7], b[8], b[9]];
    this.ccgs.v = b[10]; this.ccgs.i = b[11]; this.ccgs.q2 = b[12]; this.ccgd.v = b[13]; this.ccgd.i = b[14]; this.ccgd.q2 = b[15];
    for (let k = 0; k < 5; k++) { q[k].q1 = b[16 + 3 * k]; q[k].c1 = b[17 + 3 * k]; q[k].q2 = b[18 + 3 * k]; }
    if (this.body && s[1] !== null && s[1] !== undefined) this.body.unsnap(s[1]);
  }
  nlDesc(c: Ctx) { return `drain ${nv(c, this.n[0]).toFixed(3)} V, gate ${nv(c, this.n[1]).toFixed(3)} V, source ${nv(c, this.n[2]).toFixed(3)} V`; }
}
type MosIds = [number, number, number, number, number, number];
/** mos.rs ids2 (ngspice mos2load.c moseq2, Grove-Frohman): LAMBDA, DELTA, UCRIT / UEXP mobility, VMAX (Baum quartic),
 *  XJ, NEFF, NFS weak inversion; (cdrain, gm, gds, gmbs, von, vdsat) in the mode-swapped frame. A vdsat the quartic puts
 *  below zero is held at zero (mos.rs: BetterSPICE differs from ngspice there on purpose, docs/DEVICES.md) */
function mosIds2(md: Record<string, number>, t: Record<string, number>, ty: number, gateSourceVoltage: number, drainSourceVoltage: number, bulkSourceVoltage: number): MosIds {
  const SIG1 = [1, -1, 1, -1], SIG2 = [1, 1, -1, -1];
  const vt = t.vt, leff = t.leff, unscaledOx = t.cox * leff * md.w, oxideCap = unscaledOx * md.mult, betaInst = t.beta, gamma = t.gamma;
  const nsub = Number.isFinite(md.nsub) && md.nsub * 1e6 > 1.45e16 && t.cox !== 0 ? md.nsub : 0;
  const xd = t.xd, xj = md.xj, nfs = md.nfs, vmax = md.vmax;
  let xlamda = md.lambda;
  const tphi = t.tphi, sourceBulkPotential = tphi - bulkSourceVoltage;
  let sarg1: number, dsrgdb: number, d2sdb2: number, sphi: number, sphi3: number;
  if (bulkSourceVoltage <= 0) { sarg1 = Math.sqrt(sourceBulkPotential); dsrgdb = -0.5 / sarg1; d2sdb2 = 0.5 * dsrgdb / sourceBulkPotential; }
  else { sphi = Math.sqrt(tphi); sphi3 = tphi * sphi; sarg1 = sphi / (1 + 0.5 * bulkSourceVoltage / tphi); const tmp = sarg1 / sphi3; dsrgdb = -0.5 * sarg1 * tmp; d2sdb2 = -dsrgdb * tmp; }
  let barg: number, dbrgdb: number, d2bdb2: number;
  if (bulkSourceVoltage - drainSourceVoltage <= 0) { barg = Math.sqrt(sourceBulkPotential + drainSourceVoltage); dbrgdb = -0.5 / barg; d2bdb2 = 0.5 * dbrgdb / (sourceBulkPotential + drainSourceVoltage); }
  else { sphi = Math.sqrt(tphi); sphi3 = tphi * sphi; barg = sphi / (1 + 0.5 * (bulkSourceVoltage - drainSourceVoltage) / tphi); const tmp = barg / sphi3; dbrgdb = -0.5 * barg * tmp; d2bdb2 = -dbrgdb * tmp; }
  const factor = 0.125 * md.delta * 2 * Math.PI * M_EPSSIL / unscaledOx * leff;
  const eta = 1 + factor;
  const vbin = t.tvbi * ty + factor * sourceBulkPotential;
  let gamasd: number, dgddvb: number, dgdvds = 0, dgddb2 = 0, d2gdvbvd = 0;
  if (gamma > 0 || nsub > 0) {
    const xwd = xd * barg, xws = xd * sarg1;
    let argss = 0, argsd = 0, dbargs = 0, dbargd = 0, argxs = 0, argxd = 0, args = 0, argd = 0;
    if (xj > 0) {
      const tmp = 2 / xj;
      argxs = 1 + xws * tmp; argxd = 1 + xwd * tmp; args = Math.sqrt(argxs); argd = Math.sqrt(argxd);
      const tmp2 = 0.5 * xj / leff;
      argss = tmp2 * (args - 1); argsd = tmp2 * (argd - 1);
    }
    gamasd = gamma * (1 - argss - argsd);
    const dbxwd = xd * dbrgdb, dbxws = xd * dsrgdb;
    if (xj > 0) {
      const tmp = 0.5 / leff;
      dbargs = tmp * dbxws / args; dbargd = tmp * dbxwd / argd;
      const d2ss = 0.5 * xd / (leff * args) * (d2sdb2 - xd * dsrgdb * dsrgdb / (xj * argxs));
      const d2sd = 0.5 * xd / (leff * argd) * (d2bdb2 - xd * dbrgdb * dbrgdb / (xj * argxd));
      dgddb2 = -gamma * (d2ss + d2sd); d2gdvbvd = gamma * d2sd;
    }
    dgddvb = -gamma * (dbargs + dbargd);
    if (xj > 0) { const ddxwd = -dbxwd; dgdvds = -gamma * 0.5 * ddxwd / (leff * argd); }
  } else { gamasd = gamma; dgddvb = 0; }
  let von = vbin + gamasd * sarg1;
  let saturationVoltage = 0, xn = 0, argg = 0, gateOverdriveVoltage: number;
  if (nfs !== 0 && oxideCap !== 0) {
    const cfs = M_CHARGE * nfs * 1e4, cdonco = -(gamasd * dsrgdb + dgddvb * sarg1) + factor;
    xn = 1 + cfs / unscaledOx * md.w * leff + cdonco;
    const tmp = vt * xn;
    von += tmp; argg = 1 / tmp; gateOverdriveVoltage = gateSourceVoltage - von;
  } else {
    gateOverdriveVoltage = gateSourceVoltage - von;
    if (gateSourceVoltage <= vbin) return [0, 0, 0, 0, von, saturationVoltage];
  }
  const sarg3 = sarg1 * sarg1 * sarg1, sbiarg = Math.sqrt(t.tbulkpot);
  let gammad = gamasd, dgdvbs = dgddvb;
  let body = barg * barg * barg - sarg3;
  let gdbdv = 2 * gammad * (barg * barg * dbrgdb - sarg1 * sarg1 * dsrgdb);
  let dodvbs = -factor + dgdvbs * sarg1 + gammad * dsrgdb, dodvds = dgdvds * sarg1, dxndvb = 0, dxndvd = 0;
  if (nfs !== 0 && oxideCap !== 0) {
    dxndvb = -(2 * dgdvbs * dsrgdb + gammad * d2sdb2 + dgddb2 * sarg1);
    dodvbs += vt * dxndvb;
    dxndvd = -(dgdvds * dsrgdb + d2gdvbvd * sarg1);
    dodvds = dgdvds * sarg1 + vt * dxndvd;
  }
  const uo = Number.isFinite(md.uo) ? md.uo : 600;
  let ufact = 1, ueff = uo * 1e-4, dudvgs = 0, dudvds = 0, dudvbs = 0;
  if (oxideCap > 0) {
    const udenom = gateOverdriveVoltage, tmp = md.ucrit * 100 * M_EPSSIL / t.cox;
    if (udenom > tmp) {
      const uf = Math.exp(md.uexp * Math.log(tmp / udenom));
      ufact = uf; ueff = uo * 1e-4 * uf; dudvgs = -uf * md.uexp / udenom; dudvds = md.uexp * uf * dodvds / gateOverdriveVoltage; dudvbs = md.uexp * uf * dodvbs / gateOverdriveVoltage;
    }
  }
  // saturation voltage (Grove-Frohman)
  let effectiveGateVoltage = gateSourceVoltage;
  gammad = gamasd / eta; dgdvbs = dgddvb;
  if (nfs !== 0 && oxideCap !== 0) effectiveGateVoltage = Math.max(gateSourceVoltage, von);
  let dsdvgs: number, dsdvbs: number, saturationVoltageClamped = false;
  // d vdsat / d vds (through gammad and, with VMAX, the mobility) and d vdsat / d vgsx, exact: for gm, gds and gmbs
  // (mos.rs ids2, OR1-3 / FX4; ngspice's mos2load.c has neither)
  let dsdvds = 0, dsdvx = 0;
  if (gammad > 0) {
    const gammd2 = gammad * gammad, argv = (effectiveGateVoltage - vbin) / eta + sourceBulkPotential;
    if (argv <= 0) { saturationVoltage = 0; dsdvgs = 0; dsdvbs = 0; }
    else {
      const arg1 = Math.sqrt(1 + 4 * argv / gammd2);
      saturationVoltage = (effectiveGateVoltage - vbin) / eta + gammd2 * (1 - arg1) / 2;
      const held = saturationVoltage < 0;
      saturationVoltage = Math.max(saturationVoltage, 0);
      dsdvgs = (1 - 1 / arg1) / eta;
      dsdvbs = (gammad * (1 - arg1) + 2 * argv / (gammad * arg1)) / eta * dgdvbs + 1 / arg1 + factor * dsdvgs;
      // vdsat held at 0 does not move (gm keeps ngspice's dsdvgs; gds and gmbs exact)
      if (held) dsdvbs = 0;
      else { dsdvds = (gammad * (1 - arg1) + 2 * argv / (gammad * arg1)) / eta * dgdvds; dsdvx = (1 - 1 / arg1) / eta; }
    }
  } else { saturationVoltage = Math.max((effectiveGateVoltage - vbin) / eta, 0); dsdvgs = 1; dsdvbs = 0; if (saturationVoltage > 0) dsdvx = 1 / eta; }
  let dsdvbQ: number | null = null;
  // without a root of the quartic vdsat stays the value above, and so do its derivatives
  const dsdvbsNv = dsdvbs;
  if (vmax > 0) {
    const v1 = (effectiveGateVoltage - vbin) / eta + sourceBulkPotential, v2 = sourceBulkPotential, xv = vmax * leff / ueff;
    const a1 = gammad / 0.75, b1 = -2 * (v1 + xv), c1 = -2 * gammad * xv, d1 = 2 * v1 * (v2 + xv) - v2 * v2 - 4 / 3 * gammad * sarg3;
    const a = -b1, b = a1 * c1 - 4 * d1, c = -d1 * (a1 * a1 - 4 * b1) - c1 * c1;
    const r = -a * a / 3 + b, s = 2 * a * a * a / 27 - a * b / 3 + c, r3 = r * r * r, s2 = s * s, p = s2 / 4 + r3 / 27, p0 = Math.abs(p), p2 = Math.sqrt(p0);
    let y3: number;
    if (p < 0) {
      let ro = Math.sqrt(s2 / 4 + p0);
      ro = Math.exp(Math.log(ro) / 3);
      const fi = Math.atan(-2 * p2 / s);
      y3 = 2 * ro * Math.cos(fi / 3) - a / 3;
    } else {
      const p3 = Math.log(Math.abs(-s / 2 + p2)) / 3, p4 = Math.log(Math.abs(-s / 2 - p2)) / 3;
      y3 = Math.exp(p3) + Math.exp(p4) - a / 3;
    }
    const x4: number[] = [];
    const a3 = Math.sqrt(a1 * a1 / 4 - b1 + y3), b3 = Math.sqrt(y3 * y3 / 4 - d1);
    for (let i = 0; i < 4; i++) {
      const a4 = a1 / 2 + SIG1[i] * a3, b4 = y3 / 2 + SIG2[i] * b3, delta4 = a4 * a4 / 4 - b4;
      if (delta4 < 0) continue;
      const tmp = Math.sqrt(delta4);
      x4.push(-a4 / 2 + tmp); x4.push(-a4 / 2 - tmp);
    }
    let jknt = 0, xvalid = 0;
    for (const x of x4) {
      if (x <= 0) continue;
      const poly = x * x * x * x + a1 * x * x * x + b1 * x * x + c1 * x + d1;
      if (Math.abs(poly) > 1e-6) continue;
      jknt++;
      if (jknt <= 1) xvalid = x;
      if (x > xvalid) continue;
      xvalid = x;
    }
    if (jknt > 0) {
      saturationVoltage = xvalid * xvalid - sourceBulkPotential;
      // vdsat = x^2 - phiMinVbs with P(x) = 0: the exact derivatives of the root (implicit function), as mos.rs ids2
      const x = xvalid, dpdx = 4 * x * x * x + 3 * a1 * x * x + 2 * b1 * x + c1;
      if (dpdx !== 0) {
        // the root's change for changes of (v1, v2, xv, gammad, sarg3)
        const droot = (dv1: number, dv2: number, dxv: number, dgam: number, ds3: number) => {
          const da1 = dgam / 0.75, db1 = -2 * (dv1 + dxv), dc1 = -2 * (dgam * xv + gammad * dxv);
          const dd1 = 2 * dv1 * (v2 + xv) + 2 * v1 * (dv2 + dxv) - 2 * v2 * dv2 - 4 / 3 * (dgam * sarg3 + gammad * ds3);
          return -(x * x * x * da1 + x * x * db1 + x * dc1 + dd1) / dpdx;
        };
        const dxvD = -xv * dudvds / ufact, dxvB = -xv * dudvbs / ufact;
        dsdvds = 2 * x * droot(0, 0, dxvD, dgdvds / eta, 0);
        dsdvx = 2 * x * droot(1 / eta, 0, -xv * dudvgs / ufact, 0, 0);
        dsdvbQ = 2 * x * droot(factor / eta - 1, -1, dxvB, dgdvbs / eta, 3 * sarg1 * sarg1 * dsrgdb) + 1;
      }
    }
    // below the threshold the quartic's positive root continues the saturation root through zero: no inversion charge
    // anywhere in the channel, so vdsat is held at zero (mos.rs, docs/DEVICES.md MOSFET level 2)
    if (saturationVoltage < 0) { saturationVoltage = 0; saturationVoltageClamped = true; dsdvds = 0; dsdvx = 0; }
  }
  // effective channel length
  let bsarg = 0, dbsrdb = 0, bodys = 0, gdbdvs = 0, dldvgs: number, dldvds: number, dldvbs: number, skip610 = true;
  // d clfact / d vds, d vbs, d vdsat and d vgs, exact (mos.rs ids2 dcl_d, dcl_b, dcl_s, dcl_g: for gm, gds and gmbs)
  let dclD = 0, dclB = 0, dclS = 0, dclG = 0;
  if (drainSourceVoltage !== 0) {
    gammad = gamasd;
    if (bulkSourceVoltage - saturationVoltage <= 0) { bsarg = Math.sqrt(saturationVoltage + sourceBulkPotential); dbsrdb = -0.5 / bsarg; }
    else { sphi = Math.sqrt(tphi); sphi3 = tphi * sphi; bsarg = sphi / (1 + 0.5 * (bulkSourceVoltage - saturationVoltage) / tphi); dbsrdb = -0.5 * bsarg * bsarg / sphi3; }
    bodys = bsarg * bsarg * bsarg - sarg3;
    gdbdvs = 2 * gammad * (bsarg * bsarg * dbsrdb - sarg1 * sarg1 * dsrgdb);
    let dldsat = 0;
    if (vmax <= 0) {
      if (!(nsub === 0 || xlamda > 0)) {
        const argv = (drainSourceVoltage - saturationVoltage) / 4, sargv = Math.sqrt(1 + argv * argv), arg1 = Math.sqrt(argv + sargv), xlfact = xd / (leff * drainSourceVoltage);
        xlamda = xlfact * arg1; dldsat = drainSourceVoltage * xlamda / (8 * sargv); skip610 = false;
        dclD = -dldsat * (1 - dsdvds); dclB = dldsat * dsdvbs; dclS = dldsat; dclG = dldsat * dsdvx;
      }
    } else {
      const argv = (effectiveGateVoltage - vbin) / eta - saturationVoltage, xdv = xd / Math.sqrt(md.neff), xlv = vmax * xdv / (2 * ueff);
      const vqchan = argv - gammad * bsarg, dqdsat = -1 + gammad * dbsrdb, vl = vmax * leff;
      const dfunds = vl * dqdsat - ueff * vqchan, dfundg = (vl - ueff * saturationVoltage) / eta;
      const dfundb = -vl * (1 + dqdsat - factor / eta) + ueff * (gdbdvs - dgdvbs * bodys / 1.5) / eta;
      dsdvgs = -dfundg / dfunds; dsdvbs = -dfundb / dfunds;
      // gmbs: the exact derivative of the quartic's root (gm keeps ngspice's dsdvgs)
      let dsdvbsX = dsdvbQ ?? dsdvbsNv;
      if (saturationVoltageClamped) { dsdvgs = 0; dsdvbs = 0; dsdvbsX = 0; }
      if (!(nsub === 0 || xlamda > 0)) {
        const argv2 = Math.max(drainSourceVoltage - saturationVoltage, 0), xls = Math.sqrt(xlv * xlv + argv2);
        dldsat = xdv / (2 * xls);
        const xlfact = xdv / (leff * drainSourceVoltage);
        xlamda = xlfact * (xls - xlv); dldsat /= leff; skip610 = false;
        // xlamda vds = xdv / leff (xls - xlv): through vds - vdsat (zero below vdsat, where it is clamped) and xlv
        const kd = drainSourceVoltage - saturationVoltage > 0 ? dldsat : 0, kx = xdv / leff * (xlv / xls - 1);
        dclD = -(kd * (1 - dsdvds) - kx * xlv * dudvds / ufact);
        dclB = -(-kd * dsdvbsX - kx * xlv * dudvbs / ufact);
        dclS = kd;
        dclG = kd * dsdvx + kx * xlv * dudvgs / ufact;
      }
      dsdvbs = dsdvbsX;
    }
    if (!skip610) { dldvgs = dldsat * dsdvgs; dldvds = -xlamda + dldsat; dldvbs = dldsat * dsdvbs; }
    else { dldvgs = 0; dldvds = 0; dldvbs = 0; }
  } else { dldvgs = 0; dldvds = 0; dldvbs = 0; }
  // channel shortening at punch-through
  let xwb = xd * sbiarg;
  const xld = leff - xwb;
  let clfact = 1 - xlamda * drainSourceVoltage;
  dldvds = -xlamda - dldvds;
  if (skip610) { dclD = -xlamda; dclB = 0; dclS = 0; dclG = 0; }
  let xleff = leff * clfact;
  const deltal = xlamda * drainSourceVoltage * leff;
  if (nsub === 0) xwb = 0.25e-6;
  if (xleff < xwb) {
    xleff = xwb / (1 + (deltal - xld) / xwb);
    clfact = xleff / leff;
    const dfact = xleff * xleff / (xwb * xwb);
    dldvgs *= dfact; dldvds *= dfact; dldvbs *= dfact;
    dclD *= dfact; dclB *= dfact; dclS *= dfact; dclG *= dfact;
  }
  const beta1 = betaInst * ufact / clfact;
  gammad = gamasd; dgdvbs = dgddvb;
  // the gamma terms of gds and of the vdsat terms: gammad b (b = barg or bsarg), on the linearised branch of a
  // forward-biased bulk -2 gammad b^2 db/dvbs (mos.rs gb_barg, gb_bsarg)
  const gbBarg = bulkSourceVoltage - drainSourceVoltage <= 0 ? gammad * barg : -2 * gammad * barg * barg * dbrgdb;
  const gbBsarg = bulkSourceVoltage - saturationVoltage <= 0 ? gammad * bsarg : -2 * gammad * bsarg * bsarg * dbsrdb;
  if (drainSourceVoltage <= 1e-10) {
    if (gateSourceVoltage <= von) {
      if (nfs === 0 || oxideCap === 0) return [0, 0, 0, 0, von, saturationVoltage];
      return [0, 0, beta1 * (von - vbin - gammad * sarg1) * Math.exp(argg * (gateSourceVoltage - von)), 0, von, saturationVoltage];
    }
    return [0, 0, beta1 * (gateSourceVoltage - vbin - gammad * sarg1), 0, von, saturationVoltage];
  }
  const weak = nfs !== 0 && oxideCap !== 0, strong = weak ? gateSourceVoltage > von : gateSourceVoltage > vbin;
  // "goto doneval" with cdrain etc. unset: ngspice keeps the zero-initialised values
  if (!strong && !weak) return [0, 0, 0, 0, von, saturationVoltage];
  if (!strong) {
    // subthreshold
    if (saturationVoltage <= 0) return [0, 0, 0, 0, von, saturationVoltage];
    const effectiveDrainVoltage = Math.min(saturationVoltage, drainSourceVoltage);
    if (drainSourceVoltage > saturationVoltage) { barg = bsarg; dbrgdb = dbsrdb; body = bodys; gdbdv = gdbdvs; }
    const subthresholdDrainCurrent = beta1 * ((von - vbin - eta * effectiveDrainVoltage * 0.5) * effectiveDrainVoltage - gammad * body / 1.5);
    const didvdsX = beta1 * (von - vbin - eta * effectiveDrainVoltage - (drainSourceVoltage > saturationVoltage ? gbBsarg : gbBarg));
    const expg = Math.exp(argg * (gateSourceVoltage - von)), channelDrainCurrent = subthresholdDrainCurrent * expg, gmw = channelDrainCurrent * argg;
    // gm, exact (mos.rs, FX4): vgsx = von here, so cdson does not move with vgs: gm is the exponential's alone
    const transconductance = gmw;
    const tmp = gmw * (gateSourceVoltage - von) / xn;
    // gds and gmbs, exact (mos.rs, OR1-3): cdson moves with von (explicitly, through vdsat and the channel length)
    const sat = drainSourceVoltage > saturationVoltage;
    const dcdvon = beta1 * effectiveDrainVoltage + (sat ? didvdsX * dsdvx : 0) - subthresholdDrainCurrent * dclS * dsdvx / clfact;
    const gdsonX = -subthresholdDrainCurrent * dclD / clfact - beta1 * dgdvds * body / 1.5 + (sat ? didvdsX * dsdvds : didvdsX);
    const gbsonX = -subthresholdDrainCurrent * dclB / clfact + beta1 * (factor * effectiveDrainVoltage - dgdvbs * body / 1.5 - gdbdv) + (sat ? didvdsX * dsdvbs : 0);
    const outputConductance = (gdsonX + dcdvon * dodvds) * expg - gmw * dodvds - tmp * dxndvd;
    const bulkTransconductance = (gbsonX + dcdvon * dodvbs) * expg - gmw * dodvbs - tmp * dxndvb;
    return [channelDrainCurrent, transconductance, outputConductance, bulkTransconductance, von, saturationVoltage];
  }
  let channelDrainCurrent: number, transconductance: number, outputConductance: number, bulkTransconductance: number;
  if (drainSourceVoltage <= saturationVoltage) {
    channelDrainCurrent = beta1 * ((gateSourceVoltage - vbin - eta * drainSourceVoltage / 2) * drainSourceVoltage - gammad * body / 1.5);
    transconductance = channelDrainCurrent * (dudvgs / ufact - dclG / clfact) + beta1 * drainSourceVoltage;
    outputConductance = channelDrainCurrent * (dudvds / ufact - dclD / clfact) + beta1 * (gateSourceVoltage - vbin - eta * drainSourceVoltage - gbBarg - dgdvds * body / 1.5);
    bulkTransconductance = channelDrainCurrent * (dudvbs / ufact - dclB / clfact) - beta1 * (gdbdv + dgdvbs * body / 1.5 - factor * drainSourceVoltage);
  } else {
    channelDrainCurrent = beta1 * ((gateSourceVoltage - vbin - eta * saturationVoltage / 2) * saturationVoltage - gammad * bodys / 1.5);
    // d cdrain / d vdsat: the vdsat terms of gm, gds and gmbs (exact, mos.rs)
    const didvs = beta1 * (gateSourceVoltage - vbin - eta * saturationVoltage - gbBsarg);
    transconductance = channelDrainCurrent * (dudvgs / ufact - dclG / clfact) + beta1 * saturationVoltage + didvs * dsdvx;
    outputConductance = channelDrainCurrent * (dudvds / ufact - dclD / clfact) - beta1 * dgdvds * bodys / 1.5 + didvs * dsdvds;
    bulkTransconductance = channelDrainCurrent * (dudvbs / ufact - dclB / clfact) - beta1 * (gdbdvs + dgdvbs * bodys / 1.5 - factor * saturationVoltage) + didvs * dsdvbs;
  }
  return [channelDrainCurrent, transconductance, outputConductance, bulkTransconductance, von, saturationVoltage];
}
/** mos.rs ids3 (ngspice mos3load.c moseq3, semi-empirical): THETA, ETA, KAPPA, VMAX, XJ, NFS, DELTA (narrow width) */
function mosIds3(md: Record<string, number>, t: Record<string, number>, ty: number, gateSourceVoltage: number, drainSourceVoltage: number, bulkSourceVoltage: number): MosIds {
  const coeff0 = 0.0631353, coeff1 = 0.8013292, coeff2 = -0.01110777;
  const vt = t.vt, leff = t.leff, weff = t.weff, oxideCap = t.oxcap;
  let beta = t.beta, saturationVoltage = 0;
  const oneoverxl = 1 / leff, eta = md.eta * 8.15e-22 / (t.cox * leff * leff * leff);
  let phibs: number, sqphbs: number, dsqdvb: number;
  if (bulkSourceVoltage <= 0) { phibs = t.tphi - bulkSourceVoltage; sqphbs = Math.sqrt(phibs); dsqdvb = -0.5 / sqphbs; }
  else { const sqphis = Math.sqrt(t.tphi), sqphs3 = t.tphi * sqphis; sqphbs = sqphis / (1 + bulkSourceVoltage / (t.tphi + t.tphi)); phibs = sqphbs * sqphbs; dsqdvb = -phibs / (sqphs3 + sqphs3); }
  let fshort: number, dfsdvb: number;
  if (md.xj !== 0 && t.coeffDep !== 0) {
    const wps = t.coeffDep * sqphbs, oneoverxj = 1 / md.xj, xjonxl = md.xj * oneoverxl, djonxj = md.ld * oneoverxj, wponxj = wps * oneoverxj;
    const wconxj = coeff0 + coeff1 * wponxj + coeff2 * wponxj * wponxj, arga = wconxj + djonxj, argc = wponxj / (1 + wponxj), argb = Math.sqrt(1 - argc * argc);
    fshort = 1 - xjonxl * (arga * argb - djonxj);
    const dwpdvb = t.coeffDep * dsqdvb, dadvb = (coeff1 + coeff2 * (wponxj + wponxj)) * dwpdvb * oneoverxj, dbdvb = -argc * argc * (1 - argc) * dwpdvb / (argb * wps);
    dfsdvb = -xjonxl * (dadvb * argb + arga * dbdvb);
  } else { fshort = 1; dfsdvb = 0; }
  const gamma = t.gamma, narrow = t.narrow3, gammas = gamma * fshort, fbodys = 0.5 * gammas / (sqphbs + sqphbs), fbody = fbodys + narrow / weff, onfbdy = 1 / (1 + fbody);
  const dfbdvb = -fbodys * dsqdvb / sqphbs + fbodys * dfsdvb / fshort;
  // d phibs / d vbs is -1 for vbs <= 0; with the bulk forward-biased phibs = sqphbs^2 (mos.rs ids3, OR1-2)
  const qbonco = gammas * sqphbs + narrow * phibs / weff;
  const dqbdvb = bulkSourceVoltage <= 0 ? gammas * dsqdvb + gamma * dfsdvb * sqphbs - narrow / weff : gammas * dsqdvb + gamma * dfsdvb * sqphbs + narrow * 2 * sqphbs * dsqdvb / weff;
  const vbix = t.tvbi * ty - eta * drainSourceVoltage, thresholdVoltage = vbix + qbonco, dvtdvd = -eta, dvtdvb = dqbdvb;
  let von = thresholdVoltage, xn = 0, dxndvb = 0, dvodvd = 0, dvodvb = 0;
  if (md.nfs !== 0) {
    const csonco = M_CHARGE * md.nfs * 1e4 * leff * weff * md.mult / oxideCap, cdonco = qbonco / (phibs + phibs);
    xn = 1 + csonco + cdonco; von = thresholdVoltage + vt * xn;
    dxndvb = dqbdvb / (phibs + phibs) - qbonco * dsqdvb / (phibs * sqphbs);
    dvodvd = dvtdvd; dvodvb = dvtdvb + vt * dxndvb;
  } else if (gateSourceVoltage <= von) return [0, 0, 0, 0, von, saturationVoltage];
  const effectiveGateVoltage = Math.max(gateSourceVoltage, von), onfg = 1 + md.theta * (effectiveGateVoltage - thresholdVoltage), fgate = 1 / onfg, us = t.tuo * 1e-4 * fgate;
  const dfgdvg = -md.theta * fgate * fgate, dfgdvd = -dfgdvg * dvtdvd, dfgdvb = -dfgdvg * dvtdvb;
  saturationVoltage = (effectiveGateVoltage - thresholdVoltage) * onfbdy;
  let dvsdvg: number, dvsdvd: number, dvsdvb: number, onvdsc = 0;
  if (md.vmax <= 0) { dvsdvg = onfbdy; dvsdvd = -dvsdvg * dvtdvd; dvsdvb = -dvsdvg * dvtdvb - saturationVoltage * dfbdvb * onfbdy; }
  else {
    const vdsc = leff * md.vmax / us;
    onvdsc = 1 / vdsc;
    const arga = (effectiveGateVoltage - thresholdVoltage) * onfbdy, argb = Math.sqrt(arga * arga + vdsc * vdsc);
    saturationVoltage = arga + vdsc - argb;
    const dvsdga = (1 - arga / argb) * onfbdy;
    dvsdvg = dvsdga - (1 - vdsc / argb) * vdsc * dfgdvg * onfg;
    dvsdvd = -dvsdvg * dvtdvd; dvsdvb = -dvsdvg * dvtdvb - arga * dvsdga * dfbdvb;
  }
  const effectiveDrainVoltage = Math.min(drainSourceVoltage, saturationVoltage);
  if (effectiveDrainVoltage === 0) {
    // line900
    beta *= fgate;
    let outputConductance = beta * (effectiveGateVoltage - thresholdVoltage);
    if (md.nfs !== 0 && gateSourceVoltage < von) outputConductance *= Math.exp((gateSourceVoltage - von) / (vt * xn));
    return [0, 0, outputConductance, 0, von, saturationVoltage];
  }
  const cdo = effectiveGateVoltage - thresholdVoltage - 0.5 * (1 + fbody) * effectiveDrainVoltage, dcodvb = -dvtdvb - 0.5 * dfbdvb * effectiveDrainVoltage, cdnorm = cdo * effectiveDrainVoltage;
  let transconductance = effectiveDrainVoltage, outputConductance = drainSourceVoltage > saturationVoltage ? -dvtdvd * effectiveDrainVoltage : effectiveGateVoltage - thresholdVoltage - (1 + fbody + dvtdvd) * effectiveDrainVoltage, bulkTransconductance = dcodvb * effectiveDrainVoltage;
  // in saturation with VMAX vdsx = vdsat lies below cdnorm's stationary point: cdnorm and fdrain change with it (mos.rs)
  const satVmax = drainSourceVoltage > saturationVoltage && md.vmax > 0;
  if (satVmax) { const dcndvx = effectiveGateVoltage - thresholdVoltage - (1 + fbody) * effectiveDrainVoltage; transconductance += dcndvx * dvsdvg; outputConductance += dcndvx * dvsdvd; bulkTransconductance += dcndvx * dvsdvb; }
  const cd1 = beta * cdnorm;
  beta *= fgate;
  let channelDrainCurrent = beta * cdnorm;
  transconductance = beta * transconductance + dfgdvg * cd1; outputConductance = beta * outputConductance + dfgdvd * cd1; bulkTransconductance = beta * bulkTransconductance + dfgdvb * cd1;
  let fdrain = 0, dfddvg = 0, dfddvd = 0, dfddvb = 0;
  if (md.vmax > 0) {
    fdrain = 1 / (1 + effectiveDrainVoltage * onvdsc);
    const fd2 = fdrain * fdrain, arga = fd2 * effectiveDrainVoltage * onvdsc * onfg;
    dfddvg = -dfgdvg * arga; dfddvd = drainSourceVoltage > saturationVoltage ? -dfgdvd * arga : -dfgdvd * arga - fd2 * onvdsc; dfddvb = -dfgdvb * arga;
    // fdrain = 1 / (1 + vdsat / vdsc): its dependence through vdsat
    if (satVmax) { const fdvx = fd2 * onvdsc; dfddvg -= fdvx * dvsdvg; dfddvd -= fdvx * dvsdvd; dfddvb -= fdvx * dvsdvb; }
    transconductance = fdrain * transconductance + dfddvg * channelDrainCurrent; outputConductance = fdrain * outputConductance + dfddvd * channelDrainCurrent; bulkTransconductance = fdrain * bulkTransconductance + dfddvb * channelDrainCurrent;
    channelDrainCurrent *= fdrain;
  }
  // channel length modulation
  const alpha = t.alpha, kappa = md.kappa;
  // delxl, dldvd (vds at fixed vdsat and emax), ddldvg / ddldvd / ddldvb (through emax), dldsat (through vdsat): the exact
  // partial derivatives (mos.rs ids3, OR1-2)
  let clm: [number, number, number, number, number, number] | null = null;
  if (drainSourceVoltage <= saturationVoltage) {
    if (!(md.vmax > 0 || alpha === 0)) {
      let arga = drainSourceVoltage / saturationVoltage, delxl = Math.sqrt(kappa * alpha * saturationVoltage / 8);
      const dldvd = 4 * delxl * arga * arga * arga / saturationVoltage;
      arga *= arga; arga *= arga; delxl *= arga;
      // delxl = sqrt(kappa alpha vdsat / 8) (vds / vdsat)^4: d / d vdsat = -3.5 delxl / vdsat
      clm = [delxl, dldvd, 0, 0, 0, -3.5 * delxl / saturationVoltage];
    }
  } else if (md.vmax <= 0) {
    // line510
    const delxl = Math.sqrt(kappa * alpha * (drainSourceVoltage - saturationVoltage + saturationVoltage / 8)), dldvd = 0.5 * delxl / (drainSourceVoltage - saturationVoltage + saturationVoltage / 8);
    // the argument is vds - 7/8 vdsat
    clm = [delxl, dldvd, 0, 0, 0, -0.875 * dldvd];
  } else if (alpha !== 0) {
    const cdsat = channelDrainCurrent, gdsat = Math.max(cdsat * (1 - fdrain) * onvdsc, 1e-12), gdoncd = gdsat / cdsat, gdonfd = gdsat / (1 - fdrain), gdonfg = gdsat * onfg;
    const dgdvg = gdoncd * transconductance - gdonfd * dfddvg + gdonfg * dfgdvg, dgdvd = gdoncd * outputConductance - gdonfd * dfddvd + gdonfg * dfgdvd, dgdvb = gdoncd * bulkTransconductance - gdonfd * dfddvb + gdonfg * dfgdvb;
    const emax = kappa * cdsat * oneoverxl / gdsat, emoncd = emax / cdsat, emongd = emax / gdsat;
    const demdvg = emoncd * transconductance - emongd * dgdvg, demdvd = emoncd * outputConductance - emongd * dgdvd, demdvb = emoncd * bulkTransconductance - emongd * dgdvb;
    const arga = 0.5 * emax * alpha, argc = kappa * alpha, argb = Math.sqrt(arga * arga + argc * (drainSourceVoltage - saturationVoltage)), delxl = argb - arga;
    const [dldvd, dldem] = argb !== 0 ? [argc / (argb + argb), 0.5 * (arga / argb - 1) * alpha] : [0, 0];
    clm = [delxl, dldvd, dldem * demdvg, dldem * demdvd, dldem * demdvb, -dldvd];
  }
  if (clm) {
    let [delxl, dldvd, ddldvg, ddldvd, ddldvb, dldsat] = clm;
    // line520: punch-through approximation
    if (delxl > 0.5 * leff) {
      delxl = leff - (leff * leff / (4 * delxl));
      const arga = 4 * (leff - delxl) * (leff - delxl) / (leff * leff);
      ddldvg *= arga; ddldvd *= arga; ddldvb *= arga; dldvd *= arga; dldsat *= arga;
    }
    const dlonxl = delxl * oneoverxl, xlfact = 1 / (1 - dlonxl);
    channelDrainCurrent *= xlfact;
    const diddl = channelDrainCurrent / (leff - delxl);
    const gds0 = diddl * dldsat;
    transconductance = transconductance * xlfact + diddl * ddldvg + gds0 * dvsdvg;
    bulkTransconductance = bulkTransconductance * xlfact + diddl * ddldvb + gds0 * dvsdvb;
    outputConductance = outputConductance * xlfact + diddl * (dldvd + ddldvd) + gds0 * dvsdvd;
  }
  // line700: weak inversion
  if (gateSourceVoltage < von) {
    const onxn = 1 / xn, ondvt = onxn / vt, wfact = Math.exp((gateSourceVoltage - von) * ondvt);
    channelDrainCurrent *= wfact;
    const strongInversionTransconductance = transconductance * wfact, weakInversionTransconductance = channelDrainCurrent * ondvt;
    // vgsx = von here does not depend on vgs, so neither does the channel-length term (mos.rs ids3, OR1-2)
    transconductance = weakInversionTransconductance;
    outputConductance = outputConductance * wfact + (strongInversionTransconductance - weakInversionTransconductance) * dvodvd;
    bulkTransconductance = bulkTransconductance * wfact + (strongInversionTransconductance - weakInversionTransconductance) * dvodvb - weakInversionTransconductance * (gateSourceVoltage - von) * onxn * dxndvb;
  }
  return [channelDrainCurrent, transconductance, outputConductance, bulkTransconductance, von, saturationVoltage];
}
/** ngspice devsup.c DEVqmeyer (mos.rs qmeyer): half of the non-constant Meyer capacitances (cgs, cgd, cgb) */
function qmeyer(gateSourceVoltage: number, gateDrainVoltage: number, von: number, unclampedSaturationVoltage: number, phi: number, cox: number): [number, number, number] {
  const gateOverdriveVoltage = gateSourceVoltage - von, saturationVoltage = Math.max(unclampedSaturationVoltage, 0.025);
  if (gateOverdriveVoltage <= -phi) return [0, 0, cox / 2];
  if (gateOverdriveVoltage <= -phi / 2) return [0, 0, -gateOverdriveVoltage * cox / (2 * phi)];
  if (gateOverdriveVoltage <= 0) {
    const gateBulkCapacitance = -gateOverdriveVoltage * cox / (2 * phi), gateSourceCapacitance = gateOverdriveVoltage * cox / (1.5 * phi) + cox / 3, drainSourceVoltage = gateSourceVoltage - gateDrainVoltage;
    if (drainSourceVoltage >= saturationVoltage) return [gateSourceCapacitance, 0, gateBulkCapacitance];
    const vddif = 2 * saturationVoltage - drainSourceVoltage, vddif1 = saturationVoltage - drainSourceVoltage, vddif2 = vddif * vddif;
    return [gateSourceCapacitance * (1 - vddif1 * vddif1 / vddif2), gateSourceCapacitance * (1 - saturationVoltage * saturationVoltage / vddif2), gateBulkCapacitance];
  }
  const drainSourceVoltage = gateSourceVoltage - gateDrainVoltage;
  if (saturationVoltage <= drainSourceVoltage) return [cox / 3, 0, 0];
  const vddif = 2 * saturationVoltage - drainSourceVoltage, vddif1 = saturationVoltage - drainSourceVoltage, vddif2 = vddif * vddif;
  return [cox * (1 - vddif1 * vddif1 / vddif2) / 3, cox * (1 - saturationVoltage * saturationVoltage / vddif2) / 3, 0];
}

/* ------------------------------------------------------------ JFET (semi/jfet.rs, ngspice jfet with the Parker-Skellern b) */
const J_CHARGE = 1.6021766208e-19, J_BOLTZ = 1.38064852e-23, J_KOQ = J_BOLTZ / J_CHARGE, J_CTOK = 273.15, J_REFTEMP = 27 + J_CTOK;
const expC = (x: number) => Math.exp(Math.min(x, 709));
class Jfet extends Dev {
  spec: ParamSpec = {
    vto: { def: undefined }, vt0: { def: undefined }, beta: { def: 1e-3 }, lambda: { def: 0 }, rd: { def: 0, min: 0 }, rs: { def: 0, min: 0 }, cgs: { def: 0, min: 0 }, cgd: { def: 0, min: 0 },
    pb: { def: 1 }, is: { def: 1e-14 }, n: { def: 1 }, fc: { def: 0.5 }, b: { def: 1 }, tcv: { def: 0 }, vtotc: { def: undefined }, bex: { def: 0 }, betatce: { def: undefined },
    xti: { def: undefined }, eg: { def: 1.11 }, area: { def: 1 }, mult: { def: 1 }, tnom: { def: undefined }, tref: { def: undefined }, temp: { def: undefined }, dtemp: { def: 0 },
  };
  nl = true; iter = true;
  ty = 1; vto = -2; fc = 0.5;
  T: any = {};
  vgs = -1; vgd = -1;
  qgs = new JFlux(false); qgd = new JFlux(false);
  get dp() { return this.p.rd !== 0 ? this.internal[0] : this.n[0]; }
  get sp() { return this.p.rs !== 0 ? this.internal[this.p.rd !== 0 ? 1 : 0] : this.n[2]; }
  setup() {
    const parameters = this.p, isPChannel = this.part.type === 'pjf';
    this.ty = isPChannel ? -1 : 1;
    const requestedThresholdVoltage = parameters.vto ?? parameters.vt0 ?? (isPChannel ? 2 : -2);
    this.vto = isPChannel ? -requestedThresholdVoltage : requestedThresholdVoltage;
    this.fc = Math.min(parameters.fc, 0.95);
    this.nInternal = (parameters.rd !== 0 ? 1 : 0) + (parameters.rs !== 0 ? 1 : 0);
    // semi/jfet.rs temp_update (ngspice jfettemp.c)
    const nominalTemperatureCelsius = parameters.tnom ?? parameters.tref, nominalTemperature = nominalTemperatureCelsius !== undefined ? nominalTemperatureCelsius + J_CTOK : J_REFTEMP, temperature = parameters.temp !== undefined ? parameters.temp + J_CTOK : J_REFTEMP + parameters.dtemp;
    const vtnom = J_KOQ * nominalTemperature, fact1 = nominalTemperature / J_REFTEMP, kt1 = J_BOLTZ * nominalTemperature;
    const egfet1 = 1.16 - (7.02e-4 * nominalTemperature * nominalTemperature) / (nominalTemperature + 1108);
    const arg1 = -egfet1 / (kt1 + kt1) + 1.1150877 / (J_BOLTZ * (J_REFTEMP + J_REFTEMP));
    const pbfact1 = -2 * vtnom * (1.5 * Math.log(fact1) + J_CHARGE * arg1);
    const pbo = (parameters.pb - pbfact1) / fact1, gmaold = (parameters.pb - pbo) / pbo, cjfact = 1 / (1 + 0.5 * (4e-4 * (nominalTemperature - J_REFTEMP) - gmaold));
    const xfc = Math.log(1 - this.fc), bfac = (1 - parameters.b) / (parameters.pb - this.vto);
    const thermalVoltage = temperature * J_KOQ, emissionScaledThermalVoltage = thermalVoltage * parameters.n, fact2 = temperature / J_REFTEMP, ratio1 = temperature / nominalTemperature - 1;
    const saturationCurrent = parameters.xti !== undefined ? parameters.is * Math.exp(ratio1 * parameters.eg / emissionScaledThermalVoltage) * Math.pow(ratio1 + 1, parameters.xti) : parameters.is * Math.exp(ratio1 * parameters.eg / emissionScaledThermalVoltage);
    const kt = J_BOLTZ * temperature, egfet = 1.16 - (7.02e-4 * temperature * temperature) / (temperature + 1108);
    const arg = -egfet / (kt + kt) + 1.1150877 / (J_BOLTZ * (J_REFTEMP + J_REFTEMP));
    const pbfact = -2 * thermalVoltage * (1.5 * Math.log(fact2) + J_CHARGE * arg), tpot = fact2 * pbo + pbfact;
    const gmanew = (tpot - pbo) / pbo, cjfact1 = 1 + 0.5 * (4e-4 * (temperature - J_REFTEMP) - gmanew);
    this.T = {
      vt: thermalVoltage, tsat: saturationCurrent, tcgs: parameters.cgs * cjfact * cjfact1, tcgd: parameters.cgd * cjfact * cjfact1, tpot, cordep: this.fc * tpot,
      f1: tpot * (1 - Math.exp((1 - 0.5) * xfc)) / (1 - 0.5), f2: Math.exp((1 + 0.5) * xfc), f3: 1 - this.fc * (1 + 0.5),
      vcrit: thermalVoltage * Math.log(thermalVoltage / (Math.SQRT2 * saturationCurrent)),
      tthr: parameters.vtotc !== undefined ? this.vto + parameters.vtotc * (temperature - nominalTemperature) : this.vto - parameters.tcv * (temperature - nominalTemperature),
      tbeta: parameters.betatce !== undefined ? parameters.beta * Math.pow(1.01, parameters.betatce * (temperature - nominalTemperature)) : parameters.beta * Math.pow(temperature / nominalTemperature, parameters.bex), bfac,
    };
  }
  gateJ(junctionVoltage: number, minimumConductance = 1e-12): [number, number] {
    const saturationCurrent = this.T.tsat * this.p.area, effectiveThermalVoltage = this.T.vt * this.p.n;
    if (junctionVoltage < -3 * effectiveThermalVoltage) { let a = 3 * effectiveThermalVoltage / (junctionVoltage * Math.E); a = a * a * a; return [-saturationCurrent * (1 + a) + minimumConductance * junctionVoltage, saturationCurrent * 3 * a / junctionVoltage + minimumConductance]; }
    const exponential = expC(junctionVoltage / effectiveThermalVoltage);
    return [saturationCurrent * (exponential - 1) + minimumConductance * junctionVoltage, saturationCurrent * exponential / effectiveThermalVoltage + minimumConductance];
  }
  /** jfet.rs ids: (cdrain, gm, gds) */
  ids(gateSourceVoltage: number, gateDrainVoltage: number): [number, number, number] {
    const temperatureValues = this.T, drainSourceVoltage = gateSourceVoltage - gateDrainVoltage, thresholdVoltage = temperatureValues.tthr, beta = temperatureValues.tbeta * this.p.area, lambda = this.p.lambda, b = this.p.b;
    if (drainSourceVoltage >= 0) {
      const gateOverdriveVoltage = gateSourceVoltage - thresholdVoltage;
      if (gateOverdriveVoltage <= 0) return [0, 0, 0];
      const channelConductanceFactor = beta * (1 + lambda * drainSourceVoltage);
      let bfac = temperatureValues.bfac;
      if (gateOverdriveVoltage >= drainSourceVoltage) {
        const apart = 2 * b + 3 * bfac * (gateOverdriveVoltage - drainSourceVoltage), cpart = drainSourceVoltage * (drainSourceVoltage * (bfac * drainSourceVoltage - b) + gateOverdriveVoltage * apart);
        return [channelConductanceFactor * cpart, channelConductanceFactor * drainSourceVoltage * (apart + 3 * bfac * gateOverdriveVoltage), channelConductanceFactor * (gateOverdriveVoltage - drainSourceVoltage) * apart + beta * lambda * cpart];
      }
      bfac *= gateOverdriveVoltage;
      const cpart = gateOverdriveVoltage * gateOverdriveVoltage * (b + bfac);
      return [channelConductanceFactor * cpart, channelConductanceFactor * gateOverdriveVoltage * (2 * b + 3 * bfac), lambda * beta * cpart];
    }
    const gateDrainOverdriveVoltage = gateDrainVoltage - thresholdVoltage;
    if (gateDrainOverdriveVoltage <= 0) return [0, 0, 0];
    const channelConductanceFactor = beta * (1 - lambda * drainSourceVoltage);
    let bfac = temperatureValues.bfac;
    if (gateDrainOverdriveVoltage + drainSourceVoltage >= 0) {
      const apart = 2 * b + 3 * bfac * (gateDrainOverdriveVoltage + drainSourceVoltage), cpart = drainSourceVoltage * (-drainSourceVoltage * (-bfac * drainSourceVoltage - b) + gateDrainOverdriveVoltage * apart);
      const transconductance = channelConductanceFactor * drainSourceVoltage * (apart + 3 * bfac * gateDrainOverdriveVoltage);
      return [channelConductanceFactor * cpart, transconductance, channelConductanceFactor * (gateDrainOverdriveVoltage + drainSourceVoltage) * apart - beta * lambda * cpart - transconductance];
    }
    bfac *= gateDrainOverdriveVoltage;
    const transconductance = -channelConductanceFactor * gateDrainOverdriveVoltage * (2 * b + 3 * bfac), cpart = gateDrainOverdriveVoltage * gateDrainOverdriveVoltage * (b + bfac);
    return [-channelConductanceFactor * cpart, transconductance, lambda * beta * cpart - transconductance];
  }
  /** jfet.rs charge: (q, capacitance) of a gate junction */
  charge(junctionVoltage: number, zeroBiasCapacitance: number): [number, number] {
    const temperatureValues = this.T, twiceBuiltInPotential = temperatureValues.tpot + temperatureValues.tpot;
    if (junctionVoltage < temperatureValues.cordep) { const sarg = Math.sqrt(1 - junctionVoltage / temperatureValues.tpot); return [twiceBuiltInPotential * zeroBiasCapacitance * (1 - sarg), zeroBiasCapacitance / sarg]; }
    const czf2 = zeroBiasCapacitance / temperatureValues.f2, fcpb2 = temperatureValues.cordep * temperatureValues.cordep;
    return [zeroBiasCapacitance * temperatureValues.f1 + czf2 * (temperatureValues.f3 * (junctionVoltage - temperatureValues.cordep) + (junctionVoltage * junctionVoltage - fcpb2) / (twiceBuiltInPotential + twiceBuiltInPotential)), czf2 * (temperatureValues.f3 + junctionVoltage / twiceBuiltInPotential)];
  }
  stampA(ctx: Ctx) {
    const area = this.p.area, multiplier = this.p.mult;
    if (this.p.rd !== 0) stG(ctx, this.n[0], this.dp, multiplier * area / this.p.rd);
    if (this.p.rs !== 0) stG(ctx, this.n[2], this.sp, multiplier * area / this.p.rs);
  }
  stampNL(ctx: Ctx) {
    const polarity = this.ty, multiplier = this.p.mult, gateNode = this.n[1], drainNode = this.dp, sourceNode = this.sp, gateSourceVoltage = this.vgs, gateDrainVoltage = this.vgd, drainSourceVoltage = gateSourceVoltage - gateDrainVoltage;
    let [gateSourceDiodeCurrent, gateSourceConductance] = this.gateJ(gateSourceVoltage), [gateDrainDiodeCurrent, gateDrainConductance] = this.gateJ(gateDrainVoltage);
    const [channelDrainCurrent, transconductance, drainSourceConductance] = this.ids(gateSourceVoltage, gateDrainVoltage);
    const [gateSourceCharge, gateSourceCapacitance] = this.charge(gateSourceVoltage, this.T.tcgs * this.p.area), [gateDrainCharge, gateDrainCapacitance] = this.charge(gateDrainVoltage, this.T.tcgd * this.p.area);
    const integrationGain = this.qgs.k(ctx), gateSourceChargeCurrent = integrationGain * gateSourceCharge + this.qgs.hist(ctx), gateDrainChargeCurrent = integrationGain * gateDrainCharge + this.qgd.hist(ctx);
    gateSourceConductance += integrationGain * gateSourceCapacitance; gateSourceDiodeCurrent += gateSourceChargeCurrent; gateDrainConductance += integrationGain * gateDrainCapacitance; gateDrainDiodeCurrent += gateDrainChargeCurrent;
    // the gate junctions (g -> source', g -> drain') and the channel (drain' -> source'), each linearised at the iterate
    stG(ctx, gateNode, sourceNode, multiplier * gateSourceConductance); stI(ctx, gateNode, sourceNode, multiplier * polarity * (gateSourceDiodeCurrent - gateSourceConductance * gateSourceVoltage));
    stG(ctx, gateNode, drainNode, multiplier * gateDrainConductance); stI(ctx, gateNode, drainNode, multiplier * polarity * (gateDrainDiodeCurrent - gateDrainConductance * gateDrainVoltage));
    stG(ctx, drainNode, sourceNode, multiplier * drainSourceConductance); stGm(ctx, drainNode, sourceNode, gateNode, sourceNode, multiplier * transconductance); stI(ctx, drainNode, sourceNode, multiplier * polarity * (channelDrainCurrent - transconductance * gateSourceVoltage - drainSourceConductance * drainSourceVoltage));
  }
  update(ctx: Ctx) {
    const polarity = this.ty, gateVoltage = nv(ctx, this.n[1]);
    let gateSourceVoltage = polarity * (gateVoltage - nv(ctx, this.sp)), gateDrainVoltage = polarity * (gateVoltage - nv(ctx, this.dp));
    const temperatureValues = this.T;
    gateSourceVoltage = pnjlim(gateSourceVoltage, this.vgs, temperatureValues.vt, temperatureValues.vcrit); gateDrainVoltage = pnjlim(gateDrainVoltage, this.vgd, temperatureValues.vt, temperatureValues.vcrit);
    gateSourceVoltage = fetlim(gateSourceVoltage, this.vgs, temperatureValues.tthr); gateDrainVoltage = fetlim(gateDrainVoltage, this.vgd, temperatureValues.tthr);
    const maximumVoltageChange = Math.max(Math.abs(gateSourceVoltage - this.vgs), Math.abs(gateDrainVoltage - this.vgd));
    this.vgs = gateSourceVoltage; this.vgd = gateDrainVoltage;
    return maximumVoltageChange > 1e-6 + 1e-4 * Math.abs(gateSourceVoltage - gateDrainVoltage) ? maximumVoltageChange : 0;
  }
  accept(ctx: Ctx) {
    const polarity = this.ty, multiplier = this.p.mult, gateVoltage = nv(ctx, this.n[1]);
    const gateSourceVoltage = polarity * (gateVoltage - nv(ctx, this.sp)), gateDrainVoltage = polarity * (gateVoltage - nv(ctx, this.dp));
    const [gateSourceDiodeCurrent] = this.gateJ(gateSourceVoltage), [gateDrainDiodeCurrent] = this.gateJ(gateDrainVoltage), [channelDrainCurrent] = this.ids(gateSourceVoltage, gateDrainVoltage);
    this.qgs.accept(ctx, this.charge(gateSourceVoltage, this.T.tcgs * this.p.area)[0]);
    this.qgd.accept(ctx, this.charge(gateDrainVoltage, this.T.tcgd * this.p.area)[0]);
    const drainCurrent = multiplier * polarity * (channelDrainCurrent - gateDrainDiodeCurrent - this.qgd.v), gateCurrent = multiplier * polarity * (gateSourceDiodeCurrent + gateDrainDiodeCurrent + this.qgs.v + this.qgd.v);
    this.pinI = [drainCurrent, gateCurrent, -drainCurrent - gateCurrent];
  }
  lte(ctx: Ctx, record: LteRec) {
    const polarity = this.ty, gateVoltage = nv(ctx, this.n[1]);
    const gateSourceVoltage = polarity * (gateVoltage - nv(ctx, this.sp)), gateDrainVoltage = polarity * (gateVoltage - nv(ctx, this.dp));
    this.qgs.rec(ctx, record, this.charge(gateSourceVoltage, this.T.tcgs * this.p.area)[0]);
    this.qgd.rec(ctx, record, this.charge(gateDrainVoltage, this.T.tcgd * this.p.area)[0]);
  }
  save() { return [this.vgs, this.vgd, this.qgs.q, this.qgs.v, this.qgd.q, this.qgd.v]; }
  restore(s: any) { if (Array.isArray(s) && s.length >= 6) [this.vgs, this.vgd, this.qgs.q, this.qgs.v, this.qgd.q, this.qgd.v] = s; }
  nlDesc(c: Ctx) { return `drain ${nv(c, this.n[0]).toFixed(3)} V, gate ${nv(c, this.n[1]).toFixed(3)} V, source ${nv(c, this.n[2]).toFixed(3)} V`; }
}

/* ------------------------------------------------------------ analog ICs (behavioural) */
/** num.rs sigmoid, softplus, sclamp */
/** ics.rs od_sink: the open-drain comparator output's sink current at edge value s (1 off, 0 on): down to the target
 *  v- + (v+ - v-) s / (2 (1 - s)) (the push-pull output's level at mid edge, out of reach when off), not up except below
 *  v- as the on channel (1 - s of rout), plus 1 nS */
export function odSink(outputVoltage: number, positiveSupply: number, negativeSupply: number, edgeValue: number, outputResistance: number): number {
  const targetVoltage = negativeSupply + (positiveSupply - negativeSupply) * edgeValue / (2 * (1 - edgeValue) + 1e-9), aboveTarget = outputVoltage - targetVoltage, belowNegative = negativeSupply - outputVoltage;
  return (0.5 * (aboveTarget + Math.sqrt(aboveTarget * aboveTarget + 1e-12)) - (1 - edgeValue) * 0.5 * (belowNegative + Math.sqrt(belowNegative * belowNegative + 1e-12))) / outputResistance + 1e-9 * (outputVoltage - negativeSupply);
}
export const sigmoid = (value: number) => (value >= 0 ? 1 / (1 + Math.exp(-value)) : Math.exp(value) / (1 + Math.exp(value)));
export const softplus = (value: number) => (value > 30 ? value : value < -30 ? Math.exp(value) : Math.log1p(Math.exp(value)));
const sclamp = (value: number, lowerBound: number, upperBound: number, cornerWidth: number) => (upperBound <= lowerBound ? 0.5 * (lowerBound + upperBound) : smin2(smax2(value, lowerBound, Math.min(cornerWidth, 0.25 * (upperBound - lowerBound))), upperBound, Math.min(cornerWidth, 0.25 * (upperBound - lowerBound))));
/** device.rs FdBlock: an N-node block stamped by its linearisation at the iterate (the Jacobian by forward differences).
 *  `f(v, out)` gives the current into the block at each node (out zero on entry). `rel` is the difference step per volt:
 *  1e-6, or 1e-9 for a block whose currents turn over within microvolts (common.rs FdLim::fine, the ldo). */
export function fdStamp(ctx: Ctx, nodes: number[], nodeVoltages: number[], evaluateCurrents: (voltages: number[], currents: FdOut) => void, relativeStep = 1e-6): void {
  // work arrays kept per block size, typed, and the context's fields read once: the same operations in the same order
  // (zero-filled arrays made or filled on every call, and the context read in the inner loop, cost 4x the block's own
  // currents)
  const nodeCount = nodes.length, workArrays = fdWork[nodeCount] ?? (fdWork[nodeCount] = [new Float64Array(nodeCount), new Float64Array(nodeCount), new Float64Array(nodeCount)]);
  const baseCurrents = workArrays[0], perturbedCurrents = workArrays[1], voltageTerms = workArrays[2], matrix = ctx.A, matrixStride = ctx.S, rhs = ctx.z;
  for (let row = 0; row < nodeCount; row++) { baseCurrents[row] = 0; voltageTerms[row] = 0; }
  evaluateCurrents(nodeVoltages, baseCurrents);
  for (let col = 0; col < nodeCount; col++) {
    const columnNode = nodes[col];
    if (columnNode === 0) continue;
    const originalVoltage = nodeVoltages[col], voltageStep = relativeStep * Math.max(Math.abs(originalVoltage), 1);
    nodeVoltages[col] = originalVoltage + voltageStep;
    for (let row = 0; row < nodeCount; row++) perturbedCurrents[row] = 0;
    evaluateCurrents(nodeVoltages, perturbedCurrents); nodeVoltages[col] = originalVoltage;
    for (let row = 0; row < nodeCount; row++) {
      const derivative = (perturbedCurrents[row] - baseCurrents[row]) / voltageStep;
      if (derivative === 0) continue;
      const rowNode = nodes[row];
      if (rowNode > 0) { const matrixIndex = (rowNode - 1) * matrixStride + columnNode - 1; matrix[matrixIndex] += derivative; gw(matrix, matrixIndex); }
      voltageTerms[row] += derivative * originalVoltage;
    }
  }
  for (let row = 0; row < nodeCount; row++) { const rowNode = nodes[row]; if (rowNode > 0) rhs[rowNode - 1] -= baseCurrents[row] - voltageTerms[row]; }
}
/** The node voltages a block is linearised at, into kept arrays (`lv` the part keeps for update(), `w` the copy fdStamp
 *  moves a node of): the arrays of the last call when the size is the same (stampNL of a block part on every Newton
 *  iteration made both, and the closure, anew). */
export function fdIter(ctx: Ctx, nodes: number[], linearizedVoltages: number[], workVoltages: number[]): [number[], number[]] {
  const nodeCount = nodes.length;
  if (linearizedVoltages.length !== nodeCount || workVoltages.length !== nodeCount) { linearizedVoltages = new Array<number>(nodeCount).fill(0.5); workVoltages = new Array<number>(nodeCount).fill(0.5); }
  for (let index = 0; index < nodeCount; index++) { const nodeVoltage = nv(ctx, nodes[index]); linearizedVoltages[index] = nodeVoltage; workVoltages[index] = nodeVoltage; }
  return [linearizedVoltages, workVoltages];
}
/** the currents a block's f writes (fdStamp's typed work array, or a plain array where accept() calls it) */
export type FdOut = number[] | Float64Array;
const fdWork: Float64Array[][] = [];
/** a node moved since the block was linearised there by more than the Rust engine's Newton tolerance (reltol 1e-3 of the
 *  larger value plus vntol 1 uV, engine.rs): this block has not converged yet */
export function fdMoved(ctx: Ctx, nodes: number[], linearizedVoltages: number[]): number {
  let movement = 0;
  for (let index = 0; index < nodes.length; index++) { const nodeVoltage = nv(ctx, nodes[index]); movement = Math.max(movement, Math.abs(nodeVoltage - linearizedVoltages[index]) / (1e-6 + 1e-3 * Math.max(Math.abs(nodeVoltage), Math.abs(linearizedVoltages[index])))); }
  return movement > 1 ? movement : 0;
}
class OpAmp extends Dev {
  spec: ParamSpec = {
    gain: { def: 1e5, gt: 0 }, gbw: { def: 1e6, gt: 0 }, slew: { def: 1e6, gt: 0 }, vos: { def: 0 }, rail: { def: 0, min: 0 }, iq: { def: 1e-3, min: 0 }, rout: { def: 50, gt: 0 },
    // datasheet extras (Rust ics.rs OpampX): drift, bias, rejection, swing to each rail, short-circuit current, input range,
    // the second pole (pm) and the input capacitance. The noise is not in this engine.
    vos_tc: { def: 0 }, temp: { def: 25 }, tnom: { def: 25 }, ib: { def: 0 }, ios: { def: 0 }, cmrr_db: { def: undefined }, psrr_db: { def: undefined }, vs_nom: { def: 5 },
    rail_hi: { def: undefined, min: 0 }, rail_lo: { def: undefined, min: 0 }, isc: { def: undefined, gt: 0 }, icmr_hi: { def: undefined }, icmr_lo: { def: undefined },
    pm: { def: undefined }, cin: { def: undefined, min: 0 },
  };
  // ics.rs Opamp: a slew-limited transconductance ilim tanh(gain vd / ilim) into a dominant-pole node (1 ohm, gain / (2 pi gbw)
  // farad), an anti-windup soft clamp 0.2 V beyond the output range, a second pole node when pm is set, and the output
  // sclamp(pole, rail_lo, rail_hi) through rout (the supply current iq plus the load current from the rail that sources it).
  // One Newton stamp of the whole block by forward differences (FdBlock). (Before: a single-pole model whose slew and rail
  // limits switched the stamp to a fixed target, so the loop's slewing and saturation recovery were not the Rust engine's.)
  nl = true; iter = true;
  internalRails = true; sd = false; two = false; fp2 = 0; cpole = 1; ilim = 1; x = false;
  cap = new JCapState(); cap2 = new JCapState(); cinP = new JCapState(); cinN = new JCapState();
  lv: number[] = [];
  setup() {
    const parameters = this.p, partParameters = this.part.p ?? {};
    const hasExtra = (key: string) => partParameters[key] !== undefined && partParameters[key] !== null && partParameters[key] !== '';
    this.internalRails = this.n.length < 5;
    this.sd = this.part.variant === 'sd' && this.n.length >= 6;
    this.cpole = parameters.gain / (2 * Math.PI * parameters.gbw);
    this.ilim = parameters.slew * this.cpole;
    const phaseMargin = hasExtra('pm') ? Number(parameters.pm) : 90;
    this.two = hasExtra('pm') && phaseMargin > 0 && phaseMargin < 89.9;
    this.fp2 = this.two ? parameters.gbw / Math.tan((90 - phaseMargin) * Math.PI / 180) : 0;
    this.x = ['ib', 'ios', 'cmrr_db', 'psrr_db', 'isc', 'icmr_hi', 'icmr_lo', 'en', 'inoise'].some(hasExtra);
    this.nInternal = this.two ? 2 : 1;
  }
  get ni() { return this.internal[0]; }
  get ni2() { return this.internal[1]; }
  cin() { return this.p.cin > 0 ? this.p.cin : 0; }
  vnegNode() { return this.internalRails ? 0 : this.n[4]; }
  /** the block's nodes (kept while the pins, the internal nodes and the variant are the same; callers only read it) */
  nodes(): number[] {
    const variantKey = (this.internalRails ? 1 : 0) + (this.sd ? 2 : 0) + (this.two ? 4 : 0);
    if (this.ndOf === this.internal && this.ndPins === this.n && this.ndKey === variantKey) return this.nd;
    const blockNodes = this.internalRails ? this.n.slice(0, 3) : this.n.slice(0, 5);
    if (this.sd) blockNodes.push(this.n[5]);
    blockNodes.push(this.ni);
    if (this.two) blockNodes.push(this.ni2);
    this.nd = blockNodes; this.ndOf = this.internal; this.ndPins = this.n; this.ndKey = variantKey;
    return blockNodes;
  }
  private nd: number[] = []; private ndOf: number[] | null = null; private ndPins: number[] | null = null; private ndKey = -1;
  private lw: number[] = [];
  private fdF = (nodeVoltages: number[], outputCurrents: FdOut) => this.currents(nodeVoltages, outputCurrents);
  vos() { const parameters = this.p, partParameters = this.part.p ?? {}; return parameters.vos + (partParameters.vos_tc !== undefined ? parameters.vos_tc * 1e-6 * (parameters.temp - parameters.tnom) : 0); }
  /** ics.rs Opamp::currents: currents into [in+, in-, out, (v+, v-), (en), pole, (pole2)] at v */
  currents(nodeVoltages: number[], outputCurrents: FdOut) {
    const parameters = this.p, partParameters = this.part.p ?? {};
    const [nonInvertingVoltage, invertingVoltage, outputVoltage] = nodeVoltages;
    const [positiveSupply, negativeSupply] = this.internalRails ? [15, -15] : [nodeVoltages[3], nodeVoltages[4]];
    const poleIndex = this.two ? nodeVoltages.length - 2 : nodeVoltages.length - 1, poleVoltage = nodeVoltages[poleIndex];
    let differentialVoltage = nonInvertingVoltage - invertingVoltage + this.vos(), inputGate = 1;
    if (this.x) {
      if (parameters.cmrr_db != null) differentialVoltage += (0.5 * (nonInvertingVoltage + invertingVoltage) - 0.5 * (positiveSupply + negativeSupply)) * Math.pow(10, -parameters.cmrr_db / 20);
      if (parameters.psrr_db != null && !this.internalRails) differentialVoltage += (positiveSupply - negativeSupply - parameters.vs_nom) * Math.pow(10, -parameters.psrr_db / 20);
      const commonModeVoltage = 0.5 * (nonInvertingVoltage + invertingVoltage);
      if (parameters.icmr_hi != null) inputGate *= sigmoid((positiveSupply - parameters.icmr_hi - commonModeVoltage) / 0.05);
      if (parameters.icmr_lo != null) inputGate *= sigmoid((commonModeVoltage - negativeSupply - parameters.icmr_lo) / 0.05);
    }
    const currentLimit = Math.max(this.ilim, 1.05 * Math.max(Math.abs(positiveSupply), Math.abs(negativeSupply)));
    let driveCurrent = currentLimit * Math.tanh(parameters.gain * differentialVoltage / currentLimit);
    if (inputGate !== 1) driveCurrent *= inputGate;
    const highSideResistance = partParameters.rail_hi !== undefined ? parameters.rail_hi : parameters.rail, lowSideResistance = partParameters.rail_lo !== undefined ? parameters.rail_lo : parameters.rail;
    const outputHigh = positiveSupply - highSideResistance, outputLow = negativeSupply + lowSideResistance;
    const clampSmoothness = 0.01, clampConductance = currentLimit / clampSmoothness;
    const clampOverdrive = clampSmoothness * softplus((poleVoltage - (outputHigh + 0.2)) / clampSmoothness) - clampSmoothness * softplus(((outputLow - 0.2) - poleVoltage) / clampSmoothness);
    outputCurrents[poleIndex] = poleVoltage - driveCurrent + clampConductance * clampOverdrive;
    const clampWidth = Math.min(Math.max(0.5 * 0.5 * (highSideResistance + lowSideResistance), 1e-3), 0.02 * Math.max(Math.abs(outputHigh - outputLow), 0.1));
    const clampedPoleVoltage = sclamp(this.two ? nodeVoltages[poleIndex + 1] : poleVoltage, outputLow, outputHigh, clampWidth);
    let outputConductance = 1 / parameters.rout;
    if (this.sd) { outputConductance = outputConductance * sigmoid((nodeVoltages[5] - (negativeSupply + 0.8)) / 0.05) + 1e-9; outputCurrents[5] = 0; }
    let outputCurrent = outputConductance * (outputVoltage - clampedPoleVoltage);
    if (this.x && parameters.isc != null) { const shortCircuitRatio = outputCurrent / parameters.isc; outputCurrent /= Math.sqrt(Math.sqrt(1 + shortCircuitRatio * shortCircuitRatio * shortCircuitRatio * shortCircuitRatio)); }
    outputCurrents[2] = outputCurrent; outputCurrents[0] = 0; outputCurrents[1] = 0;
    if (this.two) outputCurrents[poleIndex + 1] = nodeVoltages[poleIndex + 1] - poleVoltage;
    let inputBiasSum = 0;
    if (this.x) { const positiveInputBias = parameters.ib + 0.5 * parameters.ios, negativeInputBias = parameters.ib - 0.5 * parameters.ios; outputCurrents[0] = positiveInputBias; outputCurrents[1] = negativeInputBias; inputBiasSum = positiveInputBias + negativeInputBias; }
    if (!this.internalRails) {
      const supplySourceCurrent = -outputCurrent, supplyFraction = Math.max(0, Math.min(1, positiveSupply - negativeSupply - 0.5)), quiescentCurrent = parameters.iq * supplyFraction * supplyFraction * (3 - 2 * supplyFraction), positiveSupplyCurrent = posW(supplySourceCurrent, 1e-6);
      outputCurrents[3] = quiescentCurrent + positiveSupplyCurrent; outputCurrents[4] = -(quiescentCurrent + positiveSupplyCurrent - supplySourceCurrent);
      if (inputBiasSum !== 0) outputCurrents[4] -= inputBiasSum;
    }
  }
  stampA(ctx: Ctx) {
    stG(ctx, this.ni, 0, this.cap.k(ctx) * this.cpole);
    if (this.two) stG(ctx, this.ni2, 0, this.cap2.k(ctx) / (2 * Math.PI * this.fp2));
    const inputCapacitance = this.cin();
    if (inputCapacitance > 0) { stG(ctx, this.n[0], this.vnegNode(), this.cinP.k(ctx) * inputCapacitance); stG(ctx, this.n[1], this.vnegNode(), this.cinN.k(ctx) * inputCapacitance); }
  }
  stampZ(ctx: Ctx) {
    stI(ctx, this.ni, 0, this.cap.hist(ctx, this.cpole * this.cap.v));
    if (this.two) { const secondPoleCapacitance = 1 / (2 * Math.PI * this.fp2); stI(ctx, this.ni2, 0, this.cap2.hist(ctx, secondPoleCapacitance * this.cap2.v)); }
    const inputCapacitance = this.cin();
    if (inputCapacitance > 0) { stI(ctx, this.n[0], this.vnegNode(), this.cinP.hist(ctx, inputCapacitance * this.cinP.v)); stI(ctx, this.n[1], this.vnegNode(), this.cinN.hist(ctx, inputCapacitance * this.cinN.v)); }
  }
  stampNL(ctx: Ctx) {
    const blockNodes = this.nodes();
    [this.lv, this.lw] = fdIter(ctx, blockNodes, this.lv, this.lw);
    fdStamp(ctx, blockNodes, this.lw, this.fdF);
  }
  update(ctx: Ctx) { return fdMoved(ctx, this.nodes(), this.lv); }
  accept(ctx: Ctx) {
    const blockNodes = this.nodes(), nodeVoltages = blockNodes.map(node => nv(ctx, node)), currents = new Array(blockNodes.length).fill(0);
    this.currents(nodeVoltages, currents);
    const poleVoltage = nv(ctx, this.ni);
    this.cap.accept(ctx, this.cpole * poleVoltage, this.cpole * this.cap.v, poleVoltage);
    if (this.two) { const secondPoleCapacitance = 1 / (2 * Math.PI * this.fp2), secondPoleVoltage = nv(ctx, this.ni2); this.cap2.accept(ctx, secondPoleCapacitance * secondPoleVoltage, secondPoleCapacitance * this.cap2.v, secondPoleVoltage); }
    const pinCurrents = this.n.map(() => 0), pinCount = this.internalRails ? 3 : 5;
    for (let index = 0; index < pinCount; index++) pinCurrents[index] = currents[index];
    const inputCapacitance = this.cin();
    if (inputCapacitance > 0) {
      const negativeSupplyVoltage = nv(ctx, this.vnegNode()), positiveInputVoltage = nv(ctx, this.n[0]) - negativeSupplyVoltage, negativeInputVoltage = nv(ctx, this.n[1]) - negativeSupplyVoltage;
      this.cinP.accept(ctx, inputCapacitance * positiveInputVoltage, inputCapacitance * this.cinP.v, positiveInputVoltage); this.cinN.accept(ctx, inputCapacitance * negativeInputVoltage, inputCapacitance * this.cinN.v, negativeInputVoltage);
      pinCurrents[0] += this.cinP.i; pinCurrents[1] += this.cinN.i;
      if (!this.internalRails) pinCurrents[4] -= this.cinP.i + this.cinN.i;
    }
    this.pinI = pinCurrents;
  }
  /** ics.rs Opamp: the pole capacitor (and the second pole's, and the input capacitors) are Cap2 states */
  lte(ctx: Ctx, record: LteRec) {
    this.cap.rec(ctx, record, this.cpole * nv(ctx, this.ni), this.cpole * this.cap.v);
    if (this.two) { const secondPoleCapacitance = 1 / (2 * Math.PI * this.fp2); this.cap2.rec(ctx, record, secondPoleCapacitance * nv(ctx, this.ni2), secondPoleCapacitance * this.cap2.v); }
    const inputCapacitance = this.cin();
    if (inputCapacitance > 0) {
      const negativeSupplyVoltage = nv(ctx, this.vnegNode());
      this.cinP.rec(ctx, record, inputCapacitance * (nv(ctx, this.n[0]) - negativeSupplyVoltage), inputCapacitance * this.cinP.v); this.cinN.rec(ctx, record, inputCapacitance * (nv(ctx, this.n[1]) - negativeSupplyVoltage), inputCapacitance * this.cinN.v);
    }
  }
  save() { return [this.cap.v, this.cap.i, this.cap2.v, this.cap2.i, this.cinP.v, this.cinP.i, this.cinN.v, this.cinN.i]; }
  restore(state: any) { if (Array.isArray(state) && state.length >= 8) [this.cap.v, this.cap.i, this.cap2.v, this.cap2.i, this.cinP.v, this.cinP.i, this.cinN.v, this.cinN.i] = state; }
  nlDesc(ctx: Ctx) { return `in+ ${nv(ctx, this.n[0]).toFixed(3)} V, in− ${nv(ctx, this.n[1]).toFixed(3)} V, out ${nv(ctx, this.n[2]).toFixed(3)} V`; }
}
/** device.rs Edge: a digital output's smooth transition from `from` to `target` over `tr`, starting at `t0` (C1
 *  smoothstep); its start and end are breakpoints. */
export class Edge {
  from: number; target: number; t0 = -1; tr: number;
  clone(): Edge { return Object.assign(Object.create(Edge.prototype), this) as Edge; }
  constructor(initialValue: number, transitionTime: number) { this.from = initialValue; this.target = initialValue; this.tr = Math.max(transitionTime, 1e-12); }
  value(time: number) {
    if (time <= this.t0) return this.from;
    if (time >= this.t0 + this.tr) return this.target;
    const progress = Math.min(1, Math.max(0, (time - this.t0) / this.tr));
    return this.from + (this.target - this.from) * progress * progress * (3 - 2 * progress);
  }
  /** a transition to v starting at t, continuous from the present value */
  go(time: number, targetValue: number) { if (targetValue === this.target) return; this.from = this.value(time); this.target = targetValue; this.t0 = time; }
  nextBreakpoint(time: number) { return time < this.t0 - 1e-18 ? this.t0 : time < this.t0 + this.tr - 1e-18 ? this.t0 + this.tr : Infinity; }
  moving(time: number) { return time < this.t0 + this.tr; }
  /** a transition to v that begins `delay` after t (device.rs Edge::go_delayed) */
  goDelayed(time: number, delay: number, targetValue: number) { if (targetValue === this.target && !this.moving(time)) return; this.from = this.value(time); this.target = targetValue; this.t0 = time + Math.max(0, delay); }
}
class Comparator extends Dev {
  spec: ParamSpec = {
    hyst: { def: 0, min: 0 }, tpd: { def: 1e-7, min: 0 }, tpd_f: { def: undefined, min: 0 }, opendrain: { def: 0 },
    // datasheet extras (ics.rs Comparator), the delay curve against overdrive (tpd_od, points of [V, s], log axes) read by tpdOd
    vos: { def: 0 }, vos_tc: { def: 0 }, temp: { def: 25 }, tnom: { def: 25 }, rout: { def: undefined, gt: 0 }, iq: { def: 1e-4, min: 0 }, ib: { def: 0 },
  };
  high = false;
  // ics.rs Comparator: the output is rout to v- + (v+ - v-) s, s the output edge (0 low, 1 high, a smoothstep over tpd, the
  // fall over tpd_f, from the located crossing); an open drain sinks toward a target that falls with the edge (odSink). The current the
  // output sources comes from v+, the rest returns to v- (one Newton stamp, FdBlock). (D12: the low level was 0 V and
  // rout 50 ohm.)
  nl = true; iter = true;
  rout = 10;
  edge = new Edge(0, 1e-7);
  lv: number[] = [];
  /** the edge value the block is solved with (at the step's time) */
  sNow = 0;
  setup() {
    this.rout = this.p.rout != null ? Math.max(1e-3, this.p.rout) : 10; this.edge.tr = Math.max(1e-10, this.high || this.p.tpd_f == null ? this.p.tpd : this.p.tpd_f);
    const rawDelayCurve = this.part.p?.tpd_od;
    // curve.rs points + read_axes: numbers only, sorted by x, a repeated x keeps the last, then x and y above 0 (log axes)
    const validPoints = (Array.isArray(rawDelayCurve) ? rawDelayCurve : []).filter((point: any) => Array.isArray(point) && point.length >= 2 && typeof point[0] === 'number' && typeof point[1] === 'number' && isFinite(point[0]) && isFinite(point[1])).map((point: any) => [point[0], point[1]] as [number, number]);
    validPoints.sort((firstPoint, secondPoint) => firstPoint[0] - secondPoint[0]);
    const curvePoints: [number, number][] = [];
    for (const point of validPoints) { if (curvePoints.length && curvePoints[curvePoints.length - 1][0] === point[0]) curvePoints[curvePoints.length - 1] = point; else curvePoints.push(point); }
    const positivePoints = curvePoints.filter(point => point[0] > 0 && point[1] > 0);
    this.od = positivePoints.length ? positivePoints : null;
  }
  nextBreakpoint(time: number) { const edgeBreakpoint = this.edge.nextBreakpoint(time), nextFireTime = this.fireAt(); return nextFireTime !== null && nextFireTime > time ? Math.min(edgeBreakpoint, nextFireTime) : edgeBreakpoint; }
  /** ics.rs Comparator::currents: into [in+, in-, out, v+, v-] at v with edge value s */
  currents(edgeValue: number, nodeVoltages: number[], outputCurrents: FdOut) {
    const [, , outputVoltage, positiveSupply, negativeSupply] = nodeVoltages, outputResistance = this.rout;
    const outputCurrent = this.p.opendrain ? odSink(outputVoltage, positiveSupply, negativeSupply, edgeValue, outputResistance) : (outputVoltage - (negativeSupply + (positiveSupply - negativeSupply) * edgeValue)) / outputResistance;
    outputCurrents[0] = 0; outputCurrents[1] = 0; outputCurrents[2] = outputCurrent;
    const supplySourceCurrent = -outputCurrent, supplyFraction = Math.max(0, Math.min(1, positiveSupply - negativeSupply - 0.5)), quiescentCurrent = this.p.iq * supplyFraction * supplyFraction * (3 - 2 * supplyFraction), positiveSupplyCurrent = posW(supplySourceCurrent, 1e-6);
    outputCurrents[3] = quiescentCurrent + positiveSupplyCurrent; outputCurrents[4] = -(quiescentCurrent + positiveSupplyCurrent - supplySourceCurrent);
    if (this.p.ib) { outputCurrents[0] = this.p.ib; outputCurrents[1] = this.p.ib; outputCurrents[4] -= 2 * this.p.ib; }
  }
  stampNL(ctx: Ctx) {
    this.sNow = this.edge.value(ctx.t);
    [this.lv, this.lw] = fdIter(ctx, this.n, this.lv, this.lw);
    fdStamp(ctx, this.n, this.lw, this.fdF);
  }
  private lw: number[] = [];
  private fdF = (nodeVoltages: number[], outputCurrents: FdOut) => this.currents(this.sNow, nodeVoltages, outputCurrents);
  update(ctx: Ctx) { return fdMoved(ctx, this.n, this.lv); }
  /** ics.rs Comparator::want */
  want(ctx: Ctx) {
    const partParameters = this.part.p ?? {};
    const differentialVoltage = nv(ctx, this.n[0]) - nv(ctx, this.n[1]) + this.p.vos + (partParameters.vos_tc !== undefined ? this.p.vos_tc * 1e-6 * (this.p.temp - this.p.tnom) : 0), hysteresis = this.p.hyst / 2;
    return this.high ? differentialVoltage > -hysteresis : differentialVoltage > hysteresis;
  }
  /** ics.rs Comparator::pend: a crossing whose tpd_od delay runs [time of the crossing, the state it leads to, the largest
   *  overdrive since] */
  pend: [number, boolean, number] | null = null;
  /** the tpd_od curve (Curve::read_axes log-log: points with x and y above 0, in order), null without one */
  od: [number, number][] | null = null;
  /** ics.rs Comparator::overdrive towards state w */
  overdrive(ctx: Ctx, targetHigh: boolean) {
    const partParameters = this.part.p ?? {};
    const differentialVoltage = nv(ctx, this.n[0]) - nv(ctx, this.n[1]) + this.p.vos + (partParameters.vos_tc !== undefined ? this.p.vos_tc * 1e-6 * (this.p.temp - this.p.tnom) : 0), hysteresis = this.p.hyst / 2;
    return targetHigh ? differentialVoltage - hysteresis : -hysteresis - differentialVoltage;
  }
  /** curve.rs Curve::at on log axes, the ends held */
  odAt(overdrive: number) {
    const curvePoints = this.od!, pointCount = curvePoints.length;
    if (overdrive <= curvePoints[0][0]) return curvePoints[0][1];
    if (overdrive >= curvePoints[pointCount - 1][0]) return curvePoints[pointCount - 1][1];
    let index = 1; while (curvePoints[index][0] < overdrive) index++;
    const [firstOverdrive, firstDelay] = curvePoints[index - 1], [secondOverdrive, secondDelay] = curvePoints[index], logFraction = Math.log(overdrive / firstOverdrive) / Math.log(secondOverdrive / firstOverdrive);
    return Math.exp(Math.log(firstDelay) + logFraction * (Math.log(secondDelay) - Math.log(firstDelay)));
  }
  fireAt(): number | null { return this.pend && this.od ? this.pend[0] + this.odAt(Math.max(this.pend[2], 1e-6)) : null; }
  event(ctx: Ctx) { const desiredHigh = this.want(ctx); return this.pend ? desiredHigh !== this.pend[1] : desiredHigh !== this.high; }
  accept(ctx: Ctx) { this.take(ctx, false); }
  dcAccept(ctx: Ctx) { this.take(ctx, true); }
  take(ctx: Ctx, dcSolve: boolean) {
    const nextHigh = this.want(ctx);
    const currents = [0, 0, 0, 0, 0];
    this.currents(this.edge.value(ctx.t), this.n.map(node => nv(ctx, node)), currents);
    this.pinI = currents;
    const transitionDelay = (targetHigh: boolean) => Math.max(1e-10, targetHigh || this.p.tpd_f == null ? this.p.tpd : this.p.tpd_f);
    if (dcSolve || !this.od) {
      this.pend = null;
      if (nextHigh !== this.high) {
        this.high = nextHigh; this.changed = true;
        if (dcSolve) this.edge = new Edge(+nextHigh, this.edge.tr);
        else { this.edge.go(ctx.t, +nextHigh); this.edge.tr = transitionDelay(nextHigh); }
      }
      return;
    }
    // tpd_od: the delay runs from the crossing, read at the largest overdrive since; an input that goes back cancels it
    if (this.pend && nextHigh === this.pend[1]) this.pend = [this.pend[0], this.pend[1], Math.max(this.pend[2], this.overdrive(ctx, this.pend[1]))];
    else if (this.pend) this.pend = null;
    else if (nextHigh !== this.high) this.pend = [ctx.t, nextHigh, this.overdrive(ctx, nextHigh)];
    const fireTime = this.fireAt();
    if (this.pend && fireTime !== null && ctx.t >= fireTime - 1e-15 * Math.max(Math.abs(fireTime), 1)) {
      const targetHigh = this.pend[1];
      this.pend = null; this.high = targetHigh; this.changed = true;
      this.edge.go(ctx.t, +targetHigh); this.edge.tr = transitionDelay(targetHigh);
    }
  }
  save() { return this.pend ? [this.high, ...this.pend] : this.high; }
  restore(state: any) { const isArray = Array.isArray(state); this.high = !!(isArray ? state[0] : state); this.edge = new Edge(+this.high, this.edge.tr); this.pend = isArray ? [state[1], state[2], state[3]] : null; }
  snap() { return [this.save(), this.edge.clone()]; }
  unsnap(snapshot: any) { this.restore(snapshot[0]); this.edge = snapshot[1].clone(); }
}
class Timer555 extends Dev {
  // datasheet values (ics.rs Timer555): divider rdiv each, the output high vcc - voh_drop (smooth at 0), low vol, rout,
  // the discharge rdis, the supply current iq (faded in from 1.2 to 2.2 V of supply), the output edge tpd, the reset level
  // and the threshold / trigger fractions of the control voltage, the threshold and trigger pin currents
  spec: ParamSpec = {
    rdiv: { def: 5000, gt: 0 }, voh_drop: { def: 1.7, min: 0 }, vol: { def: 0.1 }, rout: { def: 10, gt: 0 }, rdis: { def: 10, gt: 0 },
    vreset: { def: 0.7 }, kthr: { def: 1, gt: 0 }, ktrig: { def: 0.5, gt: 0 }, iq: { def: 3e-3, min: 0 }, tpd: { def: 1e-7, min: 0 }, ithr: { def: 0 }, itrig: { def: 0 },
  };
  q = false;
  /** ics.rs Timer555: the output and the discharge follow the edge s (a smoothstep over tpd after the located crossing):
   *  the output is lo + (hi - lo) s through rout (the current it sources from vcc), the discharge (1 - s) / rdis + 1 nS.
   *  One Newton stamp of [gnd, out, dis, vcc] (FdBlock); the divider is linear. */
  nl = true; iter = true;
  edge = new Edge(0, 1e-7);
  lv: number[] = [];
  setup() { this.edge.tr = Math.max(1e-12, this.p.tpd); }
  nextBreakpoint(time: number) { return this.edge.nextBreakpoint(time); }
  /** the block's nodes [gnd, out, dis, vcc] (kept while the pins are the same; callers only read it) */
  fdNodes() { if (this.ndPins !== this.n) { this.nd = [this.n[0], this.n[2], this.n[6], this.n[7]]; this.ndPins = this.n; } return this.nd; }
  private nd: number[] = []; private ndPins: number[] | null = null;
  private lw: number[] = []; private sNow = 0;
  private fdF = (nodeVoltages: number[], outputCurrents: FdOut) => this.currents(this.sNow, nodeVoltages, outputCurrents);
  /** currents into [gnd, out, dis, vcc] at v with edge value s (ics.rs Timer555::currents) */
  currents(edgeValue: number, nodeVoltages: number[], outputCurrents: FdOut) {
    const [groundVoltage, outputVoltage, dischargeVoltage, supplyVoltage] = nodeVoltages, parameters = this.p;
    const outputHigh = groundVoltage + smax2(supplyVoltage - groundVoltage - parameters.voh_drop, 0, 0.05), outputLow = groundVoltage + parameters.vol, targetOutput = outputLow + (outputHigh - outputLow) * edgeValue;
    const outputCurrent = (outputVoltage - targetOutput) / parameters.rout, dischargeConductance = (1 - edgeValue) / parameters.rdis + 1e-9, dischargeCurrent = dischargeConductance * (dischargeVoltage - groundVoltage);
    const supplyFraction = Math.max(0, Math.min(1, supplyVoltage - groundVoltage - 1.2)), quiescentCurrent = parameters.iq * supplyFraction * supplyFraction * (3 - 2 * supplyFraction), supplySourceCurrent = -outputCurrent;
    outputCurrents[1] = outputCurrent; outputCurrents[2] = dischargeCurrent; outputCurrents[3] = quiescentCurrent + posW(supplySourceCurrent, 1e-6); outputCurrents[0] = -(outputCurrents[1] + outputCurrents[2] + outputCurrents[3]);
  }
  // pins: gnd, trig, out, reset, ctrl, thr, dis, vcc; the divider vcc - ctrl rdiv, ctrl - gnd 2 rdiv (ctrl - mid - gnd)
  stampA(ctx: Ctx) {
    const [groundNode, , , , controlNode, , , supplyNode] = this.n;
    stG(ctx, supplyNode, controlNode, 1 / this.p.rdiv); stG(ctx, controlNode, groundNode, 1 / (2 * this.p.rdiv));
  }
  stampZ(ctx: Ctx) {
    const [groundNode, triggerNode, , , , thresholdNode] = this.n;
    if (this.p.ithr) stI(ctx, thresholdNode, groundNode, this.p.ithr);
    if (this.p.itrig) stI(ctx, triggerNode, groundNode, this.p.itrig);
  }
  stampNL(ctx: Ctx) {
    this.sNow = this.edge.value(ctx.t);
    const blockNodes = this.fdNodes();
    [this.lv, this.lw] = fdIter(ctx, blockNodes, this.lv, this.lw);
    fdStamp(ctx, blockNodes, this.lw, this.fdF);
  }
  update(ctx: Ctx) { return fdMoved(ctx, this.fdNodes(), this.lv); }
  /** ics.rs Timer555::want: reset first, then the trigger, then the threshold */
  want(ctx: Ctx) {
    const [groundNode, triggerNode, , resetNode, controlNode, thresholdNode] = this.n;
    const groundVoltage = nv(ctx, groundNode), controlVoltage = nv(ctx, controlNode) - groundVoltage;
    if (nv(ctx, resetNode) - groundVoltage < this.p.vreset) return false;
    if (nv(ctx, triggerNode) - groundVoltage < this.p.ktrig * controlVoltage) return true;
    if (nv(ctx, thresholdNode) - groundVoltage > this.p.kthr * controlVoltage) return false;
    return this.q;
  }
  event(ctx: Ctx) { return this.want(ctx) !== this.q; }
  accept(ctx: Ctx) { this.take(ctx, false); }
  dcAccept(ctx: Ctx) { this.take(ctx, true); }
  take(ctx: Ctx, dcSolve: boolean) {
    const [groundNode, triggerNode, , , controlNode, thresholdNode, , supplyNode] = this.n;
    const currents = [0, 0, 0, 0];
    this.currents(this.edge.value(ctx.t), this.fdNodes().map(node => nv(ctx, node)), currents);
    const groundVoltage = nv(ctx, groundNode), dividerConductance = 1 / this.p.rdiv;
    const upperDividerCurrent = (nv(ctx, supplyNode) - nv(ctx, controlNode)) * dividerConductance, lowerDividerCurrent = (nv(ctx, controlNode) - groundVoltage) * dividerConductance / 2;
    const pinCurrents = [currents[0] - lowerDividerCurrent, 0, currents[1], 0, -upperDividerCurrent + lowerDividerCurrent, 0, currents[2], currents[3] + upperDividerCurrent];
    if (this.p.ithr || this.p.itrig) { pinCurrents[5] += this.p.ithr; pinCurrents[1] += this.p.itrig; pinCurrents[0] -= this.p.ithr + this.p.itrig; }
    void triggerNode; void thresholdNode;
    this.pinI = pinCurrents;
    const nextOutput = this.want(ctx);
    if (nextOutput !== this.q) {
      this.q = nextOutput; this.changed = true;
      if (dcSolve) this.edge = new Edge(+nextOutput, this.edge.tr); else this.edge.go(ctx.t, +nextOutput);
    }
  }
  save() { return this.q; }
  restore(state: any) { this.q = !!state; this.edge = new Edge(+this.q, this.edge.tr); }
  snap() { return [this.save(), this.edge.clone()]; }
  unsnap(snapshot: any) { this.restore(snapshot[0]); this.edge = snapshot[1].clone(); }
  extra() { return { q: this.q ? 1 : 0 }; }
}

/* ------------------------------------------------------------ power blocks */
/** Smooth min / max of a and b with corner width w, and the smooth positive part (bs-engine num.rs smin, smax, pos). */
export const smin2 = (firstValue: number, secondValue: number, cornerWidth: number) => 0.5 * (firstValue + secondValue - Math.sqrt((firstValue - secondValue) * (firstValue - secondValue) + cornerWidth * cornerWidth));
export const smax2 = (firstValue: number, secondValue: number, cornerWidth: number) => 0.5 * (firstValue + secondValue + Math.sqrt((firstValue - secondValue) * (firstValue - secondValue) + cornerWidth * cornerWidth));
export const posW = (value: number, cornerWidth: number) => (value <= 0 ? 0 : value < cornerWidth ? value * value / (2 * cornerWidth) : value - 0.5 * cornerWidth);
class Reg extends Dev {
  spec: ParamSpec = {
    kind: { def: 'ldo', str: true }, vset: { def: 5 }, vdo: { def: 0.3, min: 0 }, rout: { def: 0.05, gt: 0 }, iq: { def: 1e-3, min: 0 },
    ilim: { def: 1, gt: 0 }, psrr_db: { def: 60 }, noise_vrms: { def: 0, min: 0 }, eff: { def: 0.9, gt: 0, max: 1 }, fsw: { def: 5e5, gt: 0 },
    ripple: { def: 0.02, min: 0 }, tau: { def: 2e-5, gt: 0 }, uvlo: { def: 1 }, mult: { def: undefined },
    // datasheet extras (ics.rs Reg): line regulation, tempco, soft start, foldback. The output-capacitor loop (fu) and the
    // noise are not in this engine.
    lnr: { def: 0 }, vin_nom: { def: undefined }, tc: { def: 0 }, tc2: { def: 0 }, temp: { def: 25 }, tnom: { def: 25 },
    tss: { def: 0, min: 0 }, ifold: { def: undefined, min: 0 },
    // the isolated form (kind iso, 4 pins in, out, gnd, gnd2): the barrier between the two grounds
    r_iso: { def: 1e9, gt: 0 }, c_iso: { def: 1e-11, min: 0 },
  };
  // ics.rs Reg: the target (vset, held below vin - vdo in dropout, times the supply factor of uvlo) drives an internal lag
  // node (1 S to the target, tau farad to the output return: a first-order response tau, every kind); the output is
  // (lag + ripple / psrr terms - vout) / rout through the smooth current limit x / (1 + (x / ilim)^4)^(1/4). The whole block
  // is a Newton stamp by forward differences (FdBlock). The lag node keeps the output from following a target that jumps
  // with the input in dropout within one Newton iteration (the heat-dropper halted with E_NEWTON at the load switch-on).
  iter = true; nl = true;
  nInternal = 1;
  kind = 'ldo';
  /** the lag node's capacitor (tau F to the output return) */
  lag = new JCapState();
  /** barrier capacitor voltage gnd - gnd2 at the last accepted step (4-pin form) */
  vbar = 0;
  /** the output return: gnd2 on the 4-pin isolated form, else gnd (the output, its target and current are referenced to it) */
  get og() { return this.n.length > 3 ? this.n[3] : this.n[2]; }
  get nt() { return this.internal[0]; }
  /** the block's nodes: in, out, gnd, lag (, gnd2) */
  nodes() { return this.n.length > 3 ? [this.n[0], this.n[1], this.n[2], this.nt, this.n[3]] : [this.n[0], this.n[1], this.n[2], this.nt]; }
  bar(ctx: Ctx) { return 1 / this.p.r_iso + this.bc.k(ctx) * this.p.c_iso; }
  /** the barrier capacitor (ics.rs bar_c, a Cap2 integrated by the engine's rule: it was backward Euler here) */
  bc = new JCapState();
  T = 0; Tl = 0;     // lag node voltage the last linearisation saw (this iteration / last iteration)
  vinLp = NaN;       // low-passed input for PSRR (ics.rs vin_lp)
  tOn = -Infinity; wasOn = false;
  iout = 0; iin = 0; iinN = 0;
  setup() { this.kind = regKind(this.part); }
  vin(ctx: Ctx) { return nv(ctx, this.n[0]) - nv(ctx, this.n[2]); }
  /** supply factor 0..1 (exactly 0 below uvlo - 0.5 V): num.rs powered(vin, uvlo, 0.5) */
  pw(inputVoltage: number) { const supplyFraction = Math.max(0, Math.min(1, (inputVoltage - (Math.max(0.5, this.p.uvlo) - 0.5)) / 0.5)); return supplyFraction * supplyFraction * (3 - 2 * supplyFraction); }
  /** ics.rs Reg::target */
  target(inputVoltage: number): number {
    const parameters = this.p, smoothWidth = 0.02, supplyFactor = this.pw(inputVoltage);
    const temperatureAdjustedSetpoint = parameters.vset * tempFactor(parameters);
    const targetSetpoint = parameters.lnr ? temperatureAdjustedSetpoint + parameters.lnr * 1e-3 * (inputVoltage - (parameters.vin_nom ?? parameters.vset + parameters.vdo + 1)) : temperatureAdjustedSetpoint;
    const topologyMultiplier = parameters.mult ?? (this.part.p?.kind === 'doubler' || (!this.part.p?.kind && this.part.variant === 'doubler') ? 2 : -1);
    switch (this.kind) {
      case 'buck': return smax2(smin2(targetSetpoint, 0.95 * inputVoltage, smoothWidth), 0, smoothWidth) * supplyFactor;
      case 'boost': return smax2(targetSetpoint, inputVoltage - 0.4, smoothWidth) * supplyFactor + Math.max(0, inputVoltage - 0.4) * (1 - supplyFactor);
      case 'buckboost': case 'iso': return targetSetpoint * supplyFactor;
      case 'chargepump': case 'inverter': case 'doubler': return topologyMultiplier * inputVoltage * supplyFactor;
      case 'ref': return this.part.p?.vdo !== undefined ? smax2(smin2(targetSetpoint, inputVoltage - parameters.vdo, smoothWidth), 0, smoothWidth) * supplyFactor : targetSetpoint * supplyFactor;
      default: return smax2(smin2(targetSetpoint, inputVoltage - parameters.vdo, smoothWidth), 0, smoothWidth) * supplyFactor;
    }
  }
  switcher() { return this.kind === 'buck' || this.kind === 'boost' || this.kind === 'buckboost' || this.kind === 'iso'; }
  ldo() { return !this.switcher() && this.kind !== 'ref' && this.kind !== 'chargepump' && this.kind !== 'inverter' && this.kind !== 'doubler'; }
  /** ics.rs Reg::currents: currents into [in, out, gnd, lag (, gnd2)] at node voltages v; returns the lag target used */
  currents(ctx: Ctx, nodeVoltages: number[], outCurrents: number[]): number {
    const parameters = this.p, isolated = nodeVoltages.length > 4, outputReturnIndex = isolated ? 4 : 2;
    const inputVoltage = nodeVoltages[0] - nodeVoltages[2], returnVoltage = nodeVoltages[outputReturnIndex], outputVoltage = nodeVoltages[1] - returnVoltage, supplyFactor = this.pw(inputVoltage);
    const lagTarget = this.target(inputVoltage);
    // a DC solve is the steady state: the soft start fully up (ics.rs Reg::currents)
    outCurrents[3] = parameters.tss > 0 && !ctx.dc ? (nodeVoltages[3] - returnVoltage) - lagTarget * Math.max(0, Math.min(1, (ctx.t - this.tOn) / parameters.tss)) : (nodeVoltages[3] - returnVoltage) - lagTarget;
    let regulatedTarget = nodeVoltages[3] - returnVoltage;
    if (this.switcher() && parameters.ripple > 0 && (ctx.ms ?? ctx.dt) <= 0.1 / parameters.fsw) {
      const switchingCycle = ctx.t * parameters.fsw, phase = switchingCycle - Math.floor(switchingCycle);
      regulatedTarget += parameters.ripple * (2 * Math.abs(2 * phase - 1) - 1) * supplyFactor;
    }
    if (this.ldo() && !ctx.dc && Number.isFinite(this.vinLp)) regulatedTarget += Math.pow(10, -parameters.psrr_db / 20) * (inputVoltage - this.vinLp) * supplyFactor;
    const unclampedOutputCurrent = (regulatedTarget - outputVoltage) / parameters.rout;
    const currentLimit = parameters.ifold != null ? parameters.ifold + (parameters.ilim - parameters.ifold) * Math.max(0, Math.min(1, outputVoltage / parameters.vset)) : parameters.ilim;
    const limitRatio = unclampedOutputCurrent / currentLimit;
    let limitedOutputCurrent = unclampedOutputCurrent / Math.sqrt(Math.sqrt(1 + limitRatio * limitRatio * limitRatio * limitRatio));
    // an unpowered block cannot sink: the output goes high impedance
    const sourcedCurrent = posW(limitedOutputCurrent, 1e-6);
    limitedOutputCurrent = sourcedCurrent + (limitedOutputCurrent - sourcedCurrent) * supplyFactor + 1e-9 * (regulatedTarget - outputVoltage);
    const inputCurrent = this.kind === 'ldo' || this.kind === 'ref' || !(this.switcher() || this.kind === 'chargepump' || this.kind === 'inverter' || this.kind === 'doubler')
      ? posW(limitedOutputCurrent, 1e-6) + parameters.iq * supplyFactor
      : posW(outputVoltage * limitedOutputCurrent, 1e-6) / (parameters.eff * smax2(Math.abs(inputVoltage), 0.5, 0.05)) * supplyFactor + parameters.iq * supplyFactor;
    outCurrents[0] = inputCurrent; outCurrents[1] = -limitedOutputCurrent;
    if (!isolated) outCurrents[2] = -inputCurrent + limitedOutputCurrent - outCurrents[3];
    else { outCurrents[2] = -inputCurrent; outCurrents[outputReturnIndex] = limitedOutputCurrent - outCurrents[3]; }
    return regulatedTarget;
  }
  stampA(ctx: Ctx) {
    if (this.n.length > 3) stG(ctx, this.n[2], this.n[3], this.bar(ctx));
    stG(ctx, this.nt, this.og, this.lag.k(ctx) * this.p.tau);
  }
  /** the input and output voltages the block was last linearised at, each moved at most 1 V per Newton iteration and
   *  bracketed (bs-engine FdLim, dv0 1 V): an iterate Newton leaves upwards is a lower bound, one it leaves downwards an
   *  upper bound (and so is one where Newton turns back), and once both exist the midpoint is taken. In current limit the output current is flat, and Newton's
   *  jump from a flat region bounced between the source and the sink limit forever (0 V -> +16.7 V -> -16.7 V ...) */
  lin = [{ last: NaN, lo: -Infinity, hi: Infinity, step: 0 }, { last: NaN, lo: -Infinity, hi: Infinity, step: 0 }];
  kt = NaN; kdt = NaN;
  limit(channel: number, requestedVoltage: number): number {
    const limitState = this.lin[channel];
    let limitedVoltage = requestedVoltage;
    if (Number.isFinite(limitState.last)) {
      // also a step that turns back (Newton cycling between the source and the sink limit with steps under 1 V)
      const voltageStep = requestedVoltage - limitState.last, insideBracket = requestedVoltage > limitState.lo && requestedVoltage < limitState.hi, reversesStep = voltageStep * limitState.step < 0 && Math.abs(voltageStep) > 1e-3;
      limitState.step = voltageStep;
      if (Math.abs(voltageStep) > 1 || !insideBracket || reversesStep) {
        if (voltageStep > 0) limitState.lo = Math.max(limitState.lo, limitState.last); else limitState.hi = Math.min(limitState.hi, limitState.last);
        limitedVoltage = Number.isFinite(limitState.lo) && Number.isFinite(limitState.hi) ? 0.5 * (limitState.lo + limitState.hi) : Math.abs(voltageStep) > 1 ? limitState.last + Math.sign(voltageStep) : requestedVoltage;
        if (limitState.hi - limitState.lo < 1e-9) { limitState.lo = -Infinity; limitState.hi = Infinity; }
      } else { limitState.lo = -Infinity; limitState.hi = Infinity; }
    }
    limitState.last = limitedVoltage;
    return limitedVoltage;
  }
  stampNL(ctx: Ctx) {
    const blockNodes = this.nodes(), nodeCount = blockNodes.length, nodeVoltages = blockNodes.map(node => nv(ctx, node)), baseCurrents = new Array(nodeCount).fill(0), perturbedCurrents = new Array(nodeCount).fill(0);
    const outputReturnIndex = nodeCount > 4 ? 4 : 2;
    // a new step or a new try of one (FdLim: cx.init) starts without a bracket
    if (ctx.t !== this.kt || ctx.dt !== this.kdt) { this.kt = ctx.t; this.kdt = ctx.dt; for (const limitState of this.lin) { limitState.lo = -Infinity; limitState.hi = Infinity; limitState.step = 0; } }
    nodeVoltages[0] = nodeVoltages[2] + this.limit(0, nodeVoltages[0] - nodeVoltages[2]);
    nodeVoltages[1] = nodeVoltages[outputReturnIndex] + this.limit(1, nodeVoltages[1] - nodeVoltages[outputReturnIndex]);
    this.T = this.currents(ctx, nodeVoltages, baseCurrents);
    this.iinN = baseCurrents[0];
    // the Jacobian by forward differences at the limited voltages
    const jacobian: number[][] = baseCurrents.map(() => new Array(nodeCount).fill(0));
    for (let col = 0; col < nodeCount; col++) {
      if (blockNodes[col] === 0) continue;
      const voltageStep = 1e-6 * Math.max(1, Math.abs(nodeVoltages[col])), perturbedVoltages = nodeVoltages.slice(); perturbedVoltages[col] += voltageStep;
      perturbedCurrents.fill(0);
      this.currents(ctx, perturbedVoltages, perturbedCurrents);
      for (let row = 0; row < nodeCount; row++) jacobian[row][col] = (perturbedCurrents[row] - baseCurrents[row]) / voltageStep;
    }
    for (let row = 0; row < nodeCount; row++) {
      const rowNode = blockNodes[row]; if (rowNode === 0) continue;
      let voltageTerms = 0;
      for (let col = 0; col < nodeCount; col++) { const columnNode = blockNodes[col]; if (columnNode === 0) continue; const matrix = ctx.A, matrixIndex = (rowNode - 1) * ctx.S + columnNode - 1; matrix[matrixIndex] += jacobian[row][col]; gw(matrix, matrixIndex); voltageTerms += jacobian[row][col] * nodeVoltages[col]; }
      // current into the part at row: f0 + J (v - v0) -> the row's right side gets -(f0 - J v0)
      ctx.z[rowNode - 1] -= baseCurrents[row] - voltageTerms;
    }
  }
  stampZ(ctx: Ctx) {
    const parameters = this.p;
    if (this.n.length > 3 && parameters.c_iso > 0) stI(ctx, this.n[2], this.n[3], this.bc.hist(ctx, parameters.c_iso * this.bc.v));
    stI(ctx, this.nt, this.og, this.lag.hist(ctx, parameters.tau * this.lag.v));
  }
  update(ctx: Ctx) {
    const outputVoltage = nv(ctx, this.n[1]) - nv(ctx, this.og);
    const inputVoltage = this.vin(ctx), voltageMovement = (Number.isFinite(this.lin[0].last) ? Math.abs(inputVoltage - this.lin[0].last) : 0) + (Number.isFinite(this.lin[1].last) ? Math.abs(outputVoltage - this.lin[1].last) : 0);
    const convergenceMeasure = Math.abs(this.T - this.Tl) + Math.abs(this.iinN - this.iin) * this.p.rout + voltageMovement;
    this.Tl = this.T; this.iin = this.iinN;
    return convergenceMeasure > 1e-6 ? convergenceMeasure : 0;
  }
  accept(ctx: Ctx) {
    const blockNodes = this.nodes(), nodeVoltages = blockNodes.map(node => nv(ctx, node)), currents = new Array(blockNodes.length).fill(0);
    const inputVoltage = this.vin(ctx), lagVoltage = nv(ctx, this.nt) - nv(ctx, this.og);
    this.lin = [{ last: inputVoltage, lo: -Infinity, hi: Infinity, step: 0 }, { last: nv(ctx, this.n[1]) - nv(ctx, this.og), lo: -Infinity, hi: Infinity, step: 0 }];
    // the currents at the accepted point with the input low-pass the solve used
    this.currents(ctx, nodeVoltages, currents);
    this.iin = currents[0]; this.iinN = currents[0]; this.iout = -currents[1];
    this.lag.accept(ctx, this.p.tau * lagVoltage, this.p.tau * this.lag.v, lagVoltage);
    if (this.p.tss > 0) {
      // a soft start counts from the moment the input brings the block on and starts again at every power-up; while the
      // input is down the target is 0 (ics.rs Reg::accept)
      const poweredUp = this.pw(inputVoltage) >= 0.5;
      if (ctx.dc) this.tOn = poweredUp ? -Infinity : Infinity; else if (poweredUp && !this.wasOn) this.tOn = ctx.t; else if (!poweredUp) this.tOn = Infinity;
      this.wasOn = poweredUp;
    }
    if (ctx.dc || !Number.isFinite(this.vinLp)) this.vinLp = inputVoltage;
    else this.vinLp += (inputVoltage - this.vinLp) * Math.min(1, ctx.dt / 1e-3);
    if (this.n.length > 3) {
      // isolated: the input current returns through gnd, the output current through gnd2, the barrier current flows gnd to gnd2
      const barrierVoltage = nv(ctx, this.n[2]) - nv(ctx, this.n[3]), barrierCapacitance = this.p.c_iso;
      this.bc.accept(ctx, barrierCapacitance * barrierVoltage, barrierCapacitance * this.bc.v, barrierVoltage);
      const barrierCurrent = barrierVoltage / this.p.r_iso + (barrierCapacitance > 0 ? this.bc.i : 0);
      this.vbar = barrierVoltage;
      this.pinI = [this.iin, -this.iout, barrierCurrent - this.iin, this.iout - barrierCurrent];
    } else this.pinI = [this.iin, -this.iout, this.iout - this.iin];
  }
  lte(ctx: Ctx, record: LteRec) {
    const lagVoltage = nv(ctx, this.nt) - nv(ctx, this.og);
    this.lag.rec(ctx, record, this.p.tau * lagVoltage, this.p.tau * this.lag.v);
    if (this.n.length > 3 && this.p.c_iso > 0) { const barrierVoltage = nv(ctx, this.n[2]) - nv(ctx, this.n[3]); this.bc.rec(ctx, record, this.p.c_iso * barrierVoltage, this.p.c_iso * this.bc.v); }
  }
  save() { return { T: this.T, lv: this.lag.v, li: this.lag.i, vinLp: this.vinLp, iin: this.iin, vbar: this.vbar, bi: this.bc.i, tOn: this.tOn, wasOn: this.wasOn }; }
  restore(state: any) {
    if (!state) return;
    this.T = state.T ?? 0; this.Tl = this.T; this.vinLp = state.vinLp ?? NaN; this.iin = state.iin ?? 0; this.vbar = state.vbar ?? 0; this.bc.v = this.vbar; this.bc.i = state.bi ?? 0;
    if (state.lv !== undefined) { this.lag.v = state.lv; this.lag.i = state.li ?? 0; }
    if (state.tOn !== undefined) { this.tOn = state.tOn; this.wasOn = !!state.wasOn; }
  }
  extra() {
    const outputVoltage = this.lag.v - this.iout * this.p.rout;
    return { target: this.lag.v, out: outputVoltage, iout: this.iout, iin: this.iin };
  }
}

/* ------------------------------------------------------------ mixed signal */
class PwmGen extends Dev {
  spec: ParamSpec = { freq: { def: 1e5, gt: 0 }, vramp_lo: { def: 0 }, vramp_hi: { def: 1 }, vhi: { def: 5 }, rout: { def: 10, gt: 0 }, tr: { def: 1e-8, min: 0 } };
  high = false;
  duty = 0;
  // pins: ctrl, out, gnd. Output: Norton (vhi or 0) through rout. mixed.rs PwmGen: the output goes high at the start of
  // each period (a breakpoint) when the duty is above 0, and low where the sawtooth phase reaches the duty (an event, located).
  edge = new Edge(0, 1e-8);
  setup() { this.edge.tr = Math.max(1e-12, this.p.tr); }
  stampA(context: Ctx) { stG(context, this.n[1], this.n[2], 1 / this.p.rout); }
  stampZ(context: Ctx) { const edgeValue = this.edge.value(context.t); if (edgeValue) stI(context, this.n[2], this.n[1], this.p.vhi * edgeValue / this.p.rout); }
  dutyOf(context: Ctx) {
    const parameters = this.p, rampSpan = parameters.vramp_hi - parameters.vramp_lo, inputVoltage = nv(context, this.n[0]) - nv(context, this.n[2]);
    if (Math.abs(rampSpan) < 1e-12) return inputVoltage > parameters.vramp_lo ? 1 : 0;
    return Math.max(0, Math.min(1, (inputVoltage - parameters.vramp_lo) / rampSpan));
  }
  phase(time: number) { const cycles = time * this.p.freq, phaseFraction = cycles - Math.floor(cycles); return phaseFraction > 1 - 1e-9 ? 0 : phaseFraction; }
  event(context: Ctx) { const phase = this.phase(context.t); return this.high && phase >= this.dutyOf(context) && phase > 1e-9; }
  nextBreakpoint(time: number) { const frequency = this.p.freq; let nextBreak = (Math.floor(time * frequency) + 1) / frequency; if (nextBreak <= time) nextBreak += 1 / frequency; return Math.min(nextBreak, this.edge.nextBreakpoint(time)); }
  accept(context: Ctx) { this.take(context, false); }
  dcAccept(context: Ctx) { this.take(context, true); }
  take(context: Ctx, dcMode: boolean) {
    const parameters = this.p;
    this.duty = this.dutyOf(context);
    const outputVoltage = nv(context, this.n[1]) - nv(context, this.n[2]);
    const outputCurrent = (parameters.vhi * this.edge.value(context.t) - outputVoltage) / parameters.rout;
    this.pinI = [0, -outputCurrent, outputCurrent];
    const phase = this.phase(context.t);
    const shouldBeHigh = phase < 1e-9 ? this.duty > 1e-9 : this.high && phase < this.duty;
    if (shouldBeHigh !== this.high) {
      this.high = shouldBeHigh; this.changed = true;
      if (dcMode) this.edge = new Edge(+shouldBeHigh, this.edge.tr); else this.edge.go(context.t, +shouldBeHigh);
    }
  }
  save() { return this.high; }
  restore(savedHigh: any) { this.high = !!savedHigh; this.edge = new Edge(+this.high, this.edge.tr); }
  snap() { return [this.save(), this.edge.clone()]; }
  unsnap(snapshot: any) { this.restore(snapshot[0]); this.edge = snapshot[1].clone(); }
  extra() { return { duty: this.duty, out_duty: this.duty }; }
}

/* ------------------------------------------------------------ programmable controller (Rhai subset) */
type OutCh = { mode: 'off' | 'pwm' | 'dout' | 'dac'; freq: number; duty: number; v: number; inv?: number };
class Ctrl extends Dev {
  spec: ParamSpec = {
    inputs: { def: 2, min: 0, max: 16 }, outputs: { def: 2, min: 0, max: 16 }, fs: { def: 1e5, gt: 0 }, bits: { def: 12, min: 1, max: 24 },
    vref: { def: 3.3, gt: 0 }, vhi: { def: 3.3 }, rout: { def: 50, gt: 0 }, tr: { def: 1e-8, min: 0 }, code: { def: '', str: true },
  };
  N = 2; M = 2;
  script: Script | null = null;
  state: Record<string, any> = {};
  outs: OutCh[] = [];
  nextSample = 0;
  lastCode: string | null = null;
  started = false;
  logs = 0;
  setup() {
    this.N = Math.round(this.p.inputs); this.M = Math.round(this.p.outputs);
    while (this.outs.length < this.M) this.outs.push({ mode: 'off', freq: 0, duty: 0, v: 0 });
    this.outs.length = this.M;
    // ctrl.rs OutCh: every output follows an Edge of rise time tr (smoothstep) to its new level, from where it is
    while (this.edges.length < this.M) this.edges.push(new Edge(0, Math.max(this.p.tr, 1e-12)));
    this.edges.length = this.M;
    for (const edge of this.edges) edge.tr = Math.max(this.p.tr, 1e-12);
    const sourceCode = String(this.p.code || '');
    if (sourceCode === this.lastCode) return;
    this.lastCode = sourceCode;
    this.loadDiags = [];
    this.script = null; this.started = false; this.state = {}; this.nextSample = 0;
    try {
      this.script = new Script(sourceCode, { builtins: this.builtins(), budget: 100000 });
      if (!this.script.has('step')) this.loadDiags.push({ code: 'E_SCRIPT', message: `${this.id}: the code has no fn step(s, t, ain).`, fix: 'Add fn step(s, t, ain) { ... } that sets the outputs.' });
    } catch (error) {
      const scriptError = error as ScriptError;
      this.loadDiags.push({ code: 'E_SCRIPT', message: `${this.id} line ${scriptError.line} col ${scriptError.col}: ${scriptError.message}`, fix: `Fix the code of ${this.id} in the inspector (Code tab).` });
    }
  }
  builtins(): Record<string, (...args: any[]) => any> {
    const channel = (channelKey: any) => {
      const channelIndex = Math.round(Number(channelKey));
      if (!(channelIndex >= 0 && channelIndex < this.M)) throw new Error(`output channel ${channelKey} does not exist (outputs = ${this.M})`);
      return this.outs[channelIndex];
    };
    const numberValue = (value: any) => { if (typeof value !== 'number') throw new Error(`expected a number, got ${typeof value === 'boolean' ? 'bool' : typeof value}`); return value; };
    const unsupported = (functionName: string) => () => { throw new Error(`'${functionName}' is not supported by the JS live engine. It runs on the WASM engine`); };
    const say = (message: any) => { if (this.logs++ < 50) console.info(`[${this.id}] ${message}`); };
    return {
      pwm: (channelKey, frequency, duty) => { const output = channel(channelKey); output.mode = 'pwm'; output.freq = numberValue(frequency); output.duty = Math.max(0, Math.min(1, numberValue(duty))); output.inv = 0; },
      timer_pwm: (channelKey, frequency, duty, options) => {
        const output = channel(channelKey); output.mode = 'pwm'; output.freq = numberValue(frequency); output.duty = Math.max(0, Math.min(1, numberValue(duty))); output.inv = 0;
        if (options && typeof options.complementary === 'number') { const complementary = channel(options.complementary); complementary.mode = 'pwm'; complementary.freq = output.freq; complementary.duty = output.duty; complementary.inv = 1; }
      },
      dout: (channelKey, digitalHigh) => { const output = channel(channelKey); output.mode = 'dout'; output.v = digitalHigh ? 1 : 0; },
      dac: (channelKey, analogVoltage) => { const output = channel(channelKey); output.mode = 'dac'; output.v = numberValue(analogVoltage); },
      clamp: (value, lower, upper) => Math.max(numberValue(lower), Math.min(numberValue(upper), numberValue(value))),
      min: (left, right) => Math.min(numberValue(left), numberValue(right)), max: (left, right) => Math.max(numberValue(left), numberValue(right)), abs: value => Math.abs(numberValue(value)),
      sqrt: value => Math.sqrt(numberValue(value)), exp: value => Math.exp(numberValue(value)), ln: value => Math.log(numberValue(value)), log10: value => Math.log10(numberValue(value)),
      sin: value => Math.sin(numberValue(value)), cos: value => Math.cos(numberValue(value)), tan: value => Math.tan(numberValue(value)),
      atan: (y, x) => (x === undefined ? Math.atan(numberValue(y)) : Math.atan2(numberValue(y), numberValue(x))),
      floor: value => Math.floor(numberValue(value)), ceil: value => Math.ceil(numberValue(value)), round: value => Math.round(numberValue(value)), sign: value => Math.sign(numberValue(value)),
      to_float: value => Number(value), to_int: value => Math.trunc(Number(value)), pi: () => Math.PI, range: (rangeStart, rangeEnd) => ({ __range: true, a: rangeStart, b: rangeEnd }),
      log: say, print: say,
      adc_config: unsupported('adc_config'), comp_config: unsupported('comp_config'), timer_every: unsupported('timer_every'),
    };
  }
  outV(outputChannel: OutCh, time: number): number {
    const highVoltage = this.p.vhi;
    if (outputChannel.mode === 'pwm') { const outputHigh = outputChannel.freq > 0 && ((time * outputChannel.freq) % 1) < outputChannel.duty; return (outputChannel.inv ? !outputHigh : outputHigh) ? highVoltage : 0; }
    if (outputChannel.mode === 'dout') return outputChannel.v ? highVoltage : 0;
    if (outputChannel.mode === 'dac') return Math.max(0, Math.min(highVoltage, outputChannel.v));
    return 0;
  }
  gndNode() { return this.n[this.N + this.M]; }
  stampA(context: Ctx) {
    const groundNode = this.gndNode();
    for (let inputIndex = 0; inputIndex < this.N; inputIndex++) stG(context, this.n[inputIndex], groundNode, 1e-6);
    for (let outputIndex = 0; outputIndex < this.M; outputIndex++) stG(context, this.n[this.N + outputIndex], groundNode, 1 / this.p.rout);
  }
  /** the output edges (ctrl.rs OutCh edge): the level the script or the PWM asks for, reached over tr. Before, an output
   *  jumped to its level at once (a tracking ADC's bits stepped where WASM's took 10 ns, and the steps after differed). */
  edges: Edge[] = [];
  stampZ(context: Ctx) {
    const groundNode = this.gndNode();
    for (let outputIndex = 0; outputIndex < this.M; outputIndex++) { const edgeValue = this.edges[outputIndex].value(context.t); if (edgeValue) stI(context, groundNode, this.n[this.N + outputIndex], edgeValue / this.p.rout); }
  }
  run(functionName: string, scriptArgs: any[], time: number): boolean {
    if (!this.script || this.fatal) return false;
    try { this.script.call(functionName, scriptArgs); return true; } catch (error) {
      const scriptError = error instanceof ScriptError ? error : new ScriptError(String(error), 0, 0);
      const formattedTime = time >= 1e-3 ? (time * 1e3).toPrecision(3) + ' ms' : (time * 1e6).toPrecision(3) + ' µs';
      this.fatal = /^exceeded/.test(scriptError.message)
        ? { code: 'E_SCRIPT', message: `${this.id}: ${functionName}() ${scriptError.message} at t = ${formattedTime}.`, fix: 'Remove the endless loop or do less work per step.' }
        : { code: 'E_SCRIPT', message: `${this.id} line ${scriptError.line} col ${scriptError.col}: ${scriptError.message} (in ${functionName}() at t = ${formattedTime}).`, fix: `Fix the code of ${this.id}.` };
      return false;
    }
  }
  accept(context: Ctx) {
    const groundNode = this.gndNode(), groundVoltage = nv(context, groundNode);
    const pinCurrents = this.n.map(() => 0);
    let groundCurrent = 0;
    for (let inputIndex = 0; inputIndex < this.N; inputIndex++) { const inputCurrent = (nv(context, this.n[inputIndex]) - groundVoltage) * 1e-6; pinCurrents[inputIndex] = inputCurrent; groundCurrent -= inputCurrent; }
    for (let outputIndex = 0; outputIndex < this.M; outputIndex++) {
      const outputCurrent = -(this.edges[outputIndex].value(context.t) - (nv(context, this.n[this.N + outputIndex]) - groundVoltage)) / this.p.rout;
      pinCurrents[this.N + outputIndex] = outputCurrent; groundCurrent -= outputCurrent;
    }
    pinCurrents[this.N + this.M] = groundCurrent;
    this.pinI = pinCurrents;
    // the output levels at this point: a change restarts the integration (ctrl.rs accept returns changed)
    const outputLevels = this.outs.map(output => this.outV(output, context.t));
    if (outputLevels.some((level, outputIndex) => level !== this.lastLvl[outputIndex])) { this.changed = this.lastLvl.length > 0; this.lastLvl = outputLevels; }
    this.levels(context);
    if (!this.script) return;
    const beforeOutputs = JSON.stringify(this.outs);
    if (!this.started) { this.started = true; if (this.script.has('init')) this.run('init', [this.state], context.t); }
    const samplePeriod = 1 / this.p.fs;
    let sampleGuard = 0;
    while (context.t + 1e-15 >= this.nextSample && sampleGuard++ < 1000 && !this.fatal) {
      const adcCounts = Math.pow(2, Math.round(this.p.bits)) - 1;
      const analogInputs: number[] = [];
      for (let inputIndex = 0; inputIndex < this.N; inputIndex++) {
        const inputVoltage = Math.max(0, Math.min(this.p.vref, nv(context, this.n[inputIndex]) - groundVoltage));
        analogInputs.push(Math.round((inputVoltage / this.p.vref) * adcCounts) / adcCounts * this.p.vref);
      }
      this.run('step', [this.state, this.nextSample, analogInputs], context.t);
      this.nextSample += samplePeriod;
    }
    if (sampleGuard >= 1000) this.nextSample = context.t + samplePeriod;
    if (JSON.stringify(this.outs) !== beforeOutputs) { this.changed = true; this.lastLvl = this.outs.map(output => this.outV(output, context.t)); }
    this.levels(context);
  }
  /** ctrl.rs set_level: an output whose level changed starts its edge there (at the DC point it is there at once) */
  levels(context: Ctx) {
    for (let outputIndex = 0; outputIndex < this.M; outputIndex++) {
      const targetLevel = this.outV(this.outs[outputIndex], context.t), edge = this.edges[outputIndex];
      if (edge.target === targetLevel) continue;
      if (context.dc) this.edges[outputIndex] = new Edge(targetLevel, edge.tr); else edge.go(context.t, targetLevel);
    }
  }
  lastLvl: number[] = [];
  /** ctrl.rs next_breakpoint: the next sample, and the edges of the PWM outputs (this engine's PWM runs from t = 0) */
  nextBreakpoint(time: number) {
    const samplePeriod = 1 / this.p.fs;
    let nextBreak = this.nextSample > time ? this.nextSample : this.nextSample + samplePeriod;
    for (const edge of this.edges) { const edgeBreak = edge.nextBreakpoint(time); if (edgeBreak > time && edgeBreak < nextBreak) nextBreak = edgeBreak; }
    for (const output of this.outs) {
      if (output.mode !== 'pwm' || !(output.freq > 0) || output.duty <= 0 || output.duty >= 1) continue;
      const pwmPeriod = 1 / output.freq, currentCycle = Math.floor(time * output.freq);
      for (const pwmBreak of [currentCycle * pwmPeriod + output.duty * pwmPeriod, (currentCycle + 1) * pwmPeriod, (currentCycle + 1) * pwmPeriod + output.duty * pwmPeriod]) if (pwmBreak > time && pwmBreak < nextBreak) nextBreak = pwmBreak;
    }
    return nextBreak;
  }
  save() { return { state: this.state, outs: this.outs, nextSample: this.nextSample, started: this.started, code: this.lastCode, edges: this.edges.map(edge => edge.clone()), lastLvl: this.lastLvl.slice() }; }
  restore(savedState: any) {
    if (savedState && savedState.code === this.lastCode) {
      this.state = savedState.state; this.outs = savedState.outs.slice(0, this.M); this.nextSample = savedState.nextSample; this.started = savedState.started;
      if (Array.isArray(savedState.edges) && savedState.edges.length === this.M) this.edges = savedState.edges.map((edge: Edge) => edge.clone());
      if (Array.isArray(savedState.lastLvl)) this.lastLvl = savedState.lastLvl.slice();
    }
  }
  extra() {
    const dutyExtras: Record<string, number> = {};
    this.outs.forEach((output, outputIndex) => { if (output.mode === 'pwm') dutyExtras[`out${outputIndex}_duty`] = output.inv ? 1 - output.duty : output.duty; });
    return dutyExtras;
  }
}

/* ------------------------------------------------------------ digital (behavioural, step-lagged) */
class Logic extends Dev {
  // datasheet extras (logic.rs): output levels voh / vol and input thresholds vil / vih with hysteresis, the rising and
  // falling delays tplh / tphl (tpd). Each output follows an edge that starts half its delay after the located input
  // crossing and takes the delay to go across (logic.rs accept, go_delayed). The input capacitance is not in this engine.
  spec: ParamSpec = { vdd: { def: 5, gt: 0 }, tpd: { def: 1e-8, min: 0 }, tplh: { def: undefined, min: 0 }, tphl: { def: undefined, min: 0 }, voh: { def: undefined }, vol: { def: undefined }, vil: { def: undefined }, vih: { def: undefined } };
  inb: boolean[] = [];
  level(isHigh: boolean): number { return isHigh ? this.p.voh ?? this.p.vdd : this.p.vol ?? 0; }
  /** logic.rs level: the output's source voltage for an edge value 0..1 */
  levelE(edgeValue: number): number { const lowLevel = this.p.vol ?? 0, highLevel = this.p.voh ?? this.p.vdd; return this.p.voh == null && this.p.vol == null ? this.p.vdd * edgeValue : lowLevel + (highLevel - lowLevel) * edgeValue; }
  edges: Edge[] = [];
  tdir(rising: boolean) { const typicalDelay = Math.max(1e-11, this.p.tpd); return Math.max(1e-11, (rising ? this.p.tplh : this.p.tphl) ?? typicalDelay); }
  nextBreakpoint(time: number) { let nextBreak = Infinity; for (const edge of this.edges) nextBreak = Math.min(nextBreak, edge.nextBreakpoint(time)); return nextBreak; }
  /** logic.rs crossing: the time the input that changed the outputs crossed the mid level in this step, linear between
   *  the step's two points (the clock on a rising edge, else the last input to cross); the step's end when none did */
  crossing(context: Ctx, rising: boolean): number {
    if (!context.xp || context.tp === undefined) return context.t;
    const thresholdVoltage = this.p.vil != null || this.p.vih != null ? 0.5 * ((this.p.vil ?? this.p.vdd / 2) + (this.p.vih ?? this.p.vdd / 2)) : 0.5 * this.p.vdd;
    const crossingAt = (inputIndex: number) => {
      const node = this.n[inputIndex]; if (!(node > 0)) return null;
      const previousVoltage = context.xp![node - 1], currentVoltage = context.x[node - 1];
      if ((previousVoltage > thresholdVoltage) === (currentVoltage > thresholdVoltage) || previousVoltage === currentVoltage) return null;
      return context.tp! + (context.t - context.tp!) * Math.min(1, Math.max(0, (thresholdVoltage - previousVoltage) / (currentVoltage - previousVoltage)));
    };
    const partType = this.part.type;
    let crossingTime: number | null = null;
    if (rising) crossingTime = crossingAt(partType === 'dff' || partType === 'jkff' || partType === 'tff' ? 1 : 0);
    else { const inputCount = this.n.length - this.outPins.length; for (let inputIndex = 0; inputIndex < inputCount; inputIndex++) { const inputCrossing = crossingAt(inputIndex); if (inputCrossing !== null && (crossingTime === null || inputCrossing > crossingTime)) crossingTime = inputCrossing; } }
    return Math.min(crossingTime ?? context.t, context.t);
  }
  perStep = true;
  out: boolean[] = [];
  outPins: number[] = [];
  state = 0;
  lastClk = false;
  rout = 50;
  setup() {
    const partType = this.part.type;
    this.outPins = partType === 'dff' || partType === 'dlatch' || partType === 'srlatch' ? [2, 3] : partType === 'jkff' ? [5, 6] : partType === 'tff' ? [4, 5] : partType === 'counter4' ? [1, 2, 3, 4] : [this.n.length - 1];
    if (this.out.length !== this.outPins.length) this.out = this.outPins.map(() => false);
    if (this.outPins.length === 2) this.out[1] = !this.out[0];
    if (this.edges.length !== this.outPins.length) this.edges = this.out.map(outputHigh => new Edge(+outputHigh, this.tdir(outputHigh)));
  }
  stampA(context: Ctx) { for (const outputPin of this.outPins) stG(context, this.n[outputPin], 0, 1 / this.rout); }
  stampZ(context: Ctx) { this.outPins.forEach((outputPin, outputIndex) => { const sourceVoltage = this.levelE(this.edges[outputIndex].value(context.t)); if (sourceVoltage) stI(context, 0, this.n[outputPin], sourceVoltage / this.rout); }); }
  /** The outputs, stored bit and clock level the solution in c.x gives (no side effects): accept() takes them, event()
   *  compares them as logic.rs Logic::event does (a clocked part: the rising clock edge; a JK / T flip-flop also an
   *  asynchronous set or reset that changes the outputs; any other part: outputs that change). */
  want(context: Ctx): { next: boolean[]; state: number; lastClk: boolean; rise: boolean } {
    const hasThresholds = this.p.vil != null || this.p.vih != null;
    const inputHigh = (inputIndex: number) => {
      const inputVoltage = nv(context, this.n[inputIndex]);
      if (!hasThresholds) return inputVoltage > this.p.vdd / 2;
      const lowThreshold = this.p.vil ?? this.p.vdd / 2, highThreshold = this.p.vih ?? this.p.vdd / 2;
      return inputVoltage > Math.max(lowThreshold, highThreshold) ? true : inputVoltage < Math.min(lowThreshold, highThreshold) ? false : !!this.inb[inputIndex];
    };
    const partType = this.part.type;
    let nextOutputs: boolean[] = this.out.slice(), nextState = this.state, nextClock = this.lastClk, risingClock = false;
    switch (partType) {
      case 'not': nextOutputs = [!inputHigh(0)]; break;
      case 'and': nextOutputs = [inputHigh(0) && inputHigh(1)]; break;
      case 'or': nextOutputs = [inputHigh(0) || inputHigh(1)]; break;
      case 'nand': nextOutputs = [!(inputHigh(0) && inputHigh(1))]; break;
      case 'nor': nextOutputs = [!(inputHigh(0) || inputHigh(1))]; break;
      case 'xor': nextOutputs = [inputHigh(0) !== inputHigh(1)]; break;
      case 'dff': { const clockHigh = inputHigh(1); risingClock = clockHigh && !this.lastClk; if (risingClock) nextOutputs = [inputHigh(0), !inputHigh(0)]; nextClock = clockHigh; break; }
      // sequential parts (logic.rs): state = stored bit; set / reset asynchronous, active high
      case 'jkff': case 'tff': {
        const isJk = partType === 'jkff', setHigh = inputHigh(isJk ? 3 : 2), resetHigh = inputHigh(isJk ? 4 : 3), clockHigh = inputHigh(1);
        risingClock = clockHigh && !this.lastClk;
        let storedBit = !!this.state;
        if (setHigh !== resetHigh) storedBit = setHigh;
        else if (!setHigh && risingClock) storedBit = isJk ? (inputHigh(0) && inputHigh(2) ? !storedBit : inputHigh(0) ? true : inputHigh(2) ? false : storedBit) : (inputHigh(0) ? !storedBit : storedBit);
        nextState = +storedBit; nextClock = clockHigh;
        nextOutputs = setHigh && resetHigh ? [true, true] : [storedBit, !storedBit];
        break;
      }
      case 'dlatch': { const storedBit = inputHigh(1) ? inputHigh(0) : !!this.state; nextState = +storedBit; nextOutputs = [storedBit, !storedBit]; break; }
      case 'srlatch': {
        const setHigh = inputHigh(0), resetHigh = inputHigh(1);
        if (setHigh && resetHigh) { nextState = 0; nextOutputs = [false, false]; break; }
        const storedBit = setHigh ? true : resetHigh ? false : !!this.state; nextState = +storedBit; nextOutputs = [storedBit, !storedBit];
        break;
      }
      case 'counter4': {
        const clockHigh = inputHigh(0);
        risingClock = clockHigh && !this.lastClk;
        if (risingClock) nextState = (this.state + 1) & 15;
        nextClock = clockHigh;
        nextOutputs = [0, 1, 2, 3].map(bitIndex => !!(nextState & (1 << bitIndex)));
        break;
      }
    }
    return { next: nextOutputs, state: nextState, lastClk: nextClock, rise: risingClock };
  }
  dcAccept(context: Ctx) {
    const partType = this.part.type;
    // logic.rs accept with dc: the clock level is taken, no edge acted on (rising needs !a.dc)
    if (partType === 'dff' || partType === 'jkff' || partType === 'tff' || partType === 'counter4') { this.lastClk = true; const result = this.want(context); this.lastClk = result.lastClk; }
    this.accept(context);
  }
  event(context: Ctx) {
    const partType = this.part.type, result = this.want(context);
    const outputsChanged = () => result.next.some((outputHigh, outputIndex) => outputHigh !== this.out[outputIndex]);
    if (partType === 'jkff' || partType === 'tff') return result.rise || outputsChanged();
    if (partType === 'dff' || partType === 'counter4') return result.rise;
    return outputsChanged();
  }
  accept(context: Ctx) {
    const hasThresholds = this.p.vil != null || this.p.vih != null;
    const result = this.want(context);
    this.state = result.state; this.lastClk = result.lastClk;
    this.pinI = this.n.map(() => 0);
    this.outPins.forEach((outputPin, outputIndex) => { this.pinI[outputPin] = -(this.levelE(this.edges[outputIndex].value(context.t)) - nv(context, this.n[outputPin])) / this.rout; });
    let crossingTime: number | null = null;
    result.next.forEach((outputHigh, outputIndex) => {
      if (outputHigh === this.out[outputIndex]) return;
      const propagationDelay = this.tdir(outputHigh);
      if (context.dc) { this.edges[outputIndex] = new Edge(+outputHigh, propagationDelay); return; }
      crossingTime ??= this.crossing(context, result.rise);
      this.edges[outputIndex].goDelayed(context.t, Math.max(0, crossingTime + 0.5 * propagationDelay - context.t), +outputHigh);
      this.edges[outputIndex].tr = propagationDelay;
    });
    if (hasThresholds) {
      const lowThreshold = this.p.vil ?? this.p.vdd / 2, highThreshold = this.p.vih ?? this.p.vdd / 2;
      this.inb = this.n.map((node, inputIndex) => { const inputVoltage = nv(context, node); return inputVoltage > Math.max(lowThreshold, highThreshold) ? true : inputVoltage < Math.min(lowThreshold, highThreshold) ? false : !!this.inb[inputIndex]; });
    }
    if (result.next.some((outputHigh, outputIndex) => outputHigh !== this.out[outputIndex])) this.changed = true;
    this.out = result.next; // output conductances are constant; only the rhs changes
  }
  save() { return { out: this.out, state: this.state, lastClk: this.lastClk }; }
  restore(savedState: any) { if (savedState && Array.isArray(savedState.out) && savedState.out.length === this.out.length) { this.out = savedState.out; this.state = savedState.state; this.lastClk = savedState.lastClk; this.edges = this.out.map(outputHigh => new Edge(+outputHigh, this.tdir(outputHigh))); } }
  snap() { return [this.save(), this.edges.map(edge => edge.clone()), this.inb.slice()]; }
  unsnap(snapshot: any) { this.restore(snapshot[0]); this.edges = snapshot[1].map((edge: Edge) => edge.clone()); this.inb = snapshot[2].slice(); }
}

/* ------------------------------------------------------------ transformers with windings (xfmr_wdg.rs, analog.rs XfmrMulti) */
/** a flux (or charge) state: q at the last accepted point and its derivative there; dq/dt = k q + hist (trapezoidal or
 *  backward Euler, the engine's rule for this step) */
class JFlux {
  /** q2: the state one accepted point before q (Gear-2); flux: a flux (else a charge: the JFET's gate charges) */
  q = 0; v = 0; q2 = 0;
  constructor(public flux = true) {}
  k(ctx: Ctx) { return ag0(ctx); }
  hist(ctx: Ctx) { return qhist(ctx, this.q, this.q2, this.v); }
  accept(ctx: Ctx, charge: number) { this.v = ag0(ctx) * charge + qhist(ctx, this.q, this.q2, this.v); this.q2 = this.q; this.q = charge; }
  /** what accept(c, q) would store, recorded as an integration state */
  rec(ctx: Ctx, lteRecord: LteRec, charge: number) { recState(ctx, lteRecord, ctx.dc ? this.q : charge, ag0(ctx) * charge + qhist(ctx, this.q, this.q2, this.v), this.flux); }
}
const jnum = (rawValue: any): number | undefined => (typeof rawValue === 'number' ? rawValue : typeof rawValue === 'boolean' ? +rawValue : typeof rawValue === 'string' && rawValue.trim() !== '' && isFinite(Number(rawValue)) ? Number(rawValue) : undefined);
const jbool = (rawValue: any) => (typeof rawValue === 'boolean' ? rawValue : typeof rawValue === 'number' ? rawValue !== 0 : typeof rawValue === 'string' ? ['1', 'true', 'yes'].includes(rawValue.trim().toLowerCase()) : false);
type XSec = { a: number; b: number; ratio: number; r: number; l: number; rs: number; ls: number };
/** xfmr_wdg.rs Model::from_part: sections of every winding, the core (lp / al / geom), saturation, core loss, eddy and
 *  skin branches and the winding capacitances. Errors in the same words. */
function xfmrModel(params: Record<string, any>): { err: string[]; m?: any } {
  const errors: string[] = [];
  let windingDefs: any[];
  const windingValue = params.windings;
  if (windingValue === undefined || windingValue === null) windingDefs = [{ name: 'Pri', pins: ['P1', 'P2'], turns: [20] }, { name: 'Sec', pins: ['S1', 'S2'], turns: [20] }];
  else if (!Array.isArray(windingValue)) return { err: ['windings must be a list of winding objects'] };
  else if (!windingValue.length) return { err: ['windings is empty: a transformer needs at least one winding'] };
  else windingDefs = windingValue;
  const num = (key: string, defaultValue: number) => { const parsed = jnum(params[key]); return parsed === undefined ? defaultValue : parsed; };
  const windings = windingDefs.map((windingDef: any, windingIndex: number) => {
    const name = typeof windingDef?.name === 'string' && windingDef.name.trim() ? windingDef.name.trim() : `W${windingIndex + 1}`;
    const turns: number[] = Array.isArray(windingDef?.turns) ? windingDef.turns.map((turnValue: any) => jnum(turnValue) ?? NaN) : [];
    const pins: string[] = Array.isArray(windingDef?.pins) ? windingDef.pins.map((pinValue: any) => String(pinValue ?? '').trim()) : [];
    if (!turns.length) errors.push(`winding ${name} has no sections: give turns, e.g. [20] (one number per section between taps)`);
    const invalidTurnIndex = turns.findIndex(turnsInSection => !(isFinite(turnsInSection) && turnsInSection > 0));
    if (invalidTurnIndex >= 0) errors.push(`winding ${name}: section ${invalidTurnIndex + 1} has turns ${windingDef.turns[invalidTurnIndex]} but needs a number above 0`);
    if (pins.length !== turns.length + 1) errors.push(`winding ${name} has ${turns.length} sections so it needs ${turns.length + 1} pins, but lists ${pins.length}`);
    const optionalNumber = (key: string) => jnum(windingDef?.[key]);
    return { name, pins, turns, rev: turns.map((_sectionTurns, sectionIndex) => jbool(Array.isArray(windingDef?.rev) ? windingDef.rev[sectionIndex] : false)), flip: jbool(windingDef?.flip), r: optionalNumber('r'), awg: optionalNumber('awg'), dwire: optionalNumber('dwire'), mlt: optionalNumber('mlt'),
      par: (optionalNumber('par') ?? 1) >= 1 ? optionalNumber('par') ?? 1 : 1, llk: optionalNumber('llk'), cw: Math.max(0, optionalNumber('cw') ?? 0), cint: Math.max(0, optionalNumber('cint') ?? 0) };
  });
  if (errors.length) return { err: errors };
  const referenceTurns = windings[0].turns.reduce((total: number, turnsInSection: number) => total + turnsInSection, 0);
  const coreType = String(params.core ?? '').trim().toLowerCase();
  const coupling = num('k', 0.999), primaryInductance = num('lp', 1e-3);
  const effectiveArea = num('ae', 0), effectivePathLength = num('le', 0), relativePermeability = num('mur', 0), airGap = num('lg', 0), fringingFactor = num('fringe', 1);
  let magnetizingInductance: number;
  if (coreType === 'al') { const inductanceFactor = num('al', 0); if (!(inductanceFactor > 0)) errors.push('core = al needs the inductance factor al (H per turn squared, e.g. 1u for 1000 nH)'); magnetizingInductance = inductanceFactor * referenceTurns * referenceTurns; }
  else if (coreType === 'geom') {
    if (!(effectiveArea > 0 && effectivePathLength > 0 && relativePermeability > 0)) errors.push('core = geom needs ae (m^2), le (m) and mur');
    const vacuumPermeability = 4e-7 * Math.PI, reluctance = Math.max(effectivePathLength, 1e-30) / (vacuumPermeability * Math.max(relativePermeability, 1e-30) * Math.max(effectiveArea, 1e-30)) + airGap / (vacuumPermeability * Math.max(effectiveArea, 1e-30) * Math.max(fringingFactor, 1e-3));
    magnetizingInductance = referenceTurns * referenceTurns / reluctance;
  } else magnetizingInductance = windings[0].llk !== undefined ? primaryInductance - windings[0].llk : coupling * primaryInductance;
  if (!(isFinite(magnetizingInductance) && magnetizingInductance > 0)) errors.push(`the magnetising inductance of winding ${windings[0].name} comes out as ${magnetizingInductance.toExponential()} H: the leakage must be below Lp`);
  const temperature = num('temp', 20), skinResistance = num('rsk', 0), skinFrequency = num('fsk', 0), eddyResistance = num('rce', 0), eddyFrequency = num('fce', 0);
  if (skinResistance > 0 && !(skinFrequency > 0)) errors.push('rsk (the rise of the winding resistance at high frequency) needs fsk, the frequency (Hz) where it sets in');
  if (eddyResistance > 0 && !(eddyFrequency > 0)) errors.push('rce (the eddy-current loss resistance) needs fce, the frequency (Hz) above which that loss stops growing');
  if (errors.length) return { err: errors };
  const sections: XSec[] = [], capacitances: [number, number, number][] = [], windingLayouts: { first: number; n: number; cw: number; cint: number }[] = [];
  let firstPin = 0;
  for (const winding of windings) {
    const windingTurns = winding.turns.reduce((total: number, turnsInSection: number) => total + turnsInSection, 0), referredMagnetizingInductance = magnetizingInductance * (windingTurns / referenceTurns) * (windingTurns / referenceTurns);
    const leakageInductance = winding.llk ?? referredMagnetizingInductance * (1 - coupling) / coupling;
    const wireDiameter = winding.awg !== undefined ? 0.127e-3 * Math.pow(92, (36 - winding.awg) / 39) : winding.dwire !== undefined ? winding.dwire * 1e-3 : undefined;
    const windingResistance = winding.r !== undefined ? winding.r : wireDiameter !== undefined && winding.mlt !== undefined ? 1.724e-8 * (1 + 0.00393 * (temperature - 20)) * windingTurns * winding.mlt / (Math.PI * wireDiameter * wireDiameter / 4 * Math.max(1, winding.par)) : 0;
    const sectionResistance = Math.max(windingResistance, 1e-6);
    winding.turns.forEach((sectionTurns: number, sectionIndex: number) => {
      const polarity = (winding.flip ? -1 : 1) * (winding.rev[sectionIndex] ? -1 : 1), resistance = sectionResistance * sectionTurns / windingTurns, skinBranchResistance = resistance * skinResistance;
      sections.push({ a: firstPin + sectionIndex, b: firstPin + sectionIndex + 1, ratio: polarity * sectionTurns / referenceTurns, r: resistance, l: leakageInductance * sectionTurns / windingTurns, rs: skinBranchResistance, ls: skinBranchResistance > 0 ? skinBranchResistance / (2 * Math.PI * skinFrequency) : 0 });
    });
    windingLayouts.push({ first: firstPin, n: winding.pins.length, cw: winding.cw, cint: winding.cint });
    firstPin += winding.pins.length;
  }
  const saturationFluxDensity = num('bsat', 0), saturationEnabled = num('sat', 1) !== 0 && saturationFluxDensity > 0 && effectiveArea > 0;
  let saturationFluxLinkage = 0, saturatedInductance = 0, saturationCurrent = 0;
  if (saturationEnabled) { saturationFluxLinkage = referenceTurns * saturationFluxDensity * effectiveArea; saturatedInductance = Math.min(0.9, Math.max(1e-4, num('lsat', 0.02))) * magnetizingInductance; saturationCurrent = saturationFluxLinkage / (magnetizingInductance - saturatedInductance); }
  const kneeExponent = Math.min(40, Math.max(1, num('knee', 4)));
  let coreLossResistance = 0;
  if (params.rc !== undefined) coreLossResistance = num('rc', 0);
  else if (params.pv !== undefined && effectiveArea > 0 && effectivePathLength > 0 && params.pv_f !== undefined && params.pv_b !== undefined) { const coreVoltage = 2 * Math.PI * num('pv_f', 0) * referenceTurns * effectiveArea * num('pv_b', 0) / Math.SQRT2; coreLossResistance = coreVoltage * coreVoltage / (num('pv', 0) * effectiveArea * effectivePathLength); }
  const coreConductance = coreLossResistance > 0 && isFinite(coreLossResistance) ? 1 / coreLossResistance : 0;
  windingLayouts.forEach((layout, windingIndex) => {
    const first = layout.first, last = layout.first + layout.n - 1;
    if (layout.cw > 0) capacitances.push([first, last, layout.cw]);
    if (windingIndex > 0 && layout.cint > 0) { capacitances.push([first, windingLayouts[0].first, layout.cint / 2]); capacitances.push([last, windingLayouts[0].first + windingLayouts[0].n - 1, layout.cint / 2]); }
  });
  const [eddyBranchResistance, eddyBranchInductance] = eddyResistance > 0 ? [eddyResistance, eddyResistance / (2 * Math.PI * eddyFrequency)] : [0, 0];
  return { err: errors, m: { secs: sections, npins: firstPin, lm: magnetizingInductance, lSat: saturatedInductance, lamC: saturationFluxLinkage, i0: saturationCurrent, knee: kneeExponent, gCore: coreConductance, caps: capacitances, re: eddyBranchResistance, le: eddyBranchInductance } };
}
class XfmrWdg extends Dev {
  spec: ParamSpec = {};
  // xfmr_wdg.rs: every section is a branch V(a) - V(b) = ratio vm + (r + L d/dt) i (+ the skin branch rs || ls), the core
  // the pair vm (internal node) and im (branch): im + vm / Rc (+ eddy) - sum ratio_k i_k = 0 and vm = d lambda(im) / dt,
  // lambda linear (Lm im) or saturating (L_sat im + lam_c x / (1 + |x|^knee)^(1/knee), x = im / i0). No inductance matrix.
  nl = true; iter = true;
  m: any = null; nSk = 0;
  st: JFlux[] = []; sk: JFlux[] = []; core = new JFlux(); ed = new JFlux(); cst: JCapState[] = [];
  skIdx: number[] = [];
  lim = 0;
  setup() {
    const modelResult = xfmrModel(this.part.p ?? {});
    if (modelResult.err.length) { this.m = null; this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} ${modelResult.err.join(', ')}.`, fix: `Fix the windings or the core settings of ${this.id}.` }]; return; }
    const model = modelResult.m;
    if (model.npins !== this.n.length) { this.m = null; this.loadDiags = [{ code: 'E_MODEL', message: `${this.id} has ${this.n.length} pins but its windings define ${model.npins}.`, fix: `Change the windings of ${this.id} back, or re-place it from the library.` }]; return; }
    this.loadDiags = [];
    const sameSectionCount = this.m && this.m.secs.length === model.secs.length;
    this.m = model;
    this.nInternal = 1;
    this.skIdx = []; let skinBranchCount = 0;
    for (const section of model.secs) this.skIdx.push(section.rs > 0 ? skinBranchCount++ : -1);
    this.nSk = skinBranchCount;
    this.nBranch = 1 + model.secs.length + skinBranchCount + (model.re > 0 ? 1 : 0);
    if (!sameSectionCount) { this.st = model.secs.map(() => new JFlux()); this.sk = Array.from({ length: skinBranchCount }, () => new JFlux()); this.cst = model.caps.map(() => new JCapState()); }
  }
  get vm() { return this.internal[0]; }
  lambda(magnetizingCurrent: number): [number, number] {
    const model = this.m;
    if (model.lamC === 0) return [model.lm * magnetizingCurrent, model.lm];
    const normalizedCurrent = magnetizingCurrent / model.i0, kneeExponent = model.knee, q = 1 + Math.pow(Math.abs(normalizedCurrent), kneeExponent);
    const q1n = Math.pow(q, 1 / kneeExponent), dh = Math.pow(q, -(kneeExponent + 1) / kneeExponent);
    return [model.lSat * magnetizingCurrent + model.lamC * normalizedCurrent / q1n, model.lSat + (model.lm - model.lSat) * dh];
  }
  stampNL(ctx: Ctx) {
    const model = this.m;
    if (!model) return;
    const coreVoltageRow = this.vm - 1, coreCurrentRow = this.br;
    model.secs.forEach((section: XSec, sectionIndex: number) => {
      const branchRow = this.br + 1 + sectionIndex, firstNodeRow = this.n[section.a] - 1, secondNodeRow = this.n[section.b] - 1;
      at(ctx, firstNodeRow, branchRow, 1); at(ctx, secondNodeRow, branchRow, -1); at(ctx, branchRow, firstNodeRow, 1); at(ctx, branchRow, secondNodeRow, -1);
      at(ctx, branchRow, coreVoltageRow, -section.ratio); at(ctx, coreCurrentRow, branchRow, -section.ratio);
      if (section.l > 0) { const fluxState = this.st[sectionIndex], integrationGain = fluxState.k(ctx); at(ctx, branchRow, branchRow, -(section.r + integrationGain * section.l)); ctx.z[branchRow] += fluxState.hist(ctx); }
      else at(ctx, branchRow, branchRow, -section.r);
      const skinIndex = this.skIdx[sectionIndex];
      if (skinIndex >= 0) {
        // (rs || ls) in series: v = rs (i - iL), ls diL/dt = v
        const skinBranchRow = this.br + 1 + model.secs.length + skinIndex, skinFluxState = this.sk[skinIndex], integrationGain = skinFluxState.k(ctx);
        at(ctx, branchRow, branchRow, -section.rs); at(ctx, branchRow, skinBranchRow, section.rs); at(ctx, skinBranchRow, branchRow, section.rs);
        at(ctx, skinBranchRow, skinBranchRow, -(section.rs + integrationGain * section.ls)); ctx.z[skinBranchRow] += skinFluxState.hist(ctx);
      }
    });
    if (model.re > 0) {
      const eddyBranchRow = this.br + 1 + model.secs.length + this.nSk, integrationGain = this.ed.k(ctx);
      at(ctx, coreCurrentRow, eddyBranchRow, 1); at(ctx, eddyBranchRow, coreVoltageRow, 1); at(ctx, eddyBranchRow, eddyBranchRow, -(model.re + integrationGain * model.le)); ctx.z[eddyBranchRow] += this.ed.hist(ctx);
    }
    at(ctx, coreCurrentRow, coreCurrentRow, 1); at(ctx, coreCurrentRow, coreVoltageRow, model.gCore); at(ctx, coreVoltageRow, coreVoltageRow, 1);
    const magnetizingCurrent = ctx.x[coreCurrentRow], [fluxLinkage, incrementalInductance] = this.lambda(magnetizingCurrent), integrationGain = this.core.k(ctx);
    // vm - d lambda / dt = 0, linearised at the iterate: d lambda/dt = ag0 lambda + hist
    at(ctx, coreVoltageRow, coreCurrentRow, -integrationGain * incrementalInductance);
    ctx.z[coreVoltageRow] += integrationGain * fluxLinkage + this.core.hist(ctx) - integrationGain * incrementalInductance * magnetizingCurrent;
    this.lim = magnetizingCurrent;
    model.caps.forEach(([firstNode, secondNode, capacitance]: [number, number, number], capIndex: number) => {
      const capState = this.cst[capIndex]; stG(ctx, this.n[firstNode], this.n[secondNode], capState.k(ctx) * capacitance); stI(ctx, this.n[firstNode], this.n[secondNode], capState.hist(ctx, capacitance * capState.v));
    });
  }
  update(ctx: Ctx) {
    if (!this.m || this.m.lamC === 0) return 0;
    const magnetizingCurrent = ctx.x[this.br], delta = Math.abs(magnetizingCurrent - this.lim) / (1e-12 + 1e-3 * Math.max(Math.abs(magnetizingCurrent), Math.abs(this.lim)));
    return delta > 1 ? delta : 0;
  }
  accept(ctx: Ctx) {
    const model = this.m, pinCurrents = this.n.map(() => 0);
    if (!model) { this.pinI = pinCurrents; return; }
    model.secs.forEach((section: XSec, sectionIndex: number) => {
      const branchCurrent = ctx.x[this.br + 1 + sectionIndex];
      pinCurrents[section.a] += branchCurrent; pinCurrents[section.b] -= branchCurrent;
      if (section.l > 0) this.st[sectionIndex].accept(ctx, section.l * branchCurrent);
      const skinIndex = this.skIdx[sectionIndex];
      if (skinIndex >= 0) this.sk[skinIndex].accept(ctx, section.ls * ctx.x[this.br + 1 + model.secs.length + skinIndex]);
    });
    if (model.re > 0) this.ed.accept(ctx, model.le * ctx.x[this.br + 1 + model.secs.length + this.nSk]);
    this.core.accept(ctx, this.lambda(ctx.x[this.br])[0]);
    model.caps.forEach(([firstNode, secondNode, capacitance]: [number, number, number], capIndex: number) => {
      const voltage = nv(ctx, this.n[firstNode]) - nv(ctx, this.n[secondNode]), capState = this.cst[capIndex];
      capState.accept(ctx, capacitance * voltage, capacitance * capState.v, voltage); pinCurrents[firstNode] += capState.i; pinCurrents[secondNode] -= capState.i;
    });
    this.pinI = pinCurrents;
  }
  lte(ctx: Ctx, lteRecord: LteRec) {
    const model = this.m;
    if (!model) return;
    model.secs.forEach((section: XSec, sectionIndex: number) => {
      if (section.l > 0) this.st[sectionIndex].rec(ctx, lteRecord, section.l * ctx.x[this.br + 1 + sectionIndex]);
      const skinIndex = this.skIdx[sectionIndex];
      if (skinIndex >= 0) this.sk[skinIndex].rec(ctx, lteRecord, section.ls * ctx.x[this.br + 1 + model.secs.length + skinIndex]);
    });
    if (model.re > 0) this.ed.rec(ctx, lteRecord, model.le * ctx.x[this.br + 1 + model.secs.length + this.nSk]);
    this.core.rec(ctx, lteRecord, this.lambda(ctx.x[this.br])[0]);
    model.caps.forEach(([firstNode, secondNode, capacitance]: [number, number, number], capIndex: number) => {
      const capState = this.cst[capIndex]; capState.rec(ctx, lteRecord, capacitance * (nv(ctx, this.n[firstNode]) - nv(ctx, this.n[secondNode])), capacitance * capState.v);
    });
  }
  save() { return { st: this.st.map(state => [state.q, state.v]), sk: this.sk.map(state => [state.q, state.v]), core: [this.core.q, this.core.v], ed: [this.ed.q, this.ed.v], c: this.cst.map(state => [state.v, state.i]) }; }
  restore(savedState: any) {
    if (!savedState || !Array.isArray(savedState.st) || savedState.st.length !== this.st.length) return;
    savedState.st.forEach((stateValues: number[], stateIndex: number) => { [this.st[stateIndex].q, this.st[stateIndex].v] = stateValues; });
    if (Array.isArray(savedState.sk) && savedState.sk.length === this.sk.length) savedState.sk.forEach((stateValues: number[], stateIndex: number) => { [this.sk[stateIndex].q, this.sk[stateIndex].v] = stateValues; });
    [this.core.q, this.core.v] = savedState.core; [this.ed.q, this.ed.v] = savedState.ed;
    if (Array.isArray(savedState.c) && savedState.c.length === this.cst.length) savedState.c.forEach((stateValues: number[], stateIndex: number) => { [this.cst[stateIndex].v, this.cst[stateIndex].i] = stateValues; });
  }
}
/** analog.rs windings: (pin a, pin b, turns ratio to the first) per variant */
function multiWindings(variant: string | undefined, params: Record<string, number>): [number, number, number][] {
  const ratio = params.ratio;
  switch (variant) {
    case 'ct_pri': return [[0, 1, 0.5], [1, 2, 0.5], [3, 4, ratio]];
    case 'dual': return [[0, 1, 1], [2, 3, ratio], [4, 5, params.ratio2 ?? ratio]];
    case 'flyback': return [[0, 1, 1], [2, 3, params.ratio_aux], [4, 5, ratio]];
    case 'current': return [[0, 1, 1], [2, 3, params.n]];
    default: return [[0, 1, 1], [2, 3, 0.5 * ratio], [3, 4, 0.5 * ratio]];
  }
}
class XfmrMulti extends Dev {
  spec: ParamSpec = { lp: { def: 1e-3, gt: 0 }, ratio: { def: 1, gt: 0 }, ratio2: { def: undefined, gt: 0 }, ratio_aux: { def: 0.2, gt: 0 }, k: { def: undefined, min: 0, max: 1 }, rp: { def: 0, min: 0 }, rs: { def: 0, min: 0 }, n: { def: 100, gt: 0 } };
  // analog.rs XfmrMulti: coupled windings, L_i = lp n_i^2, M_ij = k sqrt(L_i L_j) (k 0.999, flyback 0.98), each a branch with
  // its resistance (rp on the first, rs on the others, at least 1 uOhm) and its flux sum_j M_ij i_j
  w: [number, number, number][] = []; M: number[][] = []; fx: JFlux[] = [];
  setup() {
    this.w = multiWindings(this.part.variant, this.p);
    const coupling = this.p.k ?? (this.part.variant === 'flyback' ? 0.98 : 0.999), windingInductances = this.w.map(winding => this.p.lp * winding[2] * winding[2]);
    this.M = windingInductances.map((selfInductance, windingIndex) => windingInductances.map((otherInductance, otherIndex) => (windingIndex === otherIndex ? selfInductance : coupling * Math.sqrt(selfInductance * otherInductance))));
    this.nBranch = this.w.length;
    if (this.fx.length !== this.w.length) this.fx = this.w.map(() => new JFlux());
  }
  stampA(ctx: Ctx) {
    this.w.forEach(([firstPin, secondPin], windingIndex) => {
      const branchRow = this.br + windingIndex, firstNodeRow = this.n[firstPin] - 1, secondNodeRow = this.n[secondPin] - 1, integrationGain = this.fx[windingIndex].k(ctx);
      at(ctx, firstNodeRow, branchRow, 1); at(ctx, secondNodeRow, branchRow, -1); at(ctx, branchRow, firstNodeRow, 1); at(ctx, branchRow, secondNodeRow, -1);
      at(ctx, branchRow, branchRow, -Math.max(windingIndex === 0 ? this.p.rp : this.p.rs, 1e-6));
      this.w.forEach((_, otherIndex) => at(ctx, branchRow, this.br + otherIndex, -integrationGain * this.M[windingIndex][otherIndex]));
    });
  }
  stampZ(ctx: Ctx) { this.w.forEach((_, windingIndex) => { ctx.z[this.br + windingIndex] += this.fx[windingIndex].hist(ctx); }); }
  accept(ctx: Ctx) {
    const pinCurrents = this.n.map(() => 0);
    this.w.forEach(([firstPin, secondPin], windingIndex) => {
      const branchCurrent = ctx.x[this.br + windingIndex]; pinCurrents[firstPin] += branchCurrent; pinCurrents[secondPin] -= branchCurrent;
      this.fx[windingIndex].accept(ctx, this.w.reduce((fluxLinkage, _, otherIndex) => fluxLinkage + this.M[windingIndex][otherIndex] * ctx.x[this.br + otherIndex], 0));
    });
    this.pinI = pinCurrents;
  }
  lte(ctx: Ctx, lteRecord: LteRec) { this.w.forEach((_, windingIndex) => this.fx[windingIndex].rec(ctx, lteRecord, this.w.reduce((fluxLinkage, _, otherIndex) => fluxLinkage + this.M[windingIndex][otherIndex] * ctx.x[this.br + otherIndex], 0))); }
  save() { return this.fx.map(state => [state.q, state.v]); }
  restore(savedState: any) { if (Array.isArray(savedState) && savedState.length === this.fx.length) savedState.forEach((stateValues: number[], stateIndex: number) => { [this.fx[stateIndex].q, this.fx[stateIndex].v] = stateValues; }); }
}

/* ------------------------------------------------------------ single gate units (digital.rs Chip, type gate)
 * The combinational `gate` variants without supply pins (and2..and8, nand, or, nor, xor2, xnor2, buf, inv, the Schmitt
 * buf_st / inv_st, tri_buf / tri_inv with an active-low oe), as digital.rs Chip builds them with the HC family: the inputs
 * switch at vcc / 2 (Schmitt: +- 0.075 vcc), 3.5 pF each to ground; the output follows after tpd (9 ns, inertial: a pulse
 * shorter than tpd never reaches it) with a 6 ns edge, 50 ohm to the internal vcc (5 V) when high and 40 ohm to ground
 * when low (od = 1: no high side). Variants with supply pins (_p) and the flip-flop, counter and table units are not in
 * this engine: they are left open and named (E_MODEL). */
const GATE_BASES = ['and2', 'and3', 'and4', 'and8', 'nand2', 'nand3', 'nand4', 'nand8', 'or2', 'or3', 'or4', 'or8', 'nor2', 'nor3', 'nor4', 'nor8', 'xor2', 'xnor2', 'buf', 'inv', 'buf_st', 'inv_st', 'tri_buf', 'tri_inv'];
class Gate extends Dev {
  spec: ParamSpec = { vcc: { def: 5 }, tpd: { def: undefined, min: 0 }, od: { def: 0 }, rout: { def: undefined, gt: 0 }, schmitt: { def: 0 } };
  ok = true; base = 'nand2'; nin = 2; schmitt = false;
  rh = 50; rl = 40; tpd = 9e-9;
  lvl = new Edge(0, 6e-9); oe = new Edge(1, 6e-9);
  lv = 0; outNow = 0; oeNow = 1;
  q: [number, number, number][] = [];
  cin: JCapState[] = [];
  perStep = true;
  setup() {
    const variantName = this.part.variant ?? 'nand2';
    this.ok = GATE_BASES.includes(variantName);
    this.loadDiags = this.ok ? [] : [{ code: 'E_MODEL', message: `The JS live engine has no model for type "gate" variant ${variantName} (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
    this.base = variantName;
    this.nin = this.part.pins.length - 1;
    this.schmitt = this.p.schmitt >= 0.5 || variantName.includes('_st');
    if (this.p.rout != null) { this.rh = Math.max(1e-3, this.p.rout); this.rl = this.rh; } else { this.rh = 50; this.rl = 40; }
    this.tpd = this.p.tpd != null ? this.p.tpd : 9e-9;
    while (this.cin.length < this.nin) this.cin.push(new JCapState());
  }
  /** input levels at the solution (hysteretic for Schmitt inputs) */
  read(ctx: Ctx) {
    const supplyVoltage = Math.max(0, this.p.vcc), threshold = 0.5 * supplyVoltage, hysteresis = this.schmitt ? 0.075 * supplyVoltage : 0;
    let inputBits = 0;
    for (let inputIndex = 0; inputIndex < this.nin; inputIndex++) {
      const inputVoltage = nv(ctx, this.n[inputIndex]), wasHigh = (this.lv >> inputIndex & 1) === 1;
      if (wasHigh ? inputVoltage > threshold - hysteresis : inputVoltage > threshold + hysteresis) inputBits |= 1 << inputIndex;
    }
    return inputBits;
  }
  /** outputs and enables for input levels i */
  evalOut(inputLevels: number): [number, number] {
    const variantName = this.base, inputHigh = (inputIndex: number) => (inputLevels >> inputIndex & 1) === 1, allInputMask = (1 << this.nin) - 1;
    if (variantName.startsWith('tri')) return [+(inputHigh(0) !== variantName.endsWith('inv')), inputHigh(1) ? 0 : 1];
    if (variantName === 'buf' || variantName === 'buf_st') return [+inputHigh(0), 1];
    if (variantName === 'inv' || variantName === 'inv_st') return [+!inputHigh(0), 1];
    if (variantName === 'xor2') return [+(inputHigh(0) !== inputHigh(1)), 1];
    if (variantName === 'xnor2') return [+(inputHigh(0) === inputHigh(1)), 1];
    const allHigh = (inputLevels & allInputMask) === allInputMask, anyHigh = (inputLevels & allInputMask) !== 0;
    if (variantName.startsWith('nand')) return [+!allHigh, 1];
    if (variantName.startsWith('and')) return [+allHigh, 1];
    if (variantName.startsWith('nor')) return [+!anyHigh, 1];
    return [+anyHigh, 1];
  }
  /** (high-side g to vcc, low-side g to ground) at time t */
  g(time: number): [number, number] {
    const outputLevel = this.lvl.value(time), outputEnable = this.oe.value(time);
    return [(this.p.od >= 0.5 ? 0 : outputEnable * outputLevel / this.rh) + 1e-9, outputEnable * (1 - outputLevel) / this.rl + 1e-9];
  }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    const [highConductance, lowConductance] = this.g(ctx.t), outputNode = this.n[this.nin];
    stG(ctx, outputNode, 0, highConductance + lowConductance);
    for (let inputIndex = 0; inputIndex < this.nin; inputIndex++) stG(ctx, this.n[inputIndex], 0, this.cin[inputIndex].k(ctx) * 3.5e-12);
  }
  stampZ(ctx: Ctx) {
    if (!this.ok) return;
    const [highConductance] = this.g(ctx.t);
    stI(ctx, 0, this.n[this.nin], highConductance * this.p.vcc);
    for (let inputIndex = 0; inputIndex < this.nin; inputIndex++) stI(ctx, this.n[inputIndex], 0, this.cin[inputIndex].hist(ctx, 3.5e-12 * this.cin[inputIndex].v));
  }
  event(ctx: Ctx) { return this.ok && !ctx.dc && this.read(ctx) !== this.lv; }
  nextBreakpoint(time: number) {
    let firstQueuedTime = this.q.length && this.q[0][0] > time ? this.q[0][0] : Infinity;
    return Math.min(firstQueuedTime, this.lvl.nextBreakpoint(time), this.oe.nextBreakpoint(time));
  }
  apply(time: number, outputLevel: number, outputEnable: number, applyNow: boolean) {
    let changed = false;
    if (applyNow) {
      if (this.lvl.target !== outputLevel || this.oe.target !== outputEnable) changed = true;
      this.lvl = new Edge(outputLevel, this.lvl.tr); this.oe = new Edge(outputEnable, this.oe.tr);
    } else {
      if (this.lvl.target !== outputLevel) { this.lvl.go(time, outputLevel); changed = true; }
      if (this.oe.target !== outputEnable) { this.oe.go(time, outputEnable); changed = true; }
    }
    this.outNow = outputLevel; this.oeNow = outputEnable;
    return changed;
  }
  accept(ctx: Ctx) { this.take(ctx, !!ctx.dc); }
  dcAccept(ctx: Ctx) { this.take(ctx, true); }
  /** digital.rs Chip: the input capacitors are Cap2 states */
  lte(ctx: Ctx, lteRecord: LteRec) {
    if (!this.ok) return;
    for (let inputIndex = 0; inputIndex < this.nin; inputIndex++) { const inputVoltage = nv(ctx, this.n[inputIndex]); this.cin[inputIndex].rec(ctx, lteRecord, 3.5e-12 * inputVoltage, 3.5e-12 * this.cin[inputIndex].v); }
  }
  take(ctx: Ctx, isDc: boolean) {
    if (!this.ok) return;
    const time = ctx.t;
    // pin currents of the solution: the input capacitors and the output stage
    const [highConductance, lowConductance] = this.g(time), outputNode = this.n[this.nin], outputVoltage = nv(ctx, outputNode);
    const pinCurrents = this.n.map(() => 0);
    for (let inputIndex = 0; inputIndex < this.nin; inputIndex++) {
      const inputVoltage = nv(ctx, this.n[inputIndex]);
      if (!isDc) this.cin[inputIndex].accept(ctx, 3.5e-12 * inputVoltage, 3.5e-12 * this.cin[inputIndex].v, inputVoltage); else { this.cin[inputIndex].v = inputVoltage; this.cin[inputIndex].i = 0; }
      pinCurrents[inputIndex] = this.cin[inputIndex].i;
    }
    pinCurrents[this.nin] = highConductance * (outputVoltage - this.p.vcc) + lowConductance * outputVoltage;
    this.pinI = pinCurrents;
    let changed = false;
    const inputLevels = this.read(ctx);
    if (inputLevels !== this.lv || isDc) {
      this.lv = inputLevels;
      const [outputLevel, outputEnable] = this.evalOut(inputLevels);
      if (isDc) { this.q = []; changed = this.apply(time, outputLevel, outputEnable, true) || changed; }
      else {
        const lastTargets = this.q.length ? [this.q[this.q.length - 1][1], this.q[this.q.length - 1][2]] : [this.outNow, this.oeNow];
        if (outputLevel === this.outNow && outputEnable === this.oeNow && this.q.length) { this.q = []; changed = true; } // inertial delay
        else if (outputLevel !== lastTargets[0] || outputEnable !== lastTargets[1]) { this.q.push([time + this.tpd, outputLevel, outputEnable]); if (this.q.length > 8) this.q.shift(); changed = true; }
      }
    }
    const timingTolerance = 1e-15 + time * 1e-13;
    while (this.q.length && this.q[0][0] <= time + timingTolerance) { const [, scheduledOutput, scheduledEnable] = this.q.shift()!; changed = this.apply(time, scheduledOutput, scheduledEnable, false) || changed; }
    if (changed) this.changed = true;
  }
  save() { return { lv: this.lv, o: this.outNow, e: this.oeNow, q: this.q.map(queuedEvent => queuedEvent.slice()) }; }
  restore(savedState: any) { if (savedState && typeof savedState.lv === 'number') { this.lv = savedState.lv; this.apply(0, savedState.o, savedState.e, true); this.q = (savedState.q ?? []).map((queuedEvent: number[]) => queuedEvent.slice()); } }
  snap() { return [this.save(), this.lvl.clone(), this.oe.clone()]; }
  unsnap(snapshot: any) { this.restore(snapshot[0]); this.lvl = snapshot[1].clone(); this.oe = snapshot[2].clone(); }
}

/* ------------------------------------------------------------ datasheet parameters of passives (0.6.1)
 * The same keys and numbers as crates/bs-engine/src/devices/passive_x.rs (docs/DEVICES.md): temperature coefficients,
 * a resistor's voltage coefficient, ESL and parallel capacitance, a capacitor's leakage and DC-bias curve, an inductor's
 * SRF, parallel R and saturation curve. A part that sets none of them keeps the plain models above. */
/** 1 + tc1 dT + tc2 dT^2 when the part sets a temperature coefficient, else 1 */
function tcFactor(params: Record<string, any>): number {
  const linearCoefficient = Number(params.tc1) || 0, quadraticCoefficient = Number(params.tc2) || 0;
  if (!linearCoefficient && !quadraticCoefficient) return 1;
  const temperatureDelta = (params.temp !== undefined && params.temp !== '' ? Number(params.temp) : 27) - (params.tnom !== undefined && params.tnom !== '' ? Number(params.tnom) : 27);
  return 1 + linearCoefficient * temperatureDelta + quadraticCoefficient * temperatureDelta * temperatureDelta;
}
const posNum = (params: Record<string, any>, key: string) => { const value = Number(params?.[key]); return isFinite(value) && value > 0 ? value : 0; };
const anyNum = (params: Record<string, any>, key: string) => { const value = Number(params?.[key]); return isFinite(value) ? value : 0; };
/** a stored [[x, y], ...] curve: finite pairs sorted by x (devices/curve.rs `points`) */
function pcurveOf(params: Record<string, any>, key: string): [number, number][] {
  const rawCurve = params?.[key];
  if (!Array.isArray(rawCurve)) return [];
  const points = rawCurve.filter((entry: any) => Array.isArray(entry) && isFinite(Number(entry[0])) && isFinite(Number(entry[1]))).map((entry: any) => [Number(entry[0]), Number(entry[1])] as [number, number]).sort((first, second) => first[0] - second[0]);
  return points.filter((point, pointIndex) => pointIndex === points.length - 1 || points[pointIndex + 1][0] !== point[0]);
}
function pcurveAt(curve: [number, number][], input: number): number {
  const pointCount = curve.length;
  if (input <= curve[0][0]) return curve[0][1];
  if (input >= curve[pointCount - 1][0]) return curve[pointCount - 1][1];
  let segmentIndex = 1;
  while (curve[segmentIndex][0] < input) segmentIndex++;
  const [input0, ratio0] = curve[segmentIndex - 1], [input1, ratio1] = curve[segmentIndex];
  return ratio0 + (input - input0) / (input1 - input0) * (ratio1 - ratio0);
}
/** The small-signal ratio law of devices/passive_x.rs `Ratio`: the stored curve, else the closed forms of DEVICES_EXT B1
 *  (ceramic `dc_bias` with `vrated`, inductor `isat`). `at(a)` is the ratio at |v| or |i|, `int(a)` its integral from 0. */
type Law = { at: (a: number) => number; int: (a: number) => number } | null;
const curveLaw = (curve: [number, number][]): Law => (curve.length ? { at: (magnitude: number) => pcurveAt(curve, magnitude), int: (magnitude: number) => curveInt(curve, magnitude) } : null);
function capLaw(params: Record<string, any>): Law {
  const storedCurve = curveLaw(pcurveOf(params, 'cbias'));
  if (storedCurve) return storedCurve;
  const biasCoefficient = Math.min(posNum(params, 'dc_bias'), 0.95), ratedVoltage = params.vrated !== undefined && params.vrated !== '' ? posNum(params, 'vrated') : 50;
  if (!(biasCoefficient > 0 && ratedVoltage > 0)) return null;
  return {
    at: (voltageMagnitude: number) => { const normalizedVoltage = Math.min(voltageMagnitude, ratedVoltage) / ratedVoltage; return 1 - biasCoefficient * normalizedVoltage * normalizedVoltage; },
    int: (voltageMagnitude: number) => { const clampedVoltage = Math.min(voltageMagnitude, ratedVoltage); return clampedVoltage - biasCoefficient * clampedVoltage * clampedVoltage * clampedVoltage / (3 * ratedVoltage * ratedVoltage) + (1 - biasCoefficient) * (voltageMagnitude - clampedVoltage); },
  };
}
function indLaw(params: Record<string, any>): Law {
  const storedCurve = curveLaw(pcurveOf(params, 'lisat'));
  if (storedCurve) return storedCurve;
  const saturationCurrent = posNum(params, 'isat');
  if (!(saturationCurrent > 0 && isFinite(saturationCurrent))) return null;
  return { at: (currentMagnitude: number) => 1 / (1 + (currentMagnitude / saturationCurrent) * (currentMagnitude / saturationCurrent)), int: (currentMagnitude: number) => saturationCurrent * Math.atan(currentMagnitude / saturationCurrent) };
}
/** passive_x.rs `cap_value`: a trimmer with `cmax` is cmin + pos (cmax - cmin), pos 0.5 and clamped to 0..1, else `c` */
function capValue(part: BscPart, baseCapacitance: number): number {
  const params = part.p ?? {};
  if (part.variant === 'trimmer' && params.cmax !== undefined && params.cmax !== '') {
    const minimumCapacitance = Number(params.cmin) || 0, maximumCapacitance = Number(params.cmax), position = params.pos !== undefined && params.pos !== '' ? Math.min(1, Math.max(0, Number(params.pos))) : 0.5;
    const trimmedCapacitance = minimumCapacitance + position * (maximumCapacitance - minimumCapacitance);
    if (trimmedCapacitance > 0 && isFinite(trimmedCapacitance)) return trimmedCapacitance;
  }
  return baseCapacitance;
}
/** integral of the curve from 0 to x (x >= 0; flat beyond the ends) */
function curveInt(curve: [number, number][], input: number): number {
  if (input <= 0) return 0;
  const integralAt = (upperInput: number) => {
    const [firstInput, firstRatio] = curve[0];
    if (upperInput <= firstInput) return firstRatio * (upperInput - firstInput);
    let accumulatedArea = 0;
    for (let segmentIndex = 1; segmentIndex < curve.length; segmentIndex++) {
      const [segmentStartInput, segmentStartRatio] = curve[segmentIndex - 1], [segmentEndInput, segmentEndRatio] = curve[segmentIndex];
      if (upperInput <= segmentStartInput) break;
      const clippedEndInput = Math.min(upperInput, segmentEndInput), interpolatedEndRatio = segmentStartRatio + (segmentEndRatio - segmentStartRatio) * (clippedEndInput - segmentStartInput) / (segmentEndInput - segmentStartInput);
      accumulatedArea += 0.5 * (segmentStartRatio + interpolatedEndRatio) * (clippedEndInput - segmentStartInput);
    }
    const [lastInput, lastRatio] = curve[curve.length - 1];
    return upperInput > lastInput ? accumulatedArea + lastRatio * (upperInput - lastInput) : accumulatedArea;
  };
  return integralAt(input) - integralAt(0);
}
/** the integration state of a coil: current and voltage of the last step */
class JCoil {
  /** i2: the current one accepted point before i (Gear-2) */
  i = 0; v = 0; i2 = 0;
  k(ctx: Ctx, inductance: number) { return ag0(ctx) * inductance; }
  stampA(ctx: Ctx, firstNode: number, secondNode: number, branchRow: number, inductance: number) {
    at(ctx, row(firstNode), branchRow, 1); at(ctx, row(secondNode), branchRow, -1); at(ctx, branchRow, row(firstNode), 1); at(ctx, branchRow, row(secondNode), -1); at(ctx, branchRow, branchRow, -this.k(ctx, inductance));
  }
  // V(a) - V(b) - ag0 L i = hist of the flux L i
  stampZ(ctx: Ctx, branchRow: number, inductance: number) { ctx.z[branchRow] += qhist(ctx, inductance * this.i, inductance * this.i2, this.v); }
  accept(ctx: Ctx, firstNode: number, secondNode: number, branchRow: number) { this.v = nv(ctx, firstNode) - nv(ctx, secondNode); this.i2 = this.i; this.i = ctx.x[branchRow]; }
  /** the flux L i and the voltage across the coil, recorded as an integration state */
  rec(ctx: Ctx, lteRecord: LteRec, firstNode: number, secondNode: number, branchRow: number, inductance: number) { recState(ctx, lteRecord, inductance * (ctx.dc ? this.i : ctx.x[branchRow]), nv(ctx, firstNode) - nv(ctx, secondNode), true); }
}
/** a capacitor with charge q(v): state is the last voltage and current (an edit of C keeps the voltage) */
export class JCapState {
  /** q2: the charge one accepted point before the last (Gear-2; the last is the `qprev` its device passes, q(v)) */
  v = 0; i = 0; q2 = 0;
  k(ctx: Ctx) { return ag0(ctx); }
  /** history current of the Norton form i = k q(v) + hist */
  hist(ctx: Ctx, previousCharge: number) { return qhist(ctx, previousCharge, this.q2, this.i); }
  accept(ctx: Ctx, charge: number, previousCharge: number, voltage: number) { this.i = ag0(ctx) * charge + qhist(ctx, previousCharge, this.q2, this.i); this.q2 = previousCharge; this.v = voltage; }
  /** what accept(c, q, qprev, v) would store, recorded as an integration state (charge q, current dq/dt) */
  rec(ctx: Ctx, lteRecord: LteRec, charge: number, previousCharge: number) { recState(ctx, lteRecord, ctx.dc ? previousCharge : charge, ag0(ctx) * charge + qhist(ctx, previousCharge, this.q2, this.i)); }
}

class ResX extends Dev {
  spec: ParamSpec = { r: { def: 1000, gt: 0 } };
  r = 1000; vc1 = 0; vc2 = 0; esl = 0; cp = 0; vr = 0;
  coil = new JCoil(); cps = new JCapState();
  setup() {
    const params = this.part.p ?? {};
    this.r = Math.max(this.p.r * tcFactor(params), 1e-9);
    this.vc1 = anyNum(params, 'vc1'); this.vc2 = anyNum(params, 'vc2');
    this.esl = posNum(params, 'esl'); this.cp = posNum(params, 'cp');
    this.nl = this.iter = !!(this.vc1 || this.vc2);
    this.nBranch = this.esl > 0 ? 1 : 0; this.nInternal = this.esl > 0 ? 1 : 0;
  }
  top() { return this.esl > 0 ? this.internal[0] : this.n[0]; }
  f(voltage: number): [number, number] {
    let resistanceFactor = 1 + this.vc1 * voltage + this.vc2 * voltage * voltage, derivativeFactor = this.vc1 + 2 * this.vc2 * voltage;
    if (resistanceFactor < 1e-3) { resistanceFactor = 1e-3; derivativeFactor = 0; }
    return [voltage / (this.r * resistanceFactor), (resistanceFactor - voltage * derivativeFactor) / (this.r * resistanceFactor * resistanceFactor)];
  }
  stampA(ctx: Ctx) {
    if (this.esl > 0) this.coil.stampA(ctx, this.n[0], this.top(), this.br, this.esl);
    if (!this.nl) stG(ctx, this.top(), this.n[1], 1 / this.r);
    if (this.cp > 0) stG(ctx, this.n[0], this.n[1], this.cps.k(ctx) * this.cp);
  }
  stampNL(ctx: Ctx) { const [current, conductance] = this.f(this.vr); stG(ctx, this.top(), this.n[1], conductance); stI(ctx, this.top(), this.n[1], current - conductance * this.vr); }
  stampZ(ctx: Ctx) {
    if (this.esl > 0) this.coil.stampZ(ctx, this.br, this.esl);
    if (this.cp > 0) stI(ctx, this.n[0], this.n[1], this.cps.hist(ctx, this.cp * this.cps.v));
  }
  update(ctx: Ctx) {
    const nodeVoltage = nv(ctx, this.top()) - nv(ctx, this.n[1]);
    const delta = Math.abs(nodeVoltage - this.vr);
    this.vr = nodeVoltage;
    return delta > 1e-6 + 1e-4 * Math.abs(nodeVoltage) ? delta : 0;
  }
  accept(ctx: Ctx) {
    const resistorVoltage = nv(ctx, this.top()) - nv(ctx, this.n[1]);
    let current = this.esl > 0 ? ctx.x[this.br] : this.f(resistorVoltage)[0];
    if (this.esl > 0) this.coil.accept(ctx, this.n[0], this.top(), this.br);
    if (this.cp > 0) { const capacitorVoltage = nv(ctx, this.n[0]) - nv(ctx, this.n[1]); this.cps.accept(ctx, this.cp * capacitorVoltage, this.cp * this.cps.v, capacitorVoltage); current += this.cps.i; }
    this.pinI[0] = current; this.pinI[1] = -current;
  }
  lte(ctx: Ctx, lteRecord: LteRec) {
    if (this.esl > 0) this.coil.rec(ctx, lteRecord, this.n[0], this.top(), this.br, this.esl);
    if (this.cp > 0) this.cps.rec(ctx, lteRecord, this.cp * (nv(ctx, this.n[0]) - nv(ctx, this.n[1])), this.cp * this.cps.v);
  }
  save() { return [this.coil.i, this.coil.v, this.cps.v, this.cps.i, this.vr]; }
  restore(savedState: any) { if (Array.isArray(savedState)) { [this.coil.i, this.coil.v, this.cps.v, this.cps.i, this.vr] = savedState; } }
}

class CapX extends Dev {
  spec: ParamSpec = { c: { def: 1e-6, gt: 0 }, ic: { def: undefined }, esr: { def: 0, min: 0 } };
  C = 1e-6; esl = 0; rleak = 0; bias: Law = null; vi = 0;
  coil = new JCoil(); st = new JCapState();
  seeded = false;
  setup() {
    const params = this.part.p ?? {};
    this.C = capValue(this.part, this.p.c) * tcFactor(params);
    this.esl = posNum(params, 'esl'); this.rleak = posNum(params, 'rleak'); this.bias = capLaw(params);
    this.nl = this.iter = this.bias !== null;
    const esrInternalNodes = this.p.esr > 0 ? 1 : 0;
    this.nInternal = (this.esl > 0 ? 1 : 0) + esrInternalNodes;
    this.nBranch = this.esl > 0 ? 1 : 0;
    if (!this.seeded && typeof this.p.ic === 'number') this.st.v = this.p.ic;
    this.seeded = true;
  }
  /** nodes: pin a - ESL - ESR - (C || Rleak) - pin b */
  afterL() { return this.esl > 0 ? this.internal[0] : this.n[0]; }
  top() { return this.p.esr > 0 ? this.internal[this.esl > 0 ? 1 : 0] : this.afterL(); }
  qc(voltage: number): [number, number] {
    if (!this.bias) return [this.C * voltage, this.C];
    return [this.C * Math.sign(voltage || 1) * this.bias.int(Math.abs(voltage)), this.C * this.bias.at(Math.abs(voltage))];
  }
  stampA(ctx: Ctx) {
    if (this.esl > 0) this.coil.stampA(ctx, this.n[0], this.afterL(), this.br, this.esl);
    if (this.p.esr > 0) stG(ctx, this.afterL(), this.top(), 1 / this.p.esr);
    if (this.rleak > 0) stG(ctx, this.top(), this.n[1], 1 / this.rleak);
    if (!this.nl) stG(ctx, this.top(), this.n[1], this.st.k(ctx) * this.C);
  }
  stampNL(ctx: Ctx) {
    const iterationVoltage = this.vi, [iterationCharge, incrementalCapacitance] = this.qc(iterationVoltage), integrationGain = this.st.k(ctx);
    stG(ctx, this.top(), this.n[1], integrationGain * incrementalCapacitance);
    stI(ctx, this.top(), this.n[1], integrationGain * (iterationCharge - incrementalCapacitance * iterationVoltage) + this.st.hist(ctx, this.qc(this.st.v)[0]));
  }
  stampZ(ctx: Ctx) {
    if (this.esl > 0) this.coil.stampZ(ctx, this.br, this.esl);
    if (!this.nl) stI(ctx, this.top(), this.n[1], this.st.hist(ctx, this.qc(this.st.v)[0]));
  }
  update(ctx: Ctx) {
    const nodeVoltage = nv(ctx, this.top()) - nv(ctx, this.n[1]);
    const delta = Math.abs(nodeVoltage - this.vi);
    this.vi = nodeVoltage;
    return delta > 1e-6 + 1e-4 * Math.abs(nodeVoltage) ? delta : 0;
  }
  accept(ctx: Ctx) {
    const capacitorVoltage = nv(ctx, this.top()) - nv(ctx, this.n[1]);
    this.st.accept(ctx, this.qc(capacitorVoltage)[0], this.qc(this.st.v)[0], capacitorVoltage);
    let current = this.st.i + (this.rleak > 0 ? capacitorVoltage / this.rleak : 0);
    if (this.esl > 0) { this.coil.accept(ctx, this.n[0], this.afterL(), this.br); current = ctx.x[this.br]; }
    this.pinI[0] = current; this.pinI[1] = -current;
  }
  lte(ctx: Ctx, lteRecord: LteRec) {
    if (this.esl > 0) this.coil.rec(ctx, lteRecord, this.n[0], this.afterL(), this.br, this.esl);
    const capacitorVoltage = nv(ctx, this.top()) - nv(ctx, this.n[1]);
    this.st.rec(ctx, lteRecord, this.qc(capacitorVoltage)[0], this.qc(this.st.v)[0]);
  }
  save() { return [this.st.v, this.st.i, this.coil.i, this.coil.v, this.vi]; }
  restore(savedState: any) { if (Array.isArray(savedState)) { [this.st.v, this.st.i, this.coil.i, this.coil.v, this.vi] = savedState; } }
}

class IndX extends Dev {
  spec: ParamSpec = { l: { def: 1e-3, gt: 0 }, ic: { def: undefined }, dcr: { def: 0, min: 0 } };
  nBranch = 1;
  L = 1e-3; cp = 0; rp = Infinity; sat: Law = null; i0 = 0;
  iprev = 0; vL = 0; i2 = 0; cps = new JCapState(); seeded = false;
  setup() {
    const params = this.part.p ?? {};
    this.L = this.p.l * tcFactor(params);
    this.sat = indLaw(params);
    this.cp = params.cp !== undefined && params.cp !== '' ? posNum(params, 'cp') : (posNum(params, 'srf') > 0 ? 1 / (this.p.l * (2 * Math.PI * posNum(params, 'srf')) ** 2) : 0);
    const parallelResistance = Number(params.rp);
    this.rp = isFinite(parallelResistance) && parallelResistance > 0 ? parallelResistance : Infinity;
    this.nl = this.iter = this.sat !== null;
    if (!this.seeded && typeof this.p.ic === 'number') this.iprev = this.p.ic;
    this.seeded = true;
  }
  fl(current: number): [number, number] {
    if (!this.sat) return [this.L * current, this.L];
    return [this.L * Math.sign(current || 1) * this.sat.int(Math.abs(current)), this.L * this.sat.at(Math.abs(current))];
  }
  kk(ctx: Ctx) { return ag0(ctx); }
  stampA(ctx: Ctx) {
    const firstNodeRow = row(this.n[0]), secondNodeRow = row(this.n[1]), branchRow = this.br;
    at(ctx, firstNodeRow, branchRow, 1); at(ctx, secondNodeRow, branchRow, -1); at(ctx, branchRow, firstNodeRow, 1); at(ctx, branchRow, secondNodeRow, -1);
    at(ctx, branchRow, branchRow, -this.p.dcr);
    if (!this.nl) at(ctx, branchRow, branchRow, -this.kk(ctx) * this.L);
    if (this.cp > 0) stG(ctx, this.n[0], this.n[1], this.cps.k(ctx) * this.cp);
    if (isFinite(this.rp)) stG(ctx, this.n[0], this.n[1], 1 / this.rp);
  }
  hist(ctx: Ctx) { return qhist(ctx, this.fl(this.iprev)[0], this.fl(this.i2)[0], this.vL); }
  stampNL(ctx: Ctx) {
    const iterationCurrent = this.i0, [iterationFlux, incrementalInductance] = this.fl(iterationCurrent), integrationGain = this.kk(ctx);
    at(ctx, this.br, this.br, -integrationGain * incrementalInductance);
    ctx.z[this.br] += integrationGain * (iterationFlux - incrementalInductance * iterationCurrent) + this.hist(ctx);
  }
  stampZ(ctx: Ctx) {
    if (!this.nl) ctx.z[this.br] += this.hist(ctx);
    if (this.cp > 0) stI(ctx, this.n[0], this.n[1], this.cps.hist(ctx, this.cp * this.cps.v));
  }
  update(ctx: Ctx) {
    const branchCurrent = ctx.x[this.br], delta = Math.abs(branchCurrent - this.i0);
    this.i0 = branchCurrent;
    return delta > 1e-9 + 1e-4 * Math.abs(branchCurrent) ? delta : 0;
  }
  accept(ctx: Ctx) {
    const branchCurrent = ctx.x[this.br], nodeVoltage = nv(ctx, this.n[0]) - nv(ctx, this.n[1]);
    this.vL = nodeVoltage - this.p.dcr * branchCurrent; this.i2 = this.iprev; this.iprev = branchCurrent; this.i0 = branchCurrent;
    let pinCurrent = branchCurrent;
    if (this.cp > 0) { this.cps.accept(ctx, this.cp * nodeVoltage, this.cp * this.cps.v, nodeVoltage); pinCurrent += this.cps.i; }
    if (isFinite(this.rp)) pinCurrent += nodeVoltage / this.rp;
    this.pinI[0] = pinCurrent; this.pinI[1] = -pinCurrent;
  }
  lte(ctx: Ctx, lteRecord: LteRec) {
    const branchCurrent = ctx.dc ? this.iprev : ctx.x[this.br], nodeVoltage = nv(ctx, this.n[0]) - nv(ctx, this.n[1]);
    recState(ctx, lteRecord, this.fl(branchCurrent)[0], nodeVoltage - this.p.dcr * branchCurrent, true);
    if (this.cp > 0) this.cps.rec(ctx, lteRecord, this.cp * nodeVoltage, this.cp * this.cps.v);
  }
  save() { return [this.iprev, this.vL, this.cps.v, this.cps.i, this.i0]; }
  restore(savedState: any) { if (Array.isArray(savedState)) { [this.iprev, this.vL, this.cps.v, this.cps.i, this.i0] = savedState; } }
}

/* ------------------------------------------------------------ transmission line (tline.rs, the ideal lossless line)
 * tline (A+, A-, B+, B-), variant ideal without losses: one lossless section, the exact Branin / method-of-characteristics
 * model of tline.rs (ngspice's T element): v1 - z0 i1 = w2(t - td), v2 - z0 i2 = w1(t - td) with w = v + z0 i, two branch
 * currents, the incoming waves interpolated from the history of accepted points; at DC v1 = v2 and i1 = -i2. A slope change
 * of an outgoing wave schedules a breakpoint one delay later, the step is limited to the delay while waves travel, and a
 * step longer than the delay (an idle line) interpolates towards the unknown present wave. The references A- and B- are
 * tied by rref (1 mOhm). A line with losses (r, g) or a geometry variant is not in this engine (E_MODEL). */
const TD_WIRE = 1e-12;
const TL_MAX_BPS = 20000;
class TlHist {
  buf: [number, number, number][] = [];
  bps: number[] = [];
  tActive = -Infinity;
  constructor(public td: number, public scale: number) {}
  tail() { return this.buf.length ? this.buf[this.buf.length - 1] : null; }
  active(time: number) { return this.td >= TD_WIRE && time - this.tActive < 4 * this.scale; }
  seed(time: number, wave0: number, wave1: number) { this.buf = [[time, wave0, wave1]]; this.bps = []; this.tActive = -Infinity; }
  at(time: number): [number, number] {
    const history = this.buf, count = history.length;
    if (count === 0) return [0, 0];
    if (time <= history[0][0]) return [history[0][1], history[0][2]];
    if (time >= history[count - 1][0]) return [history[count - 1][1], history[count - 1][2]];
    let lowerIndex = 0, upperIndex = count;
    while (lowerIndex < upperIndex) { const middleIndex = (lowerIndex + upperIndex) >> 1; if (history[middleIndex][0] <= time) lowerIndex = middleIndex + 1; else upperIndex = middleIndex; }
    const [timeBefore, wave0Before, wave1Before] = history[lowerIndex - 1], [timeAfter, wave0After, wave1After] = history[lowerIndex], fraction = (time - timeBefore) / (timeAfter - timeBefore);
    return [wave0Before + fraction * (wave0After - wave0Before), wave1Before + fraction * (wave1After - wave1Before)];
  }
  push(time: number, wave0: number, wave1: number) {
    const history = this.buf;
    const last = history[history.length - 1];
    if (last && time <= last[0]) { history[history.length - 1] = [last[0], wave0, wave1]; return; }
    history.push([time, wave0, wave1]);
    const count = history.length, waves = [wave0, wave1];
    if (count >= 2) {
      // activity: the change over one line delay at the present rate is above 0.1 %
      const previous = history[count - 2];
      for (let waveIndex = 0; waveIndex < 2; waveIndex++) if (Math.abs(waves[waveIndex] - previous[1 + waveIndex]) / (time - previous[0]) * this.scale > 1e-3 * (Math.max(Math.abs(waves[waveIndex]), Math.abs(previous[1 + waveIndex])) + 1e-3)) { this.tActive = time; break; }
    }
    if (count >= 3) {
      const [timeOlder, ...wavesOlder] = history[count - 3], [timeBefore, ...wavesBefore] = history[count - 2], [timeLatest, ...wavesLatest] = history[count - 1];
      // a corner: the slope changes by more than 20 % and the kink is visible over the longer of the two steps
      const maxInterval = Math.max(timeLatest - timeBefore, timeBefore - timeOlder);
      let corner = false;
      for (let waveIndex = 0; waveIndex < 2 && !corner; waveIndex++) {
        const firstSlope = (wavesBefore[waveIndex] - wavesOlder[waveIndex]) / (timeBefore - timeOlder), secondSlope = (wavesLatest[waveIndex] - wavesBefore[waveIndex]) / (timeLatest - timeBefore), slopeChange = Math.abs(secondSlope - firstSlope);
        const magnitude = Math.max(Math.abs(wavesOlder[waveIndex]), Math.abs(wavesBefore[waveIndex]), Math.abs(wavesLatest[waveIndex]));
        corner = slopeChange > 0.2 * Math.max(Math.abs(firstSlope), Math.abs(secondSlope)) && slopeChange * maxInterval > 1e-4 * magnitude + 1e-6;
      }
      const breakpointTime = timeBefore + this.td;
      if (corner && this.td >= TD_WIRE && breakpointTime > timeLatest * (1 + 1e-12) + 1e-18 && this.bps.length < TL_MAX_BPS && (!this.bps.length || breakpointTime > this.bps[this.bps.length - 1])) this.bps.push(breakpointTime);
    }
    // queries from now on are at t' - td with t' > t
    const queryTime = time - this.td;
    let droppedCount = 0;
    while (history.length - droppedCount > 3 && history[droppedCount + 1][0] <= queryTime) droppedCount++;
    if (droppedCount) history.splice(0, droppedCount);
    let removedBreakpoints = 0;
    while (removedBreakpoints < this.bps.length && this.bps[removedBreakpoints] <= time) removedBreakpoints++;
    if (removedBreakpoints) this.bps.splice(0, removedBreakpoints);
  }
  nextBp(time: number) { for (const breakpoint of this.bps) if (breakpoint > time) return breakpoint; return Infinity; }
}
class TLine extends Dev {
  // len 1 m and z0 50 Ohm when not given (DEVICES_EXT.md, tline_geom.rs defaults for ideal): the JS line was left open
  // without them while the WASM engine ran the default line (the 1.6 parity run)
  spec: ParamSpec = { len: { def: 1 }, z0: { def: 50 }, td: { def: 0, min: 0 }, vf: { def: 0.66 }, r: { def: 0, min: 0 }, g: { def: 0, min: 0 }, rref: { def: 1e-3, min: 0 } };
  perStep = true;
  ok = false; z0 = 50; td = 1e-9;
  hist = new TlHist(1e-9, 1e-9);
  setup() {
    const variant = this.part.variant ?? 'ideal', params = this.p;
    this.ok = false; this.nBranch = 0; this.open = true;
    if (variant !== 'ideal' || params.r > 0 || params.g > 0 || Number(this.part.p?.nseg) > 1) {
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for a ${variant === 'ideal' ? 'lossy' : variant} transmission line (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      return;
    }
    const lineLength = Number(params.len), characteristicImpedance = Number(params.z0);
    if (!(lineLength > 0) || !(characteristicImpedance > 0)) return; // the WASM engine refuses it (E_PARAM in Rust): left open here
    const propagationVelocity = params.td > 0 ? lineLength / params.td : Math.min(1, Math.max(1e-3, Number(params.vf) || 0.66)) * 299792458;
    const propagationDelay = lineLength / propagationVelocity;
    if (!(propagationDelay > 0) || !isFinite(propagationDelay)) return;
    this.ok = true; this.z0 = characteristicImpedance; this.nBranch = 2; this.open = false;
    if (this.td !== propagationDelay) { this.td = propagationDelay; const previousHistory = this.hist; this.hist = new TlHist(propagationDelay, propagationDelay); this.hist.buf = previousHistory.buf; this.hist.bps = []; this.hist.tActive = previousHistory.tActive; }
  }
  waves(context: Ctx): [number, number] {
    const [inputPositiveNode, inputNegativeNode, outputPositiveNode, outputNegativeNode] = this.n, inputCurrent = context.x[this.br], outputCurrent = context.x[this.br + 1];
    return [nv(context, inputPositiveNode) - nv(context, inputNegativeNode) + this.z0 * inputCurrent, nv(context, outputPositiveNode) - nv(context, outputNegativeNode) + this.z0 * outputCurrent];
  }
  /** the delayed wave lies inside this step (a step longer than the delay): its weight on the unknown present wave */
  interp(context: Ctx): number | null {
    const tailPoint = this.hist.tail(), queryTime = context.t - this.hist.td;
    if (tailPoint && queryTime > tailPoint[0] && context.t > tailPoint[0]) return Math.min(1, Math.max(0, (queryTime - tailPoint[0]) / (context.t - tailPoint[0])));
    return null;
  }
  stampA(context: Ctx) {
    if (!this.ok) return;
    // a start without a DC point (at rest): the history starts from the present waves, as tline.rs seeds it at the first DC load
    if (!this.hist.buf.length) { const [inputWave, outputWave] = this.waves(context); this.hist.seed(context.tp ?? context.t, inputWave, outputWave); }
    const [inputPositiveRow, inputNegativeRow, outputPositiveRow, outputNegativeRow] = this.n.map(row), inputBranchRow = this.br, outputBranchRow = this.br + 1, impedance = this.z0;
    // KCL: i1 into A+ out of A-, i2 into B+ out of B-
    at(context, inputPositiveRow, inputBranchRow, 1); at(context, inputNegativeRow, inputBranchRow, -1); at(context, outputPositiveRow, outputBranchRow, 1); at(context, outputNegativeRow, outputBranchRow, -1);
    if (this.p.rref > 0) stG(context, this.n[1], this.n[3], 1 / this.p.rref);
    if (context.dc) {
      // v1 - v2 = 0, i1 + i2 = 0
      at(context, inputBranchRow, inputPositiveRow, 1); at(context, inputBranchRow, inputNegativeRow, -1); at(context, inputBranchRow, outputPositiveRow, -1); at(context, inputBranchRow, outputNegativeRow, 1); at(context, outputBranchRow, inputBranchRow, 1); at(context, outputBranchRow, outputBranchRow, 1);
      return;
    }
    at(context, inputBranchRow, inputPositiveRow, 1); at(context, inputBranchRow, inputNegativeRow, -1); at(context, inputBranchRow, inputBranchRow, -impedance); at(context, outputBranchRow, outputPositiveRow, 1); at(context, outputBranchRow, outputNegativeRow, -1); at(context, outputBranchRow, outputBranchRow, -impedance);
    const interpolationFraction = this.interp(context);
    if (interpolationFraction !== null) {
      // E1 = (1 - a) w2(tail) + a w2(t), E2 = (1 - a) w1(tail) + a w1(t), moved to the left side
      at(context, inputBranchRow, outputPositiveRow, -interpolationFraction); at(context, inputBranchRow, outputNegativeRow, interpolationFraction); at(context, inputBranchRow, outputBranchRow, -interpolationFraction * impedance); at(context, outputBranchRow, inputPositiveRow, -interpolationFraction); at(context, outputBranchRow, inputNegativeRow, interpolationFraction); at(context, outputBranchRow, inputBranchRow, -interpolationFraction * impedance);
    }
  }
  stampZ(context: Ctx) {
    if (!this.ok || context.dc) return;
    const interpolationFraction = this.interp(context);
    if (interpolationFraction !== null) { const tailPoint = this.hist.tail()!; context.z[this.br] += (1 - interpolationFraction) * tailPoint[2]; context.z[this.br + 1] += (1 - interpolationFraction) * tailPoint[1]; return; }
    const delayedWaves = this.hist.at(context.t - this.hist.td);
    context.z[this.br] += delayedWaves[1]; context.z[this.br + 1] += delayedWaves[0];
  }
  accept(context: Ctx) {
    if (!this.ok) { this.pinI = [0, 0, 0, 0]; return; }
    const [inputWave, outputWave] = this.waves(context);
    if (context.dc || !this.hist.buf.length) this.hist.seed(context.t, inputWave, outputWave); else this.hist.push(context.t, inputWave, outputWave);
    this.lastT = context.t;
    const inputCurrent = context.x[this.br], outputCurrent = context.x[this.br + 1], referenceCurrent = this.p.rref > 0 ? (nv(context, this.n[1]) - nv(context, this.n[3])) / this.p.rref : 0;
    this.pinI = [inputCurrent, -inputCurrent + referenceCurrent, outputCurrent, -outputCurrent - referenceCurrent];
  }
  nextBreakpoint(time: number) { return this.ok ? this.hist.nextBp(time) : Infinity; }
  /** tline.rs step_limit: the delay while waves travel, nothing for an idle line */
  maxStep() { return this.ok && this.hist.active(this.lastT) ? Math.max(this.hist.td, TD_WIRE) : Infinity; }
  lastT = 0;
  save() { return { b: this.hist.buf.map(point => point.slice()), bps: this.hist.bps.slice(), ta: this.hist.tActive, sc: this.hist.scale }; }
  /** tline.rs give_state: the history of a line of as many sections (one here: j6/tline.ts's state of a one-section line
   *  too, the ideal and the lossy line being one model there), with this line's delay and the old line's activity scale */
  restore(savedState: any) {
    const historyState = savedState && Array.isArray(savedState.h) ? (savedState.h.length === 1 ? savedState.h[0] : null) : savedState;
    if (historyState && Array.isArray(historyState.b)) { this.hist.buf = historyState.b.map((point: number[]) => point.slice()); this.hist.bps = historyState.bps.slice(); this.hist.tActive = historyState.ta; if (typeof historyState.sc === 'number') this.hist.scale = historyState.sc; }
  }
}

/* ------------------------------------------------------------ ldo with real pins (power.rs Ldo) */
/** common.rs FdLim: a forward-difference block whose selected voltage differences (node, reference) move by at most dv0
 *  per Newton iteration, bracketed (an iterate Newton leaves upwards is a lower bound, downwards an upper one; once both
 *  exist the midpoint is taken). The brackets and the last point carry over between solves, as in the Rust block; they
 *  start over at load. Returns the limited voltages; `limited` says whether this iteration limited one (noncon). */
export class JFdLim {
  last: number[]; lo: number[]; hi: number[]; limited = false;
  constructor(public lim: [number, number][], public dv0: number) { this.last = lim.map(() => NaN); this.lo = lim.map(() => -Infinity); this.hi = lim.map(() => Infinity); }
  reset() { this.last.fill(NaN); this.lo.fill(-Infinity); this.hi.fill(Infinity); }
  apply(voltages: number[]) {
    this.limited = false;
    this.lim.forEach(([nodeIndex, referenceIndex], pairIndex) => {
      const difference = voltages[nodeIndex] - voltages[referenceIndex], previousDifference = this.last[pairIndex];
      let limitedDifference = difference;
      if (Number.isFinite(previousDifference)) {
        const differenceStep = difference - previousDifference, withinBrackets = difference > this.lo[pairIndex] && difference < this.hi[pairIndex];
        if (Math.abs(differenceStep) > this.dv0 || !withinBrackets) {
          if (differenceStep > 0) this.lo[pairIndex] = Math.max(this.lo[pairIndex], previousDifference); else this.hi[pairIndex] = Math.min(this.hi[pairIndex], previousDifference);
          limitedDifference = Number.isFinite(this.lo[pairIndex]) && Number.isFinite(this.hi[pairIndex]) ? 0.5 * (this.lo[pairIndex] + this.hi[pairIndex]) : previousDifference + Math.sign(differenceStep) * this.dv0;
          if (this.hi[pairIndex] - this.lo[pairIndex] < 1e-9) { this.lo[pairIndex] = -Infinity; this.hi[pairIndex] = Infinity; }
          this.limited = true;
        } else { this.lo[pairIndex] = -Infinity; this.hi[pairIndex] = Infinity; }
      }
      voltages[nodeIndex] = voltages[referenceIndex] + limitedDifference;
      this.last[pairIndex] = limitedDifference;
    });
  }
}
const LDO_PINS: Record<string, string[]> = {
  fixed3: ['IN', 'GND', 'OUT'], adj3: ['ADJ', 'OUT', 'IN'], en5: ['IN', 'GND', 'EN', 'NC', 'OUT'], en_pg: ['IN', 'OUT', 'EN', 'PG', 'GND'],
  neg3: ['GND', 'IN', 'OUT'], ams1117: ['GND', 'OUT', 'IN'], adj5: ['EN', 'IN', 'GND', 'OUT', 'ADJ'],
};
const smoothstep01 = (input: number) => { const clamped = Math.min(1, Math.max(0, input)); return clamped * clamped * (3 - 2 * clamped); };
class Ldo extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true;
  ok = false;
  // power.rs LdoP
  P: any = {};
  /** block pin of IN, OUT, REF (GND or ADJ), EN, PG / ADJ (adj5), -1 when the variant has none */
  pins: number[] = [];
  nc = -1;
  fd = new JFdLim([[1, 2], [0, 2]], 1);
  lv: number[] = [];
  /** psrr low-pass of the input, the value the last solve used, soft start */
  lpIn = NaN; tOn = -Infinity; wasOn = false; tss = 0;
  cap1 = new JCapState(); cap2 = new JCapState();
  init(): string[] {
    const suppliedParams = this.part.p ?? {}, errors: string[] = [];
    const num = (key: string, defaultValue: number) => { const rawValue = suppliedParams[key]; if (rawValue === undefined || rawValue === null || rawValue === '') return defaultValue; const parsedValue = Number(rawValue); if (!isFinite(parsedValue)) { errors.push(`${this.id}: ${key} = ${JSON.stringify(rawValue)} is not a number.`); return defaultValue; } return parsedValue; };
    const has = (key: string) => suppliedParams[key] !== undefined && suppliedParams[key] !== null && suppliedParams[key] !== '';
    const variant = this.part.variant ?? 'fixed3';
    const pinNames = LDO_PINS[variant];
    this.ok = !!pinNames;
    if (!pinNames) { this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for ldo variant "${variant}" (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }]; this.open = true; return errors; }
    const pinIndex = (pinName: string) => pinNames.indexOf(pinName);
    const adjustable = variant === 'adj3', adjustableFive = variant === 'adj5';
    this.pins = [pinIndex('IN'), pinIndex('OUT'), adjustable ? pinIndex('ADJ') : pinIndex('GND'), pinIndex('EN'), adjustableFive ? pinIndex('ADJ') : pinIndex('PG')];
    this.nc = pinIndex('NC') < this.n.length ? pinIndex('NC') : -1;
    const currentLimit = num('ilim', variant === 'ams1117' ? 1 : 0.6), dropoutVoltage = num('vdo', variant === 'ams1117' || adjustable ? 1.2 : 0.3);
    const outputSetpoint = Math.abs(num('vset', variant === 'neg3' ? 5 : 3.3)), outputResistance = num('rout', 0.02);
    const tempCoefficient = num('tc', 0), tempCoefficient2 = num('tc2', 0), tempDelta = num('temp', 25) - num('tnom', 25);
    let loopPoles: any = null;
    if (has('fu') && !adjustable && !adjustableFive) {
      const openLoopResistance = Math.max(num('rol', 100), outputResistance * 1.0001), dcGain = Math.max(openLoopResistance / outputResistance - 1, 1e-3), unityFrequency = Math.max(num('fu', 1e6), 1);
      loopPoles = { a0: dcGain, fp1: unityFrequency / dcGain, fp2: Math.max(num('fp2', 10 * unityFrequency), 1), rol: openLoopResistance };
    }
    this.P = {
      vset: outputSetpoint, vref: num('vref', adjustableFive ? 1.24 : 1.25), adj: adjustable, gadj: adjustableFive, gm: num('gm', 1e4), neg: variant === 'neg3', hasEn: this.pins[3] >= 0, hasPg: this.pins[4] >= 0 && !adjustableFive,
      venOn: num('ven_on', 1), rout: outputResistance, rdo: Math.max(dropoutVoltage / currentLimit, 1e-3), ilim: currentLimit, iq: num('iq', 50e-6), iadj: num('iadj', 50e-6), lnr: num('lnr', 0) * 1e-3,
      vinNom: num('vin_nom', outputSetpoint + dropoutVoltage + 1), tf: tempCoefficient === 0 && tempCoefficient2 === 0 ? 1 : 1 + 1e-6 * (tempCoefficient * tempDelta + tempCoefficient2 * tempDelta * tempDelta),
      psrr: has('psrr_db') ? Math.pow(10, -num('psrr_db', 60) / 20) : null, ifold: has('ifold') ? Math.max(0, num('ifold', 0)) : null, lp: loopPoles,
    };
    this.tss = Math.max(0, num('tss', 0));
    this.nInternal = loopPoles ? 2 : 0;
    this.fd.reset();
    return errors;
  }
  /** the nets of IN, OUT, REF, EN, PG (0 when missing), then the loop's pole nodes */
  nodes(): number[] {
    const nodeIndices = this.pins.map(pinPosition => (pinPosition >= 0 && pinPosition < this.n.length ? this.n[pinPosition] : 0));
    if (this.P.lp) nodeIndices.push(this.internal[0], this.internal[1]);
    return nodeIndices;
  }
  /** the soft-start factor at time t (a DC solve is the steady state: 1) */
  ss(time: number, dcOperatingPoint = false) { return this.tss > 0 && !dcOperatingPoint ? Math.min(1, Math.max(0, (time - this.tOn) / this.tss)) : 1; }
  /** power.rs ldo_i: currents into [IN, OUT, REF, EN, PG (, pole1, pole2)] at v */
  cur(nodeVoltages: number[], currents: FdOut, inputRippleVoltage: number, softStartFactor: number) {
    const params = this.P, [rawInputVoltage, rawOutputVoltage, rawReferenceVoltage, enableVoltage, powerGoodVoltage] = nodeVoltages, polarity = params.neg ? -1 : 1;
    const inputVoltage = polarity * rawInputVoltage, outputVoltage = polarity * rawOutputVoltage, referenceVoltage = polarity * rawReferenceVoltage;
    let regulationTarget = params.adj ? params.vref : params.vset;
    if (params.tf !== 1) regulationTarget *= params.tf;
    if (params.lnr !== 0) regulationTarget += params.lnr * (inputVoltage - referenceVoltage - params.vinNom);
    if (params.psrr !== null && Number.isFinite(inputRippleVoltage)) regulationTarget += params.psrr * ((inputVoltage - referenceVoltage) - inputRippleVoltage);
    // power good against the final regulated value, not the soft-start ramp (power.rs ldo_i)
    const powerGoodTarget = regulationTarget;
    if (softStartFactor !== 1) regulationTarget *= softStartFactor;
    const currentLimit = params.ifold !== null && regulationTarget > 0 ? params.ifold + (params.ilim - params.ifold) * Math.min(1, Math.max(0, (outputVoltage - referenceVoltage) / regulationTarget)) : params.ilim;
    const loopPoles = nodeVoltages.length > 5 ? params.lp : null;
    // the enable is a comparator: 1 mV wide (power.rs LDO_EN_W)
    const enableDrive = params.hasEn ? sigmoid((enableVoltage - rawReferenceVoltage - params.venOn) / 1e-3) : 1;
    const currentSmoothing = 1e-4 * currentLimit;
    const regulationCurrent = params.gadj ? params.gm * (params.vref - (powerGoodVoltage - rawReferenceVoltage)) : loopPoles ? (polarity * (nodeVoltages[6] - rawReferenceVoltage) - (outputVoltage - referenceVoltage)) / loopPoles.rol : (regulationTarget - (outputVoltage - referenceVoltage)) / params.rout;
    const dropoutCurrent = (inputVoltage - outputVoltage) / params.rdo;
    const requestedPassCurrent = smin2(smin2(regulationCurrent, dropoutCurrent, currentSmoothing), currentLimit, currentSmoothing);
    const sinkCurrentLimit = Math.min(1e-3, 0.05 * params.ilim);
    const overvoltageCurrent = params.gadj ? 0 : 1e-2 * posW(outputVoltage - referenceVoltage - regulationTarget - 0.05, 0.01);
    const quiescentCurrent = params.iq * (posW(inputVoltage - referenceVoltage, 0.2) - posW(inputVoltage - referenceVoltage - 1, 0.2));
    const predischargeCurrent = 1e-6 * (outputVoltage - referenceVoltage);
    const sinkSmoothing = 0.01 * sinkCurrentLimit;
    let passCurrent: number, sourceCurrent: number, signedSinkCurrent: number;
    if (params.adj) {
      const enabledPassRequest = enableDrive * smax2(requestedPassCurrent, -sinkCurrentLimit, 0.1 * sinkCurrentLimit);
      const sourcedCurrent = enabledPassRequest * sigmoid(enabledPassRequest / sinkSmoothing);
      const sunkCurrent = enableDrive * (sinkCurrentLimit * smoothstep01((outputVoltage - referenceVoltage - regulationTarget) / 0.02) + overvoltageCurrent);
      passCurrent = sourcedCurrent - sunkCurrent; sourceCurrent = sourcedCurrent; signedSinkCurrent = 0 - sunkCurrent;
    } else {
      passCurrent = enableDrive * (smax2(requestedPassCurrent, -sinkCurrentLimit, 0.1 * sinkCurrentLimit) - overvoltageCurrent);
      sourceCurrent = passCurrent * sigmoid(passCurrent / sinkSmoothing); signedSinkCurrent = passCurrent - sourceCurrent;
    }
    currents[0] = polarity * (sourceCurrent + quiescentCurrent);
    currents[1] = -polarity * passCurrent + polarity * predischargeCurrent;
    currents[2] = -polarity * quiescentCurrent + polarity * signedSinkCurrent - polarity * predischargeCurrent;
    if (params.adj) {
      const adjustPinCurrent = params.iadj * sigmoid((inputVoltage - referenceVoltage) / 0.2);
      currents[1] = -polarity * passCurrent + polarity * predischargeCurrent - polarity * quiescentCurrent + polarity * adjustPinCurrent;
      currents[2] = -polarity * adjustPinCurrent + polarity * signedSinkCurrent - polarity * predischargeCurrent;
    }
    currents[3] = 0;
    if (params.gadj) { currents[4] = 1e-9 * (powerGoodVoltage - rawReferenceVoltage); currents[2] -= currents[4]; }
    else if (params.hasPg) { const powerGood = sigmoid(((outputVoltage - referenceVoltage) - 0.92 * powerGoodTarget) / 0.01), powerGoodConductance = (1 - powerGood) / 50 + 1e-9; currents[4] = powerGoodConductance * (powerGoodVoltage - rawReferenceVoltage); currents[2] -= currents[4]; }
    else currents[4] = 0;
    if (loopPoles) {
      const pole1Voltage = polarity * (nodeVoltages[5] - rawReferenceVoltage), pole2Voltage = polarity * (nodeVoltages[6] - rawReferenceVoltage);
      const pole1Current = pole1Voltage - loopPoles.a0 * (regulationTarget * (1 + 1 / loopPoles.a0) - (outputVoltage - referenceVoltage)), pole2Current = pole2Voltage - pole1Voltage;
      currents[5] = polarity * pole1Current; currents[6] = polarity * pole2Current; currents[2] -= polarity * (pole1Current + pole2Current);
    }
  }
  stampA(context: Ctx) {
    if (!this.ok) return;
    const nodeIndices = this.nodes();
    if (this.P.hasEn) stG(context, nodeIndices[3], nodeIndices[2], 1e-6);
    if (this.nc >= 0) stG(context, this.n[this.nc], nodeIndices[2], 1e-9);
    if (this.P.lp) { const angularScale = 2 * Math.PI; stG(context, nodeIndices[5], nodeIndices[2], this.cap1.k(context) / (angularScale * this.P.lp.fp1)); stG(context, nodeIndices[6], nodeIndices[2], this.cap2.k(context) / (angularScale * this.P.lp.fp2)); }
  }
  stampZ(context: Ctx) {
    if (!this.ok || !this.P.lp) return;
    const nodeIndices = this.nodes(), angularScale = 2 * Math.PI, pole1Capacitance = 1 / (angularScale * this.P.lp.fp1), pole2Capacitance = 1 / (angularScale * this.P.lp.fp2);
    stI(context, nodeIndices[5], nodeIndices[2], this.cap1.hist(context, pole1Capacitance * this.cap1.v)); stI(context, nodeIndices[6], nodeIndices[2], this.cap2.hist(context, pole2Capacitance * this.cap2.v));
  }
  stampNL(context: Ctx) {
    if (!this.ok) return;
    const nodeIndices = this.nodes(), nodeVoltages = nodeIndices.map(nodeIndex => nv(context, nodeIndex));
    this.fd.apply(nodeVoltages);
    this.lv = nodeVoltages.slice();
    // a DC solve is the steady state (input low-pass = input): no ripple term
    const inputRippleVoltage = context.dc ? NaN : this.lpIn, softStartFactor = this.ss(context.t, !!context.dc);
    // power.rs Ldo: FdLim::fine, the 1e-9 V difference step (the pass element turns over within 5 uV)
    fdStamp(context, nodeIndices, nodeVoltages, (limitedVoltages, outputCurrents) => this.cur(limitedVoltages, outputCurrents, inputRippleVoltage, softStartFactor), 1e-9);
  }
  update(context: Ctx) {
    if (!this.ok) return 0;
    const movement = fdMoved(context, this.nodes(), this.lv);
    return this.fd.limited ? Math.max(movement, 1) : movement;
  }
  accept(context: Ctx) {
    if (!this.ok) { this.pinI = this.n.map(() => 0); return; }
    const nodeIndices = this.nodes(), nodeVoltages = nodeIndices.map(nodeIndex => nv(context, nodeIndex)), branchCurrents = new Array(nodeIndices.length).fill(0), polarity = this.P.neg ? -1 : 1;
    const inputVoltage = polarity * (nodeVoltages[0] - nodeVoltages[2]);
    this.cur(nodeVoltages, branchCurrents, context.dc ? NaN : this.lpIn, this.ss(context.t, !!context.dc));
    // the soft start starts again at every power-up; while the input is down the target is 0 (power.rs Ldo::accept)
    if (this.tss > 0) { const inputUp = inputVoltage >= 1; if (context.dc) this.tOn = inputUp ? -Infinity : Infinity; else if (inputUp && !this.wasOn) this.tOn = context.t; else if (!inputUp) this.tOn = Infinity; this.wasOn = inputUp; }
    if (this.P.psrr !== null) { if (context.dc || !Number.isFinite(this.lpIn)) this.lpIn = inputVoltage; else this.lpIn += (inputVoltage - this.lpIn) * Math.min(1, (context.t - (context.tp ?? context.t)) / 1e-3); }
    if (this.P.lp) {
      const angularScale = 2 * Math.PI, pole1Capacitance = 1 / (angularScale * this.P.lp.fp1), pole2Capacitance = 1 / (angularScale * this.P.lp.fp2), pole1Voltage = nodeVoltages[5] - nodeVoltages[2], pole2Voltage = nodeVoltages[6] - nodeVoltages[2];
      this.cap1.accept(context, pole1Capacitance * pole1Voltage, pole1Capacitance * this.cap1.v, pole1Voltage); this.cap2.accept(context, pole2Capacitance * pole2Voltage, pole2Capacitance * this.cap2.v, pole2Voltage);
      // the pole nodes' current returns through REF inside the part (power.rs pin_currents)
      branchCurrents[2] += branchCurrents[5] + branchCurrents[6];
    }
    const pinCurrents = this.n.map(() => 0);
    for (let blockIndex = 0; blockIndex < 5; blockIndex++) if (this.pins[blockIndex] >= 0 && this.pins[blockIndex] < pinCurrents.length) pinCurrents[this.pins[blockIndex]] += branchCurrents[blockIndex];
    if (this.P.hasEn) { const enableCurrent = (nodeVoltages[3] - nodeVoltages[2]) * 1e-6; pinCurrents[this.pins[3]] += enableCurrent; pinCurrents[this.pins[2]] -= enableCurrent; }
    if (this.nc >= 0) { const ncCurrent = (nv(context, this.n[this.nc]) - nodeVoltages[2]) * 1e-9; pinCurrents[this.nc] += ncCurrent; pinCurrents[this.pins[2]] -= ncCurrent; }
    this.pinI = pinCurrents;
  }
  lte(context: Ctx, lteRecord: LteRec) {
    if (!this.ok || !this.P.lp) return;
    const nodeIndices = this.nodes(), angularScale = 2 * Math.PI, pole1Capacitance = 1 / (angularScale * this.P.lp.fp1), pole2Capacitance = 1 / (angularScale * this.P.lp.fp2);
    this.cap1.rec(context, lteRecord, pole1Capacitance * (nv(context, nodeIndices[5]) - nv(context, nodeIndices[2])), pole1Capacitance * this.cap1.v); this.cap2.rec(context, lteRecord, pole2Capacitance * (nv(context, nodeIndices[6]) - nv(context, nodeIndices[2])), pole2Capacitance * this.cap2.v);
  }
  save() { return { lpIn: this.lpIn, tOn: this.tOn, wasOn: this.wasOn, c: [this.cap1.v, this.cap1.i, this.cap2.v, this.cap2.i], fd: [this.fd.last.slice(), this.fd.lo.slice(), this.fd.hi.slice()] }; }
  restore(savedState: any) {
    if (!savedState) return;
    this.lpIn = savedState.lpIn ?? NaN; this.tOn = savedState.tOn ?? -Infinity; this.wasOn = !!savedState.wasOn;
    if (Array.isArray(savedState.c)) [this.cap1.v, this.cap1.i, this.cap2.v, this.cap2.i] = savedState.c;
    if (Array.isArray(savedState.fd) && savedState.fd[0].length === this.fd.last.length) { this.fd.last = savedState.fd[0].slice(); this.fd.lo = savedState.fd[1].slice(); this.fd.hi = savedState.fd[2].slice(); }
  }
  // a turned-down step keeps the limiter as the solve left it (the Rust FdLim is not part of the step's state)
  snap() { const snapshot: Record<string, unknown> = this.save(); delete snapshot.fd; return snapshot; }
  unsnap(savedState: any) { this.restore(savedState); }
}

/* ------------------------------------------------------------ dc motor (motors.rs DcMotor) */
/** dcmotor (+, -), variants brushed, fan, vibration, gear: the armature is R + L (a branch, its flux an integration state)
 *  with the back-EMF ke w; the rotor speed w is an internal unknown with J dw/dt + b w + T_load(w) = kt i (kt = ke, the
 *  charge J w an integration state). From the datasheet figures: R = v_rated / i_stall, ke = (v_rated - i_noload R) / w0,
 *  b = ke i_noload / w0, J = tau_mech (b + ke^2 / R); a Coulomb load t_load tanh(w / (0.01 w0)) and a fan's k w |w|. The
 *  commutation ripple (ripple > 0, which needs the rotor angle) is not in this engine (E_MODEL). */
class DcMotor extends Dev {
  spec: ParamSpec = {
    v_rated: { def: 12, gt: 0 }, rpm_noload: { def: 3000, gt: 0 }, i_stall: { def: 1, gt: 0 }, i_noload: { def: 0.05, min: 0 }, l: { def: 1e-3, min: 0 },
    tau_mech: { def: 0.05, gt: 0 }, t_load: { def: 0, min: 0 }, gear: { def: 1, gt: 0 }, ripple: { def: 0, min: 0, max: 0.3 }, segments: { def: 3 }, i_max: { def: undefined },
  };
  nBranch = 1; nInternal = 1;
  ok = true;
  R = 12; L = 1e-3; ke = 0; b = 0; J = 0; w0 = 1; gear = 1; tload = 0; fanK = 0; iMax = 2; stallT = 0; warned = false;
  coil = new JCoil(); rot = new JCapState();
  wo = 0;
  setup() {
    const params = this.p, suppliedParams = this.part.p ?? {}, variant = this.part.variant;
    if (Number(params.ripple) > 0) {
      this.ok = false; this.open = true; this.nBranch = 0; this.nInternal = 0;
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for the commutation ripple of ${this.id} (dcmotor ripple), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      return;
    }
    const armatureResistance = params.v_rated / params.i_stall, noLoadSpeed = params.rpm_noload * 2 * Math.PI / 60, noLoadCurrent = params.i_noload;
    this.R = armatureResistance; this.L = params.l; this.w0 = noLoadSpeed;
    this.ke = (params.v_rated - noLoadCurrent * armatureResistance) / noLoadSpeed;
    // a fan's no-load torque is all air load (motors.rs DcMotor::build): it runs rpm_noload at i_noload at v_rated
    this.b = variant === 'fan' ? 0 : this.ke * noLoadCurrent / noLoadSpeed;
    this.J = params.tau_mech * (this.b + this.ke * this.ke / armatureResistance);
    this.gear = variant === 'gear' || (suppliedParams.gear !== undefined && suppliedParams.gear !== null && suppliedParams.gear !== '') ? params.gear : 1;
    this.tload = params.t_load / this.gear;
    this.fanK = variant === 'fan' ? this.ke * noLoadCurrent / (noLoadSpeed * noLoadSpeed) : 0;
    this.iMax = params.i_max ?? 2 * params.i_stall;
    this.nl = this.iter = this.tload !== 0 || this.fanK !== 0;
  }
  get w() { return this.internal[0]; }
  stampA(context: Ctx) {
    if (!this.ok) return;
    const [positiveNode, negativeNode] = this.n, branchRow = this.br, rotorSpeedNode = this.w;
    this.coil.stampA(context, positiveNode, negativeNode, branchRow, this.L);
    // a tiny series resistance keeps an ideal coil well posed at DC (common.rs Coil)
    at(context, branchRow, branchRow, -Math.max(this.R, 1e-6));
    // back-EMF ke w in the armature row, torque kt i in the rotor row
    at(context, branchRow, row(rotorSpeedNode), -this.ke);
    at(context, row(rotorSpeedNode), branchRow, -this.ke);
    stG(context, rotorSpeedNode, 0, this.b + this.rot.k(context) * this.J);
  }
  stampZ(context: Ctx) {
    if (!this.ok) return;
    this.coil.stampZ(context, this.br, this.L);
    stI(context, this.w, 0, this.rot.hist(context, this.J * this.rot.v));
  }
  stampNL(context: Ctx) {
    if (!this.ok) return;
    const rotorSpeed = nv(context, this.w), loadTransitionSpeed = 0.01 * this.w0;
    let loadTorque = 0, loadTorqueDerivative = 0;
    if (this.tload !== 0) { const tanhRatio = Math.tanh(rotorSpeed / loadTransitionSpeed); loadTorque = this.tload * tanhRatio; loadTorqueDerivative = this.tload * (1 - tanhRatio * tanhRatio) / loadTransitionSpeed; }
    const fanTorque = this.fanK * rotorSpeed * Math.abs(rotorSpeed), fanTorqueDerivative = 2 * this.fanK * Math.abs(rotorSpeed);
    stG(context, this.w, 0, loadTorqueDerivative + fanTorqueDerivative);
    stI(context, this.w, 0, loadTorque + fanTorque - (loadTorqueDerivative + fanTorqueDerivative) * rotorSpeed);
    this.wo = rotorSpeed;
  }
  update(context: Ctx) { const rotorSpeed = nv(context, this.w), speedChange = Math.abs(rotorSpeed - this.wo); return speedChange > 1e-6 + 1e-4 * Math.abs(rotorSpeed) ? speedChange : 0; }
  accept(context: Ctx) {
    if (!this.ok) { this.pinI = [0, 0]; return; }
    const armatureCurrent = context.x[this.br], rotorSpeed = nv(context, this.w);
    // the coil's integration state holds the voltage across the inductance itself (without R i and the back-EMF)
    this.coil.i2 = this.coil.i; this.coil.i = armatureCurrent; this.coil.v = this.vL(context);
    this.vab = nv(context, this.n[0]) - nv(context, this.n[1]);
    const previousRotorSpeed = this.rot.v;
    this.rot.accept(context, this.J * rotorSpeed, this.J * this.rot.v, rotorSpeed);
    this.pinI = [armatureCurrent, -armatureCurrent];
    // the shaft angle for the `angle` readout: the trapezoidal integral of the speed over accepted points (motors.rs)
    const elapsed = context.t - (context.tp ?? context.t);
    if (!context.dc && elapsed > 0) this.theta += 0.5 * (rotorSpeed + previousRotorSpeed) * elapsed;
    const rotationalSpeedRpm = rotorSpeed * 60 / (2 * Math.PI) / this.gear, stallInterval = context.t - (context.tp ?? context.t);
    if (!context.dc && Math.abs(armatureCurrent) > 0.8 * this.p.i_stall && Math.abs(rotationalSpeedRpm) < 0.05 * this.w0 * 60 / (2 * Math.PI) / this.gear) this.stallT += stallInterval; else this.stallT = 0;
    if (!this.warned && !context.dc && (this.stallT > 2 || Math.abs(armatureCurrent) > this.iMax)) {
      this.warned = true;
      this.events.push(Math.abs(armatureCurrent) > this.iMax ? `${this.id} current ${Math.abs(armatureCurrent).toPrecision(3)} A is above its rating i_max = ${this.iMax} A.` : `${this.id} is stalled for more than 2 s at ${Math.abs(armatureCurrent).toPrecision(3)} A.`);
    }
  }
  /** the voltage across the armature inductance: V(+) - V(-) - R i - ke w */
  vL(context: Ctx) { return nv(context, this.n[0]) - nv(context, this.n[1]) - Math.max(this.R, 1e-6) * context.x[this.br] - this.ke * nv(context, this.w); }
  vab = 0;
  lte(context: Ctx, lteRecord: LteRec) {
    if (!this.ok) return;
    recState(context, lteRecord, this.L * (context.dc ? this.coil.i : context.x[this.br]), this.vL(context), true);
    this.rot.rec(context, lteRecord, this.J * nv(context, this.w), this.J * this.rot.v);
  }
  theta = 0;
  save() { return [this.coil.i, this.coil.v, this.rot.v, this.rot.i, this.stallT, this.warned ? 1 : 0, this.wo, this.vab, this.theta]; }
  restore(savedState: any) { if (Array.isArray(savedState) && savedState.length >= 8) { [this.coil.i, this.coil.v, this.rot.v, this.rot.i, this.stallT] = savedState; this.warned = !!savedState[5]; this.wo = savedState[6]; this.vab = savedState[7]; if (savedState.length >= 9) this.theta = savedState[8]; } }
  extra() {
    if (!this.ok) return null;
    const rotorSpeed = this.rot.v, armatureCurrent = this.coil.i, shaftTorque = (this.ke * armatureCurrent - this.b * rotorSpeed) * this.gear, mechanicalPower = shaftTorque * rotorSpeed / this.gear, electricalPower = this.vab * armatureCurrent;
    return { rpm: rotorSpeed * 60 / (2 * Math.PI) / this.gear, torque: shaftTorque, p_mech: mechanicalPower, eff: electricalPower > 1e-12 ? Math.min(1, Math.max(0, mechanicalPower / electricalPower)) : 0, angle: this.theta * 180 / Math.PI / this.gear, back_emf: this.ke * rotorSpeed };
  }
}

/* ------------------------------------------------------------ crystal and resonator (osc.rs Bvd) */
/** xtal (x1, x2 [, case1, case2]) and resonator (a, b or in, gnd, out): the Butterworth-Van Dyke model of osc.rs. The
 *  motional branch esr + Lm (a branch from a to an internal node) and Cm to b, the shunt C0 from a to b; fs = freq (1 + ppm
 *  1e-6) / (1 + cm / (2 (c0 + cl))), Lm = 1 / ((2 pi fs)^2 cm). A start-up kick, an EMF i0 Lm pi fs sin(pi t / th) in the
 *  motional branch during the first half period th = 0.5 / fs, gives the oscillator its start (a breakpoint at th); the
 *  step is at most 1 / (40 fs). The 4-pin crystal's case capacitors (ccase) and the 3-pin resonator's load capacitors
 *  (cl_int) each carry 1 nS. The drive level (esr i^2 over a period) is measured and warned above drive_max. */
class Bvd extends Dev {
  spec: ParamSpec = {};
  nBranch = 1; nInternal = 1;
  ok = true; a = 0; b = 0; bpin = 1; esr = 40; Lm = 1e-3; cmv = 7e-15; c0v = 3e-12; fs = 1e6; kick = 0; driveMax = 100e-6;
  extraDef: [number, number, number][] = [];
  cm = new JCapState(); c0 = new JCapState(); ex: JCapState[] = [];
  /** the motional current and the voltage across Lm at the last accepted point (Gear-2: i2) */
  iL = 0; vL = 0; i2 = 0;
  lastCross = -1; period = 0; accI2 = 0; pDrive = 0; iPrev = 0; warned = false;
  init(): string[] {
    const suppliedParams = this.part.p ?? {}, errors: string[] = [];
    const num = (key: string, defaultValue: number) => { const rawValue = suppliedParams[key]; if (rawValue === undefined || rawValue === null || rawValue === '') return defaultValue; const parsedValue = Number(rawValue); if (!isFinite(parsedValue)) { errors.push(`${this.id}: ${key} = ${JSON.stringify(rawValue)} is not a number.`); return defaultValue; } return parsedValue; };
    const isCrystal = this.part.type === 'xtal', variant = this.part.variant;
    const [frequency, esr, shuntCapacitance, motionalCapacitance, loadCapacitance] = isCrystal ? [num('freq', 16e6), num('esr', 40), num('c0', 3e-12), num('cm', 7e-15), num('cl', 18e-12)]
      : [num('freq', 8e6), num('rm', 10), num('c0', 20e-12), num('cm', 2e-12), 0.5 * num('cl_int', 15e-12)];
    const frequencyPpm = isCrystal ? num('ppm', 0) : 0;
    for (const [parameterName, parameterValue] of [['freq', frequency], [isCrystal ? 'esr' : 'rm', esr], ['cm', motionalCapacitance]] as [string, number][]) if (!(parameterValue > 0)) errors.push(`${this.id}: ${parameterName} = ${parameterValue} is invalid. Allowed range: ${parameterName} > 0.`);
    if (errors.length) { this.ok = false; return errors; }
    // osc.rs cm_check: the motional capacitance is a small part of the shunt capacitance (cm < c0 + cl)
    if (!(motionalCapacitance < shuntCapacitance + loadCapacitance)) {
      const formatValue = (value: number) => (value === 0 || (Math.abs(value) >= 1e-3 && Math.abs(value) < 1e6) ? String(Math.round(value * 1e9) / 1e9) : value.toExponential().replace('e+', 'e'));
      const capacitanceLabel = isCrystal ? 'c0 + cl' : 'c0 + cl_int / 2';
      this.ok = false;
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (${this.part.type}) parameter cm = ${formatValue(motionalCapacitance)} must be below ${capacitanceLabel} = ${formatValue(shuntCapacitance + loadCapacitance)}: the motional capacitance is a small part of the shunt capacitance.`, fix: `Set ${this.id} cm below ${formatValue(shuntCapacitance + loadCapacitance)} (crystals have a few fF, ceramic resonators a few pF), or raise c0 or ${isCrystal ? 'cl' : 'cl_int'}.`, severity: 'error' }];
      return errors;
    }
    this.ok = true; this.loadDiags = [];
    this.fs = frequency * (1 + frequencyPpm * 1e-6) / (1 + motionalCapacitance / (2 * (shuntCapacitance + loadCapacitance)));
    this.Lm = 1 / ((2 * Math.PI * this.fs) ** 2 * motionalCapacitance);
    this.esr = esr; this.cmv = motionalCapacitance; this.c0v = shuntCapacitance;
    const threePin = !isCrystal && variant !== '2pin';
    this.a = this.n[0]; this.b = threePin ? this.n[2] : this.n[1]; this.bpin = threePin ? 2 : 1;
    this.extraDef = [];
    if (isCrystal && variant === '4pin') { const caseCapacitance = num('ccase', 0.5e-12); this.extraDef.push([0, 2, caseCapacitance], [1, 3, caseCapacitance]); }
    if (threePin) { const internalLoadCapacitance = num('cl_int', 15e-12); this.extraDef.push([0, 1, internalLoadCapacitance], [2, 1, internalLoadCapacitance]); }
    while (this.ex.length < this.extraDef.length) this.ex.push(new JCapState());
    const startupCurrent = num('i0', 0) > 0 ? num('i0', 0) : 1e-6;
    this.kick = startupCurrent * this.Lm * Math.PI * this.fs;
    this.driveMax = num('drive_max', 100e-6);
    return errors;
  }
  get m() { return this.internal[0]; }
  /** the start-up EMF at time t (none at the DC point) */
  emf(context: Ctx) { const halfPeriod = 0.5 / this.fs; return !context.dc && context.t > 0 && context.t < halfPeriod ? this.kick * Math.sin(Math.PI * context.t / halfPeriod) : 0; }
  stampA(context: Ctx) {
    if (!this.ok) return;
    const firstNodeRow = row(this.a), motionalNodeRow = row(this.m), branchRow = this.br;
    at(context, firstNodeRow, branchRow, 1); at(context, motionalNodeRow, branchRow, -1); at(context, branchRow, firstNodeRow, 1); at(context, branchRow, motionalNodeRow, -1);
    at(context, branchRow, branchRow, -(Math.max(this.esr, 1e-6) + ag0(context) * this.Lm));
    stG(context, this.m, this.b, this.cm.k(context) * this.cmv);
    stG(context, this.a, this.b, this.c0.k(context) * this.c0v);
    this.extraDef.forEach(([pinA, pinB, capacitance], capacitorIndex) => stG(context, this.n[pinA], this.n[pinB], this.ex[capacitorIndex].k(context) * capacitance + 1e-9));
  }
  stampZ(context: Ctx) {
    if (!this.ok) return;
    // V(a) - V(m) - esr i - (ag0 Lm i + hist) = emf
    context.z[this.br] += qhist(context, this.Lm * this.iL, this.Lm * this.i2, this.vL) + this.emf(context);
    stI(context, this.m, this.b, this.cm.hist(context, this.cmv * this.cm.v));
    stI(context, this.a, this.b, this.c0.hist(context, this.c0v * this.c0.v));
    this.extraDef.forEach(([pinA, pinB, capacitance], capacitorIndex) => stI(context, this.n[pinA], this.n[pinB], this.ex[capacitorIndex].hist(context, capacitance * this.ex[capacitorIndex].v)));
  }
  /** the voltage across Lm at the solution: V(a) - V(m) - esr i - emf */
  vLm(context: Ctx) { return nv(context, this.a) - nv(context, this.m) - Math.max(this.esr, 1e-6) * context.x[this.br] - this.emf(context); }
  nextBreakpoint(time: number) { const halfPeriod = 0.5 / this.fs; return this.ok && time < halfPeriod ? halfPeriod : Infinity; }
  maxStep() { return this.ok ? 1 / (40 * this.fs) : Infinity; }
  accept(context: Ctx) {
    if (!this.ok) { this.pinI = this.n.map(() => 0); return; }
    const motionalCurrent = context.x[this.br];
    const motionalNodeVoltage = nv(context, this.m) - nv(context, this.b), shuntVoltage = nv(context, this.a) - nv(context, this.b);
    this.vL = this.vLm(context); this.i2 = this.iL; this.iL = motionalCurrent;
    this.cm.accept(context, this.cmv * motionalNodeVoltage, this.cmv * this.cm.v, motionalNodeVoltage);
    this.c0.accept(context, this.c0v * shuntVoltage, this.c0v * this.c0.v, shuntVoltage);
    const pinCurrents = this.n.map(() => 0);
    pinCurrents[0] += motionalCurrent + this.c0.i; pinCurrents[this.bpin] -= motionalCurrent + this.c0.i;
    this.extraDef.forEach(([pinA, pinB, capacitance], capacitorIndex) => {
      const capacitorVoltage = nv(context, this.n[pinA]) - nv(context, this.n[pinB]), capacitorState = this.ex[capacitorIndex];
      capacitorState.accept(context, capacitance * capacitorVoltage, capacitance * capacitorState.v, capacitorVoltage);
      const capacitorCurrent = capacitorState.i + 1e-9 * capacitorVoltage; pinCurrents[pinA] += capacitorCurrent; pinCurrents[pinB] -= capacitorCurrent;
    });
    this.pinI = pinCurrents;
    if (context.dc) return;
    // osc.rs accept: the period from the rising zero crossings of the motional current, the drive level esr i^2 over it
    const elapsed = context.t - (context.tp ?? context.t);
    this.accI2 += 0.5 * (motionalCurrent * motionalCurrent + this.iPrev * this.iPrev) * elapsed;
    if (this.iPrev < 0 && motionalCurrent >= 0 && elapsed > 0) {
      const crossingTime = (context.tp ?? context.t) + elapsed * (-this.iPrev) / (motionalCurrent - this.iPrev);
      if (this.lastCross > 0) {
        this.period = crossingTime - this.lastCross;
        this.pDrive = this.esr * this.accI2 / this.period;
        if (!this.warned && this.pDrive > this.driveMax) { this.warned = true; this.events.push(`${this.id} drive level ${this.pDrive.toPrecision(3)} W is above its rating drive_max = ${this.driveMax} W.`); }
      }
      this.lastCross = crossingTime; this.accI2 = 0;
    }
    this.iPrev = motionalCurrent;
  }
  lte(context: Ctx, lteRecord: LteRec) {
    if (!this.ok) return;
    recState(context, lteRecord, this.Lm * (context.dc ? this.iL : context.x[this.br]), this.vLm(context), true);
    this.cm.rec(context, lteRecord, this.cmv * (nv(context, this.m) - nv(context, this.b)), this.cmv * this.cm.v);
    this.c0.rec(context, lteRecord, this.c0v * (nv(context, this.a) - nv(context, this.b)), this.c0v * this.c0.v);
    this.extraDef.forEach(([pinA, pinB, capacitance], capacitorIndex) => this.ex[capacitorIndex].rec(context, lteRecord, capacitance * (nv(context, this.n[pinA]) - nv(context, this.n[pinB])), capacitance * this.ex[capacitorIndex].v));
  }
  save() { return { s: [this.iL, this.vL, this.i2, this.cm.v, this.cm.i, this.c0.v, this.c0.i], e: this.ex.map(capacitorState => [capacitorState.v, capacitorState.i]), m: [this.lastCross, this.period, this.accI2, this.pDrive, this.iPrev, this.warned ? 1 : 0] }; }
  restore(savedState: any) {
    if (!savedState || !Array.isArray(savedState.s)) return;
    [this.iL, this.vL, this.i2, this.cm.v, this.cm.i, this.c0.v, this.c0.i] = savedState.s;
    if (Array.isArray(savedState.e)) savedState.e.forEach((capacitorState: number[], capacitorIndex: number) => { if (this.ex[capacitorIndex]) [this.ex[capacitorIndex].v, this.ex[capacitorIndex].i] = capacitorState; });
    if (Array.isArray(savedState.m)) { [this.lastCross, this.period, this.accI2, this.pDrive, this.iPrev] = savedState.m; this.warned = !!savedState.m[5]; }
  }
  extra() { return this.ok ? { f_osc: this.period > 0 ? 1 / this.period : 0, p_drive: this.pDrive } : null; }
}

/* ------------------------------------------------------------ solar cell (sensors.rs Solar) */
/** solar (+, -): the single-diode model of sensors.rs. The photocurrent isc g / 1000 into an internal junction node, the
 *  junction (common.rs Led: i0 (exp(v / (n cells Vt)) - 1) with the linear continuation of exp_lim above 80, the reverse
 *  side flat below -5 n Vt, 1 pS and gmin across) and the shunt rsh from it to -, the series rs to +. i0 = isc / (exp(voc /
 *  (n Vt)) - 1); with temp / tnom / tc_isc / tc_voc set, isc and voc move by their coefficients and n with the absolute
 *  temperature. */
class Solar extends Dev {
  spec: ParamSpec = { isc: { def: 0.1 }, voc: { def: 0.6 }, n: { def: 1.3 }, cells: { def: 1 }, rs: { def: 0.1 }, rsh: { def: 1e3, gt: 0 }, g: { def: 1000 },
    temp: { def: undefined }, tnom: { def: undefined }, tc_isc: { def: undefined }, tc_voc: { def: undefined } };
  nl = true; iter = true; nInternal = 1;
  is = 1e-9; vte = 0.03; vcrit = 0.6; vd = 0; jd = 0; gd = 0; iph = 0.1;
  setup() {
    const params = this.p, suppliedParams = this.part.p ?? {};
    let shortCircuitCurrent = params.isc, openCircuitVoltage = params.voc, idealityFactor = params.n;
    if (['temp', 'tnom', 'tc_isc', 'tc_voc'].some(key => suppliedParams[key] !== undefined && suppliedParams[key] !== null && suppliedParams[key] !== '')) {
      const temperature = params.temp ?? 25, nominalTemperature = params.tnom ?? 25, temperatureDelta = temperature - nominalTemperature;
      shortCircuitCurrent *= 1 + 0.01 * (params.tc_isc ?? 0) * temperatureDelta; openCircuitVoltage *= 1 + 0.01 * (params.tc_voc ?? 0) * temperatureDelta; idealityFactor *= (temperature + 273.15) / (nominalTemperature + 273.15);
    }
    this.is = shortCircuitCurrent / (Math.exp(openCircuitVoltage / (idealityFactor * VT)) - 1);
    this.vte = idealityFactor * params.cells * VT;
    this.vcrit = this.vte * Math.log(this.vte / (Math.SQRT2 * this.is));
    this.iph = shortCircuitCurrent * params.g / 1000;
  }
  get j() { return this.internal[0]; }
  /** common.rs Led::iv plus gmin */
  iv(junctionVoltage: number): [number, number] {
    if (junctionVoltage < -5 * this.vte) return [-this.is + 1e-12 * junctionVoltage + 1e-12 * junctionVoltage, 2e-12];
    const normalizedVoltage = junctionVoltage / this.vte, exponential = normalizedVoltage > 80 ? Math.exp(80) * (1 + normalizedVoltage - 80) : Math.exp(normalizedVoltage), exponentialDerivative = normalizedVoltage > 80 ? Math.exp(80) : exponential;
    return [this.is * (exponential - 1) + 1e-12 * junctionVoltage + 1e-12 * junctionVoltage, this.is * exponentialDerivative / this.vte + 2e-12];
  }
  stampA(context: Ctx) {
    stG(context, this.n[0], this.j, 1 / Math.max(this.p.rs, 1e-6));
    stG(context, this.j, this.n[1], 1 / this.p.rsh);
  }
  stampZ(context: Ctx) { stI(context, this.n[1], this.j, this.iph); }
  stampNL(context: Ctx) {
    const [diodeCurrent, diodeConductance] = this.iv(this.vd);
    this.jd = diodeCurrent; this.gd = diodeConductance;
    stG(context, this.j, this.n[1], diodeConductance); stI(context, this.j, this.n[1], diodeCurrent - diodeConductance * this.vd);
  }
  update(context: Ctx) {
    const newJunctionVoltage = nv(context, this.j) - nv(context, this.n[1]), previousJunctionVoltage = this.vd;
    const limitedVoltage = pnjlim(newJunctionVoltage, previousJunctionVoltage, this.vte, this.vcrit);
    this.vd = limitedVoltage;
    if (limitedVoltage !== newJunctionVoltage) return Math.max(Math.abs(limitedVoltage - previousJunctionVoltage), 1e-6);
    const voltageDifference = newJunctionVoltage - previousJunctionVoltage;
    if (Math.abs(voltageDifference) > 1e-3 * Math.max(Math.abs(newJunctionVoltage), Math.abs(previousJunctionVoltage)) + 1e-6) return Math.abs(voltageDifference);
    // common.rs Led::converged
    const predictedDiodeCurrent = this.jd + this.gd * voltageDifference;
    return Math.abs(predictedDiodeCurrent - this.jd) > 1e-3 * Math.max(Math.abs(predictedDiodeCurrent), Math.abs(this.jd)) + 1e-12 ? Math.abs(voltageDifference) + 1e-9 : 0;
  }
  pw = 0;
  accept(context: Ctx) { const outputCurrent = (nv(context, this.n[0]) - nv(context, this.j)) / Math.max(this.p.rs, 1e-6); this.pinI = [outputCurrent, -outputCurrent]; this.pw = -(nv(context, this.n[0]) - nv(context, this.n[1])) * outputCurrent; }
  save() { return this.vd; }
  restore(savedState: any) { if (typeof savedState === 'number') this.vd = savedState; }
  extra() { return { g: this.p.g, p: this.pw }; }
}

/* ------------------------------------------------------------ thermal resistors (thermal.rs ThermR: pptc, ntc, ptc, rtd) */
/** R(T) with its own heat: the rise over ambient is an internal unknown T with Cth dT/dt + T / Rth = P (the charge Cth T
 *  an integration state), P = v^2 / R(T) (a PPTC's hot zone scales it by (1 + x^8)^(0.85 / 8), x = |i| / i_ttrip), the
 *  temperature moved at most 20 K per Newton iteration. Laws as thermal.rs Law::r: NTC beta (or Steinhart-Hart), switching
 *  PTC, linear PTC (KTY), Callendar-Van Dusen RTD, polyfuse log R = log r_ref + s (T - 25) + 5 ln 10 sigmoid((T - t_sw) / 3).
 *  A PPTC's first trip (R above 100 r_ref) makes its cold resistance the post-trip one for the rest of the run. */
const TH_K0 = 273.15;
class ThermR extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; nInternal = 1;
  law: any = null; rth = 1; cth = 1; tamb = 25; pmax = Infinity; vmax = Infinity; pptc: number | null = null; rPost = 0; trippedOnce = false; hot: number | null = null;
  tLast = 25; warned = false; cs = new JCapState(); tl0 = 25; built = false;
  init(): string[] {
    const suppliedParams = this.part.p ?? {}, errors: string[] = [], variant = this.part.variant, kind = this.part.type;
    const num = (key: string, defaultValue: number) => { const rawValue = suppliedParams[key]; if (rawValue === undefined || rawValue === null || rawValue === '') return defaultValue; const parsedValue = Number(rawValue); if (!isFinite(parsedValue)) { errors.push(`${this.id}: ${key} = ${JSON.stringify(rawValue)} is not a number.`); return defaultValue; } return parsedValue; };
    const has = (key: string) => suppliedParams[key] !== undefined && suppliedParams[key] !== null && suppliedParams[key] !== '';
    this.tamb = num('t_amb', 25);
    let dissipation: number, thermalTimeConstant: number;
    this.pptc = null; this.hot = null; this.pmax = Infinity; this.vmax = Infinity;
    if (kind === 'ntc') {
      const inrushCurrentLimiter = variant === 'icl';
      this.law = { k: 'ntc', r25: num('r25', inrushCurrentLimiter ? 5 : 10000), beta: num('beta', inrushCurrentLimiter ? 2800 : 3950), tref: num('t_ref', 25), sh: [num('sh_a', 0), num('sh_b', 0), num('sh_c', 0)] };
      dissipation = num('dissipation', inrushCurrentLimiter ? 0.012 : 2e-3); thermalTimeConstant = num('tau', inrushCurrentLimiter ? 60 : 10); this.pmax = num('pmax', inrushCurrentLimiter ? 2.5 : 0.2);
    } else if (kind === 'ptc') {
      if (variant === 'linear') this.law = { k: 'ptclin', r25: num('r25', 1000), a: num('alpha', 7.88e-3), b: num('beta2', 1.937e-5) };
      else { const referenceResistance25 = num('r25', 100); this.law = { k: 'ptcsw', r25: referenceResistance25, tc: num('t_c', 80), slope: num('slope', 0.15), rmax: num('r_max_ratio', 1e4) * referenceResistance25 }; }
      dissipation = num('dissipation', 5e-3); thermalTimeConstant = num('tau', 20);
    } else if (kind === 'rtd') {
      const ni1000Variant = variant === 'ni1000';
      this.law = { k: 'rtd', r0: num('r0', variant === 'pt1000' || ni1000Variant ? 1000 : 100), a: num('cvd_a', ni1000Variant ? 5.485e-3 : 3.9083e-3), b: num('cvd_b', ni1000Variant ? 6.65e-6 : -5.775e-7), c: num('cvd_c', ni1000Variant ? 0 : -4.183e-12) };
      dissipation = num('dissipation', 2e-3); thermalTimeConstant = num('tau', 3);
    } else {
      const holdCurrent = num('ihold', 0.5), tripCurrent = num('itrip', 1), minimumResistance = num('r_min', 0.15), r1MaximumResistance = num('r1max', 0.6);
      const maximumResistance = num('rmax', Math.min(1.8 * minimumResistance, r1MaximumResistance)), referenceResistance = 0.5 * (minimumResistance + maximumResistance), switchingTemperature = num('t_sw', 125), tripTime = num('t_trip', 0.1);
      const hotTripCurrent = num('i_ttrip', 8 * tripCurrent), heatingCurrent = 0.5 * (holdCurrent + tripCurrent), switchingSpan = switchingTemperature - 6 - 25;
      const resistanceRise = has('pd') ? Math.max(1, num('pd', 0) * switchingSpan / ((switchingTemperature - 25) * heatingCurrent * heatingCurrent * referenceResistance)) : Math.max(1, num('r_rise', 2.2));
      const logResistanceSlope = Math.log(resistanceRise) / switchingSpan, thermalResistance = switchingSpan / (heatingCurrent * heatingCurrent * referenceResistance * resistanceRise);
      this.law = { k: 'pptc', rref: referenceResistance, tsw: switchingTemperature, s: logResistanceSlope };
      const integrationSteps = 400, integrationUpperTemperature = switchingTemperature - 3;
      let heatingIntegral = 0;
      for (let stepIndex = 0; stepIndex < integrationSteps; stepIndex++) {
        const temperature = 25 + (stepIndex + 0.5) * (integrationUpperTemperature - 25) / integrationSteps, netHeatingPower = hotTripCurrent * hotTripCurrent * this.r(temperature)[0] * hotZone(1)[0] - (temperature - 25) / thermalResistance;
        if (netHeatingPower <= 0) { heatingIntegral = NaN; break; }
        heatingIntegral += (integrationUpperTemperature - 25) / integrationSteps / netHeatingPower;
      }
      const thermalCapacitance = Number.isFinite(heatingIntegral) && heatingIntegral > 0 ? tripTime / heatingIntegral : hotTripCurrent * hotTripCurrent * referenceResistance * tripTime / (switchingTemperature - 25);
      dissipation = 1 / thermalResistance; thermalTimeConstant = thermalCapacitance * thermalResistance; this.vmax = num('vmax', 15); this.pptc = referenceResistance;
      this.rPost = 0.5 * (maximumResistance + r1MaximumResistance); this.hot = hotTripCurrent;
    }
    this.rth = 1 / dissipation; this.cth = thermalTimeConstant / this.rth;
    // the first build starts cold; a later edit keeps the linearisation and a PPTC's trip (thermal.rs update keeps the state)
    if (!this.built) { this.tLast = this.tamb; this.trippedOnce = false; this.built = true; }
    else if (this.trippedOnce && this.law.k === 'pptc') { this.law = { ...this.law, rref: this.rPost }; this.pptc = this.rPost; }
    return errors;
  }
  /** thermal.rs Law::r: (R, dR/dT) at T (degC) */
  r(temperature: number): [number, number] {
    const law = this.law;
    switch (law.k) {
      case 'ntc': {
        const absoluteTemperature = Math.max(temperature + TH_K0, 1), steinhartHart = law.sh;
        if (steinhartHart[1] !== 0) {
          let logResistance = Math.log(law.r25 * Math.exp(law.beta * (1 / absoluteTemperature - 1 / (law.tref + TH_K0))));
          for (let iterationIndex = 0; iterationIndex < 30; iterationIndex++) { const polynomialValue = steinhartHart[2] * logResistance * logResistance * logResistance + steinhartHart[1] * logResistance + steinhartHart[0] - 1 / absoluteTemperature, polynomialDerivative = 3 * steinhartHart[2] * logResistance * logResistance + steinhartHart[1], logCorrection = polynomialValue / polynomialDerivative; logResistance -= logCorrection; if (Math.abs(logCorrection) < 1e-12) break; }
          const resistance = Math.exp(logResistance);
          return [resistance, resistance * (-(1 / (absoluteTemperature * absoluteTemperature)) / (3 * steinhartHart[2] * logResistance * logResistance + steinhartHart[1]))];
        }
        const resistance = law.r25 * Math.exp(law.beta * (1 / absoluteTemperature - 1 / (law.tref + TH_K0)));
        return [resistance, -resistance * law.beta / (absoluteTemperature * absoluteTemperature)];
      }
      case 'ptcsw': {
        const minimumSwitchingResistance = law.r25 * Math.exp(-0.01 * (law.tc - 25)), lowTemperatureResistance = law.r25 * Math.exp(-0.01 * (temperature - 25)), highTemperatureResistance = 2 * minimumSwitchingResistance * Math.exp(law.slope * (temperature - law.tc));
        const logLowResistance = Math.log(lowTemperatureResistance), logHighResistance = Math.log(highTemperatureResistance), smoothingWidth = 0.2, highBranchWeight = sigmoid((logHighResistance - logLowResistance) / smoothingWidth);
        const blendedLogResistance = Math.max(logLowResistance, logHighResistance) + smoothingWidth * softplus(-Math.abs(logHighResistance - logLowResistance) / smoothingWidth), blendedLogDerivative = (1 - highBranchWeight) * -0.01 + highBranchWeight * law.slope;
        const logMaximumResistance = Math.log(law.rmax), saturationWeight = sigmoid((blendedLogResistance - logMaximumResistance) / smoothingWidth), logResistance = Math.min(blendedLogResistance, logMaximumResistance) - smoothingWidth * softplus(-Math.abs(blendedLogResistance - logMaximumResistance) / smoothingWidth);
        const resistance = Math.exp(logResistance);
        return [resistance, resistance * (1 - saturationWeight) * blendedLogDerivative];
      }
      case 'ptclin': { const temperatureDelta = temperature - 25; return [law.r25 * (1 + law.a * temperatureDelta + law.b * temperatureDelta * temperatureDelta), law.r25 * (law.a + 2 * law.b * temperatureDelta)]; }
      case 'rtd': {
        const cubicCoefficient = temperature < 0 ? law.c : 0;
        const resistance = law.r0 * (1 + law.a * temperature + law.b * temperature * temperature + cubicCoefficient * (temperature - 100) * temperature * temperature * temperature), resistanceDerivative = law.r0 * (law.a + 2 * law.b * temperature + cubicCoefficient * (4 * temperature * temperature * temperature - 300 * temperature * temperature));
        return [Math.max(resistance, 1e-6), resistanceDerivative];
      }
      default: {
        const switchWeight = sigmoid((temperature - law.tsw) / 3), naturalLogTenFactor = 5 * Math.LN10, resistance = law.rref * Math.exp(naturalLogTenFactor * switchWeight + law.s * (temperature - 25));
        return [resistance, resistance * (naturalLogTenFactor * switchWeight * (1 - switchWeight) / 3 + law.s)];
      }
    }
  }
  get tn() { return this.internal[0]; }
  static tclamp(temperature: number) { return Math.min(2000, Math.max(-270, temperature)); }
  stampA(context: Ctx) { stG(context, this.tn, 0, 1 / this.rth + this.cs.k(context) * this.cth); }
  stampZ(context: Ctx) { stI(context, this.tn, 0, this.cs.hist(context, this.cth * this.cs.v)); }
  stampNL(context: Ctx) {
    const [positiveNode, negativeNode] = this.n, temperatureRow = this.tn;
    let temperature = this.tamb + nv(context, temperatureRow);
    const temperatureChange = temperature - this.tLast;
    this.lim = false;
    if (Math.abs(temperatureChange) > 20) { temperature = this.tLast + 20 * Math.sign(temperatureChange); this.lim = true; }
    temperature = ThermR.tclamp(temperature);
    this.tLast = temperature;
    const [resistance, resistanceDerivative] = this.r(temperature), conductance = 1 / resistance, conductanceDerivative = -resistanceDerivative / (resistance * resistance), terminalVoltage = nv(context, positiveNode) - nv(context, negativeNode);
    stG(context, positiveNode, negativeNode, conductance);
    const thermalVoltageCoupling = terminalVoltage * conductanceDerivative;
    const matrix = context.A, matrixStride = context.S;
    if (positiveNode > 0 && temperatureRow > 0) { const matrixIndex = (positiveNode - 1) * matrixStride + temperatureRow - 1; matrix[matrixIndex] += thermalVoltageCoupling; gw(matrix, matrixIndex); }
    if (negativeNode > 0 && temperatureRow > 0) { const matrixIndex = (negativeNode - 1) * matrixStride + temperatureRow - 1; matrix[matrixIndex] -= thermalVoltageCoupling; gw(matrix, matrixIndex); }
    const temperatureRise = temperature - this.tamb;
    stI(context, positiveNode, negativeNode, -thermalVoltageCoupling * temperatureRise);
    let dissipatedPower = terminalVoltage * terminalVoltage * conductance, powerVoltageDerivative = 2 * terminalVoltage * conductance, powerTemperatureDerivative = terminalVoltage * terminalVoltage * conductanceDerivative;
    if (this.hot !== null) {
      const normalizedCurrent = Math.abs(terminalVoltage * conductance) / this.hot, [hotZoneFactor, hotZoneDerivative] = hotZone(normalizedCurrent), currentVoltageDerivative = Math.sign(terminalVoltage) * conductance / this.hot, currentTemperatureDerivative = Math.abs(terminalVoltage) * conductanceDerivative / this.hot;
      const unscaledPower = dissipatedPower, unscaledPowerVoltageDerivative = powerVoltageDerivative, unscaledPowerTemperatureDerivative = powerTemperatureDerivative;
      dissipatedPower = unscaledPower * hotZoneFactor; powerVoltageDerivative = unscaledPowerVoltageDerivative * hotZoneFactor + unscaledPower * hotZoneDerivative * currentVoltageDerivative; powerTemperatureDerivative = unscaledPowerTemperatureDerivative * hotZoneFactor + unscaledPower * hotZoneDerivative * currentTemperatureDerivative;
    }
    if (positiveNode > 0) { const matrixIndex = (temperatureRow - 1) * matrixStride + positiveNode - 1; matrix[matrixIndex] -= powerVoltageDerivative; gw(matrix, matrixIndex); }
    if (negativeNode > 0) { const matrixIndex = (temperatureRow - 1) * matrixStride + negativeNode - 1; matrix[matrixIndex] += powerVoltageDerivative; gw(matrix, matrixIndex); }
    { const matrixIndex = (temperatureRow - 1) * matrixStride + temperatureRow - 1; matrix[matrixIndex] -= powerTemperatureDerivative; gw(matrix, matrixIndex); }
    context.z[temperatureRow - 1] += dissipatedPower - powerVoltageDerivative * terminalVoltage - powerTemperatureDerivative * temperatureRise;
  }
  lim = false;
  update(context: Ctx) { const temperatureMovement = Math.abs(this.tamb + nv(context, this.tn) - this.tLast); return this.lim ? Math.max(temperatureMovement, 1e-3) : temperatureMovement < 1e-3 ? 0 : temperatureMovement; }
  accept(context: Ctx) {
    const temperature = this.tamb + nv(context, this.tn), terminalVoltage = nv(context, this.n[0]) - nv(context, this.n[1]), [resistance] = this.r(ThermR.tclamp(temperature)), dissipatedPower = terminalVoltage * terminalVoltage / resistance;
    this.cs.accept(context, this.cth * nv(context, this.tn), this.cth * this.cs.v, nv(context, this.tn));
    this.pinI = [terminalVoltage / resistance, -terminalVoltage / resistance];
    if (!this.warned && dissipatedPower > this.pmax) { this.warned = true; this.events.push(`${this.id} power ${dissipatedPower.toPrecision(3)} W is above its rating pmax = ${this.pmax} W.`); }
    if (!this.warned && Math.abs(terminalVoltage) > this.vmax) { this.warned = true; this.events.push(`${this.id} voltage ${Math.abs(terminalVoltage).toPrecision(3)} V is above its rating vmax = ${this.vmax} V.`); }
    // a PPTC's first trip: from now on its cold resistance is the post-trip one
    if (this.pptc !== null && this.law.k === 'pptc' && !this.trippedOnce && resistance > 100 * this.pptc) {
      this.trippedOnce = true; this.law = { ...this.law, rref: this.rPost }; this.pptc = this.rPost; this.changed = true;
    }
    this.tl0 = temperature;
  }
  lte(context: Ctx, lteRecord: LteRec) { this.cs.rec(context, lteRecord, this.cth * nv(context, this.tn), this.cth * this.cs.v); }
  save() { return [this.cs.v, this.cs.i, this.tLast, this.trippedOnce ? 1 : 0, this.warned ? 1 : 0, this.tl0]; }
  restore(savedState: any) {
    if (!Array.isArray(savedState) || savedState.length < 6) return;
    [this.cs.v, this.cs.i, this.tLast] = savedState; this.warned = !!savedState[4]; this.tl0 = savedState[5];
    if (savedState[3] && !this.trippedOnce && this.law?.k === 'pptc') { this.trippedOnce = true; this.law = { ...this.law, rref: this.rPost }; this.pptc = this.rPost; }
  }
  // a turned-down step keeps the linearisation temperature as the solve left it (thermal.rs t_last is not step state)
  snap() { return [this.save(), this.tLast]; }
  unsnap(savedState: any) { const linearisationTemperature = this.tLast; this.restore(savedState[0]); this.tLast = linearisationTemperature; }
  extra(): Record<string, number> {
    const temperature = this.tl0, resistance = this.r(ThermR.tclamp(temperature))[0];
    return this.pptc !== null ? { T: temperature, r: resistance, tripped: resistance > 100 * this.pptc ? 1 : 0 } : { T: temperature, r: resistance };
  }
}
/** thermal.rs hot_zone: (1 + x^8)^(q / 8) and its derivative, q = 0.85 */
function hotZone(normalizedCurrent: number): [number, number] {
  const exponent = 0.85, eighthPower = normalizedCurrent ** 8;
  return [(1 + eighthPower) ** (exponent / 8), exponent * normalizedCurrent ** 7 * (1 + eighthPower) ** (exponent / 8 - 1)];
}

/* ------------------------------------------------------------ hall current sensor and analog sensor (analog.rs Amp) */
/** analog.rs Amp for isense_hall (ip+, ip-, vcc, gnd, out, filt) and asensor (VCC, GND, OUT): a pole node Y (tau farad to
 *  ground, an integration state) driven to the target tc by a forward-difference row (tau dY/dt = tc - Y), tc clamped
 *  0.02 V (hall 0.03 V) inside the supply by sclamp; the output follows Y through r with the current from the rail that
 *  sources it, and the supply draws i0 tanh(v / 0.3). Hall: tc = gnd + vcc / 2 + sens (ip / 5 V) vcc with ip through
 *  r_ip, Y drives FILT through 1.7 kohm and OUT buffers FILT through 10 ohm; pole at bw (80 kHz). Sensor: tc = gnd +
 *  offset + sens x (times vcc / vcc_ref when ratiometric), through rout (100 ohm), tau (1 us at least). */
class AnaAmp extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; nInternal = 1;
  hall = false; tau = 1e-6; r = 100; rail = 0.02; i0 = 60e-6; sens = 0.185; rip = 1.2e-3; x = 25; offset = 0; ratio = false; vref = 5;
  cs = new JCapState();
  lv: number[][] = [[], [], []];
  init(): string[] {
    const suppliedParams = this.part.p ?? {}, errors: string[] = [];
    const num = (key: string, defaultValue: number) => { const rawValue = suppliedParams[key]; if (rawValue === undefined || rawValue === null || rawValue === '') return defaultValue; const parsedValue = Number(rawValue); if (!isFinite(parsedValue)) { errors.push(`${this.id}: ${key} = ${JSON.stringify(rawValue)} is not a number.`); return defaultValue; } return parsedValue; };
    this.hall = this.part.type === 'isense_hall';
    if (this.hall) {
      this.rip = num('r_ip', 1.2e-3); this.sens = num('sens', 0.185); this.r = 1.7e3; this.rail = 0.03; this.i0 = 10e-3;
      this.tau = 1 / (2 * Math.PI * num('bw', 80e3));
    } else {
      this.x = num('x', 25); this.sens = num('sens', 0.01); this.offset = num('offset', 0); this.ratio = num('ratiometric', 0) >= 0.5; this.vref = num('vcc_ref', 5);
      this.r = num('rout', 100); this.rail = 0.02; this.i0 = num('icc', 60e-6); this.tau = Math.max(num('tau', 0), 1e-6);
    }
    return errors;
  }
  get y() { return this.internal[0]; }
  /** [vp, vn] pins and the nodes of the target row, the output stage and the hall's buffer */
  vp() { return this.hall ? this.n[2] : this.n[0]; }
  vn() { return this.hall ? this.n[3] : this.n[1]; }
  tgtNodes() { return this.hall ? [this.y, this.n[0], this.n[1], this.n[2], this.n[3]] : [this.y, this.n[0], this.n[1]]; }
  outNodes() { return this.hall ? [this.n[5], this.vp(), this.vn(), this.y] : [this.n[2], this.vp(), this.vn(), this.y]; }
  bufNodes() { return [this.n[4], this.vp(), this.vn(), this.n[5]]; }
  /** analog.rs amp_target: the row of Y, Y - tc */
  target(nodeVoltages: number[], outputCurrents: FdOut) {
    let targetVoltage: number, supplyLow: number, supplyHigh: number;
    if (this.hall) { const sensedCurrent = (nodeVoltages[1] - nodeVoltages[2]) / this.rip, supplyVoltage = nodeVoltages[3] - nodeVoltages[4]; targetVoltage = nodeVoltages[4] + 0.5 * supplyVoltage + this.sens * sensedCurrent * supplyVoltage / 5; supplyLow = nodeVoltages[4]; supplyHigh = nodeVoltages[3]; }
    else { const supplyVoltage = nodeVoltages[1] - nodeVoltages[2], sensorValue = this.offset + this.sens * this.x; targetVoltage = nodeVoltages[2] + (this.ratio ? sensorValue * supplyVoltage / this.vref : sensorValue); supplyLow = nodeVoltages[2]; supplyHigh = nodeVoltages[1]; }
    const railMargin = Math.min(this.rail, 0.25 * Math.max(Math.abs(supplyHigh - supplyLow), 1e-3));
    const clampedTarget = sclamp(targetVoltage, supplyLow + railMargin, supplyHigh - railMargin, 0.02);
    for (let currentIndex = 1; currentIndex < outputCurrents.length; currentIndex++) outputCurrents[currentIndex] = 0;
    outputCurrents[0] = nodeVoltages[0] - clampedTarget;
  }
  /** analog.rs out_stage: OUT follows Y through r, the current from the rail that sources it */
  static stage(outputResistance: number, nodeVoltages: number[], outputCurrents: FdOut) {
    const outputCurrent = (nodeVoltages[0] - nodeVoltages[3]) / outputResistance, smoothingWidth = 1e-7;
    outputCurrents[0] = outputCurrent; outputCurrents[1] = smax2(-outputCurrent, 0, smoothingWidth); outputCurrents[2] = -smax2(outputCurrent, 0, smoothingWidth); outputCurrents[3] = 0;
  }
  stampA(context: Ctx) {
    stG(context, this.y, 0, this.cs.k(context) * this.tau);
    if (this.hall) stG(context, this.n[0], this.n[1], 1 / this.rip);
  }
  stampZ(context: Ctx) { stI(context, this.y, 0, this.cs.hist(context, this.tau * this.cs.v)); }
  stampNL(context: Ctx) {
    const blocks: [number[], (voltages: number[], currents: FdOut) => void][] = [[this.tgtNodes(), (voltages, currents) => this.target(voltages, currents)], [this.outNodes(), (voltages, currents) => AnaAmp.stage(this.r, voltages, currents)]];
    if (this.hall) blocks.push([this.bufNodes(), (voltages, currents) => AnaAmp.stage(10, voltages, currents)]);
    blocks.forEach(([blockNodes, evaluate], blockIndex) => { const blockVoltages = blockNodes.map(nodeIndex => nv(context, nodeIndex)); this.lv[blockIndex] = blockVoltages.slice(); fdStamp(context, blockNodes, blockVoltages, evaluate); });
    // the supply current i0 tanh(v / 0.3), vcc -> gnd
    const supplyVoltage = nv(context, this.vp()) - nv(context, this.vn()), tanhSupply = Math.tanh(supplyVoltage / 0.3), supplyConductance = this.i0 * (1 - tanhSupply * tanhSupply) / 0.3;
    stG(context, this.vp(), this.vn(), supplyConductance); stI(context, this.vp(), this.vn(), this.i0 * tanhSupply - supplyConductance * supplyVoltage);
    this.lv[3] = [supplyVoltage];
  }
  update(context: Ctx) {
    let movement = fdMoved(context, this.tgtNodes(), this.lv[0]);
    movement = Math.max(movement, fdMoved(context, this.outNodes(), this.lv[1]));
    if (this.hall) movement = Math.max(movement, fdMoved(context, this.bufNodes(), this.lv[2]));
    const supplyVoltage = nv(context, this.vp()) - nv(context, this.vn()), supplyChange = Math.abs(supplyVoltage - (this.lv[3]?.[0] ?? supplyVoltage));
    return Math.max(movement, supplyChange > 1e-6 + 1e-3 * Math.abs(supplyVoltage) ? supplyChange : 0);
  }
  accept(context: Ctx) {
    const pinCurrents = this.n.map(() => 0), stageCurrents = [0, 0, 0, 0];
    const readNodes = (nodeIndices: number[]) => nodeIndices.map(nodeIndex => nv(context, nodeIndex));
    const outputNodeIndices = this.outNodes(), outputVoltages = readNodes(outputNodeIndices);
    AnaAmp.stage(this.r, outputVoltages, stageCurrents);
    const outputPin = this.hall ? 5 : 2, positiveSupplyPin = this.hall ? 2 : 0, negativeSupplyPin = this.hall ? 3 : 1;
    pinCurrents[outputPin] += stageCurrents[0]; pinCurrents[positiveSupplyPin] += stageCurrents[1]; pinCurrents[negativeSupplyPin] += stageCurrents[2];
    if (this.hall) {
      const sensedCurrent = (nv(context, this.n[0]) - nv(context, this.n[1])) / this.rip; pinCurrents[0] += sensedCurrent; pinCurrents[1] -= sensedCurrent;
      AnaAmp.stage(10, readNodes(this.bufNodes()), stageCurrents); pinCurrents[4] += stageCurrents[0]; pinCurrents[positiveSupplyPin] += stageCurrents[1]; pinCurrents[negativeSupplyPin] += stageCurrents[2];
    }
    const supplyCurrent = this.i0 * Math.tanh((nv(context, this.vp()) - nv(context, this.vn())) / 0.3); pinCurrents[positiveSupplyPin] += supplyCurrent; pinCurrents[negativeSupplyPin] -= supplyCurrent;
    this.pinI = pinCurrents;
    this.cs.accept(context, this.tau * nv(context, this.y), this.tau * this.cs.v, nv(context, this.y));
  }
  lte(context: Ctx, lteRecord: LteRec) { this.cs.rec(context, lteRecord, this.tau * nv(context, this.y), this.tau * this.cs.v); }
  save() { return [this.cs.v, this.cs.i]; }
  restore(savedState: any) { if (Array.isArray(savedState) && savedState.length >= 2) [this.cs.v, this.cs.i] = savedState; }
}

const resWants = (params: Record<string, any>) => !!(Number(params.tc1) || Number(params.tc2)) || !!(anyNum(params, 'vc1') || anyNum(params, 'vc2')) || posNum(params, 'esl') > 0 || posNum(params, 'cp') > 0;
const capWants = (params: Record<string, any>) => !!(Number(params.tc1) || Number(params.tc2)) || posNum(params, 'rleak') > 0 || posNum(params, 'esl') > 0 || capLaw(params) !== null;
const indWants = (params: Record<string, any>) => !!(Number(params.tc1) || Number(params.tc2)) || indLaw(params) !== null || posNum(params, 'srf') > 0 || posNum(params, 'cp') > 0 || (isFinite(Number(params.rp)) && Number(params.rp) > 0);
/** a constructor that builds the extended model when the part sets one of the datasheet keys, else the plain one */
function pickModel(plainModel: new (part: BscPart, pinNodes: number[]) => Dev, extendedModel: new (part: BscPart, pinNodes: number[]) => Dev, wantsExtended: (params: Record<string, any>) => boolean) {
  return function (part: BscPart, pinNodes: number[]) { return new ((wantsExtended(part.p ?? {}) ? extendedModel : plainModel))(part, pinNodes); } as unknown as new (part: BscPart, pinNodes: number[]) => Dev;
}
/** keys whose change adds or removes nodes or branches, or switches the model: the engine rebuilds (state kept) */
export const PASSIVE_STRUCT_KEYS = new Set(['tc1', 'tc2', 'vc1', 'vc2', 'esl', 'esr', 'cp', 'rp', 'rleak', 'cbias', 'lisat', 'srf', 'ic', 'dc_bias', 'isat']);
export const PASSIVE_TYPES = new Set(['res', 'cap', 'ind']);

/* ------------------------------------------------------------ registry */
type DevCtor = new (part: BscPart, n: number[]) => Dev;
/** semi.rs mosfet: a MOSFET of variant vdmos (or vdmos = 1) is the VDMOS model, which j1/vdmos.ts registers here */
export const MOS_ALT: { vdmos: DevCtor | null } = { vdmos: null };
const isVdmos = (part: BscPart) => { const v = part.p?.vdmos; return part.variant === 'vdmos' || (typeof v === 'boolean' ? v : Number(v) !== 0 && v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v))); };
const Mosfet = function (part: BscPart, n: number[]) { return isVdmos(part) && MOS_ALT.vdmos ? new MOS_ALT.vdmos(part, n) : new Mos(part, n); } as unknown as DevCtor;
/** prot.rs owns a diode of variant tvs_bi (a bidirectional TVS, two breakdown junctions back to back): j6/prot.ts registers
 *  its model here, every other diode stays the Diode below */
export const DIODE_ALT: { tvs_bi: DevCtor | null } = { tvs_bi: null };
const DiodeOrTvs = function (part: BscPart, n: number[]) { return part.variant === 'tvs_bi' && DIODE_ALT.tvs_bi ? new DIODE_ALT.tvs_bi(part, n) : new Diode(part, n); } as unknown as DevCtor;
export const DEVICES: Record<string, DevCtor> = {
  res: pickModel(Res, ResX, resWants), pot: Pot, cap: pickModel(Cap, CapX, capWants), ind: pickModel(Ind, IndX, indWants), wireseg: Wireseg, xfmr: Xfmr, switch: Switch, fuse: Fuse, vswitch: VSwitch,
  vdc: Vdc, vsin: Vsin, vpulse: Vpulse, vpwl: Vpwl, vfunc: Vfunc, vsquare: Vsquare, battery: Battery, idc: Idc, isin: Isin, ifunc: Ifunc, vcvs: pickModel(Vcvs, PolySrc, polyWants), vccs: pickModel(Vccs, PolySrc, polyWants), ccvs: pickModel(Ccvs, PolySrc, polyWants), cccs: pickModel(Cccs, PolySrc, polyWants),
  diode: DiodeOrTvs, led: Led, npn: Bjt, pnp: Bjt, nmos: Mosfet, pmos: Mosfet,
  opamp: OpAmp, comparator: Comparator, vref: Vref, timer555: Timer555, reg: Reg, pwmgen: PwmGen, ctrl: Ctrl,
  gate: Gate, xfmr_wdg: XfmrWdg, xfmr_multi: XfmrMulti, njf: Jfet, pjf: Jfet, tline: TLine, ldo: Ldo, dcmotor: DcMotor, xtal: Bvd, resonator: Bvd, solar: Solar, pptc: ThermR, ntc: ThermR, ptc: ThermR, rtd: ThermR, isense_hall: AnaAmp, asensor: AnaAmp,
  not: Logic, and: Logic, or: Logic, nand: Logic, nor: Logic, xor: Logic, dff: Logic, counter4: Logic, jkff: Logic, tff: Logic, dlatch: Logic, srlatch: Logic,
};

/** Types whose two pins act as an ideal voltage source (for E_VSRC_LOOP / E_VSRC_SHORT). */
export const VSRC_TYPES = new Set(['vdc', 'vsin', 'vpulse', 'vpwl', 'vfunc', 'vsquare', 'vcvs', 'ccvs']);
export const ISRC_TYPES = new Set(['idc', 'isin', 'ifunc', 'vccs', 'cccs']);

/** Pin groups that conduct at DC (for E_FLOATING_NET). -1 in a group means "ground". */
export function dcGroups(part: BscPart): number[][] {
  const n = part.pins.length;
  switch (part.type) {
    case 'gnd': return gndDomain(part.p) ? [[0, -1]] : [];
    case 'cap': case 'idc': case 'isin': case 'ifunc': return [];
    // osc.rs dc_info: capacitive at DC, no internal DC path
    case 'xtal': case 'resonator': return [];
    case 'vccs': case 'vcvs': return [[0, 1]];
    case 'ccvs': case 'cccs': return Array.from({ length: Math.max(1, Math.floor(n / 2)) }, (_, k) => [2 * k, 2 * k + 1]);
    case 'xfmr': return [[0, 1], [2, 3]];
    case 'xfmr_wdg': {
      // xfmr_wdg.rs dc_groups: the pins of each winding are joined
      const w = part.p?.windings;
      if (!Array.isArray(w)) return [[0, 1], [2, 3]];
      const g: number[][] = []; let f = 0;
      for (const o of w) { const k = Array.isArray(o?.pins) ? o.pins.length : 0; g.push(Array.from({ length: k }, (_, j) => f + j)); f += k; }
      return f === n ? g : [Array.from({ length: n }, (_, i) => i)];
    }
    case 'vswitch': return [[0, 1]];
    // tline.rs dc_info: A+ to B+, and A- to B- through rref (default 1 mOhm)
    case 'tline': return Number(part.p?.rref ?? 1e-3) > 0 ? [[0, 2], [1, 3]] : [[0, 2]];
    // power.rs dc_info: every pin but PG joined
    case 'ldo': { const pg = (LDO_PINS[part.variant ?? 'fixed3'] ?? []).indexOf('PG'); return [Array.from({ length: n }, (_, i) => i).filter(i => i !== pg)]; }
    case 'nmos': case 'pmos': return n > 3 ? [[0, 2, 3]] : [[0, 2]];
    case 'njf': case 'pjf': return [[0, 1, 2]];
    case 'igbt': return [[0, 2]];
    case 'opamp': return n >= 5 ? [[2, -1], [3, -1], [4, -1]] : [[2, -1]];
    case 'comparator': return [[2, -1], [3, -1], [4, -1]];
    case 'timer555': return [[0, 2, 4, 6, 7, -1]];
    case 'not': case 'and': case 'or': case 'nand': case 'nor': case 'xor': return [[n - 1, -1]];
    case 'dff': case 'dlatch': case 'srlatch': return [[2, -1], [3, -1]];
    case 'jkff': return [[5, -1], [6, -1]];
    case 'tff': return [[4, -1], [5, -1]];
    case 'counter4': return [[1, 2, 3, 4, -1]];
    case 'pwmgen': return [[1, 2]];
    case 'ctrl': return [Array.from({ length: n }, (_, i) => i)];
    case 'vref': return part.variant === 'shunt' ? [[0, 1]] : [[0, 1]];
    default: return [Array.from({ length: n }, (_, i) => i)];
  }
}
