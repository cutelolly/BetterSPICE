// pwmctl (vmode, cmode, hyst, cot, pfc_tm, llc, qr) and ledctl (buck_cc, boost_cc): the switching controllers of
// crates/bs-engine/src/devices/ext/ctrl_pwm.rs PwmCtl, with ctrl.rs Out, Pull, supply and common.rs Drive / FdLim, line for
// line. The error amplifier is a transconductance ea_gm into COMP with the output resistance ea_gain / ea_gm, COMP clamped
// to 0.1 .. 5 V (a forward-difference block whose COMP moves at most 1 V per Newton iteration), the reference ramped over
// ss_time after enable (0 at the DC point). The comparators are located as events, the state changes at the accepted
// point, the clock ticks and the timed ends are breakpoints. GATE swings VIN (clamped to vclamp) .. GND behind 10 V /
// gate_drive over a 10 ns edge; the 13-pin form adds HO (BOOT .. SW) and LO with the dead time. UVLO on VIN, EN at 1.2 V
// with a 1 Mohm pull-up.
import type { BscPart } from '../../types';
import { Dev, Edge, nv, stG, stI, at, fdStamp, JFdLim, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num } from './common';
import { DutyMeter } from '../dutyMeter';

const PWM_VARIANTS = ['vmode', 'cmode', 'hyst', 'cot', 'pfc_tm', 'llc', 'qr'];
const LED_VARIANTS = ['buck_cc', 'boost_cc'];
const P_PWM = ['VIN', 'GND', 'FB', 'COMP', 'CS', 'GATE', 'SS', 'EN', 'RT', 'SW', 'BOOT', 'HO', 'LO'];
type Mode = 'vmode' | 'cmode' | 'hyst' | 'cot' | 'pfc' | 'llc' | 'qr' | 'led';
const VIN = 0, GND = 1;

/** common.rs ramp2 (ctrl.rs knee): the C1 soft ramp without a tail below 0 */
const knee = (value: number, width: number): [number, number] => (value <= 0 ? [0, 0] : value < width ? [value * value / (2 * width), value / width] : [value - 0.5 * width, 1]);
/** ctrl.rs hyst: a comparator with hysteresis, the new state from the present one */
const hyst = (voltage: number, threshold: number, hysteresis: number, previousState: boolean) => (previousState ? voltage > threshold - 0.5 * hysteresis : voltage > threshold + 0.5 * hysteresis);
/** num.rs smin: the smooth minimum with corner width w */
const smin = (first: number, second: number, width: number) => { const difference = first - second; return 0.5 * (first + second - Math.sqrt(difference * difference + width * width)); };
/** ctrl_pwm.rs ea_i: the COMP block (COMP, FB, GND), the current into the part */
function eaI(transconductance: number, outputConductance: number, referenceVoltage: number, terminalVoltages: ArrayLike<number>, terminalCurrents: { [k: number]: number }) {
  const compVoltage = terminalVoltages[0] - terminalVoltages[2], feedbackVoltage = terminalVoltages[1] - terminalVoltages[2];
  const [highClamp] = knee(compVoltage - 5, 1e-3), [lowClamp] = knee(0.1 - compVoltage, 1e-3);
  const compCurrent = -transconductance * (referenceVoltage - feedbackVoltage) + outputConductance * compVoltage + 0.05 * (highClamp - lowClamp);
  terminalCurrents[0] = compCurrent; terminalCurrents[1] = 0; terminalCurrents[2] = -compCurrent;
}

/** ctrl.rs Out: a gate / logic output, a Norton drive (common.rs Drive) between two supply nodes whose weight follows a
 *  smooth edge; pull-up rs, pull-down rk; the high level clamped to vclamp above the low rail */
