// csa: the current-sense amplifier of crates/bs-engine/src/devices/ext/ic.rs Csa line for line (variants uni: IN+ IN- OUT VS
// GND, bidir: + REF, hs: + REF1 REF2). An internal node Y follows the target clamp(gain (V(IN+) - V(IN-) - vos) + V(REF),
// GND + rail, VS - rail) (a smooth clamp rounding over half the rail headroom, 0.1 to 20 mV) through 1 S onto a capacitor of
// 1 / (2 pi bw), so Y is the single pole at bw. The output follows Y through 10 ohm, the current it sources taken from VS and
// the current it sinks given to GND. ib into IN+ and IN- and the 0.1 mA quiescent current behind tanh(V / 0.3) (a floating
// sense node settles at GND). W_RATING once the common mode passes vcm_max. Readout out = V(Y).
import type { BscPart } from '../../types';
import { Dev, nv, stG, stI, fdStamp, fdIter, smin2, smax2, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, Cap2 } from '../j1/common';
import { rating, type Wd } from '../j4/bcommon';

const CSA_VARIANTS = ['uni', 'bidir', 'hs'];
const PINS: Record<string, number> = { uni: 5, bidir: 6, hs: 7 };
/** num.rs sclamp */
const sclamp = (value: number, lo: number, hi: number, w: number) => {
  if (hi <= lo) return 0.5 * (lo + hi);
  const width = Math.min(w, 0.25 * (hi - lo));
  return smin2(smax2(value, lo, width), hi, width);
};

