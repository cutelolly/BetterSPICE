// The junction diode of crates/bs-engine/src/devices/semi/diode.rs (ngspice level 1: diosetup.c defaults, diotemp.c
// DIOtempUpdate, dioload.c), line for line, for the JS fallback's `diode`: IS/JS, JSW/ISW + NS, N, RS (+TRS/TRS2),
// BV/IBV/NBV (+TCV, the knee matched to IBV), IKF, IKR, IKP, ISR/NR with the generation factor, JTUN/JTUNSW/NTUN/XTITUN/KEG,
// CJO/VJ/M/FC, CJP/PHP/MJSW/FCS, TT (+TTT1/TTT2), TM1/TM2, TLEV 0/1/2, TLEVC 0/1, EG/GAP1/GAP2/XTI, CTA/CTP/TPB/TPHP,
// AREA, PJ, the instance multiplier `mult`, TNOM, instance TEMP/DTEMP, VP soft reverse recovery (the node QP of ngspice 47). Before (MD1) the JS diode had IS, N, RS, BV, IBV,
// CJO, VJ, M (clamped to 0.9), FC and TT at 27 C only: a vendor card with TNOM, ISR, IKF, AREA or a multiplier ran another
// diode than the WASM engine's.

const EULER_NUMBER = Math.E, SQRT_TWO = Math.SQRT2;
const CHARGE = 1.6021766208e-19, BOLTZ = 1.38064852e-23, KOQ = BOLTZ / CHARGE, CTOK = 273.15, REFTEMP = 27 + CTOK, EPSMIN = 1e-28;
/** semi.rs MAX_EXP_ARG */
const MAX_EXP_ARG = 709;
const clampedExp = (exponent: number) => Math.exp(Math.min(exponent, MAX_EXP_ARG));

type ParameterMap = Record<string, unknown>;
/** semi.rs Pr: the first of `keys` that is given as a number */
function readNumericParam(parameters: ParameterMap, keys: string[]): number | undefined {
  for (const key of keys) {
    const rawValue = parameters[key];
    if (rawValue === undefined || rawValue === null || (typeof rawValue === 'string' && rawValue.trim() === '')) continue;
    const numericValue = typeof rawValue === 'number' ? rawValue : Number(rawValue);
    if (Number.isFinite(numericValue)) return numericValue;
  }
  return undefined;
}
const numericParamOrDefault = (parameters: ParameterMap, keys: string[], defaultValue: number) => readNumericParam(parameters, keys) ?? defaultValue;

/** diode.rs DioT: the temperature-adjusted instance values */
export interface DioT {
  vt: number; tsat: number; tsatsw: number; ttun: number; ttunsw: number; trec: number; tgrad: number;
  tjctcap: number; tjctpot: number; tjctswcap: number; tjctswpot: number; tf1: number; tdepcap: number; tf1sw: number; tdepswcap: number;
  tvcrit: number; tbv: number | null; ttt: number; gspr: number; tf2: number; tf3: number; tf2sw: number; tf3sw: number;
  ikf: number | null; ikr: number | null; ikp: number | null;
}

/** diode.rs DiodeModel (`null` = not given, as ngspice's given flags) */
export class DioModel {
  is = 1e-14; n = 1; rs = 0; bv: number | null = null; ibv = 1e-3; nbv: number | null = null;
  cj0 = 0; vj = 1; m = 0.5; fc = 0.5; tt = 0; jsw: number | null = null; ns: number | null = null;
  cjp = 0; php = 1; mjsw = 0.33; fcs = 0.5; ikf: number | null = null; ikr: number | null = null; ikp: number | null = null;
  isr: number | null = null; nr = 2; jtun: number | null = null; jtunsw: number | null = null; ntun = 30; xtitun = 3; keg = 1;
  area = 1; pj = 0; mult = 1; tlev = 0; tlevc = 0; eg = 1.11; gap1 = 7.02e-4; gap2 = 1108; xti = 3; cta = 0; ctp = 0; tpb = 0; tphp = 0;
  trs = 0; trs2 = 0; tm1 = 0; tm2 = 0; ttt1 = 0; ttt2 = 0; tcv = 0; vp = 0; tnom: number | null = null; temp: number | null = null; dtemp = 0;

