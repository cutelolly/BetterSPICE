// Wire Advanced view: the circuits it places and the numbers its Verify tab compares.
import type { Op as EditOp } from '../../../editor/docops';
import type { CalcContext, CalcOpen } from '../../types';
import { eng, degC } from '../pcbphys';
import { seriesParts, copperRes, seriesMeasures, p6 } from '../pcbplace';
import type { VRow } from '../pcbui';
import { engineRacWire, type WResult } from './model';

/** R_WIRE with the copper tempco at the conductor temperature, in series with the selected wire */
export function wireSeriesOps(r: WResult, ctx: CalcContext): EditOp[] | null {
  return seriesParts(ctx, [copperRes('R_WIRE', r.R / (1 + 0.00393 * (r.Tc - 20)), r.Tc)]);
}
/** a source, the suggested fast fuse and a resistor that sets the fault current: the fuse opens at about 0.7 irated² / If² */
export function faultTestOps(r: WResult, at: [number, number]): EditOp[] {
  const [X, Y] = at, W = r.W, Vs = Math.max(W.Vs, 1), Rf = Math.max(Vs / W.If - 0.1 / Math.pow(r.fuse, 1.3), 1e-4); // the fuse's own cold resistance is part of the loop
  return [
    { op: 'add', part: { type: 'vdc', id: 'V1', pins: [[X, Y + 2], [X, Y + 6]] as any, p: { v: Vs } } },
    { op: 'add', part: { type: 'fuse', id: 'F1', variant: 'fast', pins: [[X + 4, Y + 2], [X + 8, Y + 2]] as any, p: { irated: r.fuse } } },
    { op: 'add', part: { type: 'res', id: 'R_FAULT', pins: [[X + 12, Y + 2], [X + 12, Y + 6]] as any, p: { r: Rf } } },
    { op: 'wire', a: [X, Y + 2], b: [X + 4, Y + 2] },
    { op: 'wire', a: [X + 8, Y + 2], b: [X + 12, Y + 2] },
    { op: 'wire', a: [X, Y + 6], b: [X, Y + 8] },
    { op: 'wire', a: [X, Y + 8], b: [X + 12, Y + 8] },
    { op: 'wire', a: [X + 12, Y + 6], b: [X + 12, Y + 8] },
    { op: 'add', part: { type: 'gnd', id: 'GND1', pins: [[X + 6, Y + 8]] as any } },
    { op: 'probe', probe: { label: 'I F1', kind: 'i', part: 'F1' } as any },
  ];
}
/** the operating point of the circuit the wire sits in: its current against the design current, its drop against the calculator's */
export function wireSeriesOpen(r: WResult): CalcOpen {
  return { view: 'split', analysis: { kind: 'op', args: {} }, measurements: seriesMeasures('Wire', 'R_WIRE', r.W.I, r.R), note: 'The wire is in the circuit as R_WIRE at its conductor temperature. The Measurements panel checks its current and drop against the calculator.' };
}
/** the fault run: the fuse carries the fault current, is still closed at 0.6 of the calculator's opening time, open at 1.4 of it and before the insulation limit */
export function faultOpen(r: WResult): CalcOpen {
  const stop = Math.max(5 * r.tFuse, 1e-3), I = r.W.If, tIns = Math.min(r.tIns, stop * 0.999);
  return {
    view: 'split',
    analysis: { kind: 'tran', args: { stop: p6(stop), maxStep: p6(r.tFuse / 200) } },
    measurements: [
      { name: 'Fault current', kind: 'at', signal: 'I(F1)', args: { at: p6(r.tFuse * 0.2) }, min: p6(I * 0.9), max: p6(I * 1.1) },
      { name: 'Fuse still closed', kind: 'at', signal: 'I(F1)', args: { at: p6(r.tFuse * 0.6) }, min: p6(I * 0.5), max: p6(I * 1.1) },
      { name: 'Fuse open', kind: 'at', signal: 'I(F1)', args: { at: p6(r.tFuse * 1.4) }, min: -p6(I * 0.1), max: p6(I * 0.1) },
      { name: 'Open before the insulation limit', kind: 'at', signal: 'I(F1)', args: { at: p6(tIns) }, min: -p6(I * 0.1), max: p6(I * 0.1) },
    ],
    note: `Placed the ${r.fuse} A fast fuse and ran the transient. It must open at about ${eng(r.tFuse, 's')}, before the ${eng(r.tIns, 's')} insulation limit.`,
  };
}
export function wireVerify(r: WResult): VRow[] {
  const W = r.W, rEng = engineRacWire(r);
  return [
    { check: 'Drop at ' + eng(W.I, 'A'), calc: eng(r.drop, 'V'), sim: eng(r.drop, 'V'), st: 'ok', how: 'R_WIRE in series, r at 20 °C, tc1 0.00393, temp = conductor temperature. Operating point' },
    { check: `R at ${eng(W.f, 'Hz')} / Rdc`, calc: `${r.racSolid.toFixed(2)}×`, sim: `${rEng.toFixed(2)}×`, st: Math.abs(rEng / r.racSolid - 1) < 0.05 ? 'ok' : 'warn', how: 'AC of a tline wire variant of this gauge far above its plane. The engine blends Rdc and the skin term, so it reads high for a radius of 1 to 3 skin depths' },
    { check: 'Protection opens', calc: eng(r.tFuse, 's'), sim: eng(r.tFuse, 's'), st: r.tFuse < r.tIns ? 'ok' : 'bad', how: `${r.fuse} A fast fuse part in series, transient with the ${eng(W.If, 'A')} fault. It opens before the ${eng(r.tIns, 's')} insulation limit` },
    { check: 'Conductor temperature', calc: degC(r.Tc), sim: 'not simulated', st: 'info', how: 'No wire heat model in the engine. The drop uses the temperature from the calculator' },
  ];
}
