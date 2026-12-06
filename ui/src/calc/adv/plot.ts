// The Advanced views' plot (0.8.1): the x-y plotter of the approved mockups (the design mockup*.html), as SVG
// markup. Lin or log axes (decades only past 2.5 decades), shaded x and y bands, dashed series, a second y axis,
// horizontal and vertical marker lines with labels, labelled points and bars (histograms). Colours may be theme tokens
// (var(--accent)) or the mockup's dark-theme hex colours, which are mapped to the tokens so a plot follows the light
// theme. Pure: tested without a browser.
import { eng as eng0 } from '@/shell/format';
import { themed } from '../Visuals';
import { tr } from '@/i18n/tr';

/** engineering format without the word joiners the app's eng() puts in (plots are SVG text) */
export const eng = (v: number, u = '', d = 3) => (isFinite(v) ? eng0(v, u, d).replace(/⁠/g, '') : '–');
export const pct = (x: number, d = 1) => (isFinite(x) ? `${(x * 100).toFixed(d)} %` : '–');
export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

export interface Series { pts: [number, number][]; c: string; w?: number; dash?: string; op?: number; y2?: boolean; /** filled down to the x axis (or to y0) */ area?: boolean }
export interface PlotOpts {
  series: Series[];
  /** bars: [x0, x1, y] each (a histogram), drawn under the series */
  bars?: { x0: number; x1: number; y: number; c: string; op?: number }[];
  w?: number; h?: number;
  xr?: [number, number]; yr?: [number, number];
  logx?: boolean; logy?: boolean;
  /** pin the lower y limit when the range is automatic */
  y0fix?: number;
  fx?: (v: number) => string; fy?: (v: number) => string;
  xl?: string; yl?: string;
  bands?: { x0: number; x1: number; c: string; op?: number }[];
  hbands?: { y0: number; y1: number; c: string; op?: number }[];
  /** a band between two curves (same x points) */
  fills?: { lo: [number, number][]; hi: [number, number][]; c: string; op?: number }[];
  hl?: { y: number; c: string; t: string }[];
  vl?: { x: number; c: string; t: string; dy?: number }[];
  pts?: { x: number; y: number; c: string; t?: string; below?: boolean; left?: boolean }[];
  /** second y axis on the right: its range and tick format (default: degrees) */
  right?: boolean; y2r?: [number, number]; fy2?: (v: number) => string;
  /** fill the box it is in (no fixed aspect ratio) */
  fill?: boolean;
}

function ticks(a: number, z: number, log: boolean | undefined, n: number): number[] {
  if (!isFinite(a) || !isFinite(z)) return [];   // an axis that is NaN or infinite has no ticks (it threw 'Invalid array length')
  if (!(z > a)) return [a];
  if (log) {
    const out: number[] = [], ms = Math.log10(z / a) > 2.5 ? [1] : [1, 2, 5];
    if (!(a > 0) || Math.log10(z / a) > 60) return [];
    for (let e = Math.floor(Math.log10(a)); e <= Math.ceil(Math.log10(z)); e++) for (const m of ms) { const v = m * 10 ** e; if (v >= a * 0.999 && v <= z * 1.001) out.push(v); }
    return out;
  }
  const st = 10 ** Math.floor(Math.log10((z - a) / n)), m = ([1, 2, 2.5, 5, 10].find(k => (z - a) / (st * k) <= n) ?? 10) * st;
  const out: number[] = [];
  if (!(m > 0) || !isFinite(m)) return [a];
  for (let v = Math.ceil(a / m) * m; v <= z + 1e-12 * Math.abs(z || 1) && out.length < 200; v += m) out.push(+v.toPrecision(10));
  return out;
}

