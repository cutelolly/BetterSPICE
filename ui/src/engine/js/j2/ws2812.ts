// ws2812: the addressable RGB LED, ported from crates/bs-engine/src/devices/ext/power.rs Ws2812. Pins VDD, DOUT, GND, DIN.
// DIN is high above half the supply; a pulse longer than t_th (0.6 us) is a 1. The first nbits (24, sk6812_rgbw 32) bits of
// a frame are latched as the colour, the rest pass to DOUT (a 50 ohm drive between VDD and GND with a 10 ns edge); a low
// longer than t_reset (50 us) ends the frame. The supply draws idd plus i_led per channel at full scale, i tanh(v / 0.3).
import type { BscPart } from '../../types';
import { Dev, Edge, nv, stG, stI, stGm, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';

/** common.rs Drive: a pin o driven through conductance g to w of the way from l to h (w 0..1), the current returning
 *  through h (w of it) and l (the rest): i = g (vo - w vh - (1 - w) vl). Stamped as two transconductances per path. */
export function stDrive(ctx: Ctx, outputNode: number, highNode: number, lowNode: number, conductance: number, highFraction: number) {
  const highConductance = highFraction * conductance, lowConductance = (1 - highFraction) * conductance;
  if (highConductance) { stGm(ctx, outputNode, highNode, outputNode, lowNode, highConductance); stGm(ctx, outputNode, highNode, highNode, lowNode, -highConductance * highFraction); }
  if (lowConductance) { stGm(ctx, outputNode, lowNode, outputNode, lowNode, lowConductance); stGm(ctx, outputNode, lowNode, highNode, lowNode, -lowConductance * highFraction); }
}
/** common.rs Drive::currents: (into o, into h, into l) */
export function driveCurrents(ctx: Ctx, outputNode: number, highNode: number, lowNode: number, conductance: number, highFraction: number): [number, number, number] {
  const outputCurrent = conductance * (nv(ctx, outputNode) - highFraction * nv(ctx, highNode) - (1 - highFraction) * nv(ctx, lowNode));
  return [outputCurrent, -highFraction * outputCurrent, -(1 - highFraction) * outputCurrent];
}
const pnum = (params: Record<string, any>, key: string, fallback: number) => { const rawValue = params[key]; return rawValue === undefined || rawValue === null || rawValue === '' || !isFinite(Number(rawValue)) ? fallback : Number(rawValue); };
const VARIANTS = ['ws2812b', 'sk6812_rgbw'];

class Ws2812 extends Dev {
  spec: ParamSpec = {};
  /** power.rs Ws2812 digital: the latched colour as a bus of nbits */
  digital(channels: [string, number, number][]) { if (!this.open && !this.loadDiags.length) channels.push(['color', this.nbits, this.color]); }
  nl = true; iter = true; rust = true;
  lvl = new Edge(0, 10e-9);
  nbits = 24; iLed = 12e-3; tTh = 0.6e-6; tReset = 50e-6; idd = 1e-3;
  din = false; tRise = 0; tFall = 0; shift = 0; count = 0; color = 0; pass = false;
  setup() {
    const params = this.part.p ?? {};
    const variant = this.part.variant ?? 'ws2812b';
    if (!VARIANTS.includes(variant)) {
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (ws2812) variant "${variant}" is unknown. Allowed values: ${VARIANTS.join(', ')}.`, fix: `Set the variant of ${this.id} to one of ${VARIANTS.join(', ')}.` }];
      return;
    }
    this.nbits = variant === 'sk6812_rgbw' ? 32 : 24;
    this.iLed = pnum(params, 'i_led', 12e-3); this.tTh = pnum(params, 't_th', 0.6e-6); this.tReset = pnum(params, 't_reset', 50e-6); this.idd = pnum(params, 'idd', 1e-3);
  }
  high(ctx: Ctx) { const groundVoltage = nv(ctx, this.n[2]); return nv(ctx, this.n[3]) - groundVoltage > 0.5 * (nv(ctx, this.n[0]) - groundVoltage); }
  iSupply() {
    let channelSum = 0;
    for (let byteIndex = 0; byteIndex < this.nbits / 8; byteIndex++) channelSum += Math.floor(this.color / Math.pow(2, 8 * byteIndex)) % 256;
    return this.idd + channelSum * this.iLed / 255;
  }
  stampNL(ctx: Ctx) {
    const [supplyNode, dataOutNode, groundNode] = this.n;
    stDrive(ctx, dataOutNode, supplyNode, groundNode, 1 / 50, this.lvl.value(ctx.t));
    const supplyVoltage = nv(ctx, supplyNode) - nv(ctx, groundNode), supplyCurrent = this.iSupply(), tanhVoltage = Math.tanh(supplyVoltage / 0.3), supplyConductance = supplyCurrent * (1 - tanhVoltage * tanhVoltage) / 0.3;
    stG(ctx, supplyNode, groundNode, supplyConductance);
    stI(ctx, supplyNode, groundNode, supplyCurrent * tanhVoltage - supplyConductance * supplyVoltage);
  }
  event(ctx: Ctx) { return !ctx.dc && this.high(ctx) !== this.din; }
  accept(ctx: Ctx) {
    const time = ctx.t, inputHigh = this.high(ctx);
    let stateChanged = false;
    if (!inputHigh && !this.din && this.count > 0 && time - this.tFall > this.tReset) { this.count = 0; this.pass = false; stateChanged = true; }
    let skipChangeFlag = false;
    if (inputHigh !== this.din) {
      const wasPassing = this.pass;
      this.din = inputHigh;
      if (ctx.dc) skipChangeFlag = true;
      else {
        if (inputHigh) {
          if (time - this.tFall > this.tReset) { this.count = 0; this.pass = false; }
          this.tRise = time;
          if (this.pass) this.lvl.go(time, 1);
        } else {
          this.tFall = time;
          if (wasPassing) this.lvl.go(time, 0);
          else {
            const receivedBit = time - this.tRise > this.tTh ? 1 : 0;
            this.shift = (this.shift * 2 + receivedBit) % 4294967296;
            this.count++;
            if (this.count === this.nbits) { this.color = this.shift % Math.pow(2, this.nbits); this.pass = true; }
          }
        }
        stateChanged = true;
      }
    }
    if (stateChanged && !skipChangeFlag) this.changed = true;
    const [supplyNode, dataOutNode, groundNode] = this.n;
    const [outputCurrent, highSupplyCurrent, lowSupplyCurrent] = driveCurrents(ctx, dataOutNode, supplyNode, groundNode, 1 / 50, this.lvl.value(time));
    const supplyLoadCurrent = this.iSupply() * Math.tanh((nv(ctx, supplyNode) - nv(ctx, groundNode)) / 0.3);
    this.pinI[1] = outputCurrent; this.pinI[0] = highSupplyCurrent + supplyLoadCurrent; this.pinI[2] = lowSupplyCurrent - supplyLoadCurrent; this.pinI[3] = 0;
  }
  nextBreakpoint(time: number) {
    const resetTime = this.tFall + this.tReset;
    const nextReset = this.count > 0 && !this.din && resetTime > time ? resetTime : Infinity;
    return Math.min(nextReset, this.lvl.nextBreakpoint(time));
  }
  rgb(): [number, number, number] {
    const rgbColor = Math.floor(this.color / Math.pow(2, this.nbits - 24));
    return [Math.floor(rgbColor / 256) % 256, Math.floor(rgbColor / 65536) % 256, rgbColor % 256];
  }
  extra() { const [red, green, blue] = this.rgb(); return { r: red, g: green, b: blue }; }
}

export const DEVICES: Record<string, DevCtor> = { ws2812: Ws2812 };
export const DISCRETE: string[] = ['ws2812'];
export function dcGroups(_part: BscPart): number[][] | null { return null; }
