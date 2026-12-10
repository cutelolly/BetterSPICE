// 555 timer: astable (f, duty, times, the diode trick for duty under 50 %) and monostable (pulse width).
// Equations of the NE555 datasheet (TI SLFS022, Astable and Monostable operation):
//   astable   f = 1.44 / ((RA + 2 RB) C), t_high = 0.693 (RA + RB) C, t_low = 0.693 RB C
//   monostable t = 1.1 R C
// With a diode across RB the capacitor charges through RA alone: t_high = 0.693 RA C, t_low = 0.693 RB C.
import { register, type CalcDef, type CalcOpen, type CalcState, type Solved, type Visual, type CalcContext } from '../types';
import { placePins, defaultVariant } from '../../editor/symbols/catalog';
import type { Op } from '../../editor/docops';
import { defaults555 } from '../adv/timer555/data';
import { trf } from '@/i18n/tr';

type Point = [number, number];
const LN2 = Math.LN2;
const PREFIXES: [number, string][] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'u'], [1e-9, 'n'], [1e-12, 'p']];
function formatValue(value: number, unit = ''): string {
  if (!isFinite(value)) return '-';
  if (value === 0) return '0 ' + unit;
  const absoluteValue = Math.abs(value);
  const [scale, prefix] = PREFIXES.find(([threshold]) => absoluteValue >= threshold * 0.9995) ?? PREFIXES[PREFIXES.length - 1];
  return `${+(value / scale).toPrecision(3)} ${prefix}${unit}`;
}

/** The timing of the astable: charge time through RA + RB (or RA alone with the diode), discharge through RB. */
export function calculateAstableTiming(resistanceRA: number, resistanceRB: number, timingCapacitance: number, diodeAcrossRB: boolean, supplyVoltage = 5, diodeVoltage = 0) {
  // the diode drop shortens the charging swing: the capacitor heads for Vcc - Vd, not Vcc (zero drop: the datasheet 0.693)
  const chargeLogFactor = diodeAcrossRB && diodeVoltage > 0 ? Math.log((supplyVoltage * 2 / 3 - diodeVoltage) / (supplyVoltage / 3 - diodeVoltage)) : LN2;
  const highTime = (diodeAcrossRB ? chargeLogFactor * resistanceRA : LN2 * (resistanceRA + resistanceRB)) * timingCapacitance, lowTime = LN2 * resistanceRB * timingCapacitance, period = highTime + lowTime;
  return { th: highTime, tl: lowTime, T: period, f: 1 / period, duty: highTime / period };
}
/** @deprecated Use calculateAstableTiming. */
export const astable = calculateAstableTiming;
/** RA and RB for a frequency, a duty (fraction) and a capacitor. Without the diode the duty cannot go under 50 %. */
export function solveAstableResistances(frequency: number, dutyFraction: number, timingCapacitance: number, diodeAcrossRB: boolean, supplyVoltage = 5, diodeVoltage = 0) {
  const period = 1 / frequency, highTime = dutyFraction * period, lowTime = period - highTime;
  const resistanceRB = lowTime / (LN2 * timingCapacitance);
  const chargeLogFactor = diodeAcrossRB && diodeVoltage > 0 ? Math.log((supplyVoltage * 2 / 3 - diodeVoltage) / (supplyVoltage / 3 - diodeVoltage)) : LN2;
  const resistanceRA = diodeAcrossRB ? highTime / (chargeLogFactor * timingCapacitance) : highTime / (LN2 * timingCapacitance) - resistanceRB;
  return { ra: resistanceRA, rb: resistanceRB };
}
/** @deprecated Use solveAstableResistances. */
export const astableSolve = solveAstableResistances;
export const monostablePulseWidth = (timingResistance: number, timingCapacitance: number) => 1.1 * timingResistance * timingCapacitance;
/** @deprecated Use monostablePulseWidth. */
export const monostableWidth = monostablePulseWidth;

