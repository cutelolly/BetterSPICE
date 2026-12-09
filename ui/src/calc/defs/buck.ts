// Buck and boost power stage: duty, inductance, output capacitance with the ESR term, peak inductor current and the
// CCM / DCM boundary. Equations of TI SLVA477 (Basic Calculation of a Buck Converter's Power Stage) and SLVA372 (Basic
// Calculation of a Boost Converter's Power Stage):
//   buck   D = Vout / (eta Vin), dIL = (Vin - Vout) D / (fs L), L = Vout (Vin - Vout) / (dIL fs Vin),
//          Cout >= dIL / (8 fs dVout), dVout(ESR) = ESR dIL, Isw(max) = Iout + dIL / 2
//   boost  D = 1 - eta Vin / Vout, dIL = Vin D / (fs L), Iin = Iout / (1 - D), Cout >= Iout D / (fs dVout),
//          dVout(ESR) = ESR Ipeak
// Capacitor ripple and ESR ripple are added (the capacitor current's peak is at the same moment as the ESR step for
// the buck, the usual worst-case sum of both documents).
import { register, type AdvLink, type AdvState, type CalcDef, type CalcOpen, type CalcState, type Solved, type Visual, type CalcContext } from '../types';
import { tr, trf } from '@/i18n/tr';
import type { Op } from '../../editor/docops';

type Pt = [number, number];
const E12 = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
const stdValues = (x: number) => { const out: number[] = []; const d0 = Math.floor(Math.log10(x)) - 1; for (let d = d0; d <= d0 + 3; d++) for (const k of E12) out.push(+(k * 10 ** d).toPrecision(3)); return out; };
/** the next E6 inductor value at or above x (3 % slack): power inductors come mostly in E6 steps (1, 1.5, 2.2, 3.3, 4.7,
 *  6.8), so an E12 value may not exist, and rounding down puts the ripple above the target */
const E6 = [1.0, 1.5, 2.2, 3.3, 4.7, 6.8];
export function indStd(x: number): number {
  if (!(x > 0) || !isFinite(x)) return x;
  const d = Math.floor(Math.log10(x));
  let best = Infinity;
  for (const e of [d - 1, d, d + 1]) for (const k of E6) { const v = +(k * 10 ** e).toPrecision(3); if (v >= x * 0.97 && v < best) best = v; }
  return best;
}
const stdAtLeast = (x: number) => !(x > 0) || !isFinite(x) ? x : stdValues(x).find(v => v >= x * (1 - 1e-9)) ?? x;
const PREFIX: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u'], [1e-9, 'n'], [1e-12, 'p']];
function fmt(v: number, unit = ''): string {
  if (!isFinite(v)) return '-';
  if (v === 0) return '0 ' + unit;
  const a = Math.abs(v);
  const [m, p] = PREFIX.find(([k]) => a >= k * 0.9995) ?? PREFIX[PREFIX.length - 1];
  return `${+(v / m).toPrecision(3)} ${p}${unit}`;
}

/** The power-stage numbers of a buck (boost: false) or boost for given values. Pure, tested against the TI notes. */
export const dutyOf = (boost: boolean, vin: number, vout: number, eta = 1, vd = 0) => boost ? 1 - eta * vin / (vout + vd) : (vout + vd) / (eta * vin + vd);
export function stage(boost: boolean, vin: number, vout: number, iout: number, fs: number, eta: number, l: number, vd = 0) {
  const d = dutyOf(boost, vin, vout, eta, vd);
  const iavg = boost ? iout / (1 - d) : iout;                       // average inductor current
  const dil = boost ? vin * d / (fs * l) : (vin - vout) * d / (fs * l);
  const ipk = iavg + dil / 2;
  const imin = iavg - dil / 2;
  // output current below which the stage runs in DCM
  const icrit = boost ? (1 - d) * dil / 2 : dil / 2;
  return { d, iavg, dil, ipk, imin, icrit };
}
/** inductance for a ripple current dIL (A) */
export const inductorFor = (boost: boolean, vin: number, vout: number, fs: number, dil: number, eta = 1, vd = 0) =>
  (boost ? vin : vin - vout) * dutyOf(boost, vin, vout, eta, vd) / (fs * dil);
