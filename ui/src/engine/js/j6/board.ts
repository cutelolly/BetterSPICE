// The board parts of crates/bs-engine/src/devices/ext/board.rs, line for line: conn, tp, mhole, fiducial and net_tie as
// pass-through parts (no element, their pins no DC path), rnet and strain as fixed resistors between pin pairs, the
// solder jumper (common.rs Contact, r closed and 1 TOhm open over T_EDGE, 3way joins c to a or b), the ferrite bead (dcr,
// then L || Rp || Cp to b, L and Rp derated by the DC bias current), the feed-through capacitor cap3 (rdc + l_thru in two
// halves, c from the midpoint to gnd), the common-mode choke without curves (two windings with dcr, coupled by k) and the
// supercapacitor (cap variant supercap: esr into c, a slow r2 + c2 branch, rleak). A cmc with a zcm curve runs as the
// fitted network of cmc.ts.
// Two things board.rs leaves to the netlister are the topology's: net_tie merges its pins into one net and mated connectors
// (conn `mate`) join pin by pin (circuit.rs). This engine's topology does neither yet: a net_tie here is the micro-ohm link
// board.rs Resistors gives one (its pins 1 uOhm apart instead of one net), and a mated conn's pins stay apart.
import type { BscPart } from '../../types';
import { Dev, nv, stG, at, ag0, recState, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, Contact, Cap2 } from '../j1/common';
import { Coil, State, variantErr } from './common-f';
import { CmcCurve, hasCurve } from './cmc';

export const CONN_VARIANTS = ['1xN', '2xN', 'usb_c', 'usb_micro', 'usb_a', 'barrel', 'trs', 'trs_sw', 'rj45', 'sma', 'microsd', 'bat_holder', 'banana'];
export const JUMPER_VARIANTS = ['open', 'closed', '3way', 'link0'];
export const RNET_VARIANTS = ['iso2', 'iso4', 'iso8', 'bus4', 'bus8'];
/** common.rs T_EDGE: the contact's move */
const T_EDGE = 1e-6;

/** board.rs PassThrough: conn, tp, mhole, fiducial, net_tie (no element) */
class PassThrough extends Dev {
  spec: ParamSpec = {};
  setup() {
    const part = this.part;
    if (part.type === 'conn' && part.variant !== undefined && !CONN_VARIANTS.includes(part.variant)) this.loadDiags = [variantErr(part, CONN_VARIANTS)];
  }
  accept() { for (let pin = 0; pin < this.pinI.length; pin++) this.pinI[pin] = 0; }
}

/** board.rs Resistors: rnet (iso pairs or a bussed common), strain (r0 (1 + gf strain 1e-6)) */
class Resistors extends Dev {
  spec: ParamSpec = {};
  pairs: [number, number, number][] = [];
  setup() {
    const part = this.part, pinCount = this.n.length;
    this.pairs = [];
    if (part.type === 'rnet') {
      if (part.variant !== undefined && !RNET_VARIANTS.includes(part.variant)) { this.loadDiags = [variantErr(part, RNET_VARIANTS)]; return; }
      const r = num(part, 'r', 10e3);
      if (part.variant !== undefined && part.variant.startsWith('bus')) for (let pin = 1; pin < pinCount; pin++) this.pairs.push([0, pin, r]);
      else for (let pin = 0; pin < Math.floor(pinCount / 2); pin++) this.pairs.push([2 * pin, 2 * pin + 1, r]);
    } else {
      // strain: a value set while running moves r0 (Resistors::update)
      if (part.type === 'strain') this.pairs.push([0, 1, num(part, 'r0', 350) * (1 + num(part, 'gf', 2) * num(part, 'strain', 0) * 1e-6)]);
      // net_tie: merged nets, a micro-ohm link
      else for (let pin = 1; pin < pinCount; pin++) this.pairs.push([0, pin, 1e-6]);
    }
  }
  stampA(c: Ctx) { for (const [pinA, pinB, res] of this.pairs) stG(c, this.n[pinA], this.n[pinB], 1 / res); }
  accept(c: Ctx) {
    const pinCurrents = this.n.map(() => 0);
    for (const [pinA, pinB, res] of this.pairs) { const current = (nv(c, this.n[pinA]) - nv(c, this.n[pinB])) / res; pinCurrents[pinA] += current; pinCurrents[pinB] -= current; }
    this.pinI = pinCurrents;
  }
}

/** board.rs Jumper: contact(r, 1e12); 3way joins c to a (state 0) or b (1); a state set while running moves at the next
 *  accepted point (at once at the DC point) */
