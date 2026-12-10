// display modules, ported from crates/bs-engine/src/devices/ext/models_b_display.rs (Display): behavioural controllers on
// real pins. Every variant: supply current from VDD / VCC (state dependent), ESD clamps and 1 GOhm leaks on the logic pins
// (models_b.rs Base), Schmitt inputs sampled at their edges (event locates every crossing), outputs behind a resistance
// with 50 ns enable edges, a backlight LED where the module has one. Below the power-on level the controller sits in
// reset; it powers up in its datasheet reset state.
// - hd44780 (16x2 LCD): RS / RW / E / D0-D7 with 40 k pull-ups, 8- or 4-bit writes latched on E falling, the instruction
//   set with execution times (37 us, 1.52 ms for clear / home; a write while busy is lost and warned once), busy-flag /
//   address and data reads, the 2-line DDRAM map and display shift; V0 10 k to VDD; backlight A-K an LED.
// - oled_i2c / oled_spi (SSD1306): I2C target at addr (0x3C, ACK on SDA, Co / D/C control bytes, 4.7 k pull-ups) or 4-wire
//   SPI (mode 0, DC with the 8th bit, RES); commands with their argument counts, the three addressing modes; supply idd +
//   0.5 mA + 22 mA x lit fraction x contrast with display and charge pump on.
// - tft_spi (ILI9341 240x320): SPI, sleep out / display on, CASET / PASET / RAMWR with RGB565 pixels, MADCTL MV; LED pin:
//   backlight LED behind 10 ohm.
// - epaper (SSD1680 class): SPI, BUSY high during the hardware / software reset (2 ms / 10 ms) and a refresh (0x20,
//   t_refresh); RAM written with 0x24 is shown at each refresh; deep sleep (0x10).
import type { BscPart } from '../../types';
import { Dev, Edge, stG, type Ctx, type ParamSpec } from '../devices';
import { Base, Clamp, VT } from './mcu-pins';
import { stDrive, driveCurrents } from './ws2812';
import type { DevCtor } from './index';

