// xo: oscillator modules, crates/bs-engine/src/devices/ext/osc.rs Xo line for line (variants xo, mems: a square wave,
// tcxo: a clipped sine of vpp around VDD / 2, vcxo: a square wave pulled by VC). Pins EN (vcxo: VC), GND, OUT, VDD. The
// output is a source between the module's own supply pins, i(out) = gout (V(OUT) - s V(VDD) - (1 - s) V(GND) - off), its
// current taken from VDD (fraction s) and GND (1 - s), gout 1 / rout while running, 1 nS when off. Enabled while VDD - GND
// >= vdd_min and EN above half the supply (en_mode 1, EN pulled up by 100 kOhm; vcxo has VC with 1 MOhm to GND instead), the
// change located as an event; the output starts `startup` after it is enabled (at once at the DC point), each half period
// a breakpoint, the period sampled again at every rising edge with the rms period jitter (a 64-bit LCG seeded from the
// part id, Box-Muller). The supply draws idd (off: 1 %) behind tanh(V / 0.2). W_SUPPLY when VDD is below vdd_min.
import type { BscPart } from '../../types';
import { Dev, nv, at, row, stG, stI, Edge, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, supplyWarn } from '../j1/common';
import type { Wd } from './bcommon';

const VARIANTS = ['xo', 'tcxo', 'vcxo', 'mems'];
type Kind = 'square' | 'tcxo' | 'vcxo';
const M64 = (1n << 64n) - 1n;