/** smallest output capacitor for a peak-to-peak ripple dv with the ESR term; Infinity when the ESR alone is too much */
export function capacitorFor(boost: boolean, iout: number, d: number, fs: number, dil: number, ipk: number, dv: number, esr: number) {
  const dvc = dv - esr * (boost ? ipk : dil);
  if (dvc <= 0) return Infinity;
  return boost ? iout * d / (fs * dvc) : dil / (8 * fs * dvc);
}
/** the datasheet ripple of a given capacitor: capacitor term plus ESR term (the worst case sum of SLVA477 / SLVA372) */
export const rippleVoltage = (boost: boolean, iout: number, d: number, fs: number, dil: number, ipk: number, c: number, esr: number) =>
  (boost ? iout * d / (fs * c) + esr * ipk : dil / (8 * fs * c) + esr * dil);
/** the peak-to-peak output ripple of the actual waveform: the capacitor current integrated over one period plus the ESR
 *  step. The capacitor term peaks where the current crosses zero and the ESR term at the current peaks, so this is a
 *  little under the sum above. Used for the number the placed circuit shows. */
export function rippleWave(boost: boolean, iout: number, d: number, fs: number, imin: number, ipk: number, c: number, esr: number) {
  const N = 4000, T = 1 / fs, dt = T / N, ton = d * T;
  const ic = (t: number) => boost ? (t < ton ? -iout : ipk + (imin - ipk) * (t - ton) / (T - ton) - iout) : (t < ton ? imin + (ipk - imin) * t / ton : ipk + (imin - ipk) * (t - ton) / (T - ton)) - iout;
  let vc = 0, lo = Infinity, hi = -Infinity;
  for (let k = 0; k < N; k++) { const t = (k + 0.5) * dt, i = ic(t); vc += i * dt / c; const v = vc + esr * i; lo = Math.min(lo, v); hi = Math.max(hi, v); }
  return hi - lo;
}

