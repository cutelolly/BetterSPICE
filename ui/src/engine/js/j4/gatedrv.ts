// gatedrv: the gate drivers of crates/bs-engine/src/devices/ext/ctrl.rs GateDrv, line for line. low: one output OUT between
// VDD and GND. high_boot: HO between VB and HS with a bootstrap diode VDD -> VB (is 1e-9, n 1.5). half_bridge: HO from HIN,
// LO from LIN, with the optional interlock (both inputs high: both outputs low) and the dead time added to every turn-on.
// isolated: the 6-pin form on the high_boot roles (OUT between VDD2 and GND2, no bootstrap diode, GND2 tied to GND1 only
// by r_iso in parallel with c_iso), the 4-pin form is low. Outputs are ctrl.rs Out Norton drives (source 10 V / src_a, sink
// 10 V / snk_a, 5 ns edges) after tpd. UVLO on VDD (vdd_uvlo with vdd_hys) and on VB - HS (vb_uvlo, 0.3 V hysteresis) holds
// the outputs low. Inputs against GND with the hysteresis vhys about vth and a 1 MOhm pull-down; the input levels and the
// UVLO crossings are located as events. The supply draws iq from VDD and iq / 2 from VB.
import type { BscPart } from '../../types';
import { Dev, nv, stG, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, CLed, Cap2 } from '../j1/common';
import { Out, hyst, supplyStamp, supplyI } from './bcommon';

const VARIANTS = ['low', 'high_boot', 'half_bridge', 'isolated'];
const P_LOW = ['IN', 'VDD', 'GND', 'OUT'];
const P_HB = ['IN', 'VDD', 'GND', 'HO', 'HS', 'VB'];
const P_HALF = ['HIN', 'LIN', 'VDD', 'GND', 'HO', 'HS', 'LO', 'VB'];

