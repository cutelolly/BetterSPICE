// Placing the Advanced op-amp stage: a 5-pin op-amp carrying every datasheet key of the calculator (gbw, gain, pm, slew,
// vos, vos_tc, ib, ios, cmrr_db, psrr_db with vs_nom at the rails, rail_hi / rail_lo, icmr_hi / icmr_lo, rout, isc, cin,
// en, en_fc, inoise; DEVICES.md, op-amp datasheet parameters), the rails as power flags, the source behind Rs, R1, Rf
// with Cf across it (tol and tc1 on both), and the load RL with CL behind Riso. Or, with a library part in use, the part
// with its catalog model (p.modelId) and the same network. Drawn with library symbols and wires. The AC check: the gain
// in the passband and the −3 dB point of V(OUT) against the calculator's nodal model.
import type { Op } from '../../../editor/docops';
import type { CalcOpen } from '../../types';
import { eng, db } from '../analog-lib';
import { Draw } from '../analog-draw';
import { riseTime, oaWorstDC, type OpampResult } from './model';

type Pt = [number, number];
const p6 = (x: number) => +x.toPrecision(6);

/** the op-amp's keys in the engine's units (vos_tc in µV/°C, en in nV/√Hz, inoise in pA/√Hz) */
export function opampKeys(r: OpampResult): Record<string, number> {
  const o = r.o;
  return {
    gbw: p6(o.gbw), gain: p6(r.A0), ...(o.pm < 89.5 ? { pm: p6(o.pm) } : {}), slew: p6(o.sr), vos: p6(o.vos), vos_tc: p6(o.tcvos * 1e6), ib: p6(o.ib), ios: p6(o.ios),
    cmrr_db: p6(o.cmrr), psrr_db: p6(o.psrr), vs_nom: p6(o.vp - o.vn), rail_hi: p6(o.swHi), rail_lo: p6(o.swLo), icmr_hi: p6(o.icmHi), icmr_lo: p6(o.icmLo),
    rout: p6(Math.max(o.ro, 1e-3)), isc: p6(o.isc), ...(o.cin > 0 ? { cin: p6(o.cin) } : {}), en: p6(o.en * 1e9), en_fc: p6(o.fce), inoise: p6(o.inn * 1e12),
  };
}

/** What the placed source is: 'sin' a 1 kHz sine (the AC run), 'step' a small step then a full-swing step (the
 *  transient run), 'worst' a DC input of the input peak for the worst-case run (R1 and Rf with their tolerance, the
 *  op-amp's offset as vos_max, the bias currents off, every other part exact). */
export type Src = 'sin' | 'step' | 'worst';
/** the four step segments of the placed step run: [small low, small high, full low, full high], each Tend long */
export function stepPoints(r: OpampResult): [number, number][] {
  const o = r.o, T = r.Tend, tr = T / 1e4, a = o.vinPk * 0.01, A = o.vinPk, v = o.vdc;
  return [[0, v - a], [T, v - a], [T + tr, v + a], [2 * T, v + a], [2 * T + tr, v - A], [3 * T, v - A], [3 * T + tr, v + A], [4 * T, v + A]].map(([x, y]) => [p6(x), p6(y)] as [number, number]);
}

/** the placed stage; `model`: the library part's catalog id (the vendor model replaces the generic keys) */
/** a library part placed as its vendor model: the catalog id, the pin map from the op-amp's pins to the subcircuit's
 *  nodes (its fit's, else by the pin names, as the library places it) and the live-view values fitted from it */
