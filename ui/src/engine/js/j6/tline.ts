// tline with losses or a geometry: crates/bs-engine/src/devices/ext/tline.rs TLine and tline_geom.rs resolve (the single
// line) line for line. devices.ts TLine runs the ideal lossless single section; every other tline comes here (routeTline):
// a variant other than ideal (microstrip, stripline, cpwg, wire, pair, coax, twisted), or r > 0, g > 0, nseg > 1.
// The line is cut into N lossless Branin sections (N from the attenuation at floss, one section per 0.0125 Np, 1 to 16;
// nseg overrides, up to 64), the series resistance and the shunt conductance lumped between them (half segments at both
// ends). A geometry adds two one-pole cells fitted at floss: the conductor Rdc + (Rx || Lx) with Rx = R_skin(floss) / 0.9
// and the corner at floss / 3, the dielectric a series Rd-Cd shunt with the same corner. Each section: v1 - z0 i1 = w2(t -
// td), v2 - z0 i2 = w1(t - td) with w = v + z0 i, the incoming waves from the history of accepted points (a corner of an
// outgoing wave schedules a breakpoint one delay later, the step is the section delay while waves travel, a step longer
// than the delay interpolates towards the unknown present wave); at DC v1 = v2 and i1 = -i2. A- and B- tied by rref.
import type { BscPart } from '../../types';
import { Dev, nv, at, stG, row, type Ctx, type LteRec, type ParamSpec } from '../devices';
import { qhist, recState, ag0 } from '../devices';
import { engineValue } from '../../format';
import { Cap2 } from '../j1/common';
import { solCtx } from './common-b';
import type { DevCtor } from './index';

const C0 = 299_792_458, MU0 = 1.25663706212e-6, ETA0 = MU0 * C0, RHO_CU = 1.72e-8, OZ_CU = 34.79e-6, PI = Math.PI;
const TD_WIRE = 1e-12, MAX_BPS = 20000;
/** tline_geom.rs SINGLE: the geometries of the single line */
const SINGLE = ['ideal', 'microstrip', 'stripline', 'cpwg', 'wire', 'pair', 'coax', 'twisted'];

/** Rust's f64 Display (shortest round trip, never an exponent; inf / NaN) for the error texts */
function fmt(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  if (!Number.isFinite(value)) return value > 0 ? 'inf' : '-inf';
  const text = String(value);
  const match = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!match) return text;
  const [, sign, intPart, fracPart = '', expText] = match, exponent = Number(expText), digits = intPart + fracPart;
  if (exponent < 0) return `${sign}0.${'0'.repeat(-exponent - 1)}${digits}`;
  return sign + (digits.length <= exponent + 1 ? digits + '0'.repeat(exponent + 1 - digits.length) : `${digits.slice(0, exponent + 1)}.${digits.slice(exponent + 1)}`);
}

