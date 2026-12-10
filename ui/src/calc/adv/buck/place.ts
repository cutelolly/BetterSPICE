// The circuits the buck / boost Advanced view places (pure, tested with bspice in ui/tests/calc-adv-power.test.mjs):
// the stage at one input corner (Verify), the three corners side by side, the top three library inductors as their
// vendor models in the same stage, and the L(I) bench of a library inductor. Each comes with the transient that
// settles it and measurements whose limits are the calculator's prediction for that circuit.
import type { CalcContext, CalcOpen } from '../../types';
import type { Op as EditOp } from '../../../editor/docops';
import { applyOp, emptyDoc } from '../../../editor/docops';
import { placeStage, type StageSpec } from '../../defs/buck';
import * as M from './model';
import type { Design, Result, LibInd } from './model';
import { normalizeAdvancedBuckDesign } from './keys';

const { eng } = M;
type Meas = NonNullable<CalcOpen['measurements']>[number];
export interface Placement { ops: (ctx: CalcContext) => EditOp[]; open: CalcOpen; stop: number; from: number }

/** the design the model works on, from the Advanced state */
export function designOf(a: any): Design {
  const normalized = normalizeAdvancedBuckDesign(a);
  return { stage: normalized.stage === 'boost' ? 'boost' : 'buck', rect: normalized.rect === 'diode' ? 'diode' : 'sync', ctl: normalized.ctl === 'vm' || normalized.ctl === 'cot' ? normalized.ctl : 'pcm', p: normalized.p, ind: normalized.ind, cout: normalized.cout, cin: normalized.cin, sw: normalized.sw };
}

/* ---------------------------------------------------------------- geometry of a part, from the editor's own rules */
/** the pins a part gets when it is added at `at` (the editor's geometry, through a scratch document) */
export function pinsOf(part: { type: string; p?: Record<string, any>; variant?: string; rot?: number }, at: [number, number] = [0, 0]): [number, number][] {
  const d = applyOp(emptyDoc('pins'), { op: 'add', part: { id: 'X', type: part.type, at, rot: part.rot ?? 0, p: part.p ?? {}, ...(part.variant ? { variant: part.variant } : {}) } } as EditOp).doc;
  return (d.parts[0]?.pins ?? []) as [number, number][];
}

/* ---------------------------------------------------------------- a library inductor as its vendor model */
/** A library inductor placed as the catalog places it: its vendor subcircuit (Simulate runs the model) in a two-pin box,
 *  with the live-view equivalent L, DCR, Cp, Rp, plus the model's own saturation curve when the model has one. */
export function vendorInd(q: LibInd, ic?: number): { type: string; p: Record<string, any>; lw: number } {
  const eq: Record<string, any> = { l: q.Lm, dcr: q.dcr };
  if (q.cp) eq.cp = q.cp;
  if (q.rp) eq.rp = q.rp;
  if (q.curve && q.ck === 'model') eq.lisat = M.lisatPts(q.curve);
  const p: Record<string, any> = {
    model: q.model, lib: q.lib, libSource: 'raw', modelId: q.id, title: q.mpn, pinout: '1:l 2:r',
    equiv: { type: 'ind', p: eq, approx: true, how: `inductor ${eng(q.Lm, 'H')}, DCR ${eng(q.dcr, 'Ω')}${eq.lisat ? ', the model\'s L(I) curve' : ''}` },
    ...(ic !== undefined ? { ic } : {}),
  };
  const pins = pinsOf({ type: 'subckt', p });
  const lw = pins.length === 2 ? Math.abs(pins[1][0] - pins[0][0]) / 2 : 3;
  return { type: 'subckt', p, lw };
}
/** whether bspice / Simulate can run the vendor model without PSpice */
export const runsInNgspice = (q: LibInd) => q.sim !== 'pspice' && q.sim !== 'broken';
/** L(i) of the vendor model as it runs: Vishay's tanh law is in the model, the Würth and TDK networks are flat */
export const modelRatio = (q: LibInd) => (q.curve && q.ck === 'model' ? ((i: number) => M.curveRatio(q.curve!, i)) : () => 1);

