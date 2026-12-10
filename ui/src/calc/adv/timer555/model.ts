// 555 timer, Advanced model (0.8.1). Exact charge / discharge: thresholds at k 2/3 Vcc and half of it (both from CONT),
// the charge heads for Vcc (or Vcc - Vd with the diode) less the current drawn from the timing node times the charging
// resistance, the discharge heads for the Thevenin voltage of RA against the discharge switch Ron, and the propagation
// delay lets the capacitor overshoot both thresholds before the output turns (TI TLC555 SLFS043K eq. 8 makes the same
// corrections). With Ron, delay and node current at zero this is exactly the datasheet 0.693 R C (TI NE555 SLFS022K).
import { eng, pct, clamp, range, sp, rto, nearest, DIEL, cDrift, stdVolt, type Chk, worstOf } from '../timing/common';
import { rng, gauss, verdict } from '../plot';

import { CHIPS, type Chip } from './data';
export { CHIPS, chipLoad, defaults555, type Chip } from './data';

export function m555(designParameters: any, environment: any): any {
  const supplyVoltage = environment.vcc, upperThreshold = 2 / 3 * supplyVoltage, lowerThreshold = upperThreshold / 2, propagationDelay = environment.td, timingCapacitance = designParameters.c;
  if (designParameters.mono) {
    const timingResistance = designParameters.r, asymptoticHighVoltage = supplyVoltage - environment.inode * timingResistance;
    if (asymptoticHighVoltage <= upperThreshold) return { stuck: 'high', Vth: upperThreshold, Vtl: lowerThreshold, Vinf: asymptoticHighVoltage };
    const pulseWidth = timingResistance * timingCapacitance * Math.log(asymptoticHighVoltage / (asymptoticHighVoltage - upperThreshold)) + propagationDelay, capacitorHighVoltage = asymptoticHighVoltage - (asymptoticHighVoltage - upperThreshold) * Math.exp(-propagationDelay / (timingResistance * timingCapacitance));
    return { tw: pulseWidth, T: pulseWidth, q: pulseWidth, Vth: upperThreshold, Vtl: lowerThreshold, vH: capacitorHighVoltage, vL: 0, Vinf: asymptoticHighVoltage, Rc: timingResistance };
  }
  const chargeResistance = designParameters.diode ? designParameters.ra : designParameters.ra + designParameters.rb, asymptoticHighVoltage = (designParameters.diode ? supplyVoltage - environment.vd : supplyVoltage) - environment.inode * chargeResistance;
  const dischargeResistance = designParameters.rb + designParameters.ra * environment.ron / (designParameters.ra + environment.ron), asymptoticLowVoltage = supplyVoltage * environment.ron / (designParameters.ra + environment.ron) - environment.inode * dischargeResistance;
  if (asymptoticHighVoltage <= upperThreshold) return { stuck: 'high', Vth: upperThreshold, Vtl: lowerThreshold, Vinf: asymptoticHighVoltage, Vfl: asymptoticLowVoltage };
  if (asymptoticLowVoltage >= lowerThreshold) return { stuck: 'low', Vth: upperThreshold, Vtl: lowerThreshold, Vinf: asymptoticHighVoltage, Vfl: asymptoticLowVoltage };
  const capacitorHighVoltage = asymptoticHighVoltage - (asymptoticHighVoltage - upperThreshold) * Math.exp(-propagationDelay / (chargeResistance * timingCapacitance)), capacitorLowVoltage = asymptoticLowVoltage + (lowerThreshold - asymptoticLowVoltage) * Math.exp(-propagationDelay / (dischargeResistance * timingCapacitance));
  const highTime = chargeResistance * timingCapacitance * Math.log((asymptoticHighVoltage - capacitorLowVoltage) / (asymptoticHighVoltage - upperThreshold)) + propagationDelay, lowTime = dischargeResistance * timingCapacitance * Math.log((capacitorHighVoltage - asymptoticLowVoltage) / (lowerThreshold - asymptoticLowVoltage)) + propagationDelay, period = highTime + lowTime;
  return { tH: highTime, tL: lowTime, T: period, f: 1 / period, q: 1 / period, duty: highTime / period, Vth: upperThreshold, Vtl: lowerThreshold, vH: capacitorHighVoltage, vL: capacitorLowVoltage, Vinf: asymptoticHighVoltage, Vfl: asymptoticLowVoltage, Rc: chargeResistance, Rd: dischargeResistance };
}
/** the textbook form: 0.693 R C, ln((2/3 Vcc - Vd) / (1/3 Vcc - Vd)) with the diode, 1.1 R C */
export function simple555(designParameters: any, supplyVoltage: number, diodeVoltage: number): any {
  if (designParameters.mono) return { q: 1.1 * designParameters.r * designParameters.c };
  const chargeLogFactor = designParameters.diode ? Math.log((supplyVoltage * 2 / 3 - diodeVoltage) / (supplyVoltage / 3 - diodeVoltage)) : Math.LN2;
  const highTime = (designParameters.diode ? chargeLogFactor * designParameters.ra : Math.LN2 * (designParameters.ra + designParameters.rb)) * designParameters.c, lowTime = Math.LN2 * designParameters.rb * designParameters.c;
  return { q: 1 / (highTime + lowTime), tH: highTime, tL: lowTime, duty: highTime / (highTime + lowTime) };
}
export function env555(state: any, options: any = {}) {
  const temperatureC = options.T ?? state.sup.tnom, chip = CHIPS[state.head.chip];
  const leakage = state.p.diel === 'elec' ? state.p.leak * 1e-6 * Math.pow(2, (temperatureC - 25) / 10) * (options.leakMax ? 1 : 0.1) : 0;
  return { vcc: options.vcc ?? state.sup.vnom, ron: state.chip.ron, td: state.chip.td, inode: state.chip.ith * (options.ithMax ? 1 : chip.ithT / chip.ith) + leakage, vd: state.p.vd + state.p.vdtc * (temperatureC - 25) };
}
export function at555(state: any, baseParameters: any, options: any = {}): any {
  const temperatureC = options.T ?? state.sup.tnom, resistanceFactor = 1 + state.p.rtc * 1e-6 * (temperatureC - 25), capacitanceFactor = 1 + cDrift(state.p.diel, temperatureC, options.cs || 0);
  const designParameters = { ...baseParameters, ra: baseParameters.ra * resistanceFactor * (options.kA ?? options.kR ?? 1), rb: baseParameters.rb * resistanceFactor * (options.kB ?? options.kR ?? 1), r: baseParameters.r * resistanceFactor * (options.kR ?? 1), c: baseParameters.c * capacitanceFactor * (options.kC ?? 1) };
  const simulationResult = m555(designParameters, env555(state, options));
  if (simulationResult.stuck) return simulationResult;
  const chipFrequencyFactor = 1 + (options.ce || 0) * (state.chip.err / 100 + state.chip.tc * 1e-6 * Math.abs(temperatureC - 25) + state.chip.sv / 100 * Math.abs((options.vcc ?? state.sup.vnom) - state.sup.vnom));
  return { ...simulationResult, q: designParameters.mono ? simulationResult.tw * chipFrequencyFactor : simulationResult.f / chipFrequencyFactor, chipF: chipFrequencyFactor };
}
/** the E6 capacitor that puts the main resistor near 10 kΩ (bipolar) or 100 kΩ (CMOS) */
export function autoC(state: any): number {
  const nominalResistance = CHIPS[state.head.chip].tech === 'bipolar' ? 10e3 : 100e3, isMonostable = state.head.mode === 'mono';
  const targetTimingSeconds = isMonostable ? state.t.width / 1.1 : (1 - clamp(state.t.duty, 1, 99) / 100) / state.t.f / Math.LN2;
  return clamp(nearest(targetTimingSeconds / nominalResistance, 'E6'), 100e-12, 1000e-6);
}
export const cOf = (state: any) => (state.head.how === 'target' && state.t.cm === 'auto' ? autoC(state) : state.p.c);
/** invert the exact model for a target (fixed point on Rc and Rd) */
export function design555(state: any): any {
  const isMonostable = state.head.mode === 'mono', hasDiode = state.head.net === 'diode' && !isMonostable, timingCapacitance = cOf(state), environment = env555(state), propagationDelay = state.chip.td;
  if (isMonostable) {
    let timingResistance = state.t.width / (Math.log(3) * timingCapacitance);
    for (let iterationIndex = 0; iterationIndex < 30; iterationIndex++) { const simulationResult = m555({ mono: true, r: timingResistance, c: timingCapacitance }, environment); if (simulationResult.stuck) break; timingResistance *= (state.t.width - propagationDelay) / (simulationResult.tw - propagationDelay); }
    return { r: timingResistance, ok: state.t.width > propagationDelay * 2 };
  }
  const periodSeconds = 1 / state.t.f, dutyFraction = clamp(state.t.duty, 1, 99) / 100, highTime = dutyFraction * periodSeconds, lowTime = periodSeconds - highTime;
  if (highTime <= propagationDelay * 1.5 || lowTime <= propagationDelay * 1.5) return { ok: false, why: 'phase' };
  const diodeLogFactor = hasDiode ? Math.log((environment.vcc * 2 / 3 - environment.vd) / (environment.vcc / 3 - environment.vd)) : Math.LN2;
  let resistanceRB = lowTime / (Math.LN2 * timingCapacitance), resistanceRA = hasDiode ? highTime / (diodeLogFactor * timingCapacitance) : highTime / (Math.LN2 * timingCapacitance) - resistanceRB;
  if (!(resistanceRA > 0)) return { ok: false, why: 'duty', ra: NaN, rb: resistanceRB };
  for (let iterationIndex = 0; iterationIndex < 40; iterationIndex++) {
    const simulationResult = m555({ ra: resistanceRA, rb: resistanceRB, c: timingCapacitance, diode: hasDiode }, environment);
    if (simulationResult.stuck) return { ok: false, why: 'stuck', ra: resistanceRA, rb: resistanceRB };
    const chargeResistance = simulationResult.Rc * (highTime - propagationDelay) / (simulationResult.tH - propagationDelay), dischargeResistance = simulationResult.Rd * (lowTime - propagationDelay) / (simulationResult.tL - propagationDelay);
    resistanceRB = dischargeResistance - resistanceRA * environment.ron / (resistanceRA + environment.ron); resistanceRA = hasDiode ? chargeResistance : chargeResistance - resistanceRB;
    if (!(resistanceRA > 0) || !(resistanceRB > 0)) return { ok: false, why: 'duty', ra: resistanceRA, rb: resistanceRB };
  }
  return { ok: true, ra: resistanceRA, rb: resistanceRB };
}

