// cmc characterised from datasheet curves: crates/bs-engine/src/devices/ext/cmc_curve.rs, line for line (docs/COMMON_MODE_CHOKE.md).
// The common-mode table zcm (rows [f, |Z|] or [f, |Z|, R, X]), the differential table zdm and the inductance against DC
// current lidc are fitted to a passive network when the part is built: per winding Rdc, then the differential network Zo
// (Foster cells, each R || L || C), then an ideal 1:1 onto the common node M, whose network Zm hangs to ground; a
// differential-only network Zd (node vd) carries i1 - i2 where the differential curve rises above 0.8 of the common-mode
// one. Magnitudes alone get the minimum phase from Bode's gain-phase relation. The cells are fitted by Levenberg-Marquardt
// on log |Z| and the phase in the log of each element, one cell at a time, then shaken by the same deterministic
// generator and polished. lidc gives the first Zm cell's inductor the knee law L(i) = Ls + (L0 - Ls) (1 + (i / I0)^n)^(-(n + 1) / n)
// as a flux of its own current.
// The Rust fit uses correctly rounded exp / ln / atan2 / hypot / pow (crate::math::CrMath); this one the engine's Math
// functions, which agree to an ulp or so, so the cells agree with the WASM engine's to the fit's own round-off.
import type { BscPart } from '../../types';
import { Dev, nv, stG, at, row, ag0, type Ctx, type LteRec, type ParamSpec } from '../devices';
import { partNum } from '../../format';
import { num } from '../j1/common';
import { Cap2 } from '../j1/common';
import { Coil, State } from './common-f';

const PI = Math.PI;
/** Is a curve entered on this part (the part then runs as the fitted network)? */
export function hasCurve(part: BscPart): boolean { const value = part.p?.zcm; return Array.isArray(value) && value.length > 0; }

type Cx = [number, number];
const cadd = (left: Cx, right: Cx): Cx => [left[0] + right[0], left[1] + right[1]];
const cinv = (value: Cx): Cx => { const d = value[0] * value[0] + value[1] * value[1]; return [value[0] / d, -value[1] / d]; };
const cabs = (value: Cx) => Math.hypot(value[0], value[1]);
const carg = (value: Cx) => Math.atan2(value[1], value[0]);
const clampv = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
/** f64::clamp */
const clamp = (value: number, low: number, high: number) => (value < low ? low : value > high ? high : value);

export interface Curve { f: number[]; z: number[]; r: number[]; x: number[] }
const hasPhase = (curve: Curve) => curve.r.every((real, index) => Number.isFinite(real) && Number.isFinite(curve.x[index]));

/** cmc_curve.rs num: a number or a value text (params.rs parse_value) */
function cnum(value: unknown): number | undefined {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') { const parsed = partNum(value, NaN); return Number.isNaN(parsed) ? undefined : parsed; }
  return undefined;
}

/** cmc_curve.rs parse_curve: the table validated, every refusal says what to change */
export function parseCurve(rows: unknown, name: string): Curve | string {
  if (!Array.isArray(rows)) return `${name} must be a list of rows [frequency Hz, |Z| ohm] or [f, |Z|, R, X]`;
  if (rows.length < 5) return `${name} has ${rows.length} points. At least 5 are needed (a datasheet curve read at 8 to 20 frequencies fits well)`;
  const f: number[] = [], z: number[] = [], r: number[] = [], x: number[] = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex];
    if (!Array.isArray(row) || (row.length !== 2 && row.length !== 4)) return `${name} row ${rowIndex + 1}: expected [f, |Z|] or [f, |Z|, R, X]`;
    const values = row.map(cell => (cell === null ? NaN : cnum(cell)));
    if (values.some(cell => cell === undefined)) return `${name} row ${rowIndex + 1} holds something that is not a number`;
    const nums = values as number[], freqHz = nums[0], magnitude = nums[1];
    if (!(Number.isFinite(freqHz) && freqHz > 0)) return `${name} row ${rowIndex + 1}: frequency ${freqHz} must be above 0 Hz`;
    if (!(Number.isFinite(magnitude) && magnitude > 0)) return `${name} row ${rowIndex + 1}: |Z| = ${magnitude} must be above 0 ohm (a log scale cannot hold 0 or a negative value)`;
    if (f.length && freqHz <= f[f.length - 1]) return `${name} row ${rowIndex + 1}: frequency ${freqHz} Hz does not rise above the row before (${f[f.length - 1]} Hz). Sort the table and remove duplicates`;
    f.push(freqHz); z.push(magnitude);
    if (nums.length === 4) {
      const resistance = nums[2], reactance = nums[3];
      if (Number.isFinite(resistance) && Number.isFinite(reactance)) {
        const absZ = Math.hypot(resistance, reactance);
        if (resistance < 0) return `${name} row ${rowIndex + 1}: R = ${resistance} is negative. A passive choke has R >= 0`;
        if (absZ < 0.5 * magnitude || absZ > 2 * magnitude) return `${name} row ${rowIndex + 1}: R and X (|Z| = ${absZ.toExponential(4)}) do not match |Z| = ${magnitude.toExponential(4)}`;
      }
      r.push(resistance); x.push(reactance);
    } else { r.push(NaN); x.push(NaN); }
  }
  if (f[f.length - 1] < 10 * f[0]) return `${name} spans ${f[0].toExponential(3)} Hz to ${f[f.length - 1].toExponential(3)} Hz. It needs at least one decade`;
  return { f, z, r, x };
}

