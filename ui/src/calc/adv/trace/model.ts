// Trace current and width, Advanced view: the math (pure). Reference implementation: the design mockup, report
// .claude/agent-reports/calc-deep-pcb.md section 1. IPC-2152 baseline: Brooks and Adam closed-form fit (BA-15),
// dT = K I^a W^b Th^c (W, Th in mil), external one fit, internal by copper weight (Appendix 6). IPC-2152 modifiers as area
// multipliers from the digitised charts (NinjaCalc fits): board thickness 24.93 t^-0.755 (t in mil), plane distance
// 0.00313 d + 0.4045 (d in mil), laminate conductivity -1.421 k + 1.196 (k in BTU/(h ft F)). An area multiplier m becomes
// a rise multiplier m^(-b) at a fixed width.
import { MIL, MU0, RHO, CVCU, rhoT, kAdi, bisect, clamp, verdict, eng, pct, n3, mm, degC, type ChkRow } from '../pcbphys';

export type TrState = Record<string, any>;
export const trDefaults = (): TrState => ({ tab: 'design', mode: 'size', layer: 'ext', oz: 1, plating: 25e-6, thk: 'min', plane: 'yes', I: 8, n: 1, Iac: 1, fac: 400e3, dT: 20, Ta: 50, Tmax: 105, L: 0.06, w: 2.5e-3, etch: 0.04e-3, tb: 1.6e-3, pd: 0.2e-3, kd: 0.25, wmin: 0.15e-3, Vs: 12, dropMax: 2, Ip: 100, tp: 20e-3, Tlim: 160 });

export const FIT_EXT: [number, number, number, number] = [215.3, 2, -1.15, -1.0];
export const FIT_INT: Record<string, { k: [number, number][]; a: number; b: number; c: number }> = {
  '0.5': { k: [[20, 130], [50, 125], [100, 110]], a: 2, b: -1.10, c: -1.52 },
  '1': { k: [[1, 200]], a: 1.9, b: -1.10, c: -1.52 },
  '2': { k: [[1, 300.3]], a: 2, b: -1.15, c: -1.52 },
  '3': { k: [[5, 200], [10, 225], [15, 240], [20, 235], [50, 300]], a: 1.9, b: -1.15, c: -1.52 },
};
function kOf(k: [number, number][], w: number): number {
  if (w <= k[0][0]) return k[0][1];
  for (let i = 1; i < k.length; i++) if (w <= k[i][0]) { const t = (w - k[i - 1][0]) / (k[i][0] - k[i - 1][0]); return k[i - 1][1] + t * (k[i][1] - k[i - 1][1]); }
  return k[k.length - 1][1];
}
export function fitBA(inner: boolean, oz: number, wMil: number): [number, number, number, number] {
  if (!inner) return FIT_EXT;
  const f = FIT_INT[String([0.5, 1, 2, 3].reduce((b, k) => (Math.abs(k - oz) < Math.abs(b - oz) ? k : b), 0.5))];
  return [kOf(f.k, wMil), f.a, f.b, f.c];
}
export const OZ_UM: Record<string, number> = { 0.5: 17.5, 1: 35, 2: 70, 3: 105 };
/** IPC-6012 minimum copper after processing (um): outer = foil + plating, inner = foil */
export const MIN_EXT: Record<string, number> = { 0.5: 33.4, 1: 47.9, 2: 78.7, 3: 108.0 };
export const MIN_INT: Record<string, number> = { 0.5: 11.4, 1: 24.9, 2: 55.9, 3: 86.9 };