export interface Solved555 { s: any; H: any; mono: boolean; diode: boolean; ch: Chip; P: any; des: any; N: any; S0: any; W: string[]; dead?: boolean; checks: Chk[]; verdict: 'ok' | 'warn' | 'bad'; [key: string]: any }
/** every number of the calculator. The state is not changed; `cUsed` is the capacitor the design picked (Auto). */
export function solve555(initialState: any): Solved555 {
  const state = { ...initialState, p: { ...initialState.p } };
  const head = state.head, isMonostable = head.mode === 'mono', hasDiode = head.net === 'diode' && !isMonostable, chip = CHIPS[head.chip] ?? CHIPS.ne555, supply = state.sup, partParameters = state.p;
  const warnings: string[] = [];
  const design = design555(initialState);
  const capacitorUsed = cOf(initialState);
  if (head.how === 'target' && state.t.cm === 'auto') partParameters.c = capacitorUsed;
  let designParameters: any;
  if (head.how === 'target' && design.ok !== false) designParameters = isMonostable ? { mono: isMonostable, r: nearest(design.r, partParameters.ser), c: capacitorUsed } : { diode: hasDiode, ra: nearest(design.ra, partParameters.ser), rb: nearest(design.rb, partParameters.ser), c: capacitorUsed };
  else designParameters = isMonostable ? { mono: isMonostable, r: partParameters.r, c: partParameters.c } : { diode: hasDiode, ra: partParameters.ra, rb: partParameters.rb, c: partParameters.c };
  if (head.how === 'target' && design.ok === false) warnings.push(design.why === 'duty' ? `Duty ${state.t.duty} % is below the 50 % minimum of RA + RB: C charges through both resistors while the output is high. Select Diode across RB, or design for ${100 - state.t.duty} % and invert the output. The parts below are the typed RA and RB.` : `The target needs phases shorter than a few propagation delays (${eng(state.chip.td, 's')}). Lower the frequency or use a faster CMOS part. The parts below are the typed values.`);
  const timingResult = at555(state, designParameters);
  const nominalDiodeVoltage = partParameters.vd + partParameters.vdtc * (supply.tnom - 25);
  const simpleResult = simple555(designParameters, supply.vnom, nominalDiodeVoltage);
  const solvedModel: any = { s: state, H: head, mono: isMonostable, diode: hasDiode, ch: chip, P: designParameters, des: design, N: timingResult, S0: simpleResult, W: warnings, cUsed: capacitorUsed };
  if (timingResult.stuck) {
    warnings.push(timingResult.stuck === 'high' ? `C settles at ${eng(timingResult.Vinf, 'V')} and never reaches the ${eng(timingResult.Vth, 'V')} threshold: threshold-pin current plus capacitor leakage drop too much across the timing resistor. Use a smaller resistor with a larger capacitor, a CMOS 555 or a film capacitor.` : 'C never falls to the trigger level: RA is too small against the discharge switch resistance. Raise RA.');
    solvedModel.dead = true; solvedModel.checks = []; solvedModel.verdict = 'bad'; return solvedModel;
  }
  solvedModel.q = timingResult.q; solvedModel.qS = simpleResult.q; solvedModel.simpleErr = simpleResult.q / timingResult.q - 1;
  /* worst-case corners: R and C at their limits, temperature, supply, the chip's own spread, leakage at its maximum */
  const resistanceTolerance = partParameters.rtol / 100, capacitanceTolerance = partParameters.ctol / 100, temperaturesC = [supply.tmin, supply.tnom, supply.tmax], supplyVoltages = [supply.vmin, supply.vnom, supply.vmax];
  let minimumQ = Infinity, maximumQ = -Infinity, minimumDuty = 1, maximumDuty = 0;
  for (const resistanceFactorA of [1 - resistanceTolerance, 1 + resistanceTolerance]) for (const resistanceFactorB of [1 - resistanceTolerance, 1 + resistanceTolerance]) for (const capacitanceFactor of [1 - capacitanceTolerance, 1 + capacitanceTolerance]) for (const temperatureC of temperaturesC) for (const supplyVoltage of supplyVoltages) for (const chipErrorFactor of [-1, 1]) for (const capacitanceDrift of [-1, 1]) {
    const cornerResult = at555(state, designParameters, { kA: resistanceFactorA, kB: resistanceFactorB, kR: resistanceFactorA, kC: capacitanceFactor, T: temperatureC, vcc: supplyVoltage, ce: chipErrorFactor, cs: capacitanceDrift, ithMax: true, leakMax: true });
    if (cornerResult.stuck) { minimumQ = 0; continue; }
    minimumQ = Math.min(minimumQ, cornerResult.q); maximumQ = Math.max(maximumQ, cornerResult.q);
    if (!isMonostable) { minimumDuty = Math.min(minimumDuty, cornerResult.duty); maximumDuty = Math.max(maximumDuty, cornerResult.duty); }
  }
  Object.assign(solvedModel, { qmin: minimumQ, qmax: maximumQ, dmin: minimumDuty, dmax: maximumDuty });
  /* one-at-a-time budget (fraction of the nominal result) */
  const deviation = (cornerOptions: any) => { const simulationResult = at555(state, designParameters, cornerOptions); return simulationResult.stuck ? NaN : simulationResult.q / timingResult.q - 1; };
  const largerMagnitude = (left: number, right: number) => (Math.abs(left) > Math.abs(right) ? left : right);
  solvedModel.bud = [
    ['Resistor tolerance ±' + partParameters.rtol + ' %', largerMagnitude(deviation({ kA: 1 + resistanceTolerance, kB: 1 + resistanceTolerance, kR: 1 + resistanceTolerance }), deviation({ kA: 1 - resistanceTolerance, kB: 1 - resistanceTolerance, kR: 1 - resistanceTolerance }))],
    ['Capacitor tolerance ±' + partParameters.ctol + ' %', largerMagnitude(deviation({ kC: 1 + capacitanceTolerance }), deviation({ kC: 1 - capacitanceTolerance }))],
    [`Chip initial error (${chip.errKind} ${state.chip.err} %)`, state.chip.err / 100],
    [`Parts over ${supply.tmin} to ${supply.tmax} °C`, largerMagnitude(deviation({ T: supply.tmin, cs: 1 }), deviation({ T: supply.tmax, cs: -1 }))],
    [`Chip drift ${state.chip.tc} ppm/°C`, state.chip.tc * 1e-6 * Math.max(Math.abs(supply.tmin - 25), Math.abs(supply.tmax - 25))],
    [`Chip supply ${state.chip.sv} %/V`, state.chip.sv / 100 * Math.max(supply.vmax - supply.vnom, supply.vnom - supply.vmin)],
    ['Supply via the circuit' + (hasDiode ? ' (diode drop)' : ''), largerMagnitude(deviation({ vcc: supply.vmin }), deviation({ vcc: supply.vmax }))],
    [partParameters.diel === 'elec' ? 'Leakage and pin current (max)' : 'Threshold pin current (max)', deviation({ ithMax: true, leakMax: true })],
  ] as [string, number][];
  solvedModel.sum = solvedModel.bud.reduce((sum: number, budgetEntry: any) => sum + (isFinite(budgetEntry[1]) ? Math.abs(budgetEntry[1]) : 0), 0);
  solvedModel.rss = Math.sqrt(solvedModel.bud.reduce((sum: number, budgetEntry: any) => sum + (isFinite(budgetEntry[1]) ? budgetEntry[1] ** 2 : 0), 0));
  /* Monte Carlo at nominal supply and temperature: each resistor, the capacitor and the chip drawn on their own */
  const randomSource = rng(555), monteCarloResults: number[] = [];
  const chipSigma = chip.errKind === 'max' ? state.chip.err / 300 : state.chip.err / 100;
  for (let sampleIndex = 0; sampleIndex < 2500; sampleIndex++) {
    const resistanceFactorA = 1 + resistanceTolerance / 3 * gauss(randomSource), resistanceFactorB = 1 + resistanceTolerance / 3 * gauss(randomSource), capacitanceFactor = 1 + capacitanceTolerance / 3 * gauss(randomSource), chipErrorFactor = chipSigma * gauss(randomSource);
    const variedParameters = { ...designParameters, ra: designParameters.ra * resistanceFactorA, rb: designParameters.rb * resistanceFactorB, r: designParameters.r * resistanceFactorA, c: designParameters.c * capacitanceFactor }, simulationResult = m555(variedParameters, env555(state));
    if (!simulationResult.stuck) monteCarloResults.push((isMonostable ? simulationResult.tw * (1 + chipErrorFactor) : simulationResult.f / (1 + chipErrorFactor)) / timingResult.q - 1);
  }
  monteCarloResults.sort((left, right) => left - right);
  solvedModel.mc = monteCarloResults; solvedModel.mcSig = Math.sqrt(monteCarloResults.reduce((sum, value) => sum + value * value, 0) / monteCarloResults.length);
  /* chip-level numbers */
  const nominalSupplyVoltage = supply.vnom;
  solvedModel.rmax = (supply.vmin / 3) / (2 * state.chip.ith);              // TI SLFS022K note: R <= 3.4 Mohm at 5 V, 10 Mohm at 15 V for 250 nA
  solvedModel.rsum = isMonostable ? designParameters.r : designParameters.ra + designParameters.rb;
  solvedModel.idis = isMonostable ? supply.vmax / designParameters.r : supply.vmax / designParameters.ra;
  solvedModel.raMin = supply.vmax / chip.idis;
  solvedModel.iq = chip.tech === 'bipolar' ? state.chip.iq * (1 + (nominalSupplyVoltage - 5) * 0.233) : state.chip.iq * Math.sqrt(nominalSupplyVoltage / 5);
  const operatingFrequency = isMonostable ? 1 / state.out.trigP : timingResult.f;
  solvedModel.idyn = chip.cpd * nominalSupplyVoltage * operatingFrequency;
  const loadCurrent = state.out.iload, outputDrop = chip.tech === 'bipolar' ? 1.4 + 1 * loadCurrent + 20 * loadCurrent * loadCurrent : loadCurrent * state.chip.roh;
  solvedModel.drop = outputDrop;
  solvedModel.voh = nominalSupplyVoltage - outputDrop;
  const highSideDuty = isMonostable ? timingResult.tw / state.out.trigP : timingResult.duty;
  solvedModel.pchip = nominalSupplyVoltage * (solvedModel.iq + solvedModel.idyn) + loadCurrent * outputDrop * highSideDuty;
  solvedModel.tj = supply.tmax + solvedModel.pchip * state.chip.theta;
  solvedModel.isup = solvedModel.iq + solvedModel.idyn + loadCurrent * highSideDuty + (isMonostable ? 0 : supply.vnom / designParameters.ra * (1 - timingResult.duty));
  solvedModel.recovery = isMonostable ? 4.6 * state.chip.ron * designParameters.c : 0;
  solvedModel.leakErr = deviation({ ithMax: true, leakMax: true });
  solvedModel.maxPhase = isMonostable ? timingResult.tw : Math.min(timingResult.tH, timingResult.tL);
  /* checks */
  const checks: Chk[] = [];
  const supplyInRange = supply.vmin >= chip.vmin && supply.vmax <= chip.vmax;
  checks.push(['Supply vs chip range', `${eng(supply.vmin, 'V')} to ${eng(supply.vmax, 'V')}`, `${chip.name} ${chip.vmin} to ${chip.vmax} V`, supplyInRange ? 'ok' : 'bad', supplyInRange ? 'OK' : 'outside']);
  checks.push([isMonostable ? 'R vs the threshold current' : 'RA + RB vs the threshold current', eng(solvedModel.rsum, 'Ω'), `max ${eng(solvedModel.rmax, 'Ω')} at Vcc min`, verdict(solvedModel.rmax / solvedModel.rsum, 2, 1), rto(solvedModel.rmax / solvedModel.rsum)]);
  if (!isMonostable) checks.push(['Discharge current, RA', eng(solvedModel.idis, 'A'), `≤ ${eng(chip.idis, 'A')} (RA ≥ ${eng(solvedModel.raMin, 'Ω')})`, verdict(chip.idis / solvedModel.idis, 1, 0.8), rto(chip.idis / solvedModel.idis)]);
  if (!isMonostable) checks.push(['Frequency vs chip limit', eng(timingResult.f, 'Hz'), `${chip.name} ${chip.tech === 'bipolar' ? 'keep ≤' : 'max'} ${eng(state.chip.fmax, 'Hz')}`, verdict(state.chip.fmax / timingResult.f, 2, 1), rto(state.chip.fmax / timingResult.f)]);
  checks.push(['Shortest phase vs delay', eng(solvedModel.maxPhase, 's'), `delay ${eng(state.chip.td, 's')}`, verdict(solvedModel.maxPhase / state.chip.td, 100, 20), rto(solvedModel.maxPhase / state.chip.td, 0)]);
  checks.push(['Textbook formula error', isMonostable ? eng(simpleResult.q, 's') : eng(simpleResult.q, 'Hz'), `exact ${isMonostable ? eng(timingResult.q, 's') : eng(timingResult.q, 'Hz')}`, verdict(1 / Math.max(Math.abs(solvedModel.simpleErr), 1e-9), 100, 20), sp(solvedModel.simpleErr, 1)]);
  checks.push([partParameters.diel === 'elec' ? 'Leakage and pin current' : 'Threshold pin current', eng(env555(state, { ithMax: true, leakMax: true }).inode, 'A'), 'timing shift', verdict(1 / Math.max(Math.abs(solvedModel.leakErr), 1e-9), 200, 50), sp(solvedModel.leakErr, 2)]);
  const dielectricStable = partParameters.diel === 'c0g' || partParameters.diel === 'film';
  checks.push(['Timing capacitor dielectric', DIEL[partParameters.diel].name, DIEL[partParameters.diel].tc, dielectricStable ? 'ok' : 'warn', dielectricStable ? 'OK' : 'drifts']);
  const worstCaseError = Math.max(Math.abs(solvedModel.qmin / timingResult.q - 1), Math.abs(solvedModel.qmax / timingResult.q - 1));
  checks.push(['Worst case vs accuracy', `${sp(solvedModel.qmin / timingResult.q - 1, 1)} / ${sp(solvedModel.qmax / timingResult.q - 1, 1)}`, `accuracy ±${state.t.acc} %`, verdict(state.t.acc / 100 / Math.max(worstCaseError, 1e-12), 1, 0.7), worstCaseError <= state.t.acc / 100 ? 'OK' : 'too wide']);
  checks.push(['Output high at load', eng(solvedModel.voh, 'V'), `${eng(loadCurrent, 'A')} out, min ${eng(state.out.vohMin, 'V')}`, verdict(solvedModel.voh / state.out.vohMin, 1.05, 1), solvedModel.voh >= state.out.vohMin ? 'OK' : 'low']);
  checks.push(['Chip temperature', `${solvedModel.tj.toFixed(0)} °C`, `${eng(solvedModel.pchip, 'W')} at ${supply.tmax} °C`, verdict(125 / solvedModel.tj, 1.2, 1), solvedModel.tj < 105 ? 'OK' : 'hot']);
  if (isMonostable) {
    checks.push(['Trigger width vs pulse', eng(state.out.trigW, 's'), `pulse ${eng(timingResult.tw, 's')}`, verdict(timingResult.tw / state.out.trigW, 2, 1), state.out.trigW < timingResult.tw ? 'OK' : 'stretches']);
    checks.push(['Trigger period vs pulse + recovery', eng(state.out.trigP, 's'), `≥ ${eng(timingResult.tw + solvedModel.recovery, 's')}`, verdict(state.out.trigP / (timingResult.tw + solvedModel.recovery), 1.2, 1), state.out.trigP > timingResult.tw + solvedModel.recovery ? 'OK' : 'missed']);
  }
  solvedModel.checks = checks; solvedModel.verdict = worstOf(checks);
  /* warnings: the fact, the number, the fix */
  if (!isMonostable && !hasDiode && timingResult.duty < 0.55) warnings.push(`Duty ${pct(timingResult.duty)} with RA + RB. It approaches 50 % only as RA shrinks, and RA has a minimum of ${eng(solvedModel.raMin, 'Ω')}. For a square wave use the diode across RB with RA ≈ RB, or a CMOS 555 with one resistor from the output to C.`);
  if (solvedModel.rsum > solvedModel.rmax) warnings.push(`${isMonostable ? 'R' : 'RA + RB'} = ${eng(solvedModel.rsum, 'Ω')} is above the ${eng(solvedModel.rmax, 'Ω')} limit set by the ${chip.name} threshold current (up to ${eng(state.chip.ith, 'A')}). Use a larger C with smaller resistors, or a CMOS 555 (pA pin currents).`);
  if (!isMonostable && timingResult.f > state.chip.fmax) warnings.push(`${eng(timingResult.f, 'Hz')} is above the ${chip.name} limit of ${eng(state.chip.fmax, 'Hz')}. The delays add to every phase. Use the ${timingResult.f > 1e6 ? 'LMC555 (3 MHz)' : 'TLC555 (2.1 MHz typ)'}.`);
  if (Math.abs(solvedModel.simpleErr) > 0.02) warnings.push(`0.693 R C is ${sp(solvedModel.simpleErr, 1)} off here (delays ${eng(state.chip.td, 's')}, discharge switch ${eng(state.chip.ron, 'Ω')}${hasDiode ? ', diode drop' : ''}). The results above include these.`);
  if (hasDiode && Math.abs(solvedModel.bud[6][1]) > 0.005) warnings.push(`With the diode across RB, f moves ${sp(solvedModel.bud[6][1], 1)} over the supply range and drifts with the diode drop (−2 mV/°C), because C charges toward Vcc − Vd. Use a Schottky diode, a higher supply, or a second diode in series with RB so both phases see the same drop.`);
  if (designParameters.c < 1e-9) warnings.push(`C = ${eng(designParameters.c, 'F')} is close to the pin and board capacitance (about 5 pF${chip.name === 'TLC555' ? ', TLC555 2 pF per pin' : ''}), which adds about ${pct(5e-12 / designParameters.c, 0)} to C. Use 1 nF or more with larger resistors.`);
  if (partParameters.diel === 'x7r') warnings.push('X7R drifts up to ±15 % over temperature and loses capacitance with DC bias, and the timing follows it. Use C0G up to about 100 nF and PP film above.');
  if (partParameters.diel === 'elec') warnings.push(`Aluminium electrolytics leak (spec ${eng(partParameters.leak * 1e-6, 'A')}, doubling every 10 °C) and age. For long times use a film capacitor and a large R with a CMOS 555, or a counter (CD4060) dividing a shorter time.`);
  if (solvedModel.verdict !== 'bad' && solvedModel.tj > 105) warnings.push(`Tj ${solvedModel.tj.toFixed(0)} °C with this load. Drive the load through a transistor.`);
  return solvedModel as Solved555;
}