/** cmc_curve.rs min_phase: the phase of the minimum-phase impedance with magnitude z, Bode's gain-phase relation */
export function minPhase(freqs: number[], magnitudes: number[]): number[] {
  const logAngular = freqs.map(freqHz => Math.log(2 * PI * freqHz)), logMag = magnitudes.map(mag => Math.log(mag)), count = logAngular.length;
  const segments: [number, number, number][] = [];
  for (let index = 0; index < count - 1; index++) segments.push([logAngular[index], logAngular[index + 1], clamp((logMag[index + 1] - logMag[index]) / (logAngular[index + 1] - logAngular[index]), -1.5, 1.5)]);
  const firstSlope = clamp(segments[0][2], -1, 1), lastSlope = clamp(segments[count - 2][2], -1, 1);
  segments.unshift([logAngular[0] - 14, logAngular[0], firstSlope]);
  segments.push([logAngular[count - 1], logAngular[count - 1] + 14, lastSlope]);
  const lncoth = (value: number) => { const tanhPart = Math.max(Math.tanh(Math.abs(value) / 2), 1e-300); return -Math.log(tanhPart); };
  const part = (from: number, to: number) => {
    const smaller = Math.min(Math.abs(from), Math.abs(to)), larger = Math.max(Math.abs(from), Math.abs(to));
    if (larger - smaller < 1e-14) return 0;
    let total = 0, prevX = smaller;
    const steps = 200;
    for (let step = 1; step <= steps; step++) {
      const nextX = smaller === 0 ? larger * Math.pow(step / steps, 3) : smaller + (larger - smaller) * step / steps;
      const midX = 0.5 * (prevX + nextX);
      total += lncoth(midX) * (nextX - prevX);
      prevX = nextX;
    }
    return total;
  };
  const integ = (from: number, to: number) => (from < 0 && to > 0 ? part(from, 0) + part(0, to) : part(from, to));
  return logAngular.map(center => { let phase = 0; for (const [from, to, slope] of segments) phase += slope === 0 ? 0 : slope * integ(from - center, to - center) / PI; return phase; });
}

export interface Cell { r: number; l: number; c: number }
/** Y = 1/R + 1/(jwL) + jwC */
const cellZ = (cell: Cell, omega: number): Cx => cinv([1 / cell.r, omega * cell.c - 1 / (omega * cell.l)]);
function netZ(baseZ: (omega: number) => Cx, factor: number, cells: Cell[], omega: number): Cx {
  let total = baseZ(omega);
  for (const cell of cells) { const cellImpedance = cellZ(cell, omega); total = cadd(total, [cellImpedance[0] * factor, cellImpedance[1] * factor]); }
  return total;
}
export interface Fit { cells: Cell[]; rmsDb: number; maxDb: number; phaseRmsDeg: number; minPhase: boolean }
/** a cell from (ln L, ln R, ln C) */
function cellsFrom(params: number[]): Cell[] {
  const cells: Cell[] = [];
  for (let index = 0; index < params.length; index += 3) cells.push({ l: Math.exp(clampv(params[index], -34, 7)), c: Math.exp(clampv(params[index + 2], -42, -6)), r: Math.exp(clampv(params[index + 1], -7, 21)) });
  return cells;
}
const cost = (residuals: number[]) => { let sum = 0; for (const value of residuals) sum += value * value; return sum; };

/** cmc_curve.rs solve: Gaussian elimination with partial pivoting (small systems) */
function solve(matrix: number[], rhs: number[], size: number): number[] | null {
  const solution = rhs.slice();
  for (let col = 0; col < size; col++) {
    // Iterator::max_by: the last of equal maxima
    let pivot = col;
    for (let row = col + 1; row < size; row++) if (Math.abs(matrix[row * size + col]) >= Math.abs(matrix[pivot * size + col])) pivot = row;
    if (Math.abs(matrix[pivot * size + col]) < 1e-300) return null;
    if (pivot !== col) {
      for (let k = 0; k < size; k++) { const tmp = matrix[col * size + k]; matrix[col * size + k] = matrix[pivot * size + k]; matrix[pivot * size + k] = tmp; }
      const tmp = solution[col]; solution[col] = solution[pivot]; solution[pivot] = tmp;
    }
    for (let row = col + 1; row < size; row++) {
      const factor = matrix[row * size + col] / matrix[col * size + col];
      for (let k = col; k < size; k++) matrix[row * size + k] -= factor * matrix[col * size + k];
      solution[row] -= factor * solution[col];
    }
  }
  for (let col = size - 1; col >= 0; col--) {
    let acc = solution[col];
    for (let k = col + 1; k < size; k++) acc -= matrix[col * size + k] * solution[k];
    solution[col] = acc / matrix[col * size + col];
    if (!Number.isFinite(solution[col])) return null;
  }
  return solution;
}

