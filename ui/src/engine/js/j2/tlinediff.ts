// tline_diff: the coupled transmission-line pair, ported from crates/bs-engine/src/devices/ext/tline.rs (TLineDiff, Hist)
// and tline_geom.rs (resolve for the pair: ideal, microstrip by Kirschning-Jansen with the Hammerstad-Jensen thickness
// correction, stripline by Cohn with Wheeler's thickness, twisted and wires by images). Pins A1, A2, B1, B2, refA, refB.
// Modal decomposition: even and odd mode each a lossless delay line of its own impedance and velocity, the conductor
// resistance lumped at the ends (half of (rdc + r) len per end), refA and refB tied by rref (1 mOhm). Branch unknowns
// I1A, I2A, I1B, I2B (into A1, A2, B1, B2); their rows hold the even-A, odd-A, even-B, odd-B mode equations.
import type { BscPart } from '../../types';
import { Dev, nv, stG, stGm, type Ctx, type ParamSpec } from '../devices';
import { engineValue } from '../../format';
import type { DevCtor } from './index';

const C0 = 299_792_458, MU0 = 1.25663706212e-6, ETA0 = MU0 * C0, RHO_CU = 1.72e-8, OZ_CU = 34.79e-6, PI = Math.PI;
const TD_WIRE = 1e-12, MAX_BPS = 20000;
const DIFF = ['ideal', 'microstrip', 'stripline', 'twisted', 'wires'];
interface Mode { z0: number; v: number; rdc: number; r0: number }

