// amux: analog switches and multiplexers, crates/bs-engine/src/devices/ext/amux.rs line for line. The select, enable and
// control inputs are read against the family threshold relative to VSS with the VDD supply; a level change is located as
// an event, and at the accepted point the decoded channels move: those that open at once, those that close t_bbm later,
// each over tsw (log-linear in R, common.rs Contact). On resistance ron (ron_vdd / (VDD - VEE))^0.8 (1 + ron_flat u^2),
// u = 2 (V(common) - vmid) / (VDD - VEE). Each switch event injects qinj into the common pin over tsw; channel pins have
// cs and common pins cd to VSS; ESD diodes clamp every analog pin to VDD and VEE; VDD to VSS draws icc. Below the family's
// minimum supply every channel opens (W_SUPPLY).
import type { BscPart } from '../../types';
import { Dev, nv, stG, stI, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, family, FAM, Contact, CLed, Cap2, supplyWarn, type Family } from './common';

const VARIANTS = ['1x8', '1x4', '1x16', '2x4', '3x2', 'spst_quad', 'spst', 'spdt', 'dual_spdt'];
const PINS: Record<string, number> = { '1x4': 10, '1x8': 16, '1x16': 24, '2x4': 16, '3x2': 16, spst_quad: 14, spst: 5, spdt: 6, dual_spdt: 10 };

interface Layout { sections: [number, number[], number[]][]; en: number | null; vdd: number; vss: number; vee: number | null; onoff: boolean }
function layout(variant: string | undefined): Layout {
  const pinRange = (start: number, end: number) => Array.from({ length: end - start }, (_, index) => start + index);
  switch (variant) {
    case '1x4': return { sections: [[4, pinRange(0, 4), pinRange(5, 7)]], en: 7, vdd: 8, vss: 9, vee: null, onoff: false };
    case '1x16': return { sections: [[16, pinRange(0, 16), pinRange(17, 21)]], en: 21, vdd: 22, vss: 23, vee: null, onoff: false };
    case '2x4': return { sections: [[8, pinRange(0, 4), pinRange(10, 12)], [9, pinRange(4, 8), pinRange(10, 12)]], en: 12, vdd: 13, vss: 14, vee: 15, onoff: false };
    case '3x2': return { sections: [[6, [0, 1], [9]], [7, [2, 3], [10]], [8, [4, 5], [11]]], en: 12, vdd: 13, vss: 14, vee: 15, onoff: false };
    case 'spst_quad': return { sections: [0, 1, 2, 3].map(sectionIndex => [3 * sectionIndex, [3 * sectionIndex + 1], [3 * sectionIndex + 2]] as [number, number[], number[]]), en: null, vdd: 12, vss: 13, vee: null, onoff: true };
    case 'spst': return { sections: [[1, [0], [2]]], en: null, vdd: 3, vss: 4, vee: null, onoff: true };
    // spdt: IN low = COM-NC (channel 0), high = COM-NO (channel 1)
    case 'spdt': return { sections: [[2, [1, 0], [3]]], en: null, vdd: 4, vss: 5, vee: null, onoff: false };
    case 'dual_spdt': return { sections: [[2, [1, 0], [3]], [6, [5, 4], [7]]], en: null, vdd: 8, vss: 9, vee: null, onoff: false };
    default: return { sections: [[8, pinRange(0, 8), pinRange(9, 12)]], en: 12, vdd: 13, vss: 14, vee: 15, onoff: false };
  }
}

interface Section { com: number; sel: number[]; ch: Contact[]; chpin: number[]; cur: number | null; injT0: number }

