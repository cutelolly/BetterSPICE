// VDMOS: the vertical power MOSFET of crates/bs-engine/src/devices/semi/vdmos.rs (ngspice vdmos: vdmosset.c defaults,
// vdmostemp.c VDMOStempUpdate, vdmosload.c, vdmosconv.c, devsup.c DevCapVDMOS) with the datasheet fits of datasheet.rs
// (Rds(on) sets KP or RD, rds_t sets TRD1 / TRD2, qg sets CGS / CGDMIN / CGDMAX / A), line for line. VTO, KP, LAMBDA,
// THETA, MTRIODE, KSUBTHRES / SUBSHIFT weak inversion, RD / RS / RG (internal nodes), RDS, RQ / VQ quasi-saturation, the
// CGS / CGDMIN / CGDMAX / A gate charges, the body diode (IS, N, RB, CJO, VJ, M, FC, TT, BV / IBV / NBV, EG, XTI, TM1 / TM2,
// TTT1 / TTT2, TRB1 / TRB2) and the temperature model. A part of type nmos or pmos runs it with variant vdmos or vdmos = 1
// (semi.rs mosfet); devices.ts builds every other MOSFET.
import type { BscPart } from '../../types';
import { Dev, nv, at, ag0, recState, fetlim, limvds, CONV, MOS_ALT, type Ctx, type LteRec, type ParamSpec } from '../devices';
import { pnjlimL } from '../solver';
import type { DevCtor } from './index';
import { partNum } from '../../format';

const CHARGE = 1.6021766208e-19, BOLTZ = 1.38064852e-23, KOQ = BOLTZ / CHARGE, CTOK = 273.15, REFTEMP = 27 + CTOK, EPSMIN = 1e-28;

/** semi.rs Pr with datasheet.rs solve for a VDMOS: the part's numeric keys by lower-case name ("given" = present), then
 *  vdmos_pre, mosfet, vdmos_fit */