// ---------------------------------------------------------------- tline_geom.rs formulas
const awgD = (gauge: number) => 0.127e-3 * Math.pow(92, (36 - gauge) / 39);
function agm(left: number, right: number) {
  if (right === 0) return 0;
  for (let iteration = 0; iteration < 60; iteration++) { const nextLeft = 0.5 * (left + right), nextRight = Math.sqrt(left * right); if (Math.abs(nextLeft - nextRight) <= 1e-16 * nextLeft) return nextLeft; left = nextLeft; right = nextRight; }
  return left;
}
const kRatio = (k: number, kp: number) => agm(1, k) / agm(1, kp);
function hjZ01(u: number) { const correction = 6 + (2 * PI - 6) * Math.exp(-Math.pow(30.666 / u, 0.7528)); return ETA0 / (2 * PI) * Math.log(correction / u + Math.sqrt(1 + 4 / (u * u))); }
function hjEeff(u: number, er: number) {
  const exponent = 1 + Math.log((Math.pow(u, 4) + Math.pow(u / 52, 2)) / (Math.pow(u, 4) + 0.432)) / 49 + Math.log(1 + Math.pow(u / 18.1, 3)) / 18.7;
  const shape = 0.564 * Math.pow((er - 0.9) / (er + 3), 0.053);
  return 0.5 * (er + 1) + 0.5 * (er - 1) * Math.pow(1 + 10 / u, -exponent * shape);
}
function hjDw(u: number, th: number, er: number): [number, number] {
  if (th <= 0) return [0, 0];
  const coth = 1 / Math.tanh(Math.sqrt(6.517 * u));
  const deltaWidth = th / PI * Math.log(1 + 4 * Math.E / (th * coth * coth));
  return [deltaWidth, 0.5 * (1 + 1 / Math.cosh(Math.sqrt(Math.max(0, er - 1)))) * deltaWidth];
}
/** Hammerstad-Jensen microstrip with the strip-thickness correction: (Z0, eps_eff) */
export function microstrip(width: number, height: number, thickness: number, permittivity: number): [number, number] {
  const aspect = width / height, [deltaWidth, deltaWidthR] = hjDw(aspect, thickness / height, permittivity), aspectCorrected = aspect + deltaWidth, aspectEffective = aspect + deltaWidthR;
  const impedance = hjZ01(aspectEffective) / Math.sqrt(hjEeff(aspectEffective, permittivity));
  const epsEff = hjEeff(aspectEffective, permittivity) * Math.pow(hjZ01(aspectCorrected) / hjZ01(aspectEffective), 2);
  return [impedance, epsEff];
}
/** Cohn's exact zero-thickness stripline, plane spacing b */
export function striplineCohn(width: number, planeSpacing: number, permittivity: number) { const angle = PI * width / (2 * planeSpacing); return ETA0 / (4 * Math.sqrt(permittivity)) * kRatio(1 / Math.cosh(angle), Math.tanh(angle)); }
/** Wheeler's stripline with thickness: trace w, t centred between planes b apart */
export function stripline(width: number, planeSpacing: number, thickness: number, permittivity: number) {
  let aspect = width / (planeSpacing - thickness);
  if (thickness > 0) {
    const ratio = thickness / planeSpacing, exponent = 2 / (1 + 2 / 3 * ratio / (1 - ratio));
    aspect += ratio / (PI * (1 - ratio)) * (1 - 0.5 * Math.log(Math.pow(ratio / (2 - ratio), 2) + Math.pow(0.0796 * ratio / (width / planeSpacing + 1.1 * ratio), exponent)));
  }
  const correction = 8 / (PI * aspect);
  return 30 / Math.sqrt(permittivity) * Math.log(1 + 4 / (PI * aspect) * (correction + Math.sqrt(correction * correction + 6.27)));
}
/** conductor-backed coplanar waveguide (Ghione-Naldi, zero thickness): (Z0, eps_eff) */
export function cpwg(width: number, gap: number, height: number, permittivity: number): [number, number] {
  const modulus = width / (width + 2 * gap), angleA = PI * width / (4 * height), angleB = PI * (width + 2 * gap) / (4 * height);
  const finiteModulus = Math.tanh(angleA) / Math.tanh(angleB);
  // complementary moduli from the geometry, not sqrt(1 - k^2) (k3 rounds to 1 for a wide strip)
  const complementModulus = 2 * Math.sqrt(gap * (width + gap)) / (width + 2 * gap);
  const sechA = 1 / Math.cosh(angleA), sechB = 1 / Math.cosh(angleB);
  const finiteComplement = Math.sqrt(Math.max(0, (sechA - sechB) * (sechA + sechB))) / Math.tanh(angleB);
  const modulusRatio = kRatio(modulus, complementModulus), finiteRatio = kRatio(finiteModulus, finiteComplement), fillingRatio = finiteRatio / modulusRatio;
  const epsEff = (1 + permittivity * fillingRatio) / (1 + fillingRatio);
  return [60 * PI / Math.sqrt(epsEff) / (modulusRatio + finiteRatio), epsEff];
}
function sleeve(ratio: number, diameter: number, insulationThickness: number, permittivity: number) {
  if (insulationThickness <= 0 || permittivity <= 1) return 1;
  const innerRatio = Math.min(Math.log((diameter + 2 * insulationThickness) / diameter), ratio);
  return ratio / (ratio - innerRatio + innerRatio / permittivity);
}

/** tline_geom.rs Mode: one propagating mode with its per-length parameters */
export interface Mode { z0: number; v: number; rdc: number; ks: number; r0: number; g0: number; tan: number }
const mL = (mode: Mode) => mode.z0 / mode.v;
const mC = (mode: Mode) => 1 / (mode.z0 * mode.v);
const lossless = (mode: Mode) => mode.rdc === 0 && mode.ks === 0 && mode.r0 === 0 && mode.g0 === 0 && mode.tan === 0;
/** Mode::r_x: conductor resistance and internal reactance per length at f */
function rX(mode: Mode, freq: number): [number, number] {
  const skinTerm = mode.ks * mode.ks * Math.max(freq, 0);
  if (skinTerm <= 0) return [mode.rdc + mode.r0, 0];
  const resistance = Math.sqrt(mode.rdc * mode.rdc + skinTerm);
  return [resistance + mode.r0, skinTerm / resistance];
}
/** Mode::alpha: attenuation in Np/m at f (Re of gamma = sqrt((R + jwL + jX)(G + jwC))) */
export function alpha(mode: Mode, freq: number): number {
  if (freq <= 0) return Math.sqrt(Math.max(rX(mode, 0)[0] * mode.g0, 0));
  const omega = 2 * PI * freq, [resistance, reactance] = rX(mode, freq);
  const zr = resistance, zi = omega * mL(mode) + reactance, yr = mode.g0 + 2 * PI * freq * mC(mode) * mode.tan, yi = omega * mC(mode);
  if (Math.hypot(zr, zi) === 0 || Math.hypot(yr, yi) === 0) return 0;
  const realProduct = zr * yr - zi * yi, imagProduct = zr * yi + zi * yr, magnitude = Math.hypot(realProduct, imagProduct);
  if (magnitude === 0) return 0;
  return Math.max(0, Math.sqrt(Math.max(0, 0.5 * (magnitude + realProduct))));
}
export interface Line { len: number; m: Mode; floss: number }

