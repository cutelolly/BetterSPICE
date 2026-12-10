// dac and lut of the mixed-signal building blocks, ported from crates/bs-engine/src/devices/blocks.rs (Dac, Lut) with the
// msig.rs pieces they use (Thresh, Leak, LvlOut). Pins (blocks.rs): dac d0..d(bits-1), out, gnd; lut in, out, gnd. Every
// voltage is taken against the block's gnd pin, every input has 1 GOhm to gnd.
import type { BscPart } from '../../types';
import { Dev, Edge, nv, stG, stI, fdStamp, fdIter, fdMoved, type Ctx, type ParamSpec, type FdOut } from '../devices';
import type { DevCtor } from './index';

/** msig.rs Thresh: a digital input with hysteresis, high at hi and up, low at lo and down. */
export class Thresh {
  hi: number; lo: number; state = false;
  constructor(threshold: number, hysteresis: number) { const hysteresisWidth = Math.max(hysteresis, 0); this.hi = threshold + 0.5 * hysteresisWidth; this.lo = threshold - 0.5 * hysteresisWidth; }
  want(voltage: number) { return this.state ? voltage > this.lo : voltage >= this.hi; }
  /** the level changed (Some(rising) in Rust): true when it changed */
  update(voltage: number): boolean { const wantedState = this.want(voltage); if (wantedState !== this.state) { this.state = wantedState; return true; } return false; }
  /** from a DC point, no hysteresis memory */
  init(voltage: number) { this.state = voltage >= 0.5 * (this.hi + this.lo); }
}
/** blocks.rs Io: vhi 5 V, vth vhi / 2, hyst 2 % of |vhi|, rout 50 ohm, tr 10 ns */
export function blockIo(params: Record<string, any>) {
  const readNumber = (key: string, fallback: number) => { const rawValue = params[key]; return rawValue === undefined || rawValue === null || rawValue === '' || !isFinite(Number(rawValue)) ? fallback : Number(rawValue); };
  const highVoltage = readNumber('vhi', 5);
  return { vhi: highVoltage, vth: readNumber('vth', 0.5 * highVoltage), hyst: Math.max(0, readNumber('hyst', 0.02 * Math.abs(highVoltage))), rout: Math.max(1e-6, readNumber('rout', 50)), tr: Math.max(1e-12, readNumber('tr', 1e-8)) };
}
const pnum = (params: Record<string, any>, key: string, fallback: number) => { const rawValue = params[key]; return rawValue === undefined || rawValue === null || rawValue === '' || !isFinite(Number(rawValue)) ? fallback : Number(rawValue); };
/** msig.rs json_param: a list given as JSON text or as the list itself */
export function jsonParam(params: Record<string, any>, key: string): unknown {
  const rawValue = params[key];
  if (typeof rawValue === 'string') { try { return JSON.parse(rawValue); } catch { return undefined; } }
  return rawValue;
}

/** curve.rs Curve::read on linear axes: the finite [x, y] pairs of a part's list, sorted by x, a repeated x keeping the
 *  later point; null when the key holds no list or no such pair. at: linear between the points, flat beyond the ends. */
export class Curve {
  constructor(public pts: [number, number][]) {}
  static read(params: Record<string, any>, key: string): Curve | null {
    const rawPoints = params[key];
    if (!Array.isArray(rawPoints)) return null;
    const finitePoints: [number, number][] = [];
    for (const rawPoint of rawPoints) {
      if (!Array.isArray(rawPoint) || rawPoint.length < 2 || typeof rawPoint[0] !== 'number' || typeof rawPoint[1] !== 'number') continue;
      if (Number.isFinite(rawPoint[0]) && Number.isFinite(rawPoint[1])) finitePoints.push([rawPoint[0], rawPoint[1]]);
    }
    // a stable sort by x, as Vec::sort_by
    finitePoints.sort((pointA, pointB) => pointA[0] - pointB[0]);
    const dedupedPoints: [number, number][] = [];
    for (const point of finitePoints) { const previous = dedupedPoints[dedupedPoints.length - 1]; if (previous && previous[0] === point[0]) dedupedPoints[dedupedPoints.length - 1] = point; else dedupedPoints.push(point); }
    return dedupedPoints.length ? new Curve(dedupedPoints) : null;
  }
  at(inputValue: number): number {
    const points = this.pts, pointCount = points.length;
    if (inputValue <= points[0][0]) return points[0][1];
    if (inputValue >= points[pointCount - 1][0]) return points[pointCount - 1][1];
    let upperIndex = 1;
    while (points[upperIndex][0] < inputValue) upperIndex++;
    const [x0, y0] = points[upperIndex - 1], [x1, y1] = points[upperIndex];
    return y0 + (inputValue - x0) / (x1 - x0) * (y1 - y0);
  }
}
/** Part::has: the key is there, not null and not an empty text */
const has = (params: Record<string, any>, key: string) => params[key] !== undefined && params[key] !== null && !(typeof params[key] === 'string' && !params[key].trim());

