// Buck and boost power stage: duty, inductance, output capacitance with the ESR term, peak inductor current and the
// CCM / DCM boundary. Equations of TI SLVA477 (Basic Calculation of a Buck Converter's Power Stage) and SLVA372 (Basic
// Calculation of a Boost Converter's Power Stage):
//   buck   D = Vout / (eta Vin), dIL = (Vin - Vout) D / (fs L), L = Vout (Vin - Vout) / (dIL fs Vin),
//          Cout >= dIL / (8 fs dVout), dVout(ESR) = ESR dIL, Isw(max) = Iout + dIL / 2
//   boost  D = 1 - eta Vin / Vout, dIL = Vin D / (fs L), Iin = Iout / (1 - D), Cout >= Iout D / (fs dVout),
//          dVout(ESR) = ESR Ipeak
// Capacitor ripple and ESR ripple are added (the capacitor current's peak is at the same moment as the ESR step for
// the buck, the usual worst-case sum of both documents).
import { register, type AdvLink, type AdvState, type CalcDef, type CalcOpen, type CalcState, type Solved, type Visual, type CalcContext } from '../types';
import { tr, trf } from '@/i18n/tr';
import type { Op } from '../../editor/docops';
import { normalizeBuckValues, normalizeBuckCallValues, normalizeAdvancedBuckState } from '../adv/buck/keys';
export { normalizeBuckValues, normalizeAdvancedBuckState } from '../adv/buck/keys';

type Pt = [number, number];
const E12 = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
/** 返回覆盖常用数量级的 E12 标称值。 */
function standardE12Values(value: number): number[] {
  const values: number[] = [];
  const lowestExponent = Math.floor(Math.log10(value)) - 1;
  for (let exponent = lowestExponent; exponent <= lowestExponent + 3; exponent++) {
    for (const coefficient of E12) values.push(+(coefficient * 10 ** exponent).toPrecision(3));
  }
  return values;
}
/** the next E6 inductor value at or above x (3 % slack): power inductors come mostly in E6 steps (1, 1.5, 2.2, 3.3, 4.7,
 *  6.8), so an E12 value may not exist, and rounding down puts the ripple above the target */
const E6 = [1.0, 1.5, 2.2, 3.3, 4.7, 6.8];
export function nearestStandardInductance(inductance: number): number {
  if (!(inductance > 0) || !isFinite(inductance)) return inductance;
  const decade = Math.floor(Math.log10(inductance));
  let best = Infinity;
  for (const exponent of [decade - 1, decade, decade + 1]) {
    for (const coefficient of E6) {
      const candidate = +(coefficient * 10 ** exponent).toPrecision(3);
      // 允许 3% 下限裕量，避免 E6 标称值因舍入而低于目标纹波要求。
      if (candidate >= inductance * 0.97 && candidate < best) best = candidate;
    }
  }
  return best;
}

/** @deprecated 使用 nearestStandardInductance。 */
export const indStd = nearestStandardInductance;
const smallestStandardCapacitanceAtLeast = (capacitance: number) =>
  !(capacitance > 0) || !isFinite(capacitance)
    ? capacitance
    : standardE12Values(capacitance).find(candidate => candidate >= capacitance * (1 - 1e-9)) ?? capacitance;
const PREFIX: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u'], [1e-9, 'n'], [1e-12, 'p']];
function formatEngineeringValue(value: number, unit = ''): string {
  if (!isFinite(value)) return '-';
  if (value === 0) return `0 ${unit}`;
  const magnitude = Math.abs(value);
  const [scale, prefix] = PREFIX.find(([threshold]) => magnitude >= threshold * 0.9995) ?? PREFIX[PREFIX.length - 1];
  return `${+(value / scale).toPrecision(3)} ${prefix}${unit}`;
}

/** Buck/Boost 在指定输入、输出和效率下的占空比；二极管压降按输出侧整流损耗处理。 */
export function calculateDutyCycle(
  boostConverter: boolean,
  inputVoltage: number,
  outputVoltage: number,
  efficiency = 1,
  diodeForwardVoltage = 0,
): number {
  return boostConverter
    ? 1 - efficiency * inputVoltage / (outputVoltage + diodeForwardVoltage)
    : (outputVoltage + diodeForwardVoltage) / (efficiency * inputVoltage + diodeForwardVoltage);
}

export interface PowerStageOperatingPoint {
  dutyCycle: number;
  averageInductorCurrent: number;
  rippleCurrent: number;
  peakInductorCurrent: number;
  minimumInductorCurrent: number;
  criticalLoadCurrent: number;
}

/** 计算电感电流的平均值、纹波、峰值、谷值和 CCM/DCM 临界负载电流。 */
export function calculatePowerStage(
  boostConverter: boolean,
  inputVoltage: number,
  outputVoltage: number,
  outputCurrent: number,
  switchingFrequency: number,
  efficiency: number,
  inductance: number,
  diodeForwardVoltage = 0,
): PowerStageOperatingPoint {
  const dutyCycle = calculateDutyCycle(boostConverter, inputVoltage, outputVoltage, efficiency, diodeForwardVoltage);
  const averageInductorCurrent = boostConverter ? outputCurrent / (1 - dutyCycle) : outputCurrent;
  const rippleCurrent = boostConverter
    ? inputVoltage * dutyCycle / (switchingFrequency * inductance)
    : (inputVoltage - outputVoltage) * dutyCycle / (switchingFrequency * inductance);
  const peakInductorCurrent = averageInductorCurrent + rippleCurrent / 2;
  const minimumInductorCurrent = averageInductorCurrent - rippleCurrent / 2;
  const criticalLoadCurrent = boostConverter
    ? (1 - dutyCycle) * rippleCurrent / 2
    : rippleCurrent / 2;
  return { dutyCycle, averageInductorCurrent, rippleCurrent, peakInductorCurrent, minimumInductorCurrent, criticalLoadCurrent };
}

