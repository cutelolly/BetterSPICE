// The circuits the time constant Advanced view places and what their run measures.
// RC: step source (with the source resistance), R, and C with the leakage, the DC-bias curve the model integrates and tol.
// RL: supply, coil (ind with dcr and dcr_tc 0.0039), a switch (vswitch) driven by a pulse that opens it, and the clamp across
// the coil (diode, diode + zener, or resistor). Drawn with library symbols and wires on pins and wire ends, one ground.
import type { Op } from '../../../editor/docops';
import type { CalcContext, CalcOpen } from '../../types';
import { ladderOps } from '../../lib/ladder';
import { biasLeft, DIEL } from '../timing/common';
import { baseSetup, tolOpen } from '../timing/tolrun';

type Pt = [number, number];
const r6 = (x: number) => +x.toPrecision(6);

export function placeRC(r: any, ctx: CalcContext): Op[] {
  const p = r.s.p, d = r.s.d, tau = r.real.tau, up = r.up;
  const T = r6(1000 * tau);
  const src = up ? { v1: d.v0, v2: d.v1 } : { v1: d.v1, v2: 0 };
  const ops = ladderOps({
    source: { id: 'V1', type: 'vpulse', p: { ...src, delay: r6(tau * 0.05), rise: r6(tau * 1e-4), fall: r6(tau * 1e-4), width: T / 2, period: T } },
    rs: p.rs > 0 ? p.rs : undefined,
    els: [{ at: 'series', t: 'R', v: r6(p.r), id: 'R1' }, { at: 'shunt', t: 'C', v: r6(p.c), id: 'C1' }],
  }, ctx.placeAt);
  return ops.map(o => {
    if (o.op !== 'add') return o;
    const id = o.part.id ?? '', q: any = { ...(o.part.p ?? {}) };
    if (id === 'R1') q.tol = p.rtol;
    if (id === 'C1') {
      q.tol = p.ctol;
      if (p.rleak > 0) q.rleak = p.rleak;
      if (DIEL[p.diel].bias) q.cbias = [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5].map(k => k * p.vr).filter(v => v <= 1.5 * p.vr).map(v => [r6(v), r6(biasLeft(v, p.vr, p.pkg))]);
    }
    return { ...o, part: { ...o.part, p: q } } as Op;
  });
}
export function openRC(r: any): CalcOpen {
  const tau = r.real.tau, tr = r.tr[1], kind = r.up ? 'rise' : 'fall', pad = 0.03;
  return { view: 'split', analysis: { kind: 'tran', args: { stop: r6(12 * tau), maxStep: r6(tau / 200) } }, measurements: [
    { name: r.up ? 'Rise time 10 to 90 %' : 'Fall time 90 to 10 %', kind, signal: 'V(OUT)', min: r6(tr * (1 - pad)), max: r6(tr * (1 + pad)) },
  ] };
}

