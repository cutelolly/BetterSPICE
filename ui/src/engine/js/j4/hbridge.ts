// hbridge: the single full bridge (DRV8871 / DRV8838 style) of crates/bs-engine/src/devices/ext/ctrl.rs Hbridge, line for
// line. Pins VM, GND, IN1, IN2, OUT1, OUT2. in1_in2: 10 forward, 01 reverse, 11 brake low, 00 coast; pwm_dir: IN1 = PWM /
// EN, IN2 = DIR (EN low brakes low). Each leg is a high and a low switch of rds_on (common.rs Contact, 50 ns moves, 100 MOhm
// open) with body diodes (is 1e-12, n 1.3); a switch that closes does so deadtime after the input change (break before make).
// The inputs (hysteresis 0.2 V about vth, 100 kOhm pull-downs) and the VM UVLO are located as events; a high side sourcing
// more than ilim (an event at 1.02 ilim) chops: the high sides open for 25 us and the low sides recirculate.
import type { BscPart } from '../../types';
import { Dev, nv, stG, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, Contact, CLed } from '../j1/common';
import { hyst, supplyStamp, supplyI } from './bcommon';
import { DutyMeter } from '../dutyMeter';

const VARIANTS = ['pwm_dir', 'in1_in2'];
const VM = 0, GND = 1;
/** (output pin, high switch, low switch, high body diode out -> VM, low body diode GND -> out) */
type Leg = [number, Contact, Contact, CLed, CLed];