/** blocks.rs StaticErr: the static errors of a converter (ofs_lsb, gain_err in %, inl, inl_curve, dnl), all off until the
 *  part sets one. The transfer in LSB is code (1 + gain) + offset + INL(code / full scale) + DNL(code): INL a sine bow of
 *  inl LSB peak plus the stored curve ([code / full scale, LSB] points), DNL a fixed pseudo-random code error of at most
 *  dnl / 2 LSB either way. */
export class StaticErr {
  off = 0; gain = 0; inl = 0; curve: Curve | null = null; dnl = 0;
  static read(params: Record<string, any>): StaticErr | null {
    if (!['ofs_lsb', 'gain_err', 'inl', 'inl_curve', 'dnl'].some(key => has(params, key))) return null;
    const staticError = new StaticErr();
    staticError.off = pnum(params, 'ofs_lsb', 0); staticError.gain = pnum(params, 'gain_err', 0) * 0.01; staticError.inl = pnum(params, 'inl', 0);
    staticError.curve = Curve.read(params, 'inl_curve'); staticError.dnl = Math.abs(pnum(params, 'dnl', 0));
    return staticError;
  }
  /** INL plus the DNL error at a code and its fraction of full scale, in LSB */
  shape(code: number, fullScale: number): number {
    let errorLsb = 0;
    const fullScaleFraction = Math.min(Math.max(fullScale, 0), 1);
    if (this.inl !== 0) errorLsb += this.inl * Math.sin(Math.PI * fullScaleFraction);
    if (this.curve) errorLsb += this.curve.at(fullScaleFraction);
    if (this.dnl !== 0) {
      // a fixed hash of the code, in -1 .. 1
      const codeHash = Math.sin(code * 12.9898 + 78.233) * 43758.5453;
      errorLsb += 0.5 * this.dnl * (2 * (codeHash - Math.floor(codeHash)) - 1);
    }
    return errorLsb;
  }
  /** DAC: the output in LSB for a code */
  dac(code: number, nCodes: number) { return code * (1 + this.gain) + this.off + this.shape(code, code / nCodes); }
}

/** blocks.rs Dac: the code of the inputs (d0 the LSB, each a Thresh at vth with hyst) drives out through rout (1 ohm) to
 *  code vref / 2^bits (with the static errors of StaticErr when the part sets one), an edge of tsettle (1 us) from the
 *  located change of an input. */
