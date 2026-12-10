// relay and relay_latch: crates/bs-engine/src/devices/ext/relay.rs line for line (with F11's datasheet timing, c5d14298d).
// The coil is rcoil in series with L(a) = lcoil + (lcoil_closed - lcoil) a as a branch current (flux state L(a) i). Pick and
// drop are judged on the coil current with hysteresis (ipick = vpick / rcoil, idrop = vdrop / rcoil), the crossings located
// as events. The armature a (common.rs Armature) travels from 0 to 1 in t_up while picked and back in t_dn when dropped,
// t_up = t_op - lcoil / rcoil ln(vcoil / (vcoil - vpick)) (at least 0.1 t_op), t_dn = t_rel (latching: both t_up). A contact
// makes at the end of the travel that closes it (NO at a = 1, NC at a = 0) and breaks early in the travel that opens it (NC
// above 0.4, NO below 0.95); a relay with one contact form switches it at the travel ends both ways. Every closing bounces
// when bounce > 0. Latching: a coil current >= ipick drives the armature (single coil: its sign sets or resets; dual coil:
// the set or the reset coil), a drive that stops mid-travel finishes at the nearer end.
import type { BscPart } from '../../types';
import { Dev, nv, at, row, ag0, qhist, recState, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, has, Contact, CLed, eng } from './common';

const RELAY_VARIANTS = ['spdt', 'spst_no', 'spst_nc', 'dpst_no', 'dpdt', '4pdt', 'reed'];
const LATCH_VARIANTS = ['single_coil', 'single_coil_2p', 'dual_coil', 'dual_coil_2p'];
type Form = 'no' | 'nc' | 'co';
/** (form, poles, coils) */
function layout(kind: string, variant: string | undefined): [Form, number, number] {
  if (kind === 'relay_latch') return variant === 'single_coil_2p' ? ['co', 2, 1] : variant === 'dual_coil' ? ['co', 1, 2] : variant === 'dual_coil_2p' ? ['co', 2, 2] : ['co', 1, 1];
  switch (variant) {
    case 'spst_no': case 'reed': return ['no', 1, 1];
    case 'spst_nc': return ['nc', 1, 1];
    case 'dpst_no': return ['no', 2, 1];
    case 'dpdt': return ['co', 2, 1];
    case '4pdt': return ['co', 4, 1];
    default: return ['co', 1, 1];
  }
}
function defaults(part: BscPart) {
  if (part.type === 'relay_latch') return { vcoil: 5, rcoil: 125, lcoil: 0.03, ron: 0.05, t_op: 3e-3, t_rel: 3e-3, imax: 2 };
  if (part.variant === 'reed') return { vcoil: 5, rcoil: 500, lcoil: 5e-3, ron: 0.15, t_op: 0.5e-3, t_rel: 0.1e-3, imax: 0.5 };
  return { vcoil: 5, rcoil: 70, lcoil: 0.05, ron: 0.05, t_op: 5e-3, t_rel: 3e-3, imax: 10 };
}
/** common.rs: NC contacts are closed while a < NC_LEVEL, NO contacts while a > NO_LEVEL; the overshoot of a breakpoint
 *  past a level; the contacts' edge time */
const NC_LEVEL = 0.4, NO_LEVEL = 0.95, OVER = 1e-7, T_EDGE = 1e-6;

/** common.rs Armature: the actuator position a in [0, 1], moving at 1 / t_up towards 1 or 1 / t_dn towards 0, piecewise
 *  linear in time (every level crossing is exact: a breakpoint) */