export function trThk(T: TrState) {
  const ext = T.layer === 'ext', nom = (OZ_UM[T.oz] + (ext ? T.plating * 1e6 : 0)) * 1e-6, min = Math.min(nom, (ext ? MIN_EXT : MIN_INT)[T.oz] * 1e-6);
  return { nom, min, used: T.thk === 'min' ? min : nom };
}
/** the three IPC-2152 modifiers (area multipliers) and the chart-range notes */
export function trMods(T: TrState) {
  const tbMil = T.tb / MIL, dMil = T.pd / MIL, out: string[] = [];
  const tbC = clamp(tbMil, 28.35, 92.9), dC = clamp(dMil, 5.67, 94.5), kC = clamp(T.kd, 0.18, 0.34);
  if (tbC !== tbMil) out.push('Board thickness outside the chart range of 0.72 to 2.36 mm.');
  if (T.plane === 'yes' && dC !== dMil) out.push('Plane distance outside the chart range of 0.14 to 2.4 mm.');
  if (kC !== T.kd) out.push('Laminate conductivity outside the chart range of 0.18 to 0.34 W/(m K).');
  const mb = 24.929779905 * Math.pow(tbC, -0.75501997929);
  const mp = T.plane === 'yes' ? Math.min(1, 0.0031298662911 * dC + 0.40450883823) : 1;
  const mk = -1.4210148167 * (kC / 1.730735) + 1.1958174134;
  return { mb, mp, mk, m: mb * mp * mk, out };
}
export type Mods = ReturnType<typeof trMods>;
export type Method = '2152m' | '2152' | '2221';
export function trRise(T: TrState, M: Mods, method: Method, I: number, w: number, t: number): number {
  const inner = T.layer === 'int', wMil = w / MIL, tMil = t / MIL;
  if (method === '2221') { const k = inner ? 0.024 : 0.048; return Math.pow(I / (k * Math.pow(wMil * tMil, 0.725)), 1 / 0.44); }
  const [K, a, b, c] = fitBA(inner, T.oz, wMil), m = method === '2152m' ? M.m : 1;
  return K * Math.pow(I, a) * Math.pow(wMil, b) * Math.pow(tMil, c) * Math.pow(m, -b);
}
export const trExp = (T: TrState, w: number) => fitBA(T.layer === 'int', T.oz, w / MIL)[1];
/** AC resistance ratio of a strip, sqrt(Rdc² + Rac²) / Rdc, current on the face toward the plane (Rs / w) or on the whole
 *  perimeter when no plane is near (Rs / 2(w + t)); the engine's tline skin form. */
export function racRatio(w: number, t: number, f: number, plane: boolean): number {
  if (!(f > 0)) return 1;
  const rdc = RHO / (w * t), rs = Math.sqrt(Math.PI * f * MU0 * RHO), rac = rs / (plane ? w : 2 * (w + t));
  return Math.sqrt(rdc * rdc + rac * rac) / rdc;
}

