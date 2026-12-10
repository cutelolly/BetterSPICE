// The buck / boost Advanced view's math, pure (no DOM): the stage over its operating range (three input corners at
// full load, the L tolerance), the three peak currents (full load, current limit, start-up), the inductor check with
// the part's L(I) curve, losses and efficiency, the capacitors, the power-stage response and the frequency sweep, the
// library pickers' ranking and the circuit the Verify tab places. A port of the approved mockup
// (the design mockup) with the same equations and numbers.
// Sources: TI SLVA477 / SLVA372 (stage), TI SLVA057 / SLVA061 (DCM, small signal, boost RHP zero), TI SLYT670 (input
// capacitor), Coilcraft Doc 361 (Irms is a 40 °C rise rating, DCR(T)), Infineon AN 2006-07 (MOSFET losses), Ridley 1991
// and TI SNVA555 (slope compensation, Se ≥ Sf / 2), TI LM5164 / TPS560430 (minimum on-time). See
// .claude/agent-reports/calc-smps-research.md.
import { normalizeAdvancedBuckDesign, normalizeBuckOperatingValues } from './keys';

export type Stage = 'buck' | 'boost';
export type Rect = 'sync' | 'diode';
export type Ctl = 'pcm' | 'vm' | 'cot';
export type Mat = 'ferrite' | 'powder' | 'comp';
export type St = 'ok' | 'warn' | 'bad';

/** the operating range and the controller limits */
export interface Op {
  inputVoltageMin: number;
  inputVoltageNominal: number;
  inputVoltageMax: number;
  outputVoltage: number;
  outputCurrentMax: number;
  outputCurrentMin: number;
  switchingFrequency: number;
  ripplePercent: number;
  ambientTemperature: number;
  currentLimit: number;
  driverDelay: number;
  minimumOnTime: number;
  minimumOffTime: number;
  softStartDuration: number;
  slopeCompensation: number;
}
/** L / L0 against current: Vishay's tanh law, a power law through datasheet points, or sampled points */
export type Curve = { k: 'tanh'; a: number } | { k: 'pl'; ik: number; n: number } | { k: 'pts'; pts: [number, number][] };
export interface Ind {
  src: 'spec' | 'part' | 'lib';
  l: number; tol: number; isat: number; satDef: number; satT: number; irms: number; dcr: number; mat: Mat; coreK: number;
  curve?: Curve | null;
  /** a library part: what the chip and the placement need */
  part?: string | null; mpn?: string; vendor?: string; fam?: string; size?: [number, number, number]; sim?: string; satModel?: boolean; ck?: string | null;
}
export interface CapOut { c: number; n: number; vr: number; pkg: string; esr: number; esl: number; allowedRippleVoltage: number; step: number; fcFrac: number }
export interface CapIn { c: number; n: number; vr: number; pkg: string; esr: number }
export interface Sw { rhs: number; rls: number; qg: number; qgd: number; coss: number; vdrv: number; rg: number; vpl: number; tdead: number; vfb: number; qrr: number; vf: number; rthHS: number; rthLS: number; vramp: number }
export interface Design { stage: Stage; rect: Rect; ctl: Ctl; p: Op; ind: Ind; cout: CapOut; cin: CapIn; sw: Sw }

/** a library inductor (the picker's row) */
export interface LibInd {
  id: string; vendor: string; fam: string; mpn: string; model: string; lib: string;
  L: number; Lm: number; tol: number; dcr: number; dcrMax?: number | null; rp?: number; cp?: number; srf?: number;
  /** l × w × h in mm, NaN where the catalog has no figure */
  sz: [number, number, number]; szSrc: 'h' | 'd' | 'm' | 'a'; szHow?: string; mat: Mat;
  curve: Curve | null; ck: 'model' | 'ds' | 'assume' | null;
  isat: { v: number; drop: number; src: 'm' | 'd' | 'h' | 'a'; i10?: number } | null;
  irms: { v: number; src: 'm' | 'd' | 'h' | 'a' } | null;
  sim: string; satModel: boolean; live: string; liveHow: string;
}
/** a library regulator */
export interface Reg {
  id: string; vendor: string; mpn: string; model: string; lib: string; avg?: string; st: string; enc?: boolean;
  topo: string; kind: 'conv' | 'ctrl'; sync: boolean; vin: [number, number]; vout: [number, number]; iout: number | null; ilim: number | null; ilimProg: boolean;
  fs: number[]; fsSel?: boolean; ctl: string; rds: [number | null, number | null]; comp: string; ss: string; pkg: string;
  vref: number | null; vrefSrc?: string; ton: number | null; toff: number | null; pins?: string; pinList?: string[]; topos?: string[]; liveLdo?: boolean; src?: Record<string, string>;
}

export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const verdict = (ratio: number, okAt: number, warnAt: number): St => (ratio >= okAt ? 'ok' : ratio >= warnAt ? 'warn' : 'bad');
const PREF: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
/** engineering format (the mockup's eng) */
export function eng(v: number, u = '', d = 3): string {
  if (!isFinite(v)) return '–';
  if (v === 0) return '0 ' + u;
  const a = Math.abs(v), [m, p] = PREF.find(([k]) => a >= k * 0.9995) ?? PREF[PREF.length - 1];
  return `${+(v / m).toPrecision(d)} ${p}${u}`;
}
export const pct = (x: number, d = 1) => (isFinite(x) ? `${(x * 100).toFixed(d)} %` : '–');

/* ---------------------------------------------------------------- inductor L(I) */
/** n is the roll-off sharpness of each core: a soft roll-off for powder, sharper for composite, a cliff for ferrite;
 *  t100: the share of the 25 °C saturation current left at 100 °C (family-level estimates: Würth thermal-aging note,
 *  Coilcraft Doc 1733) */
export const MAT: Record<Mat, { n: number; t100: number; name: string }> = { ferrite: { n: 7, t100: 0.78, name: 'Ferrite (shielded drum)' }, powder: { n: 1.8, t100: 0.97, name: 'Iron powder' }, comp: { n: 3, t100: 0.93, name: 'Metal composite (molded)' } };
/** the power law through one datasheet point: L / L0 = 1 - drop at current i */
export const plCurve = (i: number, drop: number, n: number): Curve => ({ k: 'pl', ik: i / Math.pow(drop / (1 - drop), 1 / n), n });
/** L / L0 at current I */
export function curveRatio(c: Curve, I: number): number {
  I = Math.abs(I);
  if (c.k === 'tanh') return 1 / Math.cosh(I / (2 * c.a)) ** 2;
  if (c.k === 'pl') return 1 / (1 + Math.pow(I / c.ik, c.n));
  const p = c.pts;
  if (!p.length) return 1;
  if (I <= p[0][0]) return p[0][1];
  for (let i = 1; i < p.length; i++) if (I <= p[i][0]) { const [x0, y0] = p[i - 1], [x1, y1] = p[i]; return x1 > x0 ? y0 + (y1 - y0) * (I - x0) / (x1 - x0) : y1; }
  return p[p.length - 1][1];
}
/** the current where L has dropped by `drop` (0..1); Infinity when the curve never drops that far */
export function iAtDrop(c: Curve, drop: number): number {
  if (c.k === 'tanh') return 2 * c.a * Math.acosh(1 / Math.sqrt(1 - drop));
  if (c.k === 'pl') return c.ik * Math.pow(drop / (1 - drop), 1 / c.n);
  const p = c.pts, want = 1 - drop;
  for (let i = 1; i < p.length; i++) { const [x0, y0] = p[i - 1], [x1, y1] = p[i]; if (y1 <= want && y0 >= want) return y0 === y1 ? x0 : x0 + (x1 - x0) * (y0 - want) / (y0 - y1); }
  return Infinity;
}
/** L at current I and temperature T (°C) */
export function Lof(ind: Ind, I: number, T = 25): number {
  if (ind.curve) return ind.l * curveRatio(ind.curve, Math.max(I, 0) / (T >= 100 ? MAT[ind.mat].t100 : 1));
  const m = MAT[ind.mat], drop = ind.satDef / 100;
  const ik = ind.isat / Math.pow(drop / (1 - drop), 1 / m.n) * (T >= 100 && ind.satT < 100 ? m.t100 : 1) / (T < 100 && ind.satT >= 100 ? m.t100 : 1);
  return ind.l / (1 + Math.pow(Math.max(I, 0) / ik, m.n));
}
/** MLCC DC bias: the share of C left at Vdc, a smooth stand-in for the vendor curves of class-2 parts (X5R / X7R) */
export const PKG: Record<string, number> = { '0603': 0.9, '0805': 0.8, '1206': 0.65, '1210': 0.5, Polymer: 0 };
export const biasLeft = (vdc: number, vr: number, pkg: string) => 1 - clamp((PKG[pkg] ?? 0.65) * Math.pow(Math.max(vdc, 0) / vr, 1.25), 0, 0.92);
/** a typed DCR is the maximum; a library part gives the typical, the maximum is about 10 % above (Vishay 36.5 / 33.2,
 *  Würth 4.5 / 3.8 ... 16.7 / 15.35) */