class Armature {
  t0 = 0; dir = 0; tUp: number; tDn: number;
  constructor(public a0: number, upTime: number, downTime: number) { this.tUp = Math.max(upTime, 1e-9); this.tDn = Math.max(downTime, 1e-9); }
  value(time: number) {
    const elapsed = Math.max(time - this.t0, 0);
    return this.dir === 1 ? Math.min(this.a0 + elapsed / this.tUp, 1) : this.dir === -1 ? Math.max(this.a0 - elapsed / this.tDn, 0) : this.a0;
  }
  drive(time: number, direction: number) { if (direction === this.dir) return; this.a0 = this.value(time); this.t0 = time; this.dir = direction; }
  setNow(position: number) { this.a0 = position; this.dir = 0; }
  moving(time: number) { const position = this.value(time); return (this.dir === 1 && position < 1) || (this.dir === -1 && position > 0); }
  timeTo(position: number) {
    if (this.dir === 1 && position > this.a0 && position <= 1) return this.t0 + (position - this.a0) * this.tUp;
    if (this.dir === -1 && position < this.a0 && position >= 0) return this.t0 + (this.a0 - position) * this.tDn;
    return Infinity;
  }
  nextBreakpoint(time: number) {
    if (this.dir === 0) return Infinity;
    const overshoot = this.dir * OVER;
    let breakpoint = Infinity;
    for (const level of [NC_LEVEL + overshoot, NO_LEVEL + overshoot, 0, 1]) { const crossingTime = this.timeTo(Math.min(Math.max(level, 0), 1)); if (crossingTime > time && crossingTime < breakpoint) breakpoint = crossingTime; }
    return breakpoint;
  }
}

/** common.rs Coil: r in series with L as a branch current; the flux L i is the integration state (a changing L acts as
 *  d(L i) / dt), so the history is the flux of the accepted points, not L i of the present L */
class Coil {
  br = -1; q1 = 0; q2 = 0; c1 = 0;
  constructor(public a: number, public b: number, public r: number, public l: number) {}
  stampA(ctx: Ctx, inductance: number) {
    const branchRow = this.br;
    at(ctx, row(this.a), branchRow, 1); at(ctx, row(this.b), branchRow, -1); at(ctx, branchRow, row(this.a), 1); at(ctx, branchRow, row(this.b), -1);
    // tiny series resistance keeps an ideal coil well posed at DC
    at(ctx, branchRow, branchRow, -(Math.max(this.r, 1e-6) + ag0(ctx) * inductance));
  }
  stampZ(ctx: Ctx) { ctx.z[this.br] += qhist(ctx, this.q1, this.q2, this.c1); }
  i(ctx: Ctx) { return ctx.x[this.br]; }
  accept(ctx: Ctx, inductance: number) {
    const flux = inductance * ctx.x[this.br];
    if (ctx.dc) { this.q1 = flux; this.q2 = flux; this.c1 = 0; return; }
    this.c1 = ag0(ctx) * flux + qhist(ctx, this.q1, this.q2, this.c1); this.q2 = this.q1; this.q1 = flux;
  }
  rec(ctx: Ctx, record: LteRec, inductance: number) { const flux = inductance * ctx.x[this.br]; recState(ctx, record, ctx.dc ? this.q1 : flux, ag0(ctx) * flux + qhist(ctx, this.q1, this.q2, this.c1), true); }
}

interface Pole { c: Contact; isNo: boolean; com: number; other: number }
type Kind = 'mono' | 'latch1' | 'latch2';
type Wd = { code: string; message: string; fix: string; severity: 'warning'; time: number };

