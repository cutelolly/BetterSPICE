// Trace impedance: microstrip, embedded microstrip, symmetric stripline, edge-coupled differential pairs. Pure math plus drawings.
import { register } from '../types';
import type { CalcDef, CalcState, Solved, Output, Visual } from '../types';
import type { Op as EditOp } from '../../editor/docops';
import { pickWire } from './trace';
import { zLine as advLine, zDefaults } from '../adv/impedance/model';
import { trf } from '@/i18n/tr';

const MIL = 2.54e-5, IN = 0.0254;
const ETA0 = 376.730313668, C0 = 299792458;

const PFX: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
function eng(v: number, u: string, d = 3): string {
  if (!isFinite(v)) return '-';
  if (v === 0) return '0 ' + u;
  const a = Math.abs(v);
  const [m, p] = PFX.find(([m]) => a >= m * 0.9995) || PFX[PFX.length - 1];
  return `${+(v / m).toPrecision(d)} ${p}${u}`;
}
const num = (v: number, d = 3) => String(+v.toPrecision(d));

/* ------------------------------------------------------------ formulas */

/** Z0 of the air-filled microstrip, Hammerstad and Jensen 1980. u = w / h. */
export function z0air(u: number): number {
  const F = 6 + (2 * Math.PI - 6) * Math.exp(-Math.pow(30.666 / u, 0.7528));
  return (ETA0 / (2 * Math.PI)) * Math.log(F / u + Math.sqrt(1 + (2 / u) * (2 / u)));
}
/** Static effective permittivity of a zero-thickness microstrip, Hammerstad and Jensen 1980 (with Kirschning-Jansen's exponent). */
export function eeffHJ(u: number, er: number): number {
  const a = 1 + Math.log((Math.pow(u, 4) + Math.pow(u / 52, 2)) / (Math.pow(u, 4) + 0.432)) / 49 + Math.log(1 + Math.pow(u / 18.1, 3)) / 18.7;
  const b = 0.564 * Math.pow((er - 0.9) / (er + 3), 0.053);
  return (er + 1) / 2 + (er - 1) / 2 * Math.pow(1 + 10 / u, -a * b);
}
/** Surface microstrip with copper thickness (Hammerstad and Jensen 1980, as in Wadell, Transmission Line Design Handbook, 3.2): the thickness
 *  widens the strip electrically, u -> ur, for Z0, which is Z01(ur) / sqrt(eeff(ur)) as in the engine's microstrip tline part. The velocity
 *  uses the effective permittivity with Wadell's thickness term, eeff(ur) - (er - 1) / 4.6 (t / h) / sqrt(u), a little lower on thick copper. */
export function microstrip(w: number, h: number, t: number, er: number): { z0: number; eeff: number } {
  const u = w / h, tn = t / h;
  let du1 = 0;
  if (tn > 0) {
    const coth = 1 / Math.tanh(Math.sqrt(6.517 * u));
    du1 = (tn / Math.PI) * Math.log(1 + 4 * Math.E / (tn * coth * coth));
  }
  const dur = du1 * (1 + 1 / Math.cosh(Math.sqrt(er - 1))) / 2;
  const ur = u + dur;
  const e0 = eeffHJ(ur, er);
  return { z0: z0air(ur) / Math.sqrt(e0), eeff: e0 - (er - 1) / 4.6 * tn / Math.sqrt(u) };
}
/** Microstrip buried under a dielectric cover of height h2 above the trace (same er): the effective permittivity grows from
 *  the surface value to er as the cover thickens, in the exponential form of IPC-2141 (exp(-1.55 h2 / h)). */
