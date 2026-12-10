// darr: the ULN2003 / ULN2803 Darlington arrays of crates/bs-engine/src/devices/ext/analog.rs Darr, line for line. Each
// channel: rin from IN to the first base b1, 7.2 k from b1 to the second base b2, 3 k from b2 to GND; Q1 (is 1e-14) from an
// internal collector to b1 / b2, Q2 (is 5e-14) from that collector to b2 / GND, both bf 150, br 1 (common.rs Npn); the
// collector reaches OUT through rc = (vce_sat - 0.771 V) / 0.2 A (the pair alone saturates at 0.771 V at 200 mA); the clamp
// diode OUT -> COM (0.8 V at 100 mA, n 1.8); 200 pF from b1 and 35 nF (the stored base charge) from b2 to GND and 3 pF from
// OUT to b1. W_RATING once when a channel sinks more than imax.
import type { BscPart } from '../../types';
import { Dev, nv, stG, VT, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, CLed, Cap2 } from '../j1/common';
import { Npn, rating, type Wd } from './bcommon';

const PINS: Record<string, string[]> = {
  uln2003: ['in1', 'in2', 'in3', 'in4', 'in5', 'in6', 'in7', 'gnd', 'com', 'out7', 'out6', 'out5', 'out4', 'out3', 'out2', 'out1'],
  uln2803: ['in1', 'in2', 'in3', 'in4', 'in5', 'in6', 'in7', 'in8', 'gnd', 'com', 'out8', 'out7', 'out6', 'out5', 'out4', 'out3', 'out2', 'out1'],
};
/** VCE(sat) of the bare Darlington pair at 200 mA, 5 V input */
const DARL_VSAT_200MA = 0.771;
const names = (part: BscPart) => PINS[part.variant === 'uln2803' ? 'uln2803' : 'uln2003'];

interface Ch { inp: number; out: number; b1: number; b2: number; col: number; q1: Npn; q2: Npn; clamp: CLed; caps: [Cap2, number][] }