/** @deprecated 使用 calculateDutyCycle。 */
export const dutyOf = calculateDutyCycle;
/** 旧测试/高级视图使用的工作点结构；新代码请使用 calculatePowerStage。 */
export function stage(
  boostConverter: boolean,
  inputVoltage: number,
  outputVoltage: number,
  outputCurrent: number,
  switchingFrequency: number,
  efficiency: number,
  inductance: number,
  diodeForwardVoltage = 0,
): PowerStageOperatingPoint & { d: number; iavg: number; dil: number; ipk: number; imin: number; icrit: number } {
  const point = calculatePowerStage(boostConverter, inputVoltage, outputVoltage, outputCurrent, switchingFrequency, efficiency, inductance, diodeForwardVoltage);
  return {
    ...point,
    d: point.dutyCycle, iavg: point.averageInductorCurrent, dil: point.rippleCurrent,
    ipk: point.peakInductorCurrent, imin: point.minimumInductorCurrent, icrit: point.criticalLoadCurrent,
  };
}

/** 按目标电感纹波电流计算所需电感量（H）。 */
export function calculateRequiredInductance(
  boostConverter: boolean,
  inputVoltage: number,
  outputVoltage: number,
  switchingFrequency: number,
  rippleCurrent: number,
  efficiency = 1,
  diodeForwardVoltage = 0,
): number {
  const onVoltage = boostConverter ? inputVoltage : inputVoltage - outputVoltage;
  return onVoltage * calculateDutyCycle(boostConverter, inputVoltage, outputVoltage, efficiency, diodeForwardVoltage)
    / (switchingFrequency * rippleCurrent);
}

/** @deprecated 使用 calculateRequiredInductance。 */
export const inductorFor = calculateRequiredInductance;

/** 满足允许纹波（含 ESR 项）的最小输出电容；ESR 单独超限时返回 Infinity。 */
export function calculateMinimumOutputCapacitance(
  boostConverter: boolean,
  outputCurrent: number,
  dutyCycle: number,
  switchingFrequency: number,
  rippleCurrent: number,
  peakInductorCurrent: number,
  allowedRippleVoltage: number,
  capacitorEsr: number,
): number {
  const capacitorRippleBudget = allowedRippleVoltage - capacitorEsr * (boostConverter ? peakInductorCurrent : rippleCurrent);
  if (capacitorRippleBudget <= 0) return Infinity;
  return boostConverter
    ? outputCurrent * dutyCycle / (switchingFrequency * capacitorRippleBudget)
    : rippleCurrent / (8 * switchingFrequency * capacitorRippleBudget);
}

/** @deprecated 使用 calculateMinimumOutputCapacitance。 */
export const capacitorFor = calculateMinimumOutputCapacitance;

/** 数据手册最坏情况纹波：电容充放电项与 ESR 项之和（TI SLVA477 / SLVA372）。 */
export function calculateWorstCaseRippleVoltage(
  boostConverter: boolean,
  outputCurrent: number,
  dutyCycle: number,
  switchingFrequency: number,
  rippleCurrent: number,
  peakInductorCurrent: number,
  capacitance: number,
  capacitorEsr: number,
): number {
  return boostConverter
    ? outputCurrent * dutyCycle / (switchingFrequency * capacitance) + capacitorEsr * peakInductorCurrent
    : rippleCurrent / (8 * switchingFrequency * capacitance) + capacitorEsr * rippleCurrent;
}

/** @deprecated 使用 calculateWorstCaseRippleVoltage。 */
export const rippleVoltage = calculateWorstCaseRippleVoltage;
/**
 * 实际电容电流波形的峰峰值纹波电压。
 *
 * 一个周期内电感电流只有上升、下降两段直线；电容电荷是时间的二次函数，ESR 项是一次函数。
 * 因此极值只可能出现在分段端点，或导数 iC/C + ESR·di/dt = 0 的零点。直接求这些候选点，
 * 既没有固定 4000 步采样的量化误差，也避免每次求解执行数千次循环。
 */
export function calculateWaveformRippleVoltage(
  boost: boolean,
  outputCurrent: number,
  dutyCycle: number,
  switchingFrequency: number,
  minimumInductorCurrent: number,
  peakInductorCurrent: number,
  capacitance: number,
  capacitorEsr: number,
): number {
  if (!(switchingFrequency > 0) || !(capacitance > 0) || !(dutyCycle > 0) || !(dutyCycle < 1)) return NaN;
  const period = 1 / switchingFrequency;
  const onDuration = dutyCycle * period;
  const offDuration = period - onDuration;
  // Boost 导通时输出电容单独向负载供电；关断时电感电流减去负载电流给电容充电。
  const onCurrentStart = (boost ? 0 : minimumInductorCurrent) - outputCurrent;
  const onCurrentEnd = (boost ? 0 : peakInductorCurrent) - outputCurrent;
  const offCurrentStart = peakInductorCurrent - outputCurrent;
  const offCurrentEnd = minimumInductorCurrent - outputCurrent;

  let capacitorCharge = 0;
  let minimumVoltage = Infinity;
  let maximumVoltage = -Infinity;
  const consider = (charge: number, current: number) => {
    const voltage = charge / capacitance + capacitorEsr * current;
    minimumVoltage = Math.min(minimumVoltage, voltage);
    maximumVoltage = Math.max(maximumVoltage, voltage);
  };
  const integrateSegment = (duration: number, currentStart: number, currentEnd: number) => {
    const slope = (currentEnd - currentStart) / duration;
    consider(capacitorCharge, currentStart);
    // 段内导数零点：i(t)/C + ESR·slope = 0。
    if (slope !== 0) {
      const currentAtExtremum = -capacitorEsr * capacitance * slope;
      const elapsed = (currentAtExtremum - currentStart) / slope;
      if (elapsed > 0 && elapsed < duration) {
        const chargeAtExtremum = capacitorCharge + currentStart * elapsed + 0.5 * slope * elapsed * elapsed;
        consider(chargeAtExtremum, currentAtExtremum);
      }
    }
    capacitorCharge += duration * (currentStart + currentEnd) / 2;
    consider(capacitorCharge, currentEnd);
  };
  integrateSegment(onDuration, onCurrentStart, onCurrentEnd);
  integrateSegment(offDuration, offCurrentStart, offCurrentEnd);
  return maximumVoltage - minimumVoltage;
}

