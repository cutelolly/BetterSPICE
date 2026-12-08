// Crystal load capacitors, Advanced model (0.8.1).
//   Load:    CL = C1 C2 / (C1 + C2) + Cs;  f(CL) = fs (1 + Cm / (2 (C0 + CL))), so a load error gives
//            df/f = Cm/2 (1/(C0 + CL') - 1/(C0 + CL)) and the pulling is S = -Cm / (2 (C0 + CL)^2)  (the relation of the engine's xtal).
//   Margin:  gm_crit = 4 (ESR + Rext) (2 pi f)^2 (C0 + CL)^2, gain margin gm / gm_crit >= 5 (ST AN2867).
//   Neg. R:  Vittoz, Degrauwe, Bitz, IEEE JSSC 23(3) 1988: Rn = -gm Ca Cb / ((gm C0)^2 + w^2 (Ca Cb + C0 (Ca + Cb))^2), Ca and Cb the
//            node capacitances (load capacitor plus 2 Cs each, so Ca Cb / (Ca + Cb) = CL). With Ca = Cb = 2 CL and small gm it
//            is exactly AN2867's gm_crit. Start-up: the envelope grows as e^(t (|Rn| - R) / 2 Lm), Lm = 1 / (w^2 Cm).
//   Drive:   I = 2 pi f Vpp Ctot / (2 sqrt 2) at the input pin, DL = ESR I^2 (AN2867, the voltage method).
import { eng, ppm, range, nearest, neighbours, TWO_PI, type Chk, worstOf } from '../timing/common';
import { verdict } from '../plot';
import { tr, trf } from '@/i18n/tr';

/** the frequency error in ppm against the crystal's CL, a 32.768 kHz tuning fork parabola or an AT-cut curve scaled to the stability */
export function xtTemp(s: any, T: number, edge = 0): number {
  const x = s.x;
  if (s.head.kind === 'khz') { const k = edge > 0 ? 0.028 : edge < 0 ? 0.040 : 0.034, T0 = edge > 0 ? 25 : edge < 0 ? (T > 25 ? 20 : 30) : 25; return -k * (T - T0) ** 2; }
  // AT-cut: a cubic of the usual shape, scaled so -40 to 85 °C stays inside the stability that was entered (an illustration)
  const cub = (t: number) => 1e-4 * (t - 27) ** 3 - 0.33 * (t - 27), mx = Math.max(...range(-40, 85, 50).map(t => Math.abs(cub(t))));
  return edge ? edge * x.stab : cub(T) / mx * x.stab * 0.85;
}
/** the load capacitance of two capacitors and the stray */
export const CLof = (a: number, c: number, cs: number) => a * c / (a + c) + cs;
/** the exact load error (ppm) for a crystal with the given C0, Cm and CL */
export const loadErr = (cm: number, c0: number, clWant: number, clNow: number) => cm / 2 * (1 / (c0 + clNow) - 1 / (c0 + clWant)) * 1e6;