  /** diode.rs from_pr: the part's parameters by ngspice name, with `is` (a datasheet Vf already solved by the caller) */
  static from(parameters: ParameterMap, initialSaturationCurrent: number, initialEmissionCoefficient: number, initialResistance: number): DioModel {
    const model = new DioModel();
    model.n = numericParamOrDefault(parameters, ['n'], initialEmissionCoefficient);
    model.tlev = Math.trunc(numericParamOrDefault(parameters, ['tlev'], 0));
    const breakdownVoltage = readNumericParam(parameters, ['bv', 'vb', 'vrb', 'var']);
    model.bv = breakdownVoltage !== undefined && Number.isFinite(breakdownVoltage) && breakdownVoltage < 1e30 ? breakdownVoltage : null;
    const readKneeCurrent = (keys: string[]) => { const current = readNumericParam(parameters, keys); return current !== undefined && current >= EPSMIN ? current : null; };
    model.is = initialSaturationCurrent; model.rs = numericParamOrDefault(parameters, ['rs'], initialResistance);
    model.ibv = numericParamOrDefault(parameters, ['ibv', 'ib'], 1e-3); model.nbv = readNumericParam(parameters, ['nbv', 'nz']) ?? null;
    model.cj0 = numericParamOrDefault(parameters, ['cjo', 'cj0', 'cj'], 0); model.vj = numericParamOrDefault(parameters, ['vj', 'pb'], 1); model.m = numericParamOrDefault(parameters, ['m', 'mj'], 0.5); if (model.m === 1) model.m = 1 - 1e-9; model.fc = numericParamOrDefault(parameters, ['fc'], 0.5); model.tt = numericParamOrDefault(parameters, ['tt'], 0);
    model.jsw = readNumericParam(parameters, ['jsw', 'isw']) ?? null; model.ns = readNumericParam(parameters, ['ns']) ?? null;
    model.cjp = numericParamOrDefault(parameters, ['cjp', 'cjsw'], 0); model.php = numericParamOrDefault(parameters, ['php', 'vjsw'], 1); model.mjsw = numericParamOrDefault(parameters, ['mjsw'], 0.33); model.fcs = numericParamOrDefault(parameters, ['fcs'], 0.5);
    model.ikf = readKneeCurrent(['ikf', 'ik']); model.ikr = readKneeCurrent(['ikr']); model.ikp = readKneeCurrent(['ikp']);
    model.isr = readNumericParam(parameters, ['isr']) ?? null; model.nr = numericParamOrDefault(parameters, ['nr'], 2);
    model.jtun = readNumericParam(parameters, ['jtun']) ?? null; model.jtunsw = readNumericParam(parameters, ['jtunsw']) ?? null; model.ntun = numericParamOrDefault(parameters, ['ntun'], 30); model.xtitun = numericParamOrDefault(parameters, ['xtitun'], 3); model.keg = numericParamOrDefault(parameters, ['keg'], 1);
    model.area = numericParamOrDefault(parameters, ['area'], 1); model.pj = numericParamOrDefault(parameters, ['pj', 'perim'], 0); model.mult = numericParamOrDefault(parameters, ['mult'], 1);
    model.tlevc = Math.trunc(numericParamOrDefault(parameters, ['tlevc'], 0));
    model.eg = numericParamOrDefault(parameters, ['eg'], model.tlev === 2 ? 1.16 : 1.11); model.gap1 = numericParamOrDefault(parameters, ['gap1'], 7.02e-4); model.gap2 = numericParamOrDefault(parameters, ['gap2'], 1108); model.xti = numericParamOrDefault(parameters, ['xti'], 3);
    model.cta = numericParamOrDefault(parameters, ['cta', 'ctc'], 0); model.ctp = numericParamOrDefault(parameters, ['ctp'], 0); model.tpb = numericParamOrDefault(parameters, ['tpb', 'tvj'], 0); model.tphp = numericParamOrDefault(parameters, ['tphp'], 0);
    model.trs = numericParamOrDefault(parameters, ['trs', 'trs1'], 0); model.trs2 = numericParamOrDefault(parameters, ['trs2'], 0); model.tm1 = numericParamOrDefault(parameters, ['tm1'], 0); model.tm2 = numericParamOrDefault(parameters, ['tm2'], 0);
    model.ttt1 = numericParamOrDefault(parameters, ['ttt1'], 0); model.ttt2 = numericParamOrDefault(parameters, ['ttt2'], 0); model.tcv = numericParamOrDefault(parameters, ['tcv', 'tbv1'], 0); model.vp = numericParamOrDefault(parameters, ['vp'], 0);
    const nominalTemperatureCelsius = readNumericParam(parameters, ['tnom', 'tref']); model.tnom = nominalTemperatureCelsius === undefined ? null : nominalTemperatureCelsius + CTOK;
    const instanceTemperatureCelsius = readNumericParam(parameters, ['temp']); model.temp = instanceTemperatureCelsius === undefined ? null : instanceTemperatureCelsius + CTOK;
    model.dtemp = numericParamOrDefault(parameters, ['dtemp'], 0);
    return model;
  }
  tempK() { return this.temp ?? REFTEMP + this.dtemp; }
  hasCharge() { return this.cj0 !== 0 || this.tt !== 0 || this.cjp !== 0; }
  /** diode.rs revrec: soft reverse recovery on (VP non-zero, the temperature-adjusted TT non-zero) */
  revrec(thermal: DioT) { return this.vp !== 0 && thermal.ttt !== 0; }