export function vdmosPr(part: BscPart): Map<string, number> {
  const parameters = new Map<string, number>();
  for (const [rawKey, propertyValue] of Object.entries(part.p ?? {})) {
    if (propertyValue === null || propertyValue === undefined || (typeof propertyValue === 'string' && !propertyValue.trim()) || Array.isArray(propertyValue)) continue;
    const numericValue = partNum(propertyValue, NaN);
    if (Number.isNaN(numericValue)) continue;
    const normalizedKey = rawKey.toLowerCase();
    if (!parameters.has(normalizedKey)) parameters.set(normalizedKey, numericValue);
  }
  const getParameter = (keys: string[]) => { for (const key of keys) if (parameters.has(key)) return parameters.get(key)!; return undefined; };
  const getOr = (keys: string[], defaultValue: number) => getParameter(keys) ?? defaultValue;
  const pmos = part.type === 'pmos', polarity = pmos ? -1 : 1;
  // vdmos_pre: RD takes half of the datasheet Rds(on) when a temperature curve is given and RD is not
  if (part.p?.rds_t !== undefined && getParameter(['rd']) === undefined && getParameter(['texp0', 'trd1', 'trd2']) === undefined) {
    const rdson = getParameter(['rdson']);
    if (rdson !== undefined && rdson > 0) { const sourceResistance = getOr(['rs'], 0); if (points(part, 'rds_t').length && rdson > sourceResistance) parameters.set('rd', 0.5 * (rdson - sourceResistance)); }
  }
  // mosfet: Rds(on) at vgs_rds sets KP, or RD when KP is given (a second Rds(on) sets VTO)
  const rdson = getParameter(['rdson']);
  if (rdson !== undefined && rdson > 0) {
    const drainResistance = getOr(['rd'], 0), sourceResistance = getOr(['rs'], 0), gateVoltage1 = Math.abs(getOr(['vgs_rds'], 10)), gateVoltage2 = Math.abs(getOr(['vgs_rds2'], 4.5));
    const channelResistance1 = Math.max(rdson - drainResistance - sourceResistance, 1e-9), rdson2 = getParameter(['rdson2']), channelResistance2 = rdson2 !== undefined ? Math.max(rdson2 - drainResistance - sourceResistance, 1e-9) : undefined;
    let thresholdVoltage = getParameter(['vto', 'vt0', 'vth0']);
    if (thresholdVoltage !== undefined) thresholdVoltage = Math.abs(thresholdVoltage);
    else if (channelResistance2 !== undefined && channelResistance2 > channelResistance1 && gateVoltage1 > gateVoltage2) { const solvedThreshold = (channelResistance1 * gateVoltage1 - channelResistance2 * gateVoltage2) / (channelResistance1 - channelResistance2); if (solvedThreshold > 0 && solvedThreshold < gateVoltage2) { thresholdVoltage = solvedThreshold; parameters.set('vto', pmos ? -solvedThreshold : solvedThreshold); } }
    const overdriveVoltage = gateVoltage1 - (thresholdVoltage ?? 3);
    if (overdriveVoltage > 0) {
      // the multiplier is mult (on the VDMOS m is the body diode's grading coefficient), W / L is 1
      const multiplier = getOr(['mult'], 1), theta = getOr(['theta'], 0), kp0 = getParameter(['kp']);
      let drainResistanceSet = false;
      if (kp0 !== undefined && kp0 > 0) { const fittedDrainResistance = rdson - sourceResistance - (1 + theta * overdriveVoltage) / (kp0 * overdriveVoltage * multiplier); if (fittedDrainResistance >= 0 && Number.isFinite(fittedDrainResistance)) { parameters.set('rd', fittedDrainResistance); drainResistanceSet = true; } }
      if (!drainResistanceSet) { const kp = (1 + theta * overdriveVoltage) / (channelResistance1 * overdriveVoltage * multiplier); if (Number.isFinite(kp) && kp > 0) parameters.set('kp', kp); }
    }
  }
  rdsTFit(part, parameters, getParameter, getOr, polarity);
  qgFit(part, parameters, getParameter, getOr);
  return parameters;
}
/** curve.rs points: [x, y] pairs sorted by x, a repeated x keeping its last y */
function points(part: BscPart, key: string): [number, number][] {
  const rawPoints = part.p?.[key];
  if (!Array.isArray(rawPoints)) return [];
  const validPoints = rawPoints.filter(point => Array.isArray(point) && typeof point[0] === 'number' && typeof point[1] === 'number' && Number.isFinite(point[0]) && Number.isFinite(point[1])).map(point => [point[0], point[1]] as [number, number]);
  validPoints.sort((pointA, pointB) => pointA[0] - pointB[0]);
  const deduplicated: [number, number][] = [];
  for (const point of validPoints) { const previous = deduplicated[deduplicated.length - 1]; if (previous && previous[0] === point[0]) deduplicated[deduplicated.length - 1] = point; else deduplicated.push(point); }
  return deduplicated;
}
/** curve.rs Curve::at on linear axes */
function curveAt(pts: [number, number][], x: number): number {
  const pointCount = pts.length;
  if (!pointCount) return NaN;
  if (x <= pts[0][0]) return pts[0][1];
  if (x >= pts[pointCount - 1][0]) return pts[pointCount - 1][1];
  let upperIndex = 1;
  while (pts[upperIndex][0] < x) upperIndex++;
  const [x0, y0] = pts[upperIndex - 1], [x1, y1] = pts[upperIndex];
  return y0 + (x - x0) / (x1 - x0) * (y1 - y0);
}
type G = (keys: string[]) => number | undefined;
type Or = (keys: string[], defaultValue: number) => number;
/** datasheet.rs rds_t_fit: TRD1 and TRD2 from the Rds(on) against Tj curve, carried by RD */
function rdsTFit(part: BscPart, parameters: Map<string, number>, getParameter: G, getOr: Or, polarity: number) {
  const temperatureCurve = points(part, 'rds_t');
  if (!temperatureCurve.length || getParameter(['texp0', 'trd1', 'trd2']) !== undefined) return;
  const multiplier = getOr(['mult'], 1), drainResistance = getOr(['rd'], 0) / multiplier;
  if (drainResistance <= 0) return;
  const nominalTemperature = getParameter(['tnom', 'tref']) ?? 27;
  const temperatureLaw = { kp: getOr(['kp'], 15 + 5 * polarity), m: multiplier, vgs: Math.abs(getOr(['vgs_rds'], 10)), ty: polarity, vth0: getParameter(['vto', 'vt0', 'vth0']) ?? 3 * polarity, tcvth: getOr(['tcvth', 'vtotc'], 0), mu: getOr(['mu', 'bex'], -1.5), theta: getOr(['theta'], 0), rs: getOr(['rs'], 0), trs1: getOr(['trs1'], 0), trs2: getOr(['trs2'], 0), tnomk: nominalTemperature + CTOK };
  const channelResistance = (temperatureDelta: number) => { const temperatureRatio = (temperatureLaw.tnomk + temperatureDelta) / temperatureLaw.tnomk, thresholdAtTemperature = temperatureLaw.vth0 + temperatureLaw.tcvth * temperatureDelta, overdriveVoltage = temperatureLaw.vgs - temperatureLaw.ty * thresholdAtTemperature; return overdriveVoltage <= 0 ? null : (1 + temperatureLaw.theta * overdriveVoltage) / (temperatureLaw.kp * temperatureLaw.m * Math.pow(temperatureRatio, temperatureLaw.mu) * overdriveVoltage); };
  const sourceResistance = (temperatureDelta: number) => temperatureLaw.rs / temperatureLaw.m * (1 + temperatureLaw.trs1 * temperatureDelta + temperatureLaw.trs2 * temperatureDelta * temperatureDelta);
  const channelAtNominal = channelResistance(0);
  if (channelAtNominal === null) return;
  const totalAtNominal = channelAtNominal + sourceResistance(0) + drainResistance, curveAtNominal = curveAt(temperatureCurve, nominalTemperature);
  if (!(curveAtNominal > 0)) return;
  let s2 = 0, s3 = 0, s4 = 0, b1 = 0, b2 = 0, sampleCount = 0;
  for (const [junctionTemperature, measuredRdson] of temperatureCurve) {
    const temperatureDelta = junctionTemperature - nominalTemperature;
    if (Math.abs(temperatureDelta) < 1e-9 || !(measuredRdson > 0)) continue;
    const channel = channelResistance(temperatureDelta);
    if (channel === null) continue;
    const y = (totalAtNominal * measuredRdson / curveAtNominal - channel - sourceResistance(temperatureDelta) - drainResistance) / drainResistance, d2 = temperatureDelta * temperatureDelta, d3 = temperatureDelta * temperatureDelta * temperatureDelta;
    s2 += d2; s3 += d3; s4 += d2 * d2; b1 += temperatureDelta * y; b2 += d2 * y; sampleCount++;
  }
  if (sampleCount === 0) return;
  const det = s2 * s4 - s3 * s3;
  const [a, b] = sampleCount >= 2 && det > 1e-12 * s2 * s4 ? [(b1 * s4 - b2 * s3) / det, (s2 * b2 - s3 * b1) / det] : [b1 / s2, 0];
  if (Number.isFinite(a) && Number.isFinite(b)) { if (!parameters.has('trd1')) parameters.set('trd1', a); if (!parameters.has('trd2')) parameters.set('trd2', b); }
}
/** datasheet.rs cgd_charge: the integral of the gate-drain capacitance from Vgd = -vds to v */
function cgdCharge(gateDrainVoltage: number, drainSourceVoltage: number, minCapacitance: number, maxCapacitance: number, a: number): number {
  const s = (maxCapacitance - minCapacitance) / (1 + Math.PI / 2), y = maxCapacitance - s;
  const gg = (u: number) => u * Math.atan(a * u) - Math.log(1 + a * a * u * u) / (2 * a);
  const neg = (w: number) => y * (w + drainSourceVoltage) + s * (gg(w) - gg(-drainSourceVoltage));
  if (gateDrainVoltage <= 0) return neg(gateDrainVoltage);
  const x = a * gateDrainVoltage, lncosh = x + Math.log(1 + Math.exp(-2 * x)) - Math.LN2;
  return neg(0) + y * gateDrainVoltage + s * lncosh / a;
}
/** datasheet.rs bisect: geometric bisection of f(x) = 0 on [lo, hi] */
function bisect(lowerBound: number, upperBound: number, objective: (x: number) => number, increasing: boolean): number {
  for (let iteration = 0; iteration < 100; iteration++) { const midpoint = Math.sqrt(lowerBound * upperBound); if ((objective(midpoint) > 0) === increasing) upperBound = midpoint; else lowerBound = midpoint; }
  return Math.sqrt(lowerBound * upperBound);
}
/** datasheet.rs qg_fit: CGS, CGDMIN, CGDMAX and A from the gate-charge curve */
function qgFit(part: BscPart, parameters: Map<string, number>, getParameter: G, getOr: Or) {
  const gateChargePoints = points(part, 'qg');
  if (gateChargePoints.length < 3 || getParameter(['cgs', 'cgdmax', 'a']) !== undefined) return;
  const [firstCharge, firstVoltage] = gateChargePoints[0], firstChargeDelta = gateChargePoints[1][0] - firstCharge, firstVoltageDelta = gateChargePoints[1][1] - firstVoltage;
  if (!(firstVoltageDelta > 0 && firstChargeDelta > 0)) return;
  let inputCapacitance = firstChargeDelta / firstVoltageDelta;
  const segmentCapacitance = (pointIndex: number) => { const chargeDelta = gateChargePoints[pointIndex + 1][0] - gateChargePoints[pointIndex][0], voltageDelta = gateChargePoints[pointIndex + 1][1] - gateChargePoints[pointIndex][1]; return voltageDelta <= 1e-12 ? Infinity : chargeDelta / voltageDelta; };
  const plateauIndices: number[] = [];
  for (let pointIndex = 1; pointIndex < gateChargePoints.length - 1; pointIndex++) if (segmentCapacitance(pointIndex) > 4 * inputCapacitance) plateauIndices.push(pointIndex);
  if (!plateauIndices.length) return;
  const plateauStart = plateauIndices[0], plateauEnd = plateauIndices[plateauIndices.length - 1];
  if (plateauEnd + 1 >= gateChargePoints.length - 1 || plateauIndices.length !== plateauEnd - plateauStart + 1) return;
  const afterPlateau = plateauEnd + 1, plateauCharge = gateChargePoints[afterPlateau][0] - gateChargePoints[plateauStart][0], plateauVoltage = 0.5 * (gateChargePoints[plateauStart][1] + gateChargePoints[afterPlateau][1]);
  const [finalCharge, finalVoltage] = gateChargePoints[gateChargePoints.length - 1];
  if (plateauStart > 1) inputCapacitance = (gateChargePoints[plateauStart][0] - firstCharge) / (gateChargePoints[plateauStart][1] - firstVoltage);
  const drainSourceVoltage = Math.abs(getOr(['qg_vds'], 48)), onStateDrainVoltage = Math.abs(getOr(['qg_id'], 0)) * getOr(['rdson'], 0);
  const givenMinCapacitance = getParameter(['cgdmin']) !== undefined, minGateDrainCapacitance = getParameter(['cgdmin', 'crss']) ?? 2e-11;
  if (!(minGateDrainCapacitance > 0 && minGateDrainCapacitance < 0.9 * inputCapacitance)) return;
  const gateSourceCapacitance = inputCapacitance - minGateDrainCapacitance;
  const plateauChargeFor = (maxGateDrainCapacitance: number, a: number) => cgdCharge(plateauVoltage - onStateDrainVoltage, drainSourceVoltage, minGateDrainCapacitance, maxGateDrainCapacitance, a) - cgdCharge(plateauVoltage - drainSourceVoltage, drainSourceVoltage, minGateDrainCapacitance, maxGateDrainCapacitance, a);
  const coefficientFor = (maxGateDrainCapacitance: number) => bisect(1e-4, 1e4, a => plateauChargeFor(maxGateDrainCapacitance, a) - plateauCharge, false);
  const finalChargeError = (maxGateDrainCapacitance: number) => gateSourceCapacitance * finalVoltage + cgdCharge(finalVoltage - onStateDrainVoltage, drainSourceVoltage, minGateDrainCapacitance, maxGateDrainCapacitance, coefficientFor(maxGateDrainCapacitance)) - finalCharge;
  const maxGateDrainCapacitance = bisect(minGateDrainCapacitance * 1.0001, 1e3 * inputCapacitance, finalChargeError, true), a = coefficientFor(maxGateDrainCapacitance);
  if (Number.isFinite(maxGateDrainCapacitance) && Number.isFinite(a) && gateSourceCapacitance > 0) {
    for (const [parameterKey, parameterValue] of [['cgs', gateSourceCapacitance], ['cgdmin', minGateDrainCapacitance], ['cgdmax', maxGateDrainCapacitance], ['a', a]] as [string, number][]) {
      if (parameterKey === 'cgdmin' && givenMinCapacitance) continue;
      if (!parameters.has(parameterKey)) parameters.set(parameterKey, parameterValue);
    }
  }
}