const DEFAULTS: Record<string, Record<string, number>> = {
  ideal: { z0: 50, len: 1, vf: 0.66 },
  microstrip: { len: 0.1, w: 3.0e-3, h: 1.6e-3, t: 35e-6, er: 4.5, tand: 0.02 },
  stripline: { len: 0.1, w: 0.24e-3, h: 0.3e-3, t: 35e-6, er: 4.2, tand: 0.02 },
  cpwg: { len: 0.05, w: 1.0e-3, s: 0.2e-3, h: 0.8e-3, t: 35e-6, er: 4.5, tand: 0.02 },
  wire: { len: 1, d: 1.0e-3, h: 5.0e-3, ins: 0, er: 1, tand: 0 },
  pair: { len: 1, d: 1.0e-3, s: 6.0e-3, ins: 0, er: 1, tand: 0 },
  coax: { len: 1, d: 0.81e-3, dout: 2.95e-3, er: 2.25, tand: 2e-4, tsh: 0.15e-3 },
  twisted: { len: 1, d: 0.511e-3, ins: 0.2e-3, er: 2.3, ereff: 2, tand: 2e-4, twist: 30 },
};
/** tline_geom.rs P::get: numbers, SI text, booleans */
function pget(params: Record<string, any>, key: string): number | undefined {
  const value = params[key];
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') { const parsed = engineValue(value); return Number.isNaN(parsed) ? undefined : parsed; }
  return undefined;
}
/** tline_geom.rs resolve for the single line: the line, or the message naming the bad key */
export function resolve(variant: string | undefined, params: Record<string, any>): Line | string {
  const geometry = variant ?? 'ideal';
  if (!SINGLE.includes(geometry)) return `variant ${geometry} is unknown. Allowed values: ${SINGLE.join(', ')}`;
  const defaults = DEFAULTS[geometry];
  const need = (key: string): number | string => { const value = pget(params, key) ?? defaults[key]; if (value === undefined) return `parameter ${key} is missing`; if (!(value > 0) || !Number.isFinite(value)) return `parameter ${key} = ${fmt(value)} must be > 0`; return value; };
  const opt = (key: string, fallback: number) => pget(params, key) ?? defaults[key] ?? fallback;
  const num = (key: string, fallback: number) => pget(params, key) ?? fallback;
  const len = need('len'); if (typeof len === 'string') return len;
  const rho = num('rho', RHO_CU); if (!(rho > 0)) return `parameter rho = ${fmt(rho)} must be > 0`;
  const floss = num('floss', 100e6); if (!(floss > 0)) return `parameter floss = ${fmt(floss)} must be > 0`;
  const tand = Math.max(opt('tand', 0), 0);
  const ksk = Math.sqrt(PI * MU0 * rho);
  const thick = () => { const oz = pget(params, 'oz'); return oz !== undefined && oz > 0 ? oz * OZ_CU : Math.max(opt('t', 35e-6), 0); };
  const dia = (): number | string => {
    const areaMm2 = pget(params, 'mm2');
    if (areaMm2 !== undefined) { if (areaMm2 > 0 && Number.isFinite(areaMm2)) return 2 * Math.sqrt(areaMm2 * 1e-6 / PI); return `parameter mm2 = ${fmt(areaMm2)} must be greater than 0`; }
    const gauge = pget(params, 'awg');
    if (gauge !== undefined) return Number.isFinite(gauge) && gauge >= -3 && gauge <= 60 ? awgD(gauge) : `parameter awg = ${fmt(gauge)} is out of range. Allowed values: -3 (0000) to 60`;
    return need('d');
  };
  const tanEff = (er: number, ee: number) => (tand === 0 ? 0 : er - 1 < 1e-9 ? 0 : Math.max(tand * er / ee * (ee - 1) / (er - 1), 0));
  const eo = pget(params, 'ereff') ?? defaults.ereff;
  const ereffOverride = eo !== undefined && eo >= 1 ? eo : undefined;
  const erOf = (): number | string => { const er = opt('er', 1); return er >= 1 ? er : `parameter er = ${fmt(er)} must be >= 1`; };
  const makeMode = (impedance: number, epsEff: number, dcResistance: number, skinCoefficient: number, lossTangent: number): Mode => ({ z0: impedance, v: C0 / Math.sqrt(epsEff), rdc: dcResistance, ks: skinCoefficient, r0: 0, g0: 0, tan: lossTangent });
  let m: Mode;
  if (geometry === 'ideal') {
    const z0 = need('z0'); if (typeof z0 === 'string') return z0;
    const td = num('td', 0);
    let v: number;
    if (td > 0) v = len / td;
    else { const vf = opt('vf', 0.66); if (!(vf > 0 && vf <= 1)) return `parameter vf = ${fmt(vf)} must be in (0, 1]`; v = vf * C0; }
    const r0 = num('r', 0), g0 = num('g', 0);
    if (r0 < 0 || g0 < 0) return 'parameters r and g must be >= 0';
    m = { z0, v, rdc: 0, ks: 0, r0, g0, tan: 0 };
  } else if (geometry === 'microstrip' || geometry === 'stripline' || geometry === 'cpwg') {
    const w = need('w'); if (typeof w === 'string') return w;
    const h = need('h'); if (typeof h === 'string') return h;
    const t = thick();
    const er = erOf(); if (typeof er === 'string') return er;
    const rdc = t > 0 ? rho / (w * t) : 0;
    if (geometry === 'microstrip') {
      const u = w / h, [z0, ee] = microstrip(w, h, t, er);
      // strip (current on the side facing the plane) + ground plane (Pucel 1968)
      const gpl = u / (u + 5.8 + 0.03 / u);
      m = makeMode(z0, ee, rdc, t > 0 ? ksk / w * (1 + gpl) : 0, tanEff(er, ee));
    } else if (geometry === 'stripline') {
      const b = 2 * h + t;
      m = makeMode(stripline(w, b, t, er), er, rdc, t > 0 ? ksk * (0.5 / w + 0.5 / (w + 2 * b)) : 0, tand);
    } else {
      const s = need('s'); if (typeof s === 'string') return s;
      const [z0, ee] = cpwg(w, s, h, er);
      m = makeMode(z0, ee, rdc, t > 0 ? ksk / w * 1.2 : 0, tanEff(er, ee));
    }
  } else if (geometry === 'wire' || geometry === 'pair' || geometry === 'twisted') {
    const d = dia(); if (typeof d === 'string') return d;
    const ins = Math.max(opt('ins', 0), 0);
    const er = erOf(); if (typeof er === 'string') return er;
    const rw = 4 * rho / (PI * d * d);
    let x: number, prox: number, scale: number, nwire: number;
    if (geometry === 'wire') {
      const h = need('h'); if (typeof h === 'string') return h;
      if (2 * h <= d) return `h = ${fmt(h)} m must be more than d/2 = ${fmt(d / 2)} m (wire centre above the plane)`;
      const a = 2 * h / d;
      [x, prox, scale, nwire] = [Math.acosh(a), a / Math.sqrt(a * a - 1), 2 * PI, 1];
    } else {
      let s = pget(params, 's');
      if (s === undefined) { if (geometry === 'twisted') s = d + 2 * ins; else { const q = need('s'); if (typeof q === 'string') return q; s = q; } }
      if (s <= d) return `s = ${fmt(s)} m must be more than the wire diameter d = ${fmt(d)} m`;
      const a = s / d;
      [x, prox, scale, nwire] = [Math.acosh(a), a / Math.sqrt(a * a - 1), PI, 2];
    }
    const ee = ereffOverride ?? sleeve(x, d, ins, er);
    const z0 = ETA0 / (scale * Math.sqrt(ee)) * x;
    const erT = ereffOverride !== undefined ? Math.max(ee, er) : er;
    m = makeMode(z0, ee, nwire * rw, nwire * ksk / (PI * d) * prox, tanEff(erT, ee));
    if (geometry === 'twisted') {
      const s = pget(params, 's') ?? d + 2 * ins;
      const tw = Math.max(opt('twist', 30), 0);
      const k = 1 / Math.cos(Math.atan(PI * s * tw));
      m.v /= k; m.rdc *= k; m.ks *= k;
    }
  } else {
    // coax
    const d = dia(); if (typeof d === 'string') return d;
    const dout = need('dout'); if (typeof dout === 'string') return dout;
    if (dout <= d) return `dout = ${fmt(dout)} m must be more than the inner diameter d = ${fmt(d)} m`;
    const er = erOf(); if (typeof er === 'string') return er;
    const tsh = Math.max(opt('tsh', 0.15e-3), 0);
    const z0 = ETA0 / (2 * PI * Math.sqrt(er)) * Math.log(dout / d);
    const rdc = 4 * rho / (PI * d * d) + (tsh > 0 ? rho / (PI * (dout + tsh) * tsh) : 0);
    m = makeMode(z0, er, rdc, ksk / PI * (1 / d + 1 / dout), tand);
  }
  return { len, m, floss };
}

