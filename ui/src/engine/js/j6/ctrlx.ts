// supervisor and chgctl: crates/bs-engine/src/devices/ext/ctrl.rs Supervisor and ctrl_pwm.rs Chg line for line.
// - supervisor (VIN GND OUT; reset, uvlo, window): reset is high `delay` after VIN rises above vth + hys and low at once
//   below vth, uvlo the same without the delay, window high while vth < VIN < vth_hi; push-pull from VIN behind rout or open
//   drain, active_high inverts it; the output a ctrl.rs Out over 20 ns, the supply 5 uA tanh(V / 0.3). The crossings are
//   events, the end of the delay a breakpoint; at the operating point the supply has been good for longer than the delay.
// - chgctl (VIN BAT GND CS GATE; cccv, float): a linear CC / CV controller that pulls GATE (an external pass element from
//   VIN, 100 kOhm pull-up) down with 20 mS times the smaller of the current error (ichg rsense - V(CS, BAT), x 10) and the
//   voltage error (vfloat - V(BAT)), the sink saturating at 1 mA and 0.3 V above GND, GATE stepped at most 0.3 V per Newton
//   iteration (common.rs FdLim); cccv blends in the precharge below vpre (20 mV sigmoid) and terminates below iterm in CV
//   (recharge 100 mV under vfloat), float has neither. Precharge and termination are events, the operating point takes the
//   precharge state only.
import type { BscPart } from '../../types';
import { Dev, nv, fdStamp, JFdLim, sigmoid, smin2, type Ctx, type FdOut, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num } from '../j1/common';
import { Out, supplyStamp, supplyI, hyst } from '../j4/bcommon';