export const DCR_MAX = 1.1;

/* ---------------------------------------------------------------- one operating point */
export interface Pt {
  vin: number; iout: number; D: number; Iavg: number; L: number; dI: number; Icrit: number; dcm: boolean; Ipk: number; Iv: number; ILrms: number;
  loss: Record<string, number>; ptot: number; eta: number; IcoutRms: number; IcinRms: number; dcr: number; pout: number; Vsw: number;
  ton: number; toff: number; Pdcr: number; Pcore: number; Phs: number; Pls: number;
}
export const LOSS_KEYS = (B: boolean, sync: boolean) => [B ? 'Main FET (low side), conduction' : 'High-side FET, conduction', sync ? (B ? 'Sync FET (high side), conduction' : 'Low-side FET, conduction') : 'Sync FET', 'Switching (V·I overlap)', 'Coss and Qrr', 'Gate drive', 'Dead time (body diode)', 'Rectifier diode', 'Inductor copper (DCR)', 'Inductor core', 'Capacitor ESR'];
/** One operating point: duty from the losses (four passes), L at the DC current, ripple, peak, RMS, and every loss.
 *  opt.fs: another switching frequency (the sweep), opt.T: the inductor temperature for its DCR, opt.dcrScale. */
export function point(d: Design, vin: number, iout: number, L0: number, opt: { fs?: number; T?: number; dcrScale?: number } = {}): Pt {
  d = normalizeAdvancedBuckDesign(d);
  const p = d.p, sw = d.sw, fs = opt.fs || p.switchingFrequency, B = d.stage === 'boost', sync = d.rect === 'sync';
  const Tl = opt.T || 25 + 35; // inductor temperature for its DCR
  const dcr = d.ind.dcr * (1 + 0.00393 * (Tl - 20)) * (opt.dcrScale || 1);
  let eta = 0.9, r = {} as Pt;
  for (let k = 0; k < 4; k++) {
    const vd = sync ? 0 : sw.vf;
    let D = B ? 1 - eta * vin / (p.outputVoltage + vd) : (p.outputVoltage + vd) / (eta * vin + vd);
    D = clamp(D, 0.01, 0.97);
    const Iavg = B ? iout / (1 - D) : iout;
    const L = Lof(d.ind, Iavg, Tl) * (L0 / d.ind.l);           // L drops with DC current
    const dI = (B ? vin * D : (vin - p.outputVoltage) * D) / (fs * L);
    const Icrit = B ? (1 - D) * dI / 2 : dI / 2;
    const dcm = iout < Icrit;
    const Ipk = Iavg + dI / 2, Iv = Math.max(Iavg - dI / 2, 0);
    const ILrms = Math.sqrt(Iavg * Iavg + dI * dI / 12);
    const Isq = Iavg * Iavg + dI * dI / 12;                    // mean of i² over the on interval
    const Pcond_on = D * Isq * (B ? sw.rls : sw.rhs) * 1.4;    // Rds(on) at about 100 °C
    const Pcond_off = sync ? (1 - D) * Isq * (B ? sw.rhs : sw.rls) * 1.4 : 0;
    const Pdiode = sync ? 0 : sw.vf * (1 - D) * Iavg;
    const Vsw = B ? p.outputVoltage : vin;
    const ig_on = (sw.vdrv - sw.vpl) / sw.rg, ig_off = sw.vpl / sw.rg, qsw = 1.5 * sw.qgd;
    const Psw = 0.5 * Vsw * fs * (Iv * qsw / ig_on + Ipk * qsw / ig_off);
    const Pcoss = 0.5 * sw.coss * Vsw * Vsw * fs * (sync ? 2 : 1);
    const Pgate = sw.qg * sw.vdrv * fs * (sync ? 2 : 1);
    const Pdead = sync ? sw.vfb * fs * sw.tdead * (Iv + Ipk) : 0;
    const Pqrr = sync ? sw.qrr * Vsw * fs : 0;
    const Pdcr = ILrms * ILrms * dcr;
    const Pcore = d.ind.coreK * 0.012 * Math.pow(fs / 500e3, 1.35) * Math.pow(dI, 2.2) * (MAT[d.ind.mat].n > 5 ? 0.6 : 1) * (d.ind.l / 4.7e-6) ** 0.3;
    const IcoutRms = B ? Math.sqrt(D / (1 - D)) * iout : dI / Math.sqrt(12);
    const IcinRms = B ? dI / Math.sqrt(12) : iout * Math.sqrt(D * (1 - D) + (dI / iout) ** 2 * D / 12);
    const Pcap = IcoutRms ** 2 * d.cout.esr / d.cout.n + IcinRms ** 2 * d.cin.esr / d.cin.n;
    const pout = p.outputVoltage * iout;
    const K = LOSS_KEYS(B, sync);
    const loss: Record<string, number> = { [K[0]]: Pcond_on, [K[1]]: Pcond_off, [K[2]]: Psw, [K[3]]: Pcoss + Pqrr, [K[4]]: Pgate, [K[5]]: Pdead, [K[6]]: Pdiode, [K[7]]: Pdcr, [K[8]]: Pcore, [K[9]]: Pcap };
    const ptot = Object.values(loss).reduce((a, b) => a + b, 0);
    eta = pout / (pout + ptot);
    r = { vin, iout, D, Iavg, L, dI, Icrit, dcm, Ipk, Iv, ILrms, loss, ptot, eta, IcoutRms, IcinRms, dcr, pout, Vsw, ton: D / fs, toff: (1 - D) / fs, Pdcr, Pcore,
      Phs: B ? Pcond_off + Psw * 0.2 + Pqrr : Pcond_on + Psw + Pcoss / 2, Pls: B ? Pcond_on + Psw + Pcoss / 2 : Pcond_off + Pdead + Pqrr };
  }
  return r;
}

/** the corners in order (a nominal outside min..max widens the range) */
export const vinsOf = (rawP: Op): [number, number, number] => {
  const p = normalizeBuckOperatingValues(rawP);
  return [Math.min(p.inputVoltageMin, p.inputVoltageNominal), p.inputVoltageNominal, Math.max(p.inputVoltageMax, p.inputVoltageNominal)];
};

/* ---------------------------------------------------------------- the whole design */
export interface Rip { dVc: number; dVesr: number; dVesl: number; tot: number }
export type Result = ReturnType<typeof solve>;
/** L for the ripple target at one input voltage (ideal duty) */
export function lFor(B: boolean, vin: number, vout: number, iout: number, fs: number, ripple: number) {
  const D = B ? 1 - vin / vout : vout / vin, Iavg = B ? iout / (1 - D) : iout;
  return (B ? vin * D : (vin - vout) * D) / (fs * ripple / 100 * Iavg);
}
/** L for the ripple target over the input range. Buck: worst at Vin max. Boost: L ∝ Vin²·(Vout − Vin), worst at
 *  Vin = 2/3 · Vout (D = 1/3) when that is inside the range, else at the nearer end (TI SLVA372 equations; the mockup
 *  looked at the three corners only and missed the inside maximum) */