  /** diode.rs temp_update (ngspice DIOtempUpdate) */
  tempUpdate(relativeTolerance: number): DioT {
    const temperature = this.tempK(), nominalTemperature = this.tnom ?? REFTEMP;
    const effectiveArea = this.area * this.mult, effectivePerimeter = this.pj * this.mult;
    const saturationCurrent = Math.max(this.is, EPSMIN), sidewallEmissionCoefficient = this.ns ?? 1, sidewallSaturationCurrent = this.jsw ?? 0;
    const vt = KOQ * temperature, vte = this.n * vt, vts = sidewallEmissionCoefficient * vt, vtt = this.ntun * vt, vtr = this.nr * vt, vtnom = KOQ * nominalTemperature;
    const temperatureDelta = temperature - nominalTemperature, logTemperatureRatio = Math.log(temperature / nominalTemperature);
    const temperatureScaling = 1 + this.tm1 * temperatureDelta + this.tm2 * temperatureDelta * temperatureDelta, tgrad = this.m * temperatureScaling, tgradsw = this.mjsw * temperatureScaling;
    const [egfet, egfet1] = this.tlev === 0 || this.tlev === 1
      ? [1.16 - (7.02e-4 * temperature * temperature) / (temperature + 1108), 1.16 - (7.02e-4 * nominalTemperature * nominalTemperature) / (nominalTemperature + 1108)]
      : [this.eg - (this.gap1 * temperature * temperature) / (temperature + this.gap2), this.eg - (this.gap1 * nominalTemperature * nominalTemperature) / (nominalTemperature + this.gap2)];
    const fact2 = temperature / REFTEMP;
    const arg = -egfet / (2 * BOLTZ * temperature) + 1.1150877 / (BOLTZ * (REFTEMP + REFTEMP));
    const pbfact = -2 * vt * (1.5 * Math.log(fact2) + CHARGE * arg);
    const arg1 = -egfet1 / (BOLTZ * 2 * nominalTemperature) + 1.1150877 / (2 * BOLTZ * REFTEMP);
    const fact1 = nominalTemperature / REFTEMP;
    const pbfact1 = -2 * vtnom * (1.5 * Math.log(fact1) + CHARGE * arg1);
    const jcap = this.cj0 * effectiveArea, jswcap = this.cjp * effectivePerimeter;
    let tjctcap = 0, tjctpot = 0, tjctswcap = 0, tjctswpot = 0;
    if (this.tlevc === 0) {
      const pbo = (this.vj - pbfact1) / fact1, gmaold = (this.vj - pbo) / pbo;
      tjctcap = jcap / (1 + tgrad * (400e-6 * (nominalTemperature - REFTEMP) - gmaold));
      tjctpot = pbfact + fact2 * pbo;
      const gmanew = (tjctpot - pbo) / pbo;
      tjctcap *= 1 + tgrad * (400e-6 * (temperature - REFTEMP) - gmanew);
      const pboSw = (this.php - pbfact1) / fact1, gmaswold = (this.php - pboSw) / pboSw;
      tjctswcap = jswcap / (1 + this.mjsw * (400e-6 * (nominalTemperature - REFTEMP) - gmaswold));
      tjctswpot = pbfact + fact2 * pboSw;
      const gmaswnew = (tjctswpot - pboSw) / pboSw;
      tjctswcap *= 1 + this.mjsw * (400e-6 * (temperature - REFTEMP) - gmaswnew);
    } else if (this.tlevc === 1) {
      tjctpot = this.vj - this.tpb * (temperature - REFTEMP); tjctcap = jcap * (1 + this.cta * (temperature - REFTEMP));
      tjctswpot = this.php - this.tphp * (temperature - REFTEMP); tjctswcap = jswcap * (1 + this.ctp * (temperature - REFTEMP));
    }
    if (this.tlevc === 0 || this.tlevc === 1) { tjctpot = Math.max(tjctpot, 0.01); tjctswpot = Math.max(tjctswpot, 0.01); }
    const bandgap = this.eg;
    let tsat: number, tsatsw: number, ttun: number, ttunsw: number, trec: number;
    if (this.tlev === 0 || this.tlev === 1) {
      const normalizedTemperatureDelta = temperature / nominalTemperature - 1;
      tsat = saturationCurrent * effectiveArea * Math.exp(normalizedTemperatureDelta * bandgap / vte + this.xti / this.n * logTemperatureRatio);
      tsatsw = sidewallSaturationCurrent * effectivePerimeter * Math.exp(normalizedTemperatureDelta * bandgap / vts + this.xti / sidewallEmissionCoefficient * logTemperatureRatio);
      const tunnelingExponent = normalizedTemperatureDelta * this.keg * bandgap / vtt + this.xtitun / this.ntun * logTemperatureRatio;
      ttun = (this.jtun ?? 0) * effectiveArea * Math.exp(tunnelingExponent); ttunsw = (this.jtunsw ?? 0) * effectivePerimeter * Math.exp(tunnelingExponent);
      trec = (this.isr ?? 1e-14) * effectiveArea * Math.exp(normalizedTemperatureDelta * bandgap / vtr + this.xti / this.nr * logTemperatureRatio);
    } else {
      tsat = saturationCurrent * effectiveArea * Math.exp(egfet1 / (this.n * vtnom) - egfet / vte + this.xti / this.n * logTemperatureRatio);
      tsatsw = sidewallSaturationCurrent * effectivePerimeter * Math.exp(egfet1 / (sidewallEmissionCoefficient * vtnom) - egfet / vts + this.xti / sidewallEmissionCoefficient * logTemperatureRatio);
      const tunnelingExponent = this.keg * egfet1 / (this.ntun * vtnom) - this.keg * egfet / vtt + this.xtitun / this.ntun * logTemperatureRatio;
      ttun = (this.jtun ?? 0) * effectiveArea * Math.exp(tunnelingExponent); ttunsw = (this.jtunsw ?? 0) * effectivePerimeter * Math.exp(tunnelingExponent);
      trec = (this.isr ?? 1e-14) * effectiveArea * Math.exp(egfet1 / (this.nr * vtnom) - egfet / vtr + this.xti / this.nr * logTemperatureRatio);
    }
    const criticalFactorLog = Math.log(1 - this.fc), sidewallCriticalFactorLog = Math.log(1 - this.fcs);
    const tf1 = tjctpot * (1 - Math.exp((1 - tgrad) * criticalFactorLog)) / (1 - tgrad), tdepcap = this.fc * tjctpot;
    const tf1sw = tjctswpot * (1 - Math.exp((1 - tgradsw) * sidewallCriticalFactorLog)) / (1 - tgradsw), tdepswcap = this.fcs * tjctswpot;
    const totalSaturationCurrent = tsat + tsatsw;
    const tvcrit = vte * Math.log(vte / (SQRT_TWO * totalSaturationCurrent));
    let tbv: number | null = null;
    if (this.bv !== null) {
      const initialBreakdownVoltage = this.tlev === 0 ? this.bv - this.tcv * temperatureDelta : this.bv * (1 - this.tcv * temperatureDelta);
      const breakdownCurrent = this.mult * this.ibv, breakdownEmissionCoefficient = this.nbv ?? this.n;
      if (breakdownCurrent < totalSaturationCurrent * initialBreakdownVoltage / vt) tbv = initialBreakdownVoltage;
      else {
        const breakdownTolerance = relativeTolerance * breakdownCurrent;
        let iteratedBreakdownVoltage = initialBreakdownVoltage - breakdownEmissionCoefficient * vt * Math.log(1 + breakdownCurrent / totalSaturationCurrent);
        for (let iteration = 0; iteration < 25; iteration++) {
          iteratedBreakdownVoltage = initialBreakdownVoltage - breakdownEmissionCoefficient * vt * Math.log(breakdownCurrent / totalSaturationCurrent + 1 - iteratedBreakdownVoltage / vt);
          const computedBreakdownCurrent = totalSaturationCurrent * (Math.exp((initialBreakdownVoltage - iteratedBreakdownVoltage) / (breakdownEmissionCoefficient * vt)) - 1 + iteratedBreakdownVoltage / vt);
          if (Math.abs(computedBreakdownCurrent - breakdownCurrent) <= breakdownTolerance) break;
        }
        tbv = iteratedBreakdownVoltage;
      }
    }
    let transitTimeFactor = 1 + this.ttt1 * temperatureDelta + this.ttt2 * temperatureDelta * temperatureDelta; if (transitTimeFactor < 1e-3) transitTimeFactor = 1e-3;
    const gspr = this.rs !== 0 ? (1 / this.rs) * effectiveArea / (1 + this.trs * temperatureDelta + this.trs2 * temperatureDelta * temperatureDelta) : 0;
    return {
      vt, tsat, tsatsw, ttun, ttunsw, trec, tgrad, tjctcap, tjctpot, tjctswcap, tjctswpot, tf1, tdepcap, tf1sw, tdepswcap, tvcrit, tbv,
      ttt: this.tt * transitTimeFactor, gspr, tf2: Math.exp((1 + tgrad) * criticalFactorLog), tf3: 1 - this.fc * (1 + tgrad), tf2sw: Math.exp((1 + this.mjsw) * sidewallCriticalFactorLog), tf3sw: 1 - this.fcs * (1 + this.mjsw),
      ikf: this.ikf === null ? null : this.ikf * effectiveArea, ikr: this.ikr === null ? null : this.ikr * effectiveArea, ikp: this.ikp === null ? null : this.ikp * effectivePerimeter,
    };
  }