export interface ModelRef { id: string; pinmap?: number[] | null; fit?: Record<string, any> | null }
export function placeOps(r: OpampResult, o0: Pt, model?: string | ModelRef | null, src: Src = 'sin'): Op[] {
  const mref: ModelRef | null = typeof model === 'string' ? { id: model } : model ?? null;
  const o = r.o, d = new Draw('OA'), c: Pt = [o0[0] + 26, o0[1] + 12], u = (dx: number, dy: number): Pt => [c[0] + dx, c[1] + dy];
  const worst = src === 'worst', dist = o.dist === 'uniform' ? 'uniform' : 'gauss';
  const rx = (_x: number) => ({ tol: p6(o.rtol), tolDist: dist as any, tc1: p6(o.tcr * 1e-6) });
  // in the worst-case run only the parts the calculator varies have a tolerance (a resistor without one is 1 %)
  const fixed: Record<string, number> = worst ? { tol: 0 } : {};
  const keys = mref ? { ...(mref.fit ?? {}), modelId: mref.id, ...(mref.pinmap ? { pinmap: mref.pinmap } : {}) } : worst ? { ...Object.fromEntries(Object.entries(opampKeys(r)).filter(([k]) => k !== 'cmrr_db' && k !== 'psrr_db')), vos: 0, vos_max: p6(o.vos), ib: 0, ios: 0 } : opampKeys(r);
  d.part('U_OA', 'opamp', c, 0, keys, [u(-3, 1), u(-3, -1), u(3, 0), u(0, -2), u(0, 2)], '5pin');
  // rails
  d.w(u(0, -2), u(0, -4)); d.raw({ op: 'power', net: 'VPOS_OA', at: u(0, -4), v: p6(o.vp) } as Op, u(0, -4));
  d.w(u(0, 2), u(0, 4)); d.raw({ op: 'power', net: 'VNEG_OA', at: u(0, 4), rot: 2, v: p6(o.vn) } as Op, u(0, 4));
  // output, Riso, load
  d.w(u(3, 0), u(6, 0));
  let L = u(6, 0);
  if (o.riso > 0) { d.rc('R', 'RISO_OA', u(8, 0), false, o.riso, fixed); L = u(10, 0); }
  const xl = L[0] + 3;
  d.w(L, [xl, L[1]]);
  d.rc('R', 'RL_OA', [xl, L[1] + 3], true, o.rl, fixed); d.w([xl, L[1]], [xl, L[1] + 1]); d.gnd([xl, L[1] + 5]);
  if (o.cl > 0) { d.rc('C', 'CL_OA', [xl + 4, L[1] + 3], true, o.cl, fixed); d.w([xl, L[1]], [xl + 4, L[1]], [xl + 4, L[1] + 1]); d.gnd([xl + 4, L[1] + 5]); }
  const out: Pt = [xl, L[1]];
  // feedback over the top: Rf, and Cf across it
  d.rc('R', 'RF_OA', u(0, -8), false, r.rf, rx(r.rf)); d.w(u(6, 0), u(6, -8), u(2, -8)); d.w(u(-2, -8), u(-6, -8), u(-6, -1), u(-3, -1));
  if (o.cf > 0) { d.rc('C', 'CF_OA', u(0, -11), false, o.cf, fixed); d.w(u(-6, -8), u(-6, -11), u(-2, -11)); d.w(u(2, -11), u(6, -11), u(6, -8)); }
  const srcP = src === 'step' ? { type: 'vpwl', p: { points: stepPoints(r) } } : worst ? { type: 'vdc', p: { v: p6(o.vinPk) } } : { type: 'vsin', p: { amp: p6(o.vinPk), freq: 1000 } };
  const src0 = (at: Pt) => { d.part('V_IN_OA', srcP.type, at, 0, srcP.p, [[at[0], at[1] - 2], [at[0], at[1] + 2]]); d.gnd([at[0], at[1] + 2]); return [at[0], at[1] - 2] as Pt; };
  let vin: Pt;
  if (r.m === 'noninv') {
    d.w(u(-6, -1), u(-6, 0)); d.rc('R', 'R1_OA', u(-6, 2), true, r.r1, rx(r.r1)); d.gnd(u(-6, 4));
    d.w(u(-3, 1), u(-4, 1), u(-4, 9), u(-8, 9));
    if (o.rs > 0) { d.rc('R', 'RS_OA', u(-10, 9), false, o.rs, fixed); vin = src0(u(-16, 11)); d.w(vin, u(-12, 9)); }
    else { vin = src0(u(-10, 11)); d.w(vin, u(-10, 9), u(-8, 9)); }
  } else if (r.m === 'inv') {
    d.rc('R', 'R1_OA', u(-12, -3), false, r.r1, rx(r.r1)); d.w(u(-10, -3), u(-6, -3));
    if (o.rs > 0) { d.rc('R', 'RS_OA', u(-18, -3), false, o.rs, fixed); d.w(u(-16, -3), u(-14, -3)); vin = src0(u(-24, -1)); d.w(vin, u(-20, -3)); }
    else { vin = src0(u(-18, -1)); d.w(vin, u(-14, -3)); }
    d.w(u(-3, 1), u(-4, 1));
    if (o.rcomp > 0) { d.rc('R', 'RP_OA', u(-4, 3), true, o.rcomp, fixed); d.gnd(u(-4, 5)); } else d.gnd(u(-4, 1));
  } else {
    // difference: the − input through R1 + Rs to ground (its source at 0 V), the + input from the source through Rs and
    // R3 = R1, with R4 = Rf to ground
    d.w(u(-6, -1), u(-6, 0)); d.rc('R', 'R1_OA', u(-6, 2), true, r.r1e, rx(r.r1e)); d.gnd(u(-6, 4));
    d.w(u(-3, 1), u(-4, 1), u(-4, 9));
    d.rc('R', 'R4_OA', u(-4, 11), true, r.rf, rx(r.rf)); d.gnd(u(-4, 13));
    d.rc('R', 'R3_OA', u(-8, 9), false, r.r1, rx(r.r1)); d.w(u(-6, 9), u(-4, 9));
    if (o.rs > 0) { d.rc('R', 'RS_OA', u(-14, 9), false, o.rs, fixed); d.w(u(-12, 9), u(-10, 9)); vin = src0(u(-20, 11)); d.w(vin, u(-16, 9)); }
    else { vin = src0(u(-14, 11)); d.w(vin, u(-14, 9), u(-10, 9)); }
  }
  return [...d.ops, ...d.wires(),
    { op: 'label', name: 'OUT', at: out }, { op: 'probe', probe: { label: 'V out', kind: 'v', at: out } },
    { op: 'probe', probe: { label: 'V in', kind: 'v', at: vin } }];
}

