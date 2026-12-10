// Curves for comparing two or three candidate models in the Assign model dialog: diode forward I-V, MOSFET Id-Vgs and
// Rds(on) against Vgs, BJT hFE against Ic. The line of each model is computed from its live-view parameters (the fitted
// model-params record: the same numbers the live view runs), with the device equations of the SPICE models those
// parameters belong to (Shockley diode with series resistance, square-law MOSFET with source / drain resistance,
// Gummel-Poon current gain with low-current recombination, high injection and the forward and reverse Early effect). The dots are the
// catalog's bench results, measured on the vendor model itself in ngspice. Pure functions: no fetching here.
import { decade, pow10 } from '../analysis/decimate';

export interface Pt { x: number; y: number }
export interface Axis { label: string; unit: string; log: boolean }
export interface ChartSpec { id: string; title: string; x: Axis; y: Axis; cond: string }
export interface Series { line: Pt[]; points: Pt[]; note?: string }
type P = Record<string, number | undefined>;
type M = Record<string, number | string> | undefined;

const VT = 0.025852; // kT/q at 27 °C
const DIODES = ['diode', 'zener', 'schottky', 'led'];
const MOS = ['nmos', 'pmos'];
const BJT = ['npn', 'pnp'];

/** The family of curves a catalog kind is compared with ('' when there is none). */
export function familyOf(kind: string): 'diode' | 'mos' | 'bjt' | '' {
  return DIODES.includes(kind) ? 'diode' : MOS.includes(kind) ? 'mos' : BJT.includes(kind) ? 'bjt' : '';
}

/** The charts of a family. */
export function chartsFor(kind: string): ChartSpec[] {
  switch (familyOf(kind)) {
    case 'diode': return [{ id: 'iv', title: 'Forward current against forward voltage', x: { label: 'Vf', unit: 'V', log: false }, y: { label: 'If', unit: 'A', log: true }, cond: '27 °C' }];
    case 'mos': return [
      { id: 'idvgs', title: 'Drain current against gate voltage', x: { label: '|Vgs|', unit: 'V', log: false }, y: { label: '|Id|', unit: 'A', log: true }, cond: '|Vds| = 10 V, 27 °C' },
      { id: 'rds', title: 'Rds(on) against gate voltage', x: { label: '|Vgs|', unit: 'V', log: false }, y: { label: 'Rds(on)', unit: 'Ω', log: true }, cond: '|Vds| = 0.1 V, 27 °C' },
    ];
    case 'bjt': return [{ id: 'hfe', title: 'Current gain against collector current', x: { label: '|Ic|', unit: 'A', log: true }, y: { label: 'hFE', unit: '', log: false }, cond: '|Vce| = 2 V, 27 °C' }];
    default: return [];
  }
}

const num = (m: M, k: string): number | undefined => { const v = m?.[k]; return typeof v === 'number' && isFinite(v) ? v : undefined; };
const pos = (v: number | undefined, d: number) => (v !== undefined && isFinite(v) && v > 0 ? v : d);
const logspace = (a: number, b: number, n: number) => Array.from({ length: n }, (_, i) => a * Math.pow(b / a, i / (n - 1)));

/** One model's line and dots on a chart. `params`: its live-view parameters; `m`: its stored bench results. */
export function seriesFor(chart: ChartSpec, _kind: string, params: P | undefined, m: M): Series {
  const p = params ?? {};
  switch (chart.id) {
    case 'iv': return diodeIV(p, m);
    case 'idvgs': return mosIdVgs(p, m);
    case 'rds': return mosRds(p, m);
    case 'hfe': return bjtHfe(p, m);
    default: return { line: [], points: [] };
  }
}