// ---------------------------------------------------------------- history (tline.rs Hist)
class Hist {
  buf: [number, number, number][] = [];
  bps: number[] = [];
  tActive = -Infinity;
  constructor(public td: number, public scale: number) {}
  tail() { return this.buf.length ? this.buf[this.buf.length - 1] : null; }
  active(now: number) { return this.td >= TD_WIRE && now - this.tActive < 4 * this.scale; }
  seed(now: number, wave0: number, wave1: number) { this.buf = [[now, wave0, wave1]]; this.bps = []; this.tActive = -Infinity; }
  at(now: number): [number, number] {
    const buffer = this.buf, count = buffer.length;
    if (count === 0) return [0, 0];
    if (now <= buffer[0][0]) return [buffer[0][1], buffer[0][2]];
    if (now >= buffer[count - 1][0]) return [buffer[count - 1][1], buffer[count - 1][2]];
    let low = 0, high = count;
    while (low < high) { const mid = (low + high) >> 1; if (buffer[mid][0] <= now) low = mid + 1; else high = mid; }
    const [time0, wave0Start, wave1Start] = buffer[low - 1], [time1, wave0End, wave1End] = buffer[low], frac = (now - time0) / (time1 - time0);
    return [wave0Start + frac * (wave0End - wave0Start), wave1Start + frac * (wave1End - wave1Start)];
  }
  push(now: number, wave0: number, wave1: number) {
    const buffer = this.buf, tailPoint = buffer[buffer.length - 1];
    if (tailPoint && now <= tailPoint[0]) { buffer[buffer.length - 1] = [tailPoint[0], wave0, wave1]; return; }
    buffer.push([now, wave0, wave1]);
    const count = buffer.length, waves = [wave0, wave1];
    if (count >= 2) {
      // activity: the change over one line delay at the present rate is above 0.1 %
      const previous = buffer[count - 2];
      for (let component = 0; component < 2; component++) if (Math.abs(waves[component] - previous[1 + component]) / (now - previous[0]) * this.scale > 1e-3 * (Math.max(Math.abs(waves[component]), Math.abs(previous[1 + component])) + 1e-3)) { this.tActive = now; break; }
    }
    if (count >= 3) {
      const [time0, ...values0] = buffer[count - 3], [time1, ...values1] = buffer[count - 2], [time2, ...values2] = buffer[count - 1];
      // a corner: the slope changes by more than 20 % and the kink is visible over the longer of the two steps
      const maxStep = Math.max(time2 - time1, time1 - time0);
      let isCorner = false;
      for (let component = 0; component < 2 && !isCorner; component++) {
        const slope1 = (values1[component] - values0[component]) / (time1 - time0), slope2 = (values2[component] - values1[component]) / (time2 - time1), slopeChange = Math.abs(slope2 - slope1);
        const magnitude = Math.max(Math.abs(values0[component]), Math.abs(values1[component]), Math.abs(values2[component]));
        isCorner = slopeChange > 0.2 * Math.max(Math.abs(slope1), Math.abs(slope2)) && slopeChange * maxStep > 1e-4 * magnitude + 1e-6;
      }
      const breakpoint = time1 + this.td;
      if (isCorner && this.td >= TD_WIRE && breakpoint > time2 * (1 + 1e-12) + 1e-18 && this.bps.length < MAX_BPS && (!this.bps.length || breakpoint > this.bps[this.bps.length - 1])) this.bps.push(breakpoint);
    }
    // queries from now on are at t' - td with t' > t
    const queryTime = now - this.td;
    let dropCount = 0;
    while (buffer.length - dropCount > 3 && buffer[dropCount + 1][0] <= queryTime) dropCount++;
    if (dropCount) buffer.splice(0, dropCount);
    let skip = 0;
    while (skip < this.bps.length && this.bps[skip] <= now) skip++;
    if (skip) this.bps.splice(0, skip);
  }
  nextBp(now: number) { for (const breakpoint of this.bps) if (breakpoint > now) return breakpoint; return Infinity; }
}