export function lReqOf(B: boolean, vins: number[], vout: number, iout: number, fs: number, ripple: number) {
  const at = [...vins];
  if (B && 2 * vout / 3 > Math.min(...vins) && 2 * vout / 3 < Math.max(...vins)) at.push(2 * vout / 3);
  return Math.max(...at.map(v => lFor(B, v, vout, iout, fs, ripple)));
}
export function solve(d: Design) {
  d = normalizeAdvancedBuckDesign(d);
  const p = d.p, B = d.stage === 'boost', fs = p.switchingFrequency, tol = d.ind.tol / 100, ind = d.ind;
  const vins = vinsOf(p);
  const lReq = lReqOf(B, vins, p.outputVoltage, p.outputCurrentMax, fs, p.ripplePercent);
  const lMinTol = ind.l * (1 - tol);
  const C = vins.map(v => point(d, v, p.outputCurrentMax, ind.l));
  const Cmin = vins.map(v => point(d, v, p.outputCurrentMax, lMinTol)); // L at its low tolerance: the ripple and peak worst case
  const wPk = Cmin.reduce((a, b) => (b.Ipk > a.Ipk ? b : a));
  const wRip = Cmin.reduce((a, b) => (b.dI > a.dI ? b : a));
  // peak current at the current limit: the limit plus the overshoot during the comparator delay, at Vin max
  const vH = vins[2], slope = (B ? vH : vH - p.outputVoltage) / lMinTol;
  const IpkLim = p.currentLimit + slope * p.driverDelay;
  const ceffAll = d.cout.c * biasLeft(p.outputVoltage, d.cout.vr, d.cout.pkg) * d.cout.n;
  const IpkSS = (B ? (p.outputCurrentMax + ceffAll * p.outputVoltage / p.softStartDuration) / (1 - Cmin[0].D) : p.outputCurrentMax + ceffAll * p.outputVoltage / p.softStartDuration) + Cmin[0].dI / 2;
  const energy = 0.5 * ind.l * wPk.Ipk ** 2, energyLim = 0.5 * ind.l * IpkLim ** 2;
  const lSlope = (B ? (p.outputVoltage - vins[0]) : p.outputVoltage) / (2 * p.slopeCompensation);
  // output capacitor
  const Ceff1 = d.cout.c * biasLeft(p.outputVoltage, d.cout.vr, d.cout.pkg), Ceff = Ceff1 * d.cout.n;
  const esr = d.cout.esr / d.cout.n, esl = d.cout.esl / d.cout.n;
  const rip = (c: Pt): Rip => {
    const dVc = B ? c.iout * c.D / (fs * Ceff) : c.dI / (8 * fs * Ceff);
    const dVesr = esr * (B ? c.Ipk : c.dI);
    const dVesl = esl * (B ? (p.outputVoltage / c.L) : (c.vin / c.L)) + (B ? esl * c.Ipk / 10e-9 : 0);
    return { dVc, dVesr, dVesl, tot: dVc + dVesr + dVesl };
  };
  const ripW = rip(B ? wPk : wRip);
  const cReqRip = B ? (wPk.iout * wPk.D / (fs * Math.max(d.cout.allowedRippleVoltage - esr * wPk.Ipk, 1e-9))) : (wRip.dI / (8 * fs * Math.max(d.cout.allowedRippleVoltage - esr * wRip.dI, 1e-9)));
  // load step: loop-limited droop and the inductor slew-limited over / undershoot
  const fc = Math.min(fs / d.cout.fcFrac, B ? (p.outputVoltage / p.outputCurrentMax) * (1 - wPk.D) ** 2 / (2 * Math.PI * ind.l) / 4 : Infinity);
  const dvLoop = d.cout.step / (2 * Math.PI * fc * Ceff);
  const nom = C[1];
  const dvUnload = B ? ind.l * (d.cout.step / (1 - nom.D)) ** 2 / (2 * Ceff * (p.outputVoltage - nom.vin)) : ind.l * d.cout.step ** 2 / (2 * Ceff * p.outputVoltage);
  const dvLoad = B ? ind.l * (d.cout.step / (1 - nom.D)) ** 2 / (2 * Ceff * nom.vin) : ind.l * d.cout.step ** 2 / (2 * Ceff * (vins[0] - p.outputVoltage));
  // input capacitor
  const CinEff = d.cin.c * biasLeft(vins[2], d.cin.vr, d.cin.pkg) * d.cin.n;
  const cinW = C.reduce((a, b) => (b.IcinRms > a.IcinRms ? b : a));
  const dVin = B ? cinW.dI / (8 * fs * CinEff) + d.cin.esr / d.cin.n * cinW.dI : p.outputCurrentMax * cinW.D * (1 - cinW.D) / (fs * CinEff) + d.cin.esr / d.cin.n * p.outputCurrentMax;
  // timing limits
  const tonMin = Math.min(...C.map(c => c.ton)), toffMin = Math.min(...C.map(c => c.toff));
  // loop corners
  const R = p.outputVoltage / p.outputCurrentMax;
  const f0 = (B ? (1 - nom.D) : 1) / (2 * Math.PI * Math.sqrt(ind.l * Ceff));
  const fesr = 1 / (2 * Math.PI * esr * Ceff);
  const frhp = B ? R * (1 - wPk.D) ** 2 / (2 * Math.PI * ind.l) : Infinity;
  const fpole = 1 / (2 * Math.PI * R * Ceff) * (B ? 2 : 1);
  // inductor heat: the rated Irms is a 40 °C rise from copper loss alone (Coilcraft Doc 361)
  const ILrmsW = Math.max(...C.map(c => c.ILrms));
  const Pind = Math.max(...C.map(c => c.Pdcr + c.Pcore));
  const pAtRating = ind.irms ** 2 * ind.dcr * 1.14;
  const dTind = 40 * Pind / pAtRating;
  const Lpk = Lof(ind, wPk.Ipk, 25), LpkHot = Lof(ind, wPk.Ipk, 100), LlimHot = Lof(ind, IpkLim, 100);
  return { IpkSS, energy, energyLim, lSlope, p, B, fs, vins, C, Cmin, wPk, wRip, lReq, lMinTol, IpkLim, Ceff, Ceff1, esr, esl, ripW, rip, cReqRip, fc, dvLoop, dvUnload, dvLoad, CinEff, cinW, dVin, tonMin, toffMin, f0, fesr, frhp, fpole, R, ILrmsW, Pind, dTind, Lpk, LpkHot, LlimHot };
}