/** The plot as an <svg> element (markup). */
export function plotSvg(o: PlotOpts): string {
  const W = o.w ?? 520, H = o.h ?? 200, l = 44, r = o.right ? 44 : 12, t = 10, b = 26;
  const fin = (p: [number, number]) => isFinite(p[0]) && isFinite(p[1]) && (!o.logx || p[0] > 0) && (!o.logy || p[1] > 0);
  const xs = o.series.flatMap(s => s.pts.filter(fin).map(p => p[0])).concat((o.bars ?? []).flatMap(q => [q.x0, q.x1]), o.xr ?? []);
  const ys = o.series.filter(s => !s.y2).flatMap(s => s.pts.filter(fin).map(p => p[1])).concat((o.bars ?? []).map(q => q.y), o.yr ?? []);
  if (!xs.length || !ys.length) return `<svg class="adv-plot" viewBox="0 0 ${W} ${H}"><text class="ax" x="${W / 2}" y="${H / 2}" text-anchor="middle">${tr('Nothing to plot for these values.')}</text></svg>`;
  let [x0, x1] = o.xr ?? [Math.min(...xs), Math.max(...xs)];
  let [y0, y1] = o.yr ?? [Math.min(...ys), Math.max(...ys)];
  if (x0 === x1) { x0 = o.logx ? x0 / 2 : x0 - 1; x1 = o.logx ? x1 * 2 : x1 + 1; }
  if (!o.yr) {
    if (o.logy) { y0 = 10 ** Math.floor(Math.log10(y0)); y1 = 10 ** Math.ceil(Math.log10(y1)); if (y0 === y1) y1 = y0 * 10; }
    else { const pad = (y1 - y0) * 0.12 || Math.abs(y1) * 0.1 || 1; y0 = o.y0fix ?? y0 - pad; y1 += pad; }
  }
  const lx = (v: number) => (o.logx ? Math.log10(v) : v), ly = (v: number) => (o.logy ? Math.log10(v) : v);
  const X = (v: number) => l + (lx(v) - lx(x0)) / (lx(x1) - lx(x0)) * (W - l - r);
  const Y = (v: number) => t + (1 - (ly(v) - ly(y0)) / (ly(y1) - ly(y0))) * (H - t - b);
  const n1 = (v: number) => (isFinite(v) ? v.toFixed(1) : '0');
  let g = '';
  for (const band of o.bands ?? []) g += `<rect x="${n1(X(band.x0))}" y="${t}" width="${n1(Math.max(0, X(band.x1) - X(band.x0)))}" height="${H - t - b}" fill="${band.c}" opacity="${band.op ?? 0.1}"/>`;
  for (const hb of o.hbands ?? []) g += `<rect x="${l}" y="${n1(Y(hb.y1))}" width="${W - l - r}" height="${n1(Math.max(0, Y(hb.y0) - Y(hb.y1)))}" fill="${hb.c}" opacity="${hb.op ?? 0.1}"/>`;
  for (const v of ticks(x0, x1, o.logx, 6)) g += `<line class="gr" x1="${n1(X(v))}" x2="${n1(X(v))}" y1="${t}" y2="${H - b}"/><text class="ax" x="${n1(X(v))}" y="${H - b + 13}" text-anchor="middle">${(o.fx ?? eng)(v)}</text>`;
  for (const v of ticks(y0, y1, o.logy, 4)) g += `<line class="gr" x1="${l}" x2="${W - r}" y1="${n1(Y(v))}" y2="${n1(Y(v))}"/><text class="ax" x="${l - 5}" y="${n1(Y(v) + 3)}" text-anchor="end">${(o.fy ?? eng)(v)}</text>`;
  if (o.xl) g += `<text class="lb" x="${W - r}" y="${H - 2}" text-anchor="end">${tr(o.xl)}</text>`;
  if (o.yl) g += `<text class="lb" x="${l}" y="${t + 9}" dx="4">${tr(o.yl)}</text>`;
  const yb = Y(o.logy ? y0 : clamp(0, y0, y1));
  for (const q of o.bars ?? []) { const a = X(q.x0), z = X(q.x1), top = clamp(Y(q.y), t, H - b); g += `<rect x="${n1(a)}" y="${n1(Math.min(top, yb))}" width="${n1(Math.max(0.5, z - a - 1))}" height="${n1(Math.abs(yb - top))}" fill="${q.c}" opacity="${q.op ?? 0.75}"/>`; }
  for (const f of o.fills ?? []) {
    const hi = f.hi.filter(fin), lo = f.lo.filter(fin).reverse();
    if (hi.length && lo.length) g += `<path d="M${hi.map(p => `${n1(X(p[0]))},${n1(clamp(Y(p[1]), t, H - b))}`).join('L')}L${lo.map(p => `${n1(X(p[0]))},${n1(clamp(Y(p[1]), t, H - b))}`).join('L')}Z" fill="${f.c}" opacity="${f.op ?? 0.18}" stroke="none"/>`;
  }
  let Y2: ((v: number) => number) | null = null;
  if (o.right && o.y2r) {
    const [a, z] = o.y2r;
    Y2 = v => t + (1 - (v - a) / (z - a)) * (H - t - b);
    for (const v of ticks(a, z, false, 4)) g += `<text class="ax" x="${W - r + 5}" y="${n1(Y2(v) + 3)}">${(o.fy2 ?? (x => `${x}°`))(v)}</text>`;
  }
  for (const s of o.series) {
    const YY = s.y2 && Y2 ? Y2 : Y;
    const pts = s.pts.filter(fin);
    if (!pts.length) continue;
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${n1(X(p[0]))},${n1(clamp(YY(p[1]), t - 2, H - b + 2))}`).join('');
    if (s.area) g += `<path d="${d}L${n1(X(pts[pts.length - 1][0]))},${n1(yb)}L${n1(X(pts[0][0]))},${n1(yb)}Z" fill="${s.c}" opacity=".16" stroke="none"/>`;
    g += `<path d="${d}" fill="none" stroke="${s.c}" stroke-width="${s.w ?? 2}"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''} opacity="${s.op ?? 1}"/>`;
  }
  for (const h of o.hl ?? []) if (isFinite(h.y) && h.y >= Math.min(y0, y1) && h.y <= Math.max(y0, y1)) g += `<line x1="${l}" x2="${W - r}" y1="${n1(Y(h.y))}" y2="${n1(Y(h.y))}" stroke="${h.c}" stroke-dasharray="4 3" stroke-width="1.2"/><text class="mk" x="${W - r - 3}" y="${n1(Y(h.y) - 4)}" text-anchor="end" fill="${h.c}">${tr(h.t)}</text>`;
  for (const v of o.vl ?? []) if (isFinite(v.x) && v.x >= x0 && v.x <= x1) { const xx = X(v.x), flip = xx > W - 110; g += `<line x1="${n1(xx)}" x2="${n1(xx)}" y1="${t}" y2="${H - b}" stroke="${v.c}" stroke-dasharray="4 3" stroke-width="1.2"/><text class="mk" x="${n1(xx + (flip ? -4 : 4))}" y="${t + 10 + (v.dy ?? 0)}" text-anchor="${flip ? 'end' : 'start'}" fill="${v.c}">${tr(v.t)}</text>`; }
  for (const m of o.pts ?? []) if (isFinite(m.x) && isFinite(m.y)) g += `<circle cx="${n1(X(m.x))}" cy="${n1(Y(m.y))}" r="3.5" fill="${m.c}"/>${m.t ? `<text class="mk" x="${n1(X(m.x) + (m.below ? 8 : m.left ? -6 : 6))}" y="${n1(Y(m.y) + (m.below ? 16 : -6))}" text-anchor="${m.left && !m.below ? 'end' : 'start'}" fill="${m.c}">${tr(m.t)}</text>` : ''}`;
  return themed(`<svg class="adv-plot" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"${o.fill ? '' : ` style="aspect-ratio:${W}/${H}"`}>${g}</svg>`);
}