function solve(s: CalcState): Solved {
  const boost = s.c.tab === 'boost';
  const { vin, vout, iout, fs } = s.v, eta = Math.min(Math.max(s.v.eff, 10), 100) / 100, esr = s.v.esr, dv = s.v.dv;
  const v: Record<string, number> = { ...s.v };
  const warnings: string[] = [];
  if (boost ? vout <= vin : vout >= vin) {
    warnings.push(boost ? 'A boost stage needs an output voltage above the input. Raise the output or lower the input.' : 'A buck stage needs an output voltage below the input. Lower the output or raise the input.');
    return { v, outputs: [], warnings, extra: { bad: true } };
  }
  const vd = s.c.rect === 'diode' ? s.v.vd : 0;
  const d0 = dutyOf(boost, vin, vout, eta, vd);
  if (d0 >= 0.95) warnings.push(trf('Duty is {d} %, above 95 %. Controllers cannot make an off-time that short, and losses limit the step-up. Lower the step-up ratio or use two stages.', { d: +(d0 * 100).toPrecision(3) }));
  const iavg0 = boost ? iout / (1 - d0) : iout;
  let l: number;
  if (s.solve === 'l') { l = inductorFor(boost, vin, vout, fs, s.v.ripple / 100 * iavg0, eta, vd); v.l = l; } else l = s.v.l;
  const lStd = indStd(l);
  const useL = s.solve === 'l' ? lStd : l;
  const st = stage(boost, vin, vout, iout, fs, eta, useL, vd);
  v.ripple = st.dil / st.iavg * 100;
  const cMin = capacitorFor(boost, iout, st.d, fs, st.dil, st.ipk, dv, esr);
  const cStd = isFinite(cMin) ? stdAtLeast(cMin) : Infinity;
  const dvAct = isFinite(cStd) ? rippleWave(boost, iout, st.d, fs, st.imin, st.ipk, cStd, esr) : NaN;
  const dvSum = isFinite(cStd) ? rippleVoltage(boost, iout, st.d, fs, st.dil, st.ipk, cStd, esr) : NaN;
  // below the boundary a diode stage goes discontinuous; a synchronous stage in forced PWM stays in CCM with the
  // inductor current going negative (TI SLVA057 2.2, Erickson and Maksimovic ch. 5): the placed circuit does that
  const below = iout < st.icrit, sync = s.c.rect !== 'diode', dcm = below && !sync;
  if (!isFinite(cMin)) warnings.push(trf('ESR ripple alone is {ripple}, over the {allowed} allowed. Use a capacitor with lower ESR or allow more ripple.', { ripple: fmt(esr * (boost ? st.ipk : st.dil), 'V'), allowed: fmt(dv, 'V') }));
  if (dcm) warnings.push(trf('Load current {iout} is below the CCM boundary of {icrit}. The stage runs in discontinuous mode and the duty and ripple equations do not hold. Raise the inductance or the frequency.', { iout: fmt(iout, 'A'), icrit: fmt(st.icrit, 'A') }));
  else if (below) warnings.push(trf('Load current {iout} is below the CCM boundary of {icrit}. With a synchronous switch in forced PWM the inductor current goes negative to {imin} and the stage stays in CCM. The light-load loss stays high. Raise the inductance or the frequency, or use diode emulation.', { iout: fmt(iout, 'A'), icrit: fmt(st.icrit, 'A'), imin: fmt(st.imin, 'A') }));
  else if (st.dil / st.iavg > 1.2) warnings.push(trf('Ripple current is {p} % of the average current. The CCM boundary is at {b} % of the load, so light loads {what}. Raise the inductance.', { p: Math.round(st.dil / st.iavg * 100), b: Math.round(st.icrit / iout * 100), what: sync ? tr('drive the inductor current negative') : tr('go discontinuous') }));
  else if (st.dil / st.iavg < 0.1) warnings.push('Ripple current is under 10 %, which needs a large inductor. 20 to 40 % is usual.');
  if (eta < 1) warnings.push('The duty includes the efficiency set above, so it is a little above the ideal ratio.');
  const outputs: Solved['outputs'] = [
    { label: 'Duty cycle', value: st.d * 100, unit: '%', accent: true },
    { label: s.solve === 'l' ? 'Inductance, exact' : 'Inductance', value: l, unit: 'H' },
    ...(s.solve === 'l' ? [{ label: 'Inductance, E6', value: lStd, unit: 'H' }] : []),
    { label: 'Inductor ripple current', value: st.dil, unit: 'A' },
    { label: 'Peak inductor current', value: st.ipk, unit: 'A' },
    { label: 'Valley inductor current', value: st.imin, unit: 'A' },
    { label: 'Output capacitor, minimum', value: cMin, unit: 'F', text: isFinite(cMin) ? undefined : 'ESR too high' },
    { label: 'Output capacitor, E12', value: cStd, unit: 'F', text: isFinite(cStd) ? undefined : '-' },
    { label: 'Output ripple with that capacitor', value: dvAct, unit: 'V', text: isFinite(dvAct) ? undefined : '-' },
    { label: 'Ripple, datasheet worst case sum', value: dvSum, unit: 'V', text: isFinite(dvSum) ? undefined : '-' },
    { label: 'CCM boundary (load current)', value: st.icrit, unit: 'A' },
    { label: 'Mode at this load', value: dcm ? 0 : 1, unit: '', text: dcm ? 'DCM' : below ? 'CCM, I(L) < 0' : 'CCM' },
    ...(boost ? [{ label: 'Input current', value: st.iavg, unit: 'A' }] : [{ label: 'Diode average current', value: iout * (1 - st.d), unit: 'A' }]),
  ];
  return { v, outputs, warnings, extra: { boost, dvSum, ...st, l: useL, lExact: l, cMin, cStd, dvAct, eta, dcm, below, vin, vout, iout, fs, esr, dv } };
}

function visuals(s: CalcState, r: Solved): Visual[] {
  if (r.extra.bad) return [];
  const e = r.extra, T = 1 / e.fs, [k, u] = [1, 's'];
  const il: [number, number][] = [], sw: [number, number][] = [];
  const ton = e.d * T, N = 4, high = e.boost ? e.vout : e.vin;
  const iUp = (e.boost ? e.vin : e.vin - e.vout) / e.l, iDown = (e.boost ? e.vin - e.vout : -e.vout) / e.l;
  for (let c = 0; c < 2; c++) {
    const t0 = c * T;
    const pts: [number, number, number][] = [[t0, e.imin, e.boost ? 0 : high], [t0 + ton, e.ipk, e.boost ? 0 : high], [t0 + ton, e.ipk, e.boost ? high : 0], [t0 + T, e.imin, e.boost ? high : 0]];
    for (const p of pts) { il.push([p[0] * k, p[1]]); sw.push([p[0] * k, p[2]]); }
  }
  void N; void iUp; void iDown;
  return [
    { kind: 'xy', title: 'Inductor current', xLabel: `time (${u})`, yLabel: 'Current (A)', series: [{ name: 'I(L)', pts: il, color: '#FF6B00' }, { name: 'Load current', pts: [[0, e.iout], [2 * T * k, e.iout]], color: '#6E6E6E' }], markers: [{ x: ton * k, y: e.ipk, label: `peak ${fmt(e.ipk, 'A')}` }] },
    { kind: 'xy', title: 'Switch node', xLabel: `time (${u})`, yLabel: 'Voltage (V)', series: [{ name: 'Switch node', pts: sw, color: '#3B82F6' }], markers: [{ x: ton * k, y: high, label: `duty ${+(e.d * 100).toPrecision(3)} %` }] },
  ];
}