export function embedded(w: number, h: number, t: number, er: number, h2: number): { z0: number; eeff: number } {
  const m = microstrip(w, h, t, er);
  const k = Math.exp(-1.55 * h2 / h);
  return blendCover(w, h, t, er, k, m);
}
function blendCover(w: number, h: number, t: number, er: number, k: number, m: { z0: number; eeff: number }) {
  const u = w / h, tn = t / h;
  let du1 = 0;
  if (tn > 0) { const coth = 1 / Math.tanh(Math.sqrt(6.517 * u)); du1 = (tn / Math.PI) * Math.log(1 + 4 * Math.E / (tn * coth * coth)); }
  const ur = u + du1 * (1 + 1 / Math.cosh(Math.sqrt(er - 1))) / 2;
  const e0 = eeffHJ(ur, er);
  const eZ = er - (er - e0) * k;                                   // permittivity that sets Z0
  const eV = er - (er - m.eeff) * k;                               // permittivity that sets the velocity
  return { z0: z0air(ur) / Math.sqrt(eZ), eeff: eV };
}
/** Symmetric stripline between two planes, strip centred. h = distance from the strip to each plane, so b = 2h + t.
 *  Wide strips (w / (b - t) >= 0.35): Cohn's thick strip formula (Wadell 4.2). Narrow: Wheeler's round wire equivalent (Wadell 4.3). */
export function stripline(w: number, h: number, t: number, er: number): { z0: number; eeff: number } {
  const b = 2 * h + t;
  const x = t / b;
  let z: number;
  if (w / (b - t) >= 0.35) {
    const m = 1 / (1 - x);
    const cf = (1 / Math.PI) * (2 * m * Math.log(m + 1) - (m - 1) * Math.log(m * m - 1 || 1e-30));
    const cfTerm = x > 1e-9 ? cf : (2 * Math.log(2)) / Math.PI;
    z = 94.15 / Math.sqrt(er) / (w / (b * (1 - x)) + cfTerm);
  } else {
    const d = (w / 2) * (1 + (t / (Math.PI * w)) * (1 + Math.log(4 * Math.PI * w / Math.max(t, 1e-9)) + 0.51 * Math.PI * Math.pow(t / w, 2)));
    z = (60 / Math.sqrt(er)) * Math.log(4 * b / (Math.PI * (t > 0 ? d : w / 2)));
  }
  return { z0: z, eeff: er };
}
/** Edge-coupled pair, empirical differential impedance (IPC-2141A, as given by Johnson and Graham):
 *  microstrip Zdiff = 2 Z0 (1 - 0.48 exp(-0.96 s / h)), stripline Zdiff = 2 Z0 (1 - 0.347 exp(-2.9 s / b)). */
export function zdiffMicro(z0: number, s: number, h: number): number { return 2 * z0 * (1 - 0.48 * Math.exp(-0.96 * s / h)); }
export function zdiffStrip(z0: number, s: number, b: number): number { return 2 * z0 * (1 - 0.347 * Math.exp(-2.9 * s / b)); }

/** IPC-2141 closed forms, for comparison. */
export function ipc2141Micro(w: number, h: number, t: number, er: number): number { return 87 / Math.sqrt(er + 1.41) * Math.log(5.98 * h / (0.8 * w + t)); }

type Kind = 'micro' | 'emb' | 'strip' | 'dmicro' | 'dstrip';
const kindOf = (s: CalcState): Kind => (s.c.type as Kind) || 'micro';
const isDiff = (k: Kind) => k === 'dmicro' || k === 'dstrip';