/** cmc_curve.rs lm: Levenberg-Marquardt on the log of every element; the cost at the end, p updated in place */
function lm(params: number[], residualFn: (candidateParams: number[]) => number[], maxIters: number): number {
  let damping = 1e-2;
  let resVector = residualFn(params), curCost = cost(resVector);
  for (let iteration = 0; iteration < maxIters; iteration++) {
    const nParams = params.length, nResid = resVector.length, jacobian = new Array<number>(nResid * nParams).fill(0);
    for (let col = 0; col < nParams; col++) {
      const step = 1e-6, probe = params.slice();
      probe[col] += step;
      const probeRes = residualFn(probe);
      for (let row = 0; row < nResid; row++) jacobian[row * nParams + col] = (probeRes[row] - resVector[row]) / step;
    }
    const normal = new Array<number>(nParams * nParams).fill(0), gradient = new Array<number>(nParams).fill(0);
    for (let row = 0; row < nResid; row++) for (let col = 0; col < nParams; col++) {
      gradient[col] -= jacobian[row * nParams + col] * resVector[row];
      for (let col2 = 0; col2 < nParams; col2++) normal[col * nParams + col2] += jacobian[row * nParams + col] * jacobian[row * nParams + col2];
    }
    let improved = false;
    for (let attempt = 0; attempt < 14; attempt++) {
      const damped = normal.slice();
      for (let col = 0; col < nParams; col++) damped[col * nParams + col] += damping * Math.max(normal[col * nParams + col], 1e-12);
      const delta = solve(damped, gradient, nParams);
      if (!delta) { damping *= 10; continue; }
      const probe = params.map((value, index) => value + clamp(delta[index], -2, 2));
      const probeRes = residualFn(probe), probeCost = cost(probeRes);
      if (probeCost < curCost) {
        const gain = curCost - probeCost;
        for (let index = 0; index < nParams; index++) params[index] = probe[index];
        resVector = probeRes; curCost = probeCost;
        damping = Math.max(damping * 0.3, 1e-9);
        improved = true;
        if (gain < 1e-10 * (1 + curCost)) return curCost;
        break;
      }
      damping *= 10;
    }
    if (!improved) break;
  }
  return curCost;
}
const wrap = (delta: number) => { while (delta > PI) delta -= 2 * PI; while (delta < -PI) delta += 2 * PI; return delta; };
const tzOf = (curve: Curve) => curve.f.map((_, index) => (Number.isFinite(curve.r[index]) && Number.isFinite(curve.x[index]) ? Math.hypot(curve.r[index], curve.x[index]) : curve.z[index]));

/** u64 xorshift of the polish (seed 0x9E3779B97F4A7C15): values in [-0.5, 0.5) */
function xorshift() {
  const mask = (1n << 64n) - 1n;
  let state = 0x9E3779B97F4A7C15n;
  return () => {
    state ^= (state << 13n) & mask;
    state ^= state >> 7n;
    state ^= (state << 17n) & mask;
    return Number(state >> 11n) / 2 ** 53 - 0.5;
  };
}

/** cmc_curve.rs fit_cells: factor * Foster(cells) in series with base fitted to the target, a cell at a time, then shaken */
function fitCells(target: Curve, targetPhase: number[], baseZ: (omega: number) => Cx, factor: number, beta: number, maxCells: number, observed: Curve, observedPhase: number[]): Fit {
  const omega = target.f.map(freqHz => 2 * PI * freqHz), targetMag = tzOf(target), count = omega.length;
  const logTargetMag = targetMag.map(value => Math.log(value));
  const residual = (params: number[]) => {
    const cells = cellsFrom(params), values: number[] = [];
    for (let index = 0; index < count; index++) {
      const impedance = netZ(baseZ, factor, cells, omega[index]);
      values.push(Math.log(cabs(impedance)) - logTargetMag[index]);
      values.push(beta * wrap(carg(impedance) - targetPhase[index]));
    }
    return values;
  };
  const dbRms = (residuals: number[]) => { let sum = 0; for (let index = 0; index < count; index++) { const dev = 8.685889638 * residuals[2 * index]; sum += dev * dev; } return Math.sqrt(sum / count); };
  let params: number[] = [], bestCost = Infinity;
  for (let cellIndex = 0; cellIndex < maxCells; cellIndex++) {
    let spots: number[];
    if (cellIndex === 0) {
      let indices: number[] = [];
      for (let index = 1; index < count - 1; index++) if (targetMag[index] >= targetMag[index - 1] && targetMag[index] >= targetMag[index + 1]) indices.push(index);
      indices = stableSort(indices, (left, right) => targetMag[right] - targetMag[left]);
      indices = indices.slice(0, 3);
      if (!indices.length) { let peakIndex = 0; for (let index = 1; index < count; index++) if (targetMag[index] >= targetMag[peakIndex]) peakIndex = index; indices.push(peakIndex); }
      spots = indices;
    } else {
      const residuals = residual(params);
      let indices = Array.from({ length: count }, (_, index) => index);
      indices = stableSort(indices, (left, right) => Math.abs(residuals[2 * right]) - Math.abs(residuals[2 * left]));
      spots = indices.slice(0, 5);
    }
    spots = spots.filter((value, index) => index === 0 || value !== spots[index - 1]);
    let best: [number[], number] | null = null;
    for (const spot of spots) {
      for (const [lScale, rScale] of [[1, 1], [0.3, 1], [1, 0.4]]) {
        const initL = cellIndex === 0 ? Math.max(targetMag[0] / omega[0], 1e-12) * lScale : Math.max(0.5 * targetMag[spot] / omega[spot], 1e-12) * lScale;
        const initR = Math.max(targetMag[spot] * rScale, 1);
        const initC = Math.max(1 / (omega[spot] * omega[spot] * initL), 1e-18);
        const candidate = [...params, Math.log(initL), Math.log(initR), Math.log(initC)];
        const candidateCost = lm(candidate, residual, 40);
        if (best === null || candidateCost < best[1]) best = [candidate, candidateCost];
      }
    }
    const candidate = best![0];
    const candidateCost = lm(candidate, residual, 150);
    if (candidateCost < bestCost * 0.97 || cellIndex === 0) { bestCost = candidateCost; params = candidate; } else break;
    if (dbRms(residual(params)) < 0.6) break;
  }
  const shake = xorshift();
  let currentCost = lm(params.slice(), residual, 1);
  for (let shakeIndex = 0; shakeIndex < 24; shakeIndex++) {
    const amplitude = shakeIndex < 12 ? 0.35 : 0.9;
    const perturbed = params.map(value => value + amplitude * shake() * 2);
    const perturbedCost = lm(perturbed, residual, 80);
    if (perturbedCost < currentCost * 0.98) { currentCost = perturbedCost; params = perturbed; }
  }
  const cells = cellsFrom(params);
  const db: number[] = [], ph: number[] = [];
  for (let index = 0; index < observed.f.length; index++) {
    const impedance = netZ(baseZ, factor, cells, 2 * PI * observed.f[index]);
    const observedMag = Number.isFinite(observed.r[index]) && Number.isFinite(observed.x[index]) ? Math.hypot(observed.r[index], observed.x[index]) : observed.z[index];
    db.push(8.685889638 * (Math.log(cabs(impedance)) - Math.log(observedMag)));
    ph.push(wrap(carg(impedance) - observedPhase[index]) * 180 / PI);
  }
  return { cells, rmsDb: Math.sqrt(db.reduce((acc, value) => acc + value * value, 0) / db.length), maxDb: db.reduce((acc, value) => Math.max(acc, Math.abs(value)), 0), phaseRmsDeg: Math.sqrt(ph.reduce((acc, value) => acc + value * value, 0) / ph.length), minPhase: false };
}
/** slice::sort_by (stable) */
function stableSort(items: number[], compare: (left: number, right: number) => number) { return items.map((value, index) => [value, index]).sort((left, right) => compare(left[0], right[0]) || left[1] - right[1]).map(pair => pair[0]); }