/** devices.ts JCoil: an inductor between local nodes on a branch row, its flux l i the integration state */
class Coil {
  i = 0; v = 0; i2 = 0;
  stampA(ctx: Ctx, nodeA: number, nodeB: number, branchRow: number, inductance: number) { at(ctx, row(nodeA), branchRow, 1); at(ctx, row(nodeB), branchRow, -1); at(ctx, branchRow, row(nodeA), 1); at(ctx, branchRow, row(nodeB), -1); at(ctx, branchRow, branchRow, -ag0(ctx) * inductance); }
  stampZ(ctx: Ctx, branchRow: number, inductance: number) { ctx.z[branchRow] += qhist(ctx, inductance * this.i, inductance * this.i2, this.v); }
  accept(ctx: Ctx, nodeA: number, nodeB: number, branchRow: number) { this.v = nv(ctx, nodeA) - nv(ctx, nodeB); this.i2 = this.i; this.i = ctx.x[branchRow]; }
  rec(ctx: Ctx, rec: LteRec, nodeA: number, nodeB: number, branchRow: number, inductance: number) { recState(ctx, rec, inductance * (ctx.dc ? this.i : ctx.x[branchRow]), nv(ctx, nodeA) - nv(ctx, nodeB), true); }
}

type El = { k: 'res'; a: number; b: number; g: number } | { k: 'ind'; a: number; b: number; l: number; br: number; coil: Coil } | { k: 'cap'; a: number; b: number; c: number; cap: Cap2 | null };
interface Sec { p1: number; r1: number; p2: number; r2: number; b1: number; b2: number; hist: Hist }

