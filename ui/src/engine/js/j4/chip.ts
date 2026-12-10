// chip: the placeholder IC and its bus variants, crates/bs-engine/src/devices/ext/ic.rs Chip (generic) and chip_mem.rs
// MemChip (eeprom, spi_flash, rtc) line for line.
// - generic: the supply pins (VCC, VDD, V3, VBAT, AVDD, DVDD, VIN, V+ and the like) draw idd tanh(V / 0.3) to the first
//   ground pin, every other pin is a high-impedance input with ESD clamps to the first supply and ground pin, 1 GOhm to
//   ground and an optional 50 kOhm pull-up (pullups). Pin names from pinout, the variant's table or numbers.
// - eeprom (24C02): I2C target at 0x50 | A2 A1 A0, 256 bytes, 8-byte pages, a 5 ms write cycle that NACKs the address,
//   sequential reads, WP high ignores the writes. spi_flash (W25Q16-like, mode 0): 9F JEDEC ID, 03 read, 06 / 04 write
//   enable, 05 status, 02 page program (bits only go 1 to 0, 0.7 ms), 20 sector erase (45 ms), DO driven while it outputs.
//   rtc (DS1307 time registers): I2C target at 0x68, BCD seconds to year counting the simulated time from the last write,
//   CH (bit 7 of the seconds) set at power-up halts the clock, 08 to 3F RAM.
//   Inputs read against 0.3 / 0.7 VCC with hysteresis, every change located as an event. SDA is open drain (50 ohm to GND
//   over a 20 ns edge), DO push-pull from VCC. The pins are models_b.rs Base (j2/mcu-pins.ts).
// usb_uart, i2c_dev and spi_dev are left open (E_MODEL).
import type { BscPart } from '../../types';
import { Dev, Edge, nv, stG, stI, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, str } from '../j1/common';
import { Base, Clamp } from '../j2/mcu-pins';
import { driveA, driveI } from './can';

const VARIANTS = ['generic', 'eeprom', 'spi_flash', 'i2c_dev', 'spi_dev', 'usb_uart', 'rtc'];
const TABLE: Record<string, string[]> = {
  eeprom: ['A0', 'A1', 'A2', 'VSS', 'SDA', 'SCL', 'WP', 'VCC'],
  spi_flash: ['nCS', 'DO', 'nWP', 'GND', 'DI', 'CLK', 'nHOLD', 'VCC'],
  i2c_dev: ['VDD', 'GND', 'SCL', 'SDA', 'INT', 'ADDR'],
  spi_dev: ['VDD', 'GND', 'SCK', 'MOSI', 'MISO', 'CS', 'INT'],
  usb_uart: ['GND', 'TXD', 'RXD', 'V3', 'UD+', 'UD-', 'NC1', 'NC2', 'CTS', 'DSR', 'RI', 'DCD', 'DTR', 'RTS', 'R232', 'VCC'],
  rtc: ['32K', 'VCC', 'INT', 'RST', 'GND', 'VBAT', 'SDA', 'SCL'],
};