/** Impedance of one winding in differential mode: Rdc + Zo + 2 Zd */
function dmZ(rdc: number, seriesCells: Cell[], diffCells: Cell[], omega: number): Cx {
  let total: Cx = [rdc, 0];
  for (const cell of seriesCells) total = cadd(total, cellZ(cell, omega));
  for (const cell of diffCells) { const cellImpedance = cellZ(cell, omega); total = cadd(total, [2 * cellImpedance[0], 2 * cellImpedance[1]]); }
  return total;
}
function dmStats(observed: Curve, observedPhase: number[], rdc: number, seriesCells: Cell[], diffCells: Cell[]): [number, number, number] {
  const db: number[] = [], ph: number[] = [];
  for (let index = 0; index < observed.f.length; index++) {
    const impedance = dmZ(rdc, seriesCells, diffCells, 2 * PI * observed.f[index]);
    const observedMag = Number.isFinite(observed.r[index]) && Number.isFinite(observed.x[index]) ? Math.hypot(observed.r[index], observed.x[index]) : observed.z[index];
    db.push(8.685889638 * (Math.log(cabs(impedance)) - Math.log(observedMag)));
    ph.push(wrap(carg(impedance) - observedPhase[index]) * 180 / PI);
  }
  const count = db.length;
  return [Math.sqrt(db.reduce((acc, value) => acc + value * value, 0) / count), db.reduce((acc, value) => Math.max(acc, Math.abs(value)), 0), Math.sqrt(ph.reduce((acc, value) => acc + value * value, 0) / count)];
}
/** cmc_curve.rs joint_polish: Zo and Zd refitted together to the whole differential target */
function jointPolish(target: Curve, targetPhase: number[], beta: number, rdc: number, seriesCells: Cell[], diffCells: Cell[]): [Cell[], Cell[]] | null {
  const nSeries = seriesCells.length, omega = target.f.map(freqHz => 2 * PI * freqHz), targetMag = tzOf(target);
  const baseline = omega.map(w => cabs(dmZ(rdc, seriesCells, [], w)));
  const unpack = (params: number[]): [Cell[], Cell[]] => {
    const series: Cell[] = [];
    for (let index = 0; index < 2 * nSeries; index += 2) series.push({ l: Math.exp(clampv(params[index], -34, 7)), r: Math.exp(clampv(params[index + 1], -7, 21)), c: 1e-19 });
    return [series, cellsFrom(params.slice(2 * nSeries))];
  };
  const residual = (params: number[]) => {
    const [series, diff] = unpack(params), values: number[] = [];
    for (let index = 0; index < omega.length; index++) {
      values.push(4 * Math.max(Math.log(cabs(dmZ(rdc, series, [], omega[index])) / baseline[index]), 0));
      const impedance = dmZ(rdc, series, diff, omega[index]);
      values.push(Math.log(cabs(impedance)) - Math.log(targetMag[index]));
      values.push(beta * wrap(carg(impedance) - targetPhase[index]));
    }
    return values;
  };
  const params: number[] = [...seriesCells.flatMap(cell => [Math.log(cell.l), Math.log(cell.r)]), ...diffCells.flatMap(cell => [Math.log(cell.l), Math.log(cell.r), Math.log(cell.c)])];
  const costBefore = cost(residual(params)), costAfter = lm(params, residual, 250);
  if (!(costAfter < 0.97 * costBefore)) return null;
  const [series, diff] = unpack(params);
  if (omega.some((value, index) => cabs(dmZ(rdc, series, [], value)) > 1.05 * baseline[index])) return null;
  return [series, diff];
}
/** cmc_curve.rs densify: the table on a denser grid (at least per_decade points per decade, the entered points kept) */
function densify(curve: Curve, perDecade: number): Curve {
  const firstFreq = curve.f[0], lastFreq = curve.f[curve.f.length - 1];
  const steps = Math.max(Math.ceil(Math.log10(lastFreq / firstFreq) * perDecade), 1);
  const freqs = curve.f.slice();
  for (let step = 0; step <= steps; step++) { const freq = firstFreq * Math.pow(lastFreq / firstFreq, step / steps); if (!curve.f.some(value => Math.abs(value / freq - 1) < 0.02)) freqs.push(freq); }
  freqs.sort((left, right) => left - right);
  const withPhase = hasPhase(curve), phases = withPhase ? curve.r.map((real, index) => Math.atan2(curve.x[index], real)) : [];
  const interpolate = (values: number[], freq: number, useLog: boolean) => {
    let index = 0; while (index < curve.f.length && curve.f[index] < freq) index++;
    index = clamp(index, 1, curve.f.length - 1);
    const lowerFreq = curve.f[index - 1], upperFreq = curve.f[index], frac = clamp(Math.log(freq / lowerFreq) / Math.log(upperFreq / lowerFreq), 0, 1);
    return useLog ? Math.exp(Math.log(values[index - 1]) * (1 - frac) + Math.log(values[index]) * frac) : values[index - 1] * (1 - frac) + values[index] * frac;
  };
  const z: number[] = [], r: number[] = [], x: number[] = [];
  for (const freq of freqs) {
    const mag = interpolate(curve.z, freq, true);
    z.push(mag);
    if (withPhase) { const angle = interpolate(phases, freq, false); r.push(mag * Math.cos(angle)); x.push(mag * Math.sin(angle)); } else { r.push(NaN); x.push(NaN); }
  }
  return { f: freqs, z, r, x };
}

