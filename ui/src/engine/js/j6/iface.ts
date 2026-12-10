// lvlshift, rs485, rs232 and isolator: the interface ICs of crates/bs-engine/src/devices/ext/iface.rs line for line (can is
// J4's j4/can.ts). Every output is a common.rs Drive referenced to the part's own supply pins, so the output current comes
// from VCC / GND (V+ / V- for the RS-232 drivers); the logic inputs are read against the threshold of their own side and
// every change is located as an event; an output follows its input tpd later over a smooth edge (device.rs Edge).
// - lvlshift 1t45 / 2t45: DIR high drives B from A (B from VCCB), low A from B, 15 ohm, 2 ns edges, inputs at the LVC
//   threshold of their side. txs2 / txs8: a pass FET per channel, i = g (va - vb), g = OE / 20 ohm sigmoid((VCCA - 0.6 -
//   smin(va, vb)) / 50 mV) + 1 nS, the OE level on an internal node, r_pu pull-ups to each side's supply.
// - rs485: DE enables A / B (25 ohm, the source vod (54 + 2 rout) / 54 so A - B is vod into the 54 ohm test load), DI sets
//   their sign around VCC / 2, the receiver A - B against +-vth / 2 (failsafe: 0.1 V lower) drives RO (50 ohm) unless nRE,
//   12 kOhm bias to both rails on A and B, 0.3 mA supply.
// - rs232: the charge pumps V+ = 2 VCC - 1 and V- = -(2 VCC - 1) (or +-v_pump) behind rout_pump, the drivers V+ - 1 or
//   V- + 1 behind 300 ohm (inverting, 1 us edges), the receivers vth +- 0.25 V hysteresis into rin, RO 100 ns later
//   (inverting), 4 mA supply.
// - isolator 2ch / 4ch: INx at half its side's supply to OUTx on the other side (50 ohm, EN2 on the 4ch), i2c: open-drain
//   both ways, side 1 driving to 0.65 V through 200 ohm (read at 0.45 V), side 2 to 0 V through 10 ohm (read at 0.3 VCC2).
import type { BscPart } from '../../types';
import { Dev, Edge, nv, stG, stI, fdStamp, fdIter, sigmoid, smin2, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, FAM } from '../j1/common';
import { driveA, driveZ, driveI } from '../j4/can';