class Hbridge extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; perStep = true; rust = true;
  ok = true; legs: Leg[] = []; pwmDir = false; lv: [boolean, boolean] = [false, false]; uv = false;
  vth = 1.5; vmUvlo = 4; dt = 200e-9; ilim = 3.6; chopUntil = -1; tAcc = 0; iLoad = 0;
  /** OUT1 / OUT2 driven high (the high side closed), for the readouts */
  duty = [new DutyMeter(), new DutyMeter()];
  setup() {
    const part = this.part, variantName = part.variant ?? 'in1_in2', pins = this.n;
    this.loadDiags = [];
    if (!VARIANTS.includes(variantName)) {
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (hbridge) variant ${variantName} is unknown. Allowed values: ${VARIANTS.join(', ')}.`, fix: `Set ${this.id} variant to one of ${VARIANTS.join(', ')}.` }];
      this.ok = false; this.open = true; return;
    }
    if (pins.length !== 6) {
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for hbridge with ${pins.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      this.ok = false; this.open = true; return;
    }
    this.ok = true;
    const ron = num(part, 'rds_on', 0.5);
    const leg = (outPin: number): Leg => [outPin, new Contact(pins[outPin], pins[VM], ron, 1e8, 50e-9, false), new Contact(pins[outPin], pins[GND], ron, 1e8, 50e-9, false), new CLed(pins[outPin], pins[VM], 1e-12, 1.3), new CLed(pins[GND], pins[outPin], 1e-12, 1.3)];
    this.legs = [leg(4), leg(5)];
    this.pwmDir = variantName === 'pwm_dir'; this.lv = [false, false]; this.uv = false;
    this.vth = num(part, 'vth', 1.5); this.vmUvlo = num(part, 'vm_uvlo', 4); this.dt = num(part, 'deadtime', 200e-9); this.ilim = num(part, 'ilim', 3.6);
    this.chopUntil = -1; this.tAcc = 0;
  }
  read(c: Ctx): [[boolean, boolean], boolean] {
    const gnd = nv(c, this.n[GND]);
    const levels: [boolean, boolean] = [hyst(nv(c, this.n[2]) - gnd, this.vth, 0.2, this.lv[0]), hyst(nv(c, this.n[3]) - gnd, this.vth, 0.2, this.lv[1])];
    const vSupply = nv(c, this.n[VM]) - gnd;
    return [levels, this.uv ? vSupply > this.vmUvlo - 0.2 : vSupply > this.vmUvlo];
  }
  /** (high on, low on) per leg */
  states(t: number): [boolean, boolean][] {
    if (!this.uv) return [[false, false], [false, false]];
    const [in1, in2] = this.lv;
    let sw: [boolean, boolean][];
    if (this.pwmDir) sw = !in1 ? [[false, true], [false, true]] : in2 ? [[true, false], [false, true]] : [[false, true], [true, false]];
    else sw = !in1 && !in2 ? [[false, false], [false, false]] : in1 && !in2 ? [[true, false], [false, true]] : !in1 && in2 ? [[false, true], [true, false]] : [[false, true], [false, true]];
    // current chopping: the high side opens, the low sides recirculate (slow decay)
    if (t < this.chopUntil) sw = sw.map(x => (x[0] ? [false, true] : x));
    return sw;
  }
  apply(t: number, dc: boolean): boolean {
    const switchStates = this.states(t);
    let ch = false;
    this.legs.forEach((leg, index) => {
      // the output is driven high from the high side's closing (after the dead time) to its opening (ctrl.rs)
      if (dc) this.duty[index].reset(switchStates[index][0]);
      else if (leg[1].closed() !== switchStates[index][0]) this.duty[index].edge(switchStates[index][0] ? t + this.dt : t, switchStates[index][0]);
      for (const [contact, on] of [[leg[1], switchStates[index][0]], [leg[2], switchStates[index][1]]] as [Contact, boolean][]) {
        if (dc) { if (contact.closed() !== on) ch = true; contact.setNow(on); }
        else if (contact.closed() !== on) { contact.go(on ? t + this.dt : t, on, 0); ch = true; }
      }
    });
    return ch;
  }
  /** the largest current leaving VM through a closed high side (the contacts at their last accepted time) */
  srcCurrent(c: Ctx) { return this.legs.reduce((maxSoFar, leg) => Math.max(maxSoFar, -leg[1].current(c)), 0); }
  stampA(c: Ctx) {
    if (!this.ok) return;
    for (const leg of this.legs) { leg[1].stamp(c); leg[2].stamp(c); }
    for (const pin of [2, 3]) stG(c, this.n[pin], this.n[GND], 1e-5);
  }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    for (const leg of this.legs) { leg[3].stamp(c); leg[4].stamp(c); }
    supplyStamp(c, this.n[VM], this.n[GND], 1e-3);
  }
  limitLoad(c: Ctx, _pred: boolean) {
    let lim = false;
    for (const leg of this.legs) { if (leg[3].limit(c)) lim = true; if (leg[4].limit(c)) lim = true; }
    return lim;
  }
  converged(c: Ctx) { return this.legs.every(leg => leg[3].converged(c) && leg[4].converged(c)); }
  event(c: Ctx) {
    if (!this.ok || c.dc) return false;
    const [levels, underVolt] = this.read(c);
    return levels[0] !== this.lv[0] || levels[1] !== this.lv[1] || underVolt !== this.uv || (c.t >= this.chopUntil && this.srcCurrent(c) > this.ilim * 1.02);
  }
  accept(c: Ctx) {
    if (!this.ok) return;
    const t = c.t, dc = !!c.dc;
    this.tAcc = t;
    const [levels, underVolt] = this.read(c);
    let ch = false;
    if (levels[0] !== this.lv[0] || levels[1] !== this.lv[1] || underVolt !== this.uv || dc) { this.lv = levels; this.uv = underVolt; if (this.apply(t, dc)) ch = true; }
    if (!dc && t >= this.chopUntil && this.srcCurrent(c) > this.ilim) { this.chopUntil = t + 25e-6; if (this.apply(t, false)) ch = true; }
    else if (!dc && this.chopUntil > 0 && t >= this.chopUntil) { this.chopUntil = -1; if (this.apply(t, false)) ch = true; }
    for (const leg of this.legs) { if (leg[1].accept(t)) ch = true; if (leg[2].accept(t)) ch = true; }
    if (ch) this.changed = true;
    this.pins(c);
  }
  nextBreakpoint(t: number) {
    let earliest = this.chopUntil > t ? this.chopUntil : Infinity;
    for (const leg of this.legs) earliest = Math.min(earliest, leg[1].nextBreakpoint(t), leg[2].nextBreakpoint(t));
    return earliest;
  }
  pins(c: Ctx) {
    const out = this.n.map(() => 0);
    for (const leg of this.legs) {
      const ih = leg[1].current(c) + leg[3].current(c), il = leg[2].current(c) - leg[4].current(c);
      out[leg[0]] += ih + il; out[VM] -= ih; out[GND] -= il;
    }
    this.iLoad = -out[this.legs[0][0]];
    for (const pin of [2, 3]) { const i = (nv(c, this.n[pin]) - nv(c, this.n[GND])) * 1e-5; out[pin] += i; out[GND] -= i; }
    const iq = supplyI(c, this.n[VM], this.n[GND], 1e-3);
    out[VM] += iq; out[GND] -= iq;
    this.pinI = out;
  }
  /** a turned-down step goes back to the body diodes' load points before it (the switches change only at accept) */
  snap() { return this.legs.map(leg => [leg[3].vd, leg[4].vd]); }
  unsnap(s: any) { this.legs.forEach((leg, index) => { [leg[3].vd, leg[4].vd] = s[index]; }); }
  /** the readout i_load: the current out of OUT1 into the load */
  extra(): Record<string, number> | null {
    if (!this.ok) return null;
    const readouts: Record<string, number> = { i_load: this.iLoad };
    this.duty[0].put(this.tAcc, 'OUT1', readouts); this.duty[1].put(this.tAcc, 'OUT2', readouts);
    return readouts;
  }
}

export const DEVICES: Record<string, DevCtor> = { hbridge: Hbridge };
export const DISCRETE = ['hbridge'];
/** ctrl.rs dc_info: every pin tied to the ground pin through the model */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type === 'hbridge' ? [Array.from({ length: part.pins.length }, (_, pin) => pin)] : null;
}