/* ---------------------------------------------------------------- checks */
export interface Row { label: string; value: string; limit: string; st: St; margin: string }
const row = (label: string, value: string, limit: string, st: St, margin: string): Row => ({ label, value, limit, st, margin });
/** the inductor check rows (the part against the design) */
export function indCheck(d: Design, r: Result) {
  d = normalizeAdvancedBuckDesign(d);
  const p = d.p, w = r.wPk, ind = d.ind, ripW = r.wRip.dI / r.wRip.Iavg;
  const rows: Row[] = [
    row(`Ripple at L −${ind.tol} %`, pct(ripW, 0), `target ${p.ripplePercent} %`, verdict(p.ripplePercent / 100 * 1.25 / ripW, 1, 0.8), ripW <= p.ripplePercent / 100 * 1.25 ? 'OK' : `${(ripW / (p.ripplePercent / 100)).toFixed(2)}× target`),
    row('L at full-load peak, 25 °C', eng(r.Lpk, 'H'), `${pct(1 - r.Lpk / ind.l, 0)} drop`, verdict(r.Lpk / ind.l, 0.8, 0.7), pct(r.Lpk / ind.l, 0) + ' left'),
    row('L at full-load peak, 100 °C', eng(r.LpkHot, 'H'), `${pct(1 - r.LpkHot / ind.l, 0)} drop`, verdict(r.LpkHot / ind.l, 0.8, 0.7), pct(r.LpkHot / ind.l, 0) + ' left'),
    row('Isat vs full-load peak', eng(ind.isat, 'A'), `peak ${eng(w.Ipk, 'A')}`, verdict(ind.isat / w.Ipk, 1.2, 1.0), `${(ind.isat / w.Ipk).toFixed(2)}×`),
    row('Isat vs current-limit peak', eng(ind.isat, 'A'), `peak ${eng(r.IpkLim, 'A')}`, verdict(ind.isat / r.IpkLim, 1.0, 0.9), `${(ind.isat / r.IpkLim).toFixed(2)}×`),
    row('Isat vs start-up peak', eng(ind.isat, 'A'), `peak ${eng(r.IpkSS, 'A')}`, verdict(ind.isat / r.IpkSS, 1.1, 1.0), `${(ind.isat / r.IpkSS).toFixed(2)}×`),
    ...(d.ctl === 'pcm' ? [row('L vs slope compensation', eng(r.lMinTol, 'H'), `≥ ${eng(r.lSlope, 'H')} (Se ≥ Sf / 2)`, verdict(r.lMinTol / r.lSlope, 1.1, 1), r.lMinTol >= r.lSlope ? 'OK' : 'subharmonic')] : []),
    ...(r.B ? [row('RHP zero vs crossover', eng(r.frhp, 'Hz'), `fc ${eng(Math.min(r.fs / 10, r.frhp / 4), 'Hz')}`, verdict(r.frhp / 4 / (r.fs / 10), 1, 0), r.frhp / 4 >= r.fs / 10 ? 'OK' : 'limits fc')] : []),
    row('L at limit peak, 100 °C', eng(r.LlimHot, 'H'), 'no runaway', verdict(r.LlimHot / ind.l, 0.6, 0.45), pct(r.LlimHot / ind.l, 0) + ' left'),
    row('Irms rating vs RMS current', eng(ind.irms, 'A'), `RMS ${eng(r.ILrmsW, 'A')}`, verdict(ind.irms / r.ILrmsW, 1.2, 1.0), `${(ind.irms / r.ILrmsW).toFixed(2)}×`),
    row('Losses, copper + core', eng(r.Pind, 'W'), `${eng(r.C[1].Pdcr, 'W')} + ${eng(r.C[1].Pcore, 'W')}`, verdict(1 / (r.Pind / (0.02 * p.outputVoltage * p.outputCurrentMax)), 1, 0.6), pct(r.Pind / (p.outputVoltage * p.outputCurrentMax)) + ' of Pout'),
    row('Temperature rise, est.', `${r.dTind.toFixed(0)} °C`, `hot spot ${(p.ambientTemperature + r.dTind).toFixed(0)} °C`, verdict(125 / (p.ambientTemperature + r.dTind), 1.15, 1), p.ambientTemperature + r.dTind < 105 ? 'OK' : 'hot'),
  ];
  const bad = rows.some(x => x.st === 'bad'), warn = rows.some(x => x.st === 'warn');
  return { rows, bad, warn, st: (bad ? 'bad' : warn ? 'warn' : 'ok') as St, badRows: rows.filter(x => x.st === 'bad').map(x => `${x.label}: ${x.margin}`) };
}

/** the warnings: the fact, the number, the fix */
export function warnings(d: Design, r: Result): string[] {
  d = normalizeAdvancedBuckDesign(d);
  const p = d.p, out: string[] = [];
  if (r.tonMin < p.minimumOnTime) out.push(`On-time at Vin max is ${eng(r.tonMin, 's')}, under the ${eng(p.minimumOnTime, 's')} minimum of the controller. The regulator skips pulses. Lower the switching frequency to ${eng(r.C[2].D / p.minimumOnTime * 0.9, 'Hz')} or less.`);
  if (r.toffMin < p.minimumOffTime) out.push(`Off-time ${eng(r.toffMin, 's')} at Vin min is under the ${eng(p.minimumOffTime, 's')} minimum. Lower the switching frequency.`);
  if (d.ind.isat < r.IpkLim) out.push(`Isat ${eng(d.ind.isat, 'A')} is below the ${eng(r.IpkLim, 'A')} peak at the current limit. Use a part with Isat ≥ ${eng(r.IpkLim * 1.1, 'A')} or lower the current limit.`);
  if (p.outputCurrentMin < r.C[2].Icrit) out.push(d.rect === 'sync'
    ? `Below ${eng(r.C[2].Icrit, 'A')} load (the minimum is ${eng(p.outputCurrentMin, 'A')}) the inductor current goes negative in forced PWM. The stage stays in CCM and the light-load efficiency drops. Diode emulation or PFM makes it discontinuous instead.`
    : `Below ${eng(r.C[2].Icrit, 'A')} load the stage goes discontinuous (the minimum is ${eng(p.outputCurrentMin, 'A')}). The duty falls and the DCM equations apply.`);
  if (r.ripW.tot > d.cout.allowedRippleVoltage) out.push(`Output ripple ${eng(r.ripW.tot, 'V')} is over the ${eng(d.cout.allowedRippleVoltage, 'V')} limit. The capacitors keep ${pct(r.Ceff1 / d.cout.c, 0)} of their value at ${eng(p.outputVoltage, 'V')}. Add capacitance or use a higher voltage rating.`);
  // peak current mode above 50 % duty needs Se ≥ Sf / 2 (TI SNVA555, Ridley): only a warning when the slope set is short
  const seNeed = (r.B ? (p.outputVoltage - r.vins[0]) : p.outputVoltage) / r.lMinTol / 2;
  if (d.ctl === 'pcm' && Math.max(...r.C.map(c => c.D)) > 0.5 && p.slopeCompensation < seNeed) out.push(`Duty goes above 50 % in peak current mode and the slope compensation ${+(p.slopeCompensation * 1e-6).toPrecision(3)} A/µs is under the ${+(seNeed * 1e-6).toPrecision(3)} A/µs needed against subharmonic oscillation. Raise the slope compensation or the inductance.`);
  return out;
}

/* ---------------------------------------------------------------- parts list */
const E6 = [1.0, 1.5, 2.2, 3.3, 4.7, 6.8];
/** the next E6 inductor value at or above x (3 % slack). Power inductors come mostly in E6 steps. */
export function indStd(x: number): number {
  if (!(x > 0) || !isFinite(x)) return x;
  const d = Math.floor(Math.log10(x));
  let best = Infinity;
  for (const e of [d - 1, d, d + 1]) for (const k of E6) { const v = +(k * 10 ** e).toPrecision(3); if (v >= x * 0.97 && v < best) best = v; }
  return best;
}
export function specRows(d: Design, r: Result) {
  d = normalizeAdvancedBuckDesign(d);
  const p = d.p, vmax = r.B ? p.outputVoltage : r.vins[2];
  const isatNeed = Math.max(r.wPk.Ipk * 1.2, r.IpkLim);
  return [
    { k: 'Inductor', v: [eng(indStd(r.lReq), 'H'), ' ±20 %'] },
    { k: 'Isat (30 % drop, 100 °C)', v: ['≥ ', eng(isatNeed, 'A')], sub: true },
    { k: 'Irms (40 °C rise)', v: ['≥ ', eng(r.ILrmsW * 1.2, 'A')], sub: true },
    { k: 'DCR', v: ['≤ ', eng(0.01 * p.outputVoltage * p.outputCurrentMax / r.ILrmsW ** 2, 'Ω'), ' (1 % loss)'], sub: true },
    { k: 'Output capacitance, effective', v: ['≥ ', eng(r.cReqRip, 'F'), ' after DC bias'] },
    { k: 'RMS current', v: ['≥ ', eng(Math.max(...r.C.map(c => c.IcoutRms)), 'A')], sub: true },
    { k: 'Input capacitance, effective', v: ['≥ ', eng(r.CinEff, 'F'), ', RMS ≥ ', eng(r.cinW.IcinRms, 'A')] },
    { k: 'Switches', v: ['Vds ≥ ', eng(Math.ceil(vmax * 1.3), 'V'), ', I ≥ ', eng(r.IpkLim, 'A'), ' peak'] },
  ];
}