// ---------- diode ----------
function diodeIV(p: P, m: M): Series {
  const points: Pt[] = [];
  for (const [k, i] of [['vf_1m', 1e-3], ['vf_10m', 1e-2], ['vf_100m', 0.1], ['vf_1', 1]] as const) {
    const v = num(m, k);
    if (v !== undefined) points.push({ x: v, y: i });
  }
  const is = p.is, n = pos(p.n, 1), rs = Math.max(0, p.rs ?? 0);
  if (!(is && is > 0)) return { line: [], points, note: 'no fitted diode parameters' };
  // high injection (IKF, as ngspice writes it: I = Ii / (1 + sqrt(Ii / IKF))): the ideal current Ii behind a current I
  const ikf = p.ikf && p.ikf > 0 ? p.ikf : 0;
  const ideal = (i: number) => { if (!ikf) return i; const s = (i / Math.sqrt(ikf) + Math.sqrt(i * i / ikf + 4 * i)) / 2; return s * s; };
  const line = logspace(1e-5, 1, 61).map(i => ({ x: n * VT * Math.log(ideal(i) / is + 1) + i * rs, y: i }));
  return { line, points };
}

// ---------- MOSFET (level 1 square law) ----------
/** Transconductance factor and threshold magnitude of the fitted model, or why there is none. */
export function mosParams(p: P): { beta: number; vto: number; lambda: number; rs: number; rd: number } | { why: string } {
  if (p.level !== undefined && p.level > 1) return { why: `a level ${p.level} card: no square-law curve` };
  let kp = p.kp;
  // a card with UO and TOX but no KP: KP = UO * eps_ox / TOX (ngspice's level 1 rule; UO in cm²/V·s)
  if (!(kp && kp > 0) && p.uo && p.tox) kp = p.uo * 1e-4 * 3.4531e-11 / p.tox;
  if (!(kp && kp > 0) || p.vto === undefined) return { why: 'no fitted Vto and Kp' };
  const wl = p.w && p.l && p.w > 0 && p.l > 0 ? p.w / p.l : 1;
  return { beta: kp * wl, vto: Math.abs(p.vto), lambda: Math.max(0, p.lambda ?? 0), rs: Math.max(0, p.rs ?? 0), rd: Math.max(0, p.rd ?? 0) };
}