const LS_VARIANTS = ['1t45', '2t45', 'txs2', 'txs8'];
const RS232_VARIANTS = ['max232', 'max3232'];
const ISO_VARIANTS = ['2ch', '4ch', 'i2c'];
const P_1T45 = ['VCCA', 'GND', 'A', 'B', 'DIR', 'VCCB'];
const P_2T45 = ['VCCA', 'A1', 'A2', 'GND', 'DIR', 'B2', 'B1', 'VCCB'];
const P_TXS2 = ['VCCA', 'VCCB', 'OE', 'GND', 'A1', 'A2', 'B1', 'B2'];
const P_TXS8 = ['VCCA', 'VCCB', 'OE', 'GND', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8'];
const P_485 = ['RO', 'nRE', 'DE', 'DI', 'GND', 'A', 'B', 'VCC'];
const P_232 = ['C1+', 'V+', 'C1-', 'C2+', 'C2-', 'V-', 'T2OUT', 'R2IN', 'R2OUT', 'T2IN', 'T1IN', 'R1OUT', 'R1IN', 'T1OUT', 'GND', 'VCC'];
const P_ISO2 = ['VCC1', 'INA', 'INB', 'GND1', 'GND2', 'OUTB', 'OUTA', 'VCC2'];
const P_ISO4 = ['VCC1', 'GND1', 'INA', 'INB', 'INC', 'IND', 'EN2', 'GND2', 'OUTD', 'OUTC', 'OUTB', 'OUTA', 'VCC2'];
const P_ISOI2C = ['VCC1', 'SDA1', 'SCL1', 'GND1', 'GND2', 'SCL2', 'SDA2', 'VCC2'];
/** iface.rs pin_names */
function pinNames(kind: string, variant: string | undefined): string[] | null {
  switch (kind) {
    case 'lvlshift': return variant === '1t45' ? P_1T45 : variant === '2t45' ? P_2T45 : variant === 'txs8' ? P_TXS8 : P_TXS2;
    case 'rs485': return P_485;
    case 'rs232': return P_232;
    case 'isolator': return variant === '4ch' ? P_ISO4 : variant === 'i2c' ? P_ISOI2C : P_ISO2;
    default: return null;
  }
}
/** the TIA-485 test load the RS-485 vod is stated into */
const RS485_LOAD = 54;

/** iface.rs Out: one driven output (common.rs Drive between o and its supply nodes h and l) with a level and an enable edge */
class Out {
  lvl: Edge; en: Edge;
  constructor(public o: number, public h: number, public l: number, public pin: number, public r: number, transition: number) { this.lvl = new Edge(0, transition); this.en = new Edge(0, transition); }
  gw(now: number): [number, number] { return [this.en.value(now) / this.r + 1e-12, this.lvl.value(now)]; }
  set(now: number, level: boolean, enable: boolean, dc: boolean, delay: number): boolean {
    const levelTarget = level ? 1 : 0, enableTarget = enable ? 1 : 0;
    if (this.lvl.target === levelTarget && this.en.target === enableTarget) return false;
    if (dc) { this.lvl = new Edge(levelTarget, this.lvl.tr); this.en = new Edge(enableTarget, this.en.tr); }
    else { this.lvl.goDelayed(now, delay, levelTarget); this.en.goDelayed(now, delay, enableTarget); }
    return true;
  }
  bp(now: number) { return Math.min(this.lvl.nextBreakpoint(now), this.en.nextBreakpoint(now)); }
  /** Drive::load: the matrix part (stampA) and the offset (stampZ) */
  stampA(ctx: Ctx, conductance: number, highFrac: number) { driveA(ctx, this.o, this.h, this.l, conductance, highFrac); }
  stampZ(ctx: Ctx, conductance: number, highFrac: number, offset: number) { driveZ(ctx, this.o, this.h, this.l, conductance, highFrac, offset); }
  currents(ctx: Ctx, conductance: number, highFrac: number, offset: number) { return driveI(ctx, this.o, this.h, this.l, conductance, highFrac, offset); }
}

/** iface.rs supply_load: icc tanh(V / 0.2) between a and b, stamped at the iterate */
function supplyStamp(ctx: Ctx, nodeA: number, nodeB: number, supplyCurrent: number) {
  const diffV = nv(ctx, nodeA) - nv(ctx, nodeB), tanhV = Math.tanh(diffV / 0.2), conductance = supplyCurrent * (1 - tanhV * tanhV) / 0.2;
  stG(ctx, nodeA, nodeB, conductance); stI(ctx, nodeA, nodeB, supplyCurrent * tanhV - conductance * diffV);
}
const supplyI = (ctx: Ctx, nodeA: number, nodeB: number, supplyCurrent: number) => supplyCurrent * Math.tanh((nv(ctx, nodeA) - nv(ctx, nodeB)) / 0.2);

/** the variant / pin-count check every type here shares: an unknown variant is the Rust build's E_PARAM (an error), a pin
 *  count the type does not have is left open (E_MODEL) */
function checkBuild(dev: Dev, allowed: string[] | null): boolean {
  const part = dev.part, variant = part.variant;
  dev.loadDiags = [];
  if (allowed && variant !== undefined && !allowed.includes(variant)) {
    dev.loadDiags = [{ code: 'E_PARAM', message: `${dev.id} (${part.type}) variant ${variant} is unknown. Allowed values: ${allowed.join(', ')}.`, fix: `Set ${dev.id} variant to one of ${allowed.join(', ')}.` }];
    dev.open = true; return false;
  }
  if (dev.n.length !== pinNames(part.type, variant)!.length) {
    dev.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for ${part.type} with ${dev.n.length} pins (${dev.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
    dev.open = true; return false;
  }
  dev.open = false;
  return true;
}

/** the parts here: the outputs' edges move with time, the supplies and pass FETs are nonlinear, the Rust device interface */
abstract class Iface extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; perStep = true; rust = true;
  ok = true; bits = 0; tAcc = 0;
  abstract outs(): Out[];
  abstract read(ctx: Ctx): number;
  abstract apply(now: number, bits: number, dc: boolean): boolean;
  abstract pins(ctx: Ctx): void;
  event(ctx: Ctx) { return this.ok && !ctx.dc && this.read(ctx) !== this.bits; }
  accept(ctx: Ctx) {
    if (!this.ok) return;
    this.tAcc = ctx.t;
    const bitsNow = this.read(ctx);
    if (bitsNow !== this.bits || ctx.dc) { this.bits = bitsNow; if (this.apply(ctx.t, bitsNow, !!ctx.dc)) this.changed = true; }
    this.pins(ctx);
  }
  nextBreakpoint(now: number) { let best = Infinity; if (this.ok) for (const out of this.outs()) best = Math.min(best, out.bp(now)); return best; }
  /** the discrete state, for the DC rounds' cycle check (JsEngine operatingPoint compares save()) */
  save(): any { return this.ok ? [this.bits, ...this.outs().flatMap(out => [out.lvl.target, out.en.target])] : null; }
  /** iface.rs keeps no state over an edit (no save / restore): it starts again from its build */
  restore(_s: any) {}
}

// --------------------------------------------------------------- lvlshift
class LvlShift extends Iface {
  ch: [number, number][] = []; vcca = 0; vccb = 0; gnd = 0; ctl = 0; txs = false;
  os: Out[] = []; rpu = 10e3; tpd = 5e-9; enPass = new Edge(1, 2e-9);
  lv: number[] = []; wv: number[] = [];
  /** the pass FETs' node lists [A, B, VCCA, en] */
  pass: number[][] = [];
  outs() { return this.txs ? [] : this.os; }
  setup() {
    this.ok = checkBuild(this, LS_VARIANTS);
    if (!this.ok) return;
    const variant = this.part.variant ?? 'txs2', names = pinNames('lvlshift', variant)!, idx = (pinName: string) => names.indexOf(pinName), pins = this.n;
    const channelCount = variant === '1t45' ? 1 : variant === '2t45' || variant === 'txs2' ? 2 : 8;
    this.ch = channelCount === 1 ? [[idx('A'), idx('B')]] : Array.from({ length: channelCount }, (_, channel) => [idx(`A${channel + 1}`), idx(`B${channel + 1}`)] as [number, number]);
    this.txs = variant.startsWith('txs');
    [this.vcca, this.vccb, this.gnd] = [idx('VCCA'), idx('VCCB'), idx('GND')];
    this.ctl = this.txs ? idx('OE') : idx('DIR');
    this.os = [];
    if (!this.txs) for (const [aPin, bPin] of this.ch) { this.os.push(new Out(pins[aPin], pins[this.vcca], pins[this.gnd], aPin, 15, 2e-9), new Out(pins[bPin], pins[this.vccb], pins[this.gnd], bPin, 15, 2e-9)); }
    this.nInternal = this.txs ? 1 : 0;
    this.rpu = num(this.part, 'r_pu', 10e3); this.tpd = num(this.part, 'tpd', 5e-9);
    this.bits = 0; this.tAcc = 0; this.enPass = new Edge(1, 2e-9);
  }
  v(ctx: Ctx, pin: number) { return nv(ctx, this.n[pin]) - nv(ctx, this.n[this.gnd]); }
  /** bits: 0 = DIR / OE, then per channel the A level (2k + 1) and the B level (2k + 2) */
  read(ctx: Ctx) {
    const thresholdA = FAM.vth('lvc', Math.max(this.v(ctx, this.vcca), 0)), thresholdB = FAM.vth('lvc', Math.max(this.v(ctx, this.vccb), 0));
    let bits = 0;
    if (this.v(ctx, this.ctl) > thresholdA) bits |= 1;
    this.ch.forEach(([aPin, bPin], channel) => { if (this.v(ctx, aPin) > thresholdA) bits |= 1 << (2 * channel + 1); if (this.v(ctx, bPin) > thresholdB) bits |= 1 << (2 * channel + 2); });
    return bits;
  }
  apply(now: number, bits: number, dc: boolean) {
    const dirHigh = (bits & 1) === 1;
    if (this.txs) {
      const level = dirHigh ? 1 : 0;
      if (this.enPass.target === level) return false;
      if (dc) this.enPass = new Edge(level, 2e-9); else this.enPass.go(now, level);
      return true;
    }
    let changed = false;
    // DIR high: A -> B
    for (let channel = 0; channel < this.ch.length; channel++) {
      const aHigh = ((bits >> (2 * channel + 1)) & 1) === 1, bHigh = ((bits >> (2 * channel + 2)) & 1) === 1;
      if (this.os[2 * channel + 1].set(now, aHigh, dirHigh, dc, this.tpd)) changed = true;
      if (this.os[2 * channel].set(now, bHigh, !dirHigh, dc, this.tpd)) changed = true;
    }
    return changed;
  }
  nodes() {
    const pins = this.n, enable = this.internal[0];
    if (this.pass.length !== this.ch.length) this.pass = this.ch.map(([aPin, bPin]) => [pins[aPin], pins[bPin], pins[this.vcca], enable]);
    return this.pass;
  }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    for (const out of this.os) { const [conductance, highFrac] = out.gw(ctx.t); out.stampA(ctx, conductance, highFrac); }
    if (this.txs) {
      const pins = this.n, pullUpConductance = 1 / this.rpu;
      for (const [aPin, bPin] of this.ch) { stG(ctx, pins[aPin], pins[this.vcca], pullUpConductance); stG(ctx, pins[bPin], pins[this.vccb], pullUpConductance); }
      // the enable node holds the OE level (0..1) as a voltage: 1 S to ground with the source e
      stG(ctx, this.internal[0], 0, 1);
    }
  }
  stampZ(ctx: Ctx) {
    if (!this.ok || !this.txs) return;
    stI(ctx, this.internal[0], 0, -this.enPass.value(ctx.t));
  }
  stampNL(ctx: Ctx) {
    if (!this.ok) return;
    const pins = this.n;
    supplyStamp(ctx, pins[this.vcca], pins[this.gnd], 1e-6);
    supplyStamp(ctx, pins[this.vccb], pins[this.gnd], 1e-6);
    if (this.txs) for (const nodes of this.nodes()) { [this.lv, this.wv] = fdIter(ctx, nodes, this.lv, this.wv); fdStamp(ctx, nodes, this.wv, txsPass); }
  }
  nextBreakpoint(now: number) { return this.ok ? Math.min(super.nextBreakpoint(now), this.enPass.nextBreakpoint(now)) : Infinity; }
  pins(ctx: Ctx) {
    const currents = this.n.map(() => 0), pins = this.n, now = this.tAcc;
    const supplyA = supplyI(ctx, pins[this.vcca], pins[this.gnd], 1e-6), supplyB = supplyI(ctx, pins[this.vccb], pins[this.gnd], 1e-6);
    currents[this.vcca] += supplyA; currents[this.vccb] += supplyB; currents[this.gnd] -= supplyA + supplyB;
    for (const out of this.os) {
      const [conductance, highFrac] = out.gw(now), [sink, highSide, lowSide] = out.currents(ctx, conductance, highFrac, 0);
      currents[out.pin] += sink;
      currents[out.h === pins[this.vcca] ? this.vcca : this.vccb] += highSide;
      currents[this.gnd] += lowSide;
    }
    if (this.txs) {
      const pullUpConductance = 1 / this.rpu, enable = this.enPass.value(now), passCurrents = [0, 0];
      for (const [aPin, bPin] of this.ch) {
        for (const [nodeP, nodeQ] of [[aPin, this.vcca], [bPin, this.vccb]]) { const current = (nv(ctx, pins[nodeP]) - nv(ctx, pins[nodeQ])) * pullUpConductance; currents[nodeP] += current; currents[nodeQ] -= current; }
        txsPass([nv(ctx, pins[aPin]), nv(ctx, pins[bPin]), nv(ctx, pins[this.vcca]), enable], passCurrents);
        currents[aPin] += passCurrents[0]; currents[bPin] += passCurrents[1];
      }
    }
    this.pinI = currents;
  }
  save(): any { const saved = super.save(); return saved ? [...saved, this.enPass.target] : null; }
  extra() { return this.ok ? { dir_or_oe: this.bits & 1 } : null; }
}
/** txs_pass: the TXS pass FET, i(A -> B) = g (va - vb), g = en / 20 sigmoid((vcca - 0.6 - smin(va, vb)) / 0.05) + 1 nS */
function txsPass(nodeVoltages: ArrayLike<number>, currents: { [k: number]: number }) {
  const va = nodeVoltages[0], vb = nodeVoltages[1], vcc = nodeVoltages[2], enable = nodeVoltages[3];
  const minV = smin2(va, vb, 0.02);
  const conductance = Math.min(Math.max(enable, 0), 1) * (1 / 20) * sigmoid((vcc - 0.6 - minV) / 0.05) + 1e-9;
  const current = conductance * (va - vb);
  currents[0] = current; currents[1] = -current;
}

// ------------------------------------------------------------------ rs485
class Rs485 extends Iface {
  a!: Out; b!: Out; ro!: Out; vod = 2; vth = 0.2; rin = 12e3; tpd = 50e-9; failsafe = false;
  outs() { return [this.a, this.b, this.ro]; }
  setup() {
    this.ok = checkBuild(this, null);
    if (!this.ok) return;
    const pins = this.n, part = this.part, outputR = num(part, 'rout', 25);
    this.a = new Out(pins[5], pins[7], pins[4], 5, outputR, 5e-9); this.b = new Out(pins[6], pins[7], pins[4], 6, outputR, 5e-9); this.ro = new Out(pins[0], pins[7], pins[4], 0, 50, 5e-9);
    // vod is the differential output into the 54 ohm the standard loads it with (TIA-485): the source behind the two rout is
    // that much higher
    this.vod = num(part, 'vod', 2) * (RS485_LOAD + 2 * outputR) / RS485_LOAD;
    this.vth = num(part, 'vth', 0.2); this.rin = num(part, 'rin', 12e3); this.tpd = num(part, 'tpd', 50e-9); this.failsafe = num(part, 'failsafe', 0) >= 0.5;
    this.bits = 0; this.tAcc = 0;
  }
  /** bits: 0 DI, 1 DE, 2 nRE, 3 receiver (A - B > vth) */
  read(ctx: Ctx) {
    const pins = this.n, ground = nv(ctx, pins[4]), threshold = 0.5 * (nv(ctx, pins[7]) - ground);
    let bits = 0;
    [3, 2, 1].forEach((pin, index) => { if (nv(ctx, pins[pin]) - ground > threshold) bits |= 1 << index; });
    const diff = nv(ctx, pins[5]) - nv(ctx, pins[6]), wasHigh = ((this.bits >> 3) & 1) === 1;
    const thresholdRx = (this.failsafe ? -0.1 : 0) + this.vth * (wasHigh ? -0.5 : 0.5);
    if (diff > thresholdRx) bits |= 8;
    return bits;
  }
  /** a line's source offset around VCC / 2: A = mid + vod / 2 while DI is high */
  off(now: number, sign: number) { return sign * (this.a.lvl.value(now) - 0.5) * this.vod; }
  apply(now: number, bits: number, dc: boolean) {
    const di = (bits & 1) === 1, de = (bits & 2) === 2, nre = (bits & 4) === 4, rx = (bits & 8) === 8;
    let changed = this.a.set(now, di, de, dc, this.tpd);
    if (this.b.set(now, di, de, dc, this.tpd)) changed = true;
    if (this.ro.set(now, rx, !nre, dc, this.tpd)) changed = true;
    return changed;
  }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    const now = ctx.t, conductanceA = this.a.en.value(now) / this.a.r + 1e-12, pins = this.n;
    this.a.stampA(ctx, conductanceA, 0.5); this.b.stampA(ctx, conductanceA, 0.5);
    const [conductance, highFrac] = this.ro.gw(now); this.ro.stampA(ctx, conductance, highFrac);
    for (const [nodeP, nodeQ] of [[5, 7], [5, 4], [6, 7], [6, 4]]) stG(ctx, pins[nodeP], pins[nodeQ], 0.5 / this.rin);
  }
  stampZ(ctx: Ctx) {
    if (!this.ok) return;
    const now = ctx.t, conductanceA = this.a.en.value(now) / this.a.r + 1e-12;
    this.a.stampZ(ctx, conductanceA, 0.5, this.off(now, 1)); this.b.stampZ(ctx, conductanceA, 0.5, this.off(now, -1));
  }
  stampNL(ctx: Ctx) { if (this.ok) supplyStamp(ctx, this.n[7], this.n[4], 0.3e-3); }
  pins(ctx: Ctx) {
    const currents = this.n.map(() => 0), now = this.tAcc, pins = this.n, conductanceA = this.a.en.value(now) / this.a.r + 1e-12;
    for (const [out, sign] of [[this.a, 1], [this.b, -1]] as [Out, number][]) { const [sink, highSide, lowSide] = out.currents(ctx, conductanceA, 0.5, this.off(now, sign)); currents[out.pin] += sink; currents[7] += highSide; currents[4] += lowSide; }
    const [conductance, highFrac] = this.ro.gw(now), [sink, highSide, lowSide] = this.ro.currents(ctx, conductance, highFrac, 0);
    currents[0] += sink; currents[7] += highSide; currents[4] += lowSide;
    for (const [nodeP, nodeQ] of [[5, 7], [5, 4], [6, 7], [6, 4]]) { const biasCurrent = (nv(ctx, pins[nodeP]) - nv(ctx, pins[nodeQ])) * 0.5 / this.rin; currents[nodeP] += biasCurrent; currents[nodeQ] -= biasCurrent; }
    const supplyCurrent = supplyI(ctx, pins[7], pins[4], 0.3e-3);
    currents[7] += supplyCurrent; currents[4] -= supplyCurrent;
    this.pinI = currents;
    this.vab = nv(ctx, pins[5]) - nv(ctx, pins[6]);
  }
  vab = 0;
  extra() { return this.ok ? { vab: this.vab, ro: (this.bits >> 3) & 1 } : null; }
}