/* ---------------------------------------------------------------- one stage */
export interface StageOpt { tag?: string; vendor?: LibInd; probeSw?: boolean }
/** PWM edges of a stage with a vendor inductor: 1 % of the period. The model's Cpar takes C·dV/dt from the switch
 *  node, and with the default 0.1 % edges that is a 1 A spike for 18 pF at 16 V (it shows in the measured current). */
export const EDGE_VENDOR = 0.01;
/** the signal of the inductor current: the series 0 V source when the inductor is a vendor model */
const ilSig = (sfx: string, vendor: boolean) => (vendor ? `I(V_IL_PS${sfx})` : `I(L_PS${sfx})`);
/** the stage at a corner, with the design's parts (or a vendor inductor model) */
export function placeSpec(d: Design, r: Result, corner: 0 | 1 | 2, opt: StageOpt = {}) {
  const q = opt.vendor;
  const pl = M.placed(d, r, corner, q ? { ind: { l: q.Lm, dcr: q.dcr, ratio: modelRatio(q) } } : {});
  const ind: Record<string, any> = { l: pl.ind.l, dcr: pl.ind.dcr, ic: pl.ind.ic };
  if (pl.ind.lisat) ind.lisat = pl.ind.lisat; else if (pl.ind.isat) ind.isat = pl.ind.isat;
  const cap: Record<string, any> = { c: pl.cap.c, esr: pl.cap.esr, cbias: pl.cap.cbias, ic: pl.cap.ic };
  if (pl.cap.esl) cap.esl = pl.cap.esl;
  const spec: StageSpec = { boost: pl.boost, sync: pl.sync, inputVoltage: pl.vin, dutyCycle: pl.d, switchingFrequency: pl.fs, loadResistance: pl.rload, ind, cap, rhs: pl.sync ? pl.rhs : undefined, rls: pl.rls, tag: opt.tag, probeSw: opt.probeSw, isense: !!q, bodyDiode: pl.sync, edge: q ? EDGE_VENDOR : undefined };
  if (q) {
    const v = vendorInd(q); spec.lPart = { type: v.type, p: v.p }; spec.lw = v.lw;
    // with a vendor model in the circuit, bspice 0.8.0 crashes (access violation) when a capacitor has a cbias curve
    // (D:/BetterSPICE-temp/agents/A/repro/vendor-cbias-crash.bsc): the bank goes in as its effective C at Vout
    spec.cap = { c: pl.pred.ceff, esr: pl.cap.esr, ic: pl.cap.ic };
  }
  const T = 1 / pl.fs, stop = Math.min(Math.max(12 * pl.rload * pl.cap.c, 100 * T), 3000 * T), from = stop - 20 * T;
  const tol = pl.sync ? 0.03 : 0.06;
  const sfx = opt.tag ? `_${opt.tag}` : '', nm = (n: string) => (opt.tag ? `${n}, ${opt.tag}` : n);
  const meas: Meas[] = [
    { name: nm('Output mean'), kind: 'mean', signal: `V(OUT${sfx})`, min: pl.vout * (1 - tol), max: pl.vout * (1 + tol), args: { from } },
    { name: nm('Inductor ripple current'), kind: 'ripple', signal: ilSig(sfx, !!q), min: pl.pred.dil * 0.9, max: pl.pred.dil * 1.1, args: { from } },
    { name: nm('Inductor peak'), kind: 'max', signal: ilSig(sfx, !!q), min: pl.pred.ipk * 0.95, max: pl.pred.ipk * 1.05, args: { from } },
    { name: nm('Output ripple'), kind: 'ripple', signal: `V(OUT${sfx})`, min: pl.pred.dv * 0.85, max: pl.pred.dv * 1.15, args: { from } },
  ];
  const open: CalcOpen = {
    // Gear with a vendor model: the trapezoidal rule alternates point to point (±0.12 A) while the body diode conducts
    view: 'split', analysis: { kind: 'tran', args: { stop, maxStep: T / 200, ...(q ? { method: 'gear' } : {}) } }, measurements: meas,
    note: `Placed the ${pl.boost ? 'boost' : 'buck'} stage at Vin ${eng(pl.vin, 'V')} and ran a transient. Inductor ripple should read about ${eng(pl.pred.dil, 'A')}, peak ${eng(pl.pred.ipk, 'A')}, output ripple ${eng(pl.pred.dv, 'V')}.`,
  };
  return { pl, spec, open, stop, from, tol };
}

