// The pins of the models_b.rs chips in the JS live engine (the mcu of mcu.ts and mcu-gpio.ts, the displays of mcu.ts and
// display.ts): the pin classes (supply, ground, reset), common.rs Led as the ESD clamp, models_b.rs Base (supply current,
// clamps, leaks, pulls) and names_of for an mcu.
import type { BscPart } from '../../types';
import { nv, stG, stI, type Ctx } from '../devices';
import { pnjlimL } from '../solver';
import { detectLang, mcuSpecs } from '../../../editor/symbols/mcu-code';
import { EXT_PINS } from '../../../editor/symbols/ext-pins';

export const VT = 1.38064852e-23 / 1.6021766208e-19 * 300.15;
/** diag.rs eng */
export function eng(voltage: number, unit: string): string {
  if (!isFinite(voltage)) return `${isNaN(voltage) ? 'NaN' : voltage > 0 ? 'inf' : '-inf'} ${unit}`;
  const absVoltage = Math.abs(voltage);
  if (absVoltage === 0) return `0 ${unit}`;
  const exponentialText = (digits: number) => voltage.toExponential(digits).replace('e+', 'e');
  if (absVoltage < 1e-15) return `${exponentialText(2)} ${unit}`;
  if (absVoltage >= 1e15) return `${exponentialText(3)} ${unit}`;
  for (const [scale, prefix] of [[1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f']] as [number, string][]) {
    if (absVoltage >= scale * 0.9995) return `${(voltage / scale).toFixed(3).replace(/0+$/, '').replace(/\.$/, '')} ${prefix}${unit}`;
  }
  return `${voltage} ${unit}`;
}

// ------------------------------------------------------------------ pin classes (models_b.rs)
export function base(pinName: string) { const upperName = pinName.toUpperCase(), separator = upperName.lastIndexOf('_'); return separator >= 0 && /^[0-9]+$/.test(upperName.slice(separator + 1)) ? upperName.slice(0, separator) : upperName; }
export const isMainSupply = (pinName: string) => ['VDD', 'VCC', 'DVDD', 'VDDIO', 'VCCIO', 'V3', '3V3', '5V', 'VIN', 'V+'].includes(base(pinName));
export const isSupply = (pinName: string) => isMainSupply(pinName) || ['AVCC', 'AVDD', 'VDDA', 'VCCA', 'VBAT'].includes(base(pinName));
export const isGround = (pinName: string) => { const baseName = base(pinName); return ['GND', 'VSS', 'AGND', 'DGND', 'VSSA', 'PGND', 'V-', 'EP', 'PAD'].includes(baseName) || baseName.startsWith('GND') || baseName.startsWith('VSS'); };

/** common.rs Led: a junction a -> k with IS and n (the ESD clamps, a backlight), pnjlim against its last load, its own
 *  convergence test */
export class Clamp {
  vte: number; vcrit: number; vd = 0; id = 0; gd = 0;
  constructor(public a: number, public k: number, public is: number, emissionCoefficient: number) { this.vte = emissionCoefficient * VT; this.vcrit = this.vte * Math.log(this.vte / (Math.SQRT2 * is)); }
  iv(voltage: number): [number, number] {
    if (voltage < -5 * this.vte) return [-this.is + 1e-12 * voltage, 1e-12];
    const normalizedVoltage = voltage / this.vte;
    // num.rs exp_lim: linear above 80
    const expValue = normalizedVoltage > 80 ? Math.exp(80) * (1 + normalizedVoltage - 80) : Math.exp(normalizedVoltage), expDerivative = normalizedVoltage > 80 ? Math.exp(80) : expValue;
    return [this.is * (expValue - 1) + 1e-12 * voltage, this.is * expDerivative / this.vte + 1e-12];
  }
  limit(context: Ctx): boolean { const [limitedVoltage, limited] = pnjlimL(nv(context, this.a) - nv(context, this.k), this.vd, this.vte, this.vcrit); this.vd = limitedVoltage; return limited; }
  stamp(context: Ctx) {
    const [current, conductance] = this.iv(this.vd);
    // cx.gmin (1e-12) across the junction, as LoadCtx gives it
    this.id = current + 1e-12 * this.vd; this.gd = conductance + 1e-12;
    stG(context, this.a, this.k, this.gd);
    stI(context, this.a, this.k, this.id - this.gd * this.vd);
  }
  converged(context: Ctx) {
    const diodeVoltage = nv(context, this.a) - nv(context, this.k), predictedCurrent = this.id + this.gd * (diodeVoltage - this.vd);
    return Math.abs(predictedCurrent - this.id) <= 1e-3 * Math.max(Math.abs(predictedCurrent), Math.abs(this.id)) + 1e-12;
  }
  current(context: Ctx) { return this.iv(nv(context, this.a) - nv(context, this.k))[0]; }
}

/** models_b.rs Base: supply pins draw shares of the supply current (main pins share 1, analog supplies 5 %, VBAT 1e-4),
 *  every other pin has clamps to VDD / GND and 1 GOhm to GND; pull resistors */
export class Base {
  sup: [number, number, number][] = [];
  leak: number[] = [];
  pulls: [number, number, number][] = [];
  clamps: [Clamp, Clamp, number, number, number][] = [];
  gnd: number | null; vdd: number | null;
  constructor(public nets: number[], pinNames: string[], skipClamps: number[] = []) {
    const groundPins = pinNames.map((_name, pinIndex) => pinIndex).filter(pinIndex => isGround(pinNames[pinIndex]));
    const supplyPins = pinNames.map((_name, pinIndex) => pinIndex).filter(pinIndex => isSupply(pinNames[pinIndex]) && !groundPins.includes(pinIndex));
    const mainSupplyPins = supplyPins.filter(pinIndex => isMainSupply(pinNames[pinIndex]));
    this.vdd = mainSupplyPins[0] ?? supplyPins[0] ?? null;
    this.gnd = groundPins[0] ?? null;
    if (this.gnd !== null) {
      const mainCount = Math.max(1, mainSupplyPins.length);
      for (const supplyPin of supplyPins) this.sup.push([supplyPin, this.gnd, mainSupplyPins.includes(supplyPin) || !mainSupplyPins.length ? 1 / mainCount : base(pinNames[supplyPin]) === 'VBAT' ? 1e-4 : 0.05]);
    }
    for (let pinIndex = 0; pinIndex < pinNames.length; pinIndex++) {
      if (supplyPins.includes(pinIndex) || groundPins.includes(pinIndex)) continue;
      this.leak.push(pinIndex);
      if (skipClamps.includes(pinIndex)) continue;
      if (this.vdd !== null && this.gnd !== null) this.clamps.push([new Clamp(nets[pinIndex], nets[this.vdd], 1e-14, 1), new Clamp(nets[this.gnd], nets[pinIndex], 1e-14, 1), pinIndex, this.vdd, this.gnd]);
    }
  }
  pull(pinA: number, pinB: number, resistance: number) { if (resistance > 0 && pinA !== pinB) this.pulls.push([pinA, pinB, resistance]); }
  gnet() { return this.gnd === null ? 0 : this.nets[this.gnd]; }
  /** the linear part: leaks and pulls */
  stampLin(context: Ctx) {
    const groundNet = this.gnet();
    for (const leakPin of this.leak) stG(context, this.nets[leakPin], groundNet, 1e-9);
    for (const [netA, netB, resistance] of this.pulls) stG(context, this.nets[netA], this.nets[netB], 1 / resistance);
  }
  limit(context: Ctx): boolean { let anyLimited = false; for (const [upperClamp, lowerClamp] of this.clamps) { if (upperClamp.limit(context)) anyLimited = true; if (lowerClamp.limit(context)) anyLimited = true; } return anyLimited; }
  /** the nonlinear part at the iterate: the supply (exp-free tanh) and the clamps at their limited voltages */
  stampNL(context: Ctx, supplyCurrent: number) {
    for (const [supplyPin, groundPin, currentWeight] of this.sup) {
      const netA = this.nets[supplyPin], netB = this.nets[groundPin], nominalCurrent = supplyCurrent * currentWeight, voltage = nv(context, netA) - nv(context, netB), tanhValue = Math.tanh(voltage / 0.3), conductance = nominalCurrent * (1 - tanhValue * tanhValue) / 0.3;
      stG(context, netA, netB, conductance + 1e-12);
      stI(context, netA, netB, nominalCurrent * tanhValue - conductance * voltage);
    }
    for (const [upperClamp, lowerClamp] of this.clamps) { upperClamp.stamp(context); lowerClamp.stamp(context); }
  }
  converged(context: Ctx) { for (const [upperClamp, lowerClamp] of this.clamps) if (!upperClamp.converged(context) || !lowerClamp.converged(context)) return false; return true; }
  supI(context: Ctx, supplyPin: number, groundPin: number, nominalCurrent: number) { const voltage = nv(context, this.nets[supplyPin]) - nv(context, this.nets[groundPin]); return nominalCurrent * Math.tanh(voltage / 0.3) + 1e-12 * voltage; }
  /** adds this block's pin currents to out */
  pinCurrents(context: Ctx, supplyCurrent: number, currents: number[]) {
    for (const [supplyPin, groundPin, currentWeight] of this.sup) { const branchCurrent = this.supI(context, supplyPin, groundPin, supplyCurrent * currentWeight); currents[supplyPin] += branchCurrent; currents[groundPin] -= branchCurrent; }
    for (const leakPin of this.leak) { const leakCurrent = (nv(context, this.nets[leakPin]) - nv(context, this.gnet())) * 1e-9; currents[leakPin] += leakCurrent; if (this.gnd !== null) currents[this.gnd] -= leakCurrent; }
    for (const [pinA, pinB, resistance] of this.pulls) { const pullCurrent = (nv(context, this.nets[pinA]) - nv(context, this.nets[pinB])) / resistance; currents[pinA] += pullCurrent; currents[pinB] -= pullCurrent; }
    for (const [upperClamp, lowerClamp, pinIndex, supplyPin, groundPin] of this.clamps) { const upperCurrent = upperClamp.current(context), lowerCurrent = lowerClamp.current(context); currents[pinIndex] += upperCurrent - lowerCurrent; currents[supplyPin] -= upperCurrent; currents[groundPin] += lowerCurrent; }
  }
  isup(context: Ctx, supplyCurrent: number) { let totalCurrent = 0; for (const [supplyPin, groundPin, currentWeight] of this.sup) totalCurrent += this.supI(context, supplyPin, groundPin, supplyCurrent * currentWeight); return totalCurrent; }
  vddV(context: Ctx) { return this.vdd !== null && this.gnd !== null ? nv(context, this.nets[this.vdd]) - nv(context, this.nets[this.gnd]) : 0; }
  v(context: Ctx, pinIndex: number) { return nv(context, this.nets[pinIndex]) - (this.gnd === null ? 0 : nv(context, this.nets[this.gnd])); }
}

/** models_b.rs names_of for an mcu: a program in the MCU language declares VDD, GND and its pins; else the pinout, the
 *  6-pin default or numbers */
export function mcuNames(part: BscPart): string[] {
  const params = part.p ?? {}, pinCount = part.pins.length;
  if (part.variant && part.variant !== 'generic') {
    // a preset chip: its pin table (tables.rs, the same order as the symbol of ext-pins.ts), numbers past its end
    const pinTableDef = EXT_PINS.mcu as unknown as { spec?: (variant?: string, params?: Record<string, any>) => { pins: { name: string }[] } };
    const pinNames = pinTableDef.spec ? pinTableDef.spec(part.variant, params).pins.map(pinSpec => pinSpec.name) : [];
    return Array.from({ length: pinCount }, (_name, pinIndex) => pinNames[pinIndex] ?? String(pinIndex + 1));
  }
  const code = typeof params.code === 'string' ? params.code : '';
  if (code.trim() && detectLang(code, params.lang) === 'mcu') {
    const pinNames = ['VDD', 'GND', ...mcuSpecs(code).map(declaredPin => declaredPin.name)];
    if (pinNames.length === pinCount) return pinNames;
  }
  if (typeof params.pinout === 'string') { const pinNames = params.pinout.split(/\s+/).filter(Boolean).map((token: string) => { const separator = token.lastIndexOf(':'); return separator >= 0 ? token.slice(0, separator) : token; }); if (pinNames.length === pinCount) return pinNames; }
  if (pinCount === 6) return ['VDD', 'GND', 'PA0', 'PA1', 'PB0', 'PB1'];
  return Array.from({ length: pinCount }, (_name, pinIndex) => String(pinIndex + 1));
}