const awgD = (awg: number) => 0.127e-3 * Math.pow(92, (36 - awg) / 39);
function agm(first: number, second: number) {
  if (second === 0) return 0;
  for (let iteration = 0; iteration < 60; iteration++) { const arithmetic = 0.5 * (first + second), geometric = Math.sqrt(first * second); if (Math.abs(arithmetic - geometric) <= 1e-16 * arithmetic) return arithmetic; first = arithmetic; second = geometric; }
  return first;
}
const kRatio = (modulus: number, complementaryModulus: number) => agm(1, modulus) / agm(1, complementaryModulus);
const kr = (modulus: number) => kRatio(modulus, Math.sqrt(Math.max(0, 1 - modulus * modulus)));
function hjZ01(normalizedWidth: number) { const correctionFactor = 6 + (2 * PI - 6) * Math.exp(-Math.pow(30.666 / normalizedWidth, 0.7528)); return ETA0 / (2 * PI) * Math.log(correctionFactor / normalizedWidth + Math.sqrt(1 + 4 / (normalizedWidth * normalizedWidth))); }
function hjEeff(normalizedWidth: number, relativePermittivity: number) {
  const exponentA = 1 + Math.log((Math.pow(normalizedWidth, 4) + Math.pow(normalizedWidth / 52, 2)) / (Math.pow(normalizedWidth, 4) + 0.432)) / 49 + Math.log(1 + Math.pow(normalizedWidth / 18.1, 3)) / 18.7;
  const exponentB = 0.564 * Math.pow((relativePermittivity - 0.9) / (relativePermittivity + 3), 0.053);
  return 0.5 * (relativePermittivity + 1) + 0.5 * (relativePermittivity - 1) * Math.pow(1 + 10 / normalizedWidth, -exponentA * exponentB);
}
function hjDw(normalizedWidth: number, thickness: number, relativePermittivity: number): [number, number] {
  if (thickness <= 0) return [0, 0];
  const coth = 1 / Math.tanh(Math.sqrt(6.517 * normalizedWidth));
  const du1 = thickness / PI * Math.log(1 + 4 * Math.E / (thickness * coth * coth));
  return [du1, 0.5 * (1 + 1 / Math.cosh(Math.sqrt(Math.max(0, relativePermittivity - 1)))) * du1];
}
function kjCoupled(normalizedWidth: number, normalizedGap: number, relativePermittivity: number): [number, number, number, number] {
  const zeroGapImpedance = hjZ01(normalizedWidth) / Math.sqrt(hjEeff(normalizedWidth, relativePermittivity)), zeroGapEvenPermittivity = hjEeff(normalizedWidth, relativePermittivity);
  const effectiveWidth = normalizedWidth * (20 + normalizedGap * normalizedGap) / (10 + normalizedGap * normalizedGap) + normalizedGap * Math.exp(-normalizedGap);
  const evenExponentA = 1 + Math.log((Math.pow(effectiveWidth, 4) + Math.pow(effectiveWidth / 52, 2)) / (Math.pow(effectiveWidth, 4) + 0.432)) / 49 + Math.log(1 + Math.pow(effectiveWidth / 18.1, 3)) / 18.7;
  const evenExponentB = 0.564 * Math.pow((relativePermittivity - 0.9) / (relativePermittivity + 3), 0.053);
  const evenPermittivity = 0.5 * (relativePermittivity + 1) + 0.5 * (relativePermittivity - 1) * Math.pow(1 + 10 / effectiveWidth, -evenExponentA * evenExponentB);
  const oddTermA = 0.7287 * (zeroGapEvenPermittivity - 0.5 * (relativePermittivity + 1)) * (1 - Math.exp(-0.179 * normalizedWidth));
  const oddTermB = 0.747 * relativePermittivity / (0.15 + relativePermittivity);
  const oddTermC = oddTermB - (oddTermB - 0.207) * Math.exp(-0.414 * normalizedWidth);
  const gapExponent = 0.593 + 0.694 * Math.exp(-0.562 * normalizedWidth);
  const oddPermittivity = (0.5 * (relativePermittivity + 1) + oddTermA - zeroGapEvenPermittivity) * Math.exp(-oddTermC * Math.pow(normalizedGap, gapExponent)) + zeroGapEvenPermittivity;
  const q1 = 0.8695 * Math.pow(normalizedWidth, 0.194);
  const q2 = 1 + 0.7519 * normalizedGap + 0.189 * Math.pow(normalizedGap, 2.31);
  const q3 = 0.1975 + Math.pow(16.6 + Math.pow(8.4 / normalizedGap, 6), -0.387) + Math.log(Math.pow(normalizedGap, 10) / (1 + Math.pow(normalizedGap / 3.4, 10))) / 241;
  const q4 = 2 * q1 / q2 / (Math.exp(-normalizedGap) * Math.pow(normalizedWidth, q3) + (2 - Math.exp(-normalizedGap)) * Math.pow(normalizedWidth, -q3));
  const q5 = 1.794 + 1.14 * Math.log(1 + 0.638 / (normalizedGap + 0.517 * Math.pow(normalizedGap, 2.43)));
  const q6 = 0.2305 + Math.log(Math.pow(normalizedGap, 10) / (1 + Math.pow(normalizedGap / 5.8, 10))) / 281.3 + Math.log(1 + 0.598 * Math.pow(normalizedGap, 1.154)) / 5.1;
  const q7 = (10 + 190 * normalizedGap * normalizedGap) / (1 + 82.3 * Math.pow(normalizedGap, 3));
  const q8 = Math.exp(-6.5 - 0.95 * Math.log(normalizedGap) - Math.pow(normalizedGap / 0.15, 5));
  const q9 = Math.log(q7) * (q8 + 1 / 16.5);
  const q10 = (q2 * q4 - q5 * Math.exp(Math.log(normalizedWidth) * q6 * Math.pow(normalizedWidth, -q9))) / q2;
  const normalizedImpedance = Math.sqrt(zeroGapEvenPermittivity) * zeroGapImpedance / ETA0;
  return [zeroGapImpedance * Math.sqrt(zeroGapEvenPermittivity / evenPermittivity) / (1 - normalizedImpedance * q4), zeroGapImpedance * Math.sqrt(zeroGapEvenPermittivity / oddPermittivity) / (1 - normalizedImpedance * q10), evenPermittivity, oddPermittivity];
}
function striplineCohn(width: number, groundSpacing: number, relativePermittivity: number) { const normalizedWidth = PI * width / (2 * groundSpacing); return ETA0 / (4 * Math.sqrt(relativePermittivity)) * kRatio(1 / Math.cosh(normalizedWidth), Math.tanh(normalizedWidth)); }
function stripline(width: number, groundSpacing: number, thickness: number, relativePermittivity: number) {
  let normalizedWidth = width / (groundSpacing - thickness);
  if (thickness > 0) {
    const thicknessRatio = thickness / groundSpacing, exponent = 2 / (1 + 2 / 3 * thicknessRatio / (1 - thicknessRatio));
    normalizedWidth += thicknessRatio / (PI * (1 - thicknessRatio)) * (1 - 0.5 * Math.log(Math.pow(thicknessRatio / (2 - thicknessRatio), 2) + Math.pow(0.0796 * thicknessRatio / (width / groundSpacing + 1.1 * thicknessRatio), exponent)));
  }
  const coefficientA = 8 / (PI * normalizedWidth);
  return 30 / Math.sqrt(relativePermittivity) * Math.log(1 + 4 / (PI * normalizedWidth) * (coefficientA + Math.sqrt(coefficientA * coefficientA + 6.27)));
}
function sleeve(normalizedOutsideDiameter: number, wireDiameter: number, insulationThickness: number, relativePermittivity: number) {
  if (insulationThickness <= 0 || relativePermittivity <= 1) return 1;
  const normalizedInsulation = Math.min(Math.log((wireDiameter + 2 * insulationThickness) / wireDiameter), normalizedOutsideDiameter);
  return normalizedOutsideDiameter / (normalizedOutsideDiameter - normalizedInsulation + normalizedInsulation / relativePermittivity);
}
const DEFAULTS: Record<string, Record<string, number>> = {
  ideal: { z0o: 50, z0e: 70, len: 0.2, vf: 0.5 },
  microstrip: { len: 0.1, w: 0.15e-3, s: 0.2e-3, h: 0.1e-3, t: 35e-6, er: 4.2, tand: 0.02 },
  stripline: { len: 0.1, w: 0.135e-3, s: 0.2e-3, h: 0.2e-3, t: 18e-6, er: 4.2, tand: 0.02 },
  twisted: { len: 1, d: 0.511e-3, ins: 0.2e-3, er: 2.3, ereff: 2, tand: 2e-4, twist: 30, h: 10e-3 },
  wires: { len: 1, d: 0.5e-3, s: 2e-3, h: 5e-3, ins: 0, er: 1, tand: 0 },
};
/** tline_geom.rs P::get: numbers, SI text, booleans */
function pget(params: Record<string, any>, key: string): number | undefined {
  const rawValue = params[key];
  if (typeof rawValue === 'number') return rawValue;
  if (typeof rawValue === 'boolean') return rawValue ? 1 : 0;
  if (typeof rawValue === 'string') { const parsedValue = engineValue(rawValue); return isNaN(parsedValue) ? undefined : parsedValue; }
  return undefined;
}
/** tline_geom.rs resolve for a pair: (odd, even, len) or the message naming the bad key */
export function resolvePair(variant: string | undefined, params: Record<string, any>): { odd: Mode; even: Mode; len: number } | string {
  const geometry = variant ?? 'ideal';
  if (!DIFF.includes(geometry)) return `variant ${geometry} is unknown. Allowed values: ${DIFF.join(', ')}`;
  const defaults = DEFAULTS[geometry];
  const required = (key: string): number | string => { const value = pget(params, key) ?? defaults[key]; if (value === undefined) return `parameter ${key} is missing`; if (!(value > 0) || !isFinite(value)) return `parameter ${key} = ${value} must be > 0`; return value; };
  const optional = (key: string, fallback: number) => pget(params, key) ?? defaults[key] ?? fallback;
  const len = required('len'); if (typeof len === 'string') return len;
  const rho = pget(params, 'rho') ?? RHO_CU; if (!(rho > 0)) return `parameter rho = ${rho} must be > 0`;
  const floss = pget(params, 'floss') ?? 100e6; if (!(floss > 0)) return `parameter floss = ${floss} must be > 0`;
  const copperThickness = () => { const copperOunces = pget(params, 'oz'); return copperOunces !== undefined && copperOunces > 0 ? copperOunces * OZ_CU : Math.max(0, optional('t', 35e-6)); };
  const permittivityOf = (): number | string => { const relativePermittivity = optional('er', 1); return relativePermittivity >= 1 ? relativePermittivity : `parameter er = ${relativePermittivity} must be >= 1`; };
  const mode = (characteristicImpedance: number, effectivePermittivity: number, dcResistance: number): Mode => ({ z0: characteristicImpedance, v: C0 / Math.sqrt(effectivePermittivity), rdc: dcResistance, r0: 0 });
  let odd: Mode, even: Mode;
  if (geometry === 'ideal') {
    const z0o = required('z0o'); if (typeof z0o === 'string') return z0o;
    const z0e = required('z0e'); if (typeof z0e === 'string') return z0e;
    const vf = optional('vf', 0.5), vfo = pget(params, 'vfo') ?? vf, vfe = pget(params, 'vfe') ?? vf;
    for (const [key, velocityFactor] of [['vf', vf], ['vfo', vfo], ['vfe', vfe]] as [string, number][]) if (!(velocityFactor > 0 && velocityFactor <= 1)) return `parameter ${key} = ${velocityFactor} must be in (0, 1]`;
    const r0 = Math.max(0, pget(params, 'r') ?? 0);
    odd = { z0: z0o, v: vfo * C0, rdc: 0, r0 }; even = { z0: z0e, v: vfe * C0, rdc: 0, r0 };
  } else if (geometry === 'microstrip' || geometry === 'stripline') {
    const w = required('w'); if (typeof w === 'string') return w;
    const s = required('s'); if (typeof s === 'string') return s;
    const h = required('h'); if (typeof h === 'string') return h;
    const t = copperThickness(), er = permittivityOf(); if (typeof er === 'string') return er;
    const rdc = t > 0 ? rho / (w * t) : 0;
    if (geometry === 'microstrip') {
      const [, thicknessExtension] = hjDw(w / h, t / h, er);
      const effectiveWidth = w + thicknessExtension * h, effectiveGap = Math.max(s - thicknessExtension * h, 0.05 * s);
      const [z0e, z0o, eee, eeo] = kjCoupled(effectiveWidth / h, effectiveGap / h, er);
      odd = mode(z0o, eeo, rdc); even = mode(z0e, eee, rdc);
    } else {
      const b = 2 * h + t, x1 = PI * w / (2 * b), x2 = PI * (w + s) / (2 * b);
      const ke = Math.tanh(x1) * Math.tanh(x2), ko = Math.tanh(x1) / Math.tanh(x2), zz = ETA0 / (4 * Math.sqrt(er));
      let z0e = zz / kr(ke), z0o = zz / kr(ko);
      if (t > 0) { const thicknessCorrection = stripline(w, b, t, er) / striplineCohn(w, b, er); z0e *= thicknessCorrection; z0o *= thicknessCorrection; }
      odd = mode(z0o, er, rdc); even = mode(z0e, er, rdc);
    }
  } else {
    let d: number;
    const crossSectionMm2 = pget(params, 'mm2');
    if (crossSectionMm2 !== undefined) { if (!(crossSectionMm2 > 0 && isFinite(crossSectionMm2))) return `parameter mm2 = ${crossSectionMm2} must be greater than 0`; d = 2 * Math.sqrt(crossSectionMm2 * 1e-6 / PI); }
    else {
      const awg = pget(params, 'awg');
      if (awg !== undefined) { if (!(isFinite(awg) && awg >= -3 && awg <= 60)) return `parameter awg = ${awg} is out of range. Allowed values: -3 (0000) to 60`; d = awgD(awg); }
      else { const diameter = required('d'); if (typeof diameter === 'string') return diameter; d = diameter; }
    }
    const ins = Math.max(0, optional('ins', 0)), er = permittivityOf(); if (typeof er === 'string') return er;
    const h = required('h'); if (typeof h === 'string') return h;
    let s: number;
    const specifiedGap = pget(params, 's');
    if (specifiedGap !== undefined) s = specifiedGap; else if (geometry === 'twisted') s = d + 2 * ins; else { const gap = required('s'); if (typeof gap === 'string') return gap; s = gap; }
    if (s <= d) return `s = ${s} m must be more than the wire diameter d = ${d} m`;
    if (2 * h <= d) return `h = ${h} m must be more than d/2 = ${d / 2} m`;
    const specifiedEffectivePermittivity = pget(params, 'ereff') ?? defaults.ereff;
    const ereff = specifiedEffectivePermittivity !== undefined && specifiedEffectivePermittivity >= 1 ? specifiedEffectivePermittivity : undefined;
    const x11 = Math.acosh(2 * h / d), x12 = 0.5 * Math.log(1 + Math.pow(2 * h / s, 2));
    const xo = Math.acosh(s / d) - 0.5 * Math.log(1 + Math.pow(s / (2 * h), 2)), xe = x11 + x12;
    const eo = ereff ?? sleeve(xo, d, ins, er), ee = ereff ?? sleeve(xe, d, ins, er);
    const zp = ETA0 / (2 * PI), rw = 4 * rho / (PI * d * d);
    odd = mode(zp * xo / Math.sqrt(eo), eo, rw); even = mode(zp * xe / Math.sqrt(ee), ee, rw);
    if (geometry === 'twisted') {
      const twistsPerMeter = Math.max(0, optional('twist', 30)), twistFactor = 1 / Math.cos(Math.atan(PI * s * twistsPerMeter));
      for (const propagationMode of [odd, even]) { propagationMode.v /= twistFactor; propagationMode.rdc *= twistFactor; }
    }
  }
  return { odd, even, len };
}