  /** diode.rs dc: junction current and conductance including gmin (dioload.c "compute dc current") */
  dc(thermal: DioT, diodeVoltage: number, addedConductance: number): [number, number] {
    const vt = thermal.vt, junctionThermalVoltage = this.n * vt, sidewallThermalVoltage = (this.ns ?? 1) * vt, breakdownThermalVoltage = (this.nbv ?? this.n) * vt, recombinationThermalVoltage = this.nr * vt;
    const junctionSaturationCurrent = thermal.tsat, sidewallSaturationCurrent = thermal.tsatsw;
    let sidewallCurrent = 0, sidewallConductance = 0;
    if (this.jsw !== null && this.ns !== null) {
      if (diodeVoltage >= -3 * sidewallThermalVoltage) { const exponentialVoltage = clampedExp(diodeVoltage / sidewallThermalVoltage); sidewallCurrent = sidewallSaturationCurrent * (exponentialVoltage - 1); sidewallConductance = sidewallSaturationCurrent * exponentialVoltage / sidewallThermalVoltage; }
      else if (thermal.tbv === null || diodeVoltage >= -thermal.tbv) { let reverseCubicTerm = 3 * sidewallThermalVoltage / (diodeVoltage * EULER_NUMBER); reverseCubicTerm = reverseCubicTerm * reverseCubicTerm * reverseCubicTerm; sidewallCurrent = -sidewallSaturationCurrent * (1 + reverseCubicTerm); sidewallConductance = sidewallSaturationCurrent * 3 * reverseCubicTerm / diodeVoltage; }
      else { const reverseExponential = clampedExp(-(thermal.tbv + diodeVoltage) / breakdownThermalVoltage); sidewallCurrent = -sidewallSaturationCurrent * reverseExponential; sidewallConductance = sidewallSaturationCurrent * reverseExponential / breakdownThermalVoltage; }
    }
    const sidewallUsesJunctionDiode = this.jsw !== null && this.ns === null;
    const generationRecombination = (voltage: number): [number, number] => {
      const depletionBase = (1 - voltage / thermal.tjctpot) ** 2 + 0.005;
      const generationFactor = Math.pow(depletionBase, thermal.tgrad / 2), factorDerivative = Math.pow(depletionBase, thermal.tgrad / 2 - 1);
      return [generationFactor, -thermal.tgrad * (1 - voltage / thermal.tjctpot) / thermal.tjctpot * factorDerivative];
    };
    let junctionCurrent: number, junctionConductance: number;
    if (diodeVoltage >= -3 * junctionThermalVoltage) {
      const exponentialVoltage = clampedExp(diodeVoltage / junctionThermalVoltage);
      junctionCurrent = junctionSaturationCurrent * (exponentialVoltage - 1); junctionConductance = junctionSaturationCurrent * exponentialVoltage / junctionThermalVoltage;
      if (sidewallUsesJunctionDiode) { sidewallCurrent = sidewallSaturationCurrent * (exponentialVoltage - 1); sidewallConductance = sidewallSaturationCurrent * exponentialVoltage / junctionThermalVoltage; }
      if (this.isr !== null) {
        const recombinationExponential = clampedExp(diodeVoltage / recombinationThermalVoltage), recombinationCurrent = thermal.trec * (recombinationExponential - 1), recombinationConductance = thermal.trec * recombinationExponential / recombinationThermalVoltage;
        const [generationFactor, generationVoltageDerivative] = generationRecombination(diodeVoltage);
        junctionCurrent += recombinationCurrent * generationFactor; junctionConductance += recombinationConductance * generationFactor + recombinationCurrent * generationVoltageDerivative;
      }
    } else if (thermal.tbv === null || diodeVoltage >= -thermal.tbv) {
      let reverseCubicTerm = 3 * junctionThermalVoltage / (diodeVoltage * EULER_NUMBER); reverseCubicTerm = reverseCubicTerm * reverseCubicTerm * reverseCubicTerm;
      junctionCurrent = -junctionSaturationCurrent * (1 + reverseCubicTerm);
      if (this.isr !== null) { const recombinationExponential = clampedExp((-3 * junctionThermalVoltage) / recombinationThermalVoltage); junctionCurrent += generationRecombination(-3 * junctionThermalVoltage)[0] * thermal.trec * (recombinationExponential - 1); }
      junctionConductance = junctionSaturationCurrent * 3 * reverseCubicTerm / diodeVoltage;
      if (sidewallUsesJunctionDiode) { sidewallCurrent = -sidewallSaturationCurrent * (1 + reverseCubicTerm); sidewallConductance = sidewallSaturationCurrent * 3 * reverseCubicTerm / diodeVoltage; }
    } else {
      const breakdownVoltage = thermal.tbv, reverseExponential = clampedExp(-(breakdownVoltage + diodeVoltage) / breakdownThermalVoltage);
      junctionCurrent = -junctionSaturationCurrent * reverseExponential;
      if (this.isr !== null) { const recombinationExponential = clampedExp((-3 * junctionThermalVoltage) / recombinationThermalVoltage); junctionCurrent += generationRecombination(-3 * junctionThermalVoltage)[0] * thermal.trec * (recombinationExponential - 1); }
      junctionConductance = junctionSaturationCurrent * reverseExponential / breakdownThermalVoltage;
      if (sidewallUsesJunctionDiode) { const sidewallReverseExponential = clampedExp(-breakdownVoltage / breakdownThermalVoltage); sidewallCurrent = -sidewallSaturationCurrent * sidewallReverseExponential; sidewallConductance = sidewallSaturationCurrent * sidewallReverseExponential / breakdownThermalVoltage; }
    }
    if (this.jtunsw !== null || this.jtun !== null) {
      const tunnelingThermalVoltage = this.ntun * vt, exponentialVoltage = clampedExp(-diodeVoltage / tunnelingThermalVoltage);
      if (this.jtunsw !== null) { sidewallCurrent -= thermal.ttunsw * (exponentialVoltage - 1); sidewallConductance += thermal.ttunsw * exponentialVoltage / tunnelingThermalVoltage; }
      if (this.jtun !== null) { junctionCurrent -= thermal.ttun * (exponentialVoltage - 1); junctionConductance += thermal.ttun * exponentialVoltage / tunnelingThermalVoltage; }
    }
    const forwardHighInjectionKnee = (current: number, conductance: number, kneeCurrent: number): [number, number] => { const squareRootRatio = Math.sqrt(current / kneeCurrent); return [current / (1 + squareRootRatio), ((1 + squareRootRatio) * conductance - current * conductance / (2 * squareRootRatio * kneeCurrent)) / (1 + 2 * squareRootRatio + current / kneeCurrent)]; };
    const reverseHighInjectionKnee = (current: number, conductance: number, kneeCurrent: number): [number, number] => { const squareRootRatio = Math.sqrt(current / -kneeCurrent); return [current / (1 + squareRootRatio), ((1 + squareRootRatio) * conductance + current * conductance / (2 * squareRootRatio * kneeCurrent)) / (1 + 2 * squareRootRatio - current / kneeCurrent)]; };
    if (diodeVoltage >= -3 * junctionThermalVoltage) { if (thermal.ikf !== null && junctionCurrent > 1e-18) [junctionCurrent, junctionConductance] = forwardHighInjectionKnee(junctionCurrent, junctionConductance, thermal.ikf); }
    else if (thermal.ikr !== null && junctionCurrent < -1e-18) [junctionCurrent, junctionConductance] = reverseHighInjectionKnee(junctionCurrent, junctionConductance, thermal.ikr);
    if (thermal.ikp !== null && sidewallCurrent > 1e-18) [sidewallCurrent, sidewallConductance] = forwardHighInjectionKnee(sidewallCurrent, sidewallConductance, thermal.ikp);
    return [junctionCurrent + sidewallCurrent + addedConductance * diodeVoltage, junctionConductance + sidewallConductance + addedConductance];
  }

