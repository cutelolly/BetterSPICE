// JsEngine: TypeScript live engine.
// Dense MNA, backward Euler, Newton with junction limiting, step halving, exact diagnostics.
import { withPowerSources, powerConflicts, formatFlagVoltage } from '../powerSource';
import type { AdvanceReport, BscDoc, Diag, Frame, LiveEngine, Pt } from '../types';
import { pkey, gndDomain } from '../types';
import { buildTopology, describeNet, type Topology } from '../topology';
import { bypassOf } from '../../editor/bypass';
import { DEVICES, IsoGnd, nv, CONV, VSRC_TYPES, ISRC_TYPES, dcGroups, guardOn, guardOff, Dev, type Ctx, type LteRec, PASSIVE_STRUCT_KEYS, PASSIVE_TYPES } from './devices';
/** whether a part has its own method `m` (not Dev's, which does nothing: stamps nothing, records nothing, no event, no
 *  limit, no breakpoint): the engine's loops of one kind visit only those parts, in the same order */
const owns = (device: Dev, method: 'stampZ' | 'stampNL' | 'lte' | 'event' | 'maxStep' | 'nextBreakpoint') => device[method] !== Dev.prototype[method];
import { Lu } from './solver';
import { J2_DEVICES, J2_DISCRETE, J2_OVERRIDE, j2DcGroups } from './j2';
import { DigitalLog } from './j2/digital';
import type { DbgCmd, DbgState } from '../mcuDebugTypes';
import { J1_DEVICES, J1_DISCRETE, j1DcGroups } from './j1';
import { J4_DEVICES, J4_DISCRETE, j4DcGroups } from './j4';
import { J6_DEVICES, J6_DISCRETE, J6_OVERRIDE, j6DcGroups } from './j6';

// as bs-engine's gmin: 1 nS from every node to ground leaked as much as an isolated ground's 1 GΩ barrier, once per
// node of the domain
const GMIN = 1e-12;
/** The gmin a circuit starts again with when its first step is too near singular for 1 pS (a node held only by off
 *  transistors: the CMOS Schmitt trigger example halted with E_SINGULAR in the JS engine at 1 pS, ran at this). */
const GMIN_SAFE = 1e-9;
/** engine.rs DEFAULT_ITL_TRAN: Newton iterations of a transient step, lifted one at a time up to 5 times as many while
 *  the update still walks one way (engine.rs newton) */
const MAX_ITER = 20;
/** engine.rs Opts::default, the truncation-error control of the live view (SimOptions::default): reltol, abstol, chgtol,
 *  trtol, hmin */
export const LTE_OPTS = { reltol: 1e-3, abstol: 1e-12, chgtol: 1e-14, trtol: 7, hmin: 1e-15 };
/** engine.rs Opts::default vntol: the absolute voltage tolerance of the Newton test */
const VNTOL = 1e-6;
/** engine.rs LTE_NEWTON_GAP: a Newton failure at a step this much shorter than the last step the truncation check turned
 *  down (but Newton solved) takes that step as it stands. */
const LTE_NEWTON_GAP = 1e-3;
/** engine.rs jump: the Newton iterations of the one backward-Euler step of the full size that jumps a state no small step
 *  can reach (a regenerative pair flipping) */
const JUMP_ITER = 200;
/** engine.rs ringing guard: consecutive accepted trapezoidal steps at which a derivative reverses direction that open a
 *  Gear-2 window (RING_RUN), the window's length (RING_GEAR_STEPS), the smallest alternation it acts on for a charge's
 *  current (A) and a flux's voltage (V), and relative to the largest |dq/dt| the state had so far (RING_REL). */