/** single-ended Z0, eeff and the differential impedance at width w */
function at(s: CalcState, w: number): { z0: number; eeff: number; zd: number } {
  const k = kindOf(s), { h, t, er, s: gap, h2 } = s.v;
  let m: { z0: number; eeff: number };
  if (k === 'micro' || k === 'dmicro') m = microstrip(w, h, t, er);
  else if (k === 'emb') m = embedded(w, h, t, er, h2);
  else m = stripline(w, h, t, er);
  // a pair: the engine's coupled-line model (Kirschning-Jansen microstrip, Cohn stripline), Zdiff = 2 Zodd
  const zd = isDiff(k) ? advLine({ type: k, w, s: gap, h, t, er, etch: 0, mask: 0, emask: 1, useMask: false }).z : 0;
  return { ...m, zd };
}
/** width for a target (Z0, or Zdiff for pairs): bisection, impedance falls as the strip widens */
export function solveWidth(s: CalcState, target: number): number | null {
  const k = kindOf(s), f = (w: number) => { const r = at(s, w); return isDiff(k) ? r.zd : r.z0; };
  let lo = Math.max(s.v.h * 0.005, s.v.t), hi = s.v.h * 60;
  if (f(lo) < target || f(hi) > target) return null;
  for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (f(mid) > target) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

function solve(s: CalcState): Solved {
  const v = { ...s.v };
  const k = kindOf(s);
  const warnings: string[] = [];
  let wt = solveWidth({ ...s, v }, v.zt);
  if (s.solve === 'w') {
    if (wt == null) warnings.push('No width gives that impedance with these dimensions. Change the height or the spacing.');
    else v.w = wt;
  }
  const r = at({ ...s, v }, v.w);
  const zmain = isDiff(k) ? r.zd : r.z0;
  const tpd = Math.sqrt(r.eeff) / C0;                        // s/m
  const Lp = r.z0 * Math.sqrt(r.eeff) / C0, Cp = Math.sqrt(r.eeff) / (C0 * r.z0);
  const u = v.w / v.h;
  if (k === 'micro' || k === 'dmicro' || k === 'emb') {
    if (u < 0.01 || u > 100) warnings.push('Width over height is outside 0.01 to 100, where the Hammerstad-Jensen formula is documented.');
    if (v.t / v.h > 0.2) warnings.push('The copper is thick against the dielectric (t / h over 0.2), the thickness correction loses accuracy.');
    if (v.er > 128) warnings.push('εr over 128 is outside the formula.');
  } else {
    const b = 2 * v.h + v.t;
    if (v.t / b > 0.25) warnings.push('t / b over 0.25 is outside the stripline formula.');
    if (v.w / (b - v.t) < 0.1) warnings.push('A very narrow stripline (w / (b - t) under 0.1) is at the edge of the formula.');
  }
  if (isDiff(k)) {
    const sh = k === 'dmicro' ? v.s / v.h : v.s / (2 * v.h + v.t);
    if (sh > 4) warnings.push('The pair is so far apart that it is nearly two single lines, the coupling formula is least reliable there.');
    warnings.push('Estimate within a few percent: the pair uses the Kirschning-Jansen (microstrip) and Cohn (stripline) coupled-line model of the engine tline_diff part. Check a tight design with a field solver.');
  }
  if (k === 'emb') warnings.push('Estimate: the buried microstrip cover correction blends the surface value into the fully covered one with an exponential in the cover thickness (IPC-2141 form), it is not a closed-form solution.');
  if (k === 'emb' && v.h2 < 0.2 * v.h) warnings.push('A thin cover behaves almost like a surface trace, solder mask is not a full dielectric cover.');
  if (wt == null && s.solve !== 'w') wt = null;
  const delayMm = tpd * 1e-3 * 1e12, delayIn = tpd * IN * 1e12;
  const outputs: Output[] = [
    { label: isDiff(k) ? 'Single-ended Z0' : 'Z0', value: r.z0, unit: 'Ω', accent: !isDiff(k), digits: 3, text: `${num(r.z0, 3)} Ω` },
  ];
  if (isDiff(k)) {
    outputs.push({ label: 'Differential Zdiff', value: r.zd, unit: 'Ω', accent: true, digits: 3, text: `${num(r.zd, 3)} Ω` });
    outputs.push({ label: 'Odd mode Zodd', value: r.zd / 2, unit: 'Ω', digits: 3, text: `${num(r.zd / 2, 3)} Ω` });
  }
  outputs.push(
    { label: 'Effective εr', value: r.eeff, unit: '', digits: 3, text: num(r.eeff, 3) },
    { label: 'Delay per mm', value: delayMm, unit: 'ps/mm', digits: 3, text: `${num(delayMm, 3)} ps/mm` },
    { label: 'Delay per inch', value: delayIn, unit: 'ps/in', digits: 3, text: `${num(delayIn, 3)} ps/in` },
    { label: trf('Delay of {len}', { len: eng(v.len, 'm') }), value: tpd * v.len, unit: 's', digits: 3, text: eng(tpd * v.len, 's') },
    { label: 'L per length', value: Lp, unit: 'H/m', digits: 3, text: `${num(Lp * 1e6, 3)} nH/mm` },
    { label: 'C per length', value: Cp, unit: 'F/m', digits: 3, text: `${num(Cp * 1e-3 * 1e12, 3)} pF/mm` },
    { label: 'Width for target', value: wt ?? NaN, unit: 'mm', accent: s.solve === 'w', digits: 3, text: wt == null ? 'not reachable' : `${num(wt * 1e3, 3)} mm` },
  );
  void zmain;
  return { v, outputs, warnings, extra: { ...r, kind: k, tpd, Lp, Cp, wt } };
}

/* ------------------------------------------------------------ pictures */

function xsSvg(k: Kind, w: number, h: number, t: number, gap: number, h2: number, er: number, z: number): string {
  const W = 400, H = 240, x0 = 30, x1 = W - 30;
  const stackMm = k === 'strip' || k === 'dstrip' ? 2 * h + t : k === 'emb' ? h + t + h2 : h + t;
  const spanMm = isDiff(k) ? 2 * w + gap : w;
  const sc = Math.min(110 / Math.max(stackMm, 1e-6), 300 / Math.max(spanMm, 1e-6) * 0.8);
  const hp = h * sc, tp = Math.max(3, t * sc), gp = 5, cx = W / 2, top = 60;
  let s = '';
  const ink = '#FF6B00', dim = '#888888';
  const pl = (y: number) => `<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${gp}" fill="#B87333" opacity=".7"/>`;
  const cu = (xc: number, y: number, wp: number) => `<rect x="${xc - wp / 2}" y="${y}" width="${wp}" height="${tp}" fill="#D58A3A"/>`;
  const dimH = (xa: number, xb: number, y: number, label: string, col = ink) => `<path d="M${xa} ${y}H${xb}M${xa} ${y - 4}v8M${xb} ${y - 4}v8" stroke="${col}" stroke-width="1.3"/><text x="${(xa + xb) / 2}" y="${y - 6}" fill="${col}" font-size="15" text-anchor="middle">${label}</text>`;
  const dimV = (x: number, ya: number, yb: number, label: string) => `<path d="M${x} ${ya}V${yb}M${x - 4} ${ya}h8M${x - 4} ${yb}h8" stroke="#FFFFFF" stroke-width="1.2"/><text x="${x + 6}" y="${(ya + yb) / 2 + 4}" fill="#FFFFFF" font-size="15">${label}</text>`;
  const wp = w * sc, gpx = gap * sc;
  const traces = (y: number) => isDiff(k) ? [cx - (gpx + wp) / 2, cx + (gpx + wp) / 2] : [cx];
  if (k === 'strip' || k === 'dstrip') {
    const yTop = top, yTr = yTop + gp + hp, yBot = yTr + tp + hp;
    s += `<rect x="${x0}" y="${yTop + gp}" width="${x1 - x0}" height="${yBot - yTop - gp}" fill="#1F2A1A"/>` + pl(yTop) + pl(yBot);
    for (const xc of traces(yTr)) s += cu(xc, yTr, wp);
    s += dimV(x1 - 6, yTop + gp, yTr, `h ${num(h * 1e3, 3)}`);
    s += dimV(x1 - 6, yTr + tp, yBot, `h ${num(h * 1e3, 3)}`);
    s += `<text x="${x0 + 6}" y="${yTr + tp / 2 + 4}" fill="#6E6E6E" font-size="15">εr ${num(er, 3)}</text>`;
    s += dimH(traces(yTr)[0] - wp / 2, traces(yTr)[0] + wp / 2, yTop - 12, `w ${num(w * 1e3, 3)} mm`);
    if (isDiff(k)) s += dimH(traces(yTr)[0] + wp / 2, traces(yTr)[1] - wp / 2, yBot + 22, `s ${num(gap * 1e3, 3)}`, dim);
    s += `<text x="${cx}" y="${yBot + 44}" fill="${ink}" font-size="17" font-weight="600" text-anchor="middle">${isDiff(k) ? 'Zdiff' : 'Z0'} ${num(z, 3)} Ω</text>`;
  } else {
    const yPl = top + 20 + (k === 'emb' ? h2 * sc : 0) + tp + hp;
    const yTr = yPl - hp - tp;
    const yTopDiel = k === 'emb' ? yTr - h2 * sc : yTr;
    s += `<rect x="${x0}" y="${yTopDiel}" width="${x1 - x0}" height="${yPl - yTopDiel}" fill="#1F2A1A"/>` + pl(yPl);
    for (const xc of traces(yTr)) s += cu(xc, yTr, wp);
    s += dimV(x1 - 6, yTr + tp, yPl, `h ${num(h * 1e3, 3)}`);
    if (k === 'emb') s += dimV(x1 - 6, yTopDiel, yTr, `h2 ${num(h2 * 1e3, 3)}`);
    s += `<text x="${x0 + 6}" y="${yPl - hp / 2 + 4}" fill="#6E6E6E" font-size="15">εr ${num(er, 3)}</text>`;
    s += dimH(traces(yTr)[0] - wp / 2, traces(yTr)[0] + wp / 2, yTopDiel - 14, `w ${num(w * 1e3, 3)} mm`);
    if (isDiff(k)) s += dimH(traces(yTr)[0] + wp / 2, traces(yTr)[1] - wp / 2, yPl + 26, `s ${num(gap * 1e3, 3)}`, dim);
    s += `<text x="${cx}" y="${yPl + 50}" fill="${ink}" font-size="17" font-weight="600" text-anchor="middle">${isDiff(k) ? 'Zdiff' : 'Z0'} ${num(z, 3)} Ω</text>`;
  }
  void H;
  return s;
}

/* ------------------------------------------------------------ actions */

function tpdOf(r: Solved, s: CalcState) { return r.extra.tpd * s.v.len; }
/** impedance of the placed line: Z0, or the odd mode (Zdiff / 2) of a pair */
const zLine = (r: Solved) => isDiff(r.extra.kind) ? r.extra.zd / 2 : r.extra.z0;

/** source (Rs = Z0), ideal line, matched load, probes: delay and level show at once */
function testCircuit(s: CalcState, r: Solved, at0: [number, number]): EditOp[] {
  const [X, Y] = at0;
  const z0 = zLine(r), td = tpdOf(r, s);
  const R = (id: string, a: [number, number], b: [number, number], p: any): EditOp => ({ op: 'add', part: { type: 'res', id, pins: [a, b] as any, p } });
  return [
    { op: 'add', part: { type: 'vpulse', id: 'V1', pins: [[X, Y + 2], [X, Y + 6]] as any, p: { v1: 0, v2: 1, rise: td / 10, fall: td / 10, width: 20 * td, period: 50 * td } } },
    R('RS', [X + 4, Y + 2], [X + 8, Y + 2], { r: z0 }),
    { op: 'add', part: { type: 'tline', id: 'TL1', variant: 'ideal', pins: [[X + 8, Y + 2], [X + 8, Y + 4], [X + 14, Y + 2], [X + 14, Y + 4]] as any, p: { z0, td } } },
    R('RL', [X + 18, Y + 2], [X + 18, Y + 6], { r: z0 }),
    { op: 'wire', a: [X, Y + 2], b: [X + 4, Y + 2] },
    { op: 'wire', a: [X + 14, Y + 2], b: [X + 18, Y + 2] },
    { op: 'wire', a: [X, Y + 6], b: [X, Y + 8] },
    { op: 'wire', a: [X, Y + 8], b: [X + 8, Y + 8] },
    { op: 'wire', a: [X + 8, Y + 4], b: [X + 8, Y + 8] },
    { op: 'wire', a: [X + 8, Y + 8], b: [X + 14, Y + 8] },
    { op: 'wire', a: [X + 14, Y + 4], b: [X + 14, Y + 8] },
    { op: 'wire', a: [X + 14, Y + 8], b: [X + 18, Y + 8] },
    { op: 'wire', a: [X + 18, Y + 6], b: [X + 18, Y + 8] },
    { op: 'add', part: { type: 'gnd', id: 'GND1', pins: [[X + 8, Y + 8]] as any } },
    { op: 'label', name: 'IN', at: [X + 8, Y + 2] },
    { op: 'label', name: 'OUT', at: [X + 14, Y + 2] },
    { op: 'probe', probe: { label: 'V in', kind: 'v', at: [X + 8, Y + 2] } as any },
    { op: 'probe', probe: { label: 'V out', kind: 'v', at: [X + 14, Y + 2] } as any },
  ];
}

const def: CalcDef = {
  id: 'impedance',
  title: 'Trace impedance',
  group: 'PCB',
  icon: '<path d="M3 24h24"/><path d="M3 9h24" stroke-dasharray="2 2"/><rect x="11" y="13" width="8" height="3"/><path d="M15 16v8"/>',
  blurb: 'Characteristic impedance, effective permittivity and delay of microstrip, buried microstrip, stripline and edge-coupled differential pairs, with the width for a target impedance.',
  keywords: ['impedance', 'microstrip', 'stripline', 'differential', 'z0', 'delay', 'transmission line', 'controlled impedance', 'pcb', 'width', 'tline', 'hammerstad'],
  choices: [
    { key: 'type', label: 'Structure', value: 'micro', options: [
      { value: 'micro', label: 'Microstrip' }, { value: 'emb', label: 'Buried microstrip' }, { value: 'strip', label: 'Stripline' },
      { value: 'dmicro', label: 'Diff microstrip' }, { value: 'dstrip', label: 'Diff stripline' }],
      // a pair is usually routed for 90 or 100 Ω differential, a single trace for 50 Ω
      defaults: c => ({ zt: c.type === 'dmicro' || c.type === 'dstrip' ? 100 : 50 }) },
  ],
  fields: [
    { key: 'w', label: 'Trace width', unit: 'm', units: [['mm', 1e-3], ['mil', MIL]], value: 0.35e-3, solvable: true, min: 2e-5, max: 0.05 },
    { key: 'h', label: 'Dielectric height (to the plane)', unit: 'm', units: [['mm', 1e-3], ['mil', MIL]], value: 0.2e-3, min: 2e-5, max: 0.02, note: 'Stripline: from the trace to each plane' },
    { key: 't', label: 'Copper thickness', unit: 'm', units: [['µm', 1e-6], ['mil', MIL], ['oz', 35e-6]], value: 35e-6, min: 0, max: 2e-4 },
    { key: 'er', label: 'Dielectric εr', unit: '', value: 4.3, min: 1, max: 30 },
    { key: 's', label: 'Spacing between the pair (edge to edge)', unit: 'm', units: [['mm', 1e-3], ['mil', MIL]], value: 0.2e-3, min: 2e-5, max: 0.02, when: s => isDiff(kindOf(s)) },
    { key: 'h2', label: 'Cover above the trace', unit: 'm', units: [['mm', 1e-3], ['mil', MIL]], value: 0.2e-3, min: 0, max: 0.02, when: s => kindOf(s) === 'emb' },
    { key: 'zt', label: 'Target impedance', unit: 'Ω', value: 50, min: 5, max: 300, note: 'The differential impedance for pairs, 90 or 100 Ω usually' },
    { key: 'len', label: 'Line length', unit: 'm', units: [['mm', 1e-3], ['in', IN], ['cm', 1e-2]], value: 0.1, min: 1e-4, max: 5 },
  ],
  solve,
  formulas: s => {
    const k = kindOf(s);
    if (k === 'strip' || k === 'dstrip') return { title: 'Stripline (Cohn, Wheeler)', items: [
      { lhs: 'Z0', num: '94.15 / √εr', den: 'w / (b (1 − t/b)) + Cf' },
      { text: 'w / (b − t) under 0.35: Z0 = 60 / √εr · ln(4 b / (π d)), d the round wire equivalent' },
      ...(k === 'dstrip' ? [{ lhs: 'Zdiff', num: '2 Zodd (Cohn coupled stripline)' } as const] : []),
      { text: 'b = 2 h + t, delay = √εr / c' },
    ] };
    return { title: k === 'emb' ? 'Buried microstrip (Hammerstad-Jensen, cover)' : 'Microstrip (Hammerstad-Jensen)', items: [
      { lhs: 'Z0', num: '60 ln(F / u + √(1 + (2 / u)²))', den: '√εeff' },
      { lhs: 'εeff', num: '(εr + 1) / 2 + (εr − 1) / 2 · (1 + 10 / u)^(−a b)' },
      { text: 'u = w / h, the copper thickness widens u a little (Δu). F is a fit in u' },
      ...(k === 'emb' ? [{ text: 'cover: εeff goes to εr as 1 − e^(−1.55 h2 / h) (IPC-2141 form)' } as const] : []),
      ...(k === 'dmicro' ? [{ lhs: 'Zdiff', num: '2 Zodd (Kirschning-Jansen coupled microstrip)' } as const] : []),
      { text: 'delay = √εeff / c' },
    ] };
  },
  visuals: (s, r): Visual[] => {
    const k = kindOf(s), main = isDiff(k) ? r.extra.zd : r.extra.z0;
    const rows = [0.5, 0.75, 1, 1.25, 1.5, 2].map(f => {
      const a = at(s, r.v.w * f);
      return [`${num(r.v.w * f * 1e3, 3)} mm (${num(r.v.w * f / MIL, 3)} mil)`, `${num(isDiff(k) ? a.zd : a.z0, 3)} Ω`, num(a.eeff, 3)];
    });
    return [
      { kind: 'svg', title: 'Cross section', svg: xsSvg(k, r.v.w, r.v.h, r.v.t, r.v.s, r.v.h2, r.v.er, main), w: 400, h: 240 },
      { kind: 'table', title: trf('{z} against trace width', { z: isDiff(k) ? 'Zdiff' : 'Z0' }), head: ['Width', isDiff(k) ? 'Zdiff' : 'Z0', 'εeff'], rows, highlight: 2 },
    ];
  },
  actions: [
    {
      id: 'place-line', label: 'Place line test and run', primary: true,
      ops: (s, r, ctx) => testCircuit(s, r, ctx.placeAt),
      open: { view: 'split', live: true, note: 'A pulse through the line, source and load matched to Z0: V out follows V in after the delay.' },
    },
    {
      id: 'series-line', label: 'Put the line in series with the selected wire',
      when: (s, ctx) => { const w = pickWire(ctx); return !!w && w[1] === w[3] && Math.abs(w[2] - w[0]) >= 6; },
      ops: (s, r, ctx) => {
        const [x1, y, x2] = pickWire(ctx)!;
        const lo = Math.min(x1, x2), hi = Math.max(x1, x2), a = Math.round((lo + hi) / 2) - 3, b = a + 6;
        const td = tpdOf(r, s);
        return [
          { op: 'add', part: { type: 'tline', id: 'TL1', variant: 'ideal', pins: [[a, y], [a, y + 2], [b, y], [b, y + 2]] as any, p: { z0: zLine(r), td } } },
          { op: 'wire', a: [a, y + 2], b: [a, y + 4] }, { op: 'wire', a: [b, y + 2], b: [b, y + 4] },
          { op: 'wire', a: [a, y + 4], b: [a + 3, y + 4] }, { op: 'wire', a: [a + 3, y + 4], b: [b, y + 4] },
          { op: 'add', part: { type: 'gnd', id: 'GND_TL', pins: [[a + 3, y + 4]] as any } },
        ] as EditOp[];
      },
      open: { view: 'split', live: true },
    },
    {
      id: 'apply-line', label: 'Apply Z0 and delay to the selected line',
      when: (s, ctx) => ctx.selection.some(e => e.type === 'tline'),
      ops: (s, r, ctx) => ctx.selection.filter(e => e.type === 'tline').flatMap(e => [
        { op: 'set', id: e.id, key: 'variant', value: 'ideal' }, { op: 'set', id: e.id, key: 'z0', value: zLine(r) }, { op: 'set', id: e.id, key: 'td', value: tpdOf(r, s) },
      ] as EditOp[]),
      open: { view: 'split', live: true },
    },
  ],
  solveDefault: 'w',
  advanced: {
    load: () => import('../adv/impedance/view'),
    defaults: zDefaults,
    links: [['w', 'w'], ['h', 'h'], ['t', 't'], ['er', 'er'], ['s', 's'], ['h2', 'h2'], ['zt', 'zt'], ['len', 'len']].map(([simple, adv]) => ({ simple, adv })),
    choiceLinks: [{ simple: 'type', adv: 'type' }],
  },
  related: ['trace', 'via', 'wire'],
  source: 'Microstrip: E. Hammerstad and O. Jensen, "Accurate models for microstrip computer-aided design", IEEE MTT-S 1980, with the thickness correction, as in Brian Wadell, Transmission Line Design Handbook (1991), 3.2. Stripline: Cohn (1955) thick strip formula and Wheeler (1978) round wire form, Wadell chapter 4. Buried microstrip: the cover blend uses the exp(-1.55 h2 / h) form of IPC-2141 (Controlled Impedance Circuit Boards and High Speed Logic Design). Differential: Kirschning and Jansen (IEEE MTT-32, 1984) coupled microstrip and Cohn (1955) coupled stripline, as in the engine tline_diff part. The line test places the ideal tline part with the Z0 and delay found here.',
};
register(def);
export default def;