/** several stages in one circuit, one under the other, one transient for all, every stage's measurements */
function stacked(parts: ReturnType<typeof placeSpec>[], note: string): Placement {
  const stop = Math.max(...parts.map(x => x.stop)), T = 1 / parts[0].pl.fs, from = stop - 20 * T;
  const ops = (ctx: CalcContext) => parts.flatMap((x, k) => placeStage(x.spec, { ...ctx, placeAt: [ctx.placeAt[0], ctx.placeAt[1] + 14 * k] }));
  const measurements = parts.flatMap(x => (x.open.measurements ?? []).map(m => ({ ...m, args: { ...m.args, from } })));
  const method = parts.some(x => (x.open.analysis!.args as any).method === 'gear') ? { method: 'gear' } : {};
  return { ops, stop, from, open: { view: 'split', analysis: { kind: 'tran', args: { stop, maxStep: T / 200, ...method } }, measurements, note } };
}
export const CORNER_TAGS = ['MIN', 'NOM', 'MAX'] as const;
/** "Run three corners": the stage at Vin min, nominal and max, one under the other */
export function cornersSpec(d: Design, r: Result): Placement & { parts: ReturnType<typeof placeSpec>[] } {
  const parts = ([0, 1, 2] as const).map(c => placeSpec(d, r, c, { tag: CORNER_TAGS[c], probeSw: false }));
  return { parts, ...stacked(parts, `Placed the stage three times, at Vin ${r.vins.map(v => eng(v, 'V')).join(', ')}, and ran one transient. Each corner has its four measurements with the calculator's limits.`) };
}
/** "Compare top 3 in simulation": the best library parts that run without PSpice, each as its vendor model in the stage
 *  at the worst-peak corner. The limits follow the model: a model without saturation gives the flat-L numbers. */
export function compareSpec(d: Design, r: Result, ranked: M.Ranked[]) {
  const ok = ranked.filter(x => !x.fail && !x.noData);
  const run = ok.filter(x => runsInNgspice(x.q)).slice(0, 3), skipped = ok.slice(0, ok.indexOf(run[run.length - 1]) + 1).filter(x => !runsInNgspice(x.q));
  if (!run.length) return null;
  const corner = Math.max(0, r.Cmin.indexOf(r.wPk)) as 0 | 1 | 2;
  const parts = run.map((x, k) => placeSpec(d, r, corner, { tag: `P${k + 1}`, vendor: x.q, probeSw: false }));
  const note = `Placed the stage three times at Vin ${eng(r.vins[corner], 'V')}, with ${run.map((x, k) => `P${k + 1} ${x.q.mpn}`).join(', ')} as their vendor models, and ran one transient.${skipped.length ? ` Left out (PSpice only): ${skipped.map(x => x.q.mpn).join(', ')}.` : ''}`;
  return { run, skipped, corner, parts, ...stacked(parts, note) };
}

/* ---------------------------------------------------------------- the L(I) bench */
/** "Measure L(I)": a current ramp of 1 A/µs through the vendor model (so the time axis reads in amperes: 1 µs = 1 A),
 *  with a current-controlled source of −DCR in series, so V(LI) = L(i) · di/dt and the volts read as µH. The
 *  measurements give L at the design's currents and at the curve's 10, 20 and 30 % points. */