/* ---------- placing the circuit ---------- */
/** What the placed stage is made of. The Simple view places the ideal stage (switch Ron 10 mΩ, L and C with their
 *  ESR); the Advanced view's Verify tab adds the switch Ron = Rds(on), the inductor's DCR and saturation (`isat` or
 *  `lisat`) and the capacitor's ESL and DC-bias curve. */
export interface StageSpec {
  boost: boolean; sync: boolean; vin: number; d: number; fs: number; rload: number;
  ind: Record<string, any>; cap: Record<string, any>;
  /** switch on-resistance of the high-side (buck) / output (boost) switch and of the other one; absent: the default */
  rhs?: number; rls?: number;
  /** several stages in one circuit: a tag ('MIN') goes on every id (L_PS_MIN), the output label (OUT_MIN) and the probe
   *  labels; absent: the plain names */
  tag?: string;
  /** the inductor as another part (a vendor model as a subckt box) and the half distance between its two pins (2 for
   *  the built-in inductor); the stage widens to fit */
  lPart?: { type: string; p: Record<string, any> }; lw?: number;
  /** the switch-node probe (default on) */
  probeSw?: boolean;
  /** a 0 V source in series with the inductor (V_IL_PS): its current is the inductor current also when the inductor is a
   *  vendor subcircuit, whose own current Simulate does not report */
  isense?: boolean;
  /** synchronous stage: the body diode of the switch that takes the inductor current in the dead time of the edges.
   *  Without it the ideal switch pair has no path for a nanosecond and the switch node spikes (bspice: ±17 A spikes
   *  through a vendor model's Cpar) */
  bodyDiode?: boolean;
  /** PWM edge time as a share of the period (default 1/1000). Given, the pulse width is set so the switch conducts for
   *  D·T: the ideal switch turns on near the top of its control edge (90 %) and off near the start of the falling one */
  edge?: number;
}
export function placeStage(e: StageSpec, ctx: CalcContext): Op[] {
  const boost = e.boost, sync = e.sync, sfx = e.tag ? `_${e.tag}` : '', lw = e.lw ?? 2, a = e.isense ? 4 : 0, dx = 2 * lw - 4 + a;
  const [ox, oy] = ctx.placeAt, ops: Op[] = [];
  // a wider inductor moves everything to its right (boost: the switch and the rest; buck: the output side)
  const P = (x: number, y: number): Pt => [ox + (boost && x >= 7 ? x + dx : x), oy + y];
  let g = 0;
  const add = (id: string, type: string, at: Pt, rot = 0, p?: Record<string, any>, variant?: string) => ops.push({ op: 'add', part: { id: id + sfx, type, at, rot, p, ...(variant ? { variant } : {}) } });
  const gnd = (at: Pt) => add(`GND_PS_${++g}`, 'gnd', at);
  const w = (a: Pt, b: Pt) => ops.push({ op: 'wire', a, b });
  const chain = (...pts: Pt[]) => { for (let i = 0; i + 1 < pts.length; i++) w(pts[i], pts[i + 1]); };
  const T = 1 / e.fs, ton = e.d * T, edge = T * (e.edge ?? 1e-3), width = e.edge ? ton - 0.2 * edge : ton - edge;
  const pwm = (id: string, at: Pt, inv: boolean) => add(id, 'vpulse', at, 0, { v1: inv ? 1 : 0, v2: inv ? 0 : 1, delay: 0, rise: edge, fall: edge, width, period: T });
  const ron = (r?: number) => (r !== undefined && isFinite(r) && r > 0 ? { ron: r } : undefined);
  const lType = e.lPart?.type ?? 'ind', lPart = e.lPart?.p ?? e.ind, cPart = e.cap;
  add('V_IN_PS', 'vdc', P(4, 4), 0, { v: e.vin }); gnd(P(4, 6));
  let outX: number;
  if (!boost) {
    // Vin - S_HI - switch node - (S_LO or diode to ground) - L - OUT
    add('S_HI_PS', 'vswitch', P(12, 2), 0, ron(e.rhs));
    w(P(4, 2), P(10, 2)); w(P(14, 2), P(22, 2));
    // control of S_HI: PWM source left below, minus side to its own ground
    chain(P(11, 4), P(11, 6), P(8, 6)); pwm('V_PWM_PS', P(8, 8), false); gnd(P(8, 10));
    w(P(13, 4), P(13, 5)); gnd(P(13, 5));
    if (sync) {
      add('S_LO_PS', 'vswitch', P(22, 6), 1, ron(e.rls));
      w(P(22, 2), P(22, 4)); w(P(22, 8), P(22, 9)); gnd(P(22, 9));
      chain(P(20, 5), P(19, 5), P(19, 4), P(17, 4)); pwm('V_PWMB_PS', P(17, 6), true);
      chain(P(20, 7), P(19, 7), P(19, 9), P(17, 9), P(17, 8)); gnd(P(17, 9));
      if (e.bodyDiode) { add('D_BODY_PS', 'diode', P(25, 6), 3); w(P(25, 2), P(25, 4)); w(P(25, 8), P(25, 9)); gnd(P(25, 9)); }
    } else {
      add('D_PS', 'diode', P(22, 6), 3, {}, 'schottky');
      w(P(22, 2), P(22, 4)); w(P(22, 8), P(22, 9)); gnd(P(22, 9));
    }
    // the body diode sits between the low-side switch and the inductor, which moves 2 to the right for it
    const b = sync && e.bodyDiode ? 2 : 0, lx = 24 + b;
    outX = 26 + 2 * lw + a + b;
    add('L_PS', lType, P(lx + lw, 2), 0, lPart); w(P(lx + 2 * lw + a, 2), P(outX, 2));
    if (b) { w(P(22, 2), P(25, 2)); w(P(25, 2), P(lx, 2)); } else w(P(22, 2), P(lx, 2));
    if (a) add('V_IL_PS', 'vdc', P(lx + 2 * lw + 2, 2), 3, { v: 0 });
  } else {
    // Vin - L - switch node - (S_HI or diode) - OUT, S_LO from the switch node to ground
    add('L_PS', lType, [ox + 6 + a + lw, oy + 2], 0, lPart); w(P(4, 2), P(6, 2)); w([ox + 6 + a + 2 * lw, oy + 2], P(12, 2));
    if (a) add('V_IL_PS', 'vdc', [ox + 8, oy + 2], 3, { v: 0 });
    add('S_LO_PS', 'vswitch', P(12, 6), 1, ron(e.rls));
    w(P(12, 2), P(12, 4)); w(P(12, 8), P(12, 9)); gnd(P(12, 9));
    chain(P(10, 5), P(9, 5), P(9, 4), P(7, 4)); pwm('V_PWM_PS', P(7, 6), false);
    chain(P(10, 7), P(9, 7), P(9, 9), P(7, 9), P(7, 8)); gnd(P(7, 9));
    if (sync) {
      add('S_HI_PS', 'vswitch', P(20, 2), 0, ron(e.rhs));
      w(P(12, 2), P(18, 2)); w(P(22, 2), P(24, 2));
      chain(P(19, 4), P(19, 6), P(17, 6)); pwm('V_PWMB_PS', P(17, 8), true); gnd(P(17, 10));
      w(P(21, 4), P(21, 5)); gnd(P(21, 5));
      if (e.bodyDiode) { add('D_BODY_PS', 'diode', P(20, -1), 0); w(P(18, 2), P(18, -1)); w(P(22, -1), P(22, 2)); }
    } else {
      add('D_PS', 'diode', P(18, 2), 0, {}, 'schottky');
      w(P(12, 2), P(16, 2)); w(P(20, 2), P(24, 2));
    }
    outX = 24;
  }
  const O = (y: number) => P(outX, y), R = (y: number) => P(outX + 4, y);
  ops.push({ op: 'label', name: 'OUT' + sfx, at: O(2) });
  add('C_OUT_PS', 'cap', O(5), 1, cPart); w(O(2), O(3)); gnd(O(7));
  w(O(2), R(2));
  add('R_LOAD_PS', 'res', R(5), 1, { r: e.rload }); w(R(2), R(3)); gnd(R(7));
  // probe labels follow the measurement signals: "V out_MIN" is V(OUT_MIN), "I L_PS_MIN" is I(L_PS_MIN)
  const il = (e.isense ? 'V_IL_PS' : 'L_PS') + sfx;
  ops.push({ op: 'probe', probe: { label: 'V out' + sfx, kind: 'v', at: O(2) } });
  ops.push({ op: 'probe', probe: { label: 'I ' + il, kind: 'i', part: il } });
  if (e.probeSw !== false) ops.push({ op: 'probe', probe: { label: 'V sw' + sfx, kind: 'v', at: boost ? P(12, 2) : P(22, 2) } });
  return ops;
}
function placeOps(s: CalcState, r: Solved, ctx: CalcContext): Op[] {
  const e = r.extra;
  return placeStage({ boost: !!e.boost, sync: s.c.rect !== 'diode', vin: e.vin, d: e.d, fs: e.fs, rload: e.vout / e.iout, ind: { l: e.l, ic: e.iavg }, cap: { c: isFinite(e.cStd) ? e.cStd : 100e-6, esr: e.esr, ic: e.vout } }, ctx);
}