function solve(state: CalcState): Solved {
  const isMonostable = state.c.tab === 'monostable';
  const hasDiode = state.c.diode === 'diode', diodeVoltage = hasDiode ? state.v.vd : 0;
  const supplyVoltage = state.v.vcc, timingCapacitance = state.v.c;
  const values: Record<string, number> = { ...state.v };
  const warnings: string[] = [];
  if (isMonostable) {
    if (state.solve === 'rm') values.rm = Math.max(state.v.width / (1.1 * timingCapacitance), 0);
    const timingResistance = values.rm, pulseWidth = monostablePulseWidth(timingResistance, timingCapacitance);
    values.width = pulseWidth;
    if (timingResistance < 1e3) warnings.push('R below 1 kΩ draws too much from the supply while the capacitor charges. The datasheet range for R is 1 kΩ to 10 MΩ.');
    if (timingResistance > 10e6) warnings.push('R above 10 MΩ is limited by the threshold input current, so the pulse gets longer than 1.1 R C.');
    if (timingCapacitance < 100e-12) warnings.push('A timing capacitor under 100 pF is dominated by stray capacitance, so the pulse is not 1.1 R C.');
    return { v: values, outputs: [{ label: 'Pulse width', value: pulseWidth, unit: 's', accent: true }, { label: 'Resistor', value: timingResistance, unit: 'Ω' }, { label: 'Capacitor', value: timingCapacitance, unit: 'F' }, { label: 'Trigger must stay low for less than', value: pulseWidth, unit: 's' }], warnings, extra: { mono: isMonostable, t: pulseWidth, r: timingResistance, c: timingCapacitance, vcc: supplyVoltage } };
  }
  if (state.solve === 'ra') {
    const targetDutyFraction = Math.min(Math.max(state.v.duty, 1), 99) / 100;
    const resistanceSolution = solveAstableResistances(state.v.f, targetDutyFraction, timingCapacitance, hasDiode, supplyVoltage, diodeVoltage);
    values.ra = resistanceSolution.ra; values.rb = resistanceSolution.rb;
    if (!hasDiode && targetDutyFraction <= 0.5) warnings.push('Without the diode the duty is always above 50 %. Add the diode across RB, or invert the output.');
    if (!hasDiode && values.ra <= 0) { values.ra = 1e3; }
  }
  const timingResult = calculateAstableTiming(values.ra, values.rb, timingCapacitance, hasDiode, supplyVoltage, diodeVoltage);
  values.f = timingResult.f; if (state.solve !== 'ra') values.duty = timingResult.duty * 100; else values.duty = Math.min(Math.max(state.v.duty, 1), 99);
  if (values.ra < 1e3) warnings.push(trf('RA below 1 kΩ lets the discharge pin pass {i} while it shorts RA. Keep RA at 1 kΩ or more.', { i: formatValue(supplyVoltage / Math.max(values.ra, 1e-3), 'A') }));
  if (values.rb < 1e3) warnings.push('RB below 1 kΩ is outside the datasheet range of 1 kΩ to 10 MΩ.');
  if (values.ra + values.rb > 10e6) warnings.push('RA + RB above 10 MΩ is limited by the threshold input current.');
  if (!hasDiode && timingResult.duty <= 0.5 + 1e-9) warnings.push('The duty cannot go under 50 % without the diode across RB.');
  if (!hasDiode && timingResult.duty < 0.55) warnings.push('The duty is close to 50 %. Make RB much larger than RA for a square wave, or add the diode across RB for 50 % with RA = RB.');
  if (timingResult.f > 500e3) warnings.push('Above about 500 kHz a bipolar 555 drifts from these equations. Use a CMOS 555 and a smaller capacitor.');
  if (timingResult.th < 10e-6 || timingResult.tl < 10e-6) warnings.push('A phase shorter than a few microseconds is limited by the 555 propagation delays, so the real frequency is lower.');
  const outputs = [
    { label: 'Frequency', value: timingResult.f, unit: 'Hz', accent: true },
    { label: 'Duty cycle', value: timingResult.duty * 100, unit: '%' },
    { label: 'Period', value: timingResult.T, unit: 's' },
    { label: 'Output high time', value: timingResult.th, unit: 's' },
    { label: 'Output low time', value: timingResult.tl, unit: 's' },
  ];
  if (state.solve === 'ra') outputs.splice(1, 0, { label: 'RA', value: values.ra, unit: 'Ω' }, { label: 'RB', value: values.rb, unit: 'Ω' });
  return { v: values, outputs, warnings, extra: { mono: isMonostable, diode: hasDiode, ...timingResult, ra: values.ra, rb: values.rb, c: timingCapacitance, vcc: supplyVoltage } };
}