class Xo extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; perStep = true; rust = true;
  ok = true; built = false; kind: Kind = 'square';
  freq = 25e6; vddMin = 1.6; idd = 5e-3; duty = 0.5; rout = 30; startup = 2e-3; enMode = true; vpp = 0.8; pull = 100; jitter = 0;
  rng = 0n; edge = new Edge(0, 2e-9);
  on = false; tOn = 0; running = false; tNext = Infinity; period = 1 / 25e6; phase0 = 0; tAcc = 0; warned = false;
  diags: Wd[] = [];
  setup() {
    const prev = this.built && this.ok ? this.save() : null;
    const part = this.part, variantName = part.variant;
    this.loadDiags = [];
    if (variantName !== undefined && !VARIANTS.includes(variantName)) {
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (xo) variant ${variantName} is unknown. Allowed values: ${VARIANTS.join(', ')}.`, fix: `Set ${this.id} variant to one of ${VARIANTS.join(', ')}.` }];
      this.ok = false; this.open = true; return;
    }
    if (this.n.length !== 4) {
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for xo with ${this.n.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      this.ok = false; this.open = true; return;
    }
    this.ok = true;
    this.kind = variantName === 'tcxo' ? 'tcxo' : variantName === 'vcxo' ? 'vcxo' : 'square';
    this.freq = num(part, 'freq', 25e6) * (1 + num(part, 'ppm', 0) * 1e-6);
    this.vddMin = num(part, 'vdd_min', 1.6); this.idd = num(part, 'idd', 5e-3); this.duty = num(part, 'duty', 0.5); this.rout = num(part, 'rout', 30);
    this.startup = num(part, 'startup', 2e-3); this.enMode = num(part, 'en_mode', 1) >= 0.5; this.vpp = num(part, 'vpp', 0.8); this.pull = num(part, 'pull', 100);
    const jitterRaw = num(part, 'jitter', 0); this.jitter = Number.isNaN(jitterRaw) ? 0 : Math.max(jitterRaw, 0);
    // FNV-1a style fold over the id's UTF-8 bytes, wrapping
    let hash = 0x9E3779B97F4A7C15n;
    for (const byte of new TextEncoder().encode(this.id)) hash = ((hash ^ BigInt(byte)) * 0x100000001B3n) & M64;
    this.rng = hash;
    this.edge = new Edge(0, num(part, 'tr', 2e-9));
    this.on = false; this.tOn = 0; this.running = false; this.tNext = Infinity; this.period = 1 / this.freq; this.phase0 = 0; this.tAcc = 0;
    this.warned = false; this.diags = [];
    // a value set on a built module rebuilds it with its state (Xo has no update: live.rs edit keeps save / restore)
    if (prev) this.restore(prev);
    this.built = true;
  }
  vdd(c: Ctx) { return nv(c, this.n[3]) - nv(c, this.n[1]); }
  enabled(c: Ctx) {
    const vdd = this.vdd(c);
    const en = this.kind === 'vcxo' || !this.enMode || nv(c, this.n[0]) - nv(c, this.n[1]) > 0.5 * vdd;
    return vdd >= this.vddMin && en;
  }
  /** the output level 0 .. 1 of the source at t */
  s(t: number) { return !this.running ? 0.5 : this.kind === 'tcxo' ? 0.5 : this.edge.value(t); }
  /** a standard normal sample (Box-Muller on the 64-bit LCG) */
  gauss() {
    const u = () => {
      this.rng = (this.rng * 6364136223846793005n + 1442695040888963407n) & M64;
      return (Number(this.rng >> 11n) + 0.5) / 2 ** 53;
    };
    const u1 = u(), u2 = u();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }
  freqNow(c: Ctx) {
    if (this.kind !== 'vcxo') return this.freq;
    const vdd = Math.max(this.vdd(c), 1e-3), vc = nv(c, this.n[0]) - nv(c, this.n[1]);
    return this.freq * (1 + this.pull * 1e-6 * (vc - 0.5 * vdd) / (0.5 * vdd));
  }
  nextPeriod(c: Ctx) {
    const nominal = 1 / this.freqNow(c);
    return this.jitter > 0 ? Math.max(nominal + this.jitter * this.gauss(), 0.5 * nominal) : nominal;
  }
  /** (gout, s, off) of the output at t */
  drive(t: number): [number, number, number] {
    if (!(this.on && this.running)) return [1e-9, 0.5, 0];
    if (this.kind === 'tcxo') return [1 / this.rout, 0.5, 0.5 * this.vpp * Math.sin(2 * Math.PI * this.freq * (t - this.phase0))];
    return [1 / this.rout, this.s(t), 0];
  }
  pinG() { return this.kind === 'vcxo' ? 1e-6 : 1e-5; }
  stampA(c: Ctx) {
    if (!this.ok) return;
    const [, gnd, out, vddNode] = this.n, [gout, s] = this.drive(c.t);
    const rows = [out, vddNode, gnd], w = [1, -s, -(1 - s)], jr = [gout, -gout * s, -gout * (1 - s)];
    for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) at(c, row(rows[r]), row(rows[k]), w[r] * jr[k]);
    // EN internal pull-up (100 k) to VDD / VC input (1 M) to GND
    stG(c, this.n[0], this.kind === 'vcxo' ? gnd : vddNode, this.pinG());
  }
  stampZ(c: Ctx) {
    if (!this.ok) return;
    const [gout, s, off] = this.drive(c.t);
    if (off === 0) return;
    const i0 = -gout * off, nodes = [this.n[2], this.n[3], this.n[1]], w = [1, -s, -(1 - s)];
    for (let r = 0; r < 3; r++) if (nodes[r] > 0) c.z[nodes[r] - 1] -= w[r] * i0;
  }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    // the supply current, smooth at low voltage
    const vddNode = this.n[3], gndNode = this.n[1], vSupply = nv(c, vddNode) - nv(c, gndNode), idd = this.on ? this.idd : this.idd * 0.01;
    const tanhV = Math.tanh(vSupply / 0.2), gSupply = idd * (1 - tanhV * tanhV) / 0.2;
    stG(c, vddNode, gndNode, gSupply); stI(c, vddNode, gndNode, idd * tanhV - gSupply * vSupply);
  }
  event(c: Ctx) { return this.ok && !c.dc && this.enabled(c) !== this.on; }
  accept(c: Ctx) {
    if (!this.ok) return;
    const t = c.t;
    this.tAcc = t;
    let ch = false;
    const en = this.enabled(c);
    if (en !== this.on) {
      this.on = en; this.tOn = t; this.running = false;
      this.tNext = en ? t + (c.dc ? 0 : this.startup) : Infinity;
      ch = true;
      const vdd = this.vdd(c);
      if (!en && !this.warned && vdd < this.vddMin && vdd > 0.2) { this.warned = true; this.diags.push({ ...supplyWarn(this.id, vdd, this.vddMin, Infinity), time: t }); }
    }
    if (!c.dc) {
      const eps = 1e-15 + t * 1e-13;
      if (this.on && t >= this.tNext - eps) {
        if (!this.running) {
          this.running = true; this.phase0 = t; this.period = 1 / this.freqNow(c);
          const freshEdge = new Edge(0, this.edge.tr); freshEdge.t0 = -1; this.edge = freshEdge;
        }
        if (this.kind === 'tcxo') this.tNext = Infinity;
        else {
          // toggle: high for duty T, low for the rest; the period sampled again at each rising edge
          const high = this.edge.target < 0.5;
          if (high) this.period = this.nextPeriod(c);
          this.edge.go(t, high ? 1 : 0);
          this.tNext = t + (high ? this.duty : 1 - this.duty) * this.period;
        }
        ch = true;
      }
    }
    if (ch) this.changed = true;
    this.pins(c);
  }
  pins(c: Ctx) {
    const [, gnd, out, vddNode] = this.n, [gout, s, off] = this.drive(this.tAcc);
    const i = gout * (nv(c, out) - s * nv(c, vddNode) - (1 - s) * nv(c, gnd) - off);
    const idd = (this.on ? this.idd : this.idd * 0.01) * Math.tanh(this.vdd(c) / 0.2);
    const ip = (nv(c, this.n[0]) - nv(c, this.kind === 'vcxo' ? gnd : vddNode)) * this.pinG();
    const pinCurrents = [ip, -(1 - s) * i - idd, i, -s * i + idd];
    if (this.kind === 'vcxo') pinCurrents[1] -= ip; else pinCurrents[3] -= ip;
    this.pinI = pinCurrents;
  }
  nextBreakpoint(t: number) { return Math.min(this.tNext > t ? this.tNext : Infinity, this.edge.nextBreakpoint(t)); }
  maxStep() { return this.kind === 'tcxo' ? 1 / (40 * this.freq) : Infinity; }
  // a topology edit must not restart the oscillator (start-up time, phase)
  save() { const e = this.edge; return this.ok ? [this.on ? 1 : 0, this.tOn, this.running ? 1 : 0, this.tNext, this.period, this.phase0, e.from, e.target, e.t0, this.warned ? 1 : 0] : null; }
  restore(s: any) {
    if (!this.ok || !Array.isArray(s) || s.length < 10) return;
    const [onFlag, tOnSaved, runningFlag, nextBreak, periodSaved, phaseSaved, fromLevel, targetLevel, edgeT0, warnedFlag] = s;
    this.on = onFlag !== 0; this.tOn = tOnSaved; this.running = runningFlag !== 0; this.tNext = nextBreak; this.period = periodSaved; this.phase0 = phaseSaved;
    const restoredEdge = new Edge(0, this.edge.tr); restoredEdge.from = fromLevel; restoredEdge.target = targetLevel; restoredEdge.t0 = edgeT0; this.edge = restoredEdge;
    this.warned = warnedFlag !== 0;
  }
  // the states change only at accept: a turned-down step has nothing of the module to undo
  snap() { return null; }
  unsnap(_s: any) {}
  takeDiags() { const d = this.diags; this.diags = []; return d; }
  extra() { return { f: this.running ? 1 / this.period : 0 }; }
}

export const DEVICES: Record<string, DevCtor> = { xo: Xo };
export const DISCRETE = ['xo'];
/** osc.rs dc_info: every pin in one group (EN optional) */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type === 'xo' ? [[0, 1, 2, 3]] : null;
}