class Relay extends Dev {
  spec: ParamSpec = {};
  perStep = true; nl = false; iter = false; rust = false;
  ok = true; kind: Kind = 'mono'; coils: Coil[] = []; lcExtra = 0; diode: CLed | null = null; poles: Pole[] = [];
  arm = new Armature(0, 1, 1); single = false; vcoil = 5; ipick = 0; idrop = 0; signed = false; bounce = 0; pulseMin = 10e-3; imax = 10; vmax = 250;
  energized = [0, 0]; pulseT0 = 0; pulseT1 = 0; pulseFrom = false; wantToggle: boolean | null = null; warned = [false, false, false, false];
  diags: Wd[] = [];
  built = false;
  setup() {
    const part = this.part, latching = part.type === 'relay_latch', allowedVariants = latching ? LATCH_VARIANTS : RELAY_VARIANTS;
    const [contactForm, poleCount, coilCount] = layout(part.type, part.variant);
    const pinCount = 2 * coilCount + (contactForm === 'co' ? 3 : 2) * poleCount;
    this.ok = (part.variant === undefined || allowedVariants.includes(part.variant)) && this.n.length === pinCount;
    if (!this.ok) {
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for ${part.type} variant ${part.variant} with ${this.n.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      this.open = true; this.nBranch = 0; return;
    }
    // a value set on a built relay rebuilds it with its state (live.rs set_param: an edit keeps save / restore; a latching
    // relay's `state` toggles it like the test lever)
    const previousState = this.built ? this.save() : null, previousEndPosition = this.built ? this.arm.value(this.arm.t0 + 1e6) >= 0.5 : false, previousCoils = this.coils;
    this.kind = !latching ? 'mono' : coilCount === 2 ? 'latch2' : 'latch1';
    const defaultsValue = defaults(part);
    const coilVoltage = num(part, 'vcoil', defaultsValue.vcoil), coilResistance = num(part, 'rcoil', defaultsValue.rcoil);
    // the coil is copper: its resistance at the coil temperature; the pick-up and drop-out currents stay the datasheet's
    const hotCoilResistance = has(part, 'tc_coil') ? coilResistance * (1 + num(part, 'tc_coil', 0) * (num(part, 'temp', 25) - num(part, 'tnom', 25))) : coilResistance;
    const coilInductance = num(part, 'lcoil', defaultsValue.lcoil), closedInductance = latching ? coilInductance : num(part, 'lcoil_closed', 1.5 * coilInductance);
    const pickVoltage = num(part, 'vpick', 0.75 * coilVoltage), dropVoltage = latching ? 0 : num(part, 'vdrop', 0.1 * coilVoltage);
    const contactOnResistance = num(part, 'ron', defaultsValue.ron), contactOffResistance = num(part, 'roff', 1e9), operateTime = num(part, 't_op', defaultsValue.t_op), releaseTime = latching ? operateTime : num(part, 't_rel', defaultsValue.t_rel);
    // datasheet operate time = the coil current's rise to ipick at rated voltage + the armature's travel
    const currentRiseTime = coilInductance <= 0 ? 0 : pickVoltage < coilVoltage ? coilInductance / coilResistance * Math.log(coilVoltage / (coilVoltage - pickVoltage)) : Infinity;
    const armatureUpTime = Math.max(operateTime - currentRiseTime, 0.1 * operateTime), armatureDownTime = latching ? armatureUpTime : releaseTime;
    const initialState = num(part, 'state', 0) >= 0.5, initialPosition = initialState ? 1 : 0;
    this.coils = [new Coil(this.n[0], this.n[1], hotCoilResistance, coilInductance)];
    if (coilCount === 2) this.coils.push(new Coil(this.n[2], this.n[3], hotCoilResistance, coilInductance));
    this.nBranch = this.coils.length;
    const suppressionDiode = !latching && num(part, 'diode', 0) >= 0.5;
    // suppression diode: anode coil-, cathode coil+ (is 1e-12, n 1.8)
    this.diode = suppressionDiode ? new CLed(this.n[1], this.n[0], 1e-12, 1.8) : null;
    this.nl = this.iter = this.rust = suppressionDiode;
    const pinsPerPole = contactForm === 'co' ? 3 : 2;
    this.poles = [];
    for (let poleIndex = 0; poleIndex < poleCount; poleIndex++) {
      const commonPin = 2 * coilCount + pinsPerPole * poleIndex;
      const makeContact = (otherPin: number, normallyOpen: boolean): Pole => ({ c: new Contact(this.n[commonPin], this.n[otherPin], contactOnResistance, contactOffResistance, T_EDGE, normallyOpen ? initialPosition > NO_LEVEL : initialPosition < NC_LEVEL), isNo: normallyOpen, com: commonPin, other: otherPin });
      if (contactForm === 'no') this.poles.push(makeContact(commonPin + 1, true));
      else if (contactForm === 'nc') this.poles.push(makeContact(commonPin + 1, false));
      else { this.poles.push(makeContact(commonPin + 1, true)); this.poles.push(makeContact(commonPin + 2, false)); }
    }
    this.lcExtra = closedInductance - coilInductance;
    this.arm = new Armature(initialPosition, armatureUpTime, armatureDownTime);
    this.single = contactForm !== 'co';
    this.vcoil = coilVoltage; this.ipick = pickVoltage / coilResistance; this.idrop = dropVoltage / coilResistance;
    this.signed = this.kind === 'latch2' || suppressionDiode || (!latching && num(part, 'polar', 0) >= 0.5);
    this.bounce = num(part, 'bounce', 0); this.pulseMin = num(part, 'pulse_min', 10e-3); this.imax = num(part, 'imax', defaultsValue.imax); this.vmax = num(part, 'vmax', 250);
    this.energized = [0, 0]; this.pulseT0 = 0; this.pulseT1 = 0; this.pulseFrom = initialState; this.wantToggle = null; this.warned = [false, false, false, false];
    if (previousState) {
      // the coils' flux history goes on (the engine keeps every node and branch value over a set value)
      this.coils.forEach((coil, coilIndex) => { const oldCoil = previousCoils[coilIndex]; if (oldCoil) { coil.q1 = oldCoil.q1; coil.q2 = oldCoil.q2; coil.c1 = oldCoil.c1; } });
      this.restore(previousState);
      if (this.kind !== 'mono' && initialState !== previousEndPosition) this.wantToggle = initialState;
    }
    this.built = true;
  }
  /** the coils' branch rows follow from br (set by the engine after setup) */
  wire() { this.coils.forEach((coil, coilIndex) => { coil.br = this.br + coilIndex; }); }
  /** the hysteretic coil class at current i given the previous one */
  cls(rawCurrent: number, previousDrive: number) {
    const coilCurrent = this.signed ? Math.max(rawCurrent, 0) : rawCurrent, currentMagnitude = Math.abs(coilCurrent), polarity = coilCurrent >= 0 ? 1 : -1;
    if (currentMagnitude >= this.ipick) return polarity;
    if (currentMagnitude <= this.idrop || this.kind !== 'mono') return 0;
    if (previousDrive !== 0 && polarity !== previousDrive) return 0;
    return previousDrive;
  }
  driveDir(positionNow: number) {
    if (this.kind === 'mono') return this.energized[0] !== 0 ? 1 : -1;
    if (this.kind === 'latch1') return this.energized[0] === 0 ? (positionNow >= 0.5 ? 1 : -1) : this.energized[0];
    const setCoilActive = this.energized[0] !== 0, resetCoilActive = this.energized[1] !== 0;
    return setCoilActive && resetCoilActive ? 0 : setCoilActive ? 1 : resetCoilActive ? -1 : positionNow >= 0.5 ? 1 : -1;
  }
  driven() { return this.energized.some(drive => drive !== 0); }
  /** the contacts follow the armature at t (at once when `now`) */
  syncContacts(time: number, setNow: boolean) {
    const position = this.arm.value(time);
    let changed = false;
    const [noBreakLevel, ncBreakLevel] = this.single ? [0, 1] : [NO_LEVEL, NC_LEVEL];
    for (const pole of this.poles) {
      const closed = pole.c.closed();
      const shouldClose = pole.isNo ? (closed ? position > (noBreakLevel > 0 ? noBreakLevel - 1e-9 : 1e-9) : position > 1 - 1e-9) : (closed ? position < ncBreakLevel - 1e-9 : position < 1e-9);
      if (setNow) { if (shouldClose !== closed) changed = true; pole.c.setNow(shouldClose); }
      else if (shouldClose !== closed) { pole.c.go(time, shouldClose, shouldClose ? this.bounce : 0); changed = true; }
    }
    return changed;
  }
  checkRatings(ctx: Ctx) {
    const time = ctx.t;
    if (!this.warned[0]) {
      for (const coil of this.coils) {
        const coilVoltage = Math.abs(nv(ctx, coil.a) - nv(ctx, coil.b));
        if (coilVoltage > 1.5 * this.vcoil) {
          this.warned[0] = true;
          this.diags.push({ code: 'W_RATING', message: `${this.id} coil voltage ${eng(coilVoltage, 'V')} exceeds 1.5 x vcoil = ${eng(1.5 * this.vcoil, 'V')}.`, fix: `Drive ${this.id} with about ${eng(this.vcoil, 'V')} or pick a coil rated for the supply.`, severity: 'warning', time: time });
          break;
        }
      }
    }
    if (!this.warned[1]) {
      for (const pole of this.poles) {
        const contactVoltageA = nv(ctx, pole.c.a), contactCurrent = Math.abs((contactVoltageA - nv(ctx, pole.c.b)) * pole.c.gx(time, contactVoltageA)[0]);
        if (contactCurrent > this.imax) { this.warned[1] = true; this.diags.push(rating(this.id, 'contact current', contactCurrent, 'A', 'imax', this.imax, time)); break; }
      }
    }
    if (!this.warned[2] && this.kind === 'mono') {
      for (const pole of this.poles) {
        if (pole.c.closed()) continue;
        const contactVoltage = Math.abs(nv(ctx, pole.c.a) - nv(ctx, pole.c.b));
        if (contactVoltage > this.vmax) { this.warned[2] = true; this.diags.push(rating(this.id, 'contact voltage', contactVoltage, 'V', 'vmax', this.vmax, time)); break; }
      }
    }
  }
  lAt(time: number) { return this.lcExtra !== 0 ? this.lcExtra * this.arm.value(time) : 0; }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    if (this.coils[0].br < 0) this.wire();
    const extraInductance = this.lAt(ctx.t);
    for (const coil of this.coils) coil.stampA(ctx, coil.l + extraInductance);
    for (const pole of this.poles) pole.c.stamp(ctx);
  }
  stampZ(ctx: Ctx) { if (this.ok) for (const coil of this.coils) coil.stampZ(ctx); }
  stampNL(ctx: Ctx) { if (this.diode) this.diode.stamp(ctx); }
  limitLoad(ctx: Ctx, _pred: boolean) { return this.diode ? this.diode.limit(ctx) : false; }
  converged(ctx: Ctx) { return this.diode ? this.diode.converged(ctx) : true; }
  event(ctx: Ctx) {
    if (!this.ok || ctx.dc) return false;
    if (this.coils[0].br < 0) this.wire();
    return this.coils.some((coil, coilIndex) => this.cls(coil.i(ctx), this.energized[coilIndex]) !== this.energized[coilIndex]);
  }
  accept(ctx: Ctx) {
    if (!this.ok) return;
    if (this.coils[0].br < 0) this.wire();
    const time = ctx.t, dcOperatingPoint = !!ctx.dc;
    // the flux states at the solution, with the inductance the step's load used
    const positionInductance = this.lAt(time);
    for (const coil of this.coils) coil.accept(ctx, coil.l + positionInductance);
    // ratings at the solution just accepted (before any contact moves)
    this.checkRatings(ctx);
    let changed = false;
    const wasDriven = this.driven();
    this.coils.forEach((coil, coilIndex) => { const driveClass = this.cls(coil.i(ctx), this.energized[coilIndex]); if (driveClass !== this.energized[coilIndex]) { this.energized[coilIndex] = driveClass; changed = true; } });
    if (this.wantToggle !== null) {
      // test lever: move at once
      const toggledState = this.wantToggle; this.wantToggle = null;
      this.arm.setNow(toggledState ? 1 : 0); this.pulseFrom = toggledState; changed = true;
    }
    if (changed) {
      const bothCoilsActive = this.kind === 'latch2' && this.energized[0] !== 0 && this.energized[1] !== 0;
      if (bothCoilsActive && !this.warned[3]) {
        this.warned[3] = true;
        this.diags.push({ code: 'W_LATCH_BOTH', message: `Both coils of ${this.id} are energised at t = ${eng(time, 's')}. The armature does not move.`, fix: `Drive only one coil of ${this.id} at a time.`, severity: 'warning', time: time });
      } else if (!bothCoilsActive) this.warned[3] = false;
      const direction = this.driveDir(this.arm.value(time));
      if (dcOperatingPoint) {
        const endPosition = direction === 1 ? 1 : direction === -1 ? 0 : this.arm.value(time);
        this.arm.setNow(endPosition); this.pulseFrom = endPosition >= 0.5;
      } else {
        if (!wasDriven && this.driven()) { this.pulseT0 = time; if (!this.arm.moving(time)) this.pulseFrom = this.arm.value(time) >= 0.5; }
        if (wasDriven && !this.driven()) this.pulseT1 = time;
        this.arm.drive(time, direction);
      }
    }
    if (this.kind !== 'mono' && !dcOperatingPoint && !this.driven() && !this.arm.moving(time)) {
      const armatureSet = this.arm.value(time) >= 0.5;
      if (armatureSet !== this.pulseFrom) {
        this.pulseFrom = armatureSet;
        const pulseWidth = this.pulseT1 - this.pulseT0;
        if (pulseWidth < this.pulseMin) {
          const action = armatureSet ? 'set' : 'reset';
          this.diags.push({ code: 'W_LATCH_MARGIN', message: `${this.id} ${action} on a ${eng(pulseWidth, 's')} pulse. Datasheet minimum is ${eng(this.pulseMin, 's')}.`, fix: `Make the ${action} pulse of ${this.id} at least ${eng(this.pulseMin, 's')} long.`, severity: 'warning', time: time });
        }
      }
    }
    if (this.syncContacts(time, dcOperatingPoint)) changed = true;
    for (const pole of this.poles) if (pole.c.accept(time)) changed = true;
    if (changed) { this.changed = true; }
    this.pins(ctx);
  }
  lte(ctx: Ctx, record: LteRec) {
    if (!this.ok) return;
    if (this.coils[0].br < 0) this.wire();
    const positionInductance = this.lAt(ctx.t);
    for (const coil of this.coils) coil.rec(ctx, record, coil.l + positionInductance);
  }
  pins(ctx: Ctx) {
    const pinCurrents = this.n.map(() => 0);
    this.coils.forEach((coil, coilIndex) => { const coilCurrent = coil.i(ctx); pinCurrents[2 * coilIndex] += coilCurrent; pinCurrents[2 * coilIndex + 1] -= coilCurrent; });
    this.iCoil = this.coils[0].i(ctx);
    if (this.diode) { const diodeCurrent = this.diode.current(ctx); pinCurrents[1] += diodeCurrent; pinCurrents[0] -= diodeCurrent; }
    for (const pole of this.poles) { const contactCurrent = pole.c.current(ctx); pinCurrents[pole.com] += contactCurrent; pinCurrents[pole.other] -= contactCurrent; }
    this.pinI = pinCurrents;
  }
  nextBreakpoint(time: number) {
    let breakpoint = this.arm.nextBreakpoint(time);
    for (const pole of this.poles) breakpoint = Math.min(breakpoint, pole.c.nextBreakpoint(time));
    return breakpoint;
  }
  uiState() { const normallyOpenPole = this.poles.find(pole => pole.isNo); return normallyOpenPole ? +normallyOpenPole.c.closed() : +!this.poles[0].c.closed(); }
  iCoil = 0;
  extra() { return this.ok ? { state: this.uiState(), a: this.arm.value(this.poles[0]?.c.tAcc ?? 0), i_coil: this.iCoil } : null; }
  save() { return this.ok ? [this.arm.a0, this.arm.t0, this.arm.dir, this.energized[0], this.energized[1]] : null; }
  restore(state: any) {
    if (!this.ok || !Array.isArray(state) || state.length < 5) return;
    this.arm.a0 = state[0]; this.arm.t0 = state[1]; this.arm.dir = state[2]; this.energized = [state[3], state[4]];
    this.syncContacts(this.arm.t0, true);
  }
  /** a turned-down step goes back to the suppression diode's load point (the relay's state changes only at accept) */
  snap() { return this.diode ? this.diode.vd : 0; }
  unsnap(loadPoint: any) { if (this.diode) this.diode.vd = loadPoint; }
  takeDiags() { const diagnostics = this.diags; this.diags = []; return diagnostics; }
}
/** common.rs rating: W_RATING */
function rating(id: string, what: string, value: number, unit: string, key: string, limit: number, time: number): Wd {
  return { code: 'W_RATING', message: `${id} ${what} ${eng(value, unit)} exceeds ${key} = ${eng(limit, unit)}.`, fix: `Reduce the ${what} of ${id} or pick a part with a higher ${key}.`, severity: 'warning', time: time };
}

export const DEVICES: Record<string, DevCtor> = { relay: Relay, relay_latch: Relay };
export const DISCRETE = ['relay', 'relay_latch'];
/** relay.rs dc_info: each coil's two pins, each pole's pins */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'relay' && part.type !== 'relay_latch') return null;
  const pinCount = part.pins.length, [contactForm, poleCount, coilCount] = layout(part.type, part.variant);
  const groups = [[0, 1]];
  if (coilCount === 2) groups.push([2, 3]);
  const pinsPerPole = contactForm === 'co' ? 3 : 2;
  for (let poleIndex = 0; poleIndex < poleCount; poleIndex++) { const startPin = 2 * coilCount + pinsPerPole * poleIndex; if (startPin + pinsPerPole <= pinCount) groups.push(Array.from({ length: pinsPerPole }, (_, pinOffset) => startPin + pinOffset)); }
  return groups;
}