/** pass / warn / fail from a margin: ratio ≥ okAt passes, ≥ warnAt is marginal */
export const verdict = (ratio: number, okAt: number, warnAt: number): 'ok' | 'warn' | 'bad' => (ratio >= okAt ? 'ok' : ratio >= warnAt ? 'warn' : 'bad');
/** the worst of several states */
export const worst = (xs: ('ok' | 'warn' | 'bad' | 'info' | undefined)[]): 'ok' | 'warn' | 'bad' => (xs.includes('bad') ? 'bad' : xs.includes('warn') ? 'warn' : 'ok');

/** a seeded random source (mulberry32): Monte Carlo plots stay the same picture for the same inputs */
export function rng(seed = 1): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let x = a; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
}
/** a normal deviate from a uniform source (Box-Muller) */
export const gauss = (u: () => number) => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
/** a histogram of values: n bins over [lo, hi] (default: the data range) */
export function histogram(xs: number[], n = 30, lo?: number, hi?: number): { x0: number; x1: number; y: number }[] {
  const a = lo ?? Math.min(...xs), z = hi ?? Math.max(...xs), w = (z - a) / n || 1, out = Array.from({ length: n }, (_, i) => ({ x0: a + i * w, x1: a + (i + 1) * w, y: 0 }));
  for (const x of xs) { const k = Math.min(n - 1, Math.max(0, Math.floor((x - a) / w))); out[k].y++; }
  return out;
}