function visuals(state: CalcState, solved: Solved): Visual[] {
  const extra = solved.extra, supplyVoltage = state.v.vcc;
  const pickTimeScale = (_periodSeconds: number): [number, string] => [1, 's'];
  const outputPoints: [number, number][] = [], capacitorPoints: [number, number][] = [];
  if (extra.mono) {
    const pulseWidth = extra.t, span = pulseWidth * 2.2, [timeScale, timeUnit] = pickTimeScale(span), triggerPoints: [number, number][] = [];
    const pulseStart = pulseWidth * 0.15, triggerLead = pulseWidth * 0.08;
    const sampleCount = 220, timingTau = extra.r * extra.c;
    for (let sampleIndex = 0; sampleIndex <= sampleCount; sampleIndex++) {
      const timeSeconds = span * sampleIndex / sampleCount;
      let capacitorVoltage = 0;
      if (timeSeconds >= pulseStart && timeSeconds <= pulseStart + pulseWidth) capacitorVoltage = supplyVoltage * (1 - Math.exp(-(timeSeconds - pulseStart) / timingTau));
      outputPoints.push([timeSeconds * timeScale, timeSeconds >= pulseStart && timeSeconds < pulseStart + pulseWidth ? supplyVoltage : 0]); capacitorPoints.push([timeSeconds * timeScale, capacitorVoltage]);
      triggerPoints.push([timeSeconds * timeScale, timeSeconds >= pulseStart - triggerLead && timeSeconds < pulseStart ? 0 : supplyVoltage]);
    }
    return [{ kind: 'xy', title: 'Monostable: trigger, capacitor and output', xLabel: `time (${timeUnit})`, yLabel: 'Voltage (V)', series: [{ name: 'Output', pts: outputPoints, color: '#FF6B00' }, { name: 'Capacitor', pts: capacitorPoints, color: '#3B82F6' }, { name: 'Trigger', pts: triggerPoints, color: '#6E6E6E' }], markers: [{ x: (pulseStart + pulseWidth) * timeScale, y: supplyVoltage * 2 / 3, label: `${formatValue(pulseWidth, 's')} (2/3 Vcc)` }] }];
  }
  const highTime = extra.th, period = extra.T, [timeScale, timeUnit] = pickTimeScale(period * 2.5);
  const chargeTau = (extra.diode ? extra.ra : extra.ra + extra.rb) * extra.c, dischargeTau = extra.rb * extra.c;
  const lowerThreshold = supplyVoltage / 3, upperThreshold = supplyVoltage * 2 / 3, sampleCount = 400;
  const span = period * 2.2;
  // start at the low threshold, as the running oscillator does
  for (let sampleIndex = 0; sampleIndex <= sampleCount; sampleIndex++) {
    const timeSeconds = span * sampleIndex / sampleCount, phaseSeconds = timeSeconds % period;
    const outputHigh = phaseSeconds < highTime;
    outputPoints.push([timeSeconds * timeScale, outputHigh ? supplyVoltage : 0]);
    capacitorPoints.push([timeSeconds * timeScale, outputHigh ? supplyVoltage - (supplyVoltage - lowerThreshold) * Math.exp(-phaseSeconds / chargeTau) : upperThreshold * Math.exp(-(phaseSeconds - highTime) / dischargeTau)]);
  }
  return [{
    kind: 'xy', title: 'Output and capacitor, two periods', xLabel: `time (${timeUnit})`, yLabel: 'Voltage (V)', series: [{ name: 'Output', pts: outputPoints, color: '#FF6B00' }, { name: 'Capacitor', pts: capacitorPoints, color: '#3B82F6' }],
    markers: [{ x: 0, y: lowerThreshold, label: '1/3 Vcc' }, { x: highTime * timeScale, y: upperThreshold, label: '2/3 Vcc' }],
  }];
}