export function xtSolve(s: any): any {
  const x = s.x, b = s.b, o = s.o, W: string[] = [], w = TWO_PI * x.f, khz = s.head.kind === 'khz';
  const exact = 2 * (x.cl - b.cs);
  const c1 = s.head.caps === 'sug' ? nearest(exact, b.ser) : b.c1, c2 = s.head.caps === 'sug' ? nearest(exact, b.ser) : b.c2;
  const cl = CLof(c1, c2, b.cs);
  const load = (CLx: number) => loadErr(x.cm, x.c0, x.cl, CLx);
  let lo = Infinity, hi = -Infinity;
  for (const k1 of [-1, 1]) for (const k2 of [-1, 1]) for (const ks of [-1, 1]) { const e = load(CLof(c1 * (1 + k1 * b.ctol / 100), c2 * (1 + k2 * b.ctol / 100), b.cs + ks * b.csu)); lo = Math.min(lo, e); hi = Math.max(hi, e); }
  const err0 = load(cl), S = -x.cm / (2 * (x.c0 + cl) ** 2) * 1e-12 * 1e6;
  const R = x.esr + o.rext;
  const gmc = 4 * R * w * w * (x.c0 + cl) ** 2, margin = o.gm / gmc;
  const Ca = c1 + 2 * b.cs, Cb = c2 + 2 * b.cs, C3 = x.c0;
  const Rn = (gm: number) => -gm * Ca * Cb / ((gm * C3) ** 2 + w * w * (Ca * Cb + C3 * (Ca + Cb)) ** 2);
  const gmOpt = w * (Ca * Cb + C3 * (Ca + Cb)) / C3, RnMax = Math.abs(Rn(gmOpt));
  const rn = Math.abs(Rn(o.gm));
  const Lm = 1 / (w * w * x.cm), alpha = (rn - R) / (2 * Lm), tStart = alpha > 0 ? Math.log(1e6) / alpha : Infinity;
  const Iq = w * o.vpp * Ca / (2 * Math.SQRT2), DL = x.esr * Iq * Iq;
  const rextSug = 1 / (w * c2);
  const gmcR = 4 * (x.esr + rextSug) * w * w * (x.c0 + cl) ** 2;
  // frequency budget (ppm)
  const tempW = khz ? Math.max(...range(o.tmin, o.tmax, 40).map(T => Math.abs(xtTemp(s, T, -1)))) : x.stab;
  const aging = x.age * (1 + Math.log10(Math.max(x.years, 1)));
  const loadW = Math.max(Math.abs(lo), Math.abs(hi));
  const bud: [string, number][] = [['Tolerance at 25 °C', x.tol], [khz ? `Temperature ${o.tmin} to ${o.tmax} °C (parabola)` : 'Stability over temperature', tempW], [`Aging, ${x.years} years`, aging], ['Load capacitance error', loadW]];
  const total = bud.reduce((a, q) => a + q[1], 0), rss = Math.sqrt(bud.reduce((a, q) => a + q[1] ** 2, 0));
  const r: any = { s, khz, c1, c2, exact, cl, load, err0, lo, hi, S, gmc, margin, Rn, gmOpt, RnMax, rn, R, Lm, alpha, tStart, Iq, DL, rextSug, gmcR, bud, total, rss, W, w, CLof };
  const C: Chk[] = [];
  C.push(['Gain margin gm / gm_crit', `${margin.toFixed(1)}×`, `gm ${eng(o.gm, 'A/V')}, crit ${eng(gmc, 'A/V')}`, verdict(margin, 5, 3), margin >= 5 ? 'OK' : 'low']);
  C.push(['Negative resistance vs ESR', eng(-rn, 'Ω'), `ESR${o.rext ? ' + Rext' : ''} ${eng(R, 'Ω')}`, verdict(rn / R, 5, 3), `${(rn / R).toFixed(1)}×`]);
  C.push(['Best |Rn| any gm can give', eng(RnMax, 'Ω'), `at gm ${eng(gmOpt, 'A/V')}`, verdict(RnMax / R, 5, 3), `${(RnMax / R).toFixed(0)}× ESR`]);
  C.push(['Drive level', eng(DL, 'W'), `crystal max ${eng(x.dl, 'W')}`, verdict(x.dl / DL, 1.25, 1), `${(DL / x.dl * 100).toFixed(0)} %`]);
  C.push(['Load capacitors vs stray', eng(Math.min(c1, c2), 'F'), `stray ${eng(b.cs, 'F')} ±${eng(b.csu, 'F')}`, Math.min(c1, c2) >= 6e-12 ? 'ok' : 'warn', Math.min(c1, c2) >= 6e-12 ? 'OK' : 'stray rules']);
  C.push(['Load error (all tolerances)', `${ppm(lo)} / ${ppm(hi)}`, `${ppm(S, 2)}/pF`, verdict(o.req / 4 / Math.max(loadW, 1e-9), 1, 0.5), `±${loadW.toFixed(1)} ppm`]);
  C.push(['Frequency budget vs target', `±${total.toFixed(0)} ppm`, `target ±${o.req} ppm`, verdict(o.req / total, 1, 0.8), total <= o.req ? 'OK' : 'over']);
  r.checks = C; r.verdict = worstOf(C);
  if (margin < 5) W.push(trf('Gain margin {p0} is below 5, so start-up over temperature and aging is uncertain. Use a crystal with ESR ≤ {p1} or a lower CL ({p2} gives margin 5), or a stronger drive setting.', {
    p0: margin.toFixed(1),
    p1: eng(o.gm / (5 * 4 * w * w * (x.c0 + cl) ** 2) - o.rext, 'Ω'),
    p2: eng(Math.max(4e-12, Math.sqrt(o.gm / (5 * 4 * R * w * w)) - x.c0), 'F'),
  }));
  if (DL > x.dl) W.push(trf("Drive level {p0} is over the crystal's {p1}. It ages fast and can crack. Add Rext ≈ {p2} (the reactance of C2, AN2867), which gives a margin of {p3}, or lower the drive setting.", {
    p0: eng(DL, 'W'),
    p1: eng(x.dl, 'W'),
    p2: eng(rextSug, 'Ω'),
    p3: (o.gm / gmcR).toFixed(1),
  }));
  if (total > o.req) W.push(trf('Worst-case budget ±{p0} ppm against the ±{p1} ppm target ({p2}). {p3}', {
    p0: total.toFixed(0),
    p1: o.req,
    p2: khz ? trf('the 32.768 kHz tuning fork loses up to {p0} ppm at the temperature ends', { p0: tempW.toFixed(0) }) : tr('tolerance + stability + aging + load'),
    p3: khz ? trf('{p0} s/day. Calibrate in firmware or use a TCXO or a compensated RTC.', { p0: (tempW * 0.0864).toFixed(1) }) : tr('Use a ±10 ppm / ±10 ppm crystal or a TCXO.'),
  }));
  if (Math.abs(err0) > 5) {
    const head = trf('The {p0} capacitors give CL {p1} against {p2}, {p3}.', { p0: b.ser, p1: eng(cl, 'F'), p2: eng(x.cl, 'F'), p3: ppm(err0) });
    W.push(s.head.caps === 'sug' ? `${head} ${trf('{p0} is the exact value. Two capacitors in parallel or the next series get closer.', { p0: eng(exact, 'F') })}` : head);
  }
  if (rn / R < 3 && margin >= 5) W.push(tr('gm_crit passes but the negative resistance with C0 and the pin capacitance is below 3 × ESR. Use a smaller CL.'));
  return r;
}
export { neighbours };
