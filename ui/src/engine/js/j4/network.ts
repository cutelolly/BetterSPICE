// bridge, diode2 and esd: the junction networks of crates/bs-engine/src/devices/ext/prot.rs Network, line for line.
// Junctions are common.rs Led (i = is (exp(v / n Vt) - 1), is fitted to vf at if_test, SPICE limiting), breakdown regions
// are prot.rs Clamp (a smooth relu of corner 0.02 V behind r), each junction has its capacitance cj0. bridge: four diodes
// ac1 -> +, ac2 -> +, - -> ac1, - -> ac2 (vf at if_test, n 1.8, breakdown at bv through 1 ohm, cj0 20 pF), W_RATING once the
// 0.2 s running mean of the output current (half the sum of the diode currents) passes irated. diode2: two diodes in the
// variant's arrangement (silicon 0.75 V or schottky 0.4 V at 10 mA, or is / n), breakdown bv. esd: each io a TVS to gnd
// (forward diode below gnd, breakdown above vbr through (vc - vbr) / ipp), or with a vbus pin steering diodes to vbus and
// gnd and the TVS on vbus; usblc6 joins io1a / io1b and io2a / io2b inside.
import type { BscPart } from '../../types';
import { Dev, nv, stG, VT, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, has, str, CLed, Cap2 } from '../j1/common';
import { Clamp, rating, type Wd } from './bcommon';

const D2_VARIANTS = ['cc', 'ca', 'series', 'dual'];
const ESD_VARIANTS = ['1ch', '2ch', '4ch', '2ch_vbus', '4ch_vbus', 'usblc6'];
function pinNames(kind: string, v: string | undefined): string[] {
  if (kind === 'bridge') return ['ac1', 'ac2', '+', '-'];
  if (kind === 'diode2') return v === 'ca' ? ['k1', 'k2', 'a'] : v === 'series' ? ['a', 'mid', 'k'] : v === 'dual' ? ['a1', 'k1', 'a2', 'k2'] : ['a1', 'a2', 'k'];
  switch (v) {
    case '1ch': return ['io', 'gnd'];
    case '4ch': return ['io1', 'io2', 'io3', 'io4', 'gnd'];
    case '2ch_vbus': return ['io1', 'io2', 'vbus', 'gnd'];
    case '4ch_vbus': return ['io1', 'io2', 'io3', 'io4', 'vbus', 'gnd'];
    case 'usblc6': return ['io1a', 'gnd', 'io2a', 'io2b', 'vbus', 'io1b'];
    default: return ['io1', 'io2', 'gnd'];
  }
}
/** common.rs Led::new: the saturation current that gives vf at iref */
const ledIs = (vf: number, ifRef: number, ideality: number) => ifRef / Math.exp(vf / (ideality * VT));

