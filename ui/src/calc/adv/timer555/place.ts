// The circuit the 555 Advanced view places: the def's drawn astable / monostable with the chip's keys on the timer555
// (pin current, discharge Ron, output level), and with `tol` on R and C for the tolerance run.
// Engine facts: `tpd` is the output edge time; the propagation delay is `tdelay` (0.8.1 engine, ignored by older ones) and
// `family` (bipolar / cmos) loads the CMOS defaults.
import type { Op } from '../../../editor/docops';
import type { CalcContext, CalcOpen } from '../../types';
import { placeOps } from '../../defs/timer555';
import { CHIPS, type Solved555 } from './model';
import { baseSetup, tolOpen } from '../timing/tolrun';

/** the keys the placed timer555 gets for the chip: the numbers the model uses at the nominal corner */
export function chipKeys(solved: Solved555): Record<string, any> {
  const chip = CHIPS[solved.H.chip], state = solved.s, isCmos = chip.tech !== 'bipolar';
  const chipParameters: Record<string, any> = { rdis: state.chip.ron, iq: solved.iq };
  // 0.8.1 engine: `family` sets the CMOS defaults and `tdelay` is the propagation delay the model uses. Every key is also written
  // out, so an engine without them (0.8.0) gives the same circuit apart from the delay.
  if (isCmos) chipParameters.family = 'cmos';
  if (state.chip.td > 0) chipParameters.tdelay = state.chip.td;
  if (state.chip.ith > 0) chipParameters.ithr = state.chip.ith * chip.ithT / chip.ith;
  if (isCmos) { chipParameters.voh_drop = 0; chipParameters.rout = Math.max(state.chip.roh, 1); } else { chipParameters.voh_drop = solved.drop; }
  return chipParameters;
}
export function place555(solved: Solved555, context: CalcContext, toleranceEnabled: boolean): Op[] {
  const state = solved.s, timingResult = solved.N, electricalParameters = solved.P;
  const placementState: any = { v: { vcc: state.sup.vnom }, c: {} };
  const extra: any = solved.mono ? { mono: true, r: electricalParameters.r, c: electricalParameters.c, t: timingResult.tw } : { mono: false, diode: solved.diode, ra: electricalParameters.ra, rb: electricalParameters.rb, c: electricalParameters.c, f: timingResult.f, T: timingResult.T, duty: timingResult.duty };
  const operations = placeOps(placementState, { v: {}, outputs: [], extra } as any, context);
  const chipParameters = chipKeys(solved);
  return operations.map(operation => {
    if (operation.op !== 'add') return operation;
    const id = operation.part.id ?? '', partParameters: any = { ...(operation.part.p ?? {}) };
    if (id === 'U_555') Object.assign(partParameters, chipParameters);
    if (toleranceEnabled && /^(RA|RB|R)_555$/.test(id)) partParameters.tol = state.p.rtol;
    if (toleranceEnabled && id === 'CT_555') { partParameters.tol = state.p.ctol; }
    // the diode drops the model's Vd at its mean charging current: is = I exp(-Vd / Vt)
    if (id === 'D_555') { const diodeVoltage = state.p.vd + state.p.vdtc * (state.sup.tnom - 25), diodeCurrent = Math.max((state.sup.vnom / 2 - diodeVoltage) / electricalParameters.ra, 1e-9); Object.assign(partParameters, { is: +(diodeCurrent * Math.exp(-diodeVoltage / 0.025852)).toPrecision(4), n: 1, rs: 0 }); }
    if (id === 'CT_555' && state.p.diel === 'elec' && state.p.leak > 0) partParameters.rleak = Math.max(1e3, (state.sup.vnom / 2) / (state.p.leak * 1e-7));
    return { ...operation, part: { ...operation.part, p: partParameters } } as Op;
  });
}
/** what the run measures: freq and duty of V(OUT) against the model (limits as given) */
export function open555(solved: Solved555, tolerance = 0.015): CalcOpen {
  const timingResult = solved.N;
  if (solved.mono) {
    const measurementPeriod = timingResult.tw * 5;
    return { view: 'split', analysis: { kind: 'tran', args: { stop: measurementPeriod * 4.5, maxStep: timingResult.tw / 400 } }, measurements: [
      { name: 'Output frequency', kind: 'freq', signal: 'V(OUT)', min: 0.99 / measurementPeriod, max: 1.01 / measurementPeriod, args: { from: measurementPeriod * 0.5 } },
      { name: 'Pulse width (duty of the 5 widths period)', kind: 'duty', signal: 'V(OUT)', min: 20 * (1 - tolerance), max: 20 * (1 + tolerance), args: { from: measurementPeriod * 0.5 } },
    ] };
  }
  return { view: 'split', analysis: { kind: 'tran', args: { stop: timingResult.T * 12, maxStep: timingResult.T / 300 } }, measurements: [
    { name: 'Output frequency', kind: 'freq', signal: 'V(OUT)', min: timingResult.f * (1 - tolerance), max: timingResult.f * (1 + tolerance), args: { from: timingResult.T * 3 } },
    { name: 'Output duty', kind: 'duty', signal: 'V(OUT)', min: timingResult.duty * 100 - 1, max: timingResult.duty * 100 + 1, args: { from: timingResult.T * 3 } },
  ] };
}

/** the tolerance run: R and C with their tolerances, the transient setup saved, Monte Carlo of the output frequency (duty
 *  share for the monostable) against the accuracy target. The chip's own error and drift are not parts, so they stay in the
 *  calculator's budget only. */
export function tolOps555(solved: Solved555, context: CalcContext): Op[] {
  const analysisOptions = open555(solved).analysis!.args as Record<string, any>;
  return [...place555(solved, context, true), baseSetup('tran', { stop: analysisOptions.stop, maxStep: analysisOptions.maxStep })];
}
export function tolOpen555(solved: Solved555, runs = 100): CalcOpen {
  const timingResult = solved.N, accuracyFraction = solved.s.t.acc / 100, openResult = open555(solved);
  const measurements = solved.mono
    ? [{ name: 'Pulse width (duty of the 5 widths period)', kind: 'duty', signal: 'V(OUT)', min: 20 * (1 - accuracyFraction), max: 20 * (1 + accuracyFraction), args: openResult.measurements![1].args }]
    : [{ name: 'Output frequency', kind: 'freq', signal: 'V(OUT)', min: timingResult.f * (1 - accuracyFraction), max: timingResult.f * (1 + accuracyFraction), args: openResult.measurements![0].args }];
  return tolOpen('tran', runs, measurements, `Monte Carlo of R and C tolerances, ${runs} runs. The yield is the share of boards within ±${solved.s.t.acc} % of the target.`);
}