/** the plotted waveform points of two periods (astable) or one trigger (monostable); times in seconds */
export function wave555(solvedModel: Solved555) {
  const timingResult = solvedModel.N, designParameters = solvedModel.P, supplyVoltage = solvedModel.s.sup.vnom, lowOutputVoltage = 0.1, capacitorPoints: [number, number][] = [], outputPoints: [number, number][] = [], triggerPoints: [number, number][] = [];
  if (solvedModel.mono) {
    const pulseWidth = timingResult.tw, span = pulseWidth * 1.8, pulseStart = pulseWidth * 0.12, timingCapacitance = designParameters.c, timingTau = designParameters.r * timingCapacitance;
    for (let sampleIndex = 0; sampleIndex <= 400; sampleIndex++) {
      const timeSeconds = span * sampleIndex / 400; let capacitorVoltage = 0;
      if (timeSeconds >= pulseStart && timeSeconds < pulseStart + pulseWidth) capacitorVoltage = timingResult.Vinf - timingResult.Vinf * Math.exp(-(timeSeconds - pulseStart) / timingTau);
      else if (timeSeconds >= pulseStart + pulseWidth) capacitorVoltage = timingResult.vH * Math.exp(-(timeSeconds - pulseStart - pulseWidth) / Math.max(solvedModel.s.chip.ron * timingCapacitance, span / 1e5));
      capacitorPoints.push([timeSeconds, capacitorVoltage]); outputPoints.push([timeSeconds, timeSeconds >= pulseStart && timeSeconds < pulseStart + pulseWidth ? solvedModel.voh : lowOutputVoltage]); triggerPoints.push([timeSeconds, timeSeconds >= pulseStart && timeSeconds < pulseStart + solvedModel.s.out.trigW ? 0.05 : supplyVoltage]);
    }
    return { cap: capacitorPoints, out: outputPoints, trg: triggerPoints, span, marks: { pulse: pulseStart + pulseWidth } };
  }
  const periodSeconds = timingResult.T, span = 2.15 * periodSeconds, chargeTau = timingResult.Rc * designParameters.c, dischargeTau = timingResult.Rd * designParameters.c;
  for (let sampleIndex = 0; sampleIndex <= 500; sampleIndex++) {
    const timeSeconds = span * sampleIndex / 500, phaseSeconds = timeSeconds % periodSeconds, outputHigh = phaseSeconds < timingResult.tH;
    capacitorPoints.push([timeSeconds, outputHigh ? timingResult.Vinf - (timingResult.Vinf - timingResult.vL) * Math.exp(-phaseSeconds / chargeTau) : timingResult.Vfl + (timingResult.vH - timingResult.Vfl) * Math.exp(-(phaseSeconds - timingResult.tH) / dischargeTau)]);
    outputPoints.push([timeSeconds, outputHigh ? solvedModel.voh : lowOutputVoltage]);
  }
  return { cap: capacitorPoints, out: outputPoints, trg: triggerPoints, span, marks: { pulse: 0 } };
}
export const stdCapV = (solvedModel: Solved555) => stdVolt(2 * solvedModel.s.sup.vmax);
export { range };