/** vdmos.rs VdmosModel::from_part */
function model(part: BscPart) {
  const parameters = vdmosPr(part);
  const getParameter = (keys: string[]) => { for (const key of keys) if (parameters.has(key)) return parameters.get(key)!; return undefined; };
  const getOr = (keys: string[], defaultValue: number) => getParameter(keys) ?? defaultValue;
  return {
    pmos: part.type === 'pmos', vto: getParameter(['vto', 'vth0']), kp: getParameter(['kp']), phi: getOr(['phi'], 0.6), lambda: getOr(['lambda'], 0), theta: getOr(['theta'], 0),
    rd: getOr(['rd'], 0), rs: getOr(['rs'], 0), rg: getOr(['rg'], 0), rds: getParameter(['rds']), rq: getParameter(['rq']), vq: getParameter(['vq']), mtriode: getOr(['mtriode'], 1),
    subshift: getOr(['subshift'], 0), ksubthres: getOr(['ksubthres'], 0.1), cgdmin: getOr(['cgdmin'], 2e-11), cgdmax: getOr(['cgdmax'], 2e-9), a: getOr(['a'], 1), cgs: getOr(['cgs'], 1.4e-9),
    is: Math.max(getOr(['is'], 1e-14), EPSMIN), n: getOr(['n'], 1), rb: getOr(['rb'], 0), cjo: getOr(['cjo', 'cj0', 'cj'], 5e-10), vj: getOr(['vj'], 0.8), mj: getOr(['m', 'mj'], 0.5),
    fc: Math.min(getOr(['fc'], 0.5), 0.95), tt: getOr(['tt'], 0), bv: getParameter(['bv']), ibv: getOr(['ibv'], 1e-10), nbv: getOr(['nbv'], 1), eg: Math.max(getOr(['eg'], 1.11), 0.1), xti: getOr(['xti'], 3),
    mu: getOr(['mu', 'bex'], -1.5), tcvth: getOr(['tcvth', 'vtotc'], 0), texp0: getParameter(['texp0']), texp1: getOr(['texp1'], 0.3),
    trd1: getOr(['trd1'], 0), trd2: getOr(['trd2'], 0), trg1: getOr(['trg1'], 0), trg2: getOr(['trg2'], 0), trs1: getOr(['trs1'], 0), trs2: getOr(['trs2'], 0), trb1: getOr(['trb1'], 0), trb2: getOr(['trb2'], 0),
    tksubthres1: getOr(['tksubthres1'], 0), tksubthres2: getOr(['tksubthres2'], 0), tm1: getOr(['tm1'], 0), tm2: getOr(['tm2'], 0), ttt1: getOr(['ttt1'], 0), ttt2: getOr(['ttt2'], 0),
    mult: getOr(['mult'], 1), tnom: (temperature => temperature === undefined ? undefined : temperature + CTOK)(getParameter(['tnom', 'tref'])), temp: (temperature => temperature === undefined ? undefined : temperature + CTOK)(getParameter(['temp'])), dtemp: getOr(['dtemp'], 0),
  };
}
type Md = ReturnType<typeof model>;