/** the frequency the passband gain is checked at: well below the −3 dB point */
export const fLow = (r: OpampResult) => +Math.min(1000, r.f3 / 100).toPrecision(3);
export function placeOpen(r: OpampResult): CalcOpen {
  const gdb = db(Math.abs(r.h0)), fl = fLow(r);
  return {
    view: 'split',
    analysis: { kind: 'ac', args: { source: 'V_IN_OA', fStart: fl, fStop: p6(Math.max(r.o.gbw * 3, r.f3 * 30)), ppd: 40 } },
    measurements: [
      { name: 'Gain', kind: 'gain', signal: 'V(OUT)', min: +(gdb - 0.1).toFixed(3), max: +(gdb + 0.1).toFixed(3), args: { at: fl } },
      { name: 'Bandwidth', kind: 'bw3db', signal: 'V(OUT)', min: p6(r.f3 * 0.97), max: p6(r.f3 * 1.03) },
    ],
    note: `Placed the stage with the op-amp's datasheet values and ran the AC analysis. The gain must read ${gdb.toFixed(2)} dB and the −3 dB point ${eng(r.f3, 'Hz')}.`,
  };
}

/** the step run: the small step's overshoot and the full step's 10-90 % time against the calculator's macro-model */
export function stepOpen(r: OpampResult): CalcOpen {
  const T = r.Tend, os = r.stS.os * 100, rise = riseTime(r.stepL);
  return {
    view: 'split', analysis: { kind: 'tran', args: { stop: p6(4 * T), maxStep: p6(T / 400) } },
    measurements: [
      { name: 'Overshoot, small step', kind: 'overshoot', signal: 'V(OUT)', min: +Math.max(0, os - 5).toFixed(2), max: +(os + 5).toFixed(2), args: { from: p6(T * 0.999), to: p6(2 * T) } },
      { name: r.g < 0 ? 'Fall 90-10 %, full step' : 'Rise 10-90 %, full step', kind: r.g < 0 ? 'fall' : 'rise', signal: 'V(OUT)', min: p6(rise * 0.85), max: p6(rise * 1.15), args: { from: p6(3 * T * 0.9999), to: p6(4 * T) } },
    ],
    note: `Placed the stage with a ${eng(0.02 * r.o.vinPk, 'V')} step at ${eng(T, 's')} and a ${eng(2 * r.o.vinPk, 'V')} step at ${eng(3 * T, 's')}. The small step must overshoot ${os.toFixed(1)} % and the full step rise in ${eng(rise, 's')}.`,
  };
}
/** the worst-case run: the output at a DC input of the input peak over every corner of R1, Rf (R3, R4) and Vos */
export function worstOpen(r: OpampResult): CalcOpen {
  const w = oaWorstDC(r), m = 1e-3 * Math.max(Math.abs(w.max - w.min), Math.abs(w.nom) * 1e-3);
  return {
    view: 'split', analysis: { kind: 'tol', args: { mode: 'worst', base: 'op', runs: 200, seed: 1 } },
    measurements: [{ name: 'Output, worst case', kind: 'value', signal: 'V(OUT)', min: p6(w.min - m), max: p6(w.max + m) }],
    note: `Placed the stage with ${eng(w.vin, 'V')} DC in, R1 and Rf at ±${r.o.rtol} % and the offset at ±${eng(r.o.vos, 'V')} (bias currents off), and ran the worst case. OUT must stay within ${eng(w.min, 'V', 5)} to ${eng(w.max, 'V', 5)}.`,
  };
}

/** the AC run of the stage placed with a library part's vendor model: the passband gain against the calculator (the
 *  model's offset and finite gain are in it), the −3 dB point measured and shown, without a limit: the vendor model's
 *  poles are its own */
export function modelOpen(r: OpampResult, mpn: string): CalcOpen {
  const gdb = db(Math.abs(r.h0)), fl = fLow(r);
  return {
    view: 'split',
    analysis: { kind: 'ac', args: { source: 'V_IN_OA', fStart: fl, fStop: p6(Math.max(r.o.gbw * 3, r.f3 * 30)), ppd: 40 } },
    measurements: [
      { name: 'Gain', kind: 'gain', signal: 'V(OUT)', min: +(gdb - 0.1).toFixed(3), max: +(gdb + 0.1).toFixed(3), args: { at: fl } },
      { name: 'Bandwidth', kind: 'bw3db', signal: 'V(OUT)' },
    ],
    note: `Placed the stage with the vendor model of ${mpn} and ran the AC analysis. The gain must read ${gdb.toFixed(2)} dB. The calculator's −3 dB point from the catalog figures is ${eng(r.f3, 'Hz')}.`,
  };
}