/** cmc_curve.rs LiCurve: inductance against DC current, the knee law of the core */
export class LiCurve {
  constructor(public l0: number, public ls: number, public i0: number, public n: number, public rmsPct = 0) {}
  lOf(current: number) { const ratio = Math.abs(current / this.i0); return this.ls + (this.l0 - this.ls) * Math.pow(1 + Math.pow(ratio, this.n), -(this.n + 1) / this.n); }
  /** flux linkage of a current i and the incremental inductance */
  lambda(current: number): [number, number] {
    const ratio = current / this.i0, norm = 1 + Math.pow(Math.abs(ratio), this.n);
    const normRoot = Math.pow(norm, 1 / this.n), normSlope = Math.pow(norm, -(this.n + 1) / this.n);
    return [this.ls * current + (this.l0 - this.ls) * this.i0 * ratio / normRoot, this.ls + (this.l0 - this.ls) * normSlope];
  }
  clone() { return new LiCurve(this.l0, this.ls, this.i0, this.n, this.rmsPct); }
}
/** the curve as the common-mode branch sees it (both windings' current: the current scale doubles) */
const perBranch = (curve: LiCurve) => new LiCurve(curve.l0, curve.ls, 2 * curve.i0, curve.n, curve.rmsPct);
export function fitLi(rows: unknown): LiCurve | string {
  if (!Array.isArray(rows)) return 'lidc must be a list of rows [current A, inductance H]';
  if (rows.length < 4) return `lidc has ${rows.length} points. At least 4 are needed`;
  const points: [number, number][] = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex];
    if (!Array.isArray(row) || row.length !== 2) return `lidc row ${rowIndex + 1}: expected [current, inductance]`;
    const current = cnum(row[0]), inductance = cnum(row[1]);
    if (current === undefined || inductance === undefined) return `lidc row ${rowIndex + 1} holds something that is not a number`;
    if (!(Number.isFinite(current) && current >= 0) || !(Number.isFinite(inductance) && inductance > 0)) return `lidc row ${rowIndex + 1}: current must be >= 0 and inductance above 0`;
    if (points.length && current <= points[points.length - 1][0]) return `lidc row ${rowIndex + 1}: current ${current} A does not rise above the row before`;
    points.push([current, inductance]);
  }
  const l0 = points[0][1], minL = points.reduce((acc, point) => Math.min(acc, point[1]), Infinity), maxI = points[points.length - 1][0];
  const rmsError = (curve: LiCurve) => Math.sqrt(points.reduce((acc, [current, inductance]) => acc + Math.pow(Math.log(curve.lOf(current) / inductance), 2), 0) / points.length);
  let bestCurve = new LiCurve(l0, minL * 0.5, maxI / 2, 4), bestError = Infinity;
  for (const exponent of [1.5, 2, 3, 4, 6, 8, 12]) {
    for (let index = 0; index < 60; index++) {
      const i0Start = Math.max(Math.max(points[0][0], maxI * 1e-3), 1e-6);
      const i0 = i0Start * Math.pow(maxI * 20 / i0Start, index / 59);
      for (const lsFactor of [0.02, 0.05, 0.1, 0.2, 0.35, 0.5, 0.7, 0.9]) {
        const candidate = new LiCurve(l0, Math.min(l0 * lsFactor, minL * 0.999), i0, exponent), error = rmsError(candidate);
        if (error < bestError) { bestError = error; bestCurve = candidate; }
      }
    }
  }
  let stepSize = 0.2;
  for (let round = 0; round < 80; round++) {
    let moved = false;
    for (let paramIndex = 0; paramIndex < 3; paramIndex++) for (const direction of [1, -1]) {
      const candidate = bestCurve.clone();
      if (paramIndex === 0) candidate.i0 *= Math.exp(direction * stepSize);
      else if (paramIndex === 1) candidate.n = clamp(candidate.n * Math.exp(direction * stepSize), 1, 20);
      else candidate.ls = Math.max(Math.min(candidate.ls * Math.exp(direction * stepSize), minL * 0.999), l0 * 1e-3);
      const error = rmsError(candidate);
      if (error < bestError) { bestError = error; bestCurve = candidate; moved = true; }
    }
    if (!moved) { stepSize *= 0.6; if (stepSize < 1e-4) break; }
  }
  bestCurve.rmsPct = 100 * Math.sqrt(points.reduce((acc, [current, inductance]) => acc + Math.pow((bestCurve.lOf(current) - inductance) / inductance, 2), 0) / points.length);
  return bestCurve;
}