export interface Corner { name: string; w: number; t: number; I: number; rise: number; Tt: number; R: number; drop: number; P: number; rac: number }
export function trSolve(T0: TrState) {
  const T: TrState = { ...T0 };
  const th = trThk(T), M = trMods(T), n = Math.max(1, Math.round(T.n)), plane = T.plane === 'yes';
  const Ie = T.I / n, Ia = T.Iac / n;
  // the AC part heats with R(f): the equivalent current sqrt(Idc² + Iac² R(f)/Rdc)
  const ieqF = (w: number, t: number) => Math.sqrt(Ie * Ie + Ia * Ia * racRatio(w, t, T.fac, plane));
  const widthNeed = (method: Method, t: number) => { let w = 1e-3; for (let k = 0; k < 3; k++) { const I = ieqF(w, t); w = bisect(x => trRise(T, M, method, I, x, t) - T.dT, 1e-6, 0.5, 90, true); } return w; };
  const tW = th.used;
  const need = { '2152m': widthNeed('2152m', tW) + T.etch, '2152': widthNeed('2152', tW) + T.etch, '2221': widthNeed('2221', tW) + T.etch };
  if (T.mode === 'size') T.w = Math.max(Math.ceil(need['2152m'] * 2e4) / 2e4, T.wmin); // rounded up to 0.05 mm
  const wN = T.w, wW = Math.max(T.w - T.etch, 1e-6);
  const corner = (w: number, t: number, name: string): Corner => {
    const I = ieqF(w, t), rise = trRise(T, M, '2152m', I, w, t), Tt = T.Ta + rise;
    const R1 = rhoT(Tt) * T.L / (w * t), R = R1 / n, Rac1 = R1 * racRatio(w, t, T.fac, plane);
    return { name, w, t, I, rise, Tt, R, drop: T.I * R, P: n * (Ie * Ie * R1 + Ia * Ia * Rac1), rac: racRatio(w, t, T.fac, plane) };
  };
  const cs = [corner(wN, th.nom, 'Nominal'), corner(wN, th.min, 'Thin copper'), corner(wW, th.nom, 'Narrow (etch)'), corner(wW, th.min, 'Thin + narrow')];
  const W = T.thk === 'min' ? cs[3] : cs[2];
  const meth = { '2152m': W.rise, '2152': trRise(T, M, '2152', W.I, W.w, W.t), '2221': trRise(T, M, '2221', W.I, W.w, W.t) };
  // one-pole thermal model of the trace: c' dT/dt = I² R'(T) − (T − Ta) / Rth', Rth' from the IPC-2152 rise at the operating
  // point, c' the copper's own heat capacity only (a lower bound on tau, the laminate adds more: safe side). R follows T.
  const Rp = rhoT(W.Tt) / (W.w * W.t), Pp = W.I * W.I * Rp, Rth = W.rise / Pp, cp = CVCU * W.w * W.t, tau = cp * Rth, a = trExp(T, W.w);
  const pulseT = (Ie1: number, tp: number) => { let Tc = W.Tt; const N = 300, dt = tp / N; for (let i = 0; i < N && Tc < 1500; i++) { const P = Ie1 * Ie1 * rhoT(Tc) / (W.w * W.t), Tinf = T.Ta + P * Rth; Tc = Tinf + (Tc - Tinf) * Math.exp(-dt / tau); } return Tc; };
  const pulseI = (tp: number) => n * bisect(I => T.Tlim - pulseT(I, tp), 1e-3, 1e5, 45, true);
  const IpE = T.Ip / n, riseP = pulseT(IpE, T.tp) - T.Ta;
  const S = W.w * W.t * 1e6; // mm² per copy
  const tMelt = (kAdi(W.Tt, 1083) * S / IpE) ** 2, tLimAd = (kAdi(W.Tt, T.Tlim) * S / IpE) ** 2;
  const Icont = n * bisect(I => T.dT - trRise(T, M, '2152m', I, W.w, W.t), 1e-3, 1e4, 80, true); // current the worst trace carries for dT
  return { T, th, M, n, cs, W, need, meth, tau, pulseT, pulseI, riseP, tMelt, tLimAd, Icont, S, plane, a };
}
export type TrResult = ReturnType<typeof trSolve>;

