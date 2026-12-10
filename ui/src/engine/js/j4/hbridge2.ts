// hbridge2 and stepdrv: crates/bs-engine/src/devices/ext/power2.rs Hbridge2 and Stepdrv line for line, each wrapped as
// power2.rs build does (common.rs WithLeaks: 1 nS from the pins the model reads but does not drive to GND).
//
// hbridge2 (DRV8833 in_in, TB6612 pwm_dir): four half bridges, each a high-side switch to VM and a low-side switch to GND
// (common.rs Contact, ron / 2 each, 100 MOhm off, 20 ns moves) with body diodes (is 1e-12, n 1.3). The inputs are read
// against 1.4 V (in_in) or VCC / 2 (pwm_dir) relative to GND, a change located as an event; the decoded switches open at
// once and close after the dead time. A switch current above ilim turns that bridge off for OCP_RETRY (W_RATING once).
// VM draws 1 mA tanh(V / 0.3).
//
// stepdrv (A4988, DRV8825): the phase currents follow the microstep table ilim (cos, sin) of 45 deg + pos 90 deg / 32
// over toff (an edge), pos moved by 32 / microsteps on each rising STEP (DIR sets the way, RST low clears it), the bridge
// forcing them within the VMOT compliance (a forward-difference block, device.rs FdBlock); with ripple the chopper form:
// each bridge drives +-VMOT or slow decay behind 2 ron, off for toff once the current reaches the target. VREF above 50 mV
// sets the limit VREF / (8 or 5 rsense). VDD draws 5 mA tanh(V / 0.3).
import type { BscPart } from '../../types';
import { Dev, nv, stG, stI, Edge, fdStamp, type Ctx, type FdOut, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, eng, Contact, CLed } from './common-d';

type Wd = { code: string; message: string; fix: string; severity: 'warning'; time: number };
/** common.rs rating */
function rating(partId: string, quantity: string, actual: number, unit: string, limitKey: string, limitValue: number, time: number): Wd {
  return { code: 'W_RATING', message: `${partId} ${quantity} ${eng(actual, unit)} exceeds ${limitKey} = ${eng(limitValue, unit)}.`, fix: `Reduce the ${quantity} of ${partId} or pick a part with a higher ${limitKey}.`, severity: 'warning', time: time };
}
/** power2.rs supply: i0 tanh(V / 0.3) from a to b */
function supply(ctx: Ctx, fromNode: number, toNode: number, nominalCurrent: number) {
  const voltage = nv(ctx, fromNode) - nv(ctx, toNode), tanhV = Math.tanh(voltage / 0.3), conductance = nominalCurrent * (1 - tanhV * tanhV) / 0.3;
  stG(ctx, fromNode, toNode, conductance); stI(ctx, fromNode, toNode, nominalCurrent * tanhV - conductance * voltage);
}
const supplyI = (ctx: Ctx, fromNode: number, toNode: number, nominalCurrent: number) => nominalCurrent * Math.tanh((nv(ctx, fromNode) - nv(ctx, toNode)) / 0.3);
/** num.rs smax: the smooth max with corner width w */
const smax = (first: number, second: number, width: number) => { const diff = first - second; return 0.5 * (first + second + Math.sqrt(diff * diff + width * width)); };

