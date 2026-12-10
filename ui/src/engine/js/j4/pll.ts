// pfd and divider: the PLL blocks of crates/bs-engine/src/devices/blocks.rs (Pfd, Divider), line for line. Voltages are
// relative to the block's gnd pin, the inputs load their net with 1 GOhm to gnd (blocks.rs leaks), the outputs are levels
// behind rout with an edge of tr (msig.rs LvlOut), powered internally (their current returns through gnd). The inputs are
// msig.rs Thresh at vth with hysteresis hyst, each crossing located as an event.
// pfd (ref, fb, up, dn, gnd): a rising ref sets UP, a rising fb sets DN, both set resets both one edge time later (the AND
// gate of the tri-state phase detector). divider (in, out, gnd): every rising input counts modulo n, the output is high for
// the first ceil(n / 2) counts.
import type { BscPart } from '../../types';
import { Dev, nv, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, Thresh, Leak, LvlOut } from '../j1/common';

/** blocks.rs Io */
function io(p: BscPart) {
  const vhi = num(p, 'vhi', 5);
  return { vhi, vth: num(p, 'vth', 0.5 * vhi), hyst: Math.max(num(p, 'hyst', 0.02 * Math.abs(vhi)), 0), rout: Math.max(num(p, 'rout', 50), 1e-6), tr: Math.max(num(p, 'tr', 1e-8), 1e-12) };
}
const vrel = (c: Ctx, node: number, gnd: number) => nv(c, node) - nv(c, gnd);

class Pfd extends Dev {
  spec: ParamSpec = {};
  vhi = 5; tr = 1e-8; r!: Thresh; f!: Thresh; up!: LvlOut; dn!: LvlOut; lk: Leak[] = []; t = 0;
  built = false;
  setup() {
    // a value set on a built block rebuilds it with its state (Pfd has no update: live.rs edit keeps save / restore)
    const prev = this.built ? this.save() : null;
    const part = this.part, opts = io(part), pins = this.n, gnd = pins[4];
    this.vhi = opts.vhi; this.tr = opts.tr;
    this.r = new Thresh(opts.vth, opts.hyst); this.f = new Thresh(opts.vth, opts.hyst);
    this.up = new LvlOut(pins[2], gnd, opts.rout, opts.tr); this.dn = new LvlOut(pins[3], gnd, opts.rout, opts.tr);
    this.lk = [new Leak(pins[0], gnd, 1e9), new Leak(pins[1], gnd, 1e9)];
    this.t = 0;
    if (prev) this.restore(prev);
    this.built = true;
  }
  stampA(c: Ctx) { for (const l of this.lk) l.stamp(c); this.up.stampA(c); this.dn.stampA(c); }
  stampZ(c: Ctx) { this.up.stampZ(c); this.dn.stampZ(c); }
  event(c: Ctx) {
    const gnd = this.n[4];
    return this.r.want(vrel(c, this.n[0], gnd)) !== this.r.state || this.f.want(vrel(c, this.n[1], gnd)) !== this.f.state;
  }
  accept(c: Ctx) {
    this.t = c.t;
    const gnd = this.n[4], vRef = vrel(c, this.n[0], gnd), vFb = vrel(c, this.n[1], gnd);
    if (c.dc) { this.r.init(vRef); this.f.init(vFb); this.pins(c); return; }
    let ch = false;
    if (this.r.update(vRef) === true) { this.up.set(c.t, this.vhi, false); ch = true; }
    if (this.f.update(vFb) === true) { this.dn.set(c.t, this.vhi, false); ch = true; }
    if (this.up.edge.target > 0 && this.dn.edge.target > 0) {
      // both set: the AND gate resets the flip-flops (reset delay = one edge time)
      this.up.edge.goDelayed(c.t, this.tr, 0);
      this.dn.edge.goDelayed(c.t, this.tr, 0);
      ch = true;
    }
    if (ch) this.changed = true;
    this.pins(c);
  }
  pins(c: Ctx) {
    const iRef = this.lk[0].current(c), iFb = this.lk[1].current(c), iUp = this.up.current(c, this.t), iDn = this.dn.current(c, this.t);
    this.pinI = [iRef, iFb, iUp, iDn, -(iRef + iFb + iUp + iDn)];
  }
  nextBreakpoint(t: number) { return Math.min(this.up.edge.nextBreakpoint(t), this.dn.edge.nextBreakpoint(t)); }
  save() { return [this.r.state ? 1 : 0, this.f.state ? 1 : 0, this.up.edge.target, this.dn.edge.target]; }
  restore(s: any) {
    if (Array.isArray(s) && s.length === 4) {
      this.r.state = s[0] !== 0; this.f.state = s[1] !== 0;
      this.up.hold(s[2]); this.dn.hold(s[3]);
    }
  }
  /** a turned-down step goes back to the thresholds and the edges in progress */
  snap() { return [this.r.state, this.f.state, this.up.edge.clone(), this.dn.edge.clone()]; }
  unsnap(s: any) { this.r.state = s[0]; this.f.state = s[1]; this.up.edge = s[2].clone(); this.dn.edge = s[3].clone(); }
}