/* ---------------------------------------------------------------- plots */
export function waveSeries(r: Result) {
  const T = 1 / r.fs;
  return r.Cmin.map(c => { const pts: [number, number][] = []; for (let k = 0; k < 2; k++) { const t0 = k * T; pts.push([t0, c.Iv], [t0 + c.D * T, c.Ipk], [t0 + T, c.Iv]); } return pts.map(q => [q[0] * 1e6, q[1]] as [number, number]); });
}
export function rollOffSeries(d: Design, r: Result) {
  d = normalizeAdvancedBuckDesign(d);
  const I1 = Math.max(d.ind.isat || 0, r.IpkLim) * 1.5, pts: [number, number][] = [], pts100: [number, number][] = [];
  for (let k = 0; k <= 120; k++) { const I = I1 * k / 120; pts.push([I, Lof(d.ind, I, 25) * 1e6]); pts100.push([I, Lof(d.ind, I, 100) * 1e6]); }
  return { pts, pts100 };
}
export function effSeries(d: Design, r: Result) {
  d = normalizeAdvancedBuckDesign(d);
  const out: [number, number][][] = [];
  for (let i = 0; i < 3; i++) { const pts: [number, number][] = []; for (let k = 0; k <= 40; k++) { const io = d.p.outputCurrentMax * Math.pow(10, -2 + 2.08 * k / 40); pts.push([io, point(d, r.vins[i], io, d.ind.l).eta * 100]); } out.push(pts); }
  return out;
}
export function biasSeries(c: { vr: number; pkg: string }) {
  const pts: [number, number][] = []; for (let k = 0; k <= 50; k++) { const v = c.vr * k / 50; pts.push([v, biasLeft(v, c.vr, c.pkg) * 100]); }
  return pts;
}
/** efficiency at nominal and the L needed vs switching frequency (100 kHz to 3 MHz) */
export function sweepSeries(d: Design, r: Result) {
  d = normalizeAdvancedBuckDesign(d);
  const p = d.p, B = r.B, eff: [number, number][] = [], lq: [number, number][] = [];
  for (let k = 0; k <= 30; k++) {
    const fs = 100e3 * Math.pow(30, k / 30);
    const lN = lReqOf(B, r.vins, p.outputVoltage, p.outputCurrentMax, fs, p.ripplePercent);
    const d2: Design = { ...d, ind: { ...d.ind, l: lN } };
    const pt = point(d2, p.inputVoltageNominal, p.outputCurrentMax, lN, { fs, dcrScale: Math.pow(lN / d.ind.l, 0.8) });
    eff.push([fs, pt.eta * 100]); lq.push([fs, lN * 1e6]);
  }
  return { eff, lq };
}

/* ---------------------------------------------------------------- power stage response */
type Cx = [number, number];
const cm = (a: Cx, b: Cx): Cx => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cdv = (a: Cx, b: Cx): Cx => { const q = b[0] ** 2 + b[1] ** 2; return [(a[0] * b[0] + a[1] * b[1]) / q, (a[1] * b[0] - a[0] * b[1]) / q]; };
const mag = (z: Cx) => Math.hypot(z[0], z[1]);
/** Control to output of the power stage. Peak current mode (and COT, the same single-pole approximation): one pole at
 *  the load, the ESR zero, the boost RHP zero, the fs / 2 pole. Voltage mode: the LC double pole (boost: L / (1 − D)²).
 *  The phase margin is a preview with a type II (current mode) or type III (voltage mode) compensator placed by the
 *  usual rules, its gain set for |T(fc)| = 1. */
export function bode(d: Design, r: Result) {
  d = normalizeAdvancedBuckDesign(d);
  const p = d.p, B = r.B, L = d.ind.l, C = r.Ceff, R = r.R, esr = r.esr, D = r.C[1].D, vin = r.C[1].vin;
  const Gp = (f: number): Cx => {
    const w = 2 * Math.PI * f;
    if (d.ctl !== 'vm') {
      const Ri = 0.1, k = B ? R * (1 - D) / (2 * Ri) : R / Ri;
      let g: Cx = [k, 0]; g = cm(g, [1, w * esr * C]); g = cdv(g, [1, w * R * C / (B ? 2 : 1)]); if (B) g = cm(g, [1, -w / (2 * Math.PI * r.frhp)]); g = cdv(g, [1, w / (Math.PI * p.switchingFrequency)]); return g;
    }
    const Le = B ? L / (1 - D) ** 2 : L, k = (B ? p.outputVoltage / (1 - D) : vin) / d.sw.vramp;
    let g: Cx = [k, 0]; g = cm(g, [1, w * esr * C]); if (B) g = cm(g, [1, -w / (2 * Math.PI * r.frhp)]);
    return cdv(g, [1 - w * w * Le * C, w * Le / R]);
  };
  const fc = Math.min(p.switchingFrequency / 10, B ? r.frhp / 4 : Infinity);
  const Gc0 = (f: number): Cx => {
    const w = 2 * Math.PI * f; let g = cdv([1, 0], [0, w]);
    if (d.ctl !== 'vm') { g = cm(g, [1, w / (2 * Math.PI * Math.min(r.fpole, fc / 5))]); g = cdv(g, [1, w / (2 * Math.PI * Math.min(r.fesr, p.switchingFrequency / 2))]); }
    else { g = cm(g, [1, w / (2 * Math.PI * r.f0)]); g = cm(g, [1, w / (2 * Math.PI * r.f0)]); g = cdv(g, [1, w / (2 * Math.PI * Math.min(r.fesr, p.switchingFrequency / 2))]); g = cdv(g, [1, w / (Math.PI * p.switchingFrequency)]); }
    return g;
  };
  const kc = 1 / mag(cm(Gp(fc), Gc0(fc)));
  const T = (f: number): Cx => { const z = cm(Gp(f), Gc0(f)); return [z[0] * kc, z[1] * kc]; };
  const gain: [number, number][] = [], ph: [number, number][] = [];
  let pm = NaN, last: number | null = null;
  for (let k = 0; k <= 160; k++) {
    const f = 10 * Math.pow(10, 5.3 * k / 160);
    const z = Gp(f), g = 20 * Math.log10(mag(z)), zl = T(f), gl = 20 * Math.log10(mag(zl));
    let a = Math.atan2(z[1], z[0]) * 180 / Math.PI; if (last !== null) { while (a - last > 180) a -= 360; while (a - last < -180) a += 360; } last = a;
    gain.push([f, g]); ph.push([f, a]);
    if (isNaN(pm) && gl < 0 && k) pm = 180 + Math.atan2(zl[1], zl[0]) * 180 / Math.PI;
  }
  const minA = Math.min(...ph.map(q => q[1])), off = minA < -360 ? 360 : 0;
  return { gain, phase: ph.map(([f, a]) => [f, clamp(a + off, -270, 90)] as [number, number]), pm, fc };
}

/* ---------------------------------------------------------------- inductor from the library */
export interface Pick { lmin: number; lmax: number; auto: boolean; isatM: number; irmsM: number; side: number; hmax: number; vend: Record<string, boolean>; satOnly: boolean; noIsat: boolean; hideFail: boolean; prio: 'bal' | 'eff' | 'small'; sel: string | null; placeAs: 'fit' | 'vendor'; place: boolean }
export const PRIO = { bal: { E: 1, T: 1, S: 0.5, M: 1, t: 'Balanced' }, eff: { E: 2, T: 1, S: 0.1, M: 1, t: 'Efficiency' }, small: { E: 0.5, T: 0.5, S: 2, M: 1, t: 'Smallest' } };
/** the design's inductor taken from a library part (the DCR is the maximum: typical × 1.1 where only the typical is known) */
export function indFromLib(q: LibInd): Ind {
  return { src: 'lib', part: q.id, mpn: q.mpn, vendor: q.vendor, fam: q.fam, size: q.sz, sim: q.sim, satModel: q.satModel, ck: q.ck,
    l: q.L, tol: q.tol, isat: q.isat ? q.isat.v : NaN, satDef: q.isat ? q.isat.drop : 30, satT: 25, irms: q.irms ? q.irms.v : NaN, dcr: q.dcrMax ?? q.dcr * DCR_MAX, mat: q.mat, coreK: 1, curve: q.curve ? { ...q.curve } as Curve : null };
}
export interface Ranked { q: LibInd; noData?: boolean; r?: Result; i30hot: number; mLim: number; area: number; lossPct: number; J: number; fail: boolean; why: string[]; warn: boolean; Lpk: number; Llim: number; chk?: ReturnType<typeof indCheck>; /** the footprint is unknown, or the part stores more energy per volume than any power inductor can */ sizeBad?: 'unknown' | 'implausible' }
/** Energy a power inductor can store per volume at its 30 % current: the catalog's parts with a full size reach
 *  0.05 to 2.6 µJ/mm³ (Murata 12xxAS 0.2, DFE 0.8, Vishay IHLP-2525CZ 2.6); 8 µJ/mm³ and more is a size the catalog
 *  read wrong (a case code taken in the wrong unit). */