class Jumper extends Dev {
  spec: ParamSpec = {};
  perStep = true;
  contacts: [Contact, number, number, number][] = []; state = 0; want = 0; built = false; ok = true;
  setup() {
    const part = this.part;
    if (this.built) { if (this.ok) this.want = Math.round(num(part, 'state', this.state)); return; }
    const variant = part.variant ?? 'open';
    if (!JUMPER_VARIANTS.includes(variant)) { this.ok = false; this.loadDiags = [variantErr(part, JUMPER_VARIANTS)]; return; }
    const r = num(part, 'r', 1e-3), initialState = Math.round(num(part, 'state', variant === 'closed' || variant === 'link0' ? 1 : 0)), nets = this.n;
    this.contacts = variant === '3way'
      ? [[new Contact(nets[2], nets[0], r, 1e12, T_EDGE, initialState === 0), 2, 0, 0], [new Contact(nets[2], nets[1], r, 1e12, T_EDGE, initialState === 1), 2, 1, 1]]
      : [[new Contact(nets[0], nets[1], r, 1e12, T_EDGE, initialState === 1), 0, 1, 1]];
    this.state = initialState; this.want = initialState; this.built = true;
  }
  stampA(c: Ctx) { for (const [contact] of this.contacts) contact.stamp(c); }
  accept(c: Ctx) {
    let changed = false;
    if (this.want !== this.state) {
      this.state = this.want;
      for (const [contact, , , contactState] of this.contacts) { const closed = contactState === this.state; if (c.dc) contact.setNow(closed); else contact.go(c.t, closed, 0); }
      changed = true;
    }
    for (const [contact] of this.contacts) if (contact.accept(c.t)) changed = true;
    if (changed) this.changed = true;
    const pinCurrents = this.n.map(() => 0);
    for (const [contact, pinA, pinB] of this.contacts) { const current = contact.current(c); pinCurrents[pinA] += current; pinCurrents[pinB] -= current; }
    this.pinI = pinCurrents;
  }
  nextBreakpoint(time: number) { let breakpoint = Infinity; for (const [contact] of this.contacts) breakpoint = Math.min(breakpoint, contact.nextBreakpoint(time)); return breakpoint; }
  extra() { return this.ok ? { state: this.state } : null; }
  snap() { return [this.contacts.map(([contact]) => contact.snap()), this.state, this.want]; }
  unsnap(snapshot: any) { this.contacts.forEach(([contact], idx) => contact.unsnap(snapshot[0][idx])); this.state = snapshot[1]; this.want = snapshot[2]; }
}

/** board.rs Ferrite: dcr + (L || Rp || Cp), L and Rp derate with the DC bias current (1 / (1 + (i / irated)^2)), which
 *  follows the bead current at an accepted point when it moved by 5 % of irated (a new DC point when that happens there) */
class Ferrite extends Dev {
  spec: ParamSpec = {};
  perStep = true;
  nInternal = 1; nBranch = 1;
  l = 0; rp = 0; cpv = 0; dcr = 0.15; irated = 0.5; iAcc = 0;
  coil = new Coil(0, 0, 0, 0); cp!: Cap2;
  setup() {
    const part = this.part, z = num(part, 'z100', 600), fsrf = num(part, 'f_srf', 1e9);
    this.l = z / (2 * Math.PI * 100e6);
    this.dcr = Math.max(num(part, 'dcr', 0.15), 1e-6);
    this.rp = 1.5 * z;
    this.cpv = 1 / ((2 * Math.PI * fsrf) ** 2 * this.l);
    this.irated = num(part, 'irated', 0.5);
  }
  m() { return this.internal[0]; }
  derate() { return 1 / (1 + (this.iAcc / this.irated) ** 2); }
  prep() { this.coil.a = this.m(); this.coil.b = this.n[1]; this.coil.br = this.br; if (!this.cp) this.cp = new Cap2(this.m(), this.n[1]); }
  stampA(c: Ctx) {
    this.prep();
    const derating = this.derate();
    stG(c, this.n[0], this.m(), 1 / this.dcr);
    this.coil.stampA(c, this.l * derating);
    stG(c, this.m(), this.n[1], 1 / (this.rp * derating));
    this.cp.stampA(c, this.cpv);
  }
  stampZ(c: Ctx) { this.prep(); this.coil.stampZ(c); this.cp.stampZ(c, this.cpv); }
  accept(c: Ctx) {
    this.prep();
    this.coil.accept(c, this.l * this.derate());
    this.cp.accept(c, this.cpv);
    const current = (nv(c, this.n[0]) - nv(c, this.m())) / this.dcr;
    const changed = Math.abs(Math.abs(current) - this.iAcc) > 0.05 * this.irated;
    if (changed) this.iAcc = Math.abs(current);
    if (changed && c.dc) this.changed = true;
    this.pinI = [current, -current];
  }
  lte(c: Ctx, o: LteRec) { this.prep(); this.coil.rec(c, o, this.l * this.derate()); this.cp.rec(c, o, this.cpv); }
  extra() { const i = this.pinI[0]; return { i, load: Math.abs(i) / this.irated }; }
  save() { return [this.iAcc, ...this.coil.save()]; }
  restore(saved: any) { if (Array.isArray(saved) && saved.length === 4) { this.iAcc = saved[0]; this.coil.restore(saved.slice(1)); } }
}