/** @deprecated 保留给旧脚本的短名称；内部请使用 calculateWaveformRippleVoltage。 */
export const rippleWave = calculateWaveformRippleVoltage;

function solve(state: CalcState): Solved {
  const isBoostConverter = state.c.tab === 'boost';
  const inputVoltage = state.v.inputVoltage;
  const outputVoltage = state.v.outputVoltage;
  const outputCurrent = state.v.outputCurrent;
  const switchingFrequency = state.v.switchingFrequency;
  const efficiency = Math.min(Math.max(state.v.efficiencyPercent, 10), 100) / 100;
  const capacitorEsr = state.v.capacitorEsr;
  const allowedRipple = state.v.allowedRippleVoltage;
  const solvedValues: Record<string, number> = { ...state.v };
  const warnings: string[] = [];
  if (isBoostConverter ? outputVoltage <= inputVoltage : outputVoltage >= inputVoltage) {
    warnings.push(isBoostConverter ? 'A boost stage needs an output voltage above the input. Raise the output or lower the input.' : 'A buck stage needs an output voltage below the input. Lower the output or raise the input.');
    return { v: solvedValues, outputs: [], warnings, extra: { bad: true } };
  }
  const diodeForwardVoltage = state.c.rect === 'diode' ? state.v.diodeForwardVoltage : 0;
  const initialDutyCycle = calculateDutyCycle(isBoostConverter, inputVoltage, outputVoltage, efficiency, diodeForwardVoltage);
  if (initialDutyCycle >= 0.95) warnings.push(trf('Duty is {d} %, above 95 %. Controllers cannot make an off-time that short, and losses limit the step-up. Lower the step-up ratio or use two stages.', { d: +(initialDutyCycle * 100).toPrecision(3) }));
  const initialAverageInductorCurrent = isBoostConverter ? outputCurrent / (1 - initialDutyCycle) : outputCurrent;
  let inductance: number;
  if (state.solve === 'inductance') {
    inductance = calculateRequiredInductance(isBoostConverter, inputVoltage, outputVoltage, switchingFrequency, state.v.ripplePercent / 100 * initialAverageInductorCurrent, efficiency, diodeForwardVoltage);
    solvedValues.inductance = inductance;
  } else inductance = state.v.inductance;
  const standardInductance = nearestStandardInductance(inductance);
  const usedInductance = state.solve === 'inductance' ? standardInductance : inductance;
  const operatingPoint = calculatePowerStage(isBoostConverter, inputVoltage, outputVoltage, outputCurrent, switchingFrequency, efficiency, usedInductance, diodeForwardVoltage);
  solvedValues.ripplePercent = operatingPoint.rippleCurrent / operatingPoint.averageInductorCurrent * 100;
  const minimumCapacitance = calculateMinimumOutputCapacitance(isBoostConverter, outputCurrent, operatingPoint.dutyCycle, switchingFrequency, operatingPoint.rippleCurrent, operatingPoint.peakInductorCurrent, allowedRipple, capacitorEsr);
  const standardCapacitance = isFinite(minimumCapacitance) ? smallestStandardCapacitanceAtLeast(minimumCapacitance) : Infinity;
  const actualRipple = isFinite(standardCapacitance) ? calculateWaveformRippleVoltage(isBoostConverter, outputCurrent, operatingPoint.dutyCycle, switchingFrequency, operatingPoint.minimumInductorCurrent, operatingPoint.peakInductorCurrent, standardCapacitance, capacitorEsr) : NaN;
  const worstCaseRipple = isFinite(standardCapacitance) ? calculateWorstCaseRippleVoltage(isBoostConverter, outputCurrent, operatingPoint.dutyCycle, switchingFrequency, operatingPoint.rippleCurrent, operatingPoint.peakInductorCurrent, standardCapacitance, capacitorEsr) : NaN;
  // 轻载边界：二极管方案进入 DCM；强制 PWM 同步方案可保持 CCM，但电感电流会反向。
  const belowCriticalLoad = outputCurrent < operatingPoint.criticalLoadCurrent;
  const synchronousRectifier = state.c.rect !== 'diode';
  const discontinuousMode = belowCriticalLoad && !synchronousRectifier;
  if (!isFinite(minimumCapacitance)) warnings.push(trf('ESR ripple alone is {ripple}, over the {allowed} allowed. Use a capacitor with lower ESR or allow more ripple.', { ripple: formatEngineeringValue(capacitorEsr * (isBoostConverter ? operatingPoint.peakInductorCurrent : operatingPoint.rippleCurrent), 'V'), allowed: formatEngineeringValue(allowedRipple, 'V') }));
  if (discontinuousMode) warnings.push(trf('Load current {iout} is below the CCM boundary of {icrit}. The stage runs in discontinuous mode and the duty and ripple equations do not hold. Raise the inductance or the frequency.', { iout: formatEngineeringValue(outputCurrent, 'A'), icrit: formatEngineeringValue(operatingPoint.criticalLoadCurrent, 'A') }));
  else if (belowCriticalLoad) warnings.push(trf('Load current {iout} is below the CCM boundary of {icrit}. With a synchronous switch in forced PWM the inductor current goes negative to {imin} and the stage stays in CCM. The light-load loss stays high. Raise the inductance or the frequency, or use diode emulation.', { iout: formatEngineeringValue(outputCurrent, 'A'), icrit: formatEngineeringValue(operatingPoint.criticalLoadCurrent, 'A'), imin: formatEngineeringValue(operatingPoint.minimumInductorCurrent, 'A') }));
  else if (operatingPoint.rippleCurrent / operatingPoint.averageInductorCurrent > 1.2) warnings.push(trf('Ripple current is {p} % of the average current. The CCM boundary is at {b} % of the load, so light loads {what}. Raise the inductance.', { p: Math.round(operatingPoint.rippleCurrent / operatingPoint.averageInductorCurrent * 100), b: Math.round(operatingPoint.criticalLoadCurrent / outputCurrent * 100), what: synchronousRectifier ? tr('drive the inductor current negative') : tr('go discontinuous') }));
  else if (operatingPoint.rippleCurrent / operatingPoint.averageInductorCurrent < 0.1) warnings.push('Ripple current is under 10 %, which needs a large inductor. 20 to 40 % is usual.');
  if (efficiency < 1) warnings.push('The duty includes the efficiency set above, so it is a little above the ideal ratio.');
  const outputs: Solved['outputs'] = [
    { label: 'Duty cycle', value: operatingPoint.dutyCycle * 100, unit: '%', accent: true },
    { label: state.solve === 'inductance' ? 'Inductance, exact' : 'Inductance', value: inductance, unit: 'H' },
    ...(state.solve === 'inductance' ? [{ label: 'Inductance, E6', value: standardInductance, unit: 'H' }] : []),
    { label: 'Inductor ripple current', value: operatingPoint.rippleCurrent, unit: 'A' },
    { label: 'Peak inductor current', value: operatingPoint.peakInductorCurrent, unit: 'A' },
    { label: 'Valley inductor current', value: operatingPoint.minimumInductorCurrent, unit: 'A' },
    { label: 'Output capacitor, minimum', value: minimumCapacitance, unit: 'F', text: isFinite(minimumCapacitance) ? undefined : 'ESR too high' },
    { label: 'Output capacitor, E12', value: standardCapacitance, unit: 'F', text: isFinite(standardCapacitance) ? undefined : '-' },
    { label: 'Output ripple with that capacitor', value: actualRipple, unit: 'V', text: isFinite(actualRipple) ? undefined : '-' },
    { label: 'Ripple, datasheet worst case sum', value: worstCaseRipple, unit: 'V', text: isFinite(worstCaseRipple) ? undefined : '-' },
    { label: 'CCM boundary (load current)', value: operatingPoint.criticalLoadCurrent, unit: 'A' },
    { label: 'Mode at this load', value: discontinuousMode ? 0 : 1, unit: '', text: discontinuousMode ? 'DCM' : belowCriticalLoad ? 'CCM, I(L) < 0' : 'CCM' },
    ...(isBoostConverter ? [{ label: 'Input current', value: operatingPoint.averageInductorCurrent, unit: 'A' }] : [{ label: 'Diode average current', value: outputCurrent * (1 - operatingPoint.dutyCycle), unit: 'A' }]),
  ];
  return {
    v: solvedValues, outputs, warnings,
    extra: {
      boost: isBoostConverter, dutyCycle: operatingPoint.dutyCycle, averageInductorCurrent: operatingPoint.averageInductorCurrent,
      rippleCurrent: operatingPoint.rippleCurrent, peakInductorCurrent: operatingPoint.peakInductorCurrent,
      minimumInductorCurrent: operatingPoint.minimumInductorCurrent, criticalLoadCurrent: operatingPoint.criticalLoadCurrent,
      inductance: usedInductance, exactInductance: inductance, minimumCapacitance, standardCapacitance,
      actualRipple, worstCaseRipple, efficiency, discontinuousMode, belowCriticalLoad,
      inputVoltage, outputVoltage, outputCurrent, switchingFrequency, capacitorEsr, allowedRipple,
      // 旧版高级视图/脚本的只读结果别名；外部契约迁移完成后删除。
      d: operatingPoint.dutyCycle, iavg: operatingPoint.averageInductorCurrent, dil: operatingPoint.rippleCurrent,
      ipk: operatingPoint.peakInductorCurrent, imin: operatingPoint.minimumInductorCurrent, icrit: operatingPoint.criticalLoadCurrent,
      l: usedInductance, lExact: inductance, cMin: minimumCapacitance, cStd: standardCapacitance,
      dvAct: actualRipple, dvSum: worstCaseRipple, eta: efficiency, dcm: discontinuousMode, below: belowCriticalLoad,
      vin: inputVoltage, vout: outputVoltage, iout: outputCurrent, fs: switchingFrequency, esr: capacitorEsr, dv: allowedRipple,
    },
  };
}