// ------------------------------------------------------------------ rs232
const T1IN = 10, T2IN = 9, T1OUT = 13, T2OUT = 6, R1IN = 12, R2IN = 7, R1OUT = 11, R2OUT = 8, VP = 1, VM = 5, G232 = 14, VCC232 = 15;
class Rs232 extends Iface {
  vp!: Out; vm!: Out; tx: Out[] = []; rx: Out[] = []; vPump = 0; rinv = 5e3; vth = 1.3;
  outs() { return [...this.tx, ...this.rx]; }
  setup() {
    this.ok = checkBuild(this, RS232_VARIANTS);
    if (!this.ok) return;
    const pins = this.n, part = this.part, pumpR = num(part, 'rout_pump', 200);
    this.vp = new Out(pins[VP], pins[VCC232], pins[G232], VP, pumpR, 1e-6); this.vm = new Out(pins[VM], pins[VCC232], pins[G232], VM, pumpR, 1e-6);
    this.tx = [new Out(pins[T1OUT], pins[VP], pins[VM], T1OUT, 300, 1e-6), new Out(pins[T2OUT], pins[VP], pins[VM], T2OUT, 300, 1e-6)];
    this.rx = [new Out(pins[R1OUT], pins[VCC232], pins[G232], R1OUT, 50, 10e-9), new Out(pins[R2OUT], pins[VCC232], pins[G232], R2OUT, 50, 10e-9)];
    this.vPump = num(part, 'v_pump', 0); this.rinv = num(part, 'rin', 5e3); this.vth = num(part, 'vth', 1.3);
    this.bits = 0; this.tAcc = 0;
  }
  /** bits: 0 T1IN, 1 T2IN, 2 R1IN high, 3 R2IN high */
  read(ctx: Ctx) {
    const pins = this.n, ground = nv(ctx, pins[G232]);
    let bits = 0;
    if (nv(ctx, pins[T1IN]) - ground > 1.4) bits |= 1;
    if (nv(ctx, pins[T2IN]) - ground > 1.4) bits |= 2;
    [R1IN, R2IN].forEach((pin, index) => {
      const wasHigh = ((this.bits >> (2 + index)) & 1) === 1, threshold = this.vth + (wasHigh ? -0.25 : 0.25);
      if (nv(ctx, pins[pin]) - ground > threshold) bits |= 4 << index;
    });
    return bits;
  }
  /** the pump (w, offset): V+ = 2 VCC - 1 (or v_pump), V- = -(V+) */
  pump(positiveRail: boolean): [number, number] {
    if (this.vPump > 0) return [0, positiveRail ? this.vPump : -this.vPump];
    return positiveRail ? [2, -1] : [-2, 1];
  }
  /** a driver: high (V+ - 1) when the level is 1, low (V- + 1) when 0 */
  txWc(out: Out, now: number): [number, number] { const level = out.lvl.value(now); return [level, 1 - 2 * level]; }
  apply(now: number, bits: number, dc: boolean) {
    // drivers and receivers invert
    let changed = this.tx[0].set(now, (bits & 1) === 0, true, dc, 0);
    if (this.tx[1].set(now, (bits & 2) === 0, true, dc, 0)) changed = true;
    if (this.rx[0].set(now, (bits & 4) === 0, true, dc, 100e-9)) changed = true;
    if (this.rx[1].set(now, (bits & 8) === 0, true, dc, 100e-9)) changed = true;
    return changed;
  }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    const now = ctx.t, pins = this.n;
    this.vp.stampA(ctx, 1 / this.vp.r, this.pump(true)[0]); this.vm.stampA(ctx, 1 / this.vm.r, this.pump(false)[0]);
    for (const out of this.tx) out.stampA(ctx, 1 / out.r, this.txWc(out, now)[0]);
    for (const out of this.rx) { const [conductance, highFrac] = out.gw(now); out.stampA(ctx, conductance, highFrac); }
    stG(ctx, pins[R1IN], pins[G232], 1 / this.rinv); stG(ctx, pins[R2IN], pins[G232], 1 / this.rinv);
  }
  stampZ(ctx: Ctx) {
    if (!this.ok) return;
    const now = ctx.t;
    for (const [out, positiveRail] of [[this.vp, true], [this.vm, false]] as [Out, boolean][]) { const [highFrac, offset] = this.pump(positiveRail); out.stampZ(ctx, 1 / out.r, highFrac, offset); }
    for (const out of this.tx) { const [highFrac, offset] = this.txWc(out, now); out.stampZ(ctx, 1 / out.r, highFrac, offset); }
  }
  stampNL(ctx: Ctx) { if (this.ok) supplyStamp(ctx, this.n[VCC232], this.n[G232], 4e-3); }
  pins(ctx: Ctx) {
    const currents = this.n.map(() => 0), now = this.tAcc, pins = this.n;
    for (const [out, positiveRail] of [[this.vp, true], [this.vm, false]] as [Out, boolean][]) { const [highFrac, offset] = this.pump(positiveRail), [sink, highSide, lowSide] = out.currents(ctx, 1 / out.r, highFrac, offset); currents[out.pin] += sink; currents[VCC232] += highSide; currents[G232] += lowSide; }
    for (const out of this.tx) { const [highFrac, offset] = this.txWc(out, now), [sink, highSide, lowSide] = out.currents(ctx, 1 / out.r, highFrac, offset); currents[out.pin] += sink; currents[VP] += highSide; currents[VM] += lowSide; }
    for (const out of this.rx) { const [conductance, highFrac] = out.gw(now), [sink, highSide, lowSide] = out.currents(ctx, conductance, highFrac, 0); currents[out.pin] += sink; currents[VCC232] += highSide; currents[G232] += lowSide; }
    for (const pin of [R1IN, R2IN]) { const current = (nv(ctx, pins[pin]) - nv(ctx, pins[G232])) / this.rinv; currents[pin] += current; currents[G232] -= current; }
    const supplyCurrent = supplyI(ctx, pins[VCC232], pins[G232], 4e-3);
    currents[VCC232] += supplyCurrent; currents[G232] -= supplyCurrent;
    this.pinI = currents;
    this.vpl = nv(ctx, pins[VP]) - nv(ctx, pins[G232]); this.vmi = nv(ctx, pins[VM]) - nv(ctx, pins[G232]);
  }
  vpl = 0; vmi = 0;
  extra(): Record<string, number> | null { return this.ok ? { 'v+': this.vpl, 'v-': this.vmi } : null; }
}