/* ---------- placing the circuit ---------- */
const componentPins = (partType: string, position: Point, rotation = 0, partParameters?: Record<string, any>, variant?: string) => placePins(partType, variant ?? defaultVariant(partType), position, { r: rotation, m: false }, partParameters) as Point[];
const shiftPoint = (center: Point, deltaX: number, deltaY: number): Point => [center[0] + deltaX, center[1] + deltaY];

export function placeOps(state: CalcState, solved: Solved, context: CalcContext): Op[] {
  const extra = solved.extra, isMonostable = !!extra.mono, hasDiode = !!extra.diode;
  const center: Point = [context.placeAt[0] + 22, context.placeAt[1] + 16];
  const operations: Op[] = [];
  let groundIndex = 0;
  const addPart = (id: string, partType: string, position: Point, rotation = 0, partParameters?: Record<string, any>, variant?: string) => operations.push({ op: 'add', part: { id, type: partType, at: position, rot: rotation, p: partParameters, ...(variant ? { variant } : {}) } });
  const addGround = (position: Point) => addPart(`GND_555_${++groundIndex}`, 'gnd', position);
  const addWire = (start: Point, end: Point) => operations.push({ op: 'wire', a: start, b: end });
  const chainPoints = (...points: Point[]) => { for (let pointIndex = 0; pointIndex + 1 < points.length; pointIndex++) addWire(points[pointIndex], points[pointIndex + 1]); };
  const atOffset = (deltaX: number, deltaY: number) => shiftPoint(center, deltaX, deltaY);

  addPart('U_555', 'timer555', center);
  const [groundPin, triggerPin, outputPin, resetPin, controlPin, thresholdPin, dischargePin, supplyPin] = componentPins('timer555', center);
  // supply: source at the left, rail on top
  addPart('V_555', 'vdc', atOffset(-20, -12), 0, { v: state.v.vcc });
  addGround(atOffset(-20, -10));
  const rail = isMonostable ? atOffset(-14, -14) : atOffset(-16, -14);
  chainPoints(atOffset(-20, -14), rail, atOffset(-1, -14));
  addWire(atOffset(-1, -14), atOffset(1, -14));
  addWire(resetPin, atOffset(-1, -14)); addWire(supplyPin, atOffset(1, -14));
  // ground and control pin
  addWire(groundPin, atOffset(-1, 8)); addGround(atOffset(-1, 8));
  addWire(controlPin, atOffset(1, 8)); addWire(atOffset(1, 8), atOffset(4, 8));
  addPart('C_CTRL_555', 'cap', atOffset(4, 10), 1, { c: 10e-9 }); addGround(atOffset(4, 12));
  // output with a load
  addWire(outputPin, atOffset(6, 0)); addWire(atOffset(6, 0), atOffset(8, 0));
  operations.push({ op: 'label', name: 'OUT', at: atOffset(6, 0) });
  addWire(atOffset(8, 0), atOffset(8, 1)); addPart('R_LOAD_555', 'res', atOffset(8, 3), 1, { r: 10e3 }); addGround(atOffset(8, 5));
  const probes: Op[] = [{ op: 'probe', probe: { label: 'V out', kind: 'v', at: atOffset(6, 0) } }];

  if (!isMonostable) {
    // RA from the rail down to the discharge node, RB across to the timing capacitor node CT, C to ground
    addPart('RA_555', 'res', atOffset(-16, -10), 1, { r: extra.ra });
    addPart('RB_555', 'res', atOffset(-11, -1), 0, { r: extra.rb });
    addPart('CT_555', 'cap', atOffset(-9, -10), 0, { c: extra.c });
    addGround(atOffset(-11, -10));
    addWire(atOffset(-16, -14), atOffset(-16, -12));
    if (hasDiode) {
      addPart('D_555', 'diode', atOffset(-11, -4), 0, {}, 'switching');
      chainPoints(atOffset(-16, -8), atOffset(-16, -4), atOffset(-16, -1), atOffset(-16, 2));
      addWire(atOffset(-16, -4), atOffset(-13, -4));
      addWire(atOffset(-9, -4), atOffset(-8, -4)); addWire(atOffset(-8, -4), atOffset(-8, -1));
      addWire(atOffset(-16, -1), atOffset(-13, -1)); addWire(atOffset(-9, -1), atOffset(-8, -1)); addWire(atOffset(-8, -1), atOffset(-6, -1));
    } else {
      chainPoints(atOffset(-16, -8), atOffset(-16, -1), atOffset(-16, 2));
      addWire(atOffset(-16, -1), atOffset(-13, -1)); addWire(atOffset(-9, -1), atOffset(-6, -1));
    }
    addWire(dischargePin, atOffset(-16, 2));
    addWire(triggerPin, atOffset(-6, -2)); addWire(thresholdPin, atOffset(-6, 0)); addWire(atOffset(-6, 0), atOffset(-6, -1)); addWire(atOffset(-6, -1), atOffset(-6, -2));
    chainPoints(atOffset(-6, -2), atOffset(-6, -10)); addWire(atOffset(-6, -10), atOffset(-7, -10));
    probes.push({ op: 'probe', probe: { label: 'V C', kind: 'v', at: atOffset(-6, -6) } });
  } else {
    addPart('R_555', 'res', atOffset(-14, -8), 1, { r: extra.r });
    addPart('CT_555', 'cap', atOffset(-6, 11), 1, { c: extra.c });
    addGround(atOffset(-6, 13));
    addWire(atOffset(-14, -14), atOffset(-14, -10));
    addWire(atOffset(-14, -6), atOffset(-14, 8)); addWire(atOffset(-14, 8), atOffset(-6, 8)); addWire(atOffset(-6, 8), atOffset(-6, 9));
    addWire(thresholdPin, atOffset(-6, 0)); addWire(dischargePin, atOffset(-6, 2)); addWire(atOffset(-6, 0), atOffset(-6, 2)); addWire(atOffset(-6, 2), atOffset(-6, 8));
    // trigger: a low pulse of a tenth of the width, every five widths
    const pulseWidth = extra.t;
    addPart('V_TRIG_555', 'vpulse', atOffset(-10, 0), 0, { v1: state.v.vcc, v2: 0, delay: pulseWidth * 0.2, rise: pulseWidth * 0.002, fall: pulseWidth * 0.002, width: pulseWidth * 0.1, period: pulseWidth * 5 });
    addGround(atOffset(-10, 2));
    addWire(triggerPin, atOffset(-10, -2));
    probes.push({ op: 'probe', probe: { label: 'V C', kind: 'v', at: atOffset(-6, 5) } }, { op: 'probe', probe: { label: 'V trig', kind: 'v', at: atOffset(-8, -2) } });
  }
  return [...operations, ...probes];
}