function visuals(_state: CalcState, r: Solved): Visual[] {
  if (r.extra.bad) return [];
  const e = r.extra, T = 1 / e.switchingFrequency, [k, u] = [1, 's'];
  const il: [number, number][] = [], sw: [number, number][] = [];
  const ton = e.dutyCycle * T, N = 4, high = e.boost ? e.outputVoltage : e.inputVoltage;
  const iUp = (e.boost ? e.inputVoltage : e.inputVoltage - e.outputVoltage) / e.inductance, iDown = (e.boost ? e.inputVoltage - e.outputVoltage : -e.outputVoltage) / e.inductance;
  for (let c = 0; c < 2; c++) {
    const t0 = c * T;
    const pts: [number, number, number][] = [[t0, e.minimumInductorCurrent, e.boost ? 0 : high], [t0 + ton, e.peakInductorCurrent, e.boost ? 0 : high], [t0 + ton, e.peakInductorCurrent, e.boost ? high : 0], [t0 + T, e.minimumInductorCurrent, e.boost ? high : 0]];
    for (const p of pts) { il.push([p[0] * k, p[1]]); sw.push([p[0] * k, p[2]]); }
  }
  void N; void iUp; void iDown;
  return [
    { kind: 'xy', title: 'Inductor current', xLabel: `time (${u})`, yLabel: 'Current (A)', series: [{ name: 'I(L)', pts: il, color: '#FF6B00' }, { name: 'Load current', pts: [[0, e.outputCurrent], [2 * T * k, e.outputCurrent]], color: '#6E6E6E' }], markers: [{ x: ton * k, y: e.peakInductorCurrent, label: `peak ${formatEngineeringValue(e.peakInductorCurrent, 'A')}` }] },
    { kind: 'xy', title: 'Switch node', xLabel: `time (${u})`, yLabel: 'Voltage (V)', series: [{ name: 'Switch node', pts: sw, color: '#3B82F6' }], markers: [{ x: ton * k, y: high, label: `duty ${+(e.dutyCycle * 100).toPrecision(3)} %` }] },
  ];
}