export function benchSpec(q: LibInd, r: Result) {
  const i30 = q.curve ? M.iAtDrop(q.curve, 0.3) : NaN;
  const imax = Math.min(200, Math.max(isFinite(i30) ? 1.3 * i30 : 0, 2 * r.IpkLim, 1));
  const k = 1e6, fall = 1e-6, period = imax / k + fall, stop = imax / k * 0.98;
  const v = vendorInd(q);
  const want: [string, number][] = [['full-load peak', r.wPk.Ipk], ['limit peak', r.IpkLim]];
  if (q.curve) for (const dr of [0.1, 0.2, 0.3]) { const i = M.iAtDrop(q.curve, dr); if (isFinite(i) && i < imax * 0.95) want.push([`${dr * 100} % point`, i]); }
  const pred = (i: number) => q.Lm * modelRatio(q)(i) * 1e6;   // µH = V at 1 A/µs
  const measurements: Meas[] = want.filter(([, i]) => i > 0 && i < imax * 0.95).sort((a, b) => a[1] - b[1]).map(([n, i]) => {
    const l = pred(i), lim = q.ck === 'model' ? { min: l * 0.97, max: l * 1.03 } : {};
    return { name: `L at ${eng(i, 'A')} (${n}), µH as V`, kind: 'at', signal: 'V(LI)', ...lim, args: { at: i / k } };
  });
  const ops = (ctx: CalcContext): EditOp[] => {
    const [ox, oy] = ctx.placeAt, P = (x: number, y: number): [number, number] => [ox + x, oy + y];
    const out: EditOp[] = [];
    const add = (id: string, type: string, at: [number, number], rot = 0, p?: Record<string, any>, variant?: string) => out.push({ op: 'add', part: { id, type, at, rot, p, ...(variant ? { variant } : {}) } } as EditOp);
    const w = (a: [number, number], b: [number, number]) => out.push({ op: 'wire', a, b } as EditOp);
    // current ramp, + up (the current leaves the + pin)
    add('I_RAMP_LI', 'ifunc', P(0, 4), 0, { ipp: imax, freq: 1 / period, levels: 'from0', fall, delay: 0 }, 'sawtooth');
    add('GND_LI_1', 'gnd', P(0, 6));
    // H source: output in series (rot 3: + left, − right), its sense port in the ground return below it
    add('H_DCR_LI', 'ccvs', P(6, 2), 3, { rt: -q.dcr });
    w(P(0, 2), P(4, 2));
    const lx = 10, xr = lx + 2 * v.lw;
    w(P(8, 2), P(lx, 2));
    add('L_LI', v.type, P(lx + v.lw, 2), 0, v.p);
    w(P(xr, 2), P(xr, 8)); w(P(xr, 8), P(5, 8)); w(P(5, 8), P(5, 4));
    w(P(7, 4), P(7, 5)); add('GND_LI_2', 'gnd', P(7, 5));
    out.push({ op: 'label', name: 'LI', at: P(2, 2) } as EditOp);
    out.push({ op: 'probe', probe: { label: 'V LI', kind: 'v', at: P(2, 2) } } as EditOp);   // V(LI): the measurements' signal
    return out;
  };
  const open: CalcOpen = {
    view: 'split', analysis: { kind: 'tran', args: { stop, maxStep: stop / 2000 } }, measurements,
    note: `Placed the L(I) bench of ${q.mpn}: a 1 A/µs current ramp to ${eng(imax, 'A')}. V(LI) in volts is L in µH and the time in µs is the current in A.${q.sim === 'pspice' ? ' The model is encrypted: Simulate runs it only in PSpice for TI.' : q.satModel ? '' : ' The vendor model has no saturation, so the curve stays flat.'}`,
  };
  return { ops, open, imax, stop, pred, want: measurements };
}