// --------------------------------------------------------------- isolator
class Isolator extends Iface {
  chans: [number, number][] = []; os: Out[] = []; side1: boolean[] = []; names: string[] = [];
  vcc1 = 0; gnd1 = 0; vcc2 = 0; gnd2 = 0; en2 = -1; i2c = false; icc = 1.5e-3; tpd = 10e-9;
  outs() { return this.os; }
  setup() {
    this.ok = checkBuild(this, ISO_VARIANTS);
    if (!this.ok) return;
    const variant = this.part.variant ?? '2ch', names = this.names = pinNames('isolator', variant)!, idx = (pinName: string) => names.indexOf(pinName), pins = this.n;
    [this.vcc1, this.gnd1, this.vcc2, this.gnd2] = [idx('VCC1'), idx('GND1'), idx('VCC2'), idx('GND2')];
    this.i2c = variant === 'i2c';
    this.chans = variant === '4ch' ? ['A', 'B', 'C', 'D'].map(name => [idx(`IN${name}`), idx(`OUT${name}`)] as [number, number])
      : variant === 'i2c' ? [[idx('SDA1'), idx('SDA2')], [idx('SCL1'), idx('SCL2')], [idx('SDA2'), idx('SDA1')], [idx('SCL2'), idx('SCL1')]]
        : [[idx('INA'), idx('OUTA')], [idx('INB'), idx('OUTB')]];
    this.side1 = this.chans.map(([, outPin]) => names[outPin].endsWith('1'));
    this.os = this.chans.map(([, outPin], channel) => {
      const s1 = this.side1[channel], h = s1 ? pins[this.vcc1] : pins[this.vcc2], l = s1 ? pins[this.gnd1] : pins[this.gnd2];
      // I2C side 1 sinks through 200 ohm so a hard external low wins
      const r = this.i2c && s1 ? 200 : this.i2c ? 10 : 50;
      return new Out(pins[outPin], h, l, outPin, r, 2e-9);
    });
    this.en2 = variant === '4ch' ? idx('EN2') : -1;
    this.icc = num(this.part, 'icc', 1.5e-3); this.tpd = num(this.part, 'tpd', 10e-9);
    this.bits = 0; this.tAcc = 0;
  }
  sideV(ctx: Ctx, pin: number): [number, number] {
    const s1 = this.names[pin].endsWith('1') || this.names[pin].startsWith('IN');
    const [supplyPin, groundPin] = s1 ? [this.vcc1, this.gnd1] : [this.vcc2, this.gnd2];
    return [nv(ctx, this.n[pin]) - nv(ctx, this.n[groundPin]), nv(ctx, this.n[supplyPin]) - nv(ctx, this.n[groundPin])];
  }
  read(ctx: Ctx) {
    let bits = 0;
    this.chans.forEach(([inputPin], channel) => {
      const [level, vcc] = this.sideV(ctx, inputPin);
      // I2C side 1 low threshold sits below the 0.65 V offset the isolator drives (no latch-up)
      const threshold = this.i2c && channel >= 2 ? 0.3 * vcc : this.i2c ? 0.45 : 0.5 * vcc;
      if (level > threshold) bits |= 1 << channel;
    });
    if (this.en2 >= 0) { const [level, vcc] = this.sideV(ctx, this.en2); if (level > 0.5 * vcc) bits |= 1 << 8; }
    return bits;
  }
  /** the I2C side-1 output pulls to 0.65 V (low-level offset), side 2 to 0 V */
  ofs(channel: number) { return this.i2c && channel >= 2 ? 0.65 : 0; }
  apply(now: number, bits: number, dc: boolean) {
    const enabled = this.en2 < 0 || ((bits >> 8) & 1) === 1;
    let changed = false;
    this.os.forEach((out, channel) => {
      const levelHigh = ((bits >> channel) & 1) === 1;
      // I2C: drive low when the opposite side is low
      if (this.i2c ? out.set(now, false, !levelHigh, dc, this.tpd) : out.set(now, levelHigh, enabled, dc, this.tpd)) changed = true;
    });
    return changed;
  }
  /** open drain on I2C: only the low side (w = 0), enabled while the other side is low */
  gwo(out: Out, channel: number, now: number): [number, number, number] { const [conductance, highFrac] = out.gw(now); return this.i2c ? [conductance, 0, this.ofs(channel)] : [conductance, highFrac, 0]; }
  stampA(ctx: Ctx) { if (this.ok) this.os.forEach((out, channel) => { const [conductance, highFrac] = this.gwo(out, channel, ctx.t); out.stampA(ctx, conductance, highFrac); }); }
  stampZ(ctx: Ctx) { if (this.ok && this.i2c) this.os.forEach((out, channel) => { const [conductance, highFrac, offset] = this.gwo(out, channel, ctx.t); out.stampZ(ctx, conductance, highFrac, offset); }); }
  stampNL(ctx: Ctx) {
    if (!this.ok) return;
    const pins = this.n;
    supplyStamp(ctx, pins[this.vcc1], pins[this.gnd1], this.icc);
    supplyStamp(ctx, pins[this.vcc2], pins[this.gnd2], this.icc);
  }
  pins(ctx: Ctx) {
    const currents = this.n.map(() => 0), now = this.tAcc, pins = this.n;
    this.os.forEach((out, channel) => {
      const [conductance, highFrac, offset] = this.gwo(out, channel, now), [sink, highSide, lowSide] = out.currents(ctx, conductance, highFrac, offset);
      currents[out.pin] += sink;
      const [supplyPin, groundPin] = this.side1[channel] ? [this.vcc1, this.gnd1] : [this.vcc2, this.gnd2];
      currents[supplyPin] += highSide; currents[groundPin] += lowSide;
    });
    const supply1 = supplyI(ctx, pins[this.vcc1], pins[this.gnd1], this.icc), supply2 = supplyI(ctx, pins[this.vcc2], pins[this.gnd2], this.icc);
    currents[this.vcc1] += supply1; currents[this.gnd1] -= supply1; currents[this.vcc2] += supply2; currents[this.gnd2] -= supply2;
    this.pinI = currents;
  }
  extra() { return this.ok ? { in: this.bits & 0xff } : null; }
}

export const DEVICES: Record<string, DevCtor> = { lvlshift: LvlShift, rs485: Rs485, rs232: Rs232, isolator: Isolator };
export const DISCRETE = ['lvlshift', 'rs485', 'rs232', 'isolator'];
/** iface.rs dc_info: an isolator's two sides apart, an RS-232's charge-pump capacitor pins on no path, else every pin */
export function dcGroups(part: BscPart): number[][] | null {
  if (!(part.type in DEVICES)) return null;
  const names = pinNames(part.type, part.variant)!, pinCount = Math.min(part.pins.length, names.length);
  const all = Array.from({ length: pinCount }, (_, pinIndex) => pinIndex);
  if (part.type === 'isolator') { const side = (pinIndex: number) => names[pinIndex].endsWith('1') || names[pinIndex].startsWith('IN'); return [all.filter(side), all.filter(pinIndex => !side(pinIndex))]; }
  if (part.type === 'rs232') return [all.filter(pinIndex => !names[pinIndex].startsWith('C'))];
  return [all];
}