export const E_PER_MM3_MAX = 8;
/** whether a part's size can be trusted for ranking: the footprint known and the stored energy plausible for it
 *  (an unknown height counts as the height filter) */
export function sizeCheck(q: LibInd, hmax: number): 'unknown' | 'implausible' | undefined {
  const [l, w, h] = q.sz;
  if (!(l > 0 && w > 0)) return 'unknown';
  if (!q.curve) return undefined;
  const i30 = iAtDrop(q.curve, 0.3);
  if (!isFinite(i30)) return undefined;
  const e = 0.5 * q.L * i30 * i30 * 1e6, vol = l * w * (h > 0 ? h : Math.max(hmax, 1));
  return e / vol > E_PER_MM3_MAX ? 'implausible' : undefined;
}
/** every library part through the whole design: the same solve() and indCheck() as a typed-in part. In Balanced and
 *  Smallest a part whose size is unknown or implausible ranks after every part with a size that can be trusted. */
export function rankLib(d: Design, lib: LibInd[], pk: Pick): Ranked[] {
  d = normalizeAdvancedBuckDesign(d);
  const w = PRIO[pk.prio], out: Ranked[] = [], p = d.p;
  for (const q of lib) {
    if (q.L < pk.lmin * 0.999 || q.L > pk.lmax * 1.001) continue;
    if (pk.vend[q.vendor] === false) continue;
    if (Math.max(q.sz[0], q.sz[1]) > pk.side || q.sz[2] > pk.hmax) continue;   // an unknown size (NaN) passes
    if (pk.satOnly && !q.satModel) continue;
    if (!q.curve || !q.irms) { if (pk.noIsat) out.push({ q, noData: true, J: Infinity, i30hot: NaN, mLim: NaN, area: q.sz[0] * q.sz[1], lossPct: NaN, fail: true, why: ['no Isat or Irms in the catalog'], warn: false, Lpk: NaN, Llim: NaN }); continue; }
    const d2: Design = { ...d, ind: indFromLib(q) };
    const r = solve(d2), chk = indCheck(d2, r);
    const why: string[] = [];
    const i30hot = iAtDrop(q.curve, 0.3) * MAT[q.mat].t100;
    const mLim = i30hot / r.IpkLim, area = isFinite(q.sz[0] * q.sz[1]) ? q.sz[0] * q.sz[1] : 1.5 * pk.side ** 2;   // unknown footprint: ranked as a part larger than the filter allows
    const lossPct = r.Pind / (p.outputVoltage * p.outputCurrentMax) * 100;
    if (i30hot < r.IpkLim * pk.isatM) why.push(`30 % drop at ${eng(i30hot, 'A')} (100 °C), under the limit peak`);
    if (q.irms.v < r.ILrmsW * pk.irmsM) why.push(`rated ${eng(q.irms.v, 'A')} < ${eng(r.ILrmsW * pk.irmsM, 'A')} RMS`);
    if (r.LlimHot / q.L < 0.5) why.push('L under 50 % at the limit peak');
    for (const b of chk.badRows) if (!/^(Isat vs current-limit|Irms rating)/.test(b)) why.push(b);
    const J = w.E * lossPct + w.T * r.dTind / 40 + w.S * area / 50 + w.M * 5 * Math.max(0, 1.2 - mLim);
    const sizeBad = sizeCheck(q, pk.hmax);
    out.push({ q, r, chk, i30hot, mLim, area, lossPct, J, fail: why.length > 0, why, warn: chk.warn, Lpk: r.LpkHot / q.L, Llim: r.LlimHot / q.L, sizeBad });
  }
  const tier = (x: Ranked) => (pk.prio !== 'eff' && x.sizeBad ? 1 : 0);
  out.sort((a, b) => (+!!a.noData - +!!b.noData) || (+a.fail - +b.fail) || (tier(a) - tier(b)) || (a.J - b.J));
  return out;
}
/** the L window of the picker from the design: 0.8 × to 2.2 × the ripple target's L */
export const pickWindow = (lReq: number) => ({ lmin: +(lReq * 0.8).toPrecision(2), lmax: +(lReq * 2.2).toPrecision(2) });
/** the part as modelled (with its curve) and as a model without saturation would show it, at the worst-peak corner */
export function libCompare(d: Design, rows: Ranked[], r: Result) {
  d = normalizeAdvancedBuckDesign(d);
  const w = r.wPk;
  return rows.filter(x => !x.fail && !x.noData).slice(0, 3).map(x => {
    const dc: Design = { ...d, ind: indFromLib(x.q) };
    const calc = point(dc, w.vin, w.iout, x.q.Lm);
    const flat = point({ ...dc, ind: { ...dc.ind, curve: null, isat: Infinity } }, w.vin, w.iout, x.q.Lm);
    return { x, calc, asIs: x.q.sim === 'pspice' ? null : x.q.satModel ? calc : flat };
  });
}
/** 8 points of the part's curve for the engine's `lisat` (up to 3 × the 30 % current) */
export function lisatPts(c: Curve): [number, number][] {
  const i30 = iAtDrop(c, 0.3), top = isFinite(i30) ? i30 : c.k === 'pts' ? c.pts[c.pts.length - 1][0] / 3 : 1;
  return [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3].map(k => [+(k * top).toPrecision(3), +curveRatio(c, k * top).toFixed(3)] as [number, number]);
}