/** vdmostemp.c VDMOStempUpdate (vdmos.rs temp_update) */
function tempUpdate(model: Md, reltol: number) {
  const polarity = model.pmos ? -1 : 1, multiplier = model.mult;
  const nominalTemperature = model.tnom ?? REFTEMP, junctionTemperature = model.temp ?? REFTEMP + model.dtemp;
  const fact1 = nominalTemperature / REFTEMP, vtnom = nominalTemperature * KOQ, kt1 = BOLTZ * nominalTemperature;
  const egfet1 = 1.16 - (7.02e-4 * nominalTemperature * nominalTemperature) / (nominalTemperature + 1108);
  const arg1 = -egfet1 / (kt1 + kt1) + 1.1150877 / (BOLTZ * (REFTEMP + REFTEMP));
  const pbfact1 = -2 * vtnom * (1.5 * Math.log(fact1) + CHARGE * arg1);
  const xfc = Math.log(1 - model.fc), temperatureDelta = junctionTemperature - nominalTemperature, temperatureRatio = junctionTemperature / nominalTemperature;
  const kp = model.kp ?? 15 + 5 * polarity, vth0 = model.vto ?? 3 * polarity;
  const beta = kp * multiplier * Math.pow(temperatureRatio, model.mu), thresholdVoltage = vth0 + model.tcvth * temperatureDelta;
  const weakInversionSlope = model.ksubthres * (1 + model.tksubthres1 * temperatureDelta + model.tksubthres2 * temperatureDelta * temperatureDelta);
  const drainResistance = model.texp0 !== undefined ? model.rd / multiplier * Math.pow(temperatureRatio, model.texp0) : model.rd / multiplier * (1 + model.trd1 * temperatureDelta + model.trd2 * temperatureDelta * temperatureDelta);
  const gateConductance = model.rg > 0 ? multiplier / model.rg / (1 + model.trg1 * temperatureDelta + model.trg2 * temperatureDelta * temperatureDelta) : 0;
  const sourceConductance = model.rs > 0 ? multiplier / model.rs / (1 + model.trs1 * temperatureDelta + model.trs2 * temperatureDelta * temperatureDelta) : 0;
  const quasiSaturationResistance = model.rq !== undefined ? model.rq / multiplier * Math.pow(temperatureRatio, model.texp1) : 0;
  const thermalVoltage = junctionTemperature * KOQ, fact2 = junctionTemperature / REFTEMP, kt = junctionTemperature * BOLTZ;
  const egfet = 1.16 - (7.02e-4 * junctionTemperature * junctionTemperature) / (junctionTemperature + 1108);
  const arg = -egfet / (kt + kt) + 1.1150877 / (BOLTZ * (REFTEMP + REFTEMP));
  const pbfact = -2 * thermalVoltage * (1.5 * Math.log(fact2) + CHARGE * arg);
  // body diode
  const factor = 1 + model.tm1 * temperatureDelta + model.tm2 * temperatureDelta * temperatureDelta, tgrad = model.mj * factor;
  const pbo = (model.vj - pbfact1) / fact1, gmaold = (model.vj - pbo) / pbo;
  let junctionCapacitance = multiplier * model.cjo / (1 + tgrad * (400e-6 * (nominalTemperature - REFTEMP) - gmaold));
  let tpot = pbfact + fact2 * pbo;
  const gmanew = (tpot - pbo) / pbo;
  junctionCapacitance *= 1 + tgrad * (400e-6 * (junctionTemperature - REFTEMP) - gmanew);
  const diodeEmissionVoltage = model.n * thermalVoltage, a1 = (junctionTemperature / nominalTemperature - 1) * model.eg / diodeEmissionVoltage, a2 = model.xti / model.n * Math.log(junctionTemperature / nominalTemperature);
  const saturationCurrent = multiplier * model.is * Math.exp(a1 + a2);
  const tf1 = tpot * (1 - Math.exp((1 - tgrad) * xfc)) / (1 - tgrad);
  let tdepcap = model.fc * tpot;
  const criticalDiodeVoltage = diodeEmissionVoltage * Math.log(diodeEmissionVoltage / (Math.SQRT2 * saturationCurrent));
  if (tdepcap > 2.5) { tpot = 2.5 / model.fc; tdepcap = model.fc * tpot; }
  let breakdownVoltage: number | undefined;
  if (model.bv !== undefined) {
    const breakdownMagnitude = Math.abs(model.bv), breakdownCurrent = model.ibv;
    if (breakdownCurrent < saturationCurrent * breakdownMagnitude / thermalVoltage) breakdownVoltage = breakdownMagnitude;
    else {
      const tolerance = reltol * breakdownCurrent;
      let iteratedBreakdownVoltage = breakdownMagnitude - model.nbv * thermalVoltage * Math.log(1 + breakdownCurrent / saturationCurrent);
      for (let iteration = 0; iteration < 25; iteration++) {
        iteratedBreakdownVoltage = breakdownMagnitude - model.nbv * thermalVoltage * Math.log(breakdownCurrent / saturationCurrent + 1 - iteratedBreakdownVoltage / thermalVoltage);
        const iteratedBreakdownCurrent = saturationCurrent * (Math.exp((breakdownMagnitude - iteratedBreakdownVoltage) / (model.nbv * thermalVoltage)) - 1 + iteratedBreakdownVoltage / thermalVoltage);
        if (Math.abs(iteratedBreakdownCurrent - breakdownCurrent) <= tolerance) break;
      }
      breakdownVoltage = iteratedBreakdownVoltage;
    }
  }
  const transitTime = model.tt * (1 + model.ttt1 * temperatureDelta + model.ttt2 * temperatureDelta * temperatureDelta);
  const gb0 = model.rb > 0 ? multiplier / model.rb : 0, bodyConductance = gb0 / (1 + model.trb1 * temperatureDelta + model.trb2 * temperatureDelta * temperatureDelta);
  const drainSourceResistanceConductance = model.rds !== undefined && model.rds > 0 ? multiplier / model.rds : 1e-15;
  return { vt: thermalVoltage, beta, tvth: thresholdVoltage, tksub: weakInversionSlope, rd0: drainResistance, rq: quasiSaturationResistance, gg: gateConductance, gs: sourceConductance, gds: drainSourceResistanceConductance, cgdmin: multiplier * model.cgdmin, cgdmax: multiplier * model.cgdmax, cgs: multiplier * model.cgs, tgrad, tcj: junctionCapacitance, tpot, tsat: saturationCurrent, tf1, tdepcap, tvcrit: criticalDiodeVoltage, tbv: breakdownVoltage,
    ttt: transitTime, gbpr: bodyConductance, tf2: Math.exp((1 + tgrad) * xfc), tf3: 1 - model.fc * (1 + tgrad), reltol };
}