class Divider extends Dev {
  spec: ParamSpec = {};
  div = 2; vhi = 5; th!: Thresh; out!: LvlOut; lk!: Leak; count = 0; t = 0;
  built = false;
  setup() {
    const prev = this.built ? this.save() : null;
    const part = this.part, opts = io(part), pins = this.n;
    // p.num("n", 2.0).round().max(1.0) as u64 (NaN max 1 is 1)
    const ratio = Math.round(num(part, 'n', 2));
    this.div = Number.isNaN(ratio) ? 1 : Math.min(Math.max(ratio, 1), Number.MAX_SAFE_INTEGER);
    this.vhi = opts.vhi;
    this.th = new Thresh(opts.vth, opts.hyst);
    this.out = new LvlOut(pins[1], pins[2], opts.rout, opts.tr);
    this.lk = new Leak(pins[0], pins[2], 1e9);
    this.count = 0; this.t = 0;
    if (prev) this.restore(prev);
    this.built = true;
  }
  high() { return this.count < Math.ceil(this.div / 2); }
  stampA(c: Ctx) { this.lk.stamp(c); this.out.stampA(c); }
  stampZ(c: Ctx) { this.out.stampZ(c); }
  event(c: Ctx) { return this.th.want(vrel(c, this.n[0], this.n[2])) !== this.th.state; }
  accept(c: Ctx) {
    this.t = c.t;
    const vIn = vrel(c, this.n[0], this.n[2]);
    if (c.dc) {
      this.th.init(vIn);
      const level = this.high() ? this.vhi : 0;
      if (this.out.edge.target !== level) { this.out.set(c.t, level, true); this.changed = true; }
    } else if (this.th.update(vIn) === true) {
      const wasHigh = this.high();
      this.count = (this.count + 1) % this.div;
      if (this.high() !== wasHigh) { this.out.set(c.t, this.high() ? this.vhi : 0, false); this.changed = true; }
    }
    const iIn = this.lk.current(c), iOut = this.out.current(c, this.t);
    this.pinI = [iIn, iOut, -(iIn + iOut)];
  }
  nextBreakpoint(t: number) { return this.out.edge.nextBreakpoint(t); }
  save() { return [this.count, this.th.state ? 1 : 0]; }
  restore(s: any) {
    if (Array.isArray(s) && s.length === 2) {
      this.count = Math.trunc(s[0]) % this.div;
      this.th.state = s[1] !== 0;
      this.out.hold(this.high() ? this.vhi : 0);
    }
  }
  snap() { return [this.count, this.th.state, this.out.edge.clone()]; }
  unsnap(s: any) { this.count = s[0]; this.th.state = s[1]; this.out.edge = s[2].clone(); }
  extra() { return { count: this.count }; }
}

export const DEVICES: Record<string, DevCtor> = { pfd: Pfd, divider: Divider };
export const DISCRETE = ['pfd', 'divider'];
/** checks.rs dc_info: every pin of a block in one group */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type in DEVICES ? [Array.from({ length: part.pins.length }, (_, pin) => pin)] : null;
}