  /** diode.rs charge: diffusion (TT cd) + depletion + sidewall charge and capacitance */
  charge(thermal: DioT, diodeVoltage: number, operatingCurrent: number, operatingConductance: number): [number, number] {
    const junctionZeroBiasCapacitance = thermal.tjctcap;
    let junctionCharge: number, junctionCapacitance: number;
    if (diodeVoltage < thermal.tdepcap) {
      const depletionVoltageFactor = 1 - diodeVoltage / thermal.tjctpot, depletionPowerFactor = Math.exp(-thermal.tgrad * Math.log(depletionVoltageFactor));
      junctionCharge = thermal.tjctpot * junctionZeroBiasCapacitance * (1 - depletionVoltageFactor * depletionPowerFactor) / (1 - thermal.tgrad); junctionCapacitance = junctionZeroBiasCapacitance * depletionPowerFactor;
    } else {
      const forwardCapacitanceScale = junctionZeroBiasCapacitance / thermal.tf2;
      junctionCharge = junctionZeroBiasCapacitance * thermal.tf1 + forwardCapacitanceScale * (thermal.tf3 * (diodeVoltage - thermal.tdepcap) + (thermal.tgrad / (thermal.tjctpot + thermal.tjctpot)) * (diodeVoltage * diodeVoltage - thermal.tdepcap * thermal.tdepcap));
      junctionCapacitance = forwardCapacitanceScale * (thermal.tf3 + thermal.tgrad * diodeVoltage / thermal.tjctpot);
    }
    const sidewallZeroBiasCapacitance = thermal.tjctswcap;
    let sidewallCharge = 0, sidewallCapacitance = 0;
    if (sidewallZeroBiasCapacitance !== 0) {
      if (diodeVoltage < thermal.tdepswcap) {
        const sidewallDepletionVoltageFactor = 1 - diodeVoltage / thermal.tjctswpot, sidewallDepletionPowerFactor = Math.exp(-this.mjsw * Math.log(sidewallDepletionVoltageFactor));
        sidewallCharge = thermal.tjctswpot * sidewallZeroBiasCapacitance * (1 - sidewallDepletionVoltageFactor * sidewallDepletionPowerFactor) / (1 - this.mjsw); sidewallCapacitance = sidewallZeroBiasCapacitance * sidewallDepletionPowerFactor;
      } else {
        const sidewallForwardCapacitanceScale = sidewallZeroBiasCapacitance / thermal.tf2sw;
        sidewallCharge = sidewallZeroBiasCapacitance * thermal.tf1sw + sidewallForwardCapacitanceScale * (thermal.tf3sw * (diodeVoltage - thermal.tdepswcap) + (this.mjsw / (thermal.tjctswpot + thermal.tjctswpot)) * (diodeVoltage * diodeVoltage - thermal.tdepswcap * thermal.tdepswcap));
        sidewallCapacitance = sidewallForwardCapacitanceScale * (thermal.tf3sw + this.mjsw * diodeVoltage / thermal.tjctswpot);
      }
    }
    return [thermal.ttt * operatingCurrent + junctionCharge + sidewallCharge, thermal.ttt * operatingConductance + junctionCapacitance + sidewallCapacitance];
  }
}