class Darr extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  gnd = 0; com = 0; rc = 0.65; rin = 2.7e3; imax = 0.5; warned = false; ch: Ch[] = []; iOut = 0;
  diags: Wd[] = [];
  setup() {
    const part = this.part, pinNames = names(part), channelCount = part.variant === 'uln2803' ? 8 : 7;
    this.gnd = pinNames.indexOf('gnd'); this.com = pinNames.indexOf('com');
    this.rc = Math.max((num(part, 'vce_sat', 0.9) - DARL_VSAT_200MA) / 0.2, 1e-3);
    this.rin = num(part, 'rin', 2.7e3); this.imax = num(part, 'imax', 0.5);
    // a value set on a built part keeps its channels (their junction and charge states): only the values above change
    this.nInternal = 3 * channelCount;
  }
  /** the channels on the internal nodes (they are numbered after setup) */
  chans(): Ch[] {
    if (this.ch.length || !this.internal.length) return this.ch;
    const pinNames = names(this.part), pins = this.n, gndNode = pins[this.gnd], channelCount = this.internal.length / 3;
    for (let channel = 1; channel <= channelCount; channel++) {
      const b1 = this.internal[3 * (channel - 1)], b2 = this.internal[3 * (channel - 1) + 1], col = this.internal[3 * (channel - 1) + 2];
      const inp = pinNames.indexOf(`in${channel}`), outPin = pinNames.indexOf(`out${channel}`), outNode = pins[outPin];
      // Led::new(out, com, 0.8, 0.1, 1.8): is fitted to 0.8 V at 100 mA
      const vThermal = 1.8 * VT;
      this.ch.push({
        inp, out: outPin, b1, b2, col,
        q1: new Npn(col, b1, b2, 1e-14, 150, 1), q2: new Npn(col, b2, gndNode, 5e-14, 150, 1),
        clamp: new CLed(outNode, pins[this.com], 0.1 / Math.exp(0.8 / vThermal), 1.8),
        caps: [[new Cap2(b1, gndNode), 200e-12], [new Cap2(b2, gndNode), 3.5e-8], [new Cap2(outNode, b1), 3e-12]],
      });
    }
    return this.ch;
  }
  stampA(c: Ctx) {
    const pins = this.n, gndNode = pins[this.gnd];
    for (const chan of this.chans()) {
      stG(c, pins[chan.inp], chan.b1, 1 / this.rin); stG(c, chan.b1, chan.b2, 1 / 7.2e3); stG(c, chan.b2, gndNode, 1 / 3e3);
      stG(c, pins[chan.out], chan.col, 1 / this.rc);
      for (const [cap, capValue] of chan.caps) cap.stampA(c, capValue);
    }
  }
  stampZ(c: Ctx) { for (const chan of this.chans()) for (const [cap, capValue] of chan.caps) cap.stampZ(c, capValue); }
  stampNL(c: Ctx) { for (const chan of this.chans()) { chan.q1.stamp(c); chan.q2.stamp(c); chan.clamp.stamp(c); } }
  limitLoad(c: Ctx, _pred: boolean) {
    let lim = false;
    for (const chan of this.chans()) { if (chan.q1.limit(c)) lim = true; if (chan.q2.limit(c)) lim = true; if (chan.clamp.limit(c)) lim = true; }
    return lim;
  }
  converged(c: Ctx) { return this.chans().every(chan => chan.q1.converged(c) && chan.q2.converged(c) && chan.clamp.converged(c)); }
  accept(c: Ctx) {
    const channels = this.chans();
    if (!this.warned) {
      for (const chan of channels) {
        const i = chan.q1.currents(c)[0] + chan.q2.currents(c)[0];
        if (i > this.imax) { this.warned = true; this.diags.push(rating(this.id, 'output current', i, 'A', 'imax', this.imax, c.t)); break; }
      }
    }
    for (const chan of channels) for (const [cap, capValue] of chan.caps) cap.accept(c, capValue);
    this.pins(c);
  }
  lte(c: Ctx, o: LteRec) { for (const chan of this.chans()) for (const [cap, capValue] of chan.caps) cap.rec(c, o, capValue); }
  pins(c: Ctx) {
    const out = this.n.map(() => 0), pins = this.n, gndNode = pins[this.gnd];
    let sinkSum = 0;
    for (const chan of this.chans()) {
      const [ic2, ib2] = chan.q2.currents(c);
      sinkSum += chan.q1.currents(c)[0] + ic2;
      const iin = (nv(c, pins[chan.inp]) - nv(c, chan.b1)) / this.rin, i3k = (nv(c, chan.b2) - nv(c, gndNode)) / 3e3, id = chan.clamp.current(c);
      out[chan.inp] += iin;
      // the collector current through the output resistance
      out[chan.out] += (nv(c, pins[chan.out]) - nv(c, chan.col)) / this.rc + id;
      out[this.com] -= id;
      out[this.gnd] -= ic2 + ib2 + i3k;
    }
    // the remaining imbalance (Q1's emitter current goes into Q2's base) is internal: fixed up exactly
    const imbalance = out.reduce((a, b) => a + b, 0);
    out[this.gnd] -= imbalance;
    this.pinI = out;
    this.iOut = sinkSum;
  }
  /** a turned-down step goes back to the junctions' load points before it */
  snap() { return this.chans().map(chan => [chan.q1.vbe, chan.q1.vbc, chan.q2.vbe, chan.q2.vbc, chan.clamp.vd]); }
  unsnap(s: any) { this.chans().forEach((chan, index) => { [chan.q1.vbe, chan.q1.vbc, chan.q2.vbe, chan.q2.vbc, chan.clamp.vd] = s[index]; }); }
  takeDiags() { const d = this.diags; this.diags = []; return d; }
  /** the readout i_out: the total sink current of all channels */
  extra() { return { i_out: this.iOut }; }
}

export const DEVICES: Record<string, DevCtor> = { darr: Darr };
export const DISCRETE: string[] = [];
/** analog.rs dc_info: every pin in one group */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type === 'darr' ? [Array.from({ length: part.pins.length }, (_, pin) => pin)] : null;
}