class Dac extends Dev {
  spec: ParamSpec = {};
  bits = 8; vref = 5; rout = 1;
  th: Thresh[] = [];
  edge = new Edge(0, 1e-6);
  code = 0;
  err: StaticErr | null = null;
  setup() {
    const params = this.part.p ?? {};
    const ioConfig = blockIo(params);
    this.bits = Math.min(32, Math.max(1, Math.round(pnum(params, 'bits', 8))));
    if (this.n.length !== this.bits + 2) {
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (dac) has ${this.n.length} pins. With bits = ${this.bits} it needs ${this.bits + 2} (d0..d${this.bits - 1}, out, gnd).`, fix: `Set bits of ${this.id} to ${Math.max(0, this.n.length - 2)} or re-place it from the library.` }];
      return;
    }
    this.err = StaticErr.read(params);
    this.rout = Math.max(1e-6, pnum(params, 'rout', 1));
    this.vref = pnum(params, 'vref', ioConfig.vhi);
    // a converter with an offset starts at the level of code 0, not at 0 V (blocks.rs Dac::new out.hold)
    this.edge = new Edge(this.err ? this.level(0) : 0, pnum(params, 'tsettle', 1e-6));
    this.th = Array.from({ length: this.bits }, () => new Thresh(ioConfig.vth, ioConfig.hyst));
  }
  gnd() { return this.n[this.bits + 1]; }
  level(code: number) {
    const codeCount = Math.pow(2, this.bits);
    return this.err ? this.err.dac(code, codeCount) * this.vref / codeCount : code * this.vref / codeCount;
  }
  stampA(ctx: Ctx) {
    if (this.open || this.loadDiags.length) return;
    const groundNode = this.gnd();
    for (let inputIndex = 0; inputIndex < this.bits; inputIndex++) stG(ctx, this.n[inputIndex], groundNode, 1e-9);
    stG(ctx, this.n[this.bits], groundNode, 1 / this.rout);
  }
  stampZ(ctx: Ctx) {
    if (this.open || this.loadDiags.length) return;
    const outputVoltage = this.edge.value(ctx.t);
    if (outputVoltage) stI(ctx, this.n[this.bits], this.gnd(), -outputVoltage / this.rout);
  }
  event(ctx: Ctx) {
    if (this.open) return false;
    const groundVoltage = nv(ctx, this.gnd());
    for (let inputIndex = 0; inputIndex < this.bits; inputIndex++) if (this.th[inputIndex].want(nv(ctx, this.n[inputIndex]) - groundVoltage) !== this.th[inputIndex].state) return true;
    return false;
  }
  accept(ctx: Ctx) {
    if (this.open || this.loadDiags.length) return;
    const groundVoltage = nv(ctx, this.gnd());
    let inputCode = 0, groundCurrent = 0;
    for (let inputIndex = 0; inputIndex < this.bits; inputIndex++) {
      const inputVoltage = nv(ctx, this.n[inputIndex]) - groundVoltage, threshold = this.th[inputIndex];
      if (ctx.dc) threshold.init(inputVoltage); else threshold.update(inputVoltage);
      if (threshold.state) inputCode += Math.pow(2, inputIndex);
      this.pinI[inputIndex] = inputVoltage * 1e-9; groundCurrent -= this.pinI[inputIndex];
    }
    if (inputCode !== this.code || ctx.dc) {
      // blocks.rs: a change of the code, or at the DC point an output not at the code's level (an offset at code 0 is
      // held from the start, so it needs no second solve)
      const codeChanged = inputCode !== this.code || (ctx.dc && this.edge.target !== this.level(inputCode));
      this.code = inputCode;
      const outputLevel = this.level(inputCode);
      if (ctx.dc) this.edge = new Edge(outputLevel, this.edge.tr); else this.edge.go(ctx.t, outputLevel);
      if (codeChanged) this.changed = true;
    }
    const outputCurrent = (nv(ctx, this.n[this.bits]) - groundVoltage - this.edge.value(ctx.t)) / this.rout;
    this.pinI[this.bits] = outputCurrent; this.pinI[this.bits + 1] = groundCurrent - outputCurrent;
  }
  nextBreakpoint(time: number) { return this.edge.nextBreakpoint(time); }
  extra() { return { code: this.code, vout: this.level(this.code) }; }
  /** blocks.rs Dac digital: the input code as a bus of bits */
  digital(channels: [string, number, number][]) { if (!this.open && !this.loadDiags.length) channels.push(['d', this.bits, this.code]); }
  save() { return [this.code]; }
  restore(saved: any) {
    if (!Array.isArray(saved) || saved.length !== 1 || this.open) return;
    const maximumCode = this.bits >= 53 ? Number.MAX_SAFE_INTEGER : Math.pow(2, this.bits) - 1;
    this.code = Math.min(Math.max(0, Math.trunc(saved[0])), maximumCode);
    this.edge = new Edge(this.level(this.code), this.edge.tr);
    for (let inputIndex = 0; inputIndex < this.bits; inputIndex++) this.th[inputIndex].state = Math.floor(this.code / Math.pow(2, inputIndex)) % 2 === 1;
  }
  snap() { return [this.code, this.edge.clone(), this.th.map(threshold => threshold.state)]; }
  unsnap(snapshot: any) { this.code = snapshot[0]; this.edge = snapshot[1].clone(); snapshot[2].forEach((state: boolean, inputIndex: number) => { this.th[inputIndex].state = state; }); }
}

/** blocks.rs Lut: out = table(in) behind rout (1 ohm), linear, cubic (Fritsch-Carlson monotone slopes) or step (a 1 %
 *  smooth transition before each knot); the value is held outside the table. An FD block on in, out, gnd. */
class Lut extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true;
  xs: number[] = []; ys: number[] = []; ms: number[] = [];
  interp: 'linear' | 'cubic' | 'step' = 'linear';
  rout = 1;
  setup() {
    const params = this.part.p ?? {};
    const table = jsonParam(params, 'table');
    let points: [number, number][];
    if (!Array.isArray(table)) points = [[0, 0], [1, 1]];
    else points = table.filter(point => Array.isArray(point) && typeof point[0] === 'number' && typeof point[1] === 'number').map(point => [point[0], point[1]] as [number, number]);
    if (points.length < 2 || points.some((point, pointIndex) => pointIndex > 0 && !(point[0] > points[pointIndex - 1][0]))) {
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (lut) table must be at least two [x, y] pairs with x strictly rising.`, fix: `Set ${this.id} table, e.g. [[0, 0], [1, 2], [2, 3]].` }];
      return;
    }
    const interpolation = params.interp === undefined || params.interp === null ? 'linear' : String(params.interp);
    if (interpolation === 'linear') this.interp = 'linear';
    else if (interpolation === 'cubic' || interpolation === 'spline') this.interp = 'cubic';
    else if (interpolation === 'step') this.interp = 'step';
    else { this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (lut) interp ${interpolation} is unknown. Allowed values: linear, cubic, step.`, fix: `Set ${this.id} interp to linear, cubic or step.` }]; return; }
    this.xs = points.map(point => point[0]); this.ys = points.map(point => point[1]);
    const pointCount = this.xs.length, xs = this.xs, ys = this.ys;
    const slopes: number[] = [];
    for (let intervalIndex = 0; intervalIndex < pointCount - 1; intervalIndex++) slopes.push((ys[intervalIndex + 1] - ys[intervalIndex]) / (xs[intervalIndex + 1] - xs[intervalIndex]));
    this.ms = new Array(pointCount).fill(0);
    this.ms[0] = slopes[0]; this.ms[pointCount - 1] = slopes[pointCount - 2];
    for (let pointIndex = 1; pointIndex < pointCount - 1; pointIndex++) this.ms[pointIndex] = slopes[pointIndex - 1] * slopes[pointIndex] > 0 ? 2 / (1 / slopes[pointIndex - 1] + 1 / slopes[pointIndex]) : 0;
    this.rout = Math.max(1e-6, pnum(params, 'rout', 1));
  }
  eval(inputVoltage: number) {
    const xs = this.xs, ys = this.ys, pointCount = xs.length;
    if (inputVoltage <= xs[0]) return ys[0];
    if (inputVoltage >= xs[pointCount - 1]) return ys[pointCount - 1];
    // partition_point(v <= x) - 1
    let low = 0, high = pointCount;
    while (low < high) { const middle = (low + high) >> 1; if (xs[middle] <= inputVoltage) low = middle + 1; else high = middle; }
    const intervalIndex = low - 1, intervalWidth = xs[intervalIndex + 1] - xs[intervalIndex], fraction = (inputVoltage - xs[intervalIndex]) / intervalWidth;
    if (this.interp === 'linear') return ys[intervalIndex] + (ys[intervalIndex + 1] - ys[intervalIndex]) * fraction;
    if (this.interp === 'step') { const transitionWidth = 0.01, transition = smoothstep((fraction - (1 - transitionWidth)) / transitionWidth); return ys[intervalIndex] + (ys[intervalIndex + 1] - ys[intervalIndex]) * transition; }
    const h00 = 2 * fraction * fraction * fraction - 3 * fraction * fraction + 1, h10 = fraction * fraction * fraction - 2 * fraction * fraction + fraction, h01 = -2 * fraction * fraction * fraction + 3 * fraction * fraction, h11 = fraction * fraction * fraction - fraction * fraction;
    return h00 * ys[intervalIndex] + h10 * intervalWidth * this.ms[intervalIndex] + h01 * ys[intervalIndex + 1] + h11 * intervalWidth * this.ms[intervalIndex + 1];
  }
  private f = (voltages: number[], currents: FdOut) => { const outputVoltage = this.eval(voltages[0] - voltages[2]), outputCurrent = (voltages[1] - voltages[2] - outputVoltage) / this.rout; currents[0] = 0; currents[1] = outputCurrent; currents[2] = -outputCurrent; };
  private lv: number[] = []; private lw: number[] = [];
  stampA(ctx: Ctx) { if (!this.loadDiags.length) stG(ctx, this.n[0], this.n[2], 1e-9); }
  stampNL(ctx: Ctx) {
    if (this.loadDiags.length) return;
    [this.lv, this.lw] = fdIter(ctx, this.n, this.lv, this.lw);
    fdStamp(ctx, this.n, this.lw, this.f);
  }
  update(ctx: Ctx) { return this.loadDiags.length ? 0 : fdMoved(ctx, this.n, this.lv); }
  accept(ctx: Ctx) {
    if (this.loadDiags.length) return;
    const groundVoltage = nv(ctx, this.n[2]), inputCurrent = (nv(ctx, this.n[0]) - groundVoltage) * 1e-9;
    const outputCurrent = (nv(ctx, this.n[1]) - groundVoltage - this.eval(nv(ctx, this.n[0]) - groundVoltage)) / this.rout;
    this.pinI[0] = inputCurrent; this.pinI[1] = outputCurrent; this.pinI[2] = -(inputCurrent + outputCurrent);
  }
}
/** num.rs smoothstep */
const smoothstep = (input: number) => { const clamped = Math.min(1, Math.max(0, input)); return clamped * clamped * (3 - 2 * clamped); };

export const DEVICES: Record<string, DevCtor> = { dac: Dac, lut: Lut };
export const DISCRETE: string[] = ['dac'];
export function dcGroups(_part: BscPart): number[][] | null { return null; }