/* ---------------------------------------------------------------- regulator from the library */
export interface RegPick { vinM: number; rect: 'any' | 'sync' | 'diode'; kind: 'any' | 'conv' | 'ctrl'; simOnly: boolean; hideFail: boolean; sel: string | null }
export const fsTxt = (q: Reg) => (q.fs.length === 1 ? `${eng(q.fs[0], 'Hz')} fixed` : q.fsSel ? `${eng(q.fs[0], 'Hz')} or ${eng(q.fs[1], 'Hz')}` : q.fs[0] ? `${eng(q.fs[0], 'Hz')} to ${eng(q.fs[1], 'Hz')}` : `up to ${eng(q.fs[1], 'Hz')}`);
export const ctlTxt = (c: string) => ({ pcm: 'Peak current', vm: 'Voltage mode', cot: 'COT', hyst: 'Hysteretic' } as Record<string, string>)[c] || 'n/s';
export const simTxt = (q: Reg) => (q.st === 'pspice' ? 'PSpice only (encrypted)' : q.st === 'converted' ? 'ngspice, converted' : q.st === 'broken' ? 'does not run' : 'ngspice');
/** what "Use this part" writes into the design: fs, current limit, timing, rectifier, control and the Rds(on) */
export function regApply(d: Design, q: Reg, r: Result): Design {
  d = normalizeAdvancedBuckDesign(d);
  const p = { ...d.p }, sw = { ...d.sw };
  let rect = d.rect, ctl = d.ctl;
  if (q.fs.length === 1) p.switchingFrequency = q.fs[0];
  else if (q.fsSel) p.switchingFrequency = Math.abs(p.switchingFrequency - q.fs[0]) < Math.abs(p.switchingFrequency - q.fs[1]) ? q.fs[0] : q.fs[1];
  else p.switchingFrequency = clamp(p.switchingFrequency, q.fs[0] || p.switchingFrequency, q.fs[1]);
  if (q.ilim) p.currentLimit = q.ilimProg ? Math.min(q.ilim, Math.ceil(r.wPk.Ipk * 1.3 * 10) / 10) : q.ilim;
  if (q.ton) p.minimumOnTime = q.ton;
  if (q.toff) p.minimumOffTime = q.toff;
  rect = q.sync ? 'sync' : 'diode';
  if (q.ctl === 'pcm' || q.ctl === 'vm' || q.ctl === 'cot') ctl = q.ctl;
  if (q.kind === 'conv') {
    const [a, b] = q.rds;
    if (d.stage === 'buck') { if (a) sw.rhs = a; if (b) sw.rls = b; } else { if (a) sw.rls = a; if (b) sw.rhs = b; }
  }
  return { ...d, p, sw, rect, ctl };
}
/** the checks a chip adds */
export function regCheck(d: Design, r: Result, q: Reg, vinM: number): Row[] {
  d = normalizeAdvancedBuckDesign(d);
  const p = d.p, B = r.B, rows: Row[] = [];
  rows.push(row('Vin max rating', eng(q.vin[1], 'V'), `design ${eng(r.vins[2], 'V')}`, verdict(q.vin[1] / r.vins[2], vinM, 1), `${(q.vin[1] / r.vins[2]).toFixed(2)}×`));
  rows.push(row('Vin min rating', eng(q.vin[0], 'V'), `design ${eng(r.vins[0], 'V')}`, q.vin[0] <= r.vins[0] ? 'ok' : 'bad', q.vin[0] <= r.vins[0] ? 'OK' : 'too high'));
  const vo = p.outputVoltage >= q.vout[0] && p.outputVoltage <= q.vout[1];
  rows.push(row('Vout range', `${eng(q.vout[0] || 0, 'V')} to ${eng(q.vout[1], 'V')}`, `design ${eng(p.outputVoltage, 'V')}`, vo ? 'ok' : 'bad', vo ? 'OK' : 'outside'));
  if (q.kind === 'ctrl') rows.push(row('Current rating', 'external FETs', `peak ${eng(r.wPk.Ipk, 'A')}`, 'ok', 'FETs'));
  else if (!B && q.iout) rows.push(row('Output current rating', eng(q.iout, 'A'), `load ${eng(p.outputCurrentMax, 'A')}`, verdict(q.iout / p.outputCurrentMax, 1.2, 1), `${(q.iout / p.outputCurrentMax).toFixed(2)}×`));
  else if (!B) rows.push(row('Output current rating', 'not in catalog', `load ${eng(p.outputCurrentMax, 'A')}`, 'warn', 'datasheet'));
  if (q.kind === 'conv' && !q.rds[0]) rows.push(row('Rds(on)', 'not in catalog', `design ${eng(d.sw.rhs, 'Ω')} / ${eng(d.sw.rls, 'Ω')} kept`, 'warn', 'datasheet'));
  if (q.kind === 'ctrl') rows.push(row('Current limit', eng(p.currentLimit, 'A'), 'set by RSENSE', 'ok', 'RSENSE'));
  else if (q.ilim) rows.push(row(B ? 'Switch limit vs peak' : 'Current limit vs peak', `${eng(p.currentLimit, 'A')}${q.ilimProg ? ', RILIM' : ''}`, `peak ${eng(r.wPk.Ipk, 'A')}`, verdict(p.currentLimit / r.wPk.Ipk, 1.2, 1), `${(p.currentLimit / r.wPk.Ipk).toFixed(2)}×`));
  else rows.push(row('Current limit vs peak', 'not in catalog', `peak ${eng(r.wPk.Ipk, 'A')}`, 'warn', 'datasheet'));
  const fsOk = q.fs.length === 1 || q.fsSel ? q.fs.some(f => Math.abs(f - p.switchingFrequency) <= 1e-6 * f) : p.switchingFrequency >= (q.fs[0] || 0) && p.switchingFrequency <= q.fs[1];
  rows.push(row('Switching frequency', fsTxt(q), `design ${eng(p.switchingFrequency, 'Hz')}`, fsOk ? 'ok' : 'bad', fsOk ? 'OK' : 'outside'));
  if (q.ton) rows.push(row('Min on-time at Vin max', eng(q.ton, 's'), `on-time ${eng(r.tonMin, 's')}`, verdict(r.tonMin / q.ton, 1.2, 1), `${(r.tonMin / q.ton).toFixed(2)}×`));
  else rows.push(row('Min on-time at Vin max', 'not in catalog', `on-time ${eng(r.tonMin, 's')}`, 'warn', 'datasheet'));
  const f0 = 1 / (2 * Math.PI * Math.sqrt(d.ind.l * r.Ceff));
  if (q.comp === 'ext') rows.push(row('Compensation', 'COMP pin', `LC ${eng(f0, 'Hz')}`, 'ok', 'Type II / III'));
  else rows.push(row('Internal comp. vs Cout', q.ctl === 'cot' ? 'COT' : 'fixed', `LC ${eng(f0, 'Hz')}, ${eng(r.Ceff, 'F')}`, 'warn', 'Cout table'));
  if (B) {
    const fc = Math.min(r.fs / 10, r.frhp / 4);
    rows.push(row('RHP zero vs crossover', eng(r.frhp, 'Hz'), q.comp === 'ext' ? `fc ≤ ${eng(fc, 'Hz')}` : 'fixed fc n/s', q.comp === 'ext' ? verdict(r.frhp / 4 / (r.fs / 10), 1, 0) : 'warn', q.comp === 'ext' ? (r.frhp / 4 >= r.fs / 10 ? 'OK' : 'limits fc') : 'datasheet'));
  }
  rows.push(row('Simulate', simTxt(q), q.avg ? `averaged ${q.avg}` : 'transient only', q.st === 'pspice' || q.st === 'broken' ? 'warn' : 'ok', q.st === 'pspice' ? 'PSpice' : q.st === 'broken' ? 'no' : 'model loads'));
  return rows;
}
export interface RankedReg { q: Reg; d: Design; r: Result; rows: Row[]; fail: boolean; why: string[]; warn: number; J: number; eta: number; ind: ReturnType<typeof indCheck> }
/** every library regulator for this stage, run through the whole design with its own numbers; ranked by the loss at
 *  Vin nominal, then the warnings */
export function rankRegs(d: Design, regs: Reg[], rp: RegPick): RankedReg[] {
  d = normalizeAdvancedBuckDesign(d);
  const out: RankedReg[] = [], r0 = solve(d);
  for (const q of regs) {
    if (q.topo !== d.stage && !q.topos?.includes(d.stage)) continue;
    if (rp.rect !== 'any' && (rp.rect === 'sync') !== q.sync) continue;
    if (rp.kind !== 'any' && rp.kind !== q.kind) continue;
    if (rp.simOnly && (q.st === 'pspice' || q.st === 'broken')) continue;
    const d2 = regApply(d, q, r0), r = solve(d2), ind = indCheck(d2, r);
    const rows = regCheck(d2, r, q, rp.vinM);
    const bad = rows.filter(x => x.st === 'bad'), warn = rows.filter(x => x.st === 'warn');
    const J = (1 - r.C[1].eta) * 100 + 0.5 * warn.length + (q.st === 'pspice' ? 0.5 : 0);
    out.push({ q, d: d2, r, rows, ind, fail: bad.length > 0, why: bad.map(x => `${x.label} ${x.value}, ${x.limit}`), warn: warn.length, J, eta: r.C[1].eta });
  }
  out.sort((a, b) => (+a.fail - +b.fail) || (a.J - b.J));
  return out;
}
/** the circuit lines the regulator would be placed with */
export function regPlaceLines(d: Design, q: Reg) {
  d = normalizeAdvancedBuckDesign(d);
  const p = d.p, vref = q.vref, r2 = 10e3, r1 = vref ? r2 * (p.outputVoltage / vref - 1) : NaN;
  const has = (re: string) => !!q.pins && new RegExp(`(^| )(${re})( |$)`).test(q.pins);
  const ind = d.ind.src === 'lib' && d.ind.mpn ? d.ind.mpn : eng(d.ind.l, 'H');
  return [
    `U1  subckt ${q.model}`, `    ${q.lib}`, `    modelId ${q.id}`, `L1  ${ind}`,
    `C   Cout ${d.cout.n} × ${eng(d.cout.c, 'F')} ${d.cout.pkg}, Cin ${d.cin.n} × ${eng(d.cin.c, 'F')}`,
    vref ? `FB  R1 ${eng(r1, 'Ω')}, R2 ${eng(r2, 'Ω')} for ${eng(p.outputVoltage, 'V')} (Vref ${vref} V)` : 'FB  divider: Vref not in catalog',
    ...(has('BOOT|VBST|CBOOT|Boot|BST|HB') ? ['    bootstrap capacitor 100 nF'] : []),
    ...(has('RT|RT_CLK|RT_SYNC|FREQ|FSW|FREQ_SYNC|SYNC_RT_IN') && q.fs.length > 1 && !q.fsSel ? [`    RT for ${eng(p.switchingFrequency, 'Hz')}: datasheet equation`] : []),
    ...(has('COMP') ? ['    COMP network from the compensation calculator'] : []),
    ...(has('SS|SS_TR') ? [`    soft-start capacitor for ${eng(p.softStartDuration, 's')}`] : []),
    ...(q.kind === 'ctrl' ? [`    FETs ${eng(d.sw.rhs, 'Ω')} / ${eng(d.sw.rls, 'Ω')}, RSENSE for ${eng(p.currentLimit, 'A')}`] : []),
    ...(!q.sync ? [`    Schottky diode, Vf ${d.sw.vf} V`] : []),
  ];
}