/** Saturation current with a source resistance: Id = beta/2 (Vgs - Id Rs - Vto)^2 (1 + lambda Vds), by bisection. */
export function idSat(vgs: number, vds: number, q: { beta: number; vto: number; lambda: number; rs: number }): number {
  const f = (id: number) => { const u = vgs - id * q.rs - q.vto; return u <= 0 ? -id : (q.beta / 2) * u * u * (1 + q.lambda * vds) - id; };
  let hi = (q.beta / 2) * Math.max(0, vgs - q.vto) ** 2 * (1 + q.lambda * vds);
  if (hi <= 0) return 0;
  let lo = 0;
  for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (f(mid) > 0) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

const vgsTop = (vto: number) => Math.min(20, Math.max(10, vto + 6));

function mosIdVgs(p: P, m: M): Series {
  const points: Pt[] = [];
  const v250 = num(m, 'vth_250u'), v10 = num(m, 'vth_10u');
  if (v250 !== undefined) points.push({ x: Math.abs(v250), y: 250e-6 });
  if (v10 !== undefined) points.push({ x: Math.abs(v10), y: 10e-6 });
  const q = mosParams(p);
  if ('why' in q) return { line: [], points, note: q.why };
  const top = vgsTop(q.vto);
  const line: Pt[] = [];
  for (let i = 0; i <= 80; i++) {
    const vgs = q.vto + (top - q.vto) * (i / 80) + 1e-3;
    const id = idSat(vgs, 10, q);
    if (id >= 1e-6) line.push({ x: vgs, y: id });
  }
  return { line, points };
}

function mosRds(p: P, m: M): Series {
  const rds = num(m, 'rds_on');
  const points: Pt[] = rds !== undefined && rds > 0 ? [{ x: 10, y: rds }] : [];
  const q = mosParams(p);
  if ('why' in q) return { line: [], points, note: q.why };
  const vds = 0.1, top = vgsTop(q.vto);
  const line: Pt[] = [];
  for (let i = 1; i <= 80; i++) {
    const vgs = q.vto + (top - q.vto) * (i / 80);
    const u = vgs - q.vto;
    // linear region (Vds below Vgs - Vto): Id = beta ((Vgs - Vto) Vds - Vds^2 / 2) (1 + lambda Vds), plus Rs and Rd in series
    if (u <= vds) continue;
    const id = q.beta * (u * vds - vds * vds / 2) * (1 + q.lambda * vds);
    line.push({ x: vgs, y: vds / id + q.rs + q.rd });
  }
  return { line, points };
}

// ---------- BJT (Gummel-Poon current gain) ----------
function bjtHfe(p: P, m: M): Series {
  const points: Pt[] = [];
  for (const [k, ic] of [['hfe_1m', 1e-3], ['hfe_10m', 1e-2], ['hfe_1', 1]] as const) {
    const h = num(m, k);
    if (h !== undefined) points.push({ x: ic, y: h });
  }
  const is = p.is, bf = p.bf;
  if (!(is && is > 0 && bf && bf > 0)) return { line: [], points, note: 'no fitted Is and Bf' };
  const nf = pos(p.nf, 1), ne = pos(p.ne, 1.5), ise = Math.max(0, p.ise ?? 0), ikf = p.ikf && p.ikf > 0 ? p.ikf : Infinity;
  const vaf = p.vaf && p.vaf > 0 ? p.vaf : Infinity, vr = p.var && p.var > 0 ? p.var : Infinity, vce = 2;
  const line: Pt[] = [];
  for (let i = 0; i <= 240; i++) {
    const vbe = 0.2 + i * (1.3 - 0.2) / 240;
    const ifw = is * Math.expm1(vbe / (nf * VT));
    // base-width modulation as ngspice writes it: q1 = 1 / (1 - Vbc / VAF - Vbe / VAR), Vbc = Vbe - Vce
    const d = 1 - (vbe - vce) / vaf - vbe / vr;
    const q1 = d > 0 ? 1 / d : 1;
    const q2 = isFinite(ikf) ? ifw / ikf : 0;
    const qb = (q1 / 2) * (1 + Math.sqrt(1 + 4 * q2));
    const ic = ifw / qb;
    const ib = ifw / bf + ise * Math.expm1(vbe / (ne * VT));
    if (ic < 1e-6 || ib <= 0) continue;
    if (ic > 3) break;
    line.push({ x: ic, y: ic / ib });
  }
  return { line, points };
}

// ---------- axes ----------
/** The range a chart shows for some series: data limits, decades on a log axis, a little room on a linear one. */
export function axisRange(vals: number[], log: boolean): [number, number] {
  const v = vals.filter(x => isFinite(x) && (!log || x > 0));
  if (!v.length) return log ? [1e-6, 1] : [0, 1];
  let lo = Math.min(...v), hi = Math.max(...v);
  if (log) {
    // (exact decades: Math.pow(10, -5) is 0.000009999999999999999 in some engines, node 22 on Linux)
    lo = pow10(Math.floor(Math.log10(lo) + 1e-9));
    hi = pow10(Math.ceil(Math.log10(hi) - 1e-9));
    if (hi <= lo) hi = lo * 10;
    // at most 8 decades: very small currents of one model would squash the others
    if (hi / lo > 1e8) lo = hi / 1e8;
    return [lo, hi];
  }
  if (lo > 0 && lo < hi * 0.5) lo = 0;
  const span = hi - lo || Math.abs(hi) || 1;
  const step = niceStep(span / 5);
  return [Number((Math.floor(lo / step) * step).toPrecision(12)), Number((Math.ceil(hi / step) * step).toPrecision(12))];
}

function niceStep(raw: number): number {
  const e = pow10(decade(raw));
  const f = raw / e;
  return (f <= 1.5 ? 1 : f <= 3 ? 2 : f <= 7 ? 5 : 10) * e;
}

/** Tick values of an axis: every decade on a log axis, round steps on a linear one. */
export function ticks([lo, hi]: [number, number], log: boolean): number[] {
  const out: number[] = [];
  if (log) {
    for (let e = Math.round(Math.log10(lo)); e <= Math.round(Math.log10(hi)); e++) out.push(pow10(e));
    return out;
  }
  const step = niceStep((hi - lo) / 5);
  for (let x = Math.ceil(lo / step) * step; x <= hi + step * 1e-6; x += step) out.push(Math.abs(x) < step * 1e-9 ? 0 : Number(x.toPrecision(12)));
  return out;
}