class GateDrv extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; perStep = true; rust = true;
  ok = true; gnd = 0; vdd = 0; ins: number[] = []; pulls: number[] = []; outs: [Out, number, boolean][] = [];
  vbhs: [number, number] | null = null; boot: CLed | null = null; bar: [number, number, number, number] | null = null; barC: Cap2 | null = null;
  lv: boolean[] = []; uv = false; uvb = false;
  vth = 1.65; vhys = 0.8; uvOn = 4.5; uvOff = 4.2; vbOn = 4.2; tpd = 20e-9; dt = 0; interlock = false; iq = 1e-4; tAcc = 0;
  setup() {
    const part = this.part, variantName = part.variant ?? 'low', pins = this.n;
    this.loadDiags = [];
    if (!VARIANTS.includes(variantName)) {
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (gatedrv) variant ${variantName} is unknown. Allowed values: ${VARIANTS.join(', ')}.`, fix: `Set ${this.id} variant to one of ${VARIANTS.join(', ')}.` }];
      this.ok = false; this.open = true; return;
    }
    const sixIso = variantName === 'isolated' && pins.length === 6;
    // the isolated driver runs on the high_boot pin roles (6 pins) or the low ones (the older 4-pin form)
    const names = sixIso ? P_HB : variantName === 'isolated' ? P_LOW : variantName === 'high_boot' ? P_HB : variantName === 'half_bridge' ? P_HALF : P_LOW;
    if (pins.length !== names.length) {
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (gatedrv ${variantName}) needs ${names.length} pins, has ${pins.length}.`, fix: `Wire ${this.id} with pins ${names.join(', ')}.` }];
      this.ok = false; this.open = true; return;
    }
    this.ok = true;
    const idx = (s: string) => names.indexOf(s);
    const gnd = idx('GND'), vdd = idx('VDD'), rs = 10 / num(part, 'src_a', 2), rk = 10 / num(part, 'snk_a', 3), tr = 5e-9;
    const out = (outPin: number, hiPin: number, loPin: number) => new Out(pins[outPin], pins[hiPin], pins[loPin], outPin, hiPin, loPin, rs, rk, tr, Infinity);
    this.gnd = gnd; this.vdd = vdd; this.outs = []; this.ins = []; this.vbhs = null;
    if (names.length === 4) { this.ins.push(idx('IN')); this.outs.push([out(idx('OUT'), vdd, gnd), 0, false]); }
    else if (names.length === 6) { this.ins.push(idx('IN')); this.outs.push([out(idx('HO'), idx('VB'), idx('HS')), 0, true]); this.vbhs = [idx('VB'), idx('HS')]; }
    else {
      this.ins.push(idx('HIN'), idx('LIN'));
      this.outs.push([out(idx('HO'), idx('VB'), idx('HS')), 0, true], [out(idx('LO'), vdd, gnd), 1, false]);
      this.vbhs = [idx('VB'), idx('HS')];
    }
    this.pulls = this.ins.slice();
    // bootstrap diode VDD -> VB (an exponential junction, about 0.8 V at 1 A)
    this.boot = this.vbhs && !sixIso && num(part, 'boot_diode', 1) > 0.5 ? new CLed(pins[vdd], pins[this.vbhs[0]], 1e-9, 1.5) : null;
    const uvloOn = num(part, 'vdd_uvlo', 4.5);
    this.lv = this.ins.map(() => false); this.uv = false; this.uvb = false;
    this.vth = num(part, 'vth', 1.65); this.vhys = num(part, 'vhys', 0.8); this.uvOn = uvloOn; this.uvOff = uvloOn - num(part, 'vdd_hys', 0.3);
    this.vbOn = num(part, 'vb_uvlo', 4.2); this.tpd = num(part, 'tpd', 20e-9); this.dt = num(part, 'deadtime', 0);
    this.interlock = num(part, 'interlock', 0) > 0.5; this.iq = num(part, 'iq', 0.1e-3); this.tAcc = 0;
    // the barrier of the 6-pin isolated form, datasheet class of isolated gate drivers (UCC5350, Si823x, ADuM4135): R_IO
    // above 1e12 ohm, C_IO about 1 pF
    this.bar = sixIso ? [gnd, idx('HS'), Math.max(num(part, 'r_iso', 1e12), 1e-3), Math.max(num(part, 'c_iso', 1e-12), 0)] : null;
    this.barC = this.bar && this.bar[3] > 0 ? new Cap2(pins[this.bar[0]], pins[this.bar[1]]) : null;
  }
  v(c: Ctx, nodeA: number, nodeB: number) { return nv(c, this.n[nodeA]) - nv(c, this.n[nodeB]); }
  read(c: Ctx): [boolean[], boolean, boolean] {
    const levels = this.ins.map((pin, index) => hyst(this.v(c, pin, this.gnd), this.vth, this.vhys, this.lv[index]));
    const vSupply = this.v(c, this.vdd, this.gnd), underVolt = this.uv ? vSupply > this.uvOff : vSupply > this.uvOn;
    let underVoltBoot = true;
    if (this.vbhs) { const vBoot = this.v(c, this.vbhs[0], this.vbhs[1]); underVoltBoot = this.uvb ? vBoot > this.vbOn - 0.3 : vBoot > this.vbOn; }
    return [levels, underVolt, underVoltBoot];
  }
  stampA(c: Ctx) {
    if (!this.ok) return;
    for (const [out] of this.outs) out.stamp(c);
    for (const pin of this.pulls) stG(c, this.n[pin], this.n[this.gnd], 1e-6);
    if (this.bar) { stG(c, this.n[this.bar[0]], this.n[this.bar[1]], 1 / this.bar[2]); if (this.barC) this.barC.stampA(c, this.bar[3]); }
  }
  stampZ(c: Ctx) { if (this.ok && this.barC) this.barC.stampZ(c, this.bar![3]); }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    if (this.boot) this.boot.stamp(c);
    supplyStamp(c, this.n[this.vdd], this.n[this.gnd], this.iq);
    if (this.vbhs) supplyStamp(c, this.n[this.vbhs[0]], this.n[this.vbhs[1]], 0.5 * this.iq);
  }
  limitLoad(c: Ctx, _pred: boolean) { return this.ok && this.boot ? this.boot.limit(c) : false; }
  converged(c: Ctx) { return !this.boot || this.boot.converged(c); }
  event(c: Ctx) {
    if (!this.ok || c.dc) return false;
    const [lv, uv, uvb] = this.read(c);
    return lv.some((x, k) => x !== this.lv[k]) || uv !== this.uv || uvb !== this.uvb;
  }
  accept(c: Ctx) {
    if (!this.ok) return;
    this.tAcc = c.t;
    if (this.barC) this.barC.accept(c, this.bar![3]);
    const [levels, underVolt, underVoltBoot] = this.read(c), dc = !!c.dc;
    const changed = levels.some((now, index) => now !== this.lv[index]) || underVolt !== this.uv || underVoltBoot !== this.uvb;
    if (changed || dc) {
      this.lv = levels; this.uv = underVolt; this.uvb = underVoltBoot;
      const bothHigh = this.lv.length === 2 && this.lv[0] && this.lv[1];
      let ch = false;
      for (const [out, outIndex, highSide] of this.outs) {
        const isOn = this.lv[outIndex] && this.uv && (!highSide || this.uvb) && !(this.interlock && bothHigh);
        const delay = this.tpd + (isOn ? this.dt : 0);
        if (out.set(c.t, isOn, delay, dc)) ch = true;
      }
      if (ch || (dc && changed)) this.changed = true;
    }
    this.pins(c);
  }
  lte(c: Ctx, o: LteRec) { if (this.ok && this.barC) this.barC.rec(c, o, this.bar![3]); }
  nextBreakpoint(t: number) { let earliest = Infinity; for (const [out] of this.outs) earliest = Math.min(earliest, out.e.nextBreakpoint(t)); return earliest; }
  pins(c: Ctx) {
    const out = this.n.map(() => 0);
    for (const [outDrive] of this.outs) outDrive.currents(c, this.tAcc, out);
    for (const pin of this.pulls) { const iPull = this.v(c, pin, this.gnd) * 1e-6; out[pin] += iPull; out[this.gnd] -= iPull; }
    if (this.bar) { const [nodeA, nodeB, rIso] = this.bar, i = this.v(c, nodeA, nodeB) / rIso + (this.barC ? this.barC.current() : 0); out[nodeA] += i; out[nodeB] -= i; }
    if (this.boot && this.vbhs) { const i = this.boot.current(c); out[this.vdd] += i; out[this.vbhs[0]] -= i; }
    const iq = supplyI(c, this.n[this.vdd], this.n[this.gnd], this.iq);
    out[this.vdd] += iq; out[this.gnd] -= iq;
    if (this.vbhs) { const [vbPin, hsPin] = this.vbhs, i = supplyI(c, this.n[vbPin], this.n[hsPin], 0.5 * this.iq); out[vbPin] += i; out[hsPin] -= i; }
    this.pinI = out;
  }
  /** a turned-down step goes back to the bootstrap diode's load point before it (the outputs change only at accept) */
  snap() { return this.boot ? this.boot.vd : 0; }
  unsnap(s: any) { if (this.boot) this.boot.vd = s; }
  extra(): Record<string, number> | null {
    if (!this.ok) return null;
    const readouts: Record<string, number> = {};
    this.outs.forEach(([out], index) => { readouts[`out${index + 1}`] = out.e.value(this.tAcc); });
    readouts.uvlo_ok = +(this.uv && this.uvb);
    // the duty and period of each output, under its symbol pin's name (OUT; HO on high_boot; HO and LO on half_bridge; OUT
    // on the isolated driver, which runs on the high_boot roles): ctrl.rs readouts
    const legend = this.outs.length === 2 ? ['HO', 'LO'] : this.outs[0][2] && !this.bar ? ['HO'] : ['OUT'];
    this.outs.forEach(([out], index) => out.duty.put(this.tAcc, legend[index], readouts));
    return readouts;
  }
}

export const DEVICES: Record<string, DevCtor> = { gatedrv: GateDrv };
export const DISCRETE = ['gatedrv'];
/** ctrl.rs dc_info: every pin tied to the ground pin through the model */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type === 'gatedrv' ? [Array.from({ length: part.pins.length }, (_, pin) => pin)] : null;
}