export interface CmcModel { rdc: number; zo: Cell[]; llk: number; zm: Cell[]; zd: Cell[]; li: LiCurve | null; cmFit: Fit; dmFit: Fit | null }
/** cmc_curve.rs model_of: everything fitted from the part's parameters (a text: the refusal) */
export function modelOf(part: BscPart): CmcModel | string {
  const rdc = Math.max(num(part, 'dcr', 0.05), 1e-6);
  const cmCurve = parseCurve(part.p?.zcm, 'zcm');
  if (typeof cmCurve === 'string') return cmCurve;
  let dmCurve: Curve | null = null;
  const zdmValue = part.p?.zdm;
  if (Array.isArray(zdmValue) && zdmValue.length) { const parsed = parseCurve(zdmValue, 'zdm'); if (typeof parsed === 'string') return parsed; dmCurve = parsed; }
  let seriesCells: Cell[] = [], leakage = 0, dmFit: Fit | null = null, diffCells: Cell[] = [];
  if (dmCurve) {
    const half: Curve = { f: dmCurve.f.slice(), z: dmCurve.z.map(value => value / 2), r: dmCurve.r.map(value => value / 2), x: dmCurve.x.map(value => value / 2) };
    const clipped: Curve = { f: half.f.slice(), z: half.z.slice(), r: half.r.slice(), x: half.x.slice() };
    for (let index = 0; index < clipped.f.length; index++) {
      const freq = clipped.f[index];
      if (freq < cmCurve.f[0] || freq > cmCurve.f[cmCurve.f.length - 1]) continue;
      let cursor = 0; while (cursor < cmCurve.f.length && cmCurve.f[cursor] < freq) cursor++;
      cursor = clamp(cursor, 1, cmCurve.f.length - 1);
      const frac = clamp(Math.log(freq / cmCurve.f[cursor - 1]) / Math.log(cmCurve.f[cursor] / cmCurve.f[cursor - 1]), 0, 1);
      const commonMag = Math.exp(Math.log(cmCurve.z[cursor - 1]) * (1 - frac) + Math.log(cmCurve.z[cursor]) * frac), limit = 0.8 * commonMag;
      if (clipped.z[index] > limit) {
        const scale = limit / clipped.z[index];
        clipped.z[index] = limit;
        if (Number.isFinite(clipped.r[index]) && Number.isFinite(clipped.x[index])) { clipped.r[index] *= scale; clipped.x[index] *= scale; }
      }
    }
    const wasClipped = clipped.z.some((value, index) => value !== half.z[index]);
    const dense = densify(clipped, 8);
    const phases = hasPhase(dense) ? dense.r.map((real, index) => Math.atan2(dense.x[index], real)) : minPhase(dense.f, dense.z);
    const observedPhase = hasPhase(half) ? half.r.map((real, index) => Math.atan2(half.x[index], real)) : minPhase(half.f, half.z);
    const beta = hasPhase(half) ? 1 : 0.3;
    let fit = fitCells(dense, phases, () => [rdc, 0], 1, beta, 3, half, observedPhase);
    fit.minPhase = !hasPhase(half);
    seriesCells = fit.cells.slice();
    if (wasClipped) {
      const full = densify(half, 8);
      const fullPhase = hasPhase(full) ? full.r.map((real, index) => Math.atan2(full.x[index], real)) : minPhase(full.f, full.z);
      const seriesSnapshot = seriesCells.slice();
      const baseSeries = (omega: number): Cx => { let total: Cx = [rdc, 0]; for (const cell of seriesSnapshot) total = cadd(total, cellZ(cell, omega)); return total; };
      const fd = fitCells(full, fullPhase, baseSeries, 2, beta, 3, half, observedPhase);
      fd.minPhase = !hasPhase(half);
      if (fd.rmsDb < fit.rmsDb) {
        diffCells = fd.cells.slice();
        fit = { ...fd, cells: fit.cells.slice() };
        const joint = jointPolish(full, fullPhase, beta, rdc, seriesCells, diffCells);
        if (joint) {
          const [series2, diff2] = joint, [rmsError, maxError, phaseRms] = dmStats(half, observedPhase, rdc, series2, diff2);
          if (rmsError < fit.rmsDb) { seriesCells = series2.slice(); diffCells = diff2; fit = { ...fit, cells: series2, rmsDb: rmsError, maxDb: maxError, phaseRmsDeg: phaseRms }; }
        }
      }
    }
    dmFit = fit;
  } else {
    const coupling = clamp(num(part, 'k', 0.995), 0, 1);
    leakage = (1 - coupling) / (1 + coupling) * cmCurve.z[0] / (2 * PI * cmCurve.f[0]);
  }
  const dense = densify(cmCurve, 8);
  const phases = hasPhase(dense) ? dense.r.map((real, index) => Math.atan2(dense.x[index], real)) : minPhase(dense.f, dense.z);
  const observedPhase = hasPhase(cmCurve) ? cmCurve.r.map((real, index) => Math.atan2(cmCurve.x[index], real)) : minPhase(cmCurve.f, cmCurve.z);
  const seriesSnapshot = seriesCells.slice();
  const base = (omega: number): Cx => { let total: Cx = [rdc, omega * leakage]; for (const cell of seriesSnapshot) total = cadd(total, cellZ(cell, omega)); return total; };
  const cmFit = fitCells(dense, phases, base, 2, hasPhase(cmCurve) ? 1 : 0.3, 4, cmCurve, observedPhase);
  cmFit.minPhase = !hasPhase(cmCurve);
  let li: LiCurve | null = null;
  const lidcValue = part.p?.lidc;
  if (Array.isArray(lidcValue) && lidcValue.length) { const parsedLi = fitLi(lidcValue); if (typeof parsedLi === 'string') return parsedLi; li = parsedLi; }
  return { rdc, zm: cmFit.cells.slice(), zd: diffCells, zo: seriesCells, llk: leakage, li, cmFit, dmFit };
}