/* ---------- placing the circuit ---------- */
/** What the placed stage is made of. The Simple view places the ideal stage (switch Ron 10 mΩ, L and C with their
 *  ESR); the Advanced view's Verify tab adds the switch Ron = Rds(on), the inductor's DCR and saturation (`isat` or
 *  `lisat`) and the capacitor's ESL and DC-bias curve. */
export interface StageSpec {
  boost: boolean; sync: boolean; inputVoltage: number; dutyCycle: number; switchingFrequency: number; loadResistance: number;
  ind: Record<string, any>; cap: Record<string, any>;
  /** switch on-resistance of the high-side (buck) / output (boost) switch and of the other one; absent: the default */
  rhs?: number; rls?: number;
  /** several stages in one circuit: a tag ('MIN') goes on every id (L_PS_MIN), the output label (OUT_MIN) and the probe
   *  labels; absent: the plain names */
  tag?: string;
  /** the inductor as another part (a vendor model as a subckt box) and the half distance between its two pins (2 for
   *  the built-in inductor); the stage widens to fit */
  lPart?: { type: string; p: Record<string, any> }; lw?: number;
  /** the switch-node probe (default on) */
  probeSw?: boolean;
  /** a 0 V source in series with the inductor (V_IL_PS): its current is the inductor current also when the inductor is a
   *  vendor subcircuit, whose own current Simulate does not report */
  isense?: boolean;
  /** synchronous stage: the body diode of the switch that takes the inductor current in the dead time of the edges.
   *  Without it the ideal switch pair has no path for a nanosecond and the switch node spikes (bspice: ±17 A spikes
   *  through a vendor model's Cpar) */
  bodyDiode?: boolean;
  /** PWM edge time as a share of the period (default 1/1000). Given, the pulse width is set so the switch conducts for
   *  D·T: the ideal switch turns on near the top of its control edge (90 %) and off near the start of the falling one */
  edge?: number;
}
export function placeStage(e: StageSpec, ctx: CalcContext): Op[] {
  const boost = e.boost, sync = e.sync, sfx = e.tag ? `_${e.tag}` : '', lw = e.lw ?? 2, a = e.isense ? 4 : 0, dx = 2 * lw - 4 + a;
  const [ox, oy] = ctx.placeAt, ops: Op[] = [];
  // a wider inductor moves everything to its right (boost: the switch and the rest; buck: the output side)
  const P = (x: number, y: number): Pt => [ox + (boost && x >= 7 ? x + dx : x), oy + y];
  let g = 0;
  const add = (id: string, type: string, at: Pt, rot = 0, p?: Record<string, any>, variant?: string) => ops.push({ op: 'add', part: { id: id + sfx, type, at, rot, p, ...(variant ? { variant } : {}) } });
  const gnd = (at: Pt) => add(`GND_PS_${++g}`, 'gnd', at);
  const w = (a: Pt, b: Pt) => ops.push({ op: 'wire', a, b });
  const chain = (...pts: Pt[]) => { for (let i = 0; i + 1 < pts.length; i++) w(pts[i], pts[i + 1]); };
  const T = 1 / e.switchingFrequency, ton = e.dutyCycle * T, edge = T * (e.edge ?? 1e-3), width = e.edge ? ton - 0.2 * edge : ton - edge;
  const pwm = (id: string, at: Pt, inv: boolean) => add(id, 'vpulse', at, 0, { v1: inv ? 1 : 0, v2: inv ? 0 : 1, delay: 0, rise: edge, fall: edge, width, period: T });
  const ron = (r?: number) => (r !== undefined && isFinite(r) && r > 0 ? { ron: r } : undefined);
  const lType = e.lPart?.type ?? 'ind', lPart = e.lPart?.p ?? e.ind, cPart = e.cap;
  add('V_IN_PS', 'vdc', P(4, 4), 0, { v: e.inputVoltage }); gnd(P(4, 6));
  let outX: number;
  if (!boost) {
    // Vin - S_HI - switch node - (S_LO or diode to ground) - L - OUT
    add('S_HI_PS', 'vswitch', P(12, 2), 0, ron(e.rhs));
    w(P(4, 2), P(10, 2)); w(P(14, 2), P(22, 2));
    // control of S_HI: PWM source left below, minus side to its own ground
    chain(P(11, 4), P(11, 6), P(8, 6)); pwm('V_PWM_PS', P(8, 8), false); gnd(P(8, 10));
    w(P(13, 4), P(13, 5)); gnd(P(13, 5));
    if (sync) {
      add('S_LO_PS', 'vswitch', P(22, 6), 1, ron(e.rls));
      w(P(22, 2), P(22, 4)); w(P(22, 8), P(22, 9)); gnd(P(22, 9));
      chain(P(20, 5), P(19, 5), P(19, 4), P(17, 4)); pwm('V_PWMB_PS', P(17, 6), true);
      chain(P(20, 7), P(19, 7), P(19, 9), P(17, 9), P(17, 8)); gnd(P(17, 9));
      if (e.bodyDiode) { add('D_BODY_PS', 'diode', P(25, 6), 3); w(P(25, 2), P(25, 4)); w(P(25, 8), P(25, 9)); gnd(P(25, 9)); }
    } else {
      add('D_PS', 'diode', P(22, 6), 3, {}, 'schottky');
      w(P(22, 2), P(22, 4)); w(P(22, 8), P(22, 9)); gnd(P(22, 9));
    }
    // the body diode sits between the low-side switch and the inductor, which moves 2 to the right for it
    const b = sync && e.bodyDiode ? 2 : 0, lx = 24 + b;
    outX = 26 + 2 * lw + a + b;
    add('L_PS', lType, P(lx + lw, 2), 0, lPart); w(P(lx + 2 * lw + a, 2), P(outX, 2));
    if (b) { w(P(22, 2), P(25, 2)); w(P(25, 2), P(lx, 2)); } else w(P(22, 2), P(lx, 2));
    if (a) add('V_IL_PS', 'vdc', P(lx + 2 * lw + 2, 2), 3, { v: 0 });
  } else {
    // Vin - L - switch node - (S_HI or diode) - OUT, S_LO from the switch node to ground
    add('L_PS', lType, [ox + 6 + a + lw, oy + 2], 0, lPart); w(P(4, 2), P(6, 2)); w([ox + 6 + a + 2 * lw, oy + 2], P(12, 2));
    if (a) add('V_IL_PS', 'vdc', [ox + 8, oy + 2], 3, { v: 0 });
    add('S_LO_PS', 'vswitch', P(12, 6), 1, ron(e.rls));
    w(P(12, 2), P(12, 4)); w(P(12, 8), P(12, 9)); gnd(P(12, 9));
    chain(P(10, 5), P(9, 5), P(9, 4), P(7, 4)); pwm('V_PWM_PS', P(7, 6), false);
    chain(P(10, 7), P(9, 7), P(9, 9), P(7, 9), P(7, 8)); gnd(P(7, 9));
    if (sync) {
      add('S_HI_PS', 'vswitch', P(20, 2), 0, ron(e.rhs));
      w(P(12, 2), P(18, 2)); w(P(22, 2), P(24, 2));
      chain(P(19, 4), P(19, 6), P(17, 6)); pwm('V_PWMB_PS', P(17, 8), true); gnd(P(17, 10));
      w(P(21, 4), P(21, 5)); gnd(P(21, 5));
      if (e.bodyDiode) { add('D_BODY_PS', 'diode', P(20, -1), 0); w(P(18, 2), P(18, -1)); w(P(22, -1), P(22, 2)); }
    } else {
      add('D_PS', 'diode', P(18, 2), 0, {}, 'schottky');
      w(P(12, 2), P(16, 2)); w(P(20, 2), P(24, 2));
    }
    outX = 24;
  }
  const O = (y: number) => P(outX, y), R = (y: number) => P(outX + 4, y);
  ops.push({ op: 'label', name: 'OUT' + sfx, at: O(2) });
  add('C_OUT_PS', 'cap', O(5), 1, cPart); w(O(2), O(3)); gnd(O(7));
  w(O(2), R(2));
  add('R_LOAD_PS', 'res', R(5), 1, { r: e.loadResistance }); w(R(2), R(3)); gnd(R(7));
  // probe labels follow the measurement signals: "V out_MIN" is V(OUT_MIN), "I L_PS_MIN" is I(L_PS_MIN)
  const il = (e.isense ? 'V_IL_PS' : 'L_PS') + sfx;
  ops.push({ op: 'probe', probe: { label: 'V out' + sfx, kind: 'v', at: O(2) } });
  ops.push({ op: 'probe', probe: { label: 'I ' + il, kind: 'i', part: il } });
  if (e.probeSw !== false) ops.push({ op: 'probe', probe: { label: 'V sw' + sfx, kind: 'v', at: boost ? P(12, 2) : P(22, 2) } });
  return ops;
}
function placeOps(s: CalcState, r: Solved, ctx: CalcContext): Op[] {
  const e = r.extra;
  return placeStage({ boost: !!e.boost, sync: s.c.rect !== 'diode', inputVoltage: e.inputVoltage, dutyCycle: e.dutyCycle, switchingFrequency: e.switchingFrequency, loadResistance: e.outputVoltage / e.outputCurrent, ind: { l: e.inductance, ic: e.averageInductorCurrent }, cap: { c: isFinite(e.standardCapacitance) ? e.standardCapacitance : 100e-6, esr: e.capacitorEsr, ic: e.outputVoltage } }, ctx);
}