class Amux extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; perStep = true; rust = true;
  ok = true; fam: Family = 'hc'; secs: Section[] = []; onoff = false; nc = false; en: number | null = null; enHigh = false;
  vdd = 0; vss = 0; vee = 0;
  ron = 100; roff = 1e9; ronVdd = 5; tsw = 1e-7; tBbm = 1e-8; qinj = 2e-12; icc = 1e-6; cs = 5e-12; cd = 25e-12;
  caps: [Cap2, number, number][] = []; clamps: [CLed, CLed, number][] = [];
  levels = 0; enOn = false; supOk = false; ronNow = 100; warned = false;
  diags: { code: string; message: string; fix: string; severity: 'warning' }[] = [];
  setup() {
    const part = this.part, variant = part.variant;
    this.ok = variant === undefined || VARIANTS.includes(variant);
    this.loadDiags = this.ok && this.n.length === PINS[variant ?? '1x8'] ? [] : [{ code: 'E_MODEL', message: `The JS live engine has no model for amux variant ${variant} with ${this.n.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
    if (this.loadDiags.length) { this.ok = false; this.open = true; return; }
    const pinout = layout(variant), pinNodes = this.n;
    this.ron = num(part, 'ron', 100); this.roff = num(part, 'roff', 1e9); this.tsw = num(part, 'tsw', 1e-7);
    const flatVariation = num(part, 'ron_flat', 0.3);
    this.secs = pinout.sections.map(([commonPin, channelPins, selectPins]) => ({ com: commonPin, sel: selectPins.slice(), chpin: channelPins.slice(), cur: null, injT0: -1,
      ch: channelPins.map(channelPin => { const contact = new Contact(pinNodes[commonPin], pinNodes[channelPin], this.ron, this.roff, this.tsw, false); contact.flat = flatVariation; return contact; }) }));
    this.vee = pinout.vee ?? pinout.vss;
    this.fam = family(part, 'hc'); this.onoff = pinout.onoff; this.nc = num(part, 'nc', 0) >= 0.5;
    this.en = pinout.en; this.enHigh = num(part, 'en_high', 0) >= 0.5; this.vdd = pinout.vdd; this.vss = pinout.vss;
    this.ronVdd = num(part, 'ron_vdd', 5); this.tBbm = num(part, 't_bbm', 1e-8); this.qinj = num(part, 'qinj', 2e-12);
    this.icc = num(part, 'icc', 1e-6); this.cs = num(part, 'cs', 5e-12); this.cd = num(part, 'cd', 25e-12);
    this.levels = 0; this.enOn = false; this.supOk = false; this.ronNow = this.ron; this.warned = false;
    // Amux::setup: the analog pins (each common pin, then its channel pins) get their capacitor to VSS and the clamps
    this.caps = []; this.clamps = [];
    const vssNode = pinNodes[this.vss], vddNode = pinNodes[this.vdd], veeNode = pinNodes[this.vee];
    for (const section of this.secs) {
      for (const [pinIndex, isCommon] of [[section.com, true], ...section.chpin.map(channelPin => [channelPin, false])] as [number, boolean][]) {
        const analogNode = pinNodes[pinIndex], capacitance = isCommon ? this.cd : this.cs;
        if (capacitance > 0) this.caps.push([new Cap2(analogNode, vssNode), capacitance, pinIndex]);
        this.clamps.push([new CLed(analogNode, vddNode, 1e-14, 1), new CLed(veeNode, analogNode, 1e-14, 1), pinIndex]);
      }
    }
  }
  pv(ctx: Ctx, pin: number) { return nv(ctx, this.n[pin]); }
  /** (input level bits, enabled, supply ok) at the solution */
  read(ctx: Ctx): [number, boolean, boolean] {
    const vssVoltage = this.pv(ctx, this.vss), supplyVoltage = this.pv(ctx, this.vdd) - vssVoltage, threshold = FAM.vth(this.fam, Math.max(supplyVoltage, 0));
    let levelBits = 0, bitIndex = 0;
    for (const section of this.secs) for (const selectPin of section.sel) { if (this.pv(ctx, selectPin) - vssVoltage > threshold) levelBits |= 1 << bitIndex; bitIndex++; }
    const enabled = this.en === null ? true : (this.pv(ctx, this.en) - vssVoltage > threshold) === this.enHigh;
    return [levelBits, enabled, supplyVoltage >= FAM.vrange(this.fam)[0]];
  }
  /** the selected channel of each section */
  decode(bits: number, enabled: boolean, supplyOk: boolean): (number | null)[] {
    let bitOffset = 0;
    return this.secs.map(section => {
      let code = 0;
      for (let selectIndex = 0; selectIndex < section.sel.length; selectIndex++) if ((bits >> (bitOffset + selectIndex) & 1) === 1) code |= 1 << selectIndex;
      bitOffset += section.sel.length;
      if (!(enabled && supplyOk)) return null;
      if (this.onoff) return (code === 1) !== this.nc ? 0 : null;
      return Math.min(code, section.ch.length - 1);
    });
  }
  apply(time: number, dc: boolean) {
    const selectedChannels = this.decode(this.levels, this.enOn, this.supOk);
    let changed = false;
    this.secs.forEach((section, sectionIndex) => {
      if (section.cur === selectedChannels[sectionIndex]) return;
      section.cur = selectedChannels[sectionIndex];
      section.ch.forEach((contact, channelIndex) => {
        const closed = selectedChannels[sectionIndex] === channelIndex;
        if (dc) contact.setNow(closed);
        else if (closed !== contact.closed()) contact.go(closed ? time + this.tBbm : time, closed, 0);
      });
      if (!dc) section.injT0 = time;
      changed = true;
    });
    return changed;
  }
  /** the supply-dependent on resistance and the ron(v) centre */
  retune(ctx: Ctx) {
    const supplySpan = Math.max(this.pv(ctx, this.vdd) - this.pv(ctx, this.vee), 0.5), commonModeVoltage = 0.5 * (this.pv(ctx, this.vdd) + this.pv(ctx, this.vee));
    const onResistance = this.ron * Math.pow(this.ronVdd / supplySpan, 0.8);
    const resistanceChanged = Math.abs(onResistance / this.ronNow - 1) > 1e-3;
    if (resistanceChanged) this.ronNow = onResistance;
    for (const section of this.secs) for (const contact of section.ch) { if (resistanceChanged) contact.setR(onResistance, this.roff); contact.vmid = commonModeVoltage; contact.span = supplySpan; }
  }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    for (const section of this.secs) for (const contact of section.ch) if (contact.flat === 0) contact.stamp(ctx);
    for (const [capacitor, capacitance] of this.caps) capacitor.stampA(ctx, capacitance);
  }
  stampZ(ctx: Ctx) {
    if (!this.ok) return;
    // charge injection into the common pin while the switches move
    for (const section of this.secs) if (this.qinj !== 0 && section.injT0 >= 0 && ctx.t > section.injT0 && ctx.t <= section.injT0 + this.tsw) stI(ctx, 0, this.n[section.com], this.qinj / this.tsw);
    for (const [capacitor, capacitance] of this.caps) capacitor.stampZ(ctx, capacitance);
  }
  stampNL(ctx: Ctx) {
    if (!this.ok) return;
    for (const section of this.secs) for (const contact of section.ch) if (contact.flat !== 0) contact.stamp(ctx);
    for (const [highClamp, lowClamp] of this.clamps) { highClamp.stamp(ctx); lowClamp.stamp(ctx); }
    // icc, smooth at low supply
    const vddNode = this.n[this.vdd], vssNode = this.n[this.vss], supplyVoltage = nv(ctx, vddNode) - nv(ctx, vssNode), tanhSupply = Math.tanh(supplyVoltage / 0.2), supplyConductance = this.icc * (1 - tanhSupply * tanhSupply) / 0.2;
    stG(ctx, vddNode, vssNode, supplyConductance); stI(ctx, vddNode, vssNode, this.icc * tanhSupply - supplyConductance * supplyVoltage);
  }
  limitLoad(ctx: Ctx, _pred: boolean) {
    let limited = false;
    for (const [highClamp, lowClamp] of this.clamps) { if (highClamp.limit(ctx)) limited = true; if (lowClamp.limit(ctx)) limited = true; }
    return limited;
  }
  converged(ctx: Ctx) { return this.clamps.every(([highClamp, lowClamp]) => highClamp.converged(ctx) && lowClamp.converged(ctx)); }
  event(ctx: Ctx) {
    if (!this.ok || ctx.dc) return false;
    const [levelBits, enabled, supplyOk] = this.read(ctx);
    return levelBits !== this.levels || enabled !== this.enOn || supplyOk !== this.supOk;
  }
  accept(ctx: Ctx) {
    if (!this.ok) return;
    const time = ctx.t;
    this.retune(ctx);
    const [levelBits, enabled, supplyOk] = this.read(ctx);
    if (!supplyOk && !this.warned) {
      this.warned = true;
      const [minimum, maximum] = FAM.vrange(this.fam);
      this.diags.push(supplyWarn(this.id, this.pv(ctx, this.vdd) - this.pv(ctx, this.vss), minimum, maximum));
    }
    let changed = false;
    if (levelBits !== this.levels || enabled !== this.enOn || supplyOk !== this.supOk || ctx.dc) {
      this.levels = levelBits; this.enOn = enabled; this.supOk = supplyOk;
      if (this.apply(time, !!ctx.dc)) changed = true;
    }
    for (const section of this.secs) for (const contact of section.ch) if (contact.accept(time)) changed = true;
    for (const [capacitor, capacitance] of this.caps) capacitor.accept(ctx, capacitance);
    if (changed) this.changed = true;
    this.pins(ctx);
  }
  lte(ctx: Ctx, lteRecord: LteRec) { if (this.ok) for (const [capacitor, capacitance] of this.caps) capacitor.rec(ctx, lteRecord, capacitance); }
  pins(ctx: Ctx) {
    const pinCurrents = this.n.map(() => 0);
    for (const section of this.secs) section.ch.forEach((contact, channelIndex) => { const current = contact.current(ctx); pinCurrents[section.com] += current; pinCurrents[section.chpin[channelIndex]] -= current; });
    for (const [capacitor, , pinIndex] of this.caps) { const current = capacitor.current(); pinCurrents[pinIndex] += current; pinCurrents[this.vss] -= current; }
    for (const [highClamp, lowClamp, pinIndex] of this.clamps) { const highCurrent = highClamp.current(ctx), lowCurrent = lowClamp.current(ctx); pinCurrents[pinIndex] += highCurrent - lowCurrent; pinCurrents[this.vdd] -= highCurrent; pinCurrents[this.vee] += lowCurrent; }
    const supplyCurrent = this.icc * Math.tanh((this.pv(ctx, this.vdd) - this.pv(ctx, this.vss)) / 0.2);
    pinCurrents[this.vdd] += supplyCurrent; pinCurrents[this.vss] -= supplyCurrent;
    this.pinI = pinCurrents;
  }
  nextBreakpoint(time: number) {
    let breakpoint = Infinity;
    for (const section of this.secs) {
      for (const contact of section.ch) breakpoint = Math.min(breakpoint, contact.nextBreakpoint(time));
      if (section.injT0 >= 0 && section.injT0 + this.tsw > time) breakpoint = Math.min(breakpoint, section.injT0 + this.tsw);
    }
    return breakpoint;
  }
  /** a turned-down step goes back to the clamps' load points before it (the switches change only at accept) */
  snap() { return this.clamps.map(([highClamp, lowClamp]) => [highClamp.vd, lowClamp.vd]); }
  unsnap(snapshot: any) { this.clamps.forEach(([highClamp, lowClamp], clampIndex) => { [highClamp.vd, lowClamp.vd] = snapshot[clampIndex]; }); }
  takeDiags() { const diagnostics = this.diags; this.diags = []; return diagnostics; }
  extra() { const readouts: Record<string, number> = {}; this.secs.forEach((section, sectionIndex) => { readouts[this.secs.length === 1 ? 'ch' : `ch${sectionIndex}`] = section.cur ?? -1; }); return readouts; }
}

export const DEVICES: Record<string, DevCtor> = { amux: Amux };
export const DISCRETE = ['amux'];
/** amux.rs dc_info: each section's common and channel pins, and the supplies with the select and enable inputs */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'amux') return null;
  const pinout = layout(part.variant), groups: number[][] = [], supplyPins = [pinout.vdd, pinout.vss];
  if (pinout.vee !== null) supplyPins.push(pinout.vee);
  for (const [commonPin, channelPins, selectPins] of pinout.sections) { groups.push([commonPin, ...channelPins]); supplyPins.push(...selectPins); }
  if (pinout.en !== null) supplyPins.push(pinout.en);
  groups.push(supplyPins);
  return groups;
}
