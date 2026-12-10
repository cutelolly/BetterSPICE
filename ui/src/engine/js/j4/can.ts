// can: the CAN transceiver, crates/bs-engine/src/devices/ext/iface.rs Can line for line (variants 5v: TXD GND VCC RXD VREF
// CANL CANH S, 3v3: D GND VCC R VREF CANL CANH RS, the same roles). Every output is a common.rs Drive from the part's own
// VCC and GND. TXD and S are read against half the supply, the bus against vth (CANH - CANL), each change located as an
// event. TXD low with S low makes the bus dominant: both lines move over 20 ns, tpd after the input, from 1 / rin to
// 1 / 25 ohm with their source going to VCC / 2 +- v_dom' / 2, where v_dom' = v_dom (60 + 2 x 25) / 60 so that CANH - CANL
// is v_dom into the 60 ohm of a terminated bus. RXD follows the bus (low while dominant) through 50 ohm with a 5 ns edge,
// VREF is VCC / 2 behind 10 kOhm, the supply draws 5 mA tanh(V / 0.2).
import type { BscPart } from '../../types';
import { Dev, Edge, nv, at, row, stG, stI, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num } from '../j1/common';

const VARIANTS = ['5v', '3v3'];
/** iface.rs: the driver resistance of each line and the bus load v_dom is stated into */
const CAN_ROUT = 25, CAN_LOAD = 60;

/** common.rs Drive::load with an offset: i = g (vo - w vh - (1 - w) vl - c) into o, -w i into h, -(1 - w) i into l.
 *  `lin` stamps the matrix, `rhs` the constant part. */
export function driveA(ctx: Ctx, oNode: number, hNode: number, lNode: number, conductance: number, weight: number) {
  const currentCoeffs = [conductance, -conductance * weight, -conductance * (1 - weight)], weightCoeffs = [1, -weight, -(1 - weight)], nodeList = [oNode, hNode, lNode];
  for (let rowIndex = 0; rowIndex < 3; rowIndex++) for (let colIndex = 0; colIndex < 3; colIndex++) at(ctx, row(nodeList[rowIndex]), row(nodeList[colIndex]), weightCoeffs[rowIndex] * currentCoeffs[colIndex]);
}
export function driveZ(ctx: Ctx, oNode: number, hNode: number, lNode: number, conductance: number, weight: number, offset: number) {
  if (offset === 0) return;
  const currentOffset = -conductance * offset;
  if (oNode > 0) ctx.z[oNode - 1] -= currentOffset;
  if (hNode > 0) ctx.z[hNode - 1] += weight * currentOffset;
  if (lNode > 0) ctx.z[lNode - 1] += (1 - weight) * currentOffset;
}
/** common.rs Drive::currents: (into o, into h, into l) */
export function driveI(ctx: Ctx, oNode: number, hNode: number, lNode: number, conductance: number, weight: number, offset: number): [number, number, number] {
  const current = conductance * (nv(ctx, oNode) - weight * nv(ctx, hNode) - (1 - weight) * nv(ctx, lNode) - offset);
  return [current, -weight * current, -(1 - weight) * current];
}

/** iface.rs Out: one driven output, a level and an enable edge */
class Out {
  lvl: Edge; en: Edge;
  constructor(public o: number, public h: number, public l: number, public pin: number, public r: number, tr: number) { this.lvl = new Edge(0, tr); this.en = new Edge(0, tr); }
  gw(time: number): [number, number] { return [this.en.value(time) / this.r + 1e-12, this.lvl.value(time)]; }
  set(time: number, level: boolean, enable: boolean, isDc: boolean, delay: number): boolean {
    const targetLevel = level ? 1 : 0, targetEnable = enable ? 1 : 0;
    if (this.lvl.target === targetLevel && this.en.target === targetEnable) return false;
    if (isDc) { this.lvl = new Edge(targetLevel, this.lvl.tr); this.en = new Edge(targetEnable, this.en.tr); }
    else { this.lvl.goDelayed(time, delay, targetLevel); this.en.goDelayed(time, delay, targetEnable); }
    return true;
  }
  bp(time: number) { return Math.min(this.lvl.nextBreakpoint(time), this.en.nextBreakpoint(time)); }
}