/** board.rs Cap3: in - out through rdc + l_thru (split in halves), c from the midpoint to gnd */
class Cap3 extends Dev {
  spec: ParamSpec = {};
  nInternal = 1; nBranch = 2;
  l1 = new Coil(0, 0, 0, 0); l2 = new Coil(0, 0, 0, 0); cap!: Cap2; cv = 100e-9;
  setup() {
    const part = this.part, r = num(part, 'rdc', 0.01), l = num(part, 'l_thru', 2e-9);
    this.l1.r = 0.5 * r; this.l1.l = 0.5 * l; this.l2.r = 0.5 * r; this.l2.l = 0.5 * l;
    this.cv = num(part, 'c', 100e-9);
  }
  prep() {
    const mid = this.internal[0];
    this.l1.a = this.n[0]; this.l1.b = mid; this.l1.br = this.br;
    this.l2.a = mid; this.l2.b = this.n[1]; this.l2.br = this.br + 1;
    if (!this.cap) this.cap = new Cap2(mid, this.n[2]);
  }
  stampA(c: Ctx) { this.prep(); this.l1.stampA(c); this.l2.stampA(c); this.cap.stampA(c, this.cv); }
  stampZ(c: Ctx) { this.prep(); this.l1.stampZ(c); this.l2.stampZ(c); this.cap.stampZ(c, this.cv); }
  accept(c: Ctx) {
    this.prep();
    this.l1.accept(c); this.l2.accept(c); this.cap.accept(c, this.cv);
    this.pinI = [this.l1.i(c), -this.l2.i(c), -this.cap.current()];
  }
  lte(c: Ctx, o: LteRec) { this.prep(); this.l1.rec(c, o); this.l2.rec(c, o); this.cap.rec(c, o, this.cv); }
  save() { return [...this.l1.save(), ...this.l2.save()]; }
  restore(saved: any) { if (Array.isArray(saved) && saved.length === 6) { this.l1.restore(saved.slice(0, 3)); this.l2.restore(saved.slice(3)); } }
}

/** board.rs Cmc (no curve): two windings a1 -> b1, a2 -> b2 (dots at ak) of dcr and l, coupled by m = k l */
class Cmc extends Dev {
  spec: ParamSpec = {};
  nBranch = 2;
  l = 1e-3; m = 0; dcr = 0.05; f1 = new State(); f2 = new State();
  setup() { const part = this.part; this.l = num(part, 'l', 1e-3); this.dcr = num(part, 'dcr', 0.05); this.m = num(part, 'k', 0.995) * this.l; }
  stampA(c: Ctx) {
    const [nodeA1, nodeB1, nodeA2, nodeB2] = this.n, branch1 = this.br, branch2 = this.br + 1, ag = ag0(c);
    // the windings as Coils with zero self-L (their r at least 1 uOhm); the coupled flux stamped here
    for (const [nodeA, nodeB, branch] of [[nodeA1, nodeB1, branch1], [nodeA2, nodeB2, branch2]]) {
      at(c, nodeA - 1, branch, 1); at(c, nodeB - 1, branch, -1); at(c, branch, nodeA - 1, 1); at(c, branch, nodeB - 1, -1);
      at(c, branch, branch, -(Math.max(this.dcr, 1e-6) + ag * 0));
      at(c, branch, branch, -ag * this.l);
    }
    at(c, branch1, branch2, -ag * this.m); at(c, branch2, branch1, -ag * this.m);
  }
  stampZ(c: Ctx) { c.z[this.br] += this.f1.hist(c); c.z[this.br + 1] += this.f2.hist(c); }
  fl(c: Ctx): [number, number] { const iWinding1 = c.x[this.br], iWinding2 = c.x[this.br + 1]; return [this.l * iWinding1 + this.m * iWinding2, this.m * iWinding1 + this.l * iWinding2]; }
  accept(c: Ctx) {
    const [flux1, flux2] = this.fl(c);
    // Coil's zero-L flux states come first in the Rust order, then the coupled ones: the zero ones carry nothing
    this.f1.accept(c, flux1); this.f2.accept(c, flux2);
    const iWinding1 = c.x[this.br], iWinding2 = c.x[this.br + 1];
    this.pinI = [iWinding1, -iWinding1, iWinding2, -iWinding2];
  }
  lte(c: Ctx, o: LteRec) {
    const [flux1, flux2] = this.fl(c);
    recState(c, o, 0, 0, true); recState(c, o, 0, 0, true);
    this.f1.rec(c, o, flux1); this.f2.rec(c, o, flux2);
  }
  extra() { const [iWinding1, , iWinding2] = this.pinI; return { i_cm: 0.5 * (iWinding1 + iWinding2), i_dm: 0.5 * (iWinding1 - iWinding2) }; }
  save() { return [...this.f1.save(), ...this.f2.save()]; }
  restore(saved: any) { if (Array.isArray(saved) && saved.length === 6) { this.f1.restore(saved.slice(0, 3)); this.f2.restore(saved.slice(3)); } }
}