export function placeRL(r: any, ctx: CalcContext): Op[] {
  const L = r.s.l, [X, Y] = ctx.placeAt, ops: Op[] = [];
  const wire = (a: Pt, b: Pt) => { if (a[0] !== b[0] || a[1] !== b[1]) ops.push({ op: 'wire', a, b }); };
  const add = (id: string, type: string, at: Pt, rot = 0, p?: Record<string, any>, variant?: string) => ops.push({ op: 'add', part: { id, type, at, rot, p, ...(variant ? { variant } : {}) } });
  const YB = Y + 18, XL = X + 8, XC = X + 12, XS = X + 20, XV = X + 15, XK = X + 18, YN = Y + 12;
  // the clamp diode drops the model's Vd at the coil current: is = I0 exp(-Vd / Vt), no series resistance
  const dp = { is: +(r.I0 * Math.exp(-L.vd / 0.025852)).toPrecision(4), n: 1, rs: 0 };
  const T = r6(1000 * r.tau), tOff = r6(6 * r.tau);
  // supply on the left, rail on top, ground rail at the bottom
  add('V1', 'vdc', [X, Y + 4], 0, { v: L.vs });
  wire([X, Y], [X, Y + 2]); wire([X, Y + 6], [X, YB]);
  add('GND1', 'gnd', [X, YB]);
  wire([X, Y], [XL, Y]); wire([XL, Y], [XC, Y]);
  // the coil: winding resistance and its copper coefficient; the series R joins it
  add('L1', 'ind', [XL, Y + 4], 1, { l: L.l, dcr: L.dcr + L.rext, dcr_tc: 0.0039 });
  wire([XL, Y], [XL, Y + 2]); wire([XL, Y + 6], [XL, YN]);
  // the clamp from the switch node up to the rail
  if (L.clamp === 'res') {
    add('RC1', 'res', [XC, Y + 4], 1, { r: L.roff });
    wire([XC, Y], [XC, Y + 2]); wire([XC, Y + 6], [XC, YN]);
  } else if (L.clamp === 'diode') {
    add('D1', 'diode', [XC, Y + 4], 3, dp);
    wire([XC, Y], [XC, Y + 2]); wire([XC, Y + 6], [XC, YN]);
  } else {
    add('D1', 'diode', [XC, Y + 4], 3, dp);
    add('Z1', 'diode', [XC, Y + 10], 1, { is: 1e-14, n: 1, rs: 0, bv: L.vz, ibv: 1e-3 }, 'zener');
    wire([XC, Y], [XC, Y + 2]); wire([XC, Y + 6], [XC, Y + 8]);
  }
  wire([XL, YN], [XC, YN]); wire([XC, YN], [XS, YN]);
  // the switch (a, b vertical, control on the left) and its pulse
  add('S1', 'vswitch', [XS, Y + 14], 1, { von: 3, voff: 1, ron: 0.01, roff: 1e9 });
  wire([XS, YN], [XS, Y + 12]); wire([XS, Y + 16], [XS, YB]);
  add('VC1', 'vpulse', [XV, Y + 16], 0, { v1: 5, v2: 0, delay: tOff, rise: r6(r.tau * 1e-4), fall: r6(r.tau * 1e-4), width: T, period: 2 * T });
  wire([XV, Y + 14], [XV, Y + 13]); wire([XV, Y + 13], [XK, Y + 13]);
  wire([XK, Y + 15], [XK, YB]);
  wire([X, YB], [XV, YB]); wire([XV, YB], [XK, YB]); wire([XK, YB], [XS, YB]);
  ops.push({ op: 'label', name: 'SW', at: [XS, YN] });
  ops.push({ op: 'probe', probe: { label: 'V SW', kind: 'v', at: [XS, YN] } });
  return ops;
}
export function openRL(r: any): CalcOpen {
  const L = r.s.l, tOff = 6 * r.tau, vpk = r.sel.vpk, pad = 0.04;
  return { view: 'split', analysis: { kind: 'tran', args: { stop: r6(tOff + Math.min(Math.max(r.sel.tRel * 4, r.tau), 20 * r.tau)), maxStep: r6(Math.min(r.tau, r.sel.tRel) / 200) } }, measurements: [
    { name: 'Switch peak at turn-off', kind: 'max', signal: 'V(SW)', min: r6(vpk * (1 - pad)), max: r6(vpk * (1 + pad)), args: { from: tOff * 0.9 } },
  ], note: `Switch opens at ${r6(tOff)} s. With the ${L.clamp} clamp the switch node should peak near ${r6(vpk)} V.` };
}

/** the tolerance run of the RC: R and C carry tol, Monte Carlo of the 10 to 90 % time against the calculator's corner band (tolerance and temperature) */
export function tolOpsRC(r: any, ctx: CalcContext): Op[] {
  const a = openRC(r).analysis!.args as Record<string, any>;
  return [...placeRC(r, ctx), baseSetup('tran', { stop: a.stop, maxStep: a.maxStep })];
}
export function tolOpenRC(r: any, runs = 100): CalcOpen {
  const tr = r.tr[1], m = openRC(r).measurements![0];
  return tolOpen('tran', runs, [{ ...m, name: (r.up ? 'Rise time' : 'Fall time') + ' against the tau band', min: r6(tr * r.kmin), max: r6(tr * r.kmax) }], `Monte Carlo of R and C tolerances, ${runs} runs, against the band the calculator gives for tolerance and temperature.`);
}