class Csa extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  ok = true; gain = 50; vos = 100e-6; rail = 0.03; refs = 0; tau = 1; ib = 75e-6; vcmMax = 26;
  cy: Cap2 | null = null; diags: Wd[] = [];
  tgtN: number[] = []; outN: number[] = []; lv1: number[] = []; w1: number[] = []; lv2: number[] = []; w2: number[] = [];
  yv = 0;
  setup() {
    const part = this.part, variant = part.variant ?? 'uni';
    this.loadDiags = [];
    if (!CSA_VARIANTS.includes(variant)) {
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (csa) variant ${variant} is unknown. Allowed values: ${CSA_VARIANTS.join(', ')}.`, fix: `Set ${this.id} variant to one of ${CSA_VARIANTS.join(', ')}.` }];
      this.ok = false; this.open = true; return;
    }
    if (this.n.length !== PINS[variant]) {
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for csa with ${this.n.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      this.ok = false; this.open = true; return;
    }
    this.ok = true; this.open = false;
    this.gain = num(part, 'gain', 50); this.vos = num(part, 'vos', 100e-6); this.rail = num(part, 'rail', 0.03);
    this.refs = variant === 'bidir' ? 1 : variant === 'hs' ? 2 : 0;
    this.tau = 1 / (2 * Math.PI * num(part, 'bw', 350e3));
    this.ib = num(part, 'ib', 75e-6);
    // a value set while running builds the part again in Rust (no update): the rating warns once more
    this.vcmMax = num(part, 'vcm_max', 26);
    this.nInternal = 1;
  }
  nodes() {
    if (this.tgtN.length === 0) {
      const nets = this.n, mid = this.internal[0];
      this.tgtN = [mid, nets[0], nets[1], nets[3], nets[4], nets.length > 5 ? nets[5] : 0, nets.length > 6 ? nets[6] : 0];
      this.outN = [nets[2], nets[3], nets[4], mid];
      this.cy = new Cap2(mid, 0);
    }
  }
  /** csa_target: the "current" into Y = y - target */
  target = (volts: ArrayLike<number>, cur: { [k: number]: number }) => {
    const vY = volts[0], vInp = volts[1], vInm = volts[2], vSupply = volts[3], vGround = volts[4];
    const vRef = this.refs === 0 ? vGround : this.refs === 1 ? volts[5] : 0.5 * (volts[5] + volts[6]);
    const vRaw = this.gain * (vInp - vInm - this.vos) + vRef;
    // the output rounds into its swing limit over half the rail headroom (at most 20 mV)
    const vTarget = sclamp(vRaw, vGround + this.rail, vSupply - this.rail, Math.min(Math.max(0.5 * this.rail, 1e-4), 0.02));
    for (let k = 0; k < 7; k++) cur[k] = 0;
    cur[0] = vY - vTarget;
  };
  stampA(c: Ctx) { if (!this.ok) return; this.nodes(); this.cy!.stampA(c, this.tau); }
  stampZ(c: Ctx) { if (this.ok) { this.nodes(); this.cy!.stampZ(c, this.tau); } }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    this.nodes();
    [this.lv1, this.w1] = fdIter(c, this.tgtN, this.lv1, this.w1); fdStamp(c, this.tgtN, this.w1, this.target);
    [this.lv2, this.w2] = fdIter(c, this.outN, this.lv2, this.w2); fdStamp(c, this.outN, this.w2, csaOut);
    const nets = this.n;
    // bias currents into IN+ / IN- (to GND) that collapse near GND (tanh over 0.3 V), quiescent 0.1 mA
    for (const pin of [nets[0], nets[1]]) tanhStamp(c, pin, nets[4], this.ib);
    tanhStamp(c, nets[3], nets[4], 1e-4);
  }
  accept(c: Ctx) {
    if (!this.ok) return;
    this.nodes();
    this.cy!.accept(c, this.tau);
    const nets = this.n;
    // the shunt's common mode against GND
    const vCommon = Math.max(nv(c, nets[0]), nv(c, nets[1])) - nv(c, nets[4]);
    if (vCommon > this.vcmMax) { this.diags.push(rating(this.id, 'input common-mode voltage', vCommon, 'V', 'vcm_max', this.vcmMax, c.t)); this.vcmMax = Infinity; }
    const pinCurrents = this.n.map(() => 0), cur = [0, 0, 0, 0];
    csaOut([nv(c, nets[2]), nv(c, nets[3]), nv(c, nets[4]), nv(c, this.internal[0])], cur);
    pinCurrents[2] += cur[0]; pinCurrents[3] += cur[1]; pinCurrents[4] += cur[2];
    const iBiasP = this.ib * Math.tanh((nv(c, nets[0]) - nv(c, nets[4])) / 0.3), iBiasN = this.ib * Math.tanh((nv(c, nets[1]) - nv(c, nets[4])) / 0.3);
    pinCurrents[0] += iBiasP; pinCurrents[1] += iBiasN; pinCurrents[4] -= iBiasP + iBiasN;
    const iSupply = 1e-4 * Math.tanh((nv(c, nets[3]) - nv(c, nets[4])) / 0.3);
    pinCurrents[3] += iSupply; pinCurrents[4] -= iSupply;
    this.pinI = pinCurrents;
    this.yv = nv(c, this.internal[0]);
  }
  // the internal node's capacitor exists from the first stamp on: a start at rest records the states before any (beta
  // hunt HM1, HN12: a bare csa threw here and halted the live view)
  lte(c: Ctx, o: LteRec) { if (this.ok) { this.nodes(); this.cy!.rec(c, o, this.tau); } }
  extra() { return this.ok ? { out: this.yv } : null; }
  takeDiags() { const diags = this.diags; this.diags = []; return diags; }
}
/** i0 tanh(V / 0.3) from a to b, stamped at the iterate */
function tanhStamp(c: Ctx, nodeA: number, nodeB: number, iQuiescent: number) {
  const voltage = nv(c, nodeA) - nv(c, nodeB), tanhV = Math.tanh(voltage / 0.3), conductance = iQuiescent * (1 - tanhV * tanhV) / 0.3;
  stG(c, nodeA, nodeB, conductance); stI(c, nodeA, nodeB, iQuiescent * tanhV - conductance * voltage);
}
/** csa_out: nodes OUT, VS, GND, Y; the output follows Y through 10 ohm, sourced current enters through VS, sunk current
 *  leaves through GND (exact KCL) */
function csaOut(volts: ArrayLike<number>, cur: { [k: number]: number }) {
  const iOut = (volts[0] - volts[3]) / 10, wSmooth = 1e-6;
  cur[0] = iOut;
  cur[1] = smax2(-iOut, 0, wSmooth);
  cur[2] = -smax2(iOut, 0, wSmooth);
  cur[3] = 0;
}

export const DEVICES: Record<string, DevCtor> = { csa: Csa };
export const DISCRETE: string[] = [];
/** ic.rs dc_info: every pin in one group */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type === 'csa' ? [Array.from({ length: part.pins.length }, (_, pin) => pin)] : null;
}