/** devsup.c DevCapVDMOS: half capacitances (gs, gd) */
function devcap(gateDrainVoltage: number, minGateDrainCapacitance: number, maxGateDrainCapacitance: number, a: number, gateSourceCapacitance: number): [number, number] {
  const s = (maxGateDrainCapacitance - minGateDrainCapacitance) / (1 + Math.PI / 2), y = maxGateDrainCapacitance - s;
  return [0.5 * gateSourceCapacitance, gateDrainVoltage > 0 ? 0.5 * (s * Math.tanh(a * gateDrainVoltage) + y) : 0.5 * (s * Math.atan(a * gateDrainVoltage) + y)];
}

// terminals: d g s d' g' s' r' (body diode anode)
const TD = 0, TG = 1, TS = 2, TDP = 3, TGP = 4, TSP = 5, TRP = 6;
const STAMPS: [number, number][] = [[TD, TD], [TG, TG], [TS, TS], [TDP, TDP], [TSP, TSP], [TGP, TGP], [TG, TGP], [TD, TDP], [TGP, TG], [TGP, TDP], [TGP, TSP], [TS, TSP], [TDP, TD], [TDP, TGP], [TDP, TSP],
  [TSP, TGP], [TSP, TS], [TSP, TDP], [TD, TS], [TS, TD], [TRP, TRP], [TS, TRP], [TD, TRP], [TRP, TS], [TRP, TD],
  // quasi-saturation small-signal terms: d'-s and d-s
  [TDP, TS], [TD, TS]];

/** one integration state as engine.rs States keeps it (devices.ts QSt): q0, c0 of the present load, q1, c1 of the last
 *  accepted point, q2 one before */
class QSt {
  q0 = 0; c0 = 0; q1 = 0; c1 = 0; q2 = 0;
  integ(ctx: Ctx, charge: number): number {
    this.q0 = charge;
    if (ctx.dc) { this.c0 = 0; return 0; }
    const chargeRate = ctx.gear ? ctx.gear[0] * charge + ctx.gear[1] * this.q1 + ctx.gear[2] * this.q2 : ag0(ctx) * (charge - this.q1) - (ctx.trap ? this.c1 : 0);
    this.c0 = chargeRate;
    return chargeRate;
  }
  accept() { this.q2 = this.q1; this.q1 = this.q0; this.c1 = this.c0; }
}