/** tline.rs Hist: the accepted outgoing waves of one mode at both ends, and the breakpoints their corners schedule */
class Hist {
  buf: [number, number, number][] = [];
  bps: number[] = [];
  tActive = -Infinity;
  constructor(public td: number, public scale: number) {}
  tail() { return this.buf.length ? this.buf[this.buf.length - 1] : null; }
  active(time: number) { return this.td >= TD_WIRE && time - this.tActive < 4 * this.scale; }
  seed(time: number, wave0: number, wave1: number) { this.buf = [[time, wave0, wave1]]; this.bps = []; this.tActive = -Infinity; }
  at(time: number): [number, number] {
    const buffer = this.buf, sampleCount = buffer.length;
    if (sampleCount === 0) return [0, 0];
    if (time <= buffer[0][0]) return [buffer[0][1], buffer[0][2]];
    if (time >= buffer[sampleCount - 1][0]) return [buffer[sampleCount - 1][1], buffer[sampleCount - 1][2]];
    let low = 0, high = sampleCount;
    while (low < high) { const middle = (low + high) >> 1; if (buffer[middle][0] <= time) low = middle + 1; else high = middle; }
    const [time0, waveA0, waveB0] = buffer[low - 1], [time1, waveA1, waveB1] = buffer[low], fraction = (time - time0) / (time1 - time0);
    return [waveA0 + fraction * (waveA1 - waveA0), waveB0 + fraction * (waveB1 - waveB0)];
  }
  push(time: number, wave0: number, wave1: number) {
    const buffer = this.buf, last = buffer[buffer.length - 1];
    if (last && time <= last[0]) { buffer[buffer.length - 1] = [last[0], wave0, wave1]; return; }
    buffer.push([time, wave0, wave1]);
    const sampleCount = buffer.length, waves = [wave0, wave1];
    if (sampleCount >= 2) {
      const previous = buffer[sampleCount - 2];
      for (let endIndex = 0; endIndex < 2; endIndex++) if (Math.abs(waves[endIndex] - previous[1 + endIndex]) / (time - previous[0]) * this.scale > 1e-3 * (Math.max(Math.abs(waves[endIndex]), Math.abs(previous[1 + endIndex])) + 1e-3)) { this.tActive = time; break; }
    }
    if (sampleCount >= 3) {
      const older = buffer[sampleCount - 3], previous = buffer[sampleCount - 2], latest = buffer[sampleCount - 1];
      const maxInterval = Math.max(latest[0] - previous[0], previous[0] - older[0]);
      let corner = false;
      for (let endIndex = 1; endIndex <= 2 && !corner; endIndex++) {
        const previousSlope = (previous[endIndex] - older[endIndex]) / (previous[0] - older[0]), latestSlope = (latest[endIndex] - previous[endIndex]) / (latest[0] - previous[0]), slopeDifference = Math.abs(latestSlope - previousSlope);
        const magnitude = Math.max(Math.abs(older[endIndex]), Math.abs(previous[endIndex]), Math.abs(latest[endIndex]));
        corner = slopeDifference > 0.2 * Math.max(Math.abs(previousSlope), Math.abs(latestSlope)) && slopeDifference * maxInterval > 1e-4 * magnitude + 1e-6;
      }
      const breakpoint = previous[0] + this.td;
      if (corner && this.td >= TD_WIRE && breakpoint > latest[0] * (1 + 1e-12) + 1e-18 && this.bps.length < MAX_BPS && (!this.bps.length || breakpoint > this.bps[this.bps.length - 1])) this.bps.push(breakpoint);
    }
    const historyTime = time - this.td;
    let dropCount = 0;
    while (buffer.length - dropCount > 3 && buffer[dropCount + 1][0] <= historyTime) dropCount++;
    if (dropCount) buffer.splice(0, dropCount);
    let consumedBreakpoints = 0;
    while (consumedBreakpoints < this.bps.length && this.bps[consumedBreakpoints] <= time) consumedBreakpoints++;
    if (consumedBreakpoints) this.bps.splice(0, consumedBreakpoints);
  }
  nextBp(time: number) { for (const breakpoint of this.bps) if (breakpoint > time) return breakpoint; return Infinity; }
}