class Network extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  ok = true; diodes: [CLed, number, number][] = []; clamps: [Clamp, number, number][] = []; caps: [Cap2, number, number, number][] = []; links: [number, number][] = [];
  irated = Infinity; iavg = 0; built = false;
  diags: Wd[] = [];
  setup() {
    const part = this.part, variantName = part.variant, pins = this.n;
    const prev = this.built ? this.save() : null;
    const allowed = part.type === 'diode2' ? D2_VARIANTS : part.type === 'esd' ? ESD_VARIANTS : null;
    this.ok = !(allowed && variantName !== undefined && !allowed.includes(variantName)) && this.n.length === pinNames(part.type, variantName).length;
    this.loadDiags = this.ok ? [] : [{ code: 'E_MODEL', message: `The JS live engine has no model for ${part.type} variant ${variantName} with ${this.n.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
    if (!this.ok) { this.open = true; return; }
    this.diodes = []; this.clamps = []; this.caps = []; this.links = []; this.irated = Infinity;
    const diode = (anode: number, cathode: number, vf: number, ifRef: number, ideality: number) => this.diodes.push([new CLed(pins[anode], pins[cathode], ledIs(vf, ifRef, ideality), ideality), anode, cathode]);
    const clamp = (nodeA: number, nodeB: number, vp: number, vn: number, r: number) => this.clamps.push([new Clamp(pins[nodeA], pins[nodeB], vp, vn, r), nodeA, nodeB]);
    const cap = (nodeA: number, nodeB: number, capValue: number) => { if (capValue > 0) this.caps.push([new Cap2(pins[nodeA], pins[nodeB]), capValue, nodeA, nodeB]); };
    if (part.type === 'bridge') {
      // vf: the forward voltage of each diode at if_test (datasheet VF @ IF)
      const vf1 = num(part, 'vf', 1), ift = num(part, 'if_test', 1), bv = num(part, 'bv', 1000);
      this.irated = num(part, 'irated', 2);
      for (const [anode, cathode] of [[0, 2], [1, 2], [3, 0], [3, 1]]) { diode(anode, cathode, vf1, ift, 1.8); clamp(anode, cathode, Infinity, bv, 1); cap(anode, cathode, num(part, 'cj0', 20e-12)); }
    } else if (part.type === 'diode2') {
      const schottky = str(part, 'kind') === 'schottky';
      const [vf, ift, ideality, bv0] = schottky ? [0.4, 10e-3, 1.05, 30] : [0.75, 10e-3, 1.8, 75];
      const bv = num(part, 'bv', bv0);
      const pairs = variantName === 'ca' ? [[2, 0], [2, 1]] : variantName === 'series' ? [[0, 1], [1, 2]] : variantName === 'dual' ? [[0, 1], [2, 3]] : [[0, 2], [1, 2]];
      for (const [anode, cathode] of pairs) {
        if (has(part, 'is')) this.diodes.push([new CLed(pins[anode], pins[cathode], num(part, 'is', 1e-14), num(part, 'n', 1)), anode, cathode]);
        else diode(anode, cathode, vf, ift, num(part, 'n', ideality));
        clamp(anode, cathode, Infinity, bv, 1);
        cap(anode, cathode, num(part, 'cj0', 2e-12));
      }
    } else {
      const names = pinNames('esd', variantName), idx = (s: string) => names.indexOf(s), gnd = idx('gnd'), vbus = idx('vbus');
      // VBR and VC follow the working voltage unless given (6.5 V / 12 V at the 5 V default)
      const vrwm = num(part, 'vrwm', 5), vbr = num(part, 'vbr', 1.3 * vrwm), vc = num(part, 'vc', 2.4 * vrwm), ipp = num(part, 'ipp', 5);
      const rdyn = Math.max((vc - vbr) / ipp, 1e-3), cj = num(part, 'cj', 1e-12);
      const ios = names.map((name, pin) => [name, pin] as [string, number]).filter(([name]) => name.startsWith('io') && !name.endsWith('b')).map(([, pin]) => pin);
      for (const ioPin of ios) {
        if (vbus >= 0) { diode(ioPin, vbus, 0.7, 10e-3, 1.5); diode(gnd, ioPin, 0.7, 10e-3, 1.5); }
        else {
          // TVS io -> gnd: a forward diode below gnd, breakdown above vbr
          diode(gnd, ioPin, 0.7, 10e-3, 1.5);
          clamp(ioPin, gnd, vbr, Infinity, rdyn);
        }
        cap(ioPin, gnd, cj);
      }
      if (vbus >= 0) { clamp(vbus, gnd, vbr, Infinity, rdyn); diode(gnd, vbus, 0.7, 10e-3, 1.5); }
      // usblc6: io1a == io1b, io2a == io2b inside
      if (variantName === 'usblc6') this.links.push([idx('io1a'), idx('io1b')], [idx('io2a'), idx('io2b')]);
    }
    if (prev) this.restore(prev);
    this.built = true;
  }
  stampA(c: Ctx) {
    if (!this.ok) return;
    for (const [cap, capValue] of this.caps) cap.stampA(c, capValue);
    for (const [nodeA, nodeB] of this.links) stG(c, this.n[nodeA], this.n[nodeB], 1e6);
  }
  stampZ(c: Ctx) { if (this.ok) for (const [cap, capValue] of this.caps) cap.stampZ(c, capValue); }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    for (const [diode] of this.diodes) diode.stamp(c);
    for (const [clamp] of this.clamps) clamp.stamp(c);
  }
  limitLoad(c: Ctx, _pred: boolean) { let lim = false; for (const [diode] of this.diodes) if (diode.limit(c)) lim = true; return lim; }
  converged(c: Ctx) { return this.diodes.every(([diode]) => diode.converged(c)); }
  accept(c: Ctx) {
    if (!this.ok) return;
    // bridge: the output current is half the sum of the diode currents (two conduct at a time); IF(AV) is an average
    // rating, so a 0.2 s running mean is compared, not the capacitor-charging peaks
    if (Number.isFinite(this.irated)) {
      const i = 0.5 * this.diodes.reduce((sum, [diode]) => sum + Math.abs(diode.current(c)), 0);
      const blend = c.dc ? 1 : Math.min(Math.max((c.t - (c.tp ?? c.t)) / 0.2, 0), 1);
      this.iavg += (i - this.iavg) * blend;
      if (this.iavg > this.irated) { this.diags.push(rating(this.id, 'average output current', this.iavg, 'A', 'irated', this.irated, c.t)); this.irated = Infinity; }
    }
    for (const [cap, capValue] of this.caps) cap.accept(c, capValue);
    this.pins(c);
  }
  lte(c: Ctx, o: LteRec) { if (this.ok) for (const [cap, capValue] of this.caps) cap.rec(c, o, capValue); }
  pins(c: Ctx) {
    const out = this.n.map(() => 0);
    for (const [diode, anode, cathode] of this.diodes) { const i = diode.current(c); out[anode] += i; out[cathode] -= i; }
    for (const [clamp, nodeA, nodeB] of this.clamps) { const i = clamp.current(c); out[nodeA] += i; out[nodeB] -= i; }
    for (const [cap, , nodeA, nodeB] of this.caps) { const i = cap.current(); out[nodeA] += i; out[nodeB] -= i; }
    for (const [nodeA, nodeB] of this.links) { const i = (nv(c, this.n[nodeA]) - nv(c, this.n[nodeB])) * 1e6; out[nodeA] += i; out[nodeB] -= i; }
    this.pinI = out;
  }
  /** the running mean of the bridge current and whether its warning is out survive an edit */
  save() { return this.ok ? [this.iavg, Number.isFinite(this.irated) ? 0 : 1] : null; }
  restore(s: any) { if (this.ok && Array.isArray(s) && s.length === 2) { this.iavg = s[0]; if (s[1] === 1) this.irated = Infinity; } }
  /** a turned-down step goes back to the junctions' load points before it */
  snap() { return this.diodes.map(([diode]) => diode.vd); }
  unsnap(s: any) { this.diodes.forEach(([diode], index) => { diode.vd = s[index]; }); }
  takeDiags() { const d = this.diags; this.diags = []; return d; }
}

export const DEVICES: Record<string, DevCtor> = { bridge: Network, diode2: Network, esd: Network };
export const DISCRETE: string[] = [];
/** prot.rs dc_info: every pin in one group */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type in DEVICES ? [Array.from({ length: part.pins.length }, (_, pin) => pin)] : null;
}