/** tables.rs pin names */
const PINS: Record<string, string[]> = {
  in_in: ['AIN1', 'AIN2', 'BIN1', 'BIN2', 'AOUT1', 'AOUT2', 'BOUT1', 'BOUT2', 'VM', 'GND', 'nSLEEP'],
  pwm_dir: ['AIN1', 'AIN2', 'PWMA', 'BIN1', 'BIN2', 'PWMB', 'STBY', 'AO1', 'AO2', 'BO1', 'BO2', 'VM', 'VCC', 'GND'],
  stepdrv: ['EN', 'MS1', 'MS2', 'MS3', 'RST', 'SLP', 'STEP', 'DIR', 'VMOT', 'GND', '1A', '1B', '2A', '2B', 'VDD', 'VREF'],
};
const HB_VARIANTS = ['in_in', 'pwm_dir'];
const SD_VARIANTS = ['a4988', 'drv8825'];
const openDiag = (partType: string, variant: string | undefined, partId: string, pinCount: number) => [{ code: 'E_MODEL', message: `The JS live engine has no model for ${partType} variant ${variant} with ${pinCount} pins (${partId}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' as const }];

/** common.rs WithLeaks: 1 nS from each listed pin to the reference pin */
class Leaks {
  pins: number[]; constructor(public nodes: number[], pinIndexes: number[], public to: number) { this.pins = pinIndexes; }
  stamp(ctx: Ctx) { for (const pinIndex of this.pins) stG(ctx, this.nodes[pinIndex], this.nodes[this.to], 1e-9); }
  add(ctx: Ctx, pinCurrents: number[]) { for (const pinIndex of this.pins) { const leakCurrent = (nv(ctx, this.nodes[pinIndex]) - nv(ctx, this.nodes[this.to])) * 1e-9; pinCurrents[pinIndex] += leakCurrent; pinCurrents[this.to] -= leakCurrent; } }
}

/** DRV8833 overcurrent retry time (tOCR) */
const OCP_RETRY = 1.6e-3;
interface Half { pin: number; hi: Contact; lo: Contact; dh: CLed; dl: CLed }

class Hbridge2 extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; perStep = true; rust = true;
  ok = true; pwmDir = false; halves: Half[] = []; ins: number[] = []; vm = 0; gnd = 0; ctlRef = -1; leaks!: Leaks;
  lv = 0; deadtime = 2e-7; tAcc = 0; ilim = 2; ocp = [-Infinity, -Infinity]; ocpOn = [false, false]; warned = false;
  diags: Wd[] = [];
  setup() {
    const part = this.part, variant = part.variant ?? 'in_in';
    // a value set rebuilds the part (power2.rs Hbridge2 has no update and no save: live.rs set_param builds it anew)
    this.ok = HB_VARIANTS.includes(variant) && this.n.length === PINS[variant].length;
    if (!this.ok) { this.open = true; this.loadDiags = openDiag('hbridge2', part.variant, this.id, this.n.length); return; }
    this.pwmDir = variant === 'pwm_dir';
    const pinNames = PINS[variant], pinIndex = (pinName: string) => pinNames.indexOf(pinName), nodes = this.n;
    const ronValue = 0.5 * num(part, 'ron', 0.36);
    let outputPins: number[];
    if (this.pwmDir) {
      outputPins = [pinIndex('AO1'), pinIndex('AO2'), pinIndex('BO1'), pinIndex('BO2')];
      this.ins = [pinIndex('AIN1'), pinIndex('AIN2'), pinIndex('PWMA'), pinIndex('BIN1'), pinIndex('BIN2'), pinIndex('PWMB'), pinIndex('STBY')];
      this.vm = pinIndex('VM'); this.gnd = pinIndex('GND'); this.ctlRef = pinIndex('VCC');
      this.leaks = new Leaks(nodes, ['AIN1', 'AIN2', 'PWMA', 'BIN1', 'BIN2', 'PWMB', 'STBY', 'VCC'].map(pinIndex), this.gnd);
    } else {
      outputPins = [pinIndex('AOUT1'), pinIndex('AOUT2'), pinIndex('BOUT1'), pinIndex('BOUT2')];
      this.ins = [pinIndex('AIN1'), pinIndex('AIN2'), pinIndex('BIN1'), pinIndex('BIN2'), pinIndex('nSLEEP')];
      this.vm = pinIndex('VM'); this.gnd = pinIndex('GND'); this.ctlRef = -1;
      this.leaks = new Leaks(nodes, ['AIN1', 'AIN2', 'BIN1', 'BIN2', 'nSLEEP'].map(pinIndex), this.gnd);
    }
    const vmNode = nodes[this.vm], gndNode = nodes[this.gnd];
    this.halves = outputPins.map(outputPin => ({ pin: outputPin, hi: new Contact(nodes[outputPin], vmNode, ronValue, 1e8, 20e-9, false), lo: new Contact(nodes[outputPin], gndNode, ronValue, 1e8, 20e-9, false), dh: new CLed(nodes[outputPin], vmNode, 1e-12, 1.3), dl: new CLed(gndNode, nodes[outputPin], 1e-12, 1.3) }));
    this.lv = 0; this.deadtime = num(part, 'deadtime', 2e-7); this.tAcc = 0; this.ilim = num(part, 'ilim', 2);
    this.ocp = [-Infinity, -Infinity]; this.ocpOn = [false, false]; this.warned = false; this.diags = [];
  }
  /** Contact::current_at: the current a -> b at the solution and time t */
  static iAt(contact: Contact, ctx: Ctx, time: number) { return (nv(ctx, contact.a) - nv(ctx, contact.b)) * contact.gAt(time); }
  /** the largest switch current of bridge ch at time t */
  swI(ctx: Ctx, time: number, bridge: number) {
    let maxCurrent = 0;
    for (const half of this.halves.slice(2 * bridge, 2 * bridge + 2)) maxCurrent = Math.max(maxCurrent, Math.max(Math.abs(Hbridge2.iAt(half.hi, ctx, time)), Math.abs(Hbridge2.iAt(half.lo, ctx, time))));
    return maxCurrent;
  }
  read(ctx: Ctx) {
    const gndVolt = nv(ctx, this.n[this.gnd]), threshold = this.ctlRef < 0 ? 1.4 : 0.5 * (nv(ctx, this.n[this.ctlRef]) - gndVolt);
    let mask = 0;
    this.ins.forEach((pin, bitIndex) => { if (nv(ctx, this.n[pin]) - gndVolt > threshold) mask |= 1 << bitIndex; });
    return mask;
  }
  /** per half: [high on, low on] */
  states(mask: number): [boolean, boolean][] {
    const bit = (bitIndex: number) => (mask >> bitIndex & 1) === 1;
    const halfStates: [boolean, boolean][] = [[false, false], [false, false], [false, false], [false, false]];
    const bothOff: [boolean, boolean] = [false, false], highOn: [boolean, boolean] = [true, false], lowOn: [boolean, boolean] = [false, true];
    if (this.pwmDir) {
      if (!bit(6)) return halfStates; // standby
      for (const [bridge, bitBase] of [[0, 0], [1, 3]]) {
        const in1 = bit(bitBase), in2 = bit(bitBase + 1), pwm = bit(bitBase + 2);
        let pair: [[boolean, boolean], [boolean, boolean]];
        if (in1 && in2) pair = [lowOn, lowOn];
        else if (!pwm && (in1 || in2)) pair = [lowOn, lowOn];
        else if (in1 && !in2 && pwm) pair = [highOn, lowOn];
        else if (!in1 && in2 && pwm) pair = [lowOn, highOn];
        else pair = [bothOff, bothOff];
        halfStates[2 * bridge] = pair[0]; halfStates[2 * bridge + 1] = pair[1];
      }
    } else {
      if (!bit(4)) return halfStates; // nSLEEP low
      for (let bridge = 0; bridge < 2; bridge++) {
        const in1 = bit(2 * bridge), in2 = bit(2 * bridge + 1);
        const pair = !in1 && !in2 ? [bothOff, bothOff] : in1 && !in2 ? [highOn, lowOn] : !in1 && in2 ? [lowOn, highOn] : [lowOn, lowOn];
        halfStates[2 * bridge] = pair[0]; halfStates[2 * bridge + 1] = pair[1];
      }
    }
    return halfStates;
  }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    for (const half of this.halves) { half.hi.stamp(ctx); half.lo.stamp(ctx); }
    this.leaks.stamp(ctx);
  }
  stampNL(ctx: Ctx) {
    if (!this.ok) return;
    for (const half of this.halves) { half.dh.stamp(ctx); half.dl.stamp(ctx); }
    supply(ctx, this.n[this.vm], this.n[this.gnd], 1e-3);
  }
  limitLoad(ctx: Ctx, _pred: boolean) {
    let limited = false;
    for (const half of this.halves) { if (half.dh.limit(ctx)) limited = true; if (half.dl.limit(ctx)) limited = true; }
    return limited;
  }
  converged(ctx: Ctx) { return this.halves.every(half => half.dh.converged(ctx) && half.dl.converged(ctx)); }
  event(ctx: Ctx) {
    if (!this.ok || ctx.dc) return false;
    if (this.read(ctx) !== this.lv) return true;
    for (let bridge = 0; bridge < 2; bridge++) if (!this.ocpOn[bridge] && this.swI(ctx, ctx.t, bridge) > this.ilim) return true;
    return false;
  }
  accept(ctx: Ctx) {
    if (!this.ok) { this.pinI = this.n.map(() => 0); return; }
    const time = ctx.t, isDc = !!ctx.dc;
    this.tAcc = time;
    const mask = this.read(ctx);
    let changed = false, redo = mask !== this.lv || isDc;
    if (!isDc) {
      for (let bridge = 0; bridge < 2; bridge++) {
        if (this.ocpOn[bridge] && time >= this.ocp[bridge] - 1e-12) { this.ocpOn[bridge] = false; redo = true; } // retry
        else if (!this.ocpOn[bridge]) {
          const switchCurrent = this.swI(ctx, time, bridge);
          if (switchCurrent > this.ilim) {
            this.ocpOn[bridge] = true; this.ocp[bridge] = time + OCP_RETRY; redo = true;
            if (!this.warned) { this.warned = true; this.diags.push(rating(this.id, 'output current (overcurrent shutdown)', switchCurrent, 'A', 'ilim', this.ilim, time)); }
          }
        }
      }
    }
    if (redo) {
      this.lv = mask;
      const halfStates = this.states(mask);
      for (let bridge = 0; bridge < 2; bridge++) if (this.ocpOn[bridge]) { halfStates[2 * bridge] = [false, false]; halfStates[2 * bridge + 1] = [false, false]; }
      this.halves.forEach((half, bridge) => {
        for (const [contact, turnOn] of [[half.hi, halfStates[bridge][0]], [half.lo, halfStates[bridge][1]]] as [Contact, boolean][]) {
          if (isDc) { if (contact.closed() !== turnOn) changed = true; contact.setNow(turnOn); }
          // opening first, closing after the dead time
          else if (contact.closed() !== turnOn) { contact.go(turnOn ? time + this.deadtime : time, turnOn, 0); changed = true; }
        }
      });
    }
    for (const half of this.halves) { if (half.hi.accept(time)) changed = true; if (half.lo.accept(time)) changed = true; }
    if (changed) this.changed = true;
    this.pins(ctx);
  }
  pins(ctx: Ctx) {
    const pinCurrents = this.n.map(() => 0);
    for (const half of this.halves) {
      const highCurrent = half.hi.current(ctx) + half.dh.current(ctx), lowCurrent = half.lo.current(ctx) - half.dl.current(ctx);
      pinCurrents[half.pin] += highCurrent + lowCurrent; pinCurrents[this.vm] -= highCurrent; pinCurrents[this.gnd] -= lowCurrent;
    }
    const quiescentCurrent = supplyI(ctx, this.n[this.vm], this.n[this.gnd], 1e-3);
    pinCurrents[this.vm] += quiescentCurrent; pinCurrents[this.gnd] -= quiescentCurrent;
    this.leaks.add(ctx, pinCurrents);
    this.pinI = pinCurrents;
    this.ia = [0, 1].map(bridge => { const half = this.halves[2 * bridge]; return -(half.hi.current(ctx) + half.dh.current(ctx) + half.lo.current(ctx) - half.dl.current(ctx)); });
  }
  ia = [0, 0];
  nextBreakpoint(time: number) {
    let next = Infinity;
    for (const half of this.halves) next = Math.min(next, half.hi.nextBreakpoint(time), half.lo.nextBreakpoint(time));
    for (let bridge = 0; bridge < 2; bridge++) if (this.ocpOn[bridge] && this.ocp[bridge] > time) next = Math.min(next, this.ocp[bridge]);
    return next;
  }
  /** the discrete state, for the operating point's settling rounds only (JsEngine operatingPoint compares the saves of
   *  the discrete parts, engine.rs op_from the Rust saves): power2.rs Hbridge2 has no save, so an edit builds it anew
   *  (restore takes nothing) */
  save() { return this.ok ? [this.lv, ...this.halves.flatMap(half => [half.hi.finalTarget(), half.lo.finalTarget()]), +this.ocpOn[0], +this.ocpOn[1]] : null; }
  restore(_s: any) {}
  /** a turned-down step goes back to the diodes' load points before it (the switches change only at accept) */
  snap() { return this.halves.map(half => [half.dh.vd, half.dl.vd]); }
  unsnap(state: any) { this.halves.forEach((half, index) => { [half.dh.vd, half.dl.vd] = state[index]; }); }
  takeDiags() { const pending = this.diags; this.diags = []; return pending; }
  extra() { return this.ok ? { i_a: this.ia[0], i_b: this.ia[1] } : null; }
}

// ---------------------------------------------------------------- stepdrv

interface StepP { ia: number; ib: number; en: number }
const W = 0.1, knee = (x: number) => 0.5 * (x + Math.sqrt(x * x + W * W));
/** power2.rs step_i. Nodes 1A, 1B, 2A, 2B, VMOT, GND: the winding currents forced to the targets within the VMOT
 *  compliance, the body diodes clamping at +-(VMOT + 0.7 V), a common-mode reference to the rails, VMOT the power */
function stepI(params: StepP, voltages: ArrayLike<number>, currents: FdOut) {
  const vmVolt = Math.max(voltages[4] - voltages[5], 0.1);
  let power = 0;
  for (const [pinIndex, targetCurrent] of [[0, params.ia], [2, params.ib]]) {
    const windingVolt = voltages[pinIndex] - voltages[pinIndex + 1];
    const clampPos = knee(windingVolt - vmVolt - 0.7), clampNeg = knee(-windingVolt - vmVolt - 0.7);
    const windingCurrent = params.en * targetCurrent - (clampPos - clampNeg) / 0.5 - 1e-4 * windingVolt;
    currents[pinIndex] = -windingCurrent; currents[pinIndex + 1] = windingCurrent;
    power += windingVolt * windingCurrent;
    const commonModeCurrent = 0.1 * (0.5 * (voltages[pinIndex] + voltages[pinIndex + 1]) - 0.5 * (voltages[4] + voltages[5]));
    currents[pinIndex] += 0.5 * commonModeCurrent; currents[pinIndex + 1] += 0.5 * commonModeCurrent; currents[4] -= 0.5 * commonModeCurrent; currents[5] -= 0.5 * commonModeCurrent;
  }
  const supplyCurrent = smax(power, 0, 1e-6) / vmVolt;
  currents[4] += supplyCurrent;
  currents[5] = -currents[4] - (currents[0] + currents[1] + currents[2] + currents[3]);
}
/** power2.rs step_sw_i: the chopper form, each bridge drives its winding with drive (+1 / -1: +-VMOT, 0: slow decay) behind
 *  2 ron */
function stepSwI(driveLevels: number[], ron: number, enable: number, voltages: ArrayLike<number>, currents: FdOut) {
  const vmVolt = Math.max(voltages[4] - voltages[5], 0.1);
  let power = 0;
  for (const [pinIndex, driveSign] of [[0, driveLevels[0]], [2, driveLevels[1]]]) {
    const windingVolt = voltages[pinIndex] - voltages[pinIndex + 1];
    const clampPos = knee(windingVolt - vmVolt - 0.7), clampNeg = knee(-windingVolt - vmVolt - 0.7);
    const windingCurrent = enable * (driveSign * vmVolt - windingVolt) / (2 * ron) - (clampPos - clampNeg) / 0.5 - 1e-4 * windingVolt;
    currents[pinIndex] = -windingCurrent; currents[pinIndex + 1] = windingCurrent;
    power += windingVolt * windingCurrent;
    const commonModeCurrent = 0.1 * (0.5 * (voltages[pinIndex] + voltages[pinIndex + 1]) - 0.5 * (voltages[4] + voltages[5]));
    currents[pinIndex] += 0.5 * commonModeCurrent; currents[pinIndex + 1] += 0.5 * commonModeCurrent; currents[4] -= 0.5 * commonModeCurrent; currents[5] -= 0.5 * commonModeCurrent;
  }
  const supplyCurrent = smax(power, 0, 1e-6) / vmVolt;
  currents[4] += supplyCurrent;
  currents[5] = -currents[4] - (currents[0] + currents[1] + currents[2] + currents[3]);
}
// pin bits: EN, MS1, MS2, MS3, RST, SLP, STEP, DIR
const S_EN = 0, S_RST = 4, S_SLP = 5, S_STEP = 6, S_DIR = 7;
const FD_PINS = [10, 11, 12, 13, 8, 9];

class Stepdrv extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  ok = true; ripple = false; tran = false; ron = 0.32; toff = 20e-6; drive = [0, 0]; offUntil = [0, 0]; tOnp = [0, 0];
  a4988 = true; rsense = 0.1; ilimP = 1; ilim = 1; lv = 0; pos = 0; en = 0; ea = new Edge(0, 20e-6); eb = new Edge(0, 20e-6); tAcc = 0;
  leaks!: Leaks; fdN: number[] = []; fv: number[] = [0, 0, 0, 0, 0, 0]; fi = new Float64Array(6);
  setup() {
    const part = this.part, variant = part.variant;
    this.ok = (variant === undefined || variant === null || SD_VARIANTS.includes(variant)) && this.n.length === 16;
    if (!this.ok) { this.open = true; this.loadDiags = openDiag('stepdrv', variant, this.id, this.n.length); return; }
    // a value set rebuilds the part (power2.rs Stepdrv has no update and no save)
    this.a4988 = variant !== 'drv8825';
    this.ripple = num(part, 'ripple', 0) > 0.5; this.tran = false; this.ron = num(part, 'ron', 0.32); this.toff = num(part, 'toff', 20e-6);
    this.drive = [0, 0]; this.offUntil = [0, 0]; this.tOnp = [0, 0];
    this.rsense = num(part, 'rsense', 0.1); this.ilimP = num(part, 'ilim', 1); this.ilim = this.ilimP; this.lv = 0; this.pos = 0; this.en = 0;
    this.ea = new Edge(0, this.toff); this.eb = new Edge(0, this.toff); this.tAcc = 0;
    this.fdN = FD_PINS.map(pin => this.n[pin]);
    const pinNames = PINS.stepdrv;
    this.leaks = new Leaks(this.n, ['EN', 'MS1', 'MS2', 'MS3', 'RST', 'SLP', 'STEP', 'DIR', 'VREF', '1A', '1B', '2A', '2B'].map(pinName => pinNames.indexOf(pinName)), 9);
  }
  read(ctx: Ctx) {
    const gndVolt = nv(ctx, this.n[9]), threshold = 0.5 * (nv(ctx, this.n[14]) - gndVolt);
    let mask = 0;
    for (let bitIndex = 0; bitIndex < 8; bitIndex++) if (nv(ctx, this.n[bitIndex]) - gndVolt > threshold) mask |= 1 << bitIndex;
    return mask;
  }
  micro(mask: number) {
    const microBits = (mask >> 1) & 7; // MS1 bit 0, MS2 bit 1, MS3 bit 2
    if (this.a4988) return microBits === 0 ? 1 : microBits === 1 ? 2 : microBits === 2 ? 4 : microBits === 3 ? 8 : 16;
    return microBits === 0 ? 1 : microBits === 1 ? 2 : microBits === 2 ? 4 : microBits === 3 ? 8 : microBits === 4 ? 16 : 32;
  }
  targets(mask: number, time: number, isDc: boolean) {
    // position counted in 1/32 steps, electrical angle 45 deg + pos 90 deg / 32
    const electricalAngle = Math.PI / 4 + this.pos * (Math.PI / 2) / 32;
    const isEnabled = (mask >> S_EN & 1) === 0 && (mask >> S_SLP & 1) === 1 && (mask >> S_RST & 1) === 1;
    const targetA = this.ilim * Math.cos(electricalAngle), targetB = this.ilim * Math.sin(electricalAngle);
    // the chopper moves the phase currents over about toff, not instantly
    for (const [phaseIndex, target] of [[0, targetA], [1, targetB]]) {
      const edge = phaseIndex === 0 ? this.ea : this.eb;
      if (isDc) { const newEdge = new Edge(target, edge.tr); if (phaseIndex === 0) this.ea = newEdge; else this.eb = newEdge; }
      else if (edge.target !== target) edge.go(time, target);
    }
    this.en = isEnabled ? 1 : 0;
  }
  pvAt(time: number): StepP { return { ia: this.ea.value(time), ib: this.eb.value(time), en: this.en }; }
  volts(ctx: Ctx) { const voltages = this.fv; for (let index = 0; index < 6; index++) voltages[index] = nv(ctx, this.fdN[index]); return voltages; }
  /** the winding currents (out of xA) of the chopper form at the solution */
  iwSw(ctx: Ctx): [number, number] {
    const voltages = this.volts(ctx).slice(), currents = [0, 0, 0, 0, 0, 0];
    stepSwI(this.drive, this.ron, this.en, voltages, currents);
    return [-currents[0] + 0.5 * 0.1 * (0.5 * (voltages[0] + voltages[1]) - 0.5 * (voltages[4] + voltages[5])), -currents[2] + 0.5 * 0.1 * (0.5 * (voltages[2] + voltages[3]) - 0.5 * (voltages[4] + voltages[5]))];
  }
  targetsNow() { return [this.ea.target, this.eb.target]; }
  chop(ctx: Ctx, time: number) {
    const windingCurrents = this.iwSw(ctx), targets = this.targetsNow();
    let changed = false;
    for (let phaseIndex = 0; phaseIndex < 2; phaseIndex++) {
      const direction = Math.abs(targets[phaseIndex]) < 1e-6 ? 0 : Math.sign(targets[phaseIndex]);
      if (this.drive[phaseIndex] !== 0) {
        // on: off-time once the current reaches the target (after 1 us blanking), or the target changed sign
        if (direction !== this.drive[phaseIndex] || (time > this.tOnp[phaseIndex] + 1e-6 && windingCurrents[phaseIndex] * direction >= Math.abs(targets[phaseIndex]))) { this.drive[phaseIndex] = 0; this.offUntil[phaseIndex] = time + this.toff; changed = true; }
      } else if (direction !== 0 && time >= this.offUntil[phaseIndex] - 1e-12 && windingCurrents[phaseIndex] * direction < Math.abs(targets[phaseIndex])) { this.drive[phaseIndex] = direction; this.tOnp[phaseIndex] = time; changed = true; }
    }
    return changed;
  }
  stampA(ctx: Ctx) { if (this.ok) this.leaks.stamp(ctx); }
  stampNL(ctx: Ctx) {
    if (!this.ok) return;
    const voltages = this.volts(ctx);
    if (this.ripple && !ctx.dc) { const driveLevels = this.drive, ronValue = this.ron, enable = this.en; fdStamp(ctx, this.fdN, voltages, (nodeVoltages, currents) => stepSwI(driveLevels, ronValue, enable, nodeVoltages, currents)); }
    else { const params = this.pvAt(ctx.t); fdStamp(ctx, this.fdN, voltages, (nodeVoltages, currents) => stepI(params, nodeVoltages, currents)); }
    supply(ctx, this.n[14], this.n[9], 5e-3);
  }
  nextBreakpoint(time: number) {
    let next = Math.min(this.ea.nextBreakpoint(time), this.eb.nextBreakpoint(time));
    if (this.ripple) for (let phaseIndex = 0; phaseIndex < 2; phaseIndex++) for (const eventTime of [this.offUntil[phaseIndex], this.tOnp[phaseIndex] + 1e-6]) if (eventTime > time + 1e-15) next = Math.min(next, eventTime);
    return next;
  }
  event(ctx: Ctx) {
    if (!this.ok || ctx.dc) return false;
    if (this.read(ctx) !== this.lv) return true;
    if (this.ripple) {
      const windingCurrents = this.iwSw(ctx), targets = this.targetsNow();
      for (let phaseIndex = 0; phaseIndex < 2; phaseIndex++) if (this.drive[phaseIndex] !== 0 && ctx.t > this.tOnp[phaseIndex] + 1e-6 && windingCurrents[phaseIndex] * this.drive[phaseIndex] >= Math.abs(targets[phaseIndex]) * 1.001) return true;
    }
    return false;
  }
  accept(ctx: Ctx) {
    if (!this.ok) { this.pinI = this.n.map(() => 0); return; }
    const time = ctx.t, isDc = !!ctx.dc, stateSignature = isDc ? JSON.stringify(this.save()) : '';
    this.tAcc = time;
    const mask = this.read(ctx);
    // VREF sets the current limit when wired (pin above 50 mV)
    const vrefVolt = nv(ctx, this.n[15]) - nv(ctx, this.n[9]);
    this.ilim = vrefVolt > 0.05 ? vrefVolt / ((this.a4988 ? 8 : 5) * this.rsense) : this.ilimP;
    const prevMask = this.lv;
    let changed = mask !== prevMask || isDc;
    if (mask !== prevMask && !isDc) {
      const stepRise = (mask >> S_STEP & 1) === 1 && (prevMask >> S_STEP & 1) === 0;
      if (stepRise && (mask >> S_RST & 1) === 1) { const stepDelta = 32 / this.micro(mask); this.pos += (mask >> S_DIR & 1) === 1 ? stepDelta : -stepDelta; }
      if ((mask >> S_RST & 1) === 0) this.pos = 0;
    }
    this.lv = mask;
    this.targets(mask, time, isDc);
    if (this.ripple) {
      if (isDc) { this.drive = [0, 0]; this.offUntil = [time, time]; }
      else {
        // the chopper switches the target instantly (no averaged slew)
        this.ea = new Edge(this.ea.target, this.ea.tr); this.eb = new Edge(this.eb.target, this.eb.tr);
        // first transient point: start from the averaged op state, phases on
        if (!this.tran) { this.tran = true; this.offUntil = [time, time]; }
        if (this.chop(ctx, time)) changed = true;
      }
    }
    // at the DC point Stepdrv::accept reports a change on every round: engine.rs op_from re-solves with the same state
    // (no part of these circuits has a save, so no cycle is seen). The same solution comes from one round less here,
    // where a round with an unchanged discrete state would be taken as a cycle (W_DC_CYCLE)
    if (isDc) changed = JSON.stringify(this.save()) !== stateSignature;
    if (changed) this.changed = true;
    this.pins(ctx);
  }
  /** the discrete state, for the operating point's settling rounds only (power2.rs Stepdrv has no save: an edit builds
   *  it anew, restore takes nothing) */
  save() { return this.ok ? [this.lv, this.pos, this.ea.target, this.eb.target, this.en, this.ilim, ...this.drive] : null; }
  restore(_s: any) {}
  pins(ctx: Ctx) {
    const pinCurrents = this.n.map(() => 0), voltages = this.volts(ctx).slice(), currents = [0, 0, 0, 0, 0, 0];
    if (this.ripple && this.tran) stepSwI(this.drive, this.ron, this.en, voltages, currents);
    else stepI(this.pvAt(this.tAcc), voltages, currents);
    FD_PINS.forEach((pin, index) => { pinCurrents[pin] += currents[index]; });
    const quiescentCurrent = supplyI(ctx, this.n[14], this.n[9], 5e-3);
    pinCurrents[14] += quiescentCurrent; pinCurrents[9] -= quiescentCurrent;
    this.leaks.add(ctx, pinCurrents);
    this.pinI = pinCurrents;
  }
  extra() { return this.ok ? { step: this.pos / 32 } : null; }
}

export const DEVICES: Record<string, DevCtor> = { hbridge2: Hbridge2, stepdrv: Stepdrv };
export const DISCRETE = ['hbridge2', 'stepdrv'];
/** power2.rs dc_info: every pin in one group */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type in DEVICES ? [Array.from({ length: part.pins.length }, (_, index) => index)] : null;
}