const openFor = (s: CalcState, r: Solved): CalcOpen => {
  const sync = s.c.rect !== 'diode';
  const e = r.extra, T = 1 / e.fs;
  // the start-up rings down with a time constant of about 2 R C: run twelve of them, then measure the last twenty periods
  const rl = e.vout / e.iout, stop = Math.min(Math.max(12 * rl * (isFinite(e.cStd) ? e.cStd : 100e-6), 100 * T), 3000 * T), from = stop - 20 * T;
  return {
    view: 'split', analysis: { kind: 'tran', args: { stop, maxStep: T / 200 } },
    measurements: [
      { name: 'Output ripple', kind: 'ripple', signal: 'V(OUT)', min: e.dvAct * 0.85, max: e.dvAct * 1.15, args: { from } },
      { name: 'Output mean', kind: 'mean', signal: 'V(OUT)', min: e.vout * (sync ? 0.97 : 0.9), max: e.vout * (sync ? 1.03 : 1.03), args: { from } },
      { name: 'Inductor ripple current', kind: 'ripple', signal: 'I(L_PS)', min: e.dil * 0.9, max: e.dil * 1.1, args: { from } },
    ],
    note: e.boost
      ? trf('Placed the boost stage with an ideal switch pair and ran a transient. Output ripple should read about {ripple}, inductor ripple {rippleL}.', { ripple: fmt(e.dvAct, 'V'), rippleL: fmt(e.dil, 'A') })
      : trf('Placed the buck stage with an ideal switch pair and ran a transient. Output ripple should read about {ripple}, inductor ripple {rippleL}.', { ripple: fmt(e.dvAct, 'V'), rippleL: fmt(e.dil, 'A') }),
  };
};