/* ---------------------------------------------------------------- the placed circuit (Verify in simulation) */
/** The stage the Verify tab places at one input corner: ideal switches with Ron = Rds(on) (sync) or a Schottky diode,
 *  the inductor with its DCR and saturation, the output bank as one capacitor with its ESR and DC-bias curve, and the load Vout / Iout max. The duty is the one that gives Vout with the conduction drops; switching losses
 *  are not in an ideal-switch circuit. A typed part's Isat becomes the engine's `isat` (its 50 % point, so
 *  isat = Isat / √(drop / (1 − drop)): × 1.53 for a 30 % drop); a library part's curve becomes `lisat` points. */
export interface Placed {
  boost: boolean; sync: boolean; vin: number; vout: number; iout: number; fs: number; d: number; rload: number;
  ind: { l: number; dcr: number; isat?: number; lisat?: [number, number][]; ic: number };
  cap: { c: number; esr: number; esl: number; cbias: [number, number][]; ic: number };
  rhs: number; rls: number; vf: number;
  /** what the calculator predicts for this circuit */
  pred: { vout: number; iavg: number; dil: number; ipk: number; imin: number; dv: number; ceff: number; lAvg: number };
}
/** L(i) of the placed inductor, the engine's own law */
export function placedRatio(ind: Placed['ind']): (i: number) => number {
  if (ind.lisat) { const c: Curve = { k: 'pts', pts: ind.lisat }; return i => curveRatio(c, i); }
  if (ind.isat) { const s = ind.isat; return i => 1 / (1 + (i / s) ** 2); }
  return () => 1;
}
/** the ripple current from the flux balance: ∫ L(i) di over the swing = V_L · t_on */
export function rippleFlux(L0: number, ratio: (i: number) => number, iavg: number, vt: number): number {
  const flux = (a: number, b: number) => { const n = 64, h = (b - a) / n; let s = 0; for (let k = 0; k < n; k++) s += ratio(a + (k + 0.5) * h); return s * h * L0; };
  let lo = 0, hi = vt / (L0 * Math.max(ratio(Math.abs(iavg)), 1e-3)) * 4 + 1e-9;
  for (let k = 0; k < 80; k++) { const m = (lo + hi) / 2; if (flux(iavg - m / 2, iavg + m / 2) < vt) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
/** the output ripple of the actual waveform: the capacitor current integrated over a period, plus ESR and ESL terms */
export function rippleWaveL(boost: boolean, iout: number, d: number, fs: number, imin: number, ipk: number, c: number, esr: number, esl: number) {
  const N = 4000, T = 1 / fs, dt = T / N, ton = d * T;
  const ic = (t: number) => (boost ? (t < ton ? -iout : ipk + (imin - ipk) * (t - ton) / (T - ton) - iout) : (t < ton ? imin + (ipk - imin) * t / ton : ipk + (imin - ipk) * (t - ton) / (T - ton)) - iout);
  const didt = (t: number) => (boost ? (t < ton ? 0 : (imin - ipk) / (T - ton)) : (t < ton ? (ipk - imin) / ton : (imin - ipk) / (T - ton)));
  let vc = 0, lo = Infinity, hi = -Infinity;
  for (let k = 0; k < N; k++) { const t = (k + 0.5) * dt, i = ic(t); vc += i * dt / c; const v = vc + esr * i + esl * didt(t); lo = Math.min(lo, v); hi = Math.max(hi, v); }
  return hi - lo;
}
/** opt.ind: the inductor is a vendor model, with its own L, DCR and L(i) law (the prediction follows the model: a
 *  model without saturation stays flat) */
export function placed(d: Design, r: Result, corner: 0 | 1 | 2, opt: { ind?: { l: number; dcr: number; ratio: (i: number) => number } } = {}): Placed {
  d = normalizeAdvancedBuckDesign(d);
  const p = d.p, B = r.B, sync = d.rect === 'sync', vin = r.vins[corner], vout = p.outputVoltage, iout = p.outputCurrentMax, fs = p.switchingFrequency;
  const rhs = d.sw.rhs, rls = d.sw.rls, vf = d.sw.vf, dcr = opt.ind?.dcr ?? d.ind.dcr, ind = opt.ind ? { ...d.ind, l: opt.ind.l, curve: null, isat: NaN } : d.ind;
  // the inductor as placed
  let pi: Placed['ind'];
  if (ind.curve) pi = { l: ind.l, dcr, lisat: lisatPts(ind.curve), ic: 0 };
  else if (isFinite(ind.isat) && ind.isat > 0) { const q = ind.satDef / 100; pi = { l: ind.l, dcr, isat: +(ind.isat / Math.sqrt(q / (1 - q))).toPrecision(4), ic: 0 }; }
  else pi = { l: ind.l, dcr, ic: 0 };
  // the duty that gives Vout with the conduction drops (bisection on the switch-node balance)
  const vNode = (D: number) => {
    const IL = B ? iout / (1 - D) : iout;
    if (!B) return D * (vin - IL * rhs) + (1 - D) * (sync ? -IL * rls : -vf) - IL * dcr;   // = Vout
    // boost: Vin − IL·DCR = (1 − D)·(Vout + drop) + D·IL·Rls
    return vin - IL * dcr - D * IL * rls - (1 - D) * (sync ? IL * rhs : vf);             // = (1 − D)·Vout
  };
  // short: D too small; the first crossing from below is the operating duty (a boost has a second one near D = 1)
  const short = (D: number) => (B ? vNode(D) < (1 - D) * vout : vNode(D) < vout);
  let lo = 0.005, hi = 0.97;
  for (let D = 0.005; D <= 0.97; D += 0.005) if (!short(D)) { hi = D; lo = Math.max(0.005, D - 0.005); break; }
  for (let k = 0; k < 50; k++) { const D = (lo + hi) / 2; if (short(D)) lo = D; else hi = D; }
  const D = (lo + hi) / 2;
  const iavg = B ? iout / (1 - D) : iout;
  const ratio = opt.ind?.ratio ?? placedRatio(pi);
  const vl = B ? vin - iavg * (dcr + rls) : vin - vout - iavg * (rhs + dcr);
  const dil = rippleFlux(ind.l, ratio, iavg, vl * D / fs);
  pi.ic = iavg;
  // the output bank as one capacitor: n × C with its DC-bias curve and ESR / n. No ESL: the calculator gives its
  // spike separately. With 0.13 nH of ESL the simulated ripple rose 1.2 mV (+20 %) where the ideal waveform gives
  // -0.5 mV (the ESL square wave is in phase with the capacitor term's extremes), so the edges add something the
  // ideal-switch circuit makes and a real board does not show the same way
  const cb = d.cout, ceff = r.Ceff;
  const cbias: [number, number][] = [];
  for (let k = 0; k <= 8; k++) { const v = cb.vr * k / 8; cbias.push([+v.toPrecision(4), +biasLeft(v, cb.vr, cb.pkg).toFixed(4)]); }
  const esl = 0, esr = cb.esr / cb.n;
  const ipk = iavg + dil / 2, imin = iavg - dil / 2;
  // ceff: the small-signal C at Vout from the same curve the engine interpolates linearly
  const ratioC = curveRatio({ k: 'pts', pts: cbias }, vout), cPlaced = cb.c * cb.n * ratioC;
  const dv = rippleWaveL(B, iout, D, fs, imin, ipk, cPlaced, esr, esl);
  return {
    boost: B, sync, vin, vout, iout, fs, d: D, rload: vout / iout,
    ind: pi, cap: { c: cb.c * cb.n, esr, esl, cbias, ic: vout }, rhs, rls, vf,
    pred: { vout, iavg, dil, ipk, imin, dv, ceff: isFinite(ceff) ? cPlaced : NaN, lAvg: ind.l * ratio(iavg) },
  };
}