const RING_RUN = 3;
const RING_GEAR_STEPS = 4;
const RING_FLOOR_I = 1e-6;
const RING_FLOOR_V = 1e-3;
const RING_REL = 1e-3;
/** diag.rs eng(v, unit): three decimals in the engineering prefix, trailing zeros dropped */
const fmtEng = (value: number, unit: string) => {
  const magnitude = Math.abs(value);
  if (!isFinite(value)) return `${value} ${unit}`;
  if (magnitude === 0) return `0 ${unit}`;
  if (magnitude < 1e-15) return `${value.toExponential(2)} ${unit}`;
  if (magnitude >= 1e15) return `${value.toExponential(3)} ${unit}`;
  for (const [scale, prefix] of [[1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f']] as [number, string][]) {
    if (magnitude >= scale * 0.9995) return `${(value / scale).toFixed(3).replace(/0+$/, '').replace(/\.$/, '')} ${prefix}${unit}`;
  }
  return `${value} ${unit}`;
};
const fmtS = (seconds: number) => fmtEng(seconds, 's');
const fmtSiemens = (siemens: number) => fmtEng(siemens, 'S');
/** The operating point at load (D13): backward-Euler steps at t = 0 from the live step up to OP_DT, where a capacitor is
 *  open (C / OP_DT) and an inductor a short (OP_DT / L), until nothing moves any more. */
const OP_DT = 1e6;
const OP_PASSES = 40;
const OP_ITER = 150;
/** Parts that keep their starting state at the operating point (none: a script's controller takes part in the rounds
 *  below, so its init and its first step at t = 0 run there, as ctrl.rs accept does at the DC point). */
const OP_HOLD = new Set<string>();
/** Parts with a discrete state (Dev.event): it stays as it is while the operating point is solved, then every part takes
 *  the state that solution gives and the point is solved again while any changes (engine.rs op_from). */
const DISCRETE = new Set(['ctrl', 'gate', 'comparator', 'timer555', 'pwmgen', 'fuse', 'not', 'and', 'or', 'nand', 'nor', 'xor', 'dff', 'counter4', 'jkff', 'tff', 'dlatch', 'srlatch', ...J2_DISCRETE, ...J1_DISCRETE, ...J4_DISCRETE, ...J6_DISCRETE]);
/** Edge-triggered logic: settles at the operating point without clock edges (logic.rs: no clock events at DC). */
const OP_NO_EDGE = new Set(['dff', 'jkff', 'tff', 'counter4']);
/** engine.rs EVENT_TOL: a step that sees a discrete state change is cut until it is at most this long, so the change
 *  happens within EVENT_TOL of the crossing. */
export const EVENT_TOL = 1e-9;

function diag(code: string, message: string, fix: string, parts: string[] = [], at: Pt[] = [], severity: 'error' | 'warning' = 'error', time: number | null = null): Diag {
  return { severity, code, message, fix, parts, at, time, source: 'js' };
}

/** devices/mod.rs is_passthrough: the part types whose pins hold a floating net without making it an error (checks.rs) */
const PASSTHROUGH = new Set(['probe', 'label', 'conn', 'sw', 'switch', 'net_tie', 'jumper', 'testpoint', 'tp', 'mount', 'subckt', 'fuse', 'relay', 'relay_latch']);
/** the part types heat() gives a junction temperature */
const HEAT_TYPES = new Set(['reg', 'vref', 'opamp']);
export class JsEngine implements LiveEngine {
  readonly name = 'js';
  private circuitDoc!: BscDoc;
  private topology!: Topology;
  private devices: Dev[] = [];
  /** Test-visible part-indexed device table (ui/tests/js-fallback-j3.test.mjs): keep this name. */
  private devOfPart: (Dev | null)[] = [];
  private nodeCount = 1;
  private unknownCount = 0;
  private linearMatrix = new Float64Array(0);
  private systemMatrix = new Float64Array(0);
  private rhs = new Float64Array(0);
  private solution = new Float64Array(0);
  private stepStartSolution = new Float64Array(0);
  private lu = new Lu();
  private linearDirty = true;
  private factorValid = false;
  private hasPerStepStamps = false;
  private hasNonlinearStamps = false;
  private hasIteratingDevices = false;
  private t = 0;
  private maxStep = 20e-6;
  private loadedOk = false;
  private useTrapezoidal = true;
  private nodeVoltages = new Float64Array(1);
  private zeroPinCurrents: number[][] = [];
  iters = 0;
  private gmin = GMIN;
  /** the share of the independent sources (engine.rs srcfact): below 1 only in dcRetry's source stepping */
  private srcFact = 1;
  /** dcRetry's pseudo-transient continuation: the solution every net is tied to through the stepping gmin (engine.rs
   *  ptran_ref), else null */
  private ptranRef: Float64Array | null = null;
  /** the restart of a first step too near singular puts GMIN_SAFE on every node, not only on the weak nets */
  private gminAll = false;
  /** the nets without a DC path to ground (engine.rs weak_nets), which get gmin */
  private weak: number[] = [];
  /** the next step (engine.rs h), the step before a breakpoint cut it (save_delta), the integration order (order1:
   *  backward Euler, else the trapezoidal rule), accepted points since the last restart (npts) and the smallest step
   *  (delmin) */
  private nextStepSize = 0;
  private stepBeforeBreakpoint = Infinity;
  private firstOrder = true;
  private acceptedSinceRestart = 0;
  private minStepSize = 1e-15;
  /** the integration states (engine.rs States): q of the three accepted points before the step (q[1..3]), the derivative
   *  at the last one (c[1]), and the times of the last four accepted points; rec holds q[0] and c[0] of the step solved */
  private chargeHistory: Float64Array[] = [new Float64Array(0), new Float64Array(0), new Float64Array(0)];
  private lastDerivative = new Float64Array(0);
  private acceptedTimes = [0, 0, 0, 0];
  private rec: LteRec = { q: [], c: [], flux: [] };
  /** the trapezoidal ringing guard (engine.rs watch_ringing): per state the run of reversals, the largest |dq/dt| so far,
   *  dq/dt two accepted steps back and the size of the last zig-zag; Gear-2 steps left in the window; what it did */
  private ringRun = new Uint8Array(0);
  private ringPeak = new Float64Array(0);
  private ringPrev = new Float64Array(0);
  private ringAmp = new Float64Array(0);
  private gearLeft = 0;
  private ring = { windows: 0, gearSteps: 0, first: 0, last: 0, part: null as string | null };
  /** the guard's note, given once (live.rs ring_note_once), for the next advance */
  private notes: Diag[] = [];
  /** the live convergence doctor's settings (live.rs rescue_step), kept once a rung worked: Newton iterations of a
   *  transient step, Gear-2 throughout, a cap on the max step */
  private itl = MAX_ITER;
  private gear2 = false;
  private msCap = Infinity;
  /** accepted transient steps and steps the truncation check or an event turned down */
  steps = 0;
  rejected = 0;
  /** the part whose state set the last truncation-limited step (engine.rs lte_dev) */
  private stateOwners: Dev[] = [];
  lteDev: string | null = null;
  /** Called after every accepted step (a test samples every step of this engine, as the WASM sampler does). */
  onStep: (() => void) | null = null;

  load(doc: BscDoc): Diag[] {
    this.t = 0;
    this.steps = 0;
    this.rejected = 0;
    this.gmin = GMIN;
    this.itl = MAX_ITER; this.gear2 = false; this.msCap = Infinity; this.gminAll = false;
    const diags = this.build(doc, null);
    // the WASM engine starts at the DC operating point unless the circuit starts at rest or gives a capacitor or
    // inductor an initial value (live.rs Live::new, analysis.rs needs_uic): so does this one
    const rest = (doc.sim as any)?.start === 'rest' || doc.parts.some(p => (p.type === 'cap' || p.type === 'ind') && p.p?.ic != null);
    if (this.loadedOk && !rest && !this.operatingPoint(diags)) {
      diags.push(diag('W_OP', 'The JS live engine found no operating point, so this circuit starts with every node at 0 V.',
        'Use the WASM engine or Simulate for the starting values.', [], [], 'warning', 0));
    }
    // engine.rs uic_start: every node at 0 V, then every part's accept at the DC point there, so a part with a discrete state
    // takes the state its inputs at 0 V give (a NOR gate with both inputs low starts high, where it started low here: the
    // synchronous boost's gate drive began 5 V apart from WASM's)
    if (this.loadedOk && rest && this.unknownCount > 0) {
      const c: Ctx = { S: this.unknownCount, A: this.systemMatrix, z: this.rhs, x: this.solution, t: 0, dt: OP_DT, trap: false, dc: true, ms: this.maxStep };
      for (const d of this.devices) {
        if (!DISCRETE.has(d.part.type)) continue;
        d.changed = false; d.dcAccept(c); d.changed = false;
        if (d.matrixChanged) { d.matrixChanged = false; this.linearDirty = true; this.factorValid = false; }
      }
    }
    this.startTran();
    this.startDigital();
    return diags;
  }

  /** engine.rs start_tran (live, no stop time): the first step is a hundredth of the max step (or less before a
   *  breakpoint), order 1, and keeps its size once. */
  private startTran() {
    const maxStep = this.maxStepNow();
    const breakpointGap = this.nextBp() - this.t;
    this.stepBeforeBreakpoint = maxStep;
    this.nextStepSize = Math.max(Math.min(maxStep / 10, 0.1 * Math.min(maxStep, breakpointGap)) / 10, 1e-18);
    this.minStepSize = isFinite(maxStep) ? Math.min(1e-11 * maxStep, LTE_OPTS.hmin) : LTE_OPTS.hmin;
    this.firstOrder = true;
    this.acceptedSinceRestart = 0;
    this.gearLeft = 0;
    this.ring = { windows: 0, gearSteps: 0, first: 0, last: 0, part: null };
    this.ringRun = new Uint8Array(0);
    this.freezeStates();
  }

  /** The parts' integration states at the present solution (engine.rs: the states its load at the solution recorded). */
  private collect(c: Ctx): number {
    const record = this.rec, owners = this.stateOwners;
    record.n = 0;
    for (const deviceIndex of this.lteDeviceIndices) {
      const device = this.devices[deviceIndex], firstState = record.n;
      device.lte(c, record);
      for (let stateIndex = firstState; stateIndex < record.n; stateIndex++) owners[stateIndex] = device;
    }
    const stateCount = record.n;
    if (record.q.length !== stateCount) { record.q.length = stateCount; record.c.length = stateCount; record.flux.length = stateCount; }
    if (owners.length !== stateCount) owners.length = stateCount;
    record.n = undefined;
    return stateCount;
  }

  /** engine.rs States::freeze after the DC point or an edit: the present charges are the whole history, the derivatives 0,
   *  and every past time the present one. */
  private freezeStates() {
    const c: Ctx = { S: this.unknownCount, A: this.systemMatrix, z: this.rhs, x: this.solution, t: this.t, dt: OP_DT, trap: false, dc: true, ms: this.maxStep };
    // a circuit the build refused (no ground, a bad part) has parts that never get stamped: no states to take
    const stateCount = this.unknownCount && this.loadedOk ? this.collect(c) : 0;
    const charges = Float64Array.from(this.rec.q.slice(0, stateCount));
    this.chargeHistory = [charges, charges.slice(), charges.slice()];
    this.lastDerivative = new Float64Array(stateCount);
    this.acceptedTimes = [this.t, this.t, this.t, this.t];
  }

  /** engine.rs lte_step: the step the truncation error of the step just solved (h, its states in rec) allows, from the
   *  divided differences of the charges (ngspice CKTterr). Order 1 needs two past points, order 2 three; INFINITY when
   *  there is not enough history. */
  private lteStep(h: number, trap: boolean): number {
    const chargesNow = this.rec.q, derivativesNow = this.rec.c, stateCount = chargesNow.length;
    const requiredHistory = trap ? 2 : 1;
    if (stateCount === 0 || this.acceptedSinceRestart < requiredHistory || stateCount !== this.lastDerivative.length) { this.lteDev = null; return Infinity; }
    const options = LTE_OPTS, [chargesPrev1, chargesPrev2, chargesPrev3] = this.chargeHistory, derivativesPrev1 = this.lastDerivative;
    const timeSolved = this.t + h, [timePrev1, timePrev2, timePrev3] = this.acceptedTimes;
    let bestStep = Infinity, owner: Dev | null = null;
    for (let stateIndex = 0; stateIndex < stateCount; stateIndex++) {
      const qNow = chargesNow[stateIndex], qPrev1 = chargesPrev1[stateIndex], qPrev2 = chargesPrev2[stateIndex], qPrev3 = chargesPrev3[stateIndex];
      // cktterr.c: volttol = abstol + reltol max(|ccap0|, |ccap1|) for charges and fluxes alike
      const tolerance = this.solveNoise * Math.max(options.abstol + options.reltol * Math.max(Math.abs(derivativesNow[stateIndex]), Math.abs(derivativesPrev1[stateIndex])), options.reltol * Math.max(Math.abs(qNow), Math.abs(qPrev1), options.chgtol) / h);
      const slope10 = (qNow - qPrev1) / (timeSolved - timePrev1), slope11 = (qPrev1 - qPrev2) / (timePrev1 - timePrev2);
      const secondDifferenceA = (slope10 - slope11) / (timeSolved - timePrev2);
      let allowedStep: number;
      if (trap) {
        const slope12 = (qPrev2 - qPrev3) / (timePrev2 - timePrev3), secondDifferenceB = (slope11 - slope12) / (timePrev1 - timePrev3), thirdDifference = (secondDifferenceA - secondDifferenceB) / (timeSolved - timePrev3);
        // trapCoeff[1] = 1/12, del = sqrt(trtol tol / max(abstol, |dd3| / 12)); BDF2's error constant at a constant step is
        // 2/9 against the trapezoidal rule's 1/12
        const errorMagnitude = Math.max(Math.abs(thirdDifference) / 12 * (this.gear2 || this.gearLeft > 0 ? 8 / 3 : 1), options.abstol);
        if (!isFinite(errorMagnitude)) continue;
        allowedStep = Math.sqrt(options.trtol * tolerance / errorMagnitude);
      } else {
        const errorMagnitude = Math.max(0.5 * Math.abs(secondDifferenceA), options.abstol);
        if (!isFinite(errorMagnitude)) continue;
        allowedStep = options.trtol * tolerance / errorMagnitude;
      }
      if (allowedStep < bestStep) { bestStep = allowedStep; owner = this.stateOwners[stateIndex] ?? null; }
    }
    this.lteDev = owner ? owner.id : null;
    return bestStep;
  }

  /** engine.rs watch_ringing at the acceptance of a step (`trap`: the step used the trapezoidal rule; rec.c holds its
   *  derivatives, stC1 the previous step's). A state rings when its derivative reverses direction at every accepted
   *  trapezoidal step (a zig-zag larger than a floor) for RING_RUN steps in a row without growing: the next RING_GEAR_STEPS
   *  steps then use Gear-2, which damps a stiff mode, and the trapezoidal rule resumes. */
  private watchRinging(trap: boolean, time: number) {
    const derivativesNow = this.rec.c, stateCount = derivativesNow.length;
    if (stateCount !== this.lastDerivative.length) return;
    if (this.ringRun.length !== stateCount) {
      this.ringRun = new Uint8Array(stateCount); this.ringPeak = new Float64Array(stateCount); this.ringPrev = this.lastDerivative.slice(); this.ringAmp = new Float64Array(stateCount);
    }
    if (!trap) { this.ringRun.fill(0); this.ringAmp.fill(0); this.ringPrev.set(this.lastDerivative); return; }
    let firstRingingState = -1;
    for (let stateIndex = 0; stateIndex < stateCount; stateIndex++) {
      const derivativeNow = derivativesNow[stateIndex], derivativePrev = this.lastDerivative[stateIndex], derivativePrev2 = this.ringPrev[stateIndex];
      this.ringPrev[stateIndex] = derivativePrev;
      this.ringPeak[stateIndex] = Math.max(this.ringPeak[stateIndex], Math.abs(derivativeNow));
      const floor = Math.max(this.rec.flux[stateIndex] ? RING_FLOOR_V : RING_FLOOR_I, RING_REL * this.ringPeak[stateIndex]);
      // a zig-zag: the derivative reverses direction at this point, by more than the floor; for c = m + a (-1)^n the
      // zig-zag (d1 - d2) / 4 is a
      const change1 = derivativeNow - derivativePrev, change2 = derivativePrev - derivativePrev2, amplitude = 0.25 * Math.abs(change1 - change2), previousAmplitude = this.ringAmp[stateIndex];
      this.ringAmp[stateIndex] = 0;
      if (change1 * change2 < 0 && amplitude > floor) {
        this.ringAmp[stateIndex] = amplitude;
        // a zig-zag that grows is an unstable mode (an oscillator starting), not a stiff one: only one that does not grow counts
        const runLength = this.ringRun[stateIndex];
        this.ringRun[stateIndex] = runLength > 0 && amplitude > previousAmplitude ? 0 : Math.min(255, runLength + 1);
        if (this.ringRun[stateIndex] >= RING_RUN && firstRingingState < 0) firstRingingState = stateIndex;
      } else this.ringRun[stateIndex] = 0;
    }
    if (firstRingingState >= 0) {
      this.ringRun.fill(0);
      this.gearLeft = RING_GEAR_STEPS;
      if (this.ring.windows === 0) { this.ring.first = time; this.ring.part = this.stateOwners[firstRingingState]?.id ?? null; }
      this.ring.windows++;
      this.ring.last = time;
      if (this.ring.windows === 1) {
        const who = this.ring.part ? ` (first in ${this.ring.part})` : '';
        this.notes.push(diag('W_TRAP_GEAR', `Trapezoidal ringing detected at ${fmtS(time)}${who}: switched to Gear for ${RING_GEAR_STEPS} steps. The trapezoidal rule leaves a stiff node (a switching transistor or diode with its capacitance) alternating from step to step instead of settling. That is numerical, not the circuit, and it can upset a control loop or shift averages. Gear integration damps it, and the trapezoidal rule resumes after it.`,
          'Nothing to do. To run Gear throughout, set the integration method to Gear in Setup (F6).', this.ring.part ? [this.ring.part] : [], [], 'warning', time));
      }
    }
  }

  /** engine.rs States::rotate at an accepted step: q[0] becomes the last accepted charge, c[0] its derivative. */
  private rotateStates() {
    const chargesNow = this.rec.q, stateCount = chargesNow.length;
    if (stateCount !== this.lastDerivative.length) {
      // the set of states changed (a part rebuilt in place): the present charges are the whole history
      const charges = Float64Array.from(chargesNow);
      this.chargeHistory = [charges, charges.slice(), charges.slice()];
      this.lastDerivative = new Float64Array(stateCount);
      this.acceptedSinceRestart = 0;
      return;
    }
    // q[3] <- q[2] <- q[1] <- q[0], the oldest buffer taking the new charges
    const [chargesPrev1, chargesPrev2, chargesPrev3] = this.chargeHistory;
    for (let stateIndex = 0; stateIndex < stateCount; stateIndex++) chargesPrev3[stateIndex] = chargesNow[stateIndex];
    this.chargeHistory = [chargesPrev3, chargesPrev1, chargesPrev2];
    for (let stateIndex = 0; stateIndex < stateCount; stateIndex++) this.lastDerivative[stateIndex] = this.rec.c[stateIndex];
  }

  /** The live max step: the circuit step and the parts' own limits (engine.rs effective_max). */
  private maxStepNow(): number {
    let effectiveMax = Math.min(this.maxStep, this.msCap);
    for (const device of this.maxStepDevices) { const deviceMax = device.maxStep(); if (deviceMax > 0 && deviceMax < effectiveMax) effectiveMax = deviceMax; }
    return effectiveMax;
  }

  /** The next breakpoint after the present time (engine.rs next_breakpoint): a corner of a source or a part's edge. */
  private nextBp(): number {
    const time = this.t, after = time + 1e-15 + Math.abs(time) * 1e-13;
    let breakpoint = Infinity;
    for (const device of this.breakpointDevices) { const candidate = device.nextBreakpoint(after); if (candidate < breakpoint && candidate >= after) breakpoint = candidate; }
    return breakpoint;
  }

  /** DC operating point at t = 0 (D13; before, every node started at 0 V): a pseudo-transient of backward-Euler steps
   *  from the live step growing tenfold to OP_DT, then at OP_DT until the solution stops moving, with every discrete state
   *  (comparator, 555, logic, PWM, fuse) held. Then as engine.rs op_from: every part takes the state that solution gives
   *  (no clock edges, no heating), and the point is solved again while a state changes, at most 20 rounds; a set of states
   *  seen before is a cycle (an oscillator has no stable DC point): it stops there, the parts back in the states that solution was solved with (W_DC_CYCLE).
   *  Gives false (and leaves the engine as built) when a step does not converge. */
  private operatingPoint(diags: Diag[] = []): boolean {
    const systemSize = this.unknownCount;
    if (systemSize === 0) return true;
    const savedStates = this.devices.map(device => device.save());
    const initialSolution = this.solution.slice();
    const fail = () => {
      this.solution.set(initialSolution);
      this.devices.forEach((device, deviceIndex) => device.restore(savedStates[deviceIndex]));
      for (let nodeIndex = 1; nodeIndex < this.nodeCount; nodeIndex++) this.nodeVoltages[nodeIndex] = this.solution[nodeIndex - 1];
      this.linearDirty = true;
      this.factorValid = false;
      return false;
    };
    if (!this.dcRetry(diags)) return fail();
    const discreteDevices = this.devices.filter(device => DISCRETE.has(device.part.type));
    // a ctrl script's state holds Rhai i64s (bigints): written as text with a mark
    const stateSignature = () => JSON.stringify(discreteDevices.map(device => device.save()), (_key, value) => (typeof value === 'bigint' ? `${value}n` : value));
    const seenStates = [stateSignature()];
    for (let round = 0; round < 20 && discreteDevices.length; round++) {
      const c: Ctx = { S: systemSize, A: this.systemMatrix, z: this.rhs, x: this.solution, t: this.t, dt: OP_DT, trap: false, dc: true, ms: this.maxStep };
      // the states this round's solution was solved with (engine.rs op_from keeps them as the last of `seen`)
      const solvedWith = discreteDevices.map(device => device.save());
      const changedIds: string[] = [];
      for (const device of discreteDevices) {
        device.changed = false;
        device.dcAccept(c);
        if (device.changed) changedIds.push(device.id);
        device.changed = false;
        if (device.matrixChanged) { device.matrixChanged = false; this.linearDirty = true; this.factorValid = false; }
      }
      if (!changedIds.length) break;
      const signature = stateSignature();
      // engine.rs op_from: a cycle is a set of states seen before, and parts that keep no state (a gate driver, whose save is
      // empty) give no set to see: the rounds go on while a part changes (a gatedrv's first DC accept takes its inputs and
      // UVLO and reports a change, the next one none; its null save read as the same set at once gave W_DC_CYCLE, WASM none)
      const allStateless = discreteDevices.every(device => { const state = device.save(); return state === null || state === undefined || (Array.isArray(state) && state.length === 0); });
      if (!allStateless && seenStates.includes(signature)) {
        // as engine.rs op_from (HX4-9): the point is the solution of the states before this accept, so the parts go back to
        // them; their pin currents and the transient's start then agree with the node voltages, and JS starts where WASM does
        discreteDevices.forEach((device, deviceIndex) => device.restore(solvedWith[deviceIndex]));
        diags.push(diag('W_DC_CYCLE', `${changedIds.join(', ')} keep switching at the DC operating point: the circuit has no stable DC state (an oscillator). The point uses the last state.`,
          'Use a transient analysis for this circuit, or break the feedback loop for the DC analysis.', changedIds, [], 'warning', 0));
        break;
      }
      seenStates.push(signature);
      if (!this.dcRetry(diags)) return fail();
    }
    this.linearDirty = true;
    this.factorValid = false;
    // held parts keep their starting state (their iteration state from the solves stays: it matches the voltages)
    this.devices.forEach((device, deviceIndex) => { if (OP_HOLD.has(device.part.type)) device.restore(savedStates[deviceIndex]); });
    return true;
  }

  /** The DC solve of operatingPoint, and when its pseudo-transient fails, engine.rs dc_solve's gmin stepping: the solve at
   *  OP_DT (a capacitor open, an inductor a short) with a conductance from every net to ground, 10 mS first (raised tenfold
   *  up to 1 S until a solve converges), then lowered by a factor that grows by 1.5 to 10 after each solve and is taken back
   *  and halved (its square root) after a failure, down to the circuit's gmin, and last the solve without it. A UC3843's
   *  reference, which charges its capacitor through a 100 mA current limit, made Newton bounce between the limits in every
   *  step of the ramp and in the plain solve (the limiter's slope is near 0 there); the WASM engine solves it by this
   *  stepping. Only a circuit whose pseudo-transient fails gets here (before, it started at 0 V with W_OP).
   *  When the last solve without the stepping conductance fails, the solution with the circuit's gmin from every net to
   *  ground is kept and that conductance stays on every net, with W_GMIN_SHUNT, as dc_solve_with does (node_shunt; beta
   *  hunt HM1-7: this engine gave up with W_OP and started at 0 V). */
  private dcRetry(diags: Diag[] = []): boolean {
    if (this.dcSolve()) return true;
    const baseGmin = this.gmin, initialGminAll = this.gminAll, startSolution = this.solution.slice(), bestSolution = this.solution.slice();
    const setGmin = (conductance: number, allNodes: boolean) => { this.gmin = conductance; this.gminAll = allNodes; this.linearDirty = true; this.factorValid = false; };
    let conductance = 1e-2, factor = 10, firstTry = true, solved = false;
    for (let tries = 0; tries < 200; tries++) {
      setGmin(Math.max(conductance, baseGmin), true);
      if (this.dcSolve(OP_DT)) {
        firstTry = false; bestSolution.set(this.solution);
        if (conductance <= baseGmin) {
          setGmin(baseGmin, initialGminAll); solved = this.dcSolve(OP_DT);
          if (!solved && !initialGminAll) {
            // engine.rs: keep the solution with gmin (1e-12 S) from every net to ground (ngspice rshunt), solved once more
            // there so every part's iteration state is the solution's
            this.solution.set(bestSolution); setGmin(baseGmin, true); solved = this.dcSolve(OP_DT);
            if (solved) {
              diags.push(diag('W_GMIN_SHUNT', `The operating point converged only with ${fmtSiemens(baseGmin)} from every net to ground (like ngspice rshunt). Nets held only by open or no-model pins sit near 0 V.`,
                'Give the open nets a real DC path (a resistor or a model for the ICs on them).', [], [], 'warning', 0));
              return true;
            }
          }
          break;
        }
        conductance /= factor; factor = Math.min(factor * 1.5, 10);
      } else if (firstTry) {
        conductance *= 10;
        if (conductance > 1) break;
        this.solution.set(startSolution);
      } else {
        this.solution.set(bestSolution);
        conductance *= factor; factor = Math.sqrt(factor);
        if (factor < 1.0001) break;
        conductance /= factor;
      }
    }
    setGmin(baseGmin, initialGminAll);
    if (solved) return true;
    // engine.rs dc_solve_with, after gmin stepping: source stepping, then the pseudo-transient continuation. An OTA whose
    // output current source runs into its 0.8 V compliance tanh behind 1 kOhm made Newton cycle between the two sides of
    // the knee, and gmin stepping stopped at a fold of its path (gmin 4.7e-4 S); the WASM engine solves it by source
    // stepping (before, this engine gave up with W_OP and started at 0 V)
    if (this.sourceStep() || this.ptranStep()) return true;
    this.solution.set(startSolution);
    return false;
  }
  /** One DC Newton solve (engine.rs newton in Mode::Dc): a step of the operating point at OP_DT. */
  private dcNewton(): boolean { return this.stepOnce(OP_DT, true) === null; }
  /** engine.rs dc_solve_with, 3: source stepping. Every independent source at srcfact of its value (devices.ts Ctx sf),
   *  from 0, by 0.1 grown 1.5 times after each solve and cut to a quarter after a failure (from the last solution), at most
   *  400 tries, until the whole value. */
  private sourceStep(): boolean {
    this.solution.fill(0);
    try {
      this.srcFact = 0;
      if (!this.dcNewton()) return false;
      const bestSolution = this.solution.slice();
      let sourceFraction = 0, fractionStep = 0.1;
      for (let tries = 1; tries <= 400 && fractionStep >= 1e-5; tries++) {
        const nextFraction = Math.min(sourceFraction + fractionStep, 1);
        this.srcFact = nextFraction;
        if (this.dcNewton()) {
          sourceFraction = nextFraction; bestSolution.set(this.solution);
          if (sourceFraction >= 1) return true;
          fractionStep *= 1.5;
        } else { this.solution.set(bestSolution); fractionStep *= 0.25; }
      }
      return false;
    } finally { this.srcFact = 1; }
  }
  /** engine.rs dc_solve_with, 4: the pseudo-transient continuation. Every net is tied to the last solution through a
   *  conductance g (from 1 S): a solve cuts it to 0.2 of itself (0.7 when it took 6 iterations or more), a failure goes
   *  back to the last solution with 4 times g (up to 1 kS); below 1 pS the solve without it is the point. */
  private ptranStep(): boolean {
    const baseGmin = this.gmin, initialGminAll = this.gminAll;
    const setGmin = (conductance: number, allNodes: boolean) => { this.gmin = conductance; this.gminAll = allNodes; this.linearDirty = true; this.factorValid = false; };
    this.solution.fill(0);
    const bestSolution = this.solution.slice();
    let conductance = 1;
    try {
      for (let attempt = 0; attempt < 600; attempt++) {
        this.ptranRef = bestSolution;
        setGmin(conductance, true);
        if (this.dcNewton()) {
          bestSolution.set(this.solution);
          if (conductance < 1e-12) {
            this.ptranRef = null;
            setGmin(baseGmin, initialGminAll);
            return this.dcNewton();
          }
          conductance *= this.iters < 6 ? 0.2 : 0.7;
        } else {
          this.solution.set(bestSolution);
          conductance *= 4;
          if (conductance > 1e3) break;
        }
      }
      return false;
    } finally { this.ptranRef = null; setGmin(baseGmin, initialGminAll); }
  }
  /** The DC solve of operatingPoint: the pseudo-transient with the discrete states held. False when a step fails. */
  private dcSolve(initialDt = Math.min(this.maxStep, OP_DT)): boolean {
    const systemSize = this.unknownCount;
    let dt = initialDt, previousSolution = this.solution.slice(), settled = false, cuts = 0, growth = 10;
    for (let pass = 0; pass < OP_PASSES && !settled; pass++) {
      // a pass that does not converge (a switch closing around a saturated op-amp in a later round) is tried again with
      // an eighth of the step, as a transient step is, at most 12 times; the steps grow by 4 from there instead of 10
      if (this.stepOnce(dt, true)) { if (++cuts > 12) return false; dt /= 8; growth = 4; pass--; continue; }
      let movement = 0;
      for (let unknownIndex = 0; unknownIndex < systemSize; unknownIndex++) movement = Math.max(movement, Math.abs(this.solution[unknownIndex] - previousSolution[unknownIndex]) / (1e-6 + 1e-6 * Math.abs(this.solution[unknownIndex])));
      previousSolution.set(this.solution);
      settled = dt >= OP_DT && movement <= 1;
      dt = Math.min(dt * growth, OP_DT);
    }
    return true;
  }

  edit(doc: BscDoc): Diag[] {
    // keep node voltages by grid point and device state by part id
    const pointVoltages = new Map<string, number>();
    if (this.topology) for (const [pointKey, netNumber] of this.topology.netOf) pointVoltages.set(pointKey, netNumber < this.nodeCount ? this.nodeVoltages[netNumber] : 0);
    const savedDeviceStates = new Map<string, any>();
    for (const device of this.devices) savedDeviceStates.set(device.id + '|' + device.part.type, device.save());
    // live.rs edit: internal unknowns and branch currents by owner part id and order, nodes and branch currents counted
    // apart (beta hunt HM1: a tline rebuilt as a lossy line seeded its waves from branch currents of 0 A)
    const savedUnknowns = new Map<string, { nodes: number[]; brs: number[] }>();
    for (const device of this.devices) {
      const internalVoltages = device.internal.map(nodeNumber => (nodeNumber > 0 && nodeNumber < this.nodeCount ? this.nodeVoltages[nodeNumber] : 0));
      const branchCurrents: number[] = [];
      if (device.br >= 0) for (let branchOffset = 0; branchOffset < device.nBranch; branchOffset++) branchCurrents.push(this.solution[device.br + branchOffset] ?? 0);
      if (internalVoltages.length || branchCurrents.length) savedUnknowns.set(device.id, { nodes: internalVoltages, brs: branchCurrents });
    }
    const diags = this.build(doc, { pointVoltages, savedDeviceStates, savedUnknowns });
    this.startTran();
    this.startDigital();
    return diags;
  }

  // ------------------------------------------------------------ logic analyzer and MCU debugger (live.rs)
  /** the parts' digital channels and their edges (j2/digital.ts) */
  private dig: DigitalLog | null = null;
  /** the MCUs whose debugger is armed (live.rs dbg): checked after every step */
  private dbgDevs: Dev[] = [];
  /** after a load or an edit: the channels of the new parts, every value at the present time; no MCU is armed (the live
   *  core gives the breakpoints again, engine/mcuDebugCore.ts apply) */
  private startDigital() { this.dig = new DigitalLog(this.devices); this.dig.record(this.t); this.dbgDevs = []; }
  /** Logic-analyzer channels: [{ name: "U3.q0", width, part }], index = channel id, fixed until load / edit. */
  digitalChannels(): { name: string; width: number; part: string }[] { return this.dig ? this.dig.names.map(c => ({ ...c })) : []; }
  /** Digital edges since the last call (the first call after load / edit has every channel's value): NaN = unknown. */
  takeDigital(): { t: ArrayLike<number>; ch: ArrayLike<number>; value: ArrayLike<number> } { return this.dig ? this.dig.take() : { t: [], ch: [], value: [] }; }
  hasDigital() { return true; }
  hasDebug() { return true; }
  /** live.rs Live::debug: a debugger command for an MCU running the MCU language and its state. A resumed program runs the
   *  rest of the present instant at once; its pin changes restart the integration as a change in a step does. Throws an
   *  Error with diags for a part that is not there or has no program to debug. */
  debug(part: string, cmd: DbgCmd): DbgState {
    const partIndex = this.circuitDoc ? this.circuitDoc.parts.findIndex(candidate => candidate.id === part) : -1;
    const fail = (message: string, fix: string): never => { throw Object.assign(new Error(message), { diags: [diag('E_PARAM', message, fix, partIndex >= 0 ? [part] : [])] }); };
    if (partIndex < 0) fail(`There is no part ${part}.`, 'Pick an existing part id.');
    const device = this.devOfPart[partIndex];
    const debugMethod = device ? (device as unknown as { debug?: (command: DbgCmd, context: Ctx) => [DbgState, boolean] | null }).debug : undefined;
    const result = device && typeof debugMethod === 'function' ? debugMethod.call(device, cmd, this.ctx()) : null;
    if (!device || !result) return fail(`${part} has no program to debug.`, 'Debug an MCU part that runs the MCU language.');
    const [state, changed] = result;
    this.dbgDevs = this.dbgDevs.filter(armedDevice => armedDevice !== device);
    if (state.armed) this.dbgDevs.push(device);
    this.afterDeviceChange(changed);
    return state;
  }
  /** The first armed MCU whose program is halted (at a breakpoint or after a step), or "". */
  debugHalted(): string {
    for (const device of this.dbgDevs) if ((device as unknown as { isHalted?: () => boolean }).isHalted?.()) return device.id;
    return '';
  }
  /** engine.rs after_device_change: the parts' diagnostics, Console lines and digital values, and when a state changed
   *  the restart a change in a step makes (order 1, no truncation check on its first point, a short next step) */
  private afterDeviceChange(changed: boolean) {
    for (const device of this.diagnosticDevices) for (const diagnostic of (device as Talker).takeDiags!()) this.notes.push(diag(diagnostic.code, diagnostic.message, diagnostic.fix, [device.id], [], diagnostic.severity || 'warning', diagnostic.time ?? this.t));
    for (const device of this.consoleDevices) for (const line of (device as Talker).takeLog!()) if (this.logBuf.length < 10000) this.logBuf.push({ t: this.t, part: device.id, text: line.text });
    this.dig?.record(this.t);
    if (!changed) return;
    this.firstOrder = true;
    this.acceptedSinceRestart = 0;
    let nextStep = this.nextStepSize;
    const nextBreakpoint = this.nextBp();
    if (isFinite(nextBreakpoint)) nextStep = Math.max(Math.min(nextStep, 0.1 * (nextBreakpoint - this.t)), Math.min(EVENT_TOL, nextBreakpoint - this.t));
    this.nextStepSize = Math.max(nextStep, this.minStepSize);
  }

  dt() { return this.maxStep; }
  /** Fixed step of this engine (the linear matrix is rebuilt for the new step on the next advance). */
  setDt(dt: number) {
    if (!(dt > 0)) return;
    this.maxStep = dt;
    // live.rs set_dt: before the first step the first step is taken from this max step (start_tran), after that only the
    // limit changes (set_max_step)
    if (this.steps === 0) { this.startTran(); return; }
    const maxStep = this.maxStepNow();
    this.nextStepSize = Math.min(this.nextStepSize || dt, maxStep);
    this.minStepSize = isFinite(maxStep) ? Math.min(1e-11 * maxStep, LTE_OPTS.hmin) : LTE_OPTS.hmin;
  }
  runnable() { return this.loadedOk; }

  private build(rawDoc: BscDoc, previous: { pointVoltages: Map<string, number>; savedDeviceStates: Map<string, any>; savedUnknowns?: Map<string, { nodes: number[]; brs: number[] }> } | null): Diag[] {
    // a power flag with a voltage is a source to ground (powerSource.ts): this engine builds from the document with them added
    const doc = withPowerSources(rawDoc);
    this.circuitDoc = doc;
    this.maxStep = doc.sim && doc.sim.dt && doc.sim.dt > 0 ? doc.sim.dt : 20e-6;
    this.useTrapezoidal = (doc.sim as any)?.method !== 'be';
    const topology = this.topology = buildTopology(doc);
    const diags: Diag[] = [];
    const parts = doc.parts;
    for (const conflict of powerConflicts(rawDoc)) {
      diags.push(diag('E_PARAM', `The power flags of net ${conflict.net} give it two voltages: ${formatFlagVoltage(conflict.a.v)} at (${conflict.a.at[0]}, ${conflict.a.at[1]}) and ${formatFlagVoltage(conflict.b.v)} at (${conflict.b.at[0]}, ${conflict.b.at[1]}).`,
        `Give every flag of ${conflict.net} the same voltage, or rename one of them.`, [], [conflict.a.at, conflict.b.at]));
    }

    // devices
    this.devices = [];
    this.devOfPart = [];
    let nextNodeNumber = topology.nNets;
    const unsupported = new Map<string, string[]>();
    const isoSeen = new Set<string>();
    // r_iso / c_iso of a domain: from the first of its symbols that sets each, as bs-engine (circuit.rs mark_iso_barriers)
    const isoValue = (domain: string, key: string) => parts.find(part => part.type === 'gnd' && gndDomain(part.p) === domain && part.p?.[key] != null)?.p?.[key];
    parts.forEach((part, partIndex) => {
      // a bypassed part is not simulated (editor/bypass.ts): open leaves it out, a short is a wire in the topology already
      const bypass = bypassOf(part);
      if (bypass && part.type !== 'gnd' && (bypass === 'open' || part.pins.length === 2)) { this.devOfPart.push(null); return; }
      // one symbol per isolated ground domain carries the barrier (unless the domain is wired to the main ground)
      const domain = part.type === 'gnd' ? gndDomain(part.p) : '';
      const DeviceClass = domain && !isoSeen.has(domain) && topology.pinNets[partIndex][0] !== 0 ? (isoSeen.add(domain), IsoGnd) : J2_OVERRIDE[part.type] ?? J6_OVERRIDE[part.type] ?? DEVICES[part.type] ?? J2_DEVICES[part.type] ?? J1_DEVICES[part.type] ?? J4_DEVICES[part.type] ?? J6_DEVICES[part.type];
      if (DeviceClass === IsoGnd) part = { ...part, p: { ...part.p, r_iso: isoValue(domain, 'r_iso'), c_iso: isoValue(domain, 'c_iso') } };
      if (!DeviceClass) {
        this.devOfPart.push(null);
        if (part.type !== 'gnd') { const ids = unsupported.get(part.type) || []; ids.push(part.id); unsupported.set(part.type, ids); }
        return;
      }
      const device = new DeviceClass(part, topology.pinNets[partIndex]);
      const initErrors = device.init();
      for (const message of initErrors) diags.push(diag('E_PARAM', message, `Set a valid value for ${part.id} in the inspector.`, [part.id], part.pins.slice(0, 1)));
      for (const loadDiag of device.loadDiags) diags.push(diag(loadDiag.code, loadDiag.message, loadDiag.fix, [part.id], [], loadDiag.severity || 'error'));
      this.devices.push(device);
      this.devOfPart.push(device);
    });
    for (const [type, ids] of unsupported) {
      // the MCU language (pins by name, PWM, ADC, timers, buses) runs only in the Rust engine: it is not ported to this fallback
      if (type === 'mcu') {
        diags.push(diag('E_MODEL', `The code of ${ids.join(', ')} does not run in the JS live engine: the MCU language runs only in the WASM engine. ${ids.length > 1 ? 'They are' : 'It is'} left open here. If the WASM engine refused the program, fix the error shown with its code first.`,
          'Rebuild ui/src/engine/wasm/pkg with scripts/build-wasm.ps1, or run Simulate in the desktop app.', ids, [], 'warning'));
        continue;
      }
      diags.push(diag('E_MODEL', `The JS live engine has no model for type "${type}" (${ids.join(', ')}), so ${ids.length > 1 ? 'they are' : 'it is'} left open.`,
        'Use the WASM engine or Simulate for this part type.', ids, [], 'warning'));
    }
    // internal nodes then branch rows
    for (const device of this.devices) { device.internal = []; for (let internalIndex = 0; internalIndex < device.nInternal; internalIndex++) device.internal.push(nextNodeNumber++); }
    this.nodeCount = nextNodeNumber;
    let nextBranchRow = nextNodeNumber - 1;
    for (const device of this.devices) { if (device.nBranch) { device.br = nextBranchRow; nextBranchRow += device.nBranch; } }
    this.unknownCount = nextBranchRow;

    this.precheck(diags);

    const systemSize = this.unknownCount;
    this.linearMatrix = new Float64Array(systemSize * systemSize);
    this.systemMatrix = new Float64Array(systemSize * systemSize);
    this.rhs = new Float64Array(systemSize);
    this.solution = new Float64Array(systemSize);
    this.stepStartSolution = new Float64Array(systemSize);
    this.nodeVoltages = new Float64Array(nextNodeNumber);
    this.hasPerStepStamps = this.devices.some(device => device.perStep);
    this.hasNonlinearStamps = this.devices.some(device => device.nl);
    this.hasIteratingDevices = this.devices.some(device => device.iter || device.nl);
    this.rustInterfaceDevices = this.devices.filter(device => device.rust);
    // the parts that raise warnings while they run (an MCU's W_MCU_BUS) or write Console lines (its print)
    this.diagnosticDevices = this.devices.filter(device => typeof (device as Talker).takeDiags === 'function');
    this.consoleDevices = this.devices.filter(device => typeof (device as Talker).takeLog === 'function');
    // the parts a frame asks for extras: an own extra(), or a junction temperature (heat())
    this.extraReadoutDevices = this.devices.filter(device => device.hasExtra || device.part.type === 'reg' || device.part.type === 'vref' || device.part.type === 'opamp');
    this.updateDevices = this.devices.filter(device => (device.iter || device.nl) && !device.rust);
    this.stampZDevices = this.devices.filter(device => owns(device, 'stampZ'));
    this.stampNLDevices = this.devices.filter(device => owns(device, 'stampNL'));
    this.eventDevices = this.devices.filter(device => owns(device, 'event'));
    this.maxStepDevices = this.devices.filter(device => owns(device, 'maxStep'));
    this.breakpointDevices = this.devices.filter(device => owns(device, 'nextBreakpoint'));
    this.lteDeviceIndices = this.devices.flatMap((device, deviceIndex) => (owns(device, 'lte') ? [deviceIndex] : []));
    this.stateLoadDevices = this.devices.filter(device => owns(device, 'lte') && owns(device, 'stampNL'));
    this.producesHeat = this.devices.map(device => HEAT_TYPES.has(device.part.type));
    this.linearDirty = true;
    this.factorValid = false;
    this.zeroPinCurrents = parts.map(part => part.pins.map(() => 0));

    if (previous) {
      for (const [pointKey, netNumber] of topology.netOf) { const voltage = previous.pointVoltages.get(pointKey); if (voltage !== undefined && netNumber > 0) this.solution[netNumber - 1] = voltage; }
      if (previous.savedUnknowns) for (const device of this.devices) {
        const saved = previous.savedUnknowns.get(device.id);
        if (!saved) continue;
        device.internal.forEach((nodeNumber, internalIndex) => { if (internalIndex < saved.nodes.length && nodeNumber > 0) this.solution[nodeNumber - 1] = saved.nodes[internalIndex]; });
        if (device.br >= 0) for (let branchOffset = 0; branchOffset < device.nBranch && branchOffset < saved.brs.length; branchOffset++) this.solution[device.br + branchOffset] = saved.brs[branchOffset];
      }
      for (let nodeIndex = 1; nodeIndex < nextNodeNumber; nodeIndex++) this.nodeVoltages[nodeIndex] = this.solution[nodeIndex - 1];
      // engine.rs init_from: one load in DC mode records every part's charges and fluxes (a tline's waves) at the kept
      // voltages and currents, before the saved states go back. A capacitor added while running (or one renamed) started
      // empty on a charged net and pulled it down (beta hunt HM1: 0.33 V to 0.011 V in 20 us; WASM keeps 0.343 V). The
      // parts with a discrete state keep their own, as in the WASM engine (no accept there).
      // The load goes into scratch arrays (it wires the parts that number their elements at the first stamp); a part that
      // cannot take it keeps the state it was built with, as before.
      if (systemSize > 0) {
        const c: Ctx = { S: systemSize, A: new Float64Array(systemSize * systemSize), z: new Float64Array(systemSize), x: this.solution, t: this.t, dt: OP_DT, trap: false, dc: true, ms: this.maxStep };
        for (const device of this.devices) {
          if (DISCRETE.has(device.part.type) || OP_HOLD.has(device.part.type)) continue;
          try { device.stampA(c); if (device.nl) device.stampNL(c); device.stampZ(c); device.accept(c); } catch { /* the part's own start state stays */ }
          device.changed = false;
          device.matrixChanged = false;
        }
      }
      for (const device of this.devices) { const savedState = previous.savedDeviceStates.get(device.id + '|' + device.part.type); if (savedState !== undefined) device.restore(savedState); }
    }
    this.loadedOk = !diags.some(diagnostic => diagnostic.severity === 'error');
    return diags;
  }

  private precheck(diags: Diag[]) {
    const { circuitDoc: doc, topology: topo } = this;
    const parts = doc.parts;
    const nonGroundParts = parts.filter(part => part.type !== 'gnd');
    if (nonGroundParts.length && !topo.hasGround) {
      diags.push(diag('E_NO_GROUND', 'The circuit has no ground part, so no voltage has a reference.', 'Place a ground (G) on the negative side of the main supply.'));
    }
    // unconnected pins (grouped per part)
    const openByPart = new Map<string, { pins: number[]; at: Pt[] }>();
    for (const openPin of topo.openPins) {
      const group = openByPart.get(openPin.part) || { pins: [], at: [] };
      group.pins.push(openPin.pin + 1); group.at.push(openPin.at); openByPart.set(openPin.part, group);
    }
    for (const [id, group] of openByPart) {
      diags.push(diag('E_UNCONNECTED_PIN', `${id} pin${group.pins.length > 1 ? 's' : ''} ${group.pins.join(', ')} touch${group.pins.length > 1 ? '' : 'es'} nothing.`,
        `Draw a wire from ${id} pin ${group.pins[0]} to the circuit, or delete ${id}.`, [id], group.at, 'warning'));
    }
    // voltage source short / loop (sources and inductors)
    const sourceParents = new Map<number, number>();
    const findSourceRoot = (net: number): number => { while ((sourceParents.get(net) ?? net) !== net) net = sourceParents.get(net)!; return net; };
    const loopMembers: string[] = [];
    parts.forEach((part, partIndex) => {
      const isVoltageSource = VSRC_TYPES.has(part.type), isInductor = part.type === 'ind' || part.type === 'battery';
      if (!isVoltageSource && !isInductor) return;
      const [net1, net2] = topo.pinNets[partIndex];
      if (net1 === undefined || net2 === undefined) return;
      if (net1 === net2 && isVoltageSource) {
        diags.push(diag('E_VSRC_SHORT', `${part.id} has both pins on the same net (${describeNet(topo, net1)}), so its voltage is shorted.`,
          `Move one end of ${part.id} or remove the wire that shorts it.`, [part.id], part.pins.slice(0, 2)));
        return;
      }
      const root1 = findSourceRoot(net1), root2 = findSourceRoot(net2);
      loopMembers.push(part.id);
      if (root1 === root2) {
        const others = loopMembers.filter(id => id !== part.id);
        diags.push(diag('E_VSRC_LOOP', `${part.id} closes a loop made only of voltage sources and inductors (with ${others.slice(0, 4).join(', ') || 'itself'}).`,
          `Add a small series resistance (e.g. 10 mΩ) in the loop, or remove ${part.id}.`, [part.id, ...others.slice(0, 4)], part.pins.slice(0, 2)));
      } else sourceParents.set(root1, root2);
    });
    // floating nets: union over DC-conducting pin groups
    const floatingParents = new Map<number, number>();
    const findFloatingRoot = (net: number): number => { while ((floatingParents.get(net) ?? net) !== net) net = floatingParents.get(net)!; return net; };
    const unionFloating = (net1: number, net2: number) => { const root1 = findFloatingRoot(net1), root2 = findFloatingRoot(net2); if (root1 !== root2) floatingParents.set(root1, root2); };
    const pinCounts = new Array(topo.nNets).fill(0);
    parts.forEach((part, partIndex) => {
      topo.pinNets[partIndex].forEach(net => { if (part.type !== 'gnd') pinCounts[net]++; });
      for (const group of j2DcGroups(part) ?? j1DcGroups(part) ?? j4DcGroups(part) ?? j6DcGroups(part) ?? dcGroups(part)) {
        const nets = group.map(pinIndex => (pinIndex < 0 ? 0 : topo.pinNets[partIndex][pinIndex])).filter(net => net !== undefined);
        for (let netIndex = 1; netIndex < nets.length; netIndex++) unionFloating(nets[0], nets[netIndex]);
      }
    });
    // engine.rs weak_nets: the nets with no DC path to ground through the parts' conducting groups get gmin to ground (so the
    // matrix stays regular), the others none. A part this engine leaves open (no model) joins nothing here: its nets get
    // gmin as every node did before
    const weakParents = new Map<number, number>();
    const findWeakRoot = (net: number): number => { while ((weakParents.get(net) ?? net) !== net) net = weakParents.get(net)!; return net; };
    parts.forEach((part, partIndex) => {
      const device = this.devOfPart[partIndex];
      if (part.type !== 'gnd' && (!device || device.open)) return;
      for (const group of j2DcGroups(part) ?? j1DcGroups(part) ?? j4DcGroups(part) ?? j6DcGroups(part) ?? dcGroups(part)) {
        const nets = group.map(pinIndex => (pinIndex < 0 ? 0 : topo.pinNets[partIndex][pinIndex])).filter(net => net !== undefined);
        for (let netIndex = 1; netIndex < nets.length; netIndex++) { const root1 = findWeakRoot(nets[0]), root2 = findWeakRoot(nets[netIndex]); if (root1 !== root2) weakParents.set(root1, root2); }
      }
    });
    this.weak = [];
    for (let net = 1; net < topo.nNets; net++) if (findWeakRoot(net) !== findWeakRoot(0)) this.weak.push(net);
    if (topo.hasGround) {
      const reported = new Set<number>();
      const groundRoot = findFloatingRoot(0);
      for (let net = 1; net < topo.nNets; net++) {
        if (pinCounts[net] < 2) continue; // a lone pin is E_UNCONNECTED_PIN
        const root = findFloatingRoot(net);
        if (root === groundRoot || reported.has(root)) continue;
        reported.add(root);
        const ids = new Set<string>(), at: Pt[] = [];
        parts.forEach((part, partIndex) => topo.pinNets[partIndex].forEach((partNet, pinIndex) => { if (partNet === net) { ids.add(part.id); at.push(part.pins[pinIndex]); } }));
        const first = [...ids][0];
        // checks.rs check_floating: isolated grounds / shields and nets held only by open or no-model pins (connectors, boxes
        // without a model, switches) are normal on imported boards: a warning, gmin ties them to ground and the rest runs
        const benign = Array.from({ length: topo.nNets - 1 }, (_, netOffset) => netOffset + 1).some(otherNet => findFloatingRoot(otherNet) === root && (/GND|SHIELD|EARTH/.test((topo.netNames.get(otherNet) ?? '').toUpperCase())
          || parts.some((part, partIndex) => PASSTHROUGH.has(part.type) && topo.pinNets[partIndex].includes(otherNet))));
        diags.push(diag(benign ? 'W_FLOATING_NET' : 'E_FLOATING_NET', `${describeNet(topo, net)} has no DC path to ground.${benign ? ' It is held at 0 V by gmin (1e-12 S).' : ''}`,
          `Add a resistor from this net to ground${first ? ' or connect ' + first + ' to the circuit' : ''}.`, [...ids], at.slice(0, 6), benign ? 'warning' : 'error'));
      }
    }
    // current source with an open path
    parts.forEach((part, partIndex) => {
      if (!ISRC_TYPES.has(part.type) || part.type === 'vccs') return;
      const [net1, net2] = topo.pinNets[partIndex];
      if (net1 === net2) return;
      for (const net of [net1, net2]) {
        if (net !== undefined && pinCounts[net] < 2 && net !== 0) {
          diags.push(diag('E_ISRC_OPEN', `${part.id} has no path for its current: pin ${net === net1 ? 1 : 2} connects to nothing.`,
            `Connect both pins of ${part.id} to the circuit.`, [part.id], part.pins.slice(0, 2)));
          break;
        }
      }
    });
  }

  /** live.rs send_text: text typed into the Console for a part (a USB-UART bridge sends it on TXD, j6/chipx.ts textIn) */
  sendText(id: string, text: string): Diag | null {
    const idx = this.circuitDoc.parts.findIndex(p => p.id === id);
    if (idx < 0) return diag('E_PARAM', `There is no part ${id}.`, 'Pick an existing part id.');
    const d = this.devOfPart[idx] as (Dev & { textIn?: (s: string) => boolean }) | null;
    if (d && typeof d.textIn === 'function' && d.textIn(text)) return null;
    return diag('E_PARAM', `${id} does not take text from the Console.`, 'Send text to a USB-UART bridge (chip, variant usb_uart).', [id]);
  }

  setParam(id: string, key: string, value: unknown): Diag | null {
    const partIndex = this.circuitDoc.parts.findIndex(part => part.id === id);
    if (partIndex < 0) return diag('E_PARAM', `No part named ${id} in the circuit.`, 'Check the part id.', [], []);
    const part = this.circuitDoc.parts[partIndex];
    const device = this.devOfPart[partIndex];
    // keep our doc copy in sync (the editor sends a new doc on topology edits only)
    const parameters = { ...(part.p || {}), [key]: value };
    const updatedPart = { ...part, p: parameters };
    if (key === 'variant') { delete parameters.variant; (updatedPart as any).variant = value; }
    this.circuitDoc = { ...this.circuitDoc, parts: this.circuitDoc.parts.map((candidate, index) => (index === partIndex ? updatedPart : candidate)) };
    // an isolated ground's r_iso / c_iso are its domain's, carried by the domain's first symbol: rebuild (state kept)
    if (part.type === 'gnd') return this.edit(this.circuitDoc).find(diagnostic => diagnostic.severity === 'error') ?? null;
    // a variant picks the model (wasm.ts setParam reloads through edit for it), and tline.rs TLine has no update: every
    // tline value rebuilds it there, so an ideal line set to a geometry, or given r, g or nseg, becomes tline.ts's lossy
    // line (beta hunt HM1: it kept the ideal model, left open with E_MODEL "no model for a coax")
    if (key === 'variant' || part.type === 'tline') return this.edit(this.circuitDoc).find(diagnostic => diagnostic.severity === 'error') ?? null;
    // a datasheet key of a resistor, capacitor or inductor can switch its model or add nodes and branches: rebuild too
    if ((part.type === 'vcvs' || part.type === 'vccs') && ['vmin', 'vmax', 'imin', 'imax'].includes(key)) return this.edit(this.circuitDoc).find(diagnostic => diagnostic.severity === 'error') ?? null;
    if (PASSIVE_TYPES.has(part.type) && PASSIVE_STRUCT_KEYS.has(key)) return this.edit(this.circuitDoc).find(diagnostic => diagnostic.severity === 'error') ?? null;
    // an op-amp's second pole (pm) or input capacitors (cin) add nodes: rebuild (ics.rs Opamp::update refuses them in place)
    if (part.type === 'opamp' && (key === 'pm' || key === 'cin')) return this.edit(this.circuitDoc).find(diagnostic => diagnostic.severity === 'error') ?? null;
    if (!device) return null;
    if ((key === 'freq' || key === 'period') && typeof value === 'number') (device as unknown as { retune?: (parameter: string, parameterValue: number, time: number) => void }).retune?.(key, value, this.t);
    device.part = updatedPart;
    const unchanged = part.p?.[key] === value;
    const initErrors = device.init();
    // a value that adds or removes an internal node (an ESR, a MOSFET's RD or RS) needs new rows: rebuild, state kept
    if (device.nInternal !== device.internal.length) return this.edit(this.circuitDoc).find(diagnostic => diagnostic.severity === 'error') ?? null;
    this.linearDirty = true;
    this.factorValid = false;
    // live.rs set_param: a value set outright is a new circuit from here, the integration starts again with a short step
    // (engine.rs restart_step: order 1, no truncation check on the first point, min(max step / 10, a tenth of the gap to the
    // next breakpoint) / 10)
    if (!unchanged) {
      this.firstOrder = true; this.acceptedSinceRestart = 0;
      const maxStep = this.maxStepNow(), nextBreakpoint = this.nextBp(), breakpointGap = isFinite(nextBreakpoint) ? nextBreakpoint - this.t : Infinity;
      const restartStep = Math.min((isFinite(maxStep) ? maxStep : 1e-6) / 10, 0.1 * breakpointGap) / 10;
      this.nextStepSize = Math.max(Math.min(this.nextStepSize, restartStep), this.minStepSize);
    }
    if (initErrors.length) return diag('E_PARAM', initErrors[0], `Set a valid value for ${id}.${key}.`, [id], part.pins.slice(0, 1));
    if (device.loadDiags.length) { const loadDiag = device.loadDiags[0]; return diag(loadDiag.code, loadDiag.message, loadDiag.fix, [id], [], loadDiag.severity || 'error'); }
    return null;
  }

  private ctx(): Ctx { return { S: this.unknownCount, A: this.systemMatrix, z: this.rhs, x: this.solution, t: this.t, dt: this.maxStep, trap: this.useTrapezoidal }; }

  /** One step of iterative refinement of the solve in x (engine.rs newton): r = z - A x, x += A^-1 r. Returns the noise,
   *  the largest correction against its tolerance (reltol |x| + vntol for a voltage, abstol for a current), at most 1e3. */
  private refine(): number {
    const systemSize = this.unknownCount, matrix = this.systemMatrix, solution = this.solution, rhs = this.rhs, residual = this.residualBuffer.length === systemSize ? this.residualBuffer : (this.residualBuffer = new Float64Array(systemSize)), correction = this.correctionBuffer.length === systemSize ? this.correctionBuffer : (this.correctionBuffer = new Float64Array(systemSize));
    this.lu.residual(matrix, solution, rhs, residual);
    this.lu.solve(residual, correction);
    const nodeUnknownCount = this.nodeCount - 1, options = LTE_OPTS;
    let noise = 1;
    for (let unknownIndex = 0; unknownIndex < systemSize; unknownIndex++) {
      solution[unknownIndex] += correction[unknownIndex];
      const tolerance = options.reltol * Math.abs(solution[unknownIndex]) + (unknownIndex >= nodeUnknownCount ? options.abstol : 1e-6);
      const ratio = Math.abs(correction[unknownIndex]) / tolerance;
      if (ratio > noise) noise = ratio;
    }
    return Math.min(noise, 1e3);
  }
  /** engine.rs kcl_floor: 64 eps times the largest row sum of |A_rk x_k| at the new solution, the round-off floor of the
   *  branch currents and the parts' current tests */
  private kclFloor(): number {
    return 64 * Number.EPSILON * this.lu.rowAbsMax(this.systemMatrix, this.solution);
  }
  /** the parts with their own stampZ, stampNL, event, maxStep, nextBreakpoint, lte (the indices), in part order, and
   *  whether heat() gives a part a temperature */
  private stampZDevices: Dev[] = []; private stampNLDevices: Dev[] = []; private eventDevices: Dev[] = []; private maxStepDevices: Dev[] = []; private breakpointDevices: Dev[] = [];
  private lteDeviceIndices: number[] = []; private producesHeat: boolean[] = [];
  /** the parts on engine.rs newton's device interface (limitLoad, converged) and the others with update() */
  private rustInterfaceDevices: Dev[] = [];
  private extraReadoutDevices: Dev[] = [];
  /** the nonlinear parts that own integration states: loaded once more at a converged transient solution (engine.rs
   *  load_states_at_solution), into the scratch matrix stateLoadMatrix */
  private stateLoadDevices: Dev[] = [];
  private stateLoadMatrix = new Float64Array(0);
  private stateLoadRhs = new Float64Array(0);
  private updateDevices: Dev[] = [];
  private residualBuffer = new Float64Array(0);
  /** work buffers of stepOnce (the matrix without the nonlinear stamps, the two iterates before the solve) */
  private baseMatrixBuffer = new Float64Array(0);
  private lastIterateBuffer = new Float64Array(0);
  private beforeLastIterateBuffer = new Float64Array(0);
  private correctionBuffer = new Float64Array(0);
  /** the noise of the last solve (engine.rs solve_noise): it widens the truncation tolerance */
  private solveNoise = 1;

  private buildLinear(context: Ctx, dt: number) {
    const systemSize = this.unknownCount, matrix = this.linearMatrix;
    matrix.fill(0);
    const linearContext: Ctx = { ...context, A: matrix, dt };
    // the stamp guard of the LU (devices.ts guardOn): whether this matrix is zero outside the LU's pattern of A, known
    // from the stamps (once the LU has a pattern for this size); the gmin goes on the diagonal, checked here
    const lu = this.lu, patternReady = lu.S === systemSize && lu.ready(), mask = patternReady ? lu.mask : null;
    let outsidePattern = false;
    // gmin on the weak nets only (engine.rs weak_h); the rescue gmin of a first step too near singular on every node
    if (this.gminAll) for (let row = 0; row < this.nodeCount - 1; row++) { matrix[row * systemSize + row] += this.gmin; if (mask && mask[row * systemSize + row] === 1 && matrix[row * systemSize + row] !== 0) outsidePattern = true; }
    else for (const net of this.weak) { const diagonal = (net - 1) * systemSize + net - 1; matrix[diagonal] += this.gmin; if (mask && mask[diagonal] === 1 && matrix[diagonal] !== 0) outsidePattern = true; }
    guardOn(mask);
    for (const device of this.devices) if (!device.perStep) device.stampA(linearContext);
    if (guardOff()) outsidePattern = true;
    this.linearPatternEpoch = patternReady && !outsidePattern ? lu.epoch : -1;
    this.linearDirty = false;
  }
  /** the LU epoch in which Alin was found zero outside the LU's pattern of A (by the stamp guard), else -1 */
  private linearPatternEpoch = -1;

  /** One step of size dt. Returns null on success or the worst device on Newton failure. `op`: a step of the operating
   *  point (operatingPoint): backward Euler at the present time, which does not move, held parts not accepted. */
  private stepOnce(dt: number, isOperatingPoint = false, forceBackwardEuler = false, detectEvent = false, shouldReject: ((context: Ctx, eventFound: boolean) => boolean) | null = null, iterationCap = 0, gear?: [number, number, number]): { dev: Dev | null; singular: number; event?: boolean; lte?: boolean } | null {
    const systemSize = this.unknownCount;
    if (systemSize === 0) { if (!isOperatingPoint) this.t += dt; return null; }
    const solvedTime = isOperatingPoint ? this.t : this.t + dt;
    const activeGear = isOperatingPoint ? undefined : gear;
    const useTrapezoidalRule = isOperatingPoint || forceBackwardEuler || activeGear ? false : this.useTrapezoidal;
    const context: Ctx = { S: systemSize, A: this.systemMatrix, z: this.rhs, x: this.solution, t: solvedTime, dt, trap: useTrapezoidalRule, gear: activeGear, dc: isOperatingPoint, ms: this.maxStep, xp: this.stepStartSolution, tp: this.t, sf: this.srcFact };
    const gearCoefficient = activeGear ? activeGear[0] : 0;
    if (this.linearDirty || dt !== (this as any)._linDt || useTrapezoidalRule !== (this as any)._linTrap || gearCoefficient !== (this as any)._linGear) { this.buildLinear(context, dt); (this as any)._linDt = dt; (this as any)._linTrap = useTrapezoidalRule; (this as any)._linGear = gearCoefficient; this.factorValid = false; }
    this.stepStartSolution.set(this.solution);
    // the iteration state of the nonlinear parts (junction voltages): a step that fails starts the next try from where the
    // last accepted step left them, not from the failed iteration's last guess (D14)
    const savedSnapshots = this.hasIteratingDevices ? this.devices.map(device => (device.iter || device.nl ? device.snap() : undefined)) : null;
    const restoreStart = () => { this.solution.set(this.stepStartSolution); if (savedSnapshots) this.devices.forEach((device, deviceIndex) => { if (savedSnapshots[deviceIndex] !== undefined) device.unsnap(savedSnapshots[deviceIndex]); }); };
    // the matrix is zero outside the LU's pattern of A when Alin is (in this LU epoch) and no stamp since left a nonzero
    // there (devices.ts guardOn): the LU then leaves out its check of those positions (the same factors, solve and bits)
    const lu = this.lu;
    let zeroOutsidePattern = this.linearPatternEpoch >= 0 && this.linearPatternEpoch === lu.epoch && lu.ready();
    const buildSystemMatrix = () => {
      this.systemMatrix.set(this.linearMatrix);
      if (this.hasPerStepStamps) {
        guardOn(zeroOutsidePattern ? lu.mask : null);
        for (const device of this.devices) if (device.perStep) device.stampA(context);
        if (guardOff()) zeroOutsidePattern = false;
      }
    };
    let baseMatrix: Float64Array | null = null;
    if (!this.hasNonlinearStamps) {
      if (!this.factorValid || this.hasPerStepStamps) {
        buildSystemMatrix();
        if (!this.lu.factor(this.systemMatrix, systemSize, zeroOutsidePattern)) return { dev: null, singular: this.lu.failCol };
        this.factorValid = !this.hasPerStepStamps;
      }
    } else {
      buildSystemMatrix();
      if (this.baseMatrixBuffer.length !== this.systemMatrix.length) this.baseMatrixBuffer = new Float64Array(this.systemMatrix.length);
      baseMatrix = this.baseMatrixBuffer; baseMatrix.set(this.systemMatrix);
    }
    let iteration = 0, converged = false, worstDevice: Dev | null = null;
    const defaultIterationLimit = iterationCap > 0 ? iterationCap : isOperatingPoint ? OP_ITER : this.itl;
    // engine.rs newton: a transient solve at the default limit gets more iterations while it is still walking one way, up
    // to 5 times as many (a limit the doctor raised is kept as it is)
    let iterationLimit = defaultIterationLimit;
    const maximumIterations = !isOperatingPoint && iterationCap === 0 && defaultIterationLimit === MAX_ITER ? 5 * MAX_ITER : defaultIterationLimit;
    // the two iterates before this solve (engine.rs newton: the damping of a 2-cycle)
    if (this.lastIterateBuffer.length !== systemSize) { this.lastIterateBuffer = new Float64Array(systemSize); this.beforeLastIterateBuffer = new Float64Array(systemSize); }
    const lastIterate = this.lastIterateBuffer, beforeLastIterate = this.beforeLastIterateBuffer;
    lastIterate.set(this.solution);
    // engine.rs newton: tiny steps make capacitor conductances (C/h) dwarf the rest, so from the third iteration on (or when
    // ag0 times the live step exceeds 1e4) one step of iterative refinement keeps the solve exact; the size of its
    // correction against the tolerance is the solve's noise, which widens the truncation tolerance (solve_noise)
    const integrationConductance = activeGear ? activeGear[0] : useTrapezoidalRule ? 2 / dt : 1 / dt;
    const refineAlways = !isOperatingPoint && isFinite(this.maxStep) && integrationConductance * this.maxStep > 1e4;
    this.solveNoise = 1;
    const rustDevices = this.rustInterfaceDevices, updateDevices = this.updateDevices, nodeUnknownCount = this.nodeCount - 1, options = LTE_OPTS;
    for (; iteration < maximumIterations; iteration++) {
      if (iteration >= iterationLimit) break;
      beforeLastIterate.set(lastIterate); lastIterate.set(this.solution);
      // engine.rs newton: every part's load limits the solution against its last load (noncon when a junction was limited);
      // the first iteration of a transient point takes the solution as it is (pred)
      let loadLimited = false;
      const predict = !isOperatingPoint && iteration === 0;
      if (iteration > 0 || predict) for (const device of rustDevices) if (device.limitLoad(context, predict)) loadLimited = true;
      this.rhs.fill(0);
      if (baseMatrix) {
        this.systemMatrix.set(baseMatrix);
        // the pattern may have grown in the last factorization: its mask now (a smaller set, still zero in baseMatrix)
        const canSkipOutsideChecks = zeroOutsidePattern && lu.ready();
        guardOn(canSkipOutsideChecks ? lu.mask : null);
        for (const device of this.stampNLDevices) if (device.nl) device.stampNL(context);
        const stampedOutsidePattern = guardOff();
        if (!this.lu.factor(this.systemMatrix, systemSize, canSkipOutsideChecks && !stampedOutsidePattern)) { restoreStart(); return { dev: null, singular: this.lu.failCol }; }
      }
      for (const device of this.stampZDevices) device.stampZ(context);
      // engine.rs newton (ptran_ref): the pseudo-transient continuation ties every net to the last solution through the
      // stepping conductance (gmin on every net, buildLinear)
      const ptranReference = this.ptranRef;
      if (ptranReference && this.gminAll) for (let row = 0; row < nodeUnknownCount; row++) this.rhs[row] += this.gmin * ptranReference[row];
      this.lu.solve(this.rhs, this.solution);
      const refined = !isOperatingPoint && (iteration >= 2 || refineAlways);
      if (refined) this.solveNoise = this.refine();
      else this.solveNoise = 1;
      if (!this.hasIteratingDevices) { converged = true; break; }
      // engine.rs newton: converged when no part limited, from the second iteration on, every unknown within reltol of the
      // larger of its new and old value plus vntol (a voltage) or abstol (a current), plus from the fourth iteration the
      // round-off of the refined solve (4 |correction|); a transient branch current also passes within the round-off floor
      // of the KCL rows
      converged = !loadLimited && iteration > 0;
      let currentFloor = -1;
      if (converged) {
        const solution = this.solution, correction = this.correctionBuffer, noisy = refined && iteration >= 3;
        for (let unknownIndex = 0; unknownIndex < systemSize; unknownIndex++) {
          const newValue = solution[unknownIndex], oldValue = lastIterate[unknownIndex], isBranchCurrent = unknownIndex >= nodeUnknownCount;
          const tolerance = options.reltol * Math.max(Math.abs(newValue), Math.abs(oldValue)) + (isBranchCurrent ? options.abstol : VNTOL) + (noisy ? 4 * Math.abs(correction[unknownIndex]) : 0);
          const difference = Math.abs(newValue - oldValue);
          if (difference > tolerance) {
            if (isBranchCurrent && !isOperatingPoint) { if (currentFloor < 0) currentFloor = this.kclFloor(); if (difference > currentFloor) { converged = false; break; } }
            else { converged = false; break; }
          }
        }
      }
      let largestChange = 0;
      for (const device of updateDevices) {
        const change = device.update(context);
        if (change > 0) { converged = false; if (change > largestChange) { largestChange = change; worstDevice = device; } }
      }
      if (!converged && largestChange === 0) for (const device of rustDevices) { const movement = device.moved(context, lastIterate); if (movement > largestChange) { largestChange = movement; worstDevice = device; } }
      // engine.rs newton: a transient solve not converged after 8 iterations that reverses direction is caught in a 2-cycle
      // between two linearisations: take half of the update, which breaks the cycle (the parts take the halved point)
      let reverses = false;
      if (!converged && (iteration >= 8 || iteration + 1 >= iterationLimit)) {
        let directionProduct = 0;
        for (let unknownIndex = 0; unknownIndex < systemSize; unknownIndex++) directionProduct += (this.solution[unknownIndex] - lastIterate[unknownIndex]) * (lastIterate[unknownIndex] - beforeLastIterate[unknownIndex]);
        reverses = directionProduct < 0;
      }
      if (iteration >= 8 && reverses) {
        for (let unknownIndex = 0; unknownIndex < systemSize; unknownIndex++) this.solution[unknownIndex] = 0.5 * (this.solution[unknownIndex] + lastIterate[unknownIndex]);
        for (const device of updateDevices) device.update(context);
      }
      // the limit is lifted one iteration at a time while the update still goes the same way (two saturated transistors
      // cut off at once come down their junctions' exponential about one thermal voltage per iteration)
      if (!isOperatingPoint && !converged && iteration + 1 >= iterationLimit && iterationLimit < maximumIterations && !reverses) iterationLimit++;
      if (converged && rustDevices.length) {
        let devicesConverged = true;
        for (const device of rustDevices) if (!device.converged(context)) { devicesConverged = false; break; }
        if (!devicesConverged && !isOperatingPoint && iteration >= 2) {
          // the parts' current tests share the round-off floor of the KCL rows
          const floor = this.kclFloor();
          if (floor > options.abstol) {
            CONV.abstol = floor;
            devicesConverged = true;
            for (const device of rustDevices) if (!device.converged(context)) { devicesConverged = false; break; }
            CONV.abstol = options.abstol;
          }
        }
        converged = devicesConverged;
      }
      if (converged) break;
    }
    this.iters = iteration + 1;
    if (!converged) { restoreStart(); return { dev: worstDevice, singular: -1 }; }
    for (let unknownIndex = 0; unknownIndex < systemSize; unknownIndex++) if (!isFinite(this.solution[unknownIndex])) { restoreStart(); return { dev: worstDevice, singular: -1 }; }
    // engine.rs load_states_at_solution: after a converged transient solve the parts that own integration states load once
    // more at the solution (their last load was at the iterate before it), so the charges, the limiting memory and the
    // values their accept reads are the solution's; the matrix of that load is thrown away
    if (!isOperatingPoint && this.hasIteratingDevices && this.stateLoadDevices.length) {
      if (this.stateLoadMatrix.length !== systemSize * systemSize) { this.stateLoadMatrix = new Float64Array(systemSize * systemSize); this.stateLoadRhs = new Float64Array(systemSize); }
      this.stateLoadMatrix.fill(0); this.stateLoadRhs.fill(0);
      const stateContext: Ctx = { ...context, A: this.stateLoadMatrix, z: this.stateLoadRhs };
      for (const device of this.stateLoadDevices) if (device.nl) { if (device.rust) device.limitLoad(stateContext, false); device.stampNL(stateContext); }
    }
    // engine.rs step: a part whose discrete state this solution changes cuts the step (to EVENT_TOL), so the change
    // happens at the crossing, not up to a whole step after it
    const eventFound = detectEvent && this.eventDevices.some(device => device.event(context));
    if (eventFound && dt > EVENT_TOL) { restoreStart(); return { dev: null, singular: -1, event: true }; }
    // engine.rs step: the truncation check of the solved step (the states before accept), which may turn it down. Every
    // part's integration states are taken at the solution (engine.rs load_states_at_solution loads them there)
    if (shouldReject && shouldReject(context, eventFound)) { restoreStart(); return { dev: null, singular: -1, lte: true }; }
    this.t = solvedTime;
    for (let deviceIndex = 0; deviceIndex < this.devices.length; deviceIndex++) {
      const device = this.devices[deviceIndex];
      if (isOperatingPoint && (OP_HOLD.has(device.part.type) || DISCRETE.has(device.part.type))) continue;
      if (isOperatingPoint && OP_NO_EDGE.has(device.part.type)) {
        // the clock level is taken, no edge acted on: the stored bit and the outputs stay
        const savedState = device.save(); device.accept(context); device.restore({ ...savedState, lastClk: (device.save() as { lastClk: boolean }).lastClk });
      } else device.accept(context);
      if (!isOperatingPoint && this.producesHeat[deviceIndex]) this.heat(device, context);
      if (device.matrixChanged) { device.matrixChanged = false; if (!device.perStep) this.linearDirty = true; this.factorValid = false; }
    }
    for (let nodeIndex = 1; nodeIndex < this.nodeCount; nodeIndex++) this.nodeVoltages[nodeIndex] = this.solution[nodeIndex - 1];
    return null;
  }

  /** Junction self-heating of the parts this engine gives a temperature (reg, vref, op-amp): Tj = Ta + P Rth, with the time
   *  constant Rth Cth, moved once per accepted step (one step behind the power, where the Rust engine iterates it inside the
   *  step). The semiconductors have no temperature model here, so they do not heat (docs/DEVICES.md, Junction self-heating). */
  private heat(device: Dev, context: Ctx) {
    const parameters = device.part.p ?? {};
    if (device.part.type !== 'reg' && device.part.type !== 'vref' && device.part.type !== 'opamp') return;
    const rthJa = Number(parameters.rth_ja), thermalResistance = rthJa > 0 ? rthJa : (Number(parameters.rth_jc) > 0 ? Number(parameters.rth_jc) : 0) + (Number(parameters.rth_ca) > 0 ? Number(parameters.rth_ca) : 0);
    if (!(thermalResistance > 0) || !isFinite(thermalResistance)) return;
    const ambient = parameters.tamb !== undefined && parameters.tamb !== '' ? Number(parameters.tamb) : parameters.temp !== undefined && parameters.temp !== '' ? Number(parameters.temp) : 25; // these three default to temp 25 C (devices.ts)
    const thermalCapacitance = Number(parameters.cth) > 0 ? Number(parameters.cth) : 0;
    let power = 0;
    device.n.forEach((nodeNumber, pinIndex) => { power += nv(context, nodeNumber) * (device.pinI[pinIndex] ?? 0); });
    const equilibriumTemperature = Math.min(400, ambient + Math.max(0, power) * thermalResistance);
    const thermalState = device as Dev & { tj?: number };
    const previousTemperature = thermalState.tj ?? ambient;
    const junctionTemperature = thermalCapacitance > 0 ? equilibriumTemperature + (previousTemperature - equilibriumTemperature) * Math.exp(-this.maxStep / (thermalResistance * thermalCapacitance)) : equilibriumTemperature;
    thermalState.tj = junctionTemperature;
    if (Math.abs(junctionTemperature - (device.p.temp ?? 25)) > 1e-9) { device.p.temp = junctionTemperature; device.matrixChanged = true; }
  }

  advance(simSec: number, maxMs: number): AdvanceReport {
    const startWallTime = performance.now();
    const report: AdvanceReport = { steps: 0, simTime: 0, wallMs: 0, diags: [] };
    if (!this.loadedOk) { report.halted = true; return report; }
    const flushNotes = () => { if (this.notes.length) { report.diags.push(...this.notes); this.notes.length = 0; } };
    // a program halted by its debugger holds the circuit where it is until debug resumes it (live.rs advance)
    if (this.dbgDevs.length && this.debugHalted()) { flushNotes(); report.wallMs = performance.now() - startWallTime; return report; }
    // live.rs advance steps until t reaches the requested target. A final adaptive step may overshoot it, so do not
    // discard a positive remainder shorter than dt: callers use that remainder to finish a requested interval.
    const stepGrid = this.maxStep;
    const startTime = this.t, target = startTime + Math.max(0, simSec);
    let wallCheckCounter = 0;
    // Keep the original step-grid epsilon: tightening it creates extra tiny final steps that differ from WASM.
    while (target - this.t > 1e-9 * stepGrid) {
      let stepResult = this.step();
      if (stepResult === 'restart') continue;
      // the convergence doctor: a step that did not converge is tried again with other settings, kept once one works
      if (stepResult) {
        const failure = this.failDiag(stepResult.f, stepResult.h), note = this.rescue(failure);
        if (note) { report.diags.push(note); stepResult = null; }
      }
      if (stepResult) {
        report.diags.push(this.failDiag(stepResult.f, stepResult.h));
        this.loadedOk = false;
        report.halted = true;
        break;
      }
      report.steps++;
      if (this.onStep) this.onStep();
      let fatal = false;
      for (const device of this.devices) if (device.fatal) {
        report.diags.push(diag(device.fatal.code, device.fatal.message, device.fatal.fix, [device.id], [], 'error', this.t));
        device.fatal = null; fatal = true;
      }
      // the Console lines a part wrote before its error are kept (WASM takes them with the error: a ctrl script's print
      // before a division by zero)
      if (fatal) { this.takePartLogs(); this.loadedOk = false; report.halted = true; break; }
      for (const device of this.devices) if (device.events.length) {
        for (const eventMessage of device.events) report.diags.push(diag('W_EVENT', eventMessage, `Replace ${device.id} or reduce the current.`, [device.id], device.part.pins.slice(0, 1), 'warning', this.t));
        device.events.length = 0;
      }
      for (const device of this.diagnosticDevices) for (const diagnostic of (device as Talker).takeDiags!()) {
        report.diags.push(diag(diagnostic.code, diagnostic.message, diagnostic.fix, [device.id], [], diagnostic.severity || 'warning', diagnostic.time ?? this.t));
        if (diagnostic.halt) { this.loadedOk = false; report.halted = true; fatal = true; }
      }
      // Console lines are collected after every accepted step, part by part, at the engine's time (engine.rs
      // collect_dev_diags), so lines of two parts keep the order of their steps
      this.takePartLogs();
      this.dig?.record(this.t);
      if (fatal) break;
      if (this.dbgDevs.length && this.debugHalted()) break;
      if ((++wallCheckCounter & 15) === 15 && performance.now() - startWallTime > maxMs) break;
    }
    flushNotes();
    report.simTime = this.t - startTime;
    report.wallMs = performance.now() - startWallTime;
    return report;
  }

  /** One accepted step, as engine.rs step (ngspice DCtran): land exactly on the next breakpoint (or split the gap before
   *  it in two), cut a step that sees a discrete state change to EVENT_TOL, divide one that does not converge by 8 (order
   *  1) down to delmin, and check every step but the first after a restart for its truncation error (lte_step): a step
   *  whose estimate allows at most 0.9 of it is solved again at that estimate. The next step is the estimate, at most
   *  twice this one; the order goes to 2 (trapezoidal) when the order-2 estimate allows more than 1.05 of the step.
   *  After a breakpoint order 1 and at most a tenth of min(step before it, gap to the next); after a state change the
   *  integration restarts (order 1, no truncation check on its first point) from max(h, EVENT_TOL), at most a tenth of
   *  the way to the next breakpoint. */
  private step(): { f: { dev: Dev | null; singular: number }; h: number } | 'restart' | null {
    const maxStep = this.maxStepNow();
    let stepSize = Math.min(this.nextStepSize > 0 ? this.nextStepSize : maxStep, maxStep);
    const breakpoint = this.nextBp();
    let landedBreakpoint = false;
    if (isFinite(breakpoint) && this.t + stepSize >= breakpoint - 1e-15 * (1 + Math.abs(breakpoint))) { this.stepBeforeBreakpoint = stepSize; stepSize = breakpoint - this.t; landedBreakpoint = true; }
    else if (isFinite(breakpoint) && this.t + 2 * stepSize > breakpoint) stepSize = 0.5 * (breakpoint - this.t);
    let atMinimum = false, lteStepToRestore: number | null = null, forceAccepted = false, jumpAttempted = false;
    const maxStepAtEntry = maxStep, startTime = this.t;
    let lastFailure: { dev: Dev | null; singular: number } | null = null;
    // the truncation estimates of the step being solved (engine.rs hl and the order-2 h2)
    let truncationAllowance = Infinity, secondOrderAllowance = Infinity, trapezoidalUsed = false, gearWeights: [number, number, number] | undefined;
    const checkTruncation = (context: Ctx, eventFound: boolean): boolean => {
      this.collect(context);
      truncationAllowance = forceAccepted ? Infinity : this.lteStep(stepSize, trapezoidalUsed || !!gearWeights);
      secondOrderAllowance = Infinity;
      if (truncationAllowance <= 0.9 * stepSize && !eventFound && !atMinimum) return true;
      if (this.firstOrder && this.useTrapezoidal && !forceAccepted) secondOrderAllowance = this.lteStep(stepSize, true);
      return false;
    };
    const fail = (failure: { dev: Dev | null; singular: number }) => {
      // too near singular for 1 pS on the very first step: start again with 1 nS (fresh devices: the failed tries left theirs)
      if (failure.singular >= 0 && !this.gminAll && startTime === 0) { this.load(this.circuitDoc); this.gmin = GMIN_SAFE; this.gminAll = true; this.linearDirty = true; return 'restart' as const; }
      return { f: failure, h: stepSize };
    };
    for (;;) {
      if (stepSize < this.minStepSize) {
        if (atMinimum) return fail(lastFailure ?? { dev: null, singular: -1 });
        atMinimum = true; stepSize = this.minStepSize; landedBreakpoint = false;
      }
      // Gear-2 needs two accepted charges behind it (the first steps after a restart are backward Euler); a window of the
      // ringing guard runs it, the trapezoidal rule otherwise
      const secondOrder = !this.firstOrder && this.useTrapezoidal, useGear = this.gear2 || this.gearLeft > 0;
      trapezoidalUsed = secondOrder && !useGear;
      gearWeights = undefined;
      if (secondOrder && useGear && this.acceptedSinceRestart >= 2 && this.acceptedTimes[0] > this.acceptedTimes[1]) {
        const previousStep = this.acceptedTimes[0] - this.acceptedTimes[1], ratio = stepSize / previousStep;
        gearWeights = [(1 + 2 * ratio) / ((1 + ratio) * stepSize), -(1 + ratio) / stepSize, ratio * ratio / ((1 + ratio) * stepSize)];
      }
      const jumpNow = jumpAttempted && stepSize === maxStepAtEntry;
      const stepFailure = this.stepOnce(stepSize, false, !trapezoidalUsed, true, checkTruncation, jumpNow ? JUMP_ITER : 0, gearWeights);
      if (!stepFailure) break;
      if (stepFailure.event) { this.rejected++; stepSize = Math.max(stepSize * 0.3, EVENT_TOL * 0.5); landedBreakpoint = false; continue; }
      if (stepFailure.lte) { this.rejected++; lteStepToRestore = stepSize; stepSize = truncationAllowance; landedBreakpoint = false; continue; }
      lastFailure = stepFailure;
      if (stepFailure.singular >= 0) {
        // a step the truncation check turned down but Newton had solved, cut until the matrix is singular at round-off:
        // the step the check turned down is taken as it stands
        if (lteStepToRestore !== null) { stepSize = lteStepToRestore; lteStepToRestore = null; forceAccepted = true; landedBreakpoint = false; continue; }
        if (!jumpAttempted && stepSize < 1e-6 * maxStepAtEntry) { jumpAttempted = true; stepSize = maxStepAtEntry; forceAccepted = true; landedBreakpoint = false; this.firstOrder = true; continue; }
        return fail(stepFailure);
      }
      if (lteStepToRestore !== null && stepSize < LTE_NEWTON_GAP * lteStepToRestore) { stepSize = lteStepToRestore; forceAccepted = true; lteStepToRestore = null; landedBreakpoint = false; continue; }
      this.rejected++;
      // a state that must jump (a regenerative pair flipping) has no solution near the old one at any small step: one
      // backward-Euler step of the largest size (up to 200 Newton iterations) jumps to it, as a long step does in ngspice
      if (!jumpAttempted && stepSize / 8 < this.minStepSize && stepSize < 1e-6 * maxStepAtEntry) { jumpAttempted = true; stepSize = maxStepAtEntry; forceAccepted = true; landedBreakpoint = false; this.firstOrder = true; continue; }
      stepSize /= 8; landedBreakpoint = false; this.firstOrder = true;
    }
    // order for the next step (ngspice: try order 2, keep 1 unless it allows > 1.05 h)
    let nextStep = forceAccepted ? stepSize : Math.min(truncationAllowance, 2 * stepSize);
    let nextFirstOrder = this.firstOrder;
    if (this.firstOrder && this.useTrapezoidal && !forceAccepted && isFinite(secondOrderAllowance) && secondOrderAllowance > 1.05 * stepSize) { nextFirstOrder = false; nextStep = Math.min(secondOrderAllowance, 2 * stepSize); }
    if (this.acceptedSinceRestart === 0) {
      // first point after the DC point / a restart: no truncation check, keep delta (dctran.c "firsttime")
      nextStep = stepSize; nextFirstOrder = true;
    }
    if (this.useTrapezoidal && !this.gear2) {
      if (this.gearLeft > 0 && !trapezoidalUsed) {
        // a step of the guard's window (Gear-2, or backward Euler after a restart: both damp)
        this.gearLeft--;
        if (gearWeights) this.ring.gearSteps++;
        this.watchRinging(false, this.t);
      } else this.watchRinging(trapezoidalUsed, this.t);
    }
    if (landedBreakpoint) this.t = breakpoint;
    this.rotateStates();
    this.acceptedTimes = [this.t, this.acceptedTimes[0], this.acceptedTimes[1], this.acceptedTimes[2]];
    this.acceptedSinceRestart++;
    this.steps++;
    let discreteChange = false;
    for (const device of this.devices) if (device.changed) { device.changed = false; discreteChange = true; }
    this.firstOrder = nextFirstOrder;
    if (landedBreakpoint) {
      // first point after a breakpoint: order 1, delta limited (dctran.c 580)
      this.firstOrder = true;
      const nextBreakpoint = this.nextBp(), breakpointGap = isFinite(nextBreakpoint) ? nextBreakpoint - this.t : Infinity;
      nextStep = Math.min(nextStep, 0.1 * Math.min(this.stepBeforeBreakpoint, breakpointGap));
    }
    if (discreteChange) {
      // a part changed a discrete state: restart integration without history across it, from max(h, EVENT_TOL), at most a
      // tenth of the way to the next breakpoint, at least EVENT_TOL (or the gap)
      this.firstOrder = true;
      this.acceptedSinceRestart = 0;
      nextStep = Math.min(nextStep, Math.max(stepSize, EVENT_TOL));
      const nextBreakpoint = this.nextBp();
      nextStep = Math.max(Math.min(nextStep, 0.1 * (nextBreakpoint - this.t)), Math.min(EVENT_TOL, nextBreakpoint - this.t));
    }
    nextStep = Math.min(nextStep, maxStep);
    this.nextStepSize = Math.max(nextStep, this.minStepSize);
    return null;
  }

  /** live.rs rescue_step: the failed step again with more Newton iterations, then a gmin of 1 nS and 100 nS on the nets
   *  without a DC path (the gmin of this engine), Gear integration, a tenth of the max step, each adding to the ones before
   *  and kept once a step goes through. Returns the note (W_CONVERGENCE_AIDS) or null after restoring the settings. */
  private rescue(firstDiagnostic: Diag): Diag | null {
    const savedSettings = { iterationLimit: this.itl, gmin: this.gmin, forceGear: this.gear2, maxStepCap: this.msCap };
    const rungs: [string, () => void][] = [['a slower, finer DC solve and more Newton iterations', () => { this.itl = Math.max(this.itl, 100); }]];
    for (const conductance of [1e-9, 1e-7]) if (this.gmin < conductance) rungs.push([`a gmin of ${conductance === 1e-9 ? '1 nS' : '100 nS'} (the conductance that holds a net with no DC path to ground)`, () => { this.gmin = Math.max(this.gmin, conductance); this.linearDirty = true; this.factorValid = false; }]);
    if (this.useTrapezoidal && !this.gear2) rungs.push(['Gear integration (second order, damps ringing)', () => { this.gear2 = true; }]);
    const maxStep = Math.min(this.maxStep, this.msCap);
    if (isFinite(maxStep)) rungs.push([`a maximum step of ${fmtS(maxStep / 10)}`, () => { this.msCap = maxStep / 10; this.nextStepSize = Math.min(this.nextStepSize, maxStep / 10); }]);
    for (const [description, apply] of rungs) {
      apply();
      const result = this.step();
      if (result === null) {
        const reason = firstDiagnostic.message.replace(/\.$/, '');
        const automatic = this.gmin === savedSettings.gmin && this.gear2 === savedSettings.forceGear && this.msCap === savedSettings.maxStepCap;
        return diag('W_CONVERGENCE_AIDS', `The first run stopped (${reason}). Simulate ran it again with ${description} and that converged. The result shown is from that second run.`,
          automatic ? 'These settings are automatic and are not saved in the circuit.' : 'To run this way from the start, press Fix convergence in the WASM engine or Simulate.', firstDiagnostic.parts, firstDiagnostic.at, 'warning', this.t);
      }
      if (result === 'restart') return null;
    }
    this.itl = savedSettings.iterationLimit; this.gmin = savedSettings.gmin; this.gear2 = savedSettings.forceGear; this.msCap = savedSettings.maxStepCap; this.linearDirty = true; this.factorValid = false;
    return null;
  }

  private failDiag(failure: { dev: Dev | null; singular: number }, stepSize: number): Diag {
    const failureTime = this.t;
    if (failure.singular >= 0) {
      const singularColumn = failure.singular;
      if (singularColumn < this.topology.nNets - 1) {
        const net = singularColumn + 1;
        const ids = new Set<string>(), at: Pt[] = [];
        this.circuitDoc.parts.forEach((part, partIndex) => this.topology.pinNets[partIndex].forEach((partNet, pinIndex) => { if (partNet === net) { ids.add(part.id); at.push(part.pins[pinIndex]); } }));
        return diag('E_SINGULAR', `The matrix is singular at ${describeNet(this.topology, net)}: its voltage is not defined.`,
          'Give this net a DC path to ground, or remove the loop of ideal sources around it.', [...ids], at, 'error', failureTime);
      }
      const branchDevice = this.devices.find(device => device.br >= 0 && singularColumn >= device.br && singularColumn < device.br + device.nBranch) || null;
      return diag('E_SINGULAR', `The matrix is singular at the branch of ${branchDevice ? branchDevice.id : 'a source'}: its current is not defined.`,
        `Check ${branchDevice ? branchDevice.id : 'the source'} for a loop of voltage sources or inductors.`, branchDevice ? [branchDevice.id] : [], branchDevice ? branchDevice.part.pins.slice(0, 2) : [], 'error', failureTime);
    }
    const worstDevice = failure.dev;
    const context = this.ctx();
    const formatDuration = (seconds: number) => (seconds >= 1e-3 ? (seconds * 1e3).toPrecision(3) + ' ms' : seconds >= 1e-6 ? (seconds * 1e6).toPrecision(3) + ' µs' : (seconds * 1e9).toPrecision(3) + ' ns');
    return diag('E_NEWTON', `Newton did not converge at t = ${formatDuration(failureTime)} (step ${formatDuration(stepSize)}, divided down to ${formatDuration(this.minStepSize)}): ${worstDevice ? worstDevice.id + ' changed most (' + worstDevice.nlDesc(context) + ')' : 'no device settled'}.`,
      worstDevice ? `Add series resistance to ${worstDevice.id}, check its parameters, or reduce the timestep.` : 'Reduce the timestep.', worstDevice ? [worstDevice.id] : [], worstDevice ? worstDevice.part.pins.slice() : [], 'error', failureTime);
  }

  /** the parts whose takeDiags / takeLog the engine drains (j2/mcu.ts) */
  private diagnosticDevices: Dev[] = [];
  private consoleDevices: Dev[] = [];
  private logBuf: { t: number; part: string; text: string }[] = [];
  /** the parts' new Console lines into the engine's buffer, at the engine's time */
  private takePartLogs() { for (const device of this.consoleDevices) for (const line of (device as Talker).takeLog!()) if (this.logBuf.length < 10000) this.logBuf.push({ t: this.t, part: device.id, text: line.text }); }
  /** Console lines the parts wrote since the last call (an MCU's print), as the WASM engine's takeLogs. */
  takeLogs(): { t: number; part: string; text: string }[] { const lines = this.logBuf; this.logBuf = []; return lines; }

  frame(): Frame {
    const pinCurrents = this.devOfPart.map((device, partIndex) => (device ? device.pinI : this.zeroPinCurrents[partIndex]));
    const extra: Record<string, Record<string, number>> = {};
    for (const device of this.extraReadoutDevices) { const readouts = device.extra(), junctionTemperature = (device as { tj?: number }).tj; if (readouts || junctionTemperature !== undefined) extra[device.id] = { ...(readouts ?? {}), ...(junctionTemperature !== undefined ? { tj: junctionTemperature } : {}) }; }
    return { t: this.t, nodeV: this.nodeVoltages, pinI: pinCurrents, netOfPoint: this.topology ? this.topology.netOf : new Map(), extra };
  }
}

export { pkey };
/** a part that raises diagnostics while it runs and writes Console lines (j2/mcu.ts McuRun) */
interface Talker { takeDiags?(): { code: string; message: string; fix: string; severity?: 'error' | 'warning'; time?: number; halt?: boolean }[]; takeLog?(): { t: number; text: string }[] }