/* ---------- the Advanced view (0.8.1): ui/src/calc/adv/buck, mockup the design mockup ---------- */
/** the operating range, controller limits and parts each stage starts from (Advanced; the Simple view's buck and
 *  boost defaults are the nominal values) */
export const STAGE_DEFAULTS: Record<'buck' | 'boost', AdvState> = {
  buck: {
    p: { vinMin: 9, vinNom: 12, vinMax: 16, vout: 5, ioutMax: 2, ioutMin: 0.1, fs: 500e3, ripple: 30, ta: 40, ilim: 3.5, tdly: 80e-9, tonMin: 80e-9, toffMin: 150e-9, tss: 1e-3, se: 0.5e6 },
    ind: { src: 'part', l: 15e-6, tol: 20, isat: 4.5, satDef: 30, satT: 25, irms: 4, dcr: 0.03, mat: 'comp', coreK: 1, curve: null, part: null },
    cout: { c: 22e-6, n: 2, vr: 10, pkg: '1206', esr: 0.02, esl: 0.4e-9, dvMax: 0.02, step: 1, fcFrac: 10 },
    cin: { c: 10e-6, n: 2, vr: 25, pkg: '1206', esr: 0.004 },
  },
  boost: {
    p: { vinMin: 3.3, vinNom: 5, vinMax: 5.5, vout: 12, ioutMax: 1, ioutMin: 0.05, fs: 500e3, ripple: 30, ta: 40, ilim: 6.5, tdly: 80e-9, tonMin: 80e-9, toffMin: 150e-9, tss: 2e-3, se: 0.6e6 },
    ind: { src: 'part', l: 10e-6, tol: 20, isat: 9, satDef: 30, satT: 25, irms: 7.5, dcr: 0.02, mat: 'comp', coreK: 1, curve: null, part: null },
    cout: { c: 22e-6, n: 4, vr: 25, pkg: '1210', esr: 0.003, esl: 0.4e-9, dvMax: 0.12, step: 0.5, fcFrac: 10 },
    cin: { c: 22e-6, n: 2, vr: 10, pkg: '0805', esr: 0.004 },
  },
};
const advDefaults = (): AdvState => ({
  stage: 'buck', rect: 'sync', ctl: 'pcm', tab: 'design', corner: 2, picker: '', reg: null,
  ...JSON.parse(JSON.stringify(STAGE_DEFAULTS.buck)),
  sw: { rhs: 0.018, rls: 0.008, qg: 8e-9, qgd: 2e-9, coss: 300e-12, vdrv: 5, rg: 2.5, vpl: 2.6, tdead: 20e-9, vfb: 0.7, qrr: 10e-9, vf: 0.4, rthHS: 60, rthLS: 60, vramp: 1 },
  pick: { auto: true, lmin: 9e-6, lmax: 25e-6, isatM: 1.0, irmsM: 1.2, side: 13.5, hmax: 7, vend: {}, satOnly: false, noIsat: false, hideFail: false, prio: 'bal', sel: null, placeAs: 'fit', place: false },
  rp: { vinM: 1.1, rect: 'any', kind: 'any', simOnly: false, hideFail: false, sel: null },
});
/* Shared values (as the mockup's Simple / Advanced sync): input voltage = Vin nominal, output voltage, output current =
   load max, switching frequency, ripple target, inductance (when typed in Simple), output ripple allowed, capacitor
   ESR = the bank's ESR (ESR each / count), diode Vf, the stage and the rectifier. Efficiency is Simple only. */