/** tline.rs modal: coefficients over (A1, A2, B1, B2, refA, refB) of the voltage and over (I1A, I2A, I1B, I2B) of the
 *  current of mode m (0 even, 1 odd) at end e (0 A, 1 B) */
function modal(modeIndex: number, endIndex: number): [number[], number[]] {
  const sign = modeIndex === 0 ? 1 : -1, voltageCoefficients = [0, 0, 0, 0, 0, 0], currentCoefficients = [0, 0, 0, 0];
  voltageCoefficients[2 * endIndex] = 0.5; voltageCoefficients[2 * endIndex + 1] = 0.5 * sign;
  if (modeIndex === 0) voltageCoefficients[4 + endIndex] = -1;
  currentCoefficients[2 * endIndex] = 0.5; currentCoefficients[2 * endIndex + 1] = 0.5 * sign;
  return [voltageCoefficients, currentCoefficients];
}
const MODAL = [[modal(0, 0), modal(0, 1)], [modal(1, 0), modal(1, 1)]];

class TLineDiff extends Dev {
  spec: ParamSpec = {};
  perStep = true;
  ok = false;
  z = [50, 50]; r = 0; rref = 1e-3;
  hist = [new Hist(1e-9, 1e-9), new Hist(1e-9, 1e-9)];
  lastT = 0;
  setup() {
    const params = this.part.p ?? {};
    this.ok = false; this.nBranch = 0;
    const resolved = resolvePair(this.part.variant, params);
    const finiteMode = (mode: Mode) => isFinite(mode.z0) && mode.z0 > 0 && isFinite(mode.v) && mode.v > 0 && isFinite(mode.rdc) && isFinite(mode.r0);
    let message = typeof resolved === 'string' ? resolved : '';
    if (typeof resolved !== 'string') {
      const oddDelay = resolved.len / resolved.odd.v;
      if (!(finiteMode(resolved.odd) && finiteMode(resolved.even) && isFinite(resolved.len) && isFinite(oddDelay) && oddDelay > 0)) message = 'the geometry gives no finite impedance and delay (a dimension near 1e308 or 1e-308)';
    }
    if (message || typeof resolved === 'string') {
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (tline_diff ${this.part.variant ?? 'ideal'}): ${message}.`, fix: `Fix the ${this.id} parameters (see DEVICES_EXT.md B16).` }];
      return;
    }
    this.ok = true; this.nBranch = 4;
    this.z = [resolved.even.z0, resolved.odd.z0];
    this.r = 0.5 * (resolved.odd.rdc + resolved.odd.r0) * resolved.len;
    const referenceResistance = pget(params, 'rref');
    this.rref = Math.max(0, referenceResistance ?? 1e-3);
    const evenDelay = resolved.len / resolved.even.v, oddDelay = resolved.len / resolved.odd.v, historyScale = Math.max(evenDelay, oddDelay);
    for (const [modeIndex, modeDelay] of [[0, evenDelay], [1, oddDelay]] as [number, number][]) {
      const history = this.hist[modeIndex];
      if (history.td !== modeDelay || history.scale !== historyScale) { const newHistory = new Hist(modeDelay, historyScale); newHistory.buf = history.buf; newHistory.tActive = history.tActive; this.hist[modeIndex] = newHistory; }
    }
  }
  /** the pin and branch voltages (cols 0..5 pins, 6..9 branches) */
  col(ctx: Ctx, columnIndex: number) { return columnIndex < 6 ? nv(ctx, this.n[columnIndex]) : ctx.x[this.br + columnIndex - 6]; }
  /** outgoing modal waves (end A, end B) of mode m: Vport + Z Im, Vport = V - r Im */
  waves(ctx: Ctx, modeIndex: number): [number, number] {
    const modeImpedance = this.z[modeIndex], waves: [number, number] = [0, 0];
    for (let endIndex = 0; endIndex < 2; endIndex++) {
      const [voltageCoefficients, currentCoefficients] = MODAL[modeIndex][endIndex];
      let modalVoltage = 0, modalCurrent = 0;
      for (let pinIndex = 0; pinIndex < 6; pinIndex++) modalVoltage += voltageCoefficients[pinIndex] * nv(ctx, this.n[pinIndex]);
      for (let branchIndex = 0; branchIndex < 4; branchIndex++) modalCurrent += currentCoefficients[branchIndex] * ctx.x[this.br + branchIndex];
      waves[endIndex] = modalVoltage + (modeImpedance - this.r) * modalCurrent;
    }
    return waves;
  }
  /** one matrix entry: row r (a node 1.. or a branch row as its system row + 1) by col (the same) */
  ent(ctx: Ctx, row: number, col: number, value: number) { if (value !== 0) stGm(ctx, row, 0, col, 0, value); }
  /** the system row + 1 of a pin or branch index (cols order) */
  rc(columnIndex: number) { return columnIndex < 6 ? this.n[columnIndex] : this.br + columnIndex - 6 + 1; }
  interpA(ctx: Ctx, modeIndex: number): number | null {
    const history = this.hist[modeIndex], tail = history.tail(), historyTime = ctx.t - history.td;
    if (tail && historyTime > tail[0] && ctx.t > tail[0]) return Math.min(1, Math.max(0, (historyTime - tail[0]) / (ctx.t - tail[0])));
    return null;
  }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    if (!this.hist[0].buf.length) for (let modeIndex = 0; modeIndex < 2; modeIndex++) { const [wave0, wave1] = this.waves(ctx, modeIndex); this.hist[modeIndex].seed(ctx.tp ?? ctx.t, wave0, wave1); }
    const branchRow = (branchIndex: number) => this.br + branchIndex + 1, pinNode = (pinIndex: number) => this.n[pinIndex];
    // KCL: I1A into A1 out of refA, I2A into A2 out of refA, I1B into B1 out of refB, I2B into B2 out of refB
    for (const [row, column, coefficient] of [[pinNode(0), branchRow(0), 1], [pinNode(4), branchRow(0), -1], [pinNode(1), branchRow(1), 1], [pinNode(4), branchRow(1), -1], [pinNode(2), branchRow(2), 1], [pinNode(5), branchRow(2), -1], [pinNode(3), branchRow(3), 1], [pinNode(5), branchRow(3), -1]]) this.ent(ctx, row, column, coefficient);
    if (this.rref > 0) stG(ctx, pinNode(4), pinNode(5), 1 / this.rref);
    for (let modeIndex = 0; modeIndex < 2; modeIndex++) {
      const modeImpedance = this.z[modeIndex];
      for (let endIndex = 0; endIndex < 2; endIndex++) {
        const systemRow = branchRow(2 * endIndex + modeIndex), [voltageCoefficients, currentCoefficients] = MODAL[modeIndex][endIndex];
        if (ctx.dc) {
          // end A row: VmA - r ImA - VmB + r ImB = 0; end B row: ImA + ImB = 0
          const [endAVoltage, endACurrent] = MODAL[modeIndex][0], [endBVoltage, endBCurrent] = MODAL[modeIndex][1];
          if (endIndex === 0) {
            for (let pinIndex = 0; pinIndex < 6; pinIndex++) this.ent(ctx, systemRow, this.rc(pinIndex), endAVoltage[pinIndex] - endBVoltage[pinIndex]);
            for (let branchIndex = 0; branchIndex < 4; branchIndex++) this.ent(ctx, systemRow, this.rc(6 + branchIndex), -this.r * (endACurrent[branchIndex] - endBCurrent[branchIndex]));
          } else for (let branchIndex = 0; branchIndex < 4; branchIndex++) this.ent(ctx, systemRow, this.rc(6 + branchIndex), endACurrent[branchIndex] + endBCurrent[branchIndex]);
          continue;
        }
        // Vm - (z + r) Im = E
        for (let pinIndex = 0; pinIndex < 6; pinIndex++) this.ent(ctx, systemRow, this.rc(pinIndex), voltageCoefficients[pinIndex]);
        for (let branchIndex = 0; branchIndex < 4; branchIndex++) this.ent(ctx, systemRow, this.rc(6 + branchIndex), -(modeImpedance + this.r) * currentCoefficients[branchIndex]);
        const interpolation = this.interpA(ctx, modeIndex);
        if (interpolation !== null) {
          // a step longer than the delay: E interpolates towards the present wave of the other end
          const [otherEndVoltage, otherEndCurrent] = MODAL[modeIndex][1 - endIndex];
          for (let pinIndex = 0; pinIndex < 6; pinIndex++) this.ent(ctx, systemRow, this.rc(pinIndex), -interpolation * otherEndVoltage[pinIndex]);
          for (let branchIndex = 0; branchIndex < 4; branchIndex++) this.ent(ctx, systemRow, this.rc(6 + branchIndex), -interpolation * (modeImpedance - this.r) * otherEndCurrent[branchIndex]);
        }
      }
    }
  }
  stampZ(ctx: Ctx) {
    if (!this.ok || ctx.dc) return;
    for (let modeIndex = 0; modeIndex < 2; modeIndex++) {
      const interpolation = this.interpA(ctx, modeIndex);
      if (interpolation !== null) {
        const tail = this.hist[modeIndex].tail()!;
        // row 2e + m gets (1 - a) times the tail wave of the other end
        ctx.z[this.br + modeIndex] += (1 - interpolation) * tail[2];
        ctx.z[this.br + 2 + modeIndex] += (1 - interpolation) * tail[1];
        continue;
      }
      const waves = this.hist[modeIndex].at(ctx.t - this.hist[modeIndex].td);
      // end A sees the wave that left end B one delay ago, and vice versa
      ctx.z[this.br + modeIndex] += waves[1];
      ctx.z[this.br + 2 + modeIndex] += waves[0];
    }
  }
  accept(ctx: Ctx) {
    if (!this.ok) { this.pinI.fill(0); return; }
    for (let modeIndex = 0; modeIndex < 2; modeIndex++) { const [wave0, wave1] = this.waves(ctx, modeIndex); if (ctx.dc || !this.hist[modeIndex].buf.length) this.hist[modeIndex].seed(ctx.t, wave0, wave1); else this.hist[modeIndex].push(ctx.t, wave0, wave1); }
    this.lastT = ctx.t;
    const branchBase = this.br, solution = ctx.x;
    const referenceCurrent = this.rref > 0 ? (nv(ctx, this.n[4]) - nv(ctx, this.n[5])) / this.rref : 0;
    this.pinI[0] = solution[branchBase]; this.pinI[1] = solution[branchBase + 1]; this.pinI[2] = solution[branchBase + 2]; this.pinI[3] = solution[branchBase + 3];
    this.pinI[4] = -solution[branchBase] - solution[branchBase + 1] + referenceCurrent; this.pinI[5] = -solution[branchBase + 2] - solution[branchBase + 3] - referenceCurrent;
  }
  nextBreakpoint(time: number) { return this.ok ? Math.min(this.hist[0].nextBp(time), this.hist[1].nextBp(time)) : Infinity; }
  /** tline.rs step_limit: the shorter mode delay while waves travel */
  maxStep() { return this.ok && (this.hist[0].active(this.lastT) || this.hist[1].active(this.lastT)) ? Math.max(Math.min(this.hist[0].td, this.hist[1].td), TD_WIRE) : Infinity; }
  save() { return this.hist.map(history => ({ b: history.buf.map(sample => sample.slice()), bps: history.bps.slice(), ta: history.tActive })); }
  restore(saved: any) {
    if (!Array.isArray(saved) || saved.length !== 2) return;
    saved.forEach((historySaved: any, modeIndex: number) => { if (historySaved && Array.isArray(historySaved.b)) { this.hist[modeIndex].buf = historySaved.b.map((sample: number[]) => sample.slice()); this.hist[modeIndex].bps = historySaved.bps.slice(); this.hist[modeIndex].tActive = historySaved.ta; } });
  }
}

export const DEVICES: Record<string, DevCtor> = { tline_diff: TLineDiff };
export const DISCRETE: string[] = [];
/** tline.rs dc_info: A1 to B1, A2 to B2, and refA to refB through rref */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'tline_diff') return null;
  const referenceResistance = pget(part.p ?? {}, 'rref');
  const groups = [[0, 2], [1, 3]];
  if ((referenceResistance ?? 1e-3) > 0) groups.push([4, 5]);
  return groups;
}