const SUP_VARIANTS = ['reset', 'uvlo', 'window'];
const CHG_VARIANTS = ['cccv', 'float'];
const variantErr = (id: string, kind: string, variant: string, allowed: string[]) => ({ code: 'E_PARAM', message: `${id} (${kind}) variant ${variant} is unknown. Allowed values: ${allowed.join(', ')}.`, fix: `Set ${id} variant to one of ${allowed.join(', ')}.`, severity: 'error' as const });
const noModel = (dev: Dev) => ({ code: 'E_MODEL', message: `The JS live engine has no model for ${dev.part.type} variant ${dev.part.variant} with ${dev.n.length} pins (${dev.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' as const });
/** common.rs ramp2 (ctrl.rs knee): the C1 soft ramp without a tail below 0 */
const knee = (x: number, width: number): [number, number] => (x <= 0 ? [0, 0] : x < width ? [x * x / (2 * width), x / width] : [x - 0.5 * width, 1]);

class Supervisor extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  ok = true; built = false;
  kind = 0; out = new Out(0, 0, 0, 2, 0, 1, 100, 100, 20e-9, Infinity); good_ = false;
  vth = 2.93; hys = 0.0293; vhi = 3.2; delay = 0.2e-3; inv = false; tOk = Infinity; tAcc = 0;
  setup() {
    const p = this.part, variant = p.variant ?? 'reset';
    if (!SUP_VARIANTS.includes(variant)) { this.ok = false; this.loadDiags = [variantErr(this.id, 'supervisor', variant, SUP_VARIANTS)]; this.open = true; return; }
    this.ok = this.n.length === 3;
    if (!this.ok) { this.loadDiags = [noModel(this)]; this.open = true; return; }
    // a value set on a built part rebuilds it with its state (live.rs set_param: Supervisor has no update)
    const prev = this.built ? this.save() : null;
    const pins = this.n;
    this.kind = SUP_VARIANTS.indexOf(variant);
    this.vth = num(p, 'vth', 2.93);
    const rout = num(p, 'rout', 100), openDrain = num(p, 'open_drain', 0) > 0.5;
    this.out = new Out(pins[2], pins[0], pins[1], 2, 0, 1, openDrain ? 1e9 : rout, rout, 20e-9, Infinity);
    this.good_ = false;
    this.hys = num(p, 'hys', 0.01 * this.vth); this.vhi = num(p, 'vth_hi', 1.1 * this.vth);
    this.delay = num(p, 'delay', variant === 'reset' ? 0.2e-3 : 0);
    this.inv = num(p, 'active_high', 0) > 0.5;
    this.tOk = Infinity; this.tAcc = 0;
    if (prev) this.restore(prev);
    this.built = true;
  }
  good(c: Ctx) {
    const vin = nv(c, this.n[0]) - nv(c, this.n[1]);
    const aboveMin = hyst(vin, this.vth + 0.5 * this.hys, this.hys, this.good_);
    return this.kind === 2 ? aboveMin && !hyst(vin, this.vhi - 0.5 * this.hys, this.hys, !this.good_) : aboveMin;
  }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    this.out.stamp(c);
    supplyStamp(c, this.n[0], this.n[1], 5e-6);
  }
  event(c: Ctx) { return this.ok && !c.dc && this.good(c) !== this.good_; }
  accept(c: Ctx) {
    if (!this.ok) return;
    this.tAcc = c.t;
    const goodNow = this.good(c);
    if (goodNow !== this.good_ || c.dc) {
      this.good_ = goodNow;
      // at the operating point the supply has been up for longer than the delay
      this.tOk = goodNow ? (c.dc ? c.t : c.t + this.delay) : Infinity;
    }
    const high = (this.good_ && c.t >= this.tOk - 1e-15) !== this.inv;
    if (this.out.set(c.t, high, 0, !!c.dc)) this.changed = true;
    const out = [0, 0, 0];
    this.out.currents(c, this.tAcc, out);
    const supplyCurrent = supplyI(c, this.n[0], this.n[1], 5e-6);
    out[0] += supplyCurrent; out[1] -= supplyCurrent;
    this.pinI = out;
  }
  nextBreakpoint(t: number) {
    if (!this.ok) return Infinity;
    const bp = Number.isFinite(this.tOk) && this.tOk > t ? this.tOk : Infinity;
    return Math.min(bp, this.out.e.nextBreakpoint(t));
  }
  extra() { return this.ok ? { ok: this.good_ ? 1 : 0 } : null; }
  /** a topology edit must not pulse RESET (the supply has been good all along) */
  save() { return this.ok ? [this.good_ ? 1 : 0, this.tOk, this.out.e.from, this.out.e.target, this.out.e.t0] : null; }
  restore(s: any) {
    if (!this.ok || !Array.isArray(s) || s.length < 5) return;
    this.good_ = s[0] !== 0; this.tOk = s[1];
    this.out.e.from = s[2]; this.out.e.target = s[3]; this.out.e.t0 = s[4];
  }
  snap(): any { return undefined; }
  unsnap(_s: any) {}
}

interface ChgP { iset: number; ipre: number; vpre: number; vfloat: number; rsense: number; on: number }
/** ctrl_pwm.rs chg_i: the currents into [VIN, BAT, GND, CS, GATE] */
function chgI(chg: ChgP, volt: ArrayLike<number>, cur: FdOut) {
  const vin = volt[0], bat = volt[1], cs = volt[3], gate = volt[4];
  // precharge below vpre, blended smoothly (no discrete state: the op stays one smooth solve)
  const iset = chg.vpre > 0 ? chg.ipre + (chg.iset - chg.ipre) * sigmoid((bat - volt[2] - chg.vpre) / 0.02) : chg.iset;
  const ei = iset * chg.rsense - (cs - bat), ev = chg.vfloat - (bat - volt[2]);
  const err = smin2(ei * 10, ev, 1e-4);
  const [control] = knee(err, 1e-3);
  // the sink output stage saturates 0.3 V above GND (it cannot pull GATE below its ground)
  const floorV = sigmoid((gate - volt[2] - 0.3) / 0.05);
  const isink = chg.on * smin2(2e-2 * control, 1e-3, 1e-5) * floorV;
  // GATE: pull-up 100 k to VIN, controlled sink to GND
  cur[4] = (gate - vin) / 1e5 + isink;
  cur[0] = -(gate - vin) / 1e5;
  cur[2] = -isink;
  cur[1] = 1e-7 * (bat - volt[2]);
  cur[3] = 1e-7 * (cs - volt[2]);
  cur[2] -= cur[1] + cur[3];
}

class ChgCtl extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  ok = true; built = false;
  fd = new JFdLim([[4, 0]], 0.3); fdV = [0, 0, 0, 0, 0]; fdFresh = false;
  float = false; ichg = 1; vfloat = 4.2; iterm = 0.1; ipre = 0.1; vpre = 3; rsense = 0.1; pre = false; done = false; tAcc = 0;
  setup() {
    const p = this.part, variant = p.variant ?? 'cccv';
    if (!CHG_VARIANTS.includes(variant)) { this.ok = false; this.loadDiags = [variantErr(this.id, 'chgctl', variant, CHG_VARIANTS)]; this.open = true; return; }
    this.ok = this.n.length === 5;
    if (!this.ok) { this.loadDiags = [noModel(this)]; this.open = true; return; }
    const prev = this.built ? this.save() : null;
    const floatVariant = variant === 'float', ichg = num(p, 'ichg', 1);
    this.float = floatVariant; this.ichg = ichg;
    this.vfloat = num(p, 'vfloat', floatVariant ? 13.6 : 4.2);
    this.iterm = num(p, 'iterm', floatVariant ? 0 : 0.1 * ichg);
    this.ipre = num(p, 'precharge', floatVariant ? ichg : 0.1 * ichg);
    this.vpre = num(p, 'vpre', floatVariant ? 0 : 3);
    this.rsense = num(p, 'rsense', 0.1);
    this.pre = false; this.done = false; this.tAcc = 0;
    this.fd = new JFdLim([[4, 0]], 0.3); this.fdFresh = false;
    if (prev) this.restore(prev);
    this.built = true;
  }
  pv(): ChgP { return { iset: this.ichg, ipre: this.ipre, vpre: this.vpre, vfloat: this.vfloat, rsense: this.rsense, on: this.done ? 0 : 1 }; }
  state(c: Ctx): [boolean, boolean] {
    const nodes = this.n, batV = nv(c, nodes[1]) - nv(c, nodes[2]), ibat = (nv(c, nodes[3]) - nv(c, nodes[1])) / this.rsense;
    const pre = !this.float && (this.pre ? batV < this.vpre + 0.1 : batV < this.vpre);
    const done = !this.float && (this.done ? batV > this.vfloat - 0.1 : batV > this.vfloat - 0.01 && ibat < this.iterm && ibat >= 0 && nv(c, nodes[0]) - nv(c, nodes[2]) > batV);
    return [pre, done];
  }
  /** common.rs FdLim: the block's linearisation point, GATE - VIN moved at most 0.3 V per iteration (noncon when it is) */
  fdPoint(c: Ctx) {
    const volt = this.fdV;
    for (let pin = 0; pin < 5; pin++) volt[pin] = nv(c, this.n[pin]);
    this.fd.apply(volt);
    return this.fd.limited;
  }
  limitLoad(c: Ctx, _pred: boolean) {
    if (!this.ok) return false;
    const lim = this.fdPoint(c);
    this.fdFresh = true;
    return lim;
  }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    // the iterations without a limiting pass first (the DC solve's first) limit here
    if (!this.fdFresh) this.fdPoint(c);
    this.fdFresh = false;
    const p = this.pv();
    fdStamp(c, this.n.slice(0, 5), this.fdV, (v, i) => chgI(p, v, i));
    supplyStamp(c, this.n[0], this.n[2], 0.5e-3);
  }
  event(c: Ctx) { if (!this.ok || c.dc) return false; const [pre, done] = this.state(c); return pre !== this.pre || done !== this.done; }
  accept(c: Ctx) {
    if (!this.ok) return;
    this.tAcc = c.t;
    const [pre, done] = this.state(c);
    if (pre !== this.pre || done !== this.done) {
      // at the operating point only the precharge state is taken (no termination)
      this.pre = pre;
      if (!c.dc) this.done = done;
      this.changed = true;
    }
    const volt = this.n.slice(0, 5).map(pin => nv(c, pin)), cur = [0, 0, 0, 0, 0];
    chgI(this.pv(), volt, cur);
    const iq = supplyI(c, this.n[0], this.n[2], 0.5e-3);
    cur[0] += iq; cur[2] -= iq;
    this.pinI = cur;
    const nodes = this.n, batV = nv(c, nodes[1]) - nv(c, nodes[2]);
    this.ex = { i_chg: (nv(c, nodes[3]) - nv(c, nodes[1])) / this.rsense, phase: this.done ? 3 : this.pre ? 0 : batV > this.vfloat - 0.02 ? 2 : 1 };
  }
  ex: Record<string, number> = { i_chg: 0, phase: 0 };
  extra() { return this.ok ? this.ex : null; }
  save() { return this.ok ? [this.pre ? 1 : 0, this.done ? 1 : 0] : null; }
  restore(s: any) { if (this.ok && Array.isArray(s) && s.length >= 2) { this.pre = s[0] !== 0; this.done = s[1] !== 0; } }
  /** the state changes only at accepted points, and the step limiting's bracket carries on into the next try as in Rust
   *  (engine.rs keeps device state across a turned-down step) */
  snap(): any { return undefined; }
  unsnap(_s: any) {}
}

export const DEVICES: Record<string, DevCtor> = { supervisor: Supervisor, chgctl: ChgCtl };
export const DISCRETE = ['supervisor', 'chgctl'];
/** ctrl.rs dc_info: every pin tied to the ground pin through the model */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type in DEVICES ? [Array.from({ length: part.pins.length }, (_, k) => k)] : null;
}