/** ic.rs chip_names: the variant's table, pinout ("name:side ...") for generic when it names every pin, or numbers */
function chipNames(part: BscPart): string[] {
  const variant = part.variant;
  if (variant === undefined || variant === 'generic') {
    const pinout = str(part, 'pinout');
    if (pinout !== undefined) {
      const pinNames = pinout.split(/\s+/).filter(token => token !== '').map(token => { const colonIndex = token.lastIndexOf(':'); return colonIndex >= 0 ? token.slice(0, colonIndex) : token; });
      if (pinNames.length === part.pins.length) return pinNames;
    }
  }
  const table = (variant !== undefined ? TABLE[variant] : undefined) ?? [];
  return part.pins.map((_, index) => table[index] ?? String(index + 1));
}
/** ic.rs base: "VCC_4" -> "VCC" */
function baseName(name: string) { const upper = name.toUpperCase(), index = upper.lastIndexOf('_'); return index >= 0 && /^[0-9]*$/.test(upper.slice(index + 1)) ? upper.slice(0, index) : upper; }
/** ic.rs is_supply / is_ground (the placeholder's own pin classes) */
function isSup(name: string) {
  const upper = baseName(name);
  if (['VM', 'VMOT', 'VS', 'VCC1', 'VCC2', 'VIN+', 'VDDA', 'VCCA', 'VCCB'].includes(upper)) return true;
  return ['VCC', 'VDD', 'V3', 'VBAT', 'AVDD', 'DVDD', 'VIN', 'V+', 'VDDIO', 'VCCIO', '3V3', '5V'].includes(upper) || upper.startsWith('VCC') || upper.startsWith('VDD');
}
function isGnd(name: string) {
  const upper = baseName(name);
  if (['VSSA', 'VIN-', 'GND1', 'GND2'].includes(upper)) return true;
  return ['GND', 'VSS', 'AGND', 'DGND', 'V-', 'PGND', 'EP', 'PAD'].includes(upper) || upper.startsWith('GND') || upper.startsWith('VSS');
}
const modelDiag = (partId: string, variant: string | undefined) => ({ code: 'E_MODEL', message: `The JS live engine has no model for chip variant ${variant} (${partId}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' as const });

/** ic.rs Chip (generic) */
class Generic {
  sup: [number, number][] = []; leak: number[] = []; pulls: [number, number][] = [];
  clamps: [Clamp, Clamp, number, number, number][] = [];
  gnd: number | null;
  constructor(public nets: number[], pinNames: string[], public idd: number, pullUpNames: string[]) {
    const supplyPins = pinNames.map((_, index) => index).filter(index => isSup(pinNames[index])), groundPins = pinNames.map((_, index) => index).filter(index => isGnd(pinNames[index]));
    this.gnd = groundPins.length ? groundPins[0] : null;
    const groundPin = this.gnd;
    if (groundPin !== null) for (const supplyPin of supplyPins) this.sup.push([supplyPin, groundPin]);
    for (let pinIndex = 0; pinIndex < pinNames.length; pinIndex++) {
      if (supplyPins.includes(pinIndex) || groundPins.includes(pinIndex)) continue;
      this.leak.push(pinIndex);
      if (supplyPins.length && groundPin !== null) {
        const supplyPin = supplyPins[0];
        this.clamps.push([new Clamp(nets[pinIndex], nets[supplyPin], 1e-14, 1), new Clamp(nets[groundPin], nets[pinIndex], 1e-14, 1), pinIndex, supplyPin, groundPin]);
        if (pullUpNames.includes(pinNames[pinIndex])) this.pulls.push([pinIndex, supplyPin]);
      }
    }
  }
  gnet() { return this.gnd === null ? 0 : this.nets[this.gnd]; }
  stampLin(ctx: Ctx) {
    for (const pinIndex of this.leak) stG(ctx, this.nets[pinIndex], this.gnet(), 1e-9);
    for (const [pinA, pinB] of this.pulls) stG(ctx, this.nets[pinA], this.nets[pinB], 1 / 50e3);
  }
  stampNL(ctx: Ctx) {
    for (const [supplyPin, groundPin] of this.sup) {
      const supplyNode = this.nets[supplyPin], groundNode = this.nets[groundPin], supplyVolt = nv(ctx, supplyNode) - nv(ctx, groundNode), tanhV = Math.tanh(supplyVolt / 0.3), conductance = this.idd * (1 - tanhV * tanhV) / 0.3;
      stG(ctx, supplyNode, groundNode, conductance); stI(ctx, supplyNode, groundNode, this.idd * tanhV - conductance * supplyVolt);
    }
    for (const [upClamp, downClamp] of this.clamps) { upClamp.stamp(ctx); downClamp.stamp(ctx); }
  }
  limit(ctx: Ctx) { let limited = false; for (const [upClamp, downClamp] of this.clamps) { if (upClamp.limit(ctx)) limited = true; if (downClamp.limit(ctx)) limited = true; } return limited; }
  converged(ctx: Ctx) { return this.clamps.every(([upClamp, downClamp]) => upClamp.converged(ctx) && downClamp.converged(ctx)); }
  supI(ctx: Ctx, supplyPin: number, groundPin: number) { return this.idd * Math.tanh((nv(ctx, this.nets[supplyPin]) - nv(ctx, this.nets[groundPin])) / 0.3); }
  pins(ctx: Ctx, pinCurrents: number[]) {
    for (const [supplyPin, groundPin] of this.sup) { const current = this.supI(ctx, supplyPin, groundPin); pinCurrents[supplyPin] += current; pinCurrents[groundPin] -= current; }
    for (const pinIndex of this.leak) { const leakCurrent = (nv(ctx, this.nets[pinIndex]) - nv(ctx, this.gnet())) * 1e-9; pinCurrents[pinIndex] += leakCurrent; if (this.gnd !== null) pinCurrents[this.gnd] -= leakCurrent; }
    for (const [pinA, pinB] of this.pulls) { const pullCurrent = (nv(ctx, this.nets[pinA]) - nv(ctx, this.nets[pinB])) / 50e3; pinCurrents[pinA] += pullCurrent; pinCurrents[pinB] -= pullCurrent; }
    for (const [upClamp, downClamp, pinIndex, supplyPin, groundPin] of this.clamps) { const upCurrent = upClamp.current(ctx), downCurrent = downClamp.current(ctx); pinCurrents[pinIndex] += upCurrent - downCurrent; pinCurrents[supplyPin] -= upCurrent; pinCurrents[groundPin] += downCurrent; }
  }
  extra(ctx: Ctx) {
    let idd = 0;
    for (const [supplyPin, groundPin] of this.sup) idd += this.supI(ctx, supplyPin, groundPin);
    const supplyVolt = this.sup.length ? nv(ctx, this.nets[this.sup[0][0]]) - nv(ctx, this.nets[this.sup[0][1]]) : 0;
    return { idd, vdd: supplyVolt };
  }
}

/** chip_mem.rs I2cT: a bit-level I2C target with a register pointer */
type Ph = 'idle' | 'addr' | 'wr' | 'rd' | 'ign';
type Ev = { k: 'start' } | { k: 'stop' } | { k: 'wrote'; b: number; first: boolean } | { k: 'read' };
class I2cT {
  ph: Ph = 'idle'; bit = 0; sh = 0; out = 0xff; mack = false; low = false; first = true; scl = true; sda = true;
  constructor(public addr: number) {}
  step(sclLevel: boolean, sdaLevel: boolean, isReady: boolean, events: Ev[]) {
    const prevScl = this.scl, prevSda = this.sda;
    this.scl = sclLevel; this.sda = sdaLevel;
    if (sclLevel && prevScl && sdaLevel !== prevSda) {
      this.low = false; this.bit = 0; this.sh = 0;
      if (sdaLevel) { this.ph = 'idle'; events.push({ k: 'stop' }); } else { this.ph = 'addr'; events.push({ k: 'start' }); }
      return;
    }
    if (sclLevel && !prevScl) {
      if ((this.ph === 'addr' || this.ph === 'wr') && this.bit < 8) this.sh = ((this.sh << 1) | (sdaLevel ? 1 : 0)) & 0xff;
      else if (this.ph === 'rd' && this.bit === 8) this.mack = !sdaLevel;
      if (this.ph !== 'idle' && this.ph !== 'ign') this.bit = Math.min(this.bit + 1, 9);
    } else if (!sclLevel && prevScl) {
      if (this.ph === 'addr' && this.bit === 8) {
        if (this.sh >> 1 === this.addr && isReady) this.low = true; else this.ph = 'ign';
      } else if (this.ph === 'wr' && this.bit === 8) {
        this.low = true;
        events.push({ k: 'wrote', b: this.sh, first: this.first });
        this.first = false;
      } else if ((this.ph === 'addr' || this.ph === 'wr') && this.bit === 9) {
        this.low = false;
        if (this.ph === 'addr') { this.first = true; this.ph = (this.sh & 1) === 1 ? 'rd' : 'wr'; }
        this.bit = 0; this.sh = 0;
        if (this.ph === 'rd') events.push({ k: 'read' });
      } else if (this.ph === 'rd' && this.bit < 8) this.low = ((this.out >> (7 - this.bit)) & 1) === 0;
      else if (this.ph === 'rd' && this.bit === 8) this.low = false;
      else if (this.ph === 'rd') {
        this.bit = 0;
        if (this.mack) events.push({ k: 'read' }); else { this.low = false; this.ph = 'ign'; }
      }
    }
  }
  load(byte: number) { this.out = byte; this.low = ((byte >> 7) & 1) === 0; }
}
const bcd = (value: number) => (((Math.floor(value / 10) << 4) | (value % 10)) & 0xff);
const unbcd = (byte: number) => ((byte >> 4) & 0xf) * 10 + (byte & 0xf);

type Var = 'eeprom' | 'flash' | 'rtc';
class MemState {
  i2c: I2cT; mem = new Array<number>(256).fill(0xff); flash = new Map<number, number>(); ptr = 0; busyUntil = -Infinity; wrote = false;
  cmd: number | null = null; nin = 0; arg = 0; obit = 0; obitIn = 0; obyte = 0; wel = false; pending: [number, number] | null = null; prog: [number, number][] = [];
  regs = [0x80, 0, 0, 1, 1, 1, 0]; setAt = 0;
  edge = new Edge(0, 20e-9); driving = false;
  constructor(address: number) { this.i2c = new I2cT(address); }
}

class Chip extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; perStep = true; rust = true;
  kind: 'off' | 'generic' | Var = 'off';
  g: Generic | null = null;
  b: Base | null = null;
  ins: number[] = []; lv: boolean[] = []; out = 0; drv: [number, number, number] = [0, 0, 0];
  idd = 1e-3; t = 0;
  s = new MemState(0x68);
  setup() {
    const part = this.part, variant = part.variant;
    if (variant !== undefined && !VARIANTS.includes(variant) || variant === 'usb_uart' || variant === 'i2c_dev' || variant === 'spi_dev') {
      this.loadDiags = [modelDiag(this.id, variant)]; this.open = true; this.kind = 'off'; return;
    }
    const pinNames = chipNames(part);
    this.idd = num(part, 'idd', 1e-3);
    this.t = 0;
    if (variant === undefined || variant === 'generic') {
      const pullUpNames = (str(part, 'pullups') ?? '').split(/[ ,]/).filter(entry => entry !== '');
      this.g = new Generic(this.n, pinNames, this.idd, pullUpNames);
      this.kind = 'generic';
      return;
    }
    const variantKind: Var = variant === 'eeprom' ? 'eeprom' : variant === 'spi_flash' ? 'flash' : 'rtc';
    this.kind = variantKind;
    const indexOf = (pinName: string) => { const index = pinNames.indexOf(pinName); return index >= 0 ? index : 0; };
    const base = new Base(this.n, pinNames);
    this.b = base;
    const vddPin = base.vdd ?? 0, gndPin = base.gnd ?? 0;
    if (variantKind === 'eeprom') { this.ins = ['SCL', 'SDA', 'WP', 'A0', 'A1', 'A2'].map(indexOf); this.out = indexOf('SDA'); }
    else if (variantKind === 'rtc') { this.ins = ['SCL', 'SDA'].map(indexOf); this.out = indexOf('SDA'); }
    else { this.ins = ['nCS', 'CLK', 'DI'].map(indexOf); this.out = indexOf('DO'); }
    this.drv = [this.n[this.out], this.n[vddPin], this.n[gndPin]];
    this.lv = this.ins.map(() => true);
    this.s = new MemState(variantKind === 'rtc' ? 0x68 : 0x50);
  }
  /** the drive (g, w) of the output at t */
  gw(time: number): [number, number] {
    const edgeValue = this.s.edge.value(time);
    return this.kind === 'flash' ? [this.s.driving ? 1 / 50 : 0, edgeValue] : [edgeValue / 50, 0];
  }
  stampA(ctx: Ctx) {
    if (this.kind === 'off') return;
    if (this.g) { this.g.stampLin(ctx); return; }
    this.b!.stampLin(ctx);
    const [conductance, weight] = this.gw(ctx.t);
    if (conductance > 0) driveA(ctx, this.drv[0], this.drv[1], this.drv[2], conductance, weight);
  }
  stampNL(ctx: Ctx) {
    if (this.kind === 'off') return;
    if (this.g) this.g.stampNL(ctx); else this.b!.stampNL(ctx, this.idd);
  }
  limitLoad(ctx: Ctx, _pred: boolean) { return this.kind === 'off' ? false : this.g ? this.g.limit(ctx) : this.b!.limit(ctx); }
  converged(ctx: Ctx) { return this.kind === 'off' ? true : this.g ? this.g.converged(ctx) : this.b!.converged(ctx); }
  level(ctx: Ctx, inputIndex: number, wasHigh: boolean) {
    const supplyVolt = Math.max(this.b!.vddV(ctx), 0.5), voltage = this.b!.v(ctx, this.ins[inputIndex]);
    return wasHigh ? voltage >= 0.3 * supplyVolt : voltage > 0.7 * supplyVolt;
  }
  event(ctx: Ctx) {
    if (ctx.dc || !this.b) return false;
    for (let inputIndex = 0; inputIndex < Math.min(this.ins.length, 3); inputIndex++) if (this.level(ctx, inputIndex, this.lv[inputIndex]) !== this.lv[inputIndex]) return true;
    return false;
  }
  /** chip_mem.rs rtc_now: the registers with the seconds counted from set_at while CH is clear */
  rtcNow(time: number): number[] {
    const regs = this.s.regs;
    if ((regs[0] & 0x80) !== 0) return regs.slice();
    const elapsed = Math.floor(Math.max(time - this.s.setAt, 0));
    let seconds = unbcd(regs[0] & 0x7f) + elapsed;
    let minutes = unbcd(regs[1]) + Math.floor(seconds / 60);
    seconds %= 60;
    let hours = unbcd(regs[2] & 0x3f) + Math.floor(minutes / 60);
    minutes %= 60;
    let dayCount = Math.floor(hours / 24);
    hours %= 24;
    let dayOfWeek = unbcd(regs[3]), dayOfMonth = unbcd(regs[4]), month = unbcd(regs[5]), year = unbcd(regs[6]);
    while (dayCount > 0) {
      dayCount -= 1;
      dayOfWeek = dayOfWeek % 7 + 1;
      const daysInMonth = month === 2 ? (year % 4 === 0 ? 29 : 28) : month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
      dayOfMonth += 1;
      if (dayOfMonth > daysInMonth) { dayOfMonth = 1; month += 1; if (month > 12) { month = 1; year = (year + 1) % 100; } }
    }
    return [bcd(seconds), bcd(minutes), bcd(hours), bcd(dayOfWeek), bcd(dayOfMonth), bcd(month), bcd(year)];
  }
  i2cEvents(events: Ev[], time: number) {
    const state = this.s;
    for (const event of events) {
      if (event.k === 'start') continue;
      if (this.kind === 'eeprom') {
        if (event.k === 'stop') { if (state.wrote) { state.wrote = false; state.busyUntil = time + 5e-3; } }
        else if (event.k === 'wrote') {
          if (event.first) state.ptr = event.b;
          else {
            const writeProtect = this.lv[2];
            if (!writeProtect) { state.mem[state.ptr & 0xff] = event.b; state.wrote = true; }
            state.ptr = ((state.ptr & ~7) | ((state.ptr + 1) & 7)) >>> 0;
          }
        } else if (event.k === 'read') { const data = state.mem[state.ptr & 0xff]; state.ptr = (state.ptr + 1) & 0xff; state.i2c.load(data); }
      } else if (this.kind === 'rtc') {
        if (event.k === 'wrote') {
          if (event.first) state.ptr = event.b & 0x3f;
          else {
            const regIndex = state.ptr;
            if (regIndex < 7) { state.regs = this.rtcNow(time); state.regs[regIndex] = event.b; state.setAt = time; }
            else if (regIndex >= 8) state.mem[regIndex] = event.b;
            state.ptr = (state.ptr + 1) & 0x3f;
          }
        } else if (event.k === 'read') {
          const regIndex = state.ptr, data = regIndex < 7 ? this.rtcNow(time)[regIndex] : regIndex === 7 ? 0x03 : state.mem[regIndex];
          state.ptr = (state.ptr + 1) & 0x3f;
          state.i2c.load(data);
        }
      }
    }
  }
  flashGet(address: number) { return this.s.flash.get((address & 0x1fffff) >>> 0) ?? 0xff; }
  obyteLoad(byte: number) { const state = this.s; state.obyte = byte; state.obit = 0; state.driving = true; }
  /** a complete byte on DI while nCS is low */
  flashByte(byte: number, time: number) {
    const state = this.s, isBusy = time < state.busyUntil;
    if (state.cmd === null) {
      state.cmd = byte; state.nin = 0; state.arg = 0;
      if (byte === 0x06 && !isBusy) state.wel = true;
      else if (byte === 0x04 && !isBusy) state.wel = false;
      else if (byte === 0x9f) this.obyteLoad(0xef);
      else if (byte === 0x05) this.obyteLoad((isBusy ? 1 : 0) | ((state.wel ? 1 : 0) << 1));
      return;
    }
    const command = state.cmd;
    state.nin += 1;
    if (command === 0x9f) { const jedecIds = [0xef, 0x40, 0x15, 0xff]; this.obyteLoad(jedecIds[Math.min(state.nin, 3)]); }
    else if (command === 0x05) this.obyteLoad((isBusy ? 1 : 0) | ((state.wel ? 1 : 0) << 1));
    else if ((command === 0x03 || command === 0x02 || command === 0x20) && state.nin <= 3) {
      state.arg = ((state.arg << 8) | byte) >>> 0;
      if (state.nin === 3) {
        if (command === 0x03 && !isBusy) { this.obyteLoad(this.flashGet(state.arg)); state.arg = (state.arg + 1) >>> 0; }
        if (command === 0x20) state.pending = [0x20, state.arg];
      }
    } else if (command === 0x03 && !isBusy) { this.obyteLoad(this.flashGet(state.arg)); state.arg = (state.arg + 1) >>> 0; }
    else if (command === 0x02) { state.prog.push([state.arg, byte]); state.arg = ((state.arg & ~0xff) | ((state.arg + 1) & 0xff)) >>> 0; }
  }
  flashEnd(time: number) {
    const state = this.s, isBusy = time < state.busyUntil;
    if (!isBusy && state.wel) {
      if (state.cmd === 0x02 && state.prog.length) {
        for (const [address, data] of state.prog) { const flashIndex = (address & 0x1fffff) >>> 0, oldByte = state.flash.get(flashIndex) ?? 0xff; state.flash.set(flashIndex, oldByte & data); }
        state.busyUntil = time + 0.7e-3; state.wel = false;
      } else if (state.cmd === 0x20 && state.pending) {
        const sector = (state.pending[1] & ~0xfff) >>> 0;
        for (const flashIndex of [...state.flash.keys()]) if (((flashIndex & ~0xfff) >>> 0) === sector) state.flash.delete(flashIndex);
        state.busyUntil = time + 45e-3; state.wel = false;
      }
    }
    state.cmd = null; state.prog = []; state.pending = null; state.driving = false;
  }
  accept(ctx: Ctx) {
    if (this.kind === 'off') return;
    const time = ctx.t;
    this.t = time;
    if (this.g) { this.pins(ctx); return; }
    const state = this.s;
    const inputLevels = this.ins.map((_, inputIndex) => this.level(ctx, inputIndex, this.lv[inputIndex]));
    const eeAddr = () => { let address = 0; this.lv.slice(3).forEach((bitValue, bitIndex) => { if (bitValue) address |= 1 << bitIndex; }); state.i2c.addr = 0x50 | address; };
    if (ctx.dc) {
      this.lv = inputLevels;
      state.i2c.scl = this.lv[0];
      if (this.kind !== 'flash') { state.i2c.sda = this.lv[1]; if (this.kind === 'eeprom') eeAddr(); }
      this.pins(ctx);
      return;
    }
    const prevEdgeTarget = state.edge.target, prevDriving = state.driving;
    const prevLevels = this.lv;
    this.lv = inputLevels;
    if (this.kind === 'eeprom' || this.kind === 'rtc') {
      if (this.kind === 'eeprom') eeAddr();
      const events: Ev[] = [], isReady = time >= state.busyUntil;
      state.i2c.step(this.lv[0], this.lv[1], isReady, events);
      this.i2cEvents(events, time);
      const sdaLow = state.i2c.low ? 1 : 0;
      if (sdaLow !== state.edge.target) state.edge.go(time, sdaLow);
    } else {
      const csLevel = this.lv[0], clockLevel = this.lv[1], dataIn = this.lv[2];
      if (!csLevel && prevLevels[0]) { state.cmd = null; state.nin = 0; state.obit = 0; state.arg = 0; state.driving = false; state.ptr = 0; state.obitIn = 0; }
      if (csLevel && !prevLevels[0]) this.flashEnd(time);
      if (!csLevel) {
        if (clockLevel && !prevLevels[1]) {
          state.ptr = ((state.ptr << 1) | (dataIn ? 1 : 0)) >>> 0;
          state.obitIn += 1;
          if (state.obitIn === 8) { state.obitIn = 0; this.flashByte(state.ptr & 0xff, time); }
        } else if (!clockLevel && prevLevels[1] && state.driving) {
          if (state.obit < 8) {
            const outBit = (state.obyte >> (7 - state.obit)) & 1;
            state.obit += 1;
            if (outBit !== state.edge.target) state.edge.go(time, outBit);
          }
        }
      }
    }
    if (prevEdgeTarget !== state.edge.target || prevDriving !== state.driving) this.changed = true;
    this.pins(ctx);
  }
  pins(ctx: Ctx) {
    const pinCurrents = this.n.map(() => 0);
    if (this.g) { this.g.pins(ctx, pinCurrents); this.pinI = pinCurrents; this.ex = this.g.extra(ctx); return; }
    const base = this.b!;
    base.pinCurrents(ctx, this.idd, pinCurrents);
    const [conductance, weight] = this.gw(this.t);
    if (conductance > 0) {
      const [outputCurrent, highSideCurrent, lowSideCurrent] = driveI(ctx, this.drv[0], this.drv[1], this.drv[2], conductance, weight, 0);
      pinCurrents[this.out] += outputCurrent;
      if (base.vdd !== null) pinCurrents[base.vdd] += highSideCurrent;
      if (base.gnd !== null) pinCurrents[base.gnd] += lowSideCurrent;
    }
    this.pinI = pinCurrents;
    const extraOut: Record<string, number> = { idd: base.isup(ctx, this.idd), vdd: base.vddV(ctx), busy: this.t < this.s.busyUntil ? 1 : 0 };
    if (this.kind === 'rtc') { const regs = this.rtcNow(this.t); extraOut.seconds = unbcd(regs[0] & 0x7f); extraOut.minutes = unbcd(regs[1]); extraOut.hours = unbcd(regs[2] & 0x3f); }
    this.ex = extraOut;
  }
  ex: Record<string, number> | null = null;
  nextBreakpoint(time: number) {
    if (this.kind === 'off' || this.g) return Infinity;
    const edgeBreakpoint = this.s.edge.nextBreakpoint(time);
    return this.s.busyUntil > time ? Math.min(edgeBreakpoint, this.s.busyUntil) : edgeBreakpoint;
  }
  extra() { return this.ex; }
}

export const DEVICES: Record<string, DevCtor> = { chip: Chip };
export const DISCRETE = ['chip'];
/** ic.rs placeholder_dc: every pin has its 1 GOhm leak to ground, so all pins join ground at DC */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'chip') return null;
  return [[...part.pins.map((_, index) => index), -1]];
}