const openFor = (s: CalcState, r: Solved): CalcOpen => {
  const sync = s.c.rect !== 'diode';
  const e = r.extra, T = 1 / e.switchingFrequency;
  // the start-up rings down with a time constant of about 2 R C: run twelve of them, then measure the last twenty periods
  const loadResistance = e.outputVoltage / e.outputCurrent, stop = Math.min(Math.max(12 * loadResistance * (isFinite(e.standardCapacitance) ? e.standardCapacitance : 100e-6), 100 * T), 3000 * T), from = stop - 20 * T;
  return {
    view: 'split', analysis: { kind: 'tran', args: { stop, maxStep: T / 200 } },
    measurements: [
      { name: 'Output ripple', kind: 'ripple', signal: 'V(OUT)', min: e.actualRipple * 0.85, max: e.actualRipple * 1.15, args: { from } },
      { name: 'Output mean', kind: 'mean', signal: 'V(OUT)', min: e.outputVoltage * (sync ? 0.97 : 0.9), max: e.outputVoltage * (sync ? 1.03 : 1.03), args: { from } },
      { name: 'Inductor ripple current', kind: 'ripple', signal: 'I(L_PS)', min: e.rippleCurrent * 0.9, max: e.rippleCurrent * 1.1, args: { from } },
    ],
    note: e.boost
      ? trf('Placed the boost stage with an ideal switch pair and ran a transient. Output ripple should read about {ripple}, inductor ripple {rippleL}.', { ripple: formatEngineeringValue(e.actualRipple, 'V'), rippleL: formatEngineeringValue(e.rippleCurrent, 'A') })
      : trf('Placed the buck stage with an ideal switch pair and ran a transient. Output ripple should read about {ripple}, inductor ripple {rippleL}.', { ripple: formatEngineeringValue(e.actualRipple, 'V'), rippleL: formatEngineeringValue(e.rippleCurrent, 'A') }),
  };
};