export function trChecks(r: TrResult): ChkRow[] {
  const T = r.T, W = r.W, dropPct = W.drop / T.Vs;
  return [
    { label: 'Rise, worst corner', value: `${W.rise.toFixed(1)} °C`, limit: `limit ${T.dT} °C`, st: verdict(T.dT / W.rise, 1, 0.9), margin: `${(T.dT / W.rise).toFixed(2)}×` },
    { label: 'Trace temperature', value: degC(W.Tt), limit: `max ${T.Tmax} °C`, st: verdict((T.Tmax - T.Ta) / W.rise, 1.1, 1), margin: W.Tt <= T.Tmax ? 'OK' : 'hot' },
    { label: 'Width vs fab minimum', value: mm(W.w), limit: `min ${mm(T.wmin)}`, st: verdict(W.w / T.wmin, 1, 0.999), margin: W.w >= T.wmin ? 'OK' : 'too thin' },
    { label: 'DC drop over the length', value: eng(W.drop, 'V'), limit: `${pct(dropPct, 2)} of ${eng(T.Vs, 'V')}`, st: verdict(T.dropMax / 100 / dropPct, 1, 0.8), margin: `max ${T.dropMax} %` },
    { label: 'AC resistance at ' + eng(T.fac, 'Hz'), value: `${W.rac.toFixed(2)}× Rdc`, limit: `${eng(T.Iac, 'A')} rms ripple`, st: W.rac > 1.5 ? 'warn' : 'ok', margin: W.rac > 1.5 ? 'skin loss' : 'small' },
    { label: `Pulse ${eng(T.Ip, 'A')} for ${eng(T.tp, 's')}`, value: degC(T.Ta + r.riseP), limit: `limit ${T.Tlim} °C`, st: verdict((T.Tlim - T.Ta) / r.riseP, 1, 0.9), margin: T.Ta + r.riseP <= T.Tlim ? 'OK' : 'too hot' },
    { label: 'Melting time', value: eng(r.tMelt, 's'), limit: `pulse ${eng(T.tp, 's')}`, st: verdict(r.tMelt / T.tp, 10, 2), margin: `${n3(r.tMelt / T.tp, 2)}×` },
    { label: 'IPC-2152 data range', value: `${eng(W.I, 'A')}, ${n3(W.w / MIL, 3)} mil`, limit: '≤ 25 A, 5 to 400 mil', st: W.I <= 25 && W.w / MIL >= 5 && W.w / MIL <= 400 && W.rise <= 100 ? 'ok' : 'warn', margin: W.I <= 25 && W.w / MIL <= 400 ? 'yes' : 'extrapolated' },
    { label: 'Modifier range', value: r.M.out.length ? r.M.out.length + ' outside' : 'all inside', limit: `area × ${r.M.m.toFixed(2)}`, st: r.M.out.length ? 'warn' : 'ok', margin: r.M.out.length ? 'clamped' : 'OK' },
  ];
}
/** the width for two copies in parallel (one per layer) */
export function widthFor2(r: TrResult) { return trSolve({ ...r.T, n: 2, mode: 'size' }).need['2152m']; }
/** the width that lets the pulse stay under the short-time limit */
export function pulseWidth(r: TrResult) {
  let w = r.T.w;
  for (let i = 0; i < 60; i++) { const x = trSolve({ ...r.T, w, mode: 'check' }); if (r.T.Ta + x.riseP <= r.T.Tlim) break; w *= 1.08; }
  return w;
}
export function trWarn(r: TrResult): string[] {
  const T = r.T, W = r.W, out: string[] = [];
  if (W.rise > T.dT) out.push(`Worst corner (${W.name.toLowerCase()}): rise ${W.rise.toFixed(0)} °C, limit ${T.dT} °C. Draw at least ${mm(r.need['2152m'])}, or ${mm(widthFor2(r))} on each of two layers.`);
  if (W.Tt > T.Tmax) out.push(`Trace at ${degC(W.Tt)}, limit ${T.Tmax} °C. Lower the allowed rise or the ambient.`);
  if (T.Ta + r.riseP > T.Tlim) out.push(`${eng(T.Ip, 'A')} for ${eng(T.tp, 's')} heats the trace to ${degC(T.Ta + r.riseP)}, limit ${T.Tlim} °C. Draw at least ${mm(pulseWidth(r))} or clear the fault sooner.`);
  if (r.tMelt < 2 * T.tp) out.push(`The trace melts after ${eng(r.tMelt, 's')} at ${eng(T.Ip, 'A')}. Clear the fault well before that.`);
  if (T.plane !== 'yes') out.push(`No plane under the trace. A plane ${mm(T.pd)} below lowers the IPC-2152 rise by ${n3(1 / Math.pow(trMods({ ...T, plane: 'yes' }).mp, 1.15), 2)}×.`);
  if (r.n > 1) out.push(`${r.n} traces in parallel are treated as thermally separate. Side by side on one layer they heat each other (IPC-2152 section 5).`);
  for (const m of r.M.out) out.push(`${m} Modifier held at the chart end value.`);
  return out;
}