/** tline.rs TLine: the lossy / geometry line as N sections with lumped losses */
class TLineX extends Dev {
  spec: ParamSpec = {};
  perStep = true;
  ok = false; z0 = 50; rref = 1e-3;
  ln: Line | null = null;
  nNodes = 4; nBr = 0;
  els: El[] = []; secs: Sec[] = [];
  xs: Float64Array | null = null;
  lastT = 0;
  setup() {
    const prev = this.secs.length ? this.save() : null;
    this.ok = false; this.nBranch = 0; this.nInternal = 0; this.open = true; this.loadDiags = [];
    const params = this.part.p ?? {}, variantName = this.part.variant ?? 'ideal';
    let resolved = resolve(this.part.variant, params);
    if (typeof resolved !== 'string') {
      const mode = resolved.m, delay = resolved.len / mode.v;
      const finite = Number.isFinite(mode.z0) && mode.z0 > 0 && Number.isFinite(mode.v) && mode.v > 0 && [mode.rdc, mode.ks, mode.r0, mode.g0].every(Number.isFinite);
      if (!(finite && Number.isFinite(resolved.len) && Number.isFinite(delay) && delay > 0)) resolved = 'the geometry gives no finite impedance and delay (a dimension near 1e308 or 1e-308)';
    }
    if (typeof resolved === 'string') {
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (tline ${variantName}): ${resolved}.`, fix: `Fix the ${this.id} parameters (see DEVICES_EXT.md B16).`, severity: 'error' }];
      return;
    }
    const ln = this.ln = resolved, mode = ln.m;
    // lumped-loss error ~ (alpha l) / N: one section per 0.0125 Np keeps it near 0.3 % of the step
    const autoSections = lossless(mode) ? 1 : Math.min(Math.max(Math.ceil(alpha(mode, ln.floss) * ln.len / 0.0125), 1), 16);
    const requestedSections = Math.round(pget(params, 'nseg') ?? 0);
    const sectionCount = requestedSections >= 1 ? Math.min(requestedSections, 64) : autoSections;
    this.z0 = mode.z0;
    this.rref = Math.max(pget(params, 'rref') ?? 1e-3, 0);
    this.nNodes = 4; this.nBr = 0; this.els = []; this.secs = [];
    this.topology(sectionCount);
    this.nInternal = this.nNodes - 4; this.nBranch = this.nBr;
    this.ok = true; this.open = false;
    if (prev) this.restore(prev);
  }
  node() { return this.nNodes++; }
  branch() { return this.nBr++; }
  /** (Rdc + r, Rx cell, Lx cell) per metre for the series blocks */
  seriesVals(): [number, number, number] {
    const mode = this.ln!.m, dcResistance = mode.rdc + mode.r0;
    if (mode.ks > 0) {
      const lossFreq = this.ln!.floss, skinResistance = Math.sqrt(mode.rdc * mode.rdc + mode.ks * mode.ks * lossFreq) - mode.rdc, rx = skinResistance / 0.9;
      return [dcResistance, rx, rx / (2 * PI * lossFreq / 3)];
    }
    return [dcResistance, 0, 0];
  }
  /** series block from a to b (or a new node), fraction f of the line: the far node */
  series(from: number, fractionOfLine: number, to: number | null): number {
    const [dcResistance, rx, lx] = this.seriesVals(), fraction = fractionOfLine * this.ln!.len, resistance = dcResistance * fraction;
    const end = to ?? this.node();
    if (rx > 0) {
      let mid = from;
      if (resistance > 0) { mid = this.node(); this.els.push({ k: 'res', a: from, b: mid, g: 1 / resistance }); }
      this.els.push({ k: 'res', a: mid, b: end, g: 1 / (rx * fraction) });
      this.els.push({ k: 'ind', a: mid, b: end, l: lx * fraction, br: this.branch(), coil: new Coil() });
    } else if (resistance > 0) this.els.push({ k: 'res', a: from, b: end, g: 1 / resistance });
    return end;
  }
  hasSeries() { const mode = this.ln!.m; return mode.rdc + mode.r0 > 0 || mode.ks > 0; }
  /** shunt block at node n against reference node r (fraction f) */
  shunt(node: number, reference: number, fractionOfLine: number) {
    const mode = this.ln!.m, fraction = fractionOfLine * this.ln!.len;
    if (mode.g0 > 0) this.els.push({ k: 'res', a: node, b: reference, g: mode.g0 * fraction });
    if (mode.tan > 0) {
      const lossFreq = 2 * PI * this.ln!.floss, gc = lossFreq * mC(mode) * mode.tan / 0.9, cd = gc / (lossFreq / 3), mid = this.node();
      this.els.push({ k: 'res', a: node, b: mid, g: gc * fraction });
      this.els.push({ k: 'cap', a: mid, b: reference, c: cd * fraction, cap: null });
    }
  }
  topology(sectionCount: number) {
    const ap = 0, am = 1, bp = 2, bm = 3, ln = this.ln!;
    const ser = this.hasSeries(), sh = ln.m.g0 > 0 || ln.m.tan > 0, fraction = 1 / sectionCount, delay = ln.len / ln.m.v / sectionCount;
    let current = ser ? this.series(ap, 0.5 * fraction, null) : ap;
    for (let section = 0; section < sectionCount; section++) {
      const last = section + 1 === sectionCount, p1 = current;
      if (sh) this.shunt(p1, am, 0.5 * fraction);
      const r2 = last ? bm : am, p2 = last && !ser ? bp : this.node();
      const b1 = this.branch(), b2 = this.branch();
      this.secs.push({ p1, r1: am, p2, r2, b1, b2, hist: new Hist(delay, delay * sectionCount) });
      if (sh) this.shunt(p2, r2, 0.5 * fraction);
      if (last) { if (ser) this.series(p2, 0.5 * fraction, bp); current = bp; } else current = ser ? this.series(p2, fraction, null) : p2;
    }
  }
  /** a local node's net (0..3 the pins, then the internal nodes) and a local branch's row */
  u(localIndex: number) { return localIndex < 4 ? this.n[localIndex] : this.internal[localIndex - 4]; }
  b(localRow: number) { return this.br + localRow; }
  capOf(element: El & { k: 'cap' }) { if (!element.cap) element.cap = new Cap2(this.u(element.a), this.u(element.b)); return element.cap; }
  waves(ctx: Ctx, section: Sec): [number, number] {
    const v1 = nv(ctx, this.u(section.p1)) - nv(ctx, this.u(section.r1)), v2 = nv(ctx, this.u(section.p2)) - nv(ctx, this.u(section.r2));
    return [v1 + this.z0 * ctx.x[this.b(section.b1)], v2 + this.z0 * ctx.x[this.b(section.b2)]];
  }
  interp(ctx: Ctx, section: Sec): number | null {
    const tailPoint = section.hist.tail(), queryTime = ctx.t - section.hist.td;
    if (tailPoint && queryTime > tailPoint[0] && ctx.t > tailPoint[0]) return Math.min(1, Math.max(0, (queryTime - tailPoint[0]) / (ctx.t - tailPoint[0])));
    return null;
  }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    this.xs = ctx.x;
    // a start without a DC point (at rest): the histories start from the present waves (tline.rs seeds at the first DC load)
    for (const section of this.secs) if (!section.hist.buf.length) { const [wave0, wave1] = this.waves(ctx, section); section.hist.seed(ctx.tp ?? ctx.t, wave0, wave1); }
    for (const element of this.els) {
      if (element.k === 'res') stG(ctx, this.u(element.a), this.u(element.b), element.g);
      else if (element.k === 'ind') element.coil.stampA(ctx, this.u(element.a), this.u(element.b), this.b(element.br), element.l);
      else this.capOf(element).stampA(ctx, element.c);
    }
    if (this.rref > 0) stG(ctx, this.n[1], this.n[3], 1 / this.rref);
    const impedance = this.z0;
    for (const section of this.secs) {
      const p1 = row(this.u(section.p1)), r1 = row(this.u(section.r1)), p2 = row(this.u(section.p2)), r2 = row(this.u(section.r2)), b1 = this.b(section.b1), b2 = this.b(section.b2);
      // KCL: i1 into p1 out of r1, i2 into p2 out of r2
      at(ctx, p1, b1, 1); at(ctx, r1, b1, -1); at(ctx, p2, b2, 1); at(ctx, r2, b2, -1);
      if (ctx.dc) {
        // v1 - v2 = 0, i1 + i2 = 0
        at(ctx, b1, p1, 1); at(ctx, b1, r1, -1); at(ctx, b1, p2, -1); at(ctx, b1, r2, 1); at(ctx, b2, b1, 1); at(ctx, b2, b2, 1);
        continue;
      }
      at(ctx, b1, p1, 1); at(ctx, b1, r1, -1); at(ctx, b1, b1, -impedance); at(ctx, b2, p2, 1); at(ctx, b2, r2, -1); at(ctx, b2, b2, -impedance);
      const blend = this.interp(ctx, section);
      // a step longer than the delay: E1 = (1 - a) w2(tail) + a w2(t), E2 likewise, the unknown part moved to the left side
      if (blend !== null) { at(ctx, b1, p2, -blend); at(ctx, b1, r2, blend); at(ctx, b1, b2, -blend * impedance); at(ctx, b2, p1, -blend); at(ctx, b2, r1, blend); at(ctx, b2, b1, -blend * impedance); }
    }
  }
  stampZ(ctx: Ctx) {
    if (!this.ok) return;
    for (const element of this.els) {
      if (element.k === 'ind') element.coil.stampZ(ctx, this.b(element.br), element.l);
      else if (element.k === 'cap') this.capOf(element).stampZ(ctx, element.c);
    }
    if (ctx.dc) return;
    for (const section of this.secs) {
      const b1 = this.b(section.b1), b2 = this.b(section.b2), blend = this.interp(ctx, section);
      if (blend !== null) { const tailPoint = section.hist.tail()!; ctx.z[b1] += (1 - blend) * tailPoint[2]; ctx.z[b2] += (1 - blend) * tailPoint[1]; continue; }
      const wave = section.hist.at(ctx.t - section.hist.td);
      ctx.z[b1] += wave[1]; ctx.z[b2] += wave[0];
    }
  }
  accept(ctx: Ctx) {
    if (!this.ok) { this.pinI = this.n.map(() => 0); return; }
    // the charges and fluxes (engine.rs States, loaded at the solution), the waves and pin currents at the solution
    for (const element of this.els) {
      if (element.k === 'ind') element.coil.accept(ctx, this.u(element.a), this.u(element.b), this.b(element.br));
      else if (element.k === 'cap') this.capOf(element).accept(ctx, element.c);
    }
    const solutionCtx = solCtx(ctx, this.xs);
    for (const section of this.secs) {
      const [wave0, wave1] = this.waves(solutionCtx, section);
      if (solutionCtx.dc || !section.hist.buf.length) section.hist.seed(solutionCtx.t, wave0, wave1); else section.hist.push(solutionCtx.t, wave0, wave1);
    }
    this.lastT = solutionCtx.t;
    const out = [0, 0, 0, 0], add = (pinIndex: number, current: number) => { if (pinIndex < 4) out[pinIndex] += current; };
    for (const element of this.els) {
      const current = element.k === 'res' ? element.g * (nv(solutionCtx, this.u(element.a)) - nv(solutionCtx, this.u(element.b))) : element.k === 'ind' ? solutionCtx.x[this.b(element.br)] : this.capOf(element).current();
      add(element.a, current); add(element.b, -current);
    }
    for (const section of this.secs) { const current1 = solutionCtx.x[this.b(section.b1)], current2 = solutionCtx.x[this.b(section.b2)]; add(section.p1, current1); add(section.r1, -current1); add(section.p2, current2); add(section.r2, -current2); }
    if (this.rref > 0) { const current = (nv(solutionCtx, this.n[1]) - nv(solutionCtx, this.n[3])) / this.rref; add(1, current); add(3, -current); }
    this.pinI = out;
  }
  lte(ctx: Ctx, rec: LteRec) {
    if (!this.ok) return;
    for (const element of this.els) {
      if (element.k === 'ind') element.coil.rec(ctx, rec, this.u(element.a), this.u(element.b), this.b(element.br), element.l);
      else if (element.k === 'cap') this.capOf(element).rec(ctx, rec, element.c);
    }
  }
  nextBreakpoint(now: number) { let best = Infinity; if (this.ok) for (const section of this.secs) best = Math.min(best, section.hist.nextBp(now)); return best; }
  /** tline.rs step_limit: the section delay while waves travel, nothing for an idle line */
  maxStep() { return this.ok && this.secs.some(section => section.hist.active(this.lastT)) ? Math.max(this.secs[0].hist.td, TD_WIRE) : Infinity; }
  save() {
    if (!this.ok) return null;
    return { h: this.secs.map(section => ({ b: section.hist.buf.map(point => point.slice()), bps: section.hist.bps.slice(), ta: section.hist.tActive, sc: section.hist.scale })), lastT: this.lastT };
  }
  /** tline.rs give_state: the histories of a line of as many sections (the ideal line of devices.ts is one section: its
   *  state is taken too, the two being one model there), each with this line's delay and the old line's activity scale */
  restore(saved: any) {
    const histories = saved && Array.isArray(saved.h) ? saved.h : saved && Array.isArray(saved.b) ? [saved] : null;
    if (!this.ok || !histories || histories.length !== this.secs.length) return;
    histories.forEach((savedSection: any, sectionIndex: number) => { const hist = this.secs[sectionIndex].hist; hist.buf = savedSection.b.map((point: number[]) => point.slice()); hist.bps = savedSection.bps.slice(); hist.tActive = savedSection.ta; if (typeof savedSection.sc === 'number') hist.scale = savedSection.sc; });
    if (typeof saved.lastT === 'number') this.lastT = saved.lastT;
  }
}

/** the tline parts this file runs: a geometry variant, losses (r, g) or more than one section */
export function takes(part: BscPart): boolean {
  const variantName = part.variant ?? 'ideal', params = part.p ?? {};
  return variantName !== 'ideal' || (pget(params, 'r') ?? 0) > 0 || (pget(params, 'g') ?? 0) > 0 || (pget(params, 'nseg') ?? 0) > 1;
}
/** JsEngine's tline: this file's TLineX for what devices.ts TLine leaves open, the ideal lossless line as devices.ts runs it */
export function routeTline(base: DevCtor): DevCtor {
  return function (part: BscPart, nets: number[]) { return takes(part) ? new TLineX(part, nets) : new base(part, nets); } as unknown as DevCtor;
}

export const DEVICES: Record<string, DevCtor> = {};
export const DISCRETE: string[] = [];
/** the DC groups stay devices.ts's (tline.rs dc_info: A+ to B+, and A- to B- through rref) */
export function dcGroups(_part: BscPart): number[][] | null { return null; }