/* ---------- the Advanced view (0.8.1): ui/src/calc/adv/buck, mockup the design mockup ---------- */
/** the operating range, controller limits and parts each stage starts from (Advanced; the Simple view's buck and
 *  boost defaults are the nominal values) */
export const STAGE_DEFAULTS: Record<'buck' | 'boost', AdvState> = {
  buck: {
    p: { inputVoltageMin: 9, inputVoltageNominal: 12, inputVoltageMax: 16, outputVoltage: 5, outputCurrentMax: 2, outputCurrentMin: 0.1, switchingFrequency: 500e3, ripplePercent: 30, ambientTemperature: 40, currentLimit: 3.5, driverDelay: 80e-9, minimumOnTime: 80e-9, minimumOffTime: 150e-9, softStartDuration: 1e-3, slopeCompensation: 0.5e6 },
    ind: { src: 'part', l: 15e-6, tol: 20, isat: 4.5, satDef: 30, satT: 25, irms: 4, dcr: 0.03, mat: 'comp', coreK: 1, curve: null, part: null },
    cout: { c: 22e-6, n: 2, vr: 10, pkg: '1206', esr: 0.02, esl: 0.4e-9, allowedRippleVoltage: 0.02, step: 1, fcFrac: 10 },
    cin: { c: 10e-6, n: 2, vr: 25, pkg: '1206', esr: 0.004 },
  },
  boost: {
    p: { inputVoltageMin: 3.3, inputVoltageNominal: 5, inputVoltageMax: 5.5, outputVoltage: 12, outputCurrentMax: 1, outputCurrentMin: 0.05, switchingFrequency: 500e3, ripplePercent: 30, ambientTemperature: 40, currentLimit: 6.5, driverDelay: 80e-9, minimumOnTime: 80e-9, minimumOffTime: 150e-9, softStartDuration: 2e-3, slopeCompensation: 0.6e6 },
    ind: { src: 'part', l: 10e-6, tol: 20, isat: 9, satDef: 30, satT: 25, irms: 7.5, dcr: 0.02, mat: 'comp', coreK: 1, curve: null, part: null },
    cout: { c: 22e-6, n: 4, vr: 25, pkg: '1210', esr: 0.003, esl: 0.4e-9, allowedRippleVoltage: 0.12, step: 0.5, fcFrac: 10 },
    cin: { c: 22e-6, n: 2, vr: 10, pkg: '0805', esr: 0.004 },
  },
};
const advDefaults = (): AdvState => ({
  stage: 'buck', rect: 'sync', ctl: 'pcm', tab: 'design', corner: 2, picker: '', reg: null,
  ...JSON.parse(JSON.stringify(STAGE_DEFAULTS.buck)),
  sw: { rhs: 0.018, rls: 0.008, qg: 8e-9, qgd: 2e-9, coss: 300e-12, vdrv: 5, rg: 2.5, vpl: 2.6, tdead: 20e-9, vfb: 0.7, qrr: 10e-9, vf: 0.4, rthHS: 60, rthLS: 60, vramp: 1 },
  pick: { auto: true, lmin: 9e-6, lmax: 25e-6, isatM: 1.0, irmsM: 1.2, side: 13.5, hmax: 7, vend: {}, satOnly: false, noIsat: false, hideFail: false, prio: 'bal', sel: null, placeAs: 'fit', place: false },
  rp: { vinM: 1.1, rect: 'any', kind: 'any', simOnly: false, hideFail: false, sel: null },
});
/* Shared values (as the mockup's Simple / Advanced sync): input voltage = Vin nominal, output voltage, output current =
   load max, switching frequency, ripple target, inductance (when typed in Simple), output ripple allowed, capacitor
   ESR = the bank's ESR (ESR each / count), diode Vf, the stage and the rectifier. Efficiency is Simple only. */
const advLinks: AdvLink[] = [
  { simple: 'inputVoltage', adv: 'p.inputVoltageNominal' }, { simple: 'outputVoltage', adv: 'p.outputVoltage' }, { simple: 'outputCurrent', adv: 'p.outputCurrentMax' }, { simple: 'switchingFrequency', adv: 'p.switchingFrequency' }, { simple: 'ripplePercent', adv: 'p.ripplePercent' },
  { simple: 'inductance', adv: 'ind.l', toAdv: (x, s, a) => (s.solve === 'inductance' || a.ind?.src === 'lib' ? NaN : x) },
  { simple: 'allowedRippleVoltage', adv: 'cout.allowedRippleVoltage' },
  { simple: 'capacitorEsr', adv: 'cout.esr', toAdv: (x, _s, a) => x * (a.cout?.n || 1), toSimple: (x, a) => x / (a.cout?.n || 1) },
  { simple: 'diodeForwardVoltage', adv: 'sw.vf' },
];