class Out {
  e: Edge;
  /** its duty and period, for the readouts (ctrl.rs Out.duty) */
  duty = new DutyMeter();
  constructor(public o: number, public h: number, public l: number, public pin: number, public hpin: number, public lpin: number, public rs: number, public rk: number, riseTime: number, public vclamp: number) { this.e = new Edge(0, riseTime); }
  gw(ctx: Ctx, time: number): [number, number] {
    const highSideWeight = this.e.value(time), conductance = highSideWeight / this.rs + (1 - highSideWeight) / this.rk, supplySpan = nv(ctx, this.h) - nv(ctx, this.l);
    const clampedWeight = Number.isFinite(this.vclamp) && supplySpan > this.vclamp ? highSideWeight * this.vclamp / supplySpan : highSideWeight;
    return [conductance, Math.min(Math.max(clampedWeight, 0), 1)];
  }
  /** Drive::load(g, w, 0): i = g (vo - w vh - (1 - w) vl), rows o +i, h -w i, l -(1 - w) i */
  stamp(ctx: Ctx) {
    const [conductance, highSideWeight] = this.gw(ctx, ctx.t), driveNodes = [this.o, this.h, this.l], jacobianRow = [conductance, -conductance * highSideWeight, -conductance * (1 - highSideWeight)], terminalWeights = [1, -highSideWeight, -(1 - highSideWeight)];
    for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) if (driveNodes[row] > 0 && driveNodes[column] > 0) at(ctx, driveNodes[row] - 1, driveNodes[column] - 1, terminalWeights[row] * jacobianRow[column]);
  }
  currents(ctx: Ctx, time: number, pinCurrents: number[]) {
    const [conductance, highSideWeight] = this.gw(ctx, time), outputCurrent = conductance * (nv(ctx, this.o) - highSideWeight * nv(ctx, this.h) - (1 - highSideWeight) * nv(ctx, this.l));
    pinCurrents[this.pin] += outputCurrent; pinCurrents[this.hpin] += -highSideWeight * outputCurrent; pinCurrents[this.lpin] += -(1 - highSideWeight) * outputCurrent;
  }
  high() { return this.e.target > 0.5; }
  /** to `on` after `delay` (nothing when already heading there) */
  set(time: number, on: boolean, delay: number, dc: boolean): boolean {
    const target = on ? 1 : 0;
    if (dc) { const changed = this.e.target !== target || this.e.from !== target; const newEdge = new Edge(target, this.e.tr); newEdge.tr = this.e.tr; this.e = newEdge; this.duty.reset(on); return changed; }
    if (this.e.target === target) return false;
    this.e.goDelayed(time, delay, target);
    this.duty.watch(this.e, false);
    return true;
  }
}