const pnum = (params: Record<string, any>, key: string, fallback: number) => { const rawValue = params[key]; return rawValue === undefined || rawValue === null || rawValue === '' || !isFinite(Number(rawValue)) ? fallback : Number(rawValue); };
/** tables.rs: the pins of each variant */
const PINS: Record<string, string[]> = {
  hd44780: ['VSS', 'VDD', 'V0', 'RS', 'RW', 'E', 'D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'A', 'K'],
  oled_i2c: ['GND', 'VCC', 'SCL', 'SDA'],
  oled_spi: ['GND', 'VCC', 'D0', 'D1', 'RES', 'DC', 'CS'],
  tft_spi: ['VCC', 'GND', 'CS', 'RESET', 'DC', 'SDI', 'SCK', 'LED', 'SDO'],
  epaper: ['VCC', 'GND', 'DIN', 'CLK', 'CS', 'DC', 'RST', 'BUSY'],
};
const VARS = ['hd44780', 'oled_i2c', 'oled_spi', 'tft_spi', 'epaper'];
const NONE = -1;
const popcount = (value: number) => { let count = 0; while (value) { count += value & 1; value >>>= 1; } return count; };
/** i64::rem_euclid */
const remE = (value: number, modulus: number) => ((value % modulus) + modulus) % modulus;

/** output pin: a Norton drive between the supply and ground pins; en ramps the drive, od drives low only */
class Out {
  en = new Edge(0, 50e-9); val = false;
  constructor(public pin: number, public od: boolean, public rout: number) {}
  gw(time: number): [number, number] { return [this.en.value(time) / this.rout, this.od ? 0 : this.val ? 1 : 0]; }
  /** drive (en) at value val from time t; true = changed */
  set(time: number, dcPoint: boolean, enabled: boolean, value: boolean): boolean {
    const target = enabled ? 1 : 0;
    if (!(target !== this.en.target || (enabled && value !== this.val))) return false;
    this.val = value;
    if (dcPoint) this.en = new Edge(target, this.en.tr); else this.en.go(time, target);
    return true;
  }
}

// ---------------------------------------------------------------- HD44780
class Lcd {
  dd = new Uint8Array(80).fill(0x20); ac = 0; cg = false; inc = true; shiftW = false; on = false; cursor = false; dl8 = true; lines2 = false;
  dshift = 0; nib: number | null = null; rdLo = false; busyUntil = -1; lost = false;
  idx(address: number) { if (this.lines2) { const maskedAddress = address & 0x7f; return maskedAddress >= 0x40 ? 40 + ((maskedAddress - 0x40) % 40) : maskedAddress % 40; } return (address & 0x7f) % 80; }
  stepAc(increment: boolean) {
    const address = this.ac;
    if (this.lines2) this.ac = increment ? (address === 0x27 ? 0x40 : address === 0x67 ? 0 : address + 1) : (address === 0x40 ? 0x27 : address === 0 ? 0x67 : address - 1);
    else this.ac = increment ? (address === 0x4f ? 0 : address + 1) : (address === 0 ? 0x4f : address - 1);
    this.ac &= 0xff;
  }
  span() { return this.lines2 ? 40 : 80; }
  /** an instruction (rs false) or a data byte; returns the execution time */
  exec(registerSelect: boolean, byteValue: number): number {
    if (registerSelect) {
      if (this.cg) this.ac = (this.ac + 1) & 0x3f;
      else {
        this.dd[this.idx(this.ac)] = byteValue;
        this.stepAc(this.inc);
        if (this.shiftW) this.dshift = remE(this.dshift + (this.inc ? 1 : -1), this.span());
      }
      return 41e-6;
    }
    if (byteValue & 0x80) { this.ac = byteValue & 0x7f; this.cg = false; }
    else if (byteValue & 0x40) { this.ac = byteValue & 0x3f; this.cg = true; }
    else if (byteValue & 0x20) { const eightBit = (byteValue & 0x10) !== 0; if (this.dl8 !== eightBit) this.nib = null; this.dl8 = eightBit; this.lines2 = (byteValue & 0x08) !== 0; }
    else if (byteValue & 0x10) { const shiftRight = (byteValue & 0x04) !== 0; if (byteValue & 0x08) this.dshift = remE(this.dshift + (shiftRight ? -1 : 1), this.span()); else this.stepAc(shiftRight); }
    else if (byteValue & 0x08) { this.on = (byteValue & 0x04) !== 0; this.cursor = (byteValue & 0x03) !== 0; }
    else if (byteValue & 0x04) { this.inc = (byteValue & 0x02) !== 0; this.shiftW = (byteValue & 0x01) !== 0; }
    else if (byteValue & 0x02) { this.ac = 0; this.cg = false; this.dshift = 0; return 1.52e-3; }
    else if (byteValue & 0x01) { this.dd.fill(0x20); this.ac = 0; this.cg = false; this.inc = true; this.dshift = 0; return 1.52e-3; }
    return 37e-6;
  }
  /** visible character k (0..31: row 1 then row 2) */
  visible(characterIndex: number) {
    const row = Math.floor(characterIndex / 16), column = characterIndex % 16;
    if (this.lines2) return this.dd[row * 40 + remE(column + this.dshift, 40)];
    return row === 0 ? this.dd[remE(column + this.dshift, 80)] : 0x20;
  }
  /** the cursor's place on the glass (0..31) or -1 off screen / hidden */
  cursorAt() {
    if (!this.cursor || this.cg) return -1;
    const addressIndex = this.idx(this.ac);
    const [row, column] = this.lines2 ? [Math.floor(addressIndex / 40), remE(addressIndex % 40 - this.dshift, 40)] : [0, remE(addressIndex - this.dshift, 80)];
    return column < 16 ? row * 16 + column : -1;
  }
}

// ---------------------------------------------------------------- SSD1306
class Oled {
  ram = new Uint8Array(1024); on = false; cp = false; contrast = 0x7f; allOn = false; invert = false; mode = 2;
  col = 0; page = 0; c0 = 0; c1 = 127; p0 = 0; p1 = 7; cmd = 0; need = 0; args = [0, 0, 0, 0, 0, 0]; got = 0; bytes = 0;
  reset() { const retainedRam = this.ram; Object.assign(this, new Oled()); this.ram = retainedRam; }
  static nargs(commandByte: number) { return [0x81, 0x8d, 0x20, 0xa8, 0xd3, 0xda, 0xd5, 0xd9, 0xdb].includes(commandByte) ? 1 : [0x21, 0x22, 0xa3].includes(commandByte) ? 2 : commandByte === 0x29 || commandByte === 0x2a ? 5 : commandByte === 0x26 || commandByte === 0x27 ? 6 : 0; }
  command(commandByte: number) {
    if (this.need > 0) {
      this.args[this.got++] = commandByte;
      this.need--;
      if (this.need === 0) {
        const commandArgs = this.args;
        if (this.cmd === 0x81) this.contrast = commandArgs[0];
        else if (this.cmd === 0x8d) this.cp = (commandArgs[0] & 0x04) !== 0;
        else if (this.cmd === 0x20) this.mode = commandArgs[0] & 3;
        else if (this.cmd === 0x21) { this.c0 = commandArgs[0] & 0x7f; this.c1 = commandArgs[1] & 0x7f; this.col = this.c0; }
        else if (this.cmd === 0x22) { this.p0 = commandArgs[0] & 7; this.p1 = commandArgs[1] & 7; this.page = this.p0; }
      }
      return;
    }
    const argumentCount = Oled.nargs(commandByte);
    if (argumentCount > 0) { this.cmd = commandByte; this.need = argumentCount; this.got = 0; return; }
    if (commandByte === 0xae) this.on = false;
    else if (commandByte === 0xaf) this.on = true;
    else if (commandByte === 0xa4) this.allOn = false;
    else if (commandByte === 0xa5) this.allOn = true;
    else if (commandByte === 0xa6) this.invert = false;
    else if (commandByte === 0xa7) this.invert = true;
    else if (commandByte <= 0x0f) this.col = (this.col & 0xf0) | commandByte;
    else if (commandByte >= 0x10 && commandByte <= 0x1f) this.col = ((commandByte & 0x07) << 4) | (this.col & 0x0f);
    else if (commandByte >= 0xb0 && commandByte <= 0xb7) this.page = commandByte & 7;
  }
  data(dataByte: number) {
    this.bytes++;
    this.ram[(this.page & 7) * 128 + (this.col & 127)] = dataByte;
    if (this.mode === 0) { if (this.col >= this.c1) { this.col = this.c0; this.page = this.page >= this.p1 ? this.p0 : this.page + 1; } else this.col++; }
    else if (this.mode === 1) { if (this.page >= this.p1) { this.page = this.p0; this.col = this.col >= this.c1 ? this.c0 : this.col + 1; } else this.page++; }
    else this.col = this.col >= 127 ? 0 : this.col + 1;
  }
  lit() {
    if (!(this.on && this.cp)) return 0;
    if (this.allOn) return 1;
    let setBits = 0;
    for (const pixelByte of this.ram) setBits += popcount(pixelByte);
    const litFraction = setBits / 8192;
    return this.invert ? 1 - litFraction : litFraction;
  }
  isup() { return this.on && this.cp ? 0.5e-3 + 22e-3 * this.lit() * this.contrast / 255 : 0; }
}

// ---------------------------------------------------------------- ILI9341
class Tft {
  fb = new Uint16Array(240 * 320); sum = [0, 0, 0]; sleep = true; on = false; cmd = 0; args = [0, 0, 0, 0]; got = 0; ramwr = false; mv = false;
  xs = 0; xe = 239; ys = 0; ye = 319; x = 0; y = 0; hi: number | null = null; pixels = 0;
  w() { return this.mv ? 320 : 240; }
  /** software / hardware reset: registers to defaults, the frame memory kept */
  reset() { this.sleep = true; this.on = false; this.cmd = 0; this.got = 0; this.ramwr = false; this.mv = false; this.hi = null; this.xs = 0; this.xe = 239; this.ys = 0; this.ye = 319; this.x = 0; this.y = 0; }
  command(commandByte: number) {
    this.cmd = commandByte; this.got = 0; this.ramwr = false; this.hi = null;
    if (commandByte === 0x01) this.reset();
    else if (commandByte === 0x10) this.sleep = true;
    else if (commandByte === 0x11) this.sleep = false;
    else if (commandByte === 0x28) this.on = false;
    else if (commandByte === 0x29) this.on = true;
    else if (commandByte === 0x2c) { this.ramwr = true; this.x = this.xs; this.y = this.ys; }
  }
  put(colorWord: number) {
    const displayWidth = this.w(), displayHeight = this.mv ? 240 : 320, currentX = this.x, currentY = this.y;
    if (currentX < displayWidth && currentY < displayHeight) {
      const pixelIndex = currentY * displayWidth + currentX, previousColor = this.fb[pixelIndex];
      const rgb = (pixelColor: number) => [(pixelColor >> 11) & 31, (pixelColor >> 5) & 63, pixelColor & 31];
      const oldChannels = rgb(previousColor), newChannels = rgb(colorWord);
      for (let channelIndex = 0; channelIndex < 3; channelIndex++) this.sum[channelIndex] = this.sum[channelIndex] + newChannels[channelIndex] - oldChannels[channelIndex];
      this.fb[pixelIndex] = colorWord;
    }
    this.pixels++;
    if (this.x >= this.xe) { this.x = this.xs; this.y = this.y >= this.ye ? this.ys : (this.y + 1) & 0xffff; }
    else this.x = (this.x + 1) & 0xffff;
  }
  data(dataByte: number) {
    if (this.ramwr) { const highByte = this.hi; this.hi = null; if (highByte === null) this.hi = dataByte; else this.put(((highByte << 8) | dataByte) & 0xffff); return; }
    if (this.got < 4) this.args[this.got] = dataByte;
    this.got = Math.min(this.got + 1, 255);
    const commandArgs = this.args;
    if (this.cmd === 0x2a && this.got === 4) { this.xs = (commandArgs[0] << 8) | commandArgs[1]; this.xe = (commandArgs[2] << 8) | commandArgs[3]; }
    else if (this.cmd === 0x2b && this.got === 4) { this.ys = (commandArgs[0] << 8) | commandArgs[1]; this.ye = (commandArgs[2] << 8) | commandArgs[3]; }
    else if (this.cmd === 0x36 && this.got === 1) this.mv = (commandArgs[0] & 0x20) !== 0;
  }
  mean(channelIndex: number) { return this.sum[channelIndex] / ([31, 63, 31][channelIndex] * (240 * 320)); }
}

// ---------------------------------------------------------------- e-paper
const EPD_BYTES = 16 * 250; // 122 (128) x 250 pixels, 1 bit each
class Epd {
  ram = new Uint8Array(EPD_BYTES).fill(0xff); black = 0; busyUntil = -1; sleep = false; cmd = 0; ptr = 0; refreshes = 0;
  constructor(public tRefresh: number) {}
  command(commandByte: number, time: number) {
    this.cmd = commandByte; this.ptr = 0;
    if (commandByte === 0x12) { this.sleep = false; this.busyUntil = time + 10e-3; }
    else if (commandByte === 0x20) {
      let clearBits = 0;
      for (const pixelByte of this.ram) clearBits += 8 - popcount(pixelByte);
      this.black = clearBits / (EPD_BYTES * 8);
      this.refreshes++;
      this.busyUntil = time + this.tRefresh;
    }
  }
  data(dataByte: number) {
    if (this.cmd === 0x24) { if (this.ptr < EPD_BYTES) this.ram[this.ptr] = dataByte; this.ptr++; }
    else if (this.cmd === 0x10) this.sleep = (dataByte & 0x03) !== 0;
  }
}

interface I2cT { started: boolean; nbits: number; sr: number; first: boolean; addressed: boolean; ackNext: boolean; inAck: boolean; expectCtrl: boolean; single: boolean; dc: boolean }
const i2cDefault = (): I2cT => ({ started: false, nbits: 0, sr: 0, first: false, addressed: false, ackNext: false, inAck: false, expectCtrl: false, single: false, dc: false });
type Ctl = { k: 'lcd'; c: Lcd } | { k: 'oled'; c: Oled } | { k: 'tft'; c: Tft } | { k: 'epd'; c: Epd };
interface Roles { rs: number; rw: number; e: number; d: number[]; v0: number; scl: number; sda: number; sck: number; mosi: number; cs: number; dc: number; res: number; busy: number }
type DiagOut = { code: string; message: string; fix: string; severity?: 'error' | 'warning'; time?: number };
const CH = Array.from({ length: 32 }, (_, characterIndex) => `c${characterIndex}`);

class Display extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true; perStep = true;
  v = 0;
  b!: Base;
  r!: Roles;
  ins: { pin: number; lv: boolean }[] = [];
  outs: Out[] = [];
  ctl!: Ctl;
  i2c = i2cDefault();
  spi = { nbits: 0, sr: 0 };
  /** the backlight LED (common.rs Led) and its pins; for the LED pin the 10 ohm to an internal node */
  bl: { led: Clamp; a: number; k: number } | null = null;
  blR: { l: number; g: number; r: number } | null = null;
  idd = 0; isupV = 0; run = true; addr = 0x3c; tAcc = 0;
  diags: DiagOut[] = [];
  ro: Record<string, number> | null = null;
  setup() {
    const part = this.part, params = part.p ?? {};
    this.loadDiags = []; this.diags = [];
    const variantName = part.variant ?? 'hd44780', variantIndex = VARS.indexOf(variantName);
    if (variantIndex < 0) { this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (display) variant ${part.variant ?? ''} is unknown. Allowed values: ${VARS.join(', ')}.`, fix: `Set ${this.id} variant to one of ${VARS.join(', ')}.` }]; return; }
    this.v = variantIndex;
    // models_b.rs names_of: the variant's pins, numbers past the table
    const pinTable = PINS[variantName], pinNames = this.n.map((_, pinIndex) => pinTable[pinIndex] ?? String(pinIndex + 1));
    const pinIndex = (pinName: string) => pinNames.indexOf(pinName);
    const roles: Roles = { rs: NONE, rw: NONE, e: NONE, d: new Array(8).fill(NONE), v0: NONE, scl: NONE, sda: NONE, sck: NONE, mosi: NONE, cs: NONE, dc: NONE, res: NONE, busy: NONE };
    if (variantIndex === 0) { roles.rs = pinIndex('RS'); roles.rw = pinIndex('RW'); roles.e = pinIndex('E'); roles.v0 = pinIndex('V0'); for (let dataIndex = 0; dataIndex < 8; dataIndex++) roles.d[dataIndex] = pinIndex(`D${dataIndex}`); }
    else if (variantIndex === 1) { roles.scl = pinIndex('SCL'); roles.sda = pinIndex('SDA'); }
    else if (variantIndex === 2) { roles.sck = pinIndex('D0'); roles.mosi = pinIndex('D1'); roles.res = pinIndex('RES'); roles.dc = pinIndex('DC'); roles.cs = pinIndex('CS'); }
    else if (variantIndex === 3) { roles.cs = pinIndex('CS'); roles.res = pinIndex('RESET'); roles.dc = pinIndex('DC'); roles.mosi = pinIndex('SDI'); roles.sck = pinIndex('SCK'); }
    else { roles.mosi = pinIndex('DIN'); roles.sck = pinIndex('CLK'); roles.cs = pinIndex('CS'); roles.dc = pinIndex('DC'); roles.res = pinIndex('RST'); roles.busy = pinIndex('BUSY'); }
    this.r = roles;
    const backlightPins = ['A', 'K', 'LED'].map(pinIndex).filter(index => index !== NONE);
    const noClampPins = roles.v0 !== NONE ? [...backlightPins, roles.v0] : backlightPins;
    const base = new Base(this.n, pinNames, noClampPins);
    this.b = base;
    const supplyPin = base.vdd ?? 0, groundPin = base.gnd ?? 0;
    this.ins = []; this.outs = [];
    if (variantIndex === 0) {
      for (const pin of [roles.rs, roles.rw, roles.e, ...roles.d]) this.ins.push({ pin: pin, lv: false });
      // datasheet pull-up MOS on DB0-DB7, RS, R/W (125 uA at 5 V)
      for (const pin of [roles.rs, roles.rw, ...roles.d]) base.pull(pin, supplyPin, 40e3);
      base.pull(roles.v0, supplyPin, 10e3);
      for (const pin of roles.d) this.outs.push(new Out(pin, false, 300));
    } else if (variantIndex === 1) {
      this.ins.push({ pin: roles.scl, lv: true }, { pin: roles.sda, lv: true });
      const pullResistance = pnum(params, 'r_pull', 4.7e3);
      base.pull(roles.scl, supplyPin, pullResistance); base.pull(roles.sda, supplyPin, pullResistance);
      this.outs.push(new Out(roles.sda, true, 50));
    } else {
      for (const pin of [roles.sck, roles.mosi, roles.cs, roles.dc, roles.res]) this.ins.push({ pin: pin, lv: false });
      if (roles.busy !== NONE) this.outs.push(new Out(roles.busy, false, 100));
    }
    const forwardVoltage = pnum(params, 'vf_bl', 3.1), thermalVoltage = 2 * VT, saturationCurrent = 20e-3 / Math.exp(forwardVoltage / thermalVoltage);
    const anodePin = pinIndex('A'), cathodePin = pinIndex('K'), ledPin = pinIndex('LED');
    this.bl = null; this.blR = null; this.nInternal = 0;
    if (anodePin !== NONE && cathodePin !== NONE) this.bl = { led: new Clamp(this.n[anodePin], this.n[cathodePin], saturationCurrent, 2), a: anodePin, k: cathodePin };
    else if (ledPin !== NONE) { this.bl = { led: new Clamp(0, this.n[groundPin], saturationCurrent, 2), a: ledPin, k: groundPin }; this.blR = { l: ledPin, g: groundPin, r: 10 }; this.nInternal = 1; }
    this.ctl = variantIndex === 0 ? { k: 'lcd', c: new Lcd() } : variantIndex <= 2 ? { k: 'oled', c: new Oled() } : variantIndex === 3 ? { k: 'tft', c: new Tft() } : { k: 'epd', c: new Epd(pnum(params, 't_refresh', 2)) };
    this.idd = pnum(params, 'idd', [1.5e-3, 0.4e-3, 0.4e-3, 6e-3, 0.1e-3][variantIndex]);
    // `as u8`: saturating, NaN 0
    const addressValue = pnum(params, 'addr', 0x3c);
    this.addr = Number.isNaN(addressValue) ? 0 : Math.min(Math.max(Math.trunc(addressValue), 0), 255);
    this.run = true; this.tAcc = 0; this.i2c = i2cDefault(); this.spi = { nbits: 0, sr: 0 };
    this.isupV = this.supply();
    this.ro = null;
  }
  ok() { return !this.open && !this.loadDiags.length; }
  /** the backlight node behind the LED pin's 10 ohm */
  blNode() { return this.internal[0]; }
  vl(ctx: Ctx) { const supplyVoltage = this.b.vddV(ctx); return this.v === 0 ? supplyVoltage : Math.min(supplyVoltage, 3.3); }
  th(): [number, number] { return this.v === 0 ? [0.42, 0.2] : [0.6, 0.4]; }
  runNow(ctx: Ctx) { return this.vl(ctx) > (this.v === 0 ? 2.7 : 2.0); }
  level(ctx: Ctx, input: { pin: number; lv: boolean }) { const supplyVoltage = this.vl(ctx), [highThreshold, lowThreshold] = this.th(), pinVoltage = this.b.v(ctx, input.pin); return input.lv ? pinVoltage > lowThreshold * supplyVoltage : pinVoltage > highThreshold * supplyVoltage; }
  lv(pin: number) { return this.ins.find(input => input.pin === pin)?.lv ?? false; }
  supply() {
    if (!this.run) return 0;
    const controller = this.ctl;
    const extraCurrent = controller.k === 'lcd' ? 0 : controller.k === 'oled' ? controller.c.isup() : controller.k === 'tft' ? (controller.c.sleep ? -0.98 * this.idd : 0) : controller.c.sleep ? -0.99 * this.idd : this.tAcc < controller.c.busyUntil ? 8e-3 : 0;
    return this.idd + extraCurrent;
  }
  powerReset() {
    this.i2c = i2cDefault(); this.spi = { nbits: 0, sr: 0 };
    const controller = this.ctl;
    if (controller.k === 'lcd') controller.c = new Lcd(); else if (controller.k === 'oled') controller.c.reset(); else if (controller.k === 'tft') controller.c.reset(); else controller.c = new Epd(controller.c.tRefresh);
  }
  byte(dataCommand: boolean, byteValue: number, time: number) {
    const controller = this.ctl;
    if (controller.k === 'oled' || controller.k === 'tft') { if (dataCommand) controller.c.data(byteValue); else controller.c.command(byteValue); }
    else if (controller.k === 'epd') { if (dataCommand) controller.c.data(byteValue); else controller.c.command(byteValue, time); }
  }
  /** an input's level at the previous point (just before the edge), with its hysteresis */
  prevBit(ctx: Ctx, pin: number) {
    const previousSolution = ctx.xp!, previousVoltage = (node: number) => (node > 0 ? previousSolution[node - 1] : 0);
    const [highThreshold, lowThreshold] = this.th();
    const supplyVoltage = this.b.vdd !== null && this.b.gnd !== null ? previousVoltage(this.n[this.b.vdd]) - previousVoltage(this.n[this.b.gnd]) : 0;
    const logicSupply = this.v === 0 ? supplyVoltage : Math.min(supplyVoltage, 3.3);
    const pinVoltage = previousVoltage(this.n[pin]) - (this.b.gnd === null ? 0 : previousVoltage(this.n[this.b.gnd]));
    return this.lv(pin) ? pinVoltage > lowThreshold * logicSupply : pinVoltage > highThreshold * logicSupply;
  }
  lcdEdge(ctx: Ctx, rising: boolean): boolean {
    const time = ctx.t, dcPoint = !!ctx.dc, roles = this.r;
    const registerSelect = this.prevBit(ctx, roles.rs), readWrite = this.prevBit(ctx, roles.rw);
    let inputBits = 0;
    for (let dataIndex = 0; dataIndex < 8; dataIndex++) if (this.prevBit(ctx, roles.d[dataIndex])) inputBits |= 1 << dataIndex;
    if (this.ctl.k !== 'lcd') return false;
    const lcd = this.ctl.c, busy = time < lcd.busyUntil;
    if (readWrite) {
      if (rising) {
        const fullByte = registerSelect ? lcd.dd[lcd.idx(lcd.ac)] : ((busy ? 1 : 0) << 7) | (lcd.ac & 0x7f);
        const outputByte = lcd.dl8 ? fullByte : lcd.rdLo ? ((fullByte & 0x0f) << 4) & 0xff : fullByte & 0xf0;
        let changed = false;
        for (let dataIndex = 0; dataIndex < 8; dataIndex++) if (this.outs[dataIndex].set(time, dcPoint, lcd.dl8 || dataIndex >= 4, ((outputByte >> dataIndex) & 1) === 1)) changed = true;
        return changed;
      }
      // E falling: release; a completed data read advances the address counter
      const readComplete = lcd.dl8 || lcd.rdLo;
      if (!lcd.dl8) lcd.rdLo = !lcd.rdLo;
      if (readComplete && registerSelect && !busy) lcd.stepAc(lcd.inc);
      let changed = false;
      for (const output of this.outs) if (output.set(time, dcPoint, false, false)) changed = true;
      return changed;
    }
    if (rising) return false;
    // write: latch on E falling
    let byteValue: number | null;
    if (lcd.dl8) byteValue = inputBits;
    else if (lcd.nib === null) { lcd.nib = inputBits & 0xf0; byteValue = null; }
    else { byteValue = lcd.nib | (inputBits >> 4); lcd.nib = null; }
    lcd.rdLo = false;
    if (byteValue !== null) {
      if (busy) {
        if (!lcd.lost) {
          lcd.lost = true;
          this.diags.push({ code: 'W_TIMING', message: `${this.id} (HD44780) got a ${registerSelect ? 'data write' : 'command'} while busy. The LCD ignores it (37 µs per instruction, 1.52 ms for clear / home).`, fix: `Wait for the busy flag or delay longer between writes to ${this.id}.`, severity: 'warning', time: time });
        }
      } else lcd.busyUntil = time + lcd.exec(registerSelect, byteValue);
    }
    return true;
  }
  i2cEdge(ctx: Ctx, sclChanged: boolean, sdaChanged: boolean): boolean {
    const sclHigh = this.lv(this.r.scl), sdaHigh = this.lv(this.r.sda), time = ctx.t, dcPoint = !!ctx.dc;
    let changed = false;
    if (!sclChanged && sdaChanged && sclHigh) {
      // START (SDA falls) / STOP (SDA rises) while SCL is high
      if (!sdaHigh) this.i2c = { ...i2cDefault(), started: true, first: true };
      else {
        this.i2c = i2cDefault();
        if (this.outs[0].set(time, dcPoint, false, false)) changed = true;
        const supplyCurrent = this.supply();
        if (Math.abs(supplyCurrent - this.isupV) > 1e-6) { this.isupV = supplyCurrent; changed = true; }
      }
      return changed;
    }
    if (!sclChanged || !this.i2c.started) return false;
    const protocol = this.i2c;
    if (sclHigh) {
      if (protocol.inAck) return false;
      protocol.sr = ((protocol.sr << 1) | (sdaHigh ? 1 : 0)) & 0xff;
      protocol.nbits++;
      if (protocol.nbits === 8) {
        const byteValue = protocol.sr;
        if (protocol.first) { protocol.first = false; protocol.addressed = byteValue >> 1 === this.addr && (byteValue & 1) === 0; protocol.expectCtrl = true; protocol.ackNext = protocol.addressed; }
        else if (protocol.addressed) {
          protocol.ackNext = true;
          if (protocol.expectCtrl) { protocol.single = (byteValue & 0x80) !== 0; protocol.dc = (byteValue & 0x40) !== 0; protocol.expectCtrl = false; }
          else { const dataCommand = protocol.dc; if (protocol.single) protocol.expectCtrl = true; this.byte(dataCommand, byteValue, time); }
        }
      }
      return false;
    }
    if (protocol.inAck) { protocol.inAck = false; protocol.nbits = 0; protocol.sr = 0; return this.outs[0].set(time, dcPoint, false, false); }
    if (protocol.nbits === 8) { protocol.inAck = true; const acknowledge = protocol.ackNext; protocol.ackNext = false; return this.outs[0].set(time, dcPoint, acknowledge, false); }
    return false;
  }
  spiEdge(ctx: Ctx, changed: boolean[]): boolean {
    // roles in ins: sck, mosi, cs, dc, res
    const time = ctx.t, [sckHigh, mosiHigh, csHigh, dataCommand, resetHigh] = this.ins.map(input => input.lv);
    let stateChanged = false;
    const hasReset = this.r.res !== NONE;
    if (hasReset && changed[4]) {
      if (!resetHigh) this.powerReset();
      else if (this.ctl.k === 'epd') this.ctl.c.busyUntil = time + 2e-3;
      stateChanged = true;
    }
    if (hasReset && !resetHigh) return stateChanged;
    if (changed[2] && csHigh) {
      this.spi = { nbits: 0, sr: 0 };
      const supplyCurrent = this.supply();
      if (Math.abs(supplyCurrent - this.isupV) > 1e-6) { this.isupV = supplyCurrent; stateChanged = true; }
    }
    if (changed[0] && sckHigh && !csHigh) {
      const protocol = this.spi;
      protocol.sr = ((protocol.sr << 1) | (mosiHigh ? 1 : 0)) & 0xff;
      protocol.nbits++;
      if (protocol.nbits === 8) { const byteValue = protocol.sr; protocol.nbits = 0; protocol.sr = 0; this.byte(dataCommand, byteValue, time); }
    }
    return stateChanged;
  }
  // -------------------------------------------------------------- the device
  stampA(ctx: Ctx) {
    if (!this.ok()) return;
    this.b.stampLin(ctx);
    const supplyNode = this.n[this.b.vdd ?? 0], groundNode = this.n[this.b.gnd ?? 0];
    for (const output of this.outs) { const [driveConductance, highFraction] = output.gw(ctx.t); if (driveConductance > 0) stDrive(ctx, this.n[output.pin], supplyNode, groundNode, driveConductance, highFraction); }
    if (this.blR) stG(ctx, this.n[this.blR.l], this.blNode(), 1 / this.blR.r);
  }
  limitLoad(ctx: Ctx) {
    if (!this.ok()) return false;
    if (this.blR && this.bl) this.bl.led.a = this.blNode();
    let loadLimited = this.b.limit(ctx);
    if (this.bl && this.bl.led.limit(ctx)) loadLimited = true;
    return loadLimited;
  }
  stampNL(ctx: Ctx) { if (!this.ok()) return; this.b.stampNL(ctx, this.isupV); if (this.bl) this.bl.led.stamp(ctx); }
  converged(ctx: Ctx) { return this.ok() ? this.b.converged(ctx) && (!this.bl || this.bl.led.converged(ctx)) : true; }
  event(ctx: Ctx) { if (ctx.dc || !this.ok()) return false; return this.runNow(ctx) !== this.run || (this.run && this.ins.some(input => input.pin !== NONE && this.level(ctx, input) !== input.lv)); }
  accept(ctx: Ctx) {
    if (!this.ok()) return;
    const time = ctx.t, dcPoint = !!ctx.dc;
    this.tAcc = time;
    if (this.blR && this.bl) this.bl.led.a = this.blNode();
    let stateChanged = false;
    const powered = this.runNow(ctx);
    if (powered !== this.run) {
      this.run = powered;
      if (powered) {
        this.powerReset();
        // internal reset after power-up: busy for 10 ms
        if (!dcPoint && this.ctl.k === 'lcd') this.ctl.c.busyUntil = time + 10e-3;
      } else for (const output of this.outs) output.set(time, dcPoint, false, false);
      stateChanged = true;
    }
    const inputChanged = new Array(11).fill(false);
    this.ins.forEach((input, inputIndex) => { if (input.pin === NONE) return; const level = this.level(ctx, input); if (level !== input.lv) { inputChanged[inputIndex] = true; input.lv = level; } });
    if (this.run && !dcPoint) {
      if (this.v === 0) {
        // ins: rs, rw, e, d0..d7
        if (inputChanged[2]) { if (this.lcdEdge(ctx, this.ins[2].lv)) stateChanged = true; }
        else if (inputChanged[1] && !this.ins[1].lv) for (const output of this.outs) if (output.set(time, false, false, false)) stateChanged = true;
      } else if (this.v === 1) { if (this.i2cEdge(ctx, inputChanged[0], inputChanged[1])) stateChanged = true; }
      else if (this.spiEdge(ctx, inputChanged)) stateChanged = true;
    }
    if (this.ctl.k === 'epd' && this.outs.length) {
      const busy = this.run && time < this.ctl.c.busyUntil - 1e-12;
      if (this.outs[0].set(time, dcPoint, this.run, busy)) stateChanged = true;
    }
    const supplyCurrent = this.supply();
    if (this.ctl.k !== 'oled' && Math.abs(supplyCurrent - this.isupV) > 1e-9) { this.isupV = supplyCurrent; stateChanged = true; }
    if (dcPoint) this.isupV = supplyCurrent;
    if (stateChanged) this.changed = true;
    // models_b_display.rs pin_currents and readouts at the accepted point
    const pinCurrents = this.pinI;
    pinCurrents.fill(0);
    this.b.pinCurrents(ctx, this.isupV, pinCurrents);
    const supplyPin = this.b.vdd, groundPin = this.b.gnd;
    for (const output of this.outs) {
      const [driveConductance, highFraction] = output.gw(this.tAcc);
      if (driveConductance > 0) { const [outputCurrent, highSupplyCurrent, lowSupplyCurrent] = driveCurrents(ctx, this.n[output.pin], this.n[supplyPin ?? 0], this.n[groundPin ?? 0], driveConductance, highFraction); pinCurrents[output.pin] += outputCurrent; if (supplyPin !== null) pinCurrents[supplyPin] += highSupplyCurrent; if (groundPin !== null) pinCurrents[groundPin] += lowSupplyCurrent; }
    }
    let backlightCurrent = 0;
    if (this.bl) { backlightCurrent = this.bl.led.current(ctx); pinCurrents[this.bl.a] += backlightCurrent; pinCurrents[this.bl.k] -= backlightCurrent; }
    this.ro = this.readouts(ctx, backlightCurrent);
  }
  readouts(ctx: Ctx, backlightCurrent: number): Record<string, number> {
    const readouts: Record<string, number> = {}, backlightLevel = this.bl ? Math.min(Math.max(backlightCurrent / 20e-3, 0), 1) : 0, controller = this.ctl;
    if (controller.k === 'lcd') {
      const lcd = controller.c, lcdSupplyVoltage = this.b.vddV(ctx) - this.b.v(ctx, this.r.v0);
      readouts.on = this.run && lcd.on ? 1 : 0; readouts.contrast = Math.min(Math.max((lcdSupplyVoltage - 2.5) / 1.5, 0), 1); readouts.backlight = backlightLevel; readouts.busy = this.tAcc < lcd.busyUntil ? 1 : 0; readouts.cursor = lcd.cursorAt();
      CH.forEach((channelName, characterIndex) => { readouts[channelName] = lcd.visible(characterIndex); });
    } else if (controller.k === 'oled') { const oled = controller.c; readouts.on = this.run && oled.on && oled.cp ? 1 : 0; readouts.lit = oled.lit(); readouts.contrast = oled.contrast / 255; readouts.bytes = oled.bytes; }
    else if (controller.k === 'tft') { const tft = controller.c; readouts.on = this.run && tft.on && !tft.sleep ? 1 : 0; readouts.r = tft.mean(0); readouts.g = tft.mean(1); readouts.b = tft.mean(2); readouts.pixels = tft.pixels; readouts.backlight = backlightLevel; }
    else { const epaper = controller.c; readouts.busy = this.run && this.tAcc < epaper.busyUntil ? 1 : 0; readouts.black = epaper.black; readouts.refreshes = epaper.refreshes; readouts.sleep = epaper.sleep ? 1 : 0; }
    readouts.idd = this.b.isup(ctx, this.isupV);
    return readouts;
  }
  nextBreakpoint(time: number) {
    if (!this.ok()) return Infinity;
    let nextBreakpoint = Infinity;
    for (const output of this.outs) nextBreakpoint = Math.min(nextBreakpoint, output.en.nextBreakpoint(time));
    if (this.ctl.k === 'epd' && this.ctl.c.busyUntil > time) nextBreakpoint = Math.min(nextBreakpoint, this.ctl.c.busyUntil);
    return nextBreakpoint;
  }
  extra() { return this.ok() ? this.ro : null; }
  /** models_b_display.rs digital: the e-paper's BUSY output */
  digital(channels: [string, number, number][]) { if (this.ok() && this.ctl.k === 'epd' && this.outs.length) channels.push(['BUSY', 1, this.outs[0].val ? 1 : 0]); }
  takeDiags() { const diagnostics = this.diags; this.diags = []; return diagnostics; }
  /** the frame memory and controller state (the panel the Inspector would draw) */
  framebuffer(): Uint8Array | Uint16Array | null { const controller = this.ctl; return controller.k === 'oled' ? controller.c.ram : controller.k === 'tft' ? controller.c.fb : controller.k === 'epd' ? controller.c.ram : controller.k === 'lcd' ? controller.c.dd : null; }
}

export const DEVICES: Record<string, DevCtor> = { display: Display };
export const DISCRETE: string[] = ['display'];
/** models_b.rs dc_info (ic placeholder_dc): every pin has its 1 GOhm leak to ground */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'display') return null;
  return [[...part.pins.map((_, pinIndex) => pinIndex), -1]];
}