const openFor = (_state: CalcState, solved: Solved): CalcOpen => {
  const extra = solved.extra;
  if (extra.mono) {
    const measurementPeriod = extra.t * 5;
    return { view: 'split' as const, analysis: { kind: 'tran' as const, args: { stop: measurementPeriod * 4.5, maxStep: extra.t / 400 } }, measurements: [
      { name: 'Output frequency', kind: 'freq', signal: 'V(OUT)', min: 0.95 / measurementPeriod, max: 1.05 / measurementPeriod, args: { from: measurementPeriod * 0.5 } },
      { name: 'Output duty', kind: 'duty', signal: 'V(OUT)', min: 18, max: 22, args: { from: measurementPeriod * 0.5 } },
    ], note: trf('Placed the monostable and ran a transient. The output pulse should last {t}, one every {period}.', { t: formatValue(extra.t, 's'), period: formatValue(measurementPeriod, 's') }) };
  }
  return { view: 'split' as const, analysis: { kind: 'tran' as const, args: { stop: extra.T * 12, maxStep: extra.T / 300 } }, measurements: [
    { name: 'Output frequency', kind: 'freq', signal: 'V(OUT)', min: extra.f * 0.95, max: extra.f * 1.05, args: { from: extra.T * 3 } },
    { name: 'Output duty', kind: 'duty', signal: 'V(OUT)', min: extra.duty * 100 - 3, max: extra.duty * 100 + 3, args: { from: extra.T * 3 } },
  ], note: trf('Placed the astable and ran a transient. Frequency should read {f} and duty {d} %. The 555 output loaded by 10 kΩ sits a little under the supply, so the duty reads a few tenths of a percent off.', { f: formatValue(extra.f, 'Hz'), d: Math.round(extra.duty * 1000) / 10 }) };
};