class Can extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; perStep = true; rust = true;
  ok = true;
  h!: Out; l!: Out; rx!: Out; vref!: Out;
  vDom = 2; rin = 25e3; vth = 0.7; tpd = 100e-9; bits = 0; tAcc = 0;
  setup() {
    const part = this.part, variant = part.variant;
    this.ok = (variant === undefined || VARIANTS.includes(variant)) && this.n.length === 8;
    if (!this.ok) {
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for can variant ${variant} with ${this.n.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      this.open = true;
      return;
    }
    const nodes = this.n;
    this.h = new Out(nodes[6], nodes[2], nodes[1], 6, CAN_ROUT, 20e-9);
    this.l = new Out(nodes[5], nodes[2], nodes[1], 5, CAN_ROUT, 20e-9);
    this.rx = new Out(nodes[3], nodes[2], nodes[1], 3, 50, 5e-9);
    this.vref = new Out(nodes[4], nodes[2], nodes[1], 4, 10e3, 1e-9);
    this.rin = num(part, 'rin', 25e3);
    this.vDom = num(part, 'v_dom', 2) * (CAN_LOAD + 2 * CAN_ROUT) / CAN_LOAD;
    this.vth = num(part, 'vth', 0.7);
    this.tpd = num(part, 'tpd', 100e-9);
    this.bits = 0; this.tAcc = 0;
  }
  /** bits: 0 TXD, 1 S, 2 bus dominant (CANH - CANL > vth) */
  read(ctx: Ctx) {
    const nodes = this.n, gndVolt = nv(ctx, nodes[1]), halfSupply = 0.5 * (nv(ctx, nodes[2]) - gndVolt);
    let mask = 0;
    if (nv(ctx, nodes[0]) - gndVolt > halfSupply) mask |= 1;
    if (nv(ctx, nodes[7]) - gndVolt > halfSupply) mask |= 2;
    if (nv(ctx, nodes[6]) - nv(ctx, nodes[5]) > this.vth) mask |= 4;
    return mask;
  }
  /** a line's driver (g, offset): the dominant blend d moves g from 1 / rin to 1 / 25 and the offset to +-v_dom' / 2 */
  line(time: number, direction: number): [number, number] {
    const blend = this.h.en.value(time);
    return [(1 - blend) / this.rin + blend / CAN_ROUT, direction * blend * 0.5 * this.vDom];
  }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    const time = ctx.t;
    const [gHigh] = this.line(time, 1), [gLow] = this.line(time, -1);
    driveA(ctx, this.h.o, this.h.h, this.h.l, gHigh, 0.5);
    driveA(ctx, this.l.o, this.l.h, this.l.l, gLow, 0.5);
    const [conductance, weight] = this.rx.gw(time);
    driveA(ctx, this.rx.o, this.rx.h, this.rx.l, conductance, weight);
    driveA(ctx, this.vref.o, this.vref.h, this.vref.l, 1 / 10e3, 0.5);
  }
  stampZ(ctx: Ctx) {
    if (!this.ok) return;
    const time = ctx.t;
    const [gHigh, offsetHigh] = this.line(time, 1), [gLow, offsetLow] = this.line(time, -1);
    driveZ(ctx, this.h.o, this.h.h, this.h.l, gHigh, 0.5, offsetHigh);
    driveZ(ctx, this.l.o, this.l.h, this.l.l, gLow, 0.5, offsetLow);
  }
  stampNL(ctx: Ctx) {
    if (!this.ok) return;
    // iface.rs supply_load: 5 mA tanh(V / 0.2)
    const vccNode = this.n[2], gndNode = this.n[1], supplyVolt = nv(ctx, vccNode) - nv(ctx, gndNode), tanhV = Math.tanh(supplyVolt / 0.2), conductance = 5e-3 * (1 - tanhV * tanhV) / 0.2;
    stG(ctx, vccNode, gndNode, conductance); stI(ctx, vccNode, gndNode, 5e-3 * tanhV - conductance * supplyVolt);
  }
  event(ctx: Ctx) { return this.ok && !ctx.dc && this.read(ctx) !== this.bits; }
  accept(ctx: Ctx) {
    if (!this.ok) return;
    const time = ctx.t;
    this.tAcc = time;
    const mask = this.read(ctx);
    if (mask !== this.bits || ctx.dc) {
      this.bits = mask;
      const isDominant = (mask & 1) === 0 && (mask & 2) === 0;
      // the h "en" edge carries the dominant blend for both lines
      let isChanged = this.h.set(time, true, isDominant, !!ctx.dc, this.tpd);
      if (this.rx.set(time, (mask & 4) === 0, true, !!ctx.dc, this.tpd)) isChanged = true;
      if (isChanged) this.changed = true;
    }
    this.pins(ctx);
  }
  pins(ctx: Ctx) {
    const pinCurrents = this.n.map(() => 0), time = this.tAcc;
    for (const [driver, direction] of [[this.h, 1], [this.l, -1]] as [Out, number][]) {
      const [conductance, offset] = this.line(time, direction), [outputCurrent, highCurrent, lowCurrent] = driveI(ctx, driver.o, driver.h, driver.l, conductance, 0.5, offset);
      pinCurrents[driver.pin] += outputCurrent; pinCurrents[2] += highCurrent; pinCurrents[1] += lowCurrent;
    }
    const [conductance, weight] = this.rx.gw(time);
    let [outputCurrent, highCurrent, lowCurrent] = driveI(ctx, this.rx.o, this.rx.h, this.rx.l, conductance, weight, 0);
    pinCurrents[3] += outputCurrent; pinCurrents[2] += highCurrent; pinCurrents[1] += lowCurrent;
    [outputCurrent, highCurrent, lowCurrent] = driveI(ctx, this.vref.o, this.vref.h, this.vref.l, 1 / 10e3, 0.5, 0);
    pinCurrents[4] += outputCurrent; pinCurrents[2] += highCurrent; pinCurrents[1] += lowCurrent;
    const supplyCurrent = 5e-3 * Math.tanh((nv(ctx, this.n[2]) - nv(ctx, this.n[1])) / 0.2);
    pinCurrents[2] += supplyCurrent; pinCurrents[1] -= supplyCurrent;
    this.pinI = pinCurrents;
    this.vdiff = nv(ctx, this.n[6]) - nv(ctx, this.n[5]);
  }
  vdiff = 0;
  /** the discrete state, for the DC rounds' cycle check (JsEngine operatingPoint compares save()) */
  save() { return this.ok ? [this.bits, this.h.en.target, this.rx.lvl.target] : null; }
  /** iface.rs Can keeps no state over an edit (no save / restore): it starts again from its build */
  restore(_s: any) {}
  nextBreakpoint(time: number) { return this.ok ? Math.min(this.h.bp(time), this.rx.bp(time)) : Infinity; }
  extra() { return this.ok ? { vdiff: this.vdiff, dominant: (this.bits >> 2) & 1 } : null; }
}

export const DEVICES: Record<string, DevCtor> = { can: Can };
export const DISCRETE = ['can'];
/** iface.rs dc_info: every pin in one group */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'can') return null;
  return [Array.from({ length: Math.min(part.pins.length, 8) }, (_, index) => index)];
}