class PwmCtl extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; perStep = true; rust = true;
  ok = true; mode: Mode = 'vmode';
  fb = -1; comp = -1; cs = -1; rt = -1; en = -1;
  gate!: Out; hs: [Out, Out] | null = null; pulls: [number, number, number][] = [];
  gm = 1e-3; go = 1e-7; fd = new JFdLim([[0, 2]], 1); fdV: number[] = [0, 0, 0]; fdFresh = false;
  vref = 0.8; tPer = 5e-6; dmax = 0.9; dmin = 0; slope = 0; csGain = 3; csLimit = 1; vcs = 0.2; ssTime = 1e-3; uvOn = 4.5; uvOff = 4; dt = 5e-8;
  ton = 1e-6; blank = 1e-7; vramp = 2; vhys = 0.01; fmin = 1e5; fmax = 4e5; zcdTh = 0.05; toffMin = 2e-7; tRestart = 50e-6; iq = 2e-3;
  run = false; uv = false; enOn = false; on = false; tStart = 0; tTick = 0; tNext = Infinity; tOn = -1; tOff = -1; tAcc = 0; cycles = 0;
  built = false;
  setup() {
    const part = this.part, isLed = part.type === 'ledctl';
    const previousState = this.built ? this.save() : null;
    const variant = part.variant ?? (isLed ? 'buck_cc' : 'vmode');
    this.ok = isLed ? LED_VARIANTS.includes(variant) && this.n.length === 5 : PWM_VARIANTS.includes(variant) && (this.n.length === 9 || this.n.length === 13);
    if (!this.ok) {
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for ${part.type} variant ${variant} with ${this.n.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      this.open = true; return;
    }
    let gatePin: number, extraPins: number[], synchronous: boolean;
    if (isLed) { this.mode = 'led'; this.fb = -1; this.comp = -1; this.cs = 2; gatePin = 3; this.rt = -1; this.en = 4; extraPins = []; synchronous = false; }
    else {
      this.mode = ({ vmode: 'vmode', cmode: 'cmode', hyst: 'hyst', cot: 'cot', pfc_tm: 'pfc', llc: 'llc' } as Record<string, Mode>)[variant] ?? 'qr';
      const pinIndex = (pinName: string) => P_PWM.indexOf(pinName);
      this.fb = pinIndex('FB'); this.comp = pinIndex('COMP'); this.cs = pinIndex('CS'); gatePin = pinIndex('GATE'); this.rt = pinIndex('RT'); this.en = pinIndex('EN'); extraPins = [pinIndex('SS')]; synchronous = this.n.length >= 13;
    }
    const mode = this.mode, switchingFrequency = num(part, 'fsw', mode === 'led' ? 1e5 : 2e5), gateDrive = num(part, 'gate_drive', 1), pullUpResistance = 10 / gateDrive, clampVoltage = num(part, 'vclamp', 15), pinNodes = this.n;
    const makeOutput = (pinIndex: number, highPin: number, lowPin: number, outputClamp: number) => new Out(pinNodes[pinIndex], pinNodes[highPin], pinNodes[lowPin], pinIndex, highPin, lowPin, pullUpResistance, 0.7 * pullUpResistance, 10e-9, outputClamp);
    this.gate = makeOutput(gatePin, VIN, GND, clampVoltage);
    this.hs = synchronous ? [makeOutput(11, 10, 9, Infinity), makeOutput(12, VIN, GND, clampVoltage)] : null;
    this.pulls = [];
    for (const pullPin of [this.fb, this.cs, this.rt, ...extraPins]) if (pullPin >= 0) this.pulls.push([pullPin, GND, 1 / (pullPin === this.fb ? 1e8 : 1e7)]);
    if (this.en >= 0) this.pulls.push([this.en, VIN, 1 / 1e6]);
    this.gm = num(part, 'ea_gm', 1e-3); this.go = this.gm / num(part, 'ea_gain', 1e4);
    this.fd = new JFdLim([[0, 2]], 1);
    const uvloOn = num(part, 'uvlo_on', 4.5);
    this.vref = num(part, 'vref', mode === 'pfc' ? 2.5 : 0.8); this.tPer = 1 / switchingFrequency;
    this.dmax = num(part, 'dmax', mode === 'led' ? 0.95 : 0.9); this.dmin = num(part, 'dmin', 0); this.slope = num(part, 'slope', 0);
    this.csGain = num(part, 'cs_gain', 3); this.csLimit = num(part, 'cs_limit', 1); this.vcs = num(part, 'vcs', 0.2);
    this.ssTime = num(part, 'ss_time', mode === 'led' ? 0 : 1e-3); this.uvOn = uvloOn; this.uvOff = num(part, 'uvlo_off', Math.max(uvloOn - 0.5, 0));
    this.dt = num(part, 'deadtime', 5e-8); this.ton = num(part, 'ton', mode === 'pfc' ? 10e-6 : 1e-6); this.blank = num(part, 'blanking', 1e-7);
    this.vramp = num(part, 'vramp', 2); this.vhys = num(part, 'vhys', 0.01); this.fmin = num(part, 'fmin', 0.5 * switchingFrequency); this.fmax = num(part, 'fmax', 2 * switchingFrequency);
    this.zcdTh = num(part, 'zcd_th', 0.05); this.toffMin = num(part, 'toff_min', 2e-7); this.tRestart = num(part, 't_restart', 50e-6); this.iq = num(part, 'iq', 2e-3);
    this.run = false; this.uv = false; this.enOn = false; this.on = false; this.tStart = 0; this.tTick = 0; this.tNext = Infinity; this.tOn = -1; this.tOff = -1; this.tAcc = 0; this.cycles = 0;
    if (previousState) this.restore(previousState);
    this.built = true;
  }
  v(ctx: Ctx, pinIndex: number) { return pinIndex < 0 ? 0 : nv(ctx, this.n[pinIndex]) - nv(ctx, this.n[GND]); }
  vrefAt(time: number) { return !this.run ? 0 : this.ssTime <= 0 ? this.vref : this.vref * Math.min(Math.max((time - this.tStart) / this.ssTime, 0), 1); }
  enabled(ctx: Ctx): [boolean, boolean] {
    const inputVoltage = this.v(ctx, VIN), uvloOk = this.uv ? inputVoltage > this.uvOff : inputVoltage > this.uvOn;
    return [uvloOk, this.en < 0 || hyst(this.v(ctx, this.en), 1.2, 0.1, this.enOn)];
  }
  dcmd(ctx: Ctx) { return (this.v(ctx, this.comp) - 0.5) / this.vramp; }
  csTh(ctx: Ctx, time: number) { return this.mode === 'led' ? this.vcs : smin((this.v(ctx, this.comp) - 1.4) / this.csGain, this.csLimit, 1e-3) - this.slope * Math.max(time - this.tTick, 0); }
  llcPeriod(ctx: Ctx) { const normalizedCommand = Math.min(Math.max(this.dcmd(ctx), 0), 1); return 1 / (this.fmax - (this.fmax - this.fmin) * normalizedCommand); }
  /** the comparator-driven transition at (x, t): the new state, or null */
  comparator(ctx: Ctx, time: number): boolean | null {
    if (!this.run) return null;
    const blanked = time < this.tOn + this.blank;
    if (this.on) {
      const currentSenseVoltage = this.v(ctx, this.cs);
      let shouldTurnOff = false;
      switch (this.mode) {
        case 'vmode': shouldTurnOff = (time - this.tTick) / this.tPer >= this.dcmd(ctx) || (!blanked && currentSenseVoltage > this.csLimit); break;
        case 'cmode': case 'led': case 'qr': shouldTurnOff = !blanked && currentSenseVoltage > this.csTh(ctx, time); break;
        case 'hyst': shouldTurnOff = this.v(ctx, this.fb) > this.vrefAt(time) + 0.5 * this.vhys; break;
        case 'pfc': shouldTurnOff = !blanked && currentSenseVoltage > this.csLimit; break;
        default: shouldTurnOff = false;
      }
      return shouldTurnOff ? false : null;
    }
    if (time < this.tOff + this.toffMin) return null;
    let shouldTurnOn = false;
    switch (this.mode) {
      case 'hyst': shouldTurnOn = this.v(ctx, this.fb) < this.vrefAt(time) - 0.5 * this.vhys; break;
      case 'cot': shouldTurnOn = this.v(ctx, this.fb) < this.vrefAt(time); break;
      case 'pfc': case 'qr': shouldTurnOn = this.v(ctx, this.rt) < this.zcdTh && time >= this.tOn + 1 / this.fmax; break;
      default: shouldTurnOn = false;
    }
    return shouldTurnOn ? true : null;
  }
  switch(time: number, on: boolean, dc: boolean) {
    if (on === this.on && !dc) return false;
    this.on = on;
    if (on) { this.tOn = time; this.cycles++; } else this.tOff = time;
    let changed = this.gate.set(time, on, 0, dc);
    if (this.hs) {
      const [highOutput, lowOutput] = this.hs;
      if (on) { if (lowOutput.set(time, false, 0, dc)) changed = true; if (highOutput.set(time, true, dc ? 0 : this.dt, dc)) changed = true; }
      else { if (highOutput.set(time, false, 0, dc)) changed = true; if (lowOutput.set(time, this.run, dc ? 0 : this.dt, dc)) changed = true; } // synchronous rectifier / LLC low side
    }
    return changed;
  }
  /** the time-driven transitions at an accepted t (ticks, max duty, on-time ends) */
  timed(ctx: Ctx, time: number) {
    const epsilon = 1e-15 + 1e-12 * Math.abs(time);
    let changed = false;
    switch (this.mode) {
      case 'vmode': case 'cmode': case 'led':
        if (time >= this.tNext - epsilon) {
          this.tTick = this.tNext; this.tNext = this.tTick + this.tPer;
          const shouldStart = this.mode === 'vmode' ? this.dcmd(ctx) > Math.max(this.dmin, 1e-3) : this.mode === 'cmode' ? this.v(ctx, this.comp) > 1.45 : true;
          if (this.switch(time, shouldStart, false)) changed = true;
        } else if (this.on && time >= this.tTick + this.dmax * this.tPer - epsilon) { if (this.switch(time, false, false)) changed = true; }
        break;
      case 'cot': if (this.on && time >= this.tOn + this.ton - epsilon && this.switch(time, false, false)) changed = true; break;
      case 'pfc': {
        const onTime = this.ton * Math.min(Math.max(this.dcmd(ctx), 0), 1);
        if (this.on && time >= this.tOn + Math.max(onTime, this.blank) - epsilon) { if (this.switch(time, false, false)) changed = true; }
        else if (!this.on && time >= this.tOff + this.tRestart - epsilon && this.dcmd(ctx) > 0) { if (this.switch(time, true, false)) changed = true; }
        break;
      }
      case 'qr':
        if (this.on && time >= this.tOn + this.dmax / this.fmin - epsilon) { if (this.switch(time, false, false)) changed = true; }
        else if (!this.on && time >= this.tOff + this.tRestart - epsilon) { if (this.switch(time, true, false)) changed = true; }
        break;
      case 'llc':
        if (time >= this.tNext - epsilon) {
          const halfPeriod = 0.5 * this.llcPeriod(ctx);
          this.tTick = this.tNext; this.tNext = this.tTick + halfPeriod;
          const nextOn = !this.on;
          if (this.switch(time, nextOn, false)) changed = true;
          // complementary half-bridge: both phases with dead time
          if (this.hs) {
            const [highOutput, lowOutput] = this.hs, deadTime = this.dt;
            if (highOutput.set(time, nextOn, nextOn ? deadTime : 0, false)) changed = true;
            if (lowOutput.set(time, !nextOn, nextOn ? 0 : deadTime, false)) changed = true;
          }
        }
        break;
      default: break;
    }
    return changed;
  }
  stop(time: number, dc: boolean) {
    this.tNext = Infinity;
    let changed = this.switch(time, false, dc);
    if (this.hs) { const [highOutput, lowOutput] = this.hs; if (highOutput.set(time, false, 0, dc)) changed = true; if (lowOutput.set(time, false, 0, dc)) changed = true; }
    return changed;
  }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    for (const [pinIndex, groundIndex, conductance] of this.pulls) stG(ctx, this.n[pinIndex], this.n[groundIndex], conductance);
  }
  /** common.rs FdLim: the COMP block's linearisation point, COMP - GND moved at most 1 V per iteration (noncon when it is) */
  fdPoint(ctx: Ctx) {
    const terminalNodes = [this.n[this.comp], this.n[this.fb], this.n[GND]], terminalVoltages = this.fdV;
    for (let terminalIndex = 0; terminalIndex < 3; terminalIndex++) terminalVoltages[terminalIndex] = nv(ctx, terminalNodes[terminalIndex]);
    this.fd.apply(terminalVoltages);
    return this.fd.limited;
  }
  limitLoad(ctx: Ctx, _pred: boolean) {
    if (!this.ok || this.comp < 0) return false;
    const limited = this.fdPoint(ctx);
    this.fdFresh = true;
    return limited;
  }
  stampNL(ctx: Ctx) {
    if (!this.ok) return;
    this.gate.stamp(ctx);
    if (this.hs) { this.hs[0].stamp(ctx); this.hs[1].stamp(ctx); }
    if (this.comp >= 0) {
      // the iterations without a limiting pass first (the DC solve's first) limit here
      if (!this.fdFresh) this.fdPoint(ctx);
      this.fdFresh = false;
      // the operating point is the start-up state: soft start not begun, reference at 0
      const referenceVoltage = ctx.dc ? 0 : this.vrefAt(ctx.t), transconductance = this.gm, outputConductance = this.go;
      fdStamp(ctx, [this.n[this.comp], this.n[this.fb], this.n[GND]], this.fdV, (terminalVoltages, terminalCurrents) => eaI(transconductance, outputConductance, referenceVoltage, terminalVoltages, terminalCurrents));
    }
    // ctrl.rs supply: the quiescent current, smooth at low voltage
    const vinNode = this.n[VIN], groundNode = this.n[GND], inputVoltage = nv(ctx, vinNode) - nv(ctx, groundNode), tanhSupply = Math.tanh(inputVoltage / 0.3), supplyConductance = this.iq * (1 - tanhSupply * tanhSupply) / 0.3;
    stG(ctx, vinNode, groundNode, supplyConductance); stI(ctx, vinNode, groundNode, this.iq * tanhSupply - supplyConductance * inputVoltage);
  }
  event(ctx: Ctx) {
    if (!this.ok || ctx.dc) return false;
    const [uvloOk, enabled] = this.enabled(ctx);
    return uvloOk !== this.uv || enabled !== this.enOn || this.comparator(ctx, ctx.t) !== null;
  }
  accept(ctx: Ctx) {
    if (!this.ok) return;
    const time = ctx.t, dc = !!ctx.dc;
    this.tAcc = time;
    const [uvloOk, enabled] = this.enabled(ctx);
    let changed = false;
    if (uvloOk !== this.uv || enabled !== this.enOn || dc) {
      this.uv = uvloOk; this.enOn = enabled;
      const running = uvloOk && enabled;
      if (running !== this.run || dc) {
        this.run = running;
        // the operating point is the switch-off state at t = 0: start-up (soft start) happens in the transient
        if (running) { this.tStart = time; this.tNext = time; this.tOn = -1; this.tOff = -1; } else this.stop(time, dc);
        changed = true;
      }
    }
    if (dc) {
      // the operating point is the off state of the switch (GATE low)
      if (this.switch(time, false, true)) changed = true;
      if (this.run && (this.mode === 'hyst' || this.mode === 'cot' || this.mode === 'pfc' || this.mode === 'qr')) this.tNext = Infinity;
    } else if (this.run) {
      if (this.timed(ctx, time)) changed = true;
      const nextState = this.comparator(ctx, time);
      if (nextState !== null && this.switch(time, nextState, false)) changed = true;
    }
    if (changed) this.changed = true;
    this.pins(ctx);
  }
  nextBreakpoint(time: number) {
    let breakpoint = this.gate.e.nextBreakpoint(time);
    if (this.hs) breakpoint = Math.min(breakpoint, this.hs[0].e.nextBreakpoint(time), this.hs[1].e.nextBreakpoint(time));
    if (!this.run) return breakpoint;
    const includeDeadline = (deadline: number) => { if (deadline > time + 1e-15) breakpoint = Math.min(breakpoint, deadline); };
    if (Number.isFinite(this.tNext)) includeDeadline(this.tNext);
    if (this.ssTime > 0) includeDeadline(this.tStart + this.ssTime);
    if (this.on) {
      includeDeadline(this.tOn + this.blank);
      if (this.mode === 'vmode' || this.mode === 'cmode' || this.mode === 'led') includeDeadline(this.tTick + this.dmax * this.tPer);
      else if (this.mode === 'cot') includeDeadline(this.tOn + this.ton);
      else if (this.mode === 'qr') includeDeadline(this.tOn + this.dmax / this.fmin);
    } else {
      includeDeadline(this.tOff + this.toffMin);
      if (this.mode === 'pfc' || this.mode === 'qr') { includeDeadline(this.tOff + this.tRestart); includeDeadline(this.tOn + 1 / this.fmax); }
    }
    return breakpoint;
  }
  // the pfc on-time depends on COMP: sample it at least 20 times per on-time
  maxStep() { return this.mode === 'pfc' && this.on ? this.ton / 20 : Infinity; }
  pins(ctx: Ctx) {
    const pinCurrents = this.n.map(() => 0);
    this.gate.currents(ctx, this.tAcc, pinCurrents);
    if (this.hs) { this.hs[0].currents(ctx, this.tAcc, pinCurrents); this.hs[1].currents(ctx, this.tAcc, pinCurrents); }
    for (const [pinIndex, groundIndex, conductance] of this.pulls) { const current = (nv(ctx, this.n[pinIndex]) - nv(ctx, this.n[groundIndex])) * conductance; pinCurrents[pinIndex] += current; pinCurrents[groundIndex] -= current; }
    if (this.comp >= 0) {
      const errorAmplifierCurrents = [0, 0, 0];
      eaI(this.gm, this.go, this.vrefAt(this.tAcc), [nv(ctx, this.n[this.comp]), nv(ctx, this.n[this.fb]), nv(ctx, this.n[GND])], errorAmplifierCurrents);
      pinCurrents[this.comp] += errorAmplifierCurrents[0]; pinCurrents[GND] += errorAmplifierCurrents[2];
    }
    const quiescentCurrent = this.iq * Math.tanh((nv(ctx, this.n[VIN]) - nv(ctx, this.n[GND])) / 0.3);
    pinCurrents[VIN] += quiescentCurrent; pinCurrents[GND] -= quiescentCurrent;
    this.pinI = pinCurrents;
  }
  extra(): Record<string, number> | null {
    if (!this.ok) return null;
    const readouts: Record<string, number> = { on: +this.on, vref: this.vrefAt(this.tAcc), cycles: this.cycles };
    // the gate's duty and period (and the synchronous HO / LO pair's), under the pin names (ctrl_pwm.rs readouts)
    this.gate.duty.put(this.tAcc, 'GATE', readouts);
    if (this.hs) { this.hs[0].duty.put(this.tAcc, 'HO', readouts); this.hs[1].duty.put(this.tAcc, 'LO', readouts); }
    return readouts;
  }
  // a topology edit must not restart the converter (soft start, cycle timing, gate level)
  save() {
    if (!this.ok) return null;
    const stateValues = [+this.run, +this.uv, +this.enOn, +this.on, this.tStart, this.tTick, this.tNext, this.tOn, this.tOff, this.cycles];
    for (const output of [this.gate, ...(this.hs ?? [])]) stateValues.push(output.e.from, output.e.target, output.e.t0);
    return stateValues;
  }
  restore(state: any) {
    if (!this.ok || !Array.isArray(state) || state.length < 13) return;
    this.run = state[0] !== 0; this.uv = state[1] !== 0; this.enOn = state[2] !== 0; this.on = state[3] !== 0;
    [this.tStart, this.tTick, this.tNext, this.tOn, this.tOff, this.cycles] = state.slice(4, 10);
    const restoreEdge = (output: Out, offset: number) => { output.e.from = state[offset]; output.e.target = state[offset + 1]; output.e.t0 = state[offset + 2]; };
    restoreEdge(this.gate, 10);
    if (this.hs && state.length >= 19) { restoreEdge(this.hs[0], 13); restoreEdge(this.hs[1], 16); }
  }
  // a turned-down step keeps the limiter as the solve left it (the Rust FdLim is not part of the step's state)
  snap() { return null; }
  unsnap(_snapshot: any) {}
}

export const DEVICES: Record<string, DevCtor> = { pwmctl: PwmCtl, ledctl: PwmCtl };
export const DISCRETE = ['pwmctl', 'ledctl'];
/** ctrl.rs dc_info: every pin tied to the ground pin through the model */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type === 'pwmctl' || part.type === 'ledctl' ? [Array.from({ length: part.pins.length }, (_, pinIndex) => pinIndex)] : null;
}