const advLinks: AdvLink[] = [
  { simple: 'vin', adv: 'p.vinNom' }, { simple: 'vout', adv: 'p.vout' }, { simple: 'iout', adv: 'p.ioutMax' }, { simple: 'fs', adv: 'p.fs' }, { simple: 'ripple', adv: 'p.ripple' },
  { simple: 'l', adv: 'ind.l', toAdv: (x, s, a) => (s.solve === 'l' || a.ind?.src === 'lib' ? NaN : x) },
  { simple: 'dv', adv: 'cout.dvMax' },
  { simple: 'esr', adv: 'cout.esr', toAdv: (x, _s, a) => x * (a.cout?.n || 1), toSimple: (x, a) => x / (a.cout?.n || 1) },
  { simple: 'vd', adv: 'sw.vf' },
];

const def: CalcDef = {
  id: 'buck', title: 'Buck and boost stage', group: 'Parts',
  icon: '<path d="M3 8h6l3-3M12 8h2c2 0 2 3 4 3s2-3 4-3 2 3 4 3"/><path d="M14 8v16M3 24h24"/>',
  blurb: 'Duty, inductor, output capacitor with ESR, peak current and the CCM boundary of a buck or boost power stage.',
  keywords: ['buck', 'boost', 'inductor', 'smps', 'switching', 'regulator', 'ripple', 'ccm', 'dcm', 'power stage', 'converter', 'duty'],
  choices: [
    { key: 'tab', label: 'Stage', value: 'buck', options: [{ value: 'buck', label: 'Buck' }, { value: 'boost', label: 'Boost' }], defaults: c => (c.tab === 'boost' ? { vin: 5, vout: 12 } : { vin: 12, vout: 5 }) },
    { key: 'rect', label: 'Rectifier in the placed circuit', value: 'sync', options: [{ value: 'sync', label: 'Synchronous switch' }, { value: 'diode', label: 'Diode' }] },
  ],
  fields: [
    { key: 'vin', label: 'Input voltage', unit: 'V', value: 12, min: 0.5, max: 1000 },
    { key: 'vout', label: 'Output voltage', unit: 'V', value: 5, min: 0.5, max: 1000 },
    { key: 'iout', label: 'Output current', unit: 'A', units: [['mA', 1e-3], ['A', 1]], value: 2, min: 1e-3, max: 1000 },
    { key: 'fs', label: 'Switching frequency', unit: 'Hz', units: [['kHz', 1e3], ['MHz', 1e6]], value: 500e3, min: 1e3, max: 20e6 },
    { key: 'ripple', label: 'Inductor ripple', unit: '%', value: 30, min: 1, max: 200, when: s => s.solve === 'l', note: 'Peak to peak, of the average inductor current. 20 to 40 % is usual.' },
    { key: 'l', label: 'Inductance', unit: 'H', units: [['nH', 1e-9], ['uH', 1e-6], ['mH', 1e-3]], value: 10e-6, min: 1e-9, solvable: true },
    { key: 'dv', label: 'Output ripple allowed', unit: 'V', units: [['mV', 1e-3], ['V', 1]], value: 0.02, min: 1e-5, note: 'Peak to peak.' },
    { key: 'esr', label: 'Capacitor ESR', unit: 'Ω', units: [['mΩ', 1e-3], ['Ω', 1]], value: 0.01, min: 0 },
    { key: 'vd', label: 'Diode forward voltage', unit: 'V', value: 0.4, min: 0, max: 2, when: s => s.c.rect === 'diode', note: 'The rectifier drop at the load current. A Schottky diode is 0.3 to 0.5 V.' },
    { key: 'eff', label: 'Efficiency', unit: '%', value: 100, min: 50, max: 100, note: '100 for the ideal stage the placed circuit builds.' },
  ],
  solveDefault: 'l',
  solve,
  formulas: s => s.c.tab === 'boost'
    ? { title: 'Formulas', items: [
      { lhs: 'D', num: 'Vout + V<sub>D</sub> − η · Vin', den: 'Vout + V<sub>D</sub>' }, { lhs: 'ΔI<sub>L</sub>', num: 'Vin · D', den: 'fs · L' }, { lhs: 'L', num: 'Vin · D', den: 'fs · ΔI<sub>L</sub>' },
      { lhs: 'I<sub>in</sub>', num: 'Iout', den: '1 − D' }, { lhs: 'I<sub>pk</sub>', num: 'I<sub>in</sub> + ΔI<sub>L</sub> / 2' },
      { lhs: 'C<sub>out</sub>', num: 'Iout · D', den: 'fs · (ΔV − ESR · I<sub>pk</sub>)' }, { lhs: 'I<sub>crit</sub>', num: '(1 − D) · ΔI<sub>L</sub> / 2' }] }
    : { title: 'Formulas', items: [
      { lhs: 'D', num: 'Vout + V<sub>D</sub>', den: 'η · Vin + V<sub>D</sub>' }, { lhs: 'ΔI<sub>L</sub>', num: '(Vin − Vout) · D', den: 'fs · L' }, { lhs: 'L', num: 'Vout · (Vin − Vout)', den: 'ΔI<sub>L</sub> · fs · Vin' },
      { lhs: 'I<sub>pk</sub>', num: 'Iout + ΔI<sub>L</sub> / 2' }, { lhs: 'C<sub>out</sub>', num: 'ΔI<sub>L</sub>', den: '8 · fs · (ΔV − ESR · ΔI<sub>L</sub>)' }, { lhs: 'I<sub>crit</sub>', num: 'ΔI<sub>L</sub> / 2' }] },
  visuals,
  actions: [
    { id: 'place', label: 'Place and run a transient', primary: true, ops: placeOps, open: openFor },
    {
      id: 'apply', label: 'Apply to the selected inductor and capacitor',
      when: (_s, c) => c.selection.some(p => p.type === 'ind' || p.type === 'cap'),
      ops: (_s, r, c) => {
        const out: Op[] = [];
        for (const p of c.selection) {
          if (p.type === 'ind') out.push({ op: 'set', id: p.id, key: 'l', value: r.extra.l });
          else if (p.type === 'cap' && isFinite(r.extra.cStd)) out.push({ op: 'set', id: p.id, key: 'c', value: r.extra.cStd });
        }
        return out;
      },
    },
  ],
  related: ['led', 'timer555', 'thermal'],
  advanced: { load: () => import('../adv/buck/view'), defaults: advDefaults, links: advLinks, choiceLinks: [{ simple: 'tab', adv: 'stage' }, { simple: 'rect', adv: 'rect' }] },
  source: 'TI SLVA477 (buck power stage) and SLVA372 (boost power stage) design equations. The ripple voltage is the capacitor term plus the ESR term.',
};
register(def);