/** board.rs Supercap (cap variant supercap): esr into c (internal node), a slow branch r2 + c2, rleak across */
export class Supercap extends Dev {
  spec: ParamSpec = {};
  nInternal = 2;
  c = 1; esr = 0.1; r2 = 1; c2v = 0.1; rleak = Infinity; c1!: Cap2; c2!: Cap2; vLast = 0;
  setup() {
    const part = this.part;
    this.c = num(part, 'c', 1); this.esr = Math.max(num(part, 'esr', 0.1), 1e-6);
    this.r2 = num(part, 'r2', 10 * this.esr); this.c2v = num(part, 'c2', 0.1 * this.c); this.rleak = num(part, 'rleak', Infinity);
  }
  prep() { if (!this.c1) { this.c1 = new Cap2(this.internal[0], this.n[1]); this.c2 = new Cap2(this.internal[1], this.n[1]); } }
  stampA(c: Ctx) {
    this.prep();
    stG(c, this.n[0], this.internal[0], 1 / this.esr); this.c1.stampA(c, this.c);
    stG(c, this.n[0], this.internal[1], 1 / this.r2); this.c2.stampA(c, this.c2v);
    if (Number.isFinite(this.rleak)) stG(c, this.n[0], this.n[1], 1 / this.rleak);
  }
  stampZ(c: Ctx) { this.prep(); this.c1.stampZ(c, this.c); this.c2.stampZ(c, this.c2v); }
  accept(c: Ctx) {
    this.prep();
    this.c1.accept(c, this.c); this.c2.accept(c, this.c2v);
    const vA = nv(c, this.n[0]);
    let current = (vA - nv(c, this.internal[0])) / this.esr + (vA - nv(c, this.internal[1])) / this.r2;
    if (Number.isFinite(this.rleak)) current += (vA - nv(c, this.n[1])) / this.rleak;
    this.pinI = [current, -current];
    this.vLast = vA - nv(c, this.n[1]);
  }
  lte(c: Ctx, o: LteRec) { this.prep(); this.c1.rec(c, o, this.c); this.c2.rec(c, o, this.c2v); }
  extra(): Record<string, number> { const v = this.vLast; return { v, energy: 0.5 * this.c * v * v }; }
}

/** board.rs build: a cmc with a zcm curve is the fitted network */
const CmcAny = function (part: BscPart, n: number[]) { return hasCurve(part) ? new CmcCurve(part, n) : new Cmc(part, n); } as unknown as DevCtor;

export const DEVICES: Record<string, DevCtor> = {
  conn: PassThrough, tp: PassThrough, mhole: PassThrough, fiducial: PassThrough, net_tie: Resistors,
  rnet: Resistors, strain: Resistors, jumper: Jumper, ferrite: Ferrite, cap3: Cap3, cmc: CmcAny,
};
export const DISCRETE: string[] = ['jumper', 'ferrite'];
/** board.rs dc_info */
export function dcGroups(part: BscPart): number[][] | null {
  const n = part.pins.length, all = Array.from({ length: n }, (_, pin) => pin);
  switch (part.type) {
    case 'conn': case 'tp': case 'mhole': case 'fiducial': return [];
    case 'net_tie': case 'jumper': case 'strain': case 'ferrite': return [all];
    case 'cap3': return [[0, 1]];
    case 'cmc': return [[0, 1], [2, 3]];
    case 'rnet': return part.variant !== undefined && part.variant.startsWith('bus') ? [all] : Array.from({ length: Math.floor(n / 2) }, (_, pin) => [2 * pin, 2 * pin + 1]);
    default: return null;
  }
}