const def: CalcDef = {
  id: 'buck', title: 'Buck and boost stage', group: 'Parts',
  icon: '<path d="M3 8h6l3-3M12 8h2c2 0 2 3 4 3s2-3 4-3 2 3 4 3"/><path d="M14 8v16M3 24h24"/>',
  blurb: 'Duty, inductor, output capacitor with ESR, peak current and the CCM boundary of a buck or boost power stage.',
  keywords: ['buck', 'boost', 'inductor', 'smps', 'switching', 'regulator', 'ripple', 'ccm', 'dcm', 'power stage', 'converter', 'duty'],
  choices: [
    { key: 'tab', label: 'Stage', value: 'buck', options: [{ value: 'buck', label: 'Buck' }, { value: 'boost', label: 'Boost' }], defaults: c => (c.tab === 'boost' ? { inputVoltage: 5, outputVoltage: 12 } : { inputVoltage: 12, outputVoltage: 5 }) },
    { key: 'rect', label: 'Rectifier in the placed circuit', value: 'sync', options: [{ value: 'sync', label: 'Synchronous switch' }, { value: 'diode', label: 'Diode' }] },
  ],
  fields: [
    { key: 'inputVoltage', label: 'Input voltage', unit: 'V', value: 12, min: 0.5, max: 1000 },
    { key: 'outputVoltage', label: 'Output voltage', unit: 'V', value: 5, min: 0.5, max: 1000 },
    { key: 'outputCurrent', label: 'Output current', unit: 'A', units: [['mA', 1e-3], ['A', 1]], value: 2, min: 1e-3, max: 1000 },
    { key: 'switchingFrequency', label: 'Switching frequency', unit: 'Hz', units: [['kHz', 1e3], ['MHz', 1e6]], value: 500e3, min: 1e3, max: 20e6 },
    { key: 'ripplePercent', label: 'Inductor ripple', unit: '%', value: 30, min: 1, max: 200, when: s => s.solve === 'inductance', note: 'Peak to peak, of the average inductor current. 20 to 40 % is usual.' },
    { key: 'inductance', label: 'Inductance', unit: 'H', units: [['nH', 1e-9], ['uH', 1e-6], ['mH', 1e-3]], value: 10e-6, min: 1e-9, solvable: true },
    { key: 'allowedRippleVoltage', label: 'Output ripple allowed', unit: 'V', units: [['mV', 1e-3], ['V', 1]], value: 0.02, min: 1e-5, note: 'Peak to peak.' },
    { key: 'capacitorEsr', label: 'Capacitor ESR', unit: 'Ω', units: [['mΩ', 1e-3], ['Ω', 1]], value: 0.01, min: 0 },
    { key: 'diodeForwardVoltage', label: 'Diode forward voltage', unit: 'V', value: 0.4, min: 0, max: 2, when: s => s.c.rect === 'diode', note: 'The rectifier drop at the load current. A Schottky diode is 0.3 to 0.5 V.' },
    { key: 'efficiencyPercent', label: 'Efficiency', unit: '%', value: 100, min: 50, max: 100, note: '100 for the ideal stage the placed circuit builds.' },
  ],
  solveDefault: 'inductance',
  migrateState: (raw, directCall = false) => {
    const values = directCall ? normalizeBuckCallValues(raw?.v ?? {}) : normalizeBuckValues(raw?.v ?? {});
    const solve = raw?.solve === 'l' ? 'inductance' : raw?.solve;
    if (values === raw?.v && solve === raw?.solve) return raw;
    return { ...raw, v: values, solve };
  },
  solve,
  formulas: s => s.c.tab === 'boost'
    ? { title: 'Formulas', items: [
      { lhs: 'D', num: 'Vout + V<sub>D</sub> − η · Vin', den: 'Vout + V<sub>D</sub>' }, { lhs: 'ΔI<sub>L</sub>', num: 'Vin · D', den: 'fs · L' }, { lhs: 'L', num: 'Vin · D', den: 'fs · ΔI<sub>L</sub>' },
      { lhs: 'I<sub>in</sub>', num: 'Iout', den: '1 − D' }, { lhs: 'I<sub>pk</sub>', num: 'I<sub>in</sub> + ΔI<sub>L</sub> / 2' },
      { lhs: 'C<sub>out</sub>', num: 'Iout · D', den: 'fs · (ΔV − ESR · I<sub>pk</sub>)' }, { lhs: 'I<sub>crit</sub>', num: '(1 − D) · ΔI<sub>L</sub> / 2' }] }
    : { title: 'Formulas', items: [
      { lhs: 'D', num: 'Vout + V<sub>D</sub>', den: 'η · Vin + V<sub>D</sub>' }, { lhs: 'ΔI<sub>L</sub>', num: '(Vin − Vout) · D', den: 'fs · L' }, { lhs: 'L', num: 'Vout · (Vin − Vout)', den: 'ΔI<sub>L</sub> · fs · Vin' },
      { lhs: 'I<sub>pk</sub>', num: 'Iout + ΔI<sub>L</sub> / 2' }, { lhs: 'C<sub>out</sub>', num: 'ΔI<sub>L</sub>', den: '8 · fs · (ΔV − ESR · ΔI<sub>L</sub>)' }, { lhs: 'I<sub>crit</sub>', num: 'ΔI<sub>L</sub> / 2' }] },
  visuals,
  actions: [
    { id: 'place', label: 'Place and run a transient', primary: true, ops: placeOps, open: openFor },
    {
      id: 'apply', label: 'Apply to the selected inductor and capacitor',
      when: (_s, c) => c.selection.some(p => p.type === 'ind' || p.type === 'cap'),
      ops: (_s, r, c) => {
        const out: Op[] = [];
        for (const p of c.selection) {
          if (p.type === 'ind') out.push({ op: 'set', id: p.id, key: 'l', value: r.extra.inductance });
          else if (p.type === 'cap' && isFinite(r.extra.standardCapacitance)) out.push({ op: 'set', id: p.id, key: 'c', value: r.extra.standardCapacitance });
        }
        return out;
      },
    },
  ],
  related: ['led', 'timer555', 'thermal'],
  advanced: { load: () => import('../adv/buck/view'), defaults: advDefaults, migrate: normalizeAdvancedBuckState, links: advLinks, choiceLinks: [{ simple: 'tab', adv: 'stage' }, { simple: 'rect', adv: 'rect' }] },
  source: 'TI SLVA477 (buck power stage) and SLVA372 (boost power stage) design equations. The ripple voltage is the capacitor term plus the ESR term.',
};
register(def);