const def: CalcDef = {
  id: 'timer555', title: '555 timer', group: 'Parts',
  icon: '<rect x="6" y="5" width="18" height="20"/><path d="M10 15h3v-4h4v8h3"/>',
  blurb: 'Astable frequency and duty from RA, RB and C (and back), the diode trick for duty under 50 %, and the monostable pulse width.',
  keywords: ['555', 'ne555', 'timer', 'astable', 'monostable', 'oscillator', 'pulse', 'duty', 'frequency', 'one shot', 'multivibrator'],
  choices: [
    { key: 'tab', label: 'Mode', value: 'astable', options: [{ value: 'astable', label: 'Astable' }, { value: 'monostable', label: 'Monostable' }] },
    { key: 'diode', label: 'Duty', value: 'plain', options: [{ value: 'plain', label: 'RA + RB (over 50 %)' }, { value: 'diode', label: 'Diode across RB' }], when: s => s.c.tab !== 'monostable' },
  ],
  fields: [
    { key: 'vcc', label: 'Supply', unit: 'V', value: 5, min: 4.5, max: 18, note: 'Only sets the plotted levels and the placed source. The timing does not depend on it.' },
    { key: 'ra', label: 'RA', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 1e3, solvable: true, min: 1, when: s => s.c.tab !== 'monostable', note: 'Between the supply and the discharge pin.' },
    { key: 'vd', label: 'Diode forward voltage', unit: 'V', value: 0.7, min: 0, max: 1, when: s => s.c.tab !== 'monostable' && s.c.diode === 'diode', note: 'The drop of the diode across RB at the charging current, about 0.7 V for a small silicon diode. 0 gives the datasheet 0.693 R C.' },
    { key: 'rb', label: 'RB', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 10e3, min: 1, when: s => s.c.tab !== 'monostable' && s.solve !== 'ra', note: 'Between the discharge pin and the timing capacitor.' },
    { key: 'f', label: 'Frequency', unit: 'Hz', units: [['Hz', 1], ['kHz', 1e3]], value: 1000, min: 0.001, when: s => s.c.tab !== 'monostable' && s.solve === 'ra', note: 'The frequency to design RA and RB for.' },
    { key: 'duty', label: 'Duty cycle', unit: '%', value: 60, min: 1, max: 99, when: s => s.c.tab !== 'monostable' && s.solve === 'ra', note: 'High time over the period.' },
    { key: 'rm', label: 'R', unit: 'Ω', units: [['Ω', 1], ['kΩ', 1e3], ['MΩ', 1e6]], value: 10e3, solvable: true, min: 1, when: s => s.c.tab === 'monostable' },
    { key: 'width', label: 'Pulse width', unit: 's', units: [['us', 1e-6], ['ms', 1e-3], ['s', 1]], value: 1.1e-3, min: 1e-9, when: s => s.c.tab === 'monostable' && s.solve === 'rm' },
    { key: 'c', label: 'Timing capacitor C', unit: 'F', units: [['pF', 1e-12], ['nF', 1e-9], ['uF', 1e-6]], value: 100e-9, min: 1e-12, from: 'part:c' },
  ],
  solve,
  formulas: s => s.c.tab === 'monostable'
    ? { title: 'Formulas', items: [{ lhs: 't', num: '1.1 · R · C' }, { lhs: 'R', num: 't', den: '1.1 · C' }, { text: 'The output goes high at the trigger and low again when the capacitor reaches 2/3 of the supply.' }] }
    : { title: 'Formulas', items: [
      { lhs: 'f', num: '1.44', den: '(RA + 2 · RB) · C' },
      { lhs: 't high', num: '0.693 · (RA + RB) · C' },
      { lhs: 't low', num: '0.693 · RB · C' },
      { lhs: 'duty', num: 'RA + RB', den: 'RA + 2 · RB' },
      ...(s.c.diode === 'diode' ? [{ lhs: 't high (diode)', num: 'ln((2/3 Vcc − V<sub>D</sub>) / (1/3 Vcc − V<sub>D</sub>)) · RA · C' }, { lhs: 'duty (diode)', num: 'RA', den: 'RA + RB' }] : []),
    ] },
  visuals,
  actions: [
    {
      id: 'place', label: 'Place and run a transient', primary: true,
      ops: placeOps,
      open: openFor,
    },
    {
      id: 'apply', label: 'Apply to the selected timing parts',
      when: (_s, c) => c.selection.some(p => p.type === 'res' || p.type === 'cap'),
      ops: (_s, r, c) => {
        const mono = !!r.extra.mono;
        const res = c.selection.filter(p => p.type === 'res').sort((a, b) => a.id.localeCompare(b.id));
        const cap = c.selection.filter(p => p.type === 'cap').sort((a, b) => a.id.localeCompare(b.id));
        const out: Op[] = [];
        if (mono) { if (res[0]) out.push({ op: 'set', id: res[0].id, key: 'r', value: r.extra.r }); }
        else { if (res[0]) out.push({ op: 'set', id: res[0].id, key: 'r', value: r.extra.ra }); if (res[1]) out.push({ op: 'set', id: res[1].id, key: 'r', value: r.extra.rb }); }
        if (cap[0]) out.push({ op: 'set', id: cap[0].id, key: 'c', value: r.extra.c });
        return out;
      },
    },
  ],
  advanced: {
    load: () => import('../adv/timer555/view'),
    defaults: defaults555,
    links: [
      { simple: 'vcc', adv: 'sup.vnom' }, { simple: 'ra', adv: 'p.ra' }, { simple: 'rb', adv: 'p.rb' }, { simple: 'rm', adv: 'p.r' },
      { simple: 'c', adv: 'p.c', toAdv: (x, _s, _a) => x }, { simple: 'f', adv: 't.f' }, { simple: 'duty', adv: 't.duty' }, { simple: 'width', adv: 't.width' }, { simple: 'vd', adv: 'p.vd' },
    ],
    choiceLinks: [{ simple: 'tab', adv: 'head.mode', map: { astable: 'astable', monostable: 'mono' } }, { simple: 'diode', adv: 'head.net', map: { plain: 'plain', diode: 'diode' } }],
  },
  related: ['led', 'opamp', 'buck'],
  source: 'NE555 datasheet (TI SLFS022): astable f = 1.44 / ((RA + 2 RB) C), monostable t = 1.1 R C. The diode across RB is the usual way to a duty under 50 %.',
};
register(def);