// ---------------------------------------------------------------- device

/** node references: a net number (>= 0) or the device's internal node k as -(k + 1) */
type El =
  | { k: 'g'; a: number; b: number; g: number }
  | { k: 'c'; a: number; b: number; c: number; cap: Cap2 | null }
  | { k: 'l'; a: number; b: number; l: number; br: number; coil: Coil }
  | { k: 'nl'; a: number; b: number; br: number; curve: LiCurve; scale: number; st: State };

/** cmc_curve.rs CmcCurve: the fitted network (Chain, CellDev, NlCoil) with the two windings' ideal 1:1 onto M */
export class CmcCurve extends Dev {
  spec: ParamSpec = {};
  els: El[] = []; ie = [0, 0]; x = [0, 0]; vm = 0; vd = -1; hasZd = false; ok = true;
  setup() {
    const part = this.part;
    const model = modelOf(part);
    if (typeof model === 'string') {
      this.ok = false;
      this.loadDiags = [{ code: 'E_PARAM', message: `${part.id} ${model}.`, fix: `Fix the impedance table of ${part.id}.`, severity: 'error' }];
      this.nInternal = 0; this.nBranch = 0; return;
    }
    let internalCount = 0, branchCount = 0;
    const newNode = () => -(++internalCount);
    const elements: El[] = [];
    /** Chain::setup: rdc, llk, cells from node p to q, internal nodes between */
    const chain = (from: number, to: number, cells: Cell[], rdc: number | null, llk: number, li: LiCurve | null) => {
      const elementCount = (rdc !== null ? 1 : 0) + (llk > 0 ? 1 : 0) + cells.length;
      let node = from, progress = 0;
      const nextNode = () => (progress + 1 === elementCount ? to : newNode());
      if (rdc !== null) { const next = nextNode(); elements.push({ k: 'g', a: node, b: next, g: 1 / rdc }); node = next; progress++; }
      if (llk > 0) { const next = nextNode(); elements.push({ k: 'l', a: node, b: next, l: llk, br: branchCount++, coil: new Coil(0, 0, 0, llk) }); node = next; progress++; }
      cells.forEach((cell, cellIndex) => {
        const next = nextNode();
        elements.push({ k: 'g', a: node, b: next, g: 1 / cell.r });
        elements.push({ k: 'c', a: node, b: next, c: cell.c, cap: null });
        if (li && cellIndex === 0) elements.push({ k: 'nl', a: node, b: next, br: branchCount++, curve: li, scale: cell.l / li.l0, st: new State() });
        else elements.push({ k: 'l', a: node, b: next, l: cell.l, br: branchCount++, coil: new Coil(0, 0, 0, cell.l) });
        node = next; progress++;
      });
    };
    this.vm = newNode();
    chain(this.vm, 0, model.zm, null, 0, model.li ? perBranch(model.li) : null);
    this.hasZd = model.zd.length > 0;
    if (this.hasZd) { this.vd = newNode(); chain(this.vd, 0, model.zd, null, 0, null); }
    for (let channel = 0; channel < 2; channel++) {
      this.x[channel] = newNode();
      chain(this.n[2 * channel], this.x[channel], model.zo, model.rdc, model.llk, null);
      this.ie[channel] = branchCount++;
    }
    this.els = elements; this.nInternal = internalCount; this.nBranch = branchCount;
    const nonlinear = !!model.li;
    this.nl = nonlinear; this.iter = nonlinear; this.rust = nonlinear;
  }
  nd(ref: number) { return ref < 0 ? this.internal[-ref - 1] : ref; }
  brx(offset: number) { return this.br + offset; }
  prep() {
    for (const element of this.els) {
      if (element.k === 'c' && !element.cap) element.cap = new Cap2(this.nd(element.a), this.nd(element.b));
      if (element.k === 'l') { element.coil.a = this.nd(element.a); element.coil.b = this.nd(element.b); element.coil.br = this.brx(element.br); }
    }
  }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    this.prep();
    for (const element of this.els) {
      if (element.k === 'g') stG(ctx, this.nd(element.a), this.nd(element.b), element.g);
      else if (element.k === 'c') element.cap!.stampA(ctx, element.c);
      else if (element.k === 'l') element.coil.stampA(ctx);
      else {
        const branchRow = this.brx(element.br), rowA = row(this.nd(element.a)), rowB = row(this.nd(element.b));
        at(ctx, rowA, branchRow, 1); at(ctx, rowB, branchRow, -1); at(ctx, branchRow, rowA, 1); at(ctx, branchRow, rowB, -1);
      }
    }
    const vm = row(this.nd(this.vm)), vd = this.hasZd ? row(this.nd(this.vd)) : -1;
    for (let channel = 0; channel < 2; channel++) {
      const branchRow = this.brx(this.ie[channel]), xRow = row(this.nd(this.x[channel])), bRow = row(this.n[2 * channel + 1]);
      at(ctx, xRow, branchRow, 1); at(ctx, bRow, branchRow, -1); at(ctx, branchRow, xRow, 1); at(ctx, branchRow, bRow, -1);
      at(ctx, branchRow, vm, -1); at(ctx, vm, branchRow, -1);
      if (this.hasZd) { const sign = channel === 0 ? 1 : -1; at(ctx, branchRow, vd, -sign); at(ctx, vd, branchRow, -sign); }
    }
  }
  stampZ(ctx: Ctx) {
    if (!this.ok) return;
    this.prep();
    for (const element of this.els) {
      if (element.k === 'c') element.cap!.stampZ(ctx, element.c);
      else if (element.k === 'l') element.coil.stampZ(ctx);
    }
  }
  /** NlCoil::load: the saturating cell inductor at the iterate */
  stampNL(ctx: Ctx) {
    if (!this.ok) return;
    for (const element of this.els) {
      if (element.k !== 'nl') continue;
      const branchRow = this.brx(element.br), current = ctx.x[branchRow];
      let [flux, incL] = element.curve.lambda(current);
      flux *= element.scale; incL *= element.scale;
      const g0 = ag0(ctx), offset = g0 * flux + element.st.hist(ctx);
      at(ctx, branchRow, branchRow, -(1e-6 + g0 * incL));
      ctx.z[branchRow] += offset - g0 * incL * current;
    }
  }
  accept(ctx: Ctx) {
    if (!this.ok) return;
    this.prep();
    for (const element of this.els) {
      if (element.k === 'c') element.cap!.accept(ctx, element.c);
      else if (element.k === 'l') element.coil.accept(ctx);
      else if (element.k === 'nl') element.st.accept(ctx, element.scale * element.curve.lambda(ctx.x[this.brx(element.br)])[0]);
    }
    const current1 = ctx.x[this.brx(this.ie[0])], current2 = ctx.x[this.brx(this.ie[1])];
    this.pinI = [current1, -current1, current2, -current2];
  }
  lte(ctx: Ctx, rec: LteRec) {
    if (!this.ok) return;
    this.prep();
    for (const element of this.els) {
      if (element.k === 'c') element.cap!.rec(ctx, rec, element.c);
      else if (element.k === 'l') element.coil.rec(ctx, rec);
      else if (element.k === 'nl') element.st.rec(ctx, rec, element.scale * element.curve.lambda(ctx.x[this.brx(element.br)])[0]);
    }
  }
  extra() { if (!this.ok) return null; const [current1, , current2] = this.pinI; return { i_cm: 0.5 * (current1 + current2), i_dm: 0.5 * (current1 - current2) }; }
  save() { return this.ok ? this.els.map(element => (element.k === 'c' ? [element.cap?.s.v ?? 0, element.cap?.s.i ?? 0, element.cap?.s.q2 ?? 0] : element.k === 'l' ? element.coil.save() : element.k === 'nl' ? element.st.save() : [])) : null; }
  restore(saved: any) {
    if (!this.ok || !Array.isArray(saved) || saved.length !== this.els.length) return;
    this.prep();
    this.els.forEach((element, index) => {
      const entry = saved[index];
      if (element.k === 'c' && element.cap && entry.length === 3) { element.cap.s.v = entry[0]; element.cap.s.i = entry[1]; element.cap.s.q2 = entry[2]; }
      else if (element.k === 'l' && entry.length === 3) element.coil.restore(entry);
      else if (element.k === 'nl' && entry.length === 3) element.st.restore(entry);
    });
  }
}
void nv;