class Vdmos extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  md!: Md; T!: ReturnType<typeof tempUpdate>; ty = 1;
  n7 = [0, 0, 0, 0, 0, 0, 0];
  vgs = 0; vds = 0; von = 0; cd = 0; gm = 0; gds = 0; mode = 1; vd = 0; dcd = 0; dgd = 0; cap = [0, 0];
  vgs1 = 0; vds1 = 0; cap1 = [0, 0];
  qs = [new QSt(), new QSt(), new QSt()];
  sv = new Float64Array(27); rhs = new Float64Array(7);
  private started = false;
  setup() {
    this.md = model(this.part);
    this.ty = this.md.pmos ? -1 : 1;
    this.T = tempUpdate(this.md, CONV.reltol);
    this.nInternal = (this.md.rd > 0 ? 1 : 0) + (this.md.rg > 0 ? 1 : 0) + (this.md.rs > 0 ? 1 : 0) + (this.md.rb > 0 ? 1 : 0);
    if (!this.started) { this.von = this.ty * this.T.tvth; this.started = true; }
  }
  /** d g s d' g' s' r' as nodes of this engine (the internal ones behind RD, RG, RS, RB, vdmos.rs setup) */
  nodes7() {
    const externalNodes = this.n, sevenNodes = this.n7, model = this.md;
    let internalIndex = 0;
    sevenNodes[0] = externalNodes[0]; sevenNodes[1] = externalNodes[1]; sevenNodes[2] = externalNodes[2];
    sevenNodes[3] = model.rd > 0 ? this.internal[internalIndex++] : externalNodes[0];
    sevenNodes[4] = model.rg > 0 ? this.internal[internalIndex++] : externalNodes[1];
    sevenNodes[5] = model.rs > 0 ? this.internal[internalIndex++] : externalNodes[2];
    sevenNodes[6] = model.rb > 0 ? this.internal[internalIndex++] : externalNodes[2];
    return sevenNodes;
  }
  /** (vgs, vds, vd) in the n-type frame: at g' s', d' s', and the body diode r' - d */
  volts(ctx: Ctx): [number, number, number] {
    const [drainNode, , , internalDrainNode, internalGateNode, internalSourceNode, bodyAnodeNode] = this.nodes7(), polarity = this.ty;
    return [polarity * (nv(ctx, internalGateNode) - nv(ctx, internalSourceNode)), polarity * (nv(ctx, internalDrainNode) - nv(ctx, internalSourceNode)), polarity * (nv(ctx, bodyAnodeNode) - nv(ctx, drainNode))];
  }
  /** vdmos.rs refresh: a changed reltol re-solves the breakdown voltage */
  refresh() { if (CONV.reltol !== this.T.reltol && this.md.bv !== undefined) this.T = tempUpdate(this.md, CONV.reltol); }
  limitLoad(ctx: Ctx, pred: boolean) {
    this.refresh();
    const polarity = this.ty, temperature = this.T, model = this.md;
    let [gateSourceVoltage, drainSourceVoltage, bodyDiodeVoltage] = this.volts(ctx);
    if (pred) { this.vgs = gateSourceVoltage; this.vds = drainSourceVoltage; this.vd = bodyDiodeVoltage; }
    let gateDrainVoltage = gateSourceVoltage - drainSourceVoltage;
    const previousGateDrainVoltage = this.vgs - this.vds, thresholdWithPolarity = polarity * this.von;
    if (this.vds >= 0) { gateSourceVoltage = fetlim(gateSourceVoltage, this.vgs, thresholdWithPolarity); drainSourceVoltage = gateSourceVoltage - gateDrainVoltage; drainSourceVoltage = limvds(drainSourceVoltage, this.vds); }
    else { gateDrainVoltage = fetlim(gateDrainVoltage, previousGateDrainVoltage, thresholdWithPolarity); drainSourceVoltage = gateSourceVoltage - gateDrainVoltage; drainSourceVoltage = -limvds(-drainSourceVoltage, -this.vds); gateSourceVoltage = gateDrainVoltage + drainSourceVoltage; }
    // body diode limiting
    const diodeEmissionVoltage = model.n * temperature.vt, breakdownEmissionVoltage = model.nbv * temperature.vt;
    let limited: boolean;
    if (model.bv !== undefined && temperature.tbv !== undefined && bodyDiodeVoltage < Math.min(0, -temperature.tbv + 10 * breakdownEmissionVoltage)) {
      const [limitedVoltage, wasLimited] = pnjlimL(-(bodyDiodeVoltage + temperature.tbv), -(this.vd + temperature.tbv), breakdownEmissionVoltage, temperature.tvcrit);
      bodyDiodeVoltage = -(limitedVoltage + temperature.tbv); limited = wasLimited;
    } else { const [limitedVoltage, wasLimited] = pnjlimL(bodyDiodeVoltage, this.vd, diodeEmissionVoltage, temperature.tvcrit); bodyDiodeVoltage = limitedVoltage; limited = wasLimited; }
    this.vgs = gateSourceVoltage; this.vds = drainSourceVoltage; this.vd = bodyDiodeVoltage;
    return limited;
  }
  stampNL(ctx: Ctx) {
    this.refresh();
    const polarity = this.ty, temperature = this.T, model = this.md, minimumConductance = 1e-12;
    const gateSourceVoltage = this.vgs, drainSourceVoltage = this.vds, bodyDiodeVoltage = this.vd, gateDrainVoltage = gateSourceVoltage - drainSourceVoltage;
    const operatingMode = drainSourceVoltage >= 0 ? 1 : -1;
    // drain current (vdmosload.c)
    const effectiveThreshold = temperature.tvth * polarity, unclampedOverdrive = (operatingMode > 0 ? gateSourceVoltage : gateDrainVoltage) - effectiveThreshold, saturationVoltage = Math.max(unclampedOverdrive, 0);
    const weakInversionSlope = temperature.tksub, triodeMultiplier = model.mtriode, scaledDrainVoltage = drainSourceVoltage * triodeMultiplier * operatingMode, lambdaFactor = 1 + model.lambda * drainSourceVoltage, thetaFactor = 1 + model.theta * saturationVoltage, beta = temperature.beta;
    const effectiveBeta = beta * lambdaFactor / thetaFactor, betaDerivativeVgs = -beta * model.theta * lambdaFactor / (thetaFactor * thetaFactor), betaDerivativeVds = beta * model.lambda / thetaFactor;
    const expOverdrive = Math.exp((unclampedOverdrive - model.subshift) / weakInversionSlope), smoothOverdrive = weakInversionSlope * Math.log(1 + expOverdrive), overdriveDerivativeVgs = expOverdrive / (expOverdrive + 1);
    let drainCurrentCore: number, transconductance: number, drainConductanceMos: number;
    if (smoothOverdrive <= scaledDrainVoltage) {
      drainCurrentCore = effectiveBeta * smoothOverdrive * smoothOverdrive * 0.5;
      transconductance = effectiveBeta * smoothOverdrive * overdriveDerivativeVgs + 0.5 * betaDerivativeVgs * smoothOverdrive * smoothOverdrive;
      drainConductanceMos = 0.5 * betaDerivativeVds * smoothOverdrive * smoothOverdrive;
    } else {
      drainCurrentCore = effectiveBeta * scaledDrainVoltage * (smoothOverdrive - 0.5 * scaledDrainVoltage);
      transconductance = effectiveBeta * scaledDrainVoltage * overdriveDerivativeVgs + scaledDrainVoltage * betaDerivativeVgs * (smoothOverdrive - 0.5 * scaledDrainVoltage);
      drainConductanceMos = scaledDrainVoltage * betaDerivativeVds * (smoothOverdrive - 0.5 * scaledDrainVoltage) + effectiveBeta * triodeMultiplier * (smoothOverdrive - 0.5 * scaledDrainVoltage) - 0.5 * scaledDrainVoltage * effectiveBeta * triodeMultiplier;
    }
    const drainCurrent = operatingMode * drainCurrentCore;
    // drain resistance with quasi saturation
    const sevenNodes = this.nodes7(), drainNode = sevenNodes[TD], sourceNode = sevenNodes[TS];
    let drainResistanceConductance = 0, quasiSaturationStamp = 0;
    const actualDrainSourceVoltage = nv(ctx, drainNode) - nv(ctx, sourceNode), externalDrainDrop = nv(ctx, drainNode) - nv(ctx, sevenNodes[TDP]);
    if (model.rq !== undefined && model.vq !== undefined && operatingMode === 1) {
      const nTypeDrainVoltage = polarity * actualDrainSourceVoltage, absoluteVq = Math.abs(model.vq), temperatureDrainResistance = temperature.rd0 + temperature.rq * (nTypeDrainVoltage / (nTypeDrainVoltage + absoluteVq));
      if (temperatureDrainResistance > 0) {
        const quasiSaturationVoltage = nTypeDrainVoltage + absoluteVq, drainResistanceDerivative = temperature.rq * absoluteVq / (quasiSaturationVoltage * quasiSaturationVoltage);
        drainResistanceConductance = 1 / temperatureDrainResistance + minimumConductance; quasiSaturationStamp = -polarity * externalDrainDrop * drainResistanceDerivative / (temperatureDrainResistance * temperatureDrainResistance);
      } else drainResistanceConductance = 1 / temperature.rd0;
    } else if (temperature.rd0 > 0) drainResistanceConductance = 1 / temperature.rd0;
    // gate charges, half from this point and half from the last accepted one
    const [halfCgs, halfCgd] = devcap(gateDrainVoltage, temperature.cgdmin, temperature.cgdmax, model.a, temperature.cgs);
    this.cap[0] = halfCgs; this.cap[1] = halfCgd;
    const dcOperatingPoint = !!ctx.dc, integrationConductance = dcOperatingPoint ? 0 : ag0(ctx);
    const capacitances = dcOperatingPoint ? [2 * halfCgs, 2 * halfCgd] : [halfCgs + this.cap1[0], halfCgd + this.cap1[1]];
    const terminalVoltages = [gateSourceVoltage, gateDrainVoltage], previousVoltages = [this.vgs1, this.vgs1 - this.vds1], gateConductances = [0, 0], equivalentCurrents = [0, 0];
    for (let capacitorIndex = 0; capacitorIndex < 2; capacitorIndex++) {
      const charge = dcOperatingPoint ? terminalVoltages[capacitorIndex] * capacitances[capacitorIndex] : (terminalVoltages[capacitorIndex] - previousVoltages[capacitorIndex]) * capacitances[capacitorIndex] + this.qs[capacitorIndex].q1;
      const chargeCurrent = this.qs[capacitorIndex].integ(ctx, charge);
      gateConductances[capacitorIndex] = integrationConductance * capacitances[capacitorIndex]; equivalentCurrents[capacitorIndex] = chargeCurrent - gateConductances[capacitorIndex] * terminalVoltages[capacitorIndex];
    }
    const [gateSourceConductance, gateDrainConductance] = gateConductances, [ceqgs, ceqgd] = equivalentCurrents;
    // body diode
    const diodeEmissionVoltage = model.n * temperature.vt, breakdownEmissionVoltage = model.nbv * temperature.vt;
    let diodeCurrent: number, diodeConductance: number;
    if (bodyDiodeVoltage >= -3 * diodeEmissionVoltage) { const expDiodeVoltage = Math.exp(bodyDiodeVoltage / diodeEmissionVoltage); diodeCurrent = temperature.tsat * (expDiodeVoltage - 1); diodeConductance = temperature.tsat * expDiodeVoltage / diodeEmissionVoltage; }
    else if (model.bv === undefined || bodyDiodeVoltage >= -(temperature.tbv as number)) { const a = 3 * diodeEmissionVoltage / (bodyDiodeVoltage * Math.E), a3 = a * a * a; diodeCurrent = -temperature.tsat * (1 + a3); diodeConductance = temperature.tsat * 3 * a / bodyDiodeVoltage; }
    else { const expReverseVoltage = Math.exp(-((temperature.tbv as number) + bodyDiodeVoltage) / breakdownEmissionVoltage); diodeCurrent = -temperature.tsat * expReverseVoltage; diodeConductance = temperature.tsat * expReverseVoltage / breakdownEmissionVoltage; }
    let diodeEquivalentCurrent = diodeCurrent + minimumConductance * bodyDiodeVoltage, diodeEquivalentConductance = diodeConductance + minimumConductance;
    {
      const zeroBiasJunctionCapacitance = temperature.tcj;
      let depletionCharge: number, depletionCapacitance: number;
      if (bodyDiodeVoltage < temperature.tdepcap) { const depletionArgument = 1 - bodyDiodeVoltage / temperature.tpot, depletionPower = Math.exp(-temperature.tgrad * Math.log(depletionArgument)); depletionCharge = temperature.tpot * zeroBiasJunctionCapacitance * (1 - depletionArgument * depletionPower) / (1 - temperature.tgrad); depletionCapacitance = zeroBiasJunctionCapacitance * depletionPower; }
      else { const junctionCapacitanceAtFc = zeroBiasJunctionCapacitance / temperature.tf2; depletionCharge = zeroBiasJunctionCapacitance * temperature.tf1 + junctionCapacitanceAtFc * (temperature.tf3 * (bodyDiodeVoltage - temperature.tdepcap) + (temperature.tgrad / (temperature.tpot + temperature.tpot)) * (bodyDiodeVoltage * bodyDiodeVoltage - temperature.tdepcap * temperature.tdepcap)); depletionCapacitance = junctionCapacitanceAtFc * (temperature.tf3 + temperature.tgrad * bodyDiodeVoltage / temperature.tpot); }
      const bodyCharge = temperature.ttt * diodeCurrent + depletionCharge, bodyCapacitance = temperature.ttt * diodeConductance + depletionCapacitance;
      const bodyChargeRate = this.qs[2].integ(ctx, bodyCharge);
      diodeEquivalentConductance += integrationConductance * bodyCapacitance; diodeEquivalentCurrent += bodyChargeRate;
    }
    this.von = polarity * effectiveThreshold; this.cd = drainCurrent; this.gm = transconductance; this.gds = drainConductanceMos; this.mode = operatingMode; this.dcd = diodeEquivalentCurrent; this.dgd = diodeEquivalentConductance;
    const normalModeFlag = operatingMode >= 0 ? 1 : 0, reverseModeFlag = operatingMode >= 0 ? 0 : 1, drainCurrentEquivalent = operatingMode >= 0 ? polarity * (drainCurrentCore - drainConductanceMos * drainSourceVoltage - transconductance * gateSourceVoltage) : -polarity * (drainCurrentCore - drainConductanceMos * (-drainSourceVoltage) - transconductance * gateDrainVoltage);
    const rightHandSide = this.rhs;
    rightHandSide.fill(0);
    rightHandSide[TGP] -= polarity * (ceqgs + ceqgd);
    rightHandSide[TDP] += -drainCurrentEquivalent + polarity * ceqgd;
    rightHandSide[TSP] += drainCurrentEquivalent + polarity * ceqgs;
    // quasi-saturation: the d(Ird) / d(vds) term in the Jacobian
    rightHandSide[TD] += quasiSaturationStamp * actualDrainSourceVoltage; rightHandSide[TDP] -= quasiSaturationStamp * actualDrainSourceVoltage;
    const diodeSourceCurrent = polarity * (diodeEquivalentCurrent - diodeEquivalentConductance * bodyDiodeVoltage);
    rightHandSide[TD] += diodeSourceCurrent; rightHandSide[TRP] -= diodeSourceCurrent;
    const gateResistanceConductance = temperature.gg, sourceResistanceConductance = temperature.gs, parallelDrainConductance = temperature.gds, bodyResistanceConductance = temperature.gbpr, stampValues = this.sv;
    stampValues[0] = drainResistanceConductance + parallelDrainConductance + diodeEquivalentConductance; stampValues[1] = gateResistanceConductance; stampValues[2] = sourceResistanceConductance + parallelDrainConductance + bodyResistanceConductance; stampValues[3] = drainResistanceConductance + drainConductanceMos + reverseModeFlag * transconductance + gateDrainConductance; stampValues[4] = sourceResistanceConductance + drainConductanceMos + normalModeFlag * transconductance + gateSourceConductance; stampValues[5] = gateResistanceConductance + gateDrainConductance + gateSourceConductance;
    stampValues[6] = -gateResistanceConductance; stampValues[7] = -drainResistanceConductance; stampValues[8] = -gateResistanceConductance; stampValues[9] = -gateDrainConductance; stampValues[10] = -gateSourceConductance; stampValues[11] = -sourceResistanceConductance; stampValues[12] = -drainResistanceConductance; stampValues[13] = (normalModeFlag - reverseModeFlag) * transconductance - gateDrainConductance; stampValues[14] = -drainConductanceMos - normalModeFlag * transconductance;
    stampValues[15] = -(normalModeFlag - reverseModeFlag) * transconductance - gateSourceConductance; stampValues[16] = -sourceResistanceConductance; stampValues[17] = -drainConductanceMos - reverseModeFlag * transconductance; stampValues[18] = -parallelDrainConductance; stampValues[19] = -parallelDrainConductance; stampValues[20] = diodeEquivalentConductance + bodyResistanceConductance; stampValues[21] = -bodyResistanceConductance; stampValues[22] = -diodeEquivalentConductance; stampValues[23] = -bodyResistanceConductance; stampValues[24] = -diodeEquivalentConductance; stampValues[25] = 0; stampValues[26] = 0;
    // gdq: Dd += gdq, Ds -= gdq, DPd -= gdq, DPs += gdq
    stampValues[0] += quasiSaturationStamp; stampValues[26] -= quasiSaturationStamp; stampValues[12] -= quasiSaturationStamp; stampValues[25] += quasiSaturationStamp;
    for (let stampIndex = 0; stampIndex < 27; stampIndex++) {
      const rowNode = sevenNodes[STAMPS[stampIndex][0]], columnNode = sevenNodes[STAMPS[stampIndex][1]];
      if (rowNode > 0 && columnNode > 0) at(ctx, rowNode - 1, columnNode - 1, stampValues[stampIndex]);
    }
    for (let terminalIndex = 0; terminalIndex < 7; terminalIndex++) if (sevenNodes[terminalIndex] > 0) ctx.z[sevenNodes[terminalIndex] - 1] += rightHandSide[terminalIndex];
  }
  /** ngspice VDMOSconvTest (its MOS term uses -gm delvgs in both modes) */
  converged(ctx: Ctx) {
    const [gateSourceVoltage, drainSourceVoltage, bodyDiodeVoltage] = this.volts(ctx);
    const gateDrainVoltage = gateSourceVoltage - drainSourceVoltage, previousGateDrainVoltage = this.vgs - this.vds, gateSourceDelta = gateSourceVoltage - this.vgs, drainSourceDelta = drainSourceVoltage - this.vds, gateDrainDelta = gateDrainVoltage - previousGateDrainVoltage;
    const projectedDrainCurrent = this.mode >= 0 ? this.cd - this.gm * gateSourceDelta + this.gds * drainSourceDelta : this.cd - this.gm * gateDrainDelta + this.gds * drainSourceDelta;
    const relativeTolerance = CONV.reltol, absoluteTolerance = CONV.abstol;
    if (Math.abs(projectedDrainCurrent - this.cd) >= relativeTolerance * Math.max(Math.abs(projectedDrainCurrent), Math.abs(this.cd)) + absoluteTolerance) return false;
    const projectedDiodeCurrent = this.dcd + this.dgd * (bodyDiodeVoltage - this.vd);
    return Math.abs(projectedDiodeCurrent - this.dcd) <= relativeTolerance * Math.max(Math.abs(projectedDiodeCurrent), Math.abs(this.dcd)) + absoluteTolerance;
  }
  accept(ctx: Ctx) {
    // vdmos.rs pin_currents: the current into each terminal from the last load's linearisation
    const sevenNodes = this.nodes7(), terminalCurrents = [0, 0, 0, 0, 0, 0, 0], stampValues = this.sv;
    for (let stampIndex = 0; stampIndex < 27; stampIndex++) terminalCurrents[STAMPS[stampIndex][0]] += stampValues[stampIndex] * nv(ctx, sevenNodes[STAMPS[stampIndex][1]]);
    for (let terminalIndex = 0; terminalIndex < 7; terminalIndex++) terminalCurrents[terminalIndex] -= this.rhs[terminalIndex];
    const [drainNode, gateNode, sourceNode, internalDrainNode, internalGateNode, internalSourceNode, bodyAnodeNode] = sevenNodes;
    this.pinI[0] = terminalCurrents[TD] + (internalDrainNode === drainNode ? terminalCurrents[TDP] : 0);
    this.pinI[1] = terminalCurrents[TG] + (internalGateNode === gateNode ? terminalCurrents[TGP] : 0);
    this.pinI[2] = terminalCurrents[TS] + (internalSourceNode === sourceNode ? terminalCurrents[TSP] : 0) + (bodyAnodeNode === sourceNode ? terminalCurrents[TRP] : 0);
    if (this.pinI.length >= 4) this.pinI[3] = 0;
    this.vgs1 = this.vgs; this.vds1 = this.vds; this.cap1[0] = this.cap[0]; this.cap1[1] = this.cap[1];
    for (const chargeState of this.qs) chargeState.accept();
  }
  lte(ctx: Ctx, record: LteRec) { for (const chargeState of this.qs) recState(ctx, record, ctx.dc ? chargeState.q1 : chargeState.q0, chargeState.c0); }
  save() { return { v: [this.vgs, this.vds, this.vd, this.von, this.vgs1, this.vds1, this.cap1[0], this.cap1[1]], q: this.qs.map(chargeState => [chargeState.q1, chargeState.c1, chargeState.q2]) }; }
  restore(state: any) {
    if (!state || !Array.isArray(state.v)) return;
    [this.vgs, this.vds, this.vd, this.von, this.vgs1, this.vds1] = state.v;
    this.cap1 = state.v.slice(6, 8);
    if (Array.isArray(state.q)) state.q.forEach((chargeHistory: number[], stateIndex: number) => { if (this.qs[stateIndex]) [this.qs[stateIndex].q1, this.qs[stateIndex].c1, this.qs[stateIndex].q2] = chargeHistory; });
    this.started = true;
  }
  nlDesc(ctx: Ctx) { return `drain ${nv(ctx, this.n[0]).toFixed(3)} V, gate ${nv(ctx, this.n[1]).toFixed(3)} V, source ${nv(ctx, this.n[2]).toFixed(3)} V`; }
}
// devices.ts builds a MOSFET of variant vdmos (or vdmos = 1) with this class
MOS_ALT.vdmos = Vdmos as unknown as DevCtor;
export const DEVICES: Record<string, DevCtor> = {};
export const DISCRETE: string[] = [];
export function dcGroups(_part: BscPart): number[][] | null { return null; }
