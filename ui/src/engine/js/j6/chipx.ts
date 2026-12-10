// The chip variants J4's j4/chip.ts leaves to this file: usb_uart (crates/bs-engine/src/devices/ext/chip_uart.rs UsbUart) and
// i2c_dev / spi_dev (chip_reg.rs RegChip), line for line. ic.rs Chip::build sends these variants to their own models; J4's
// chip constructor hands them to CHIP_J6 below.
// - usb_uart (CH340C / CP2102 class): TXD idles high and sends 8N1 frames at baud (push-pull from VCC, 50 ohm, 20 ns
//   edges); RXD (50 kOhm pull-up, 0.3 / 0.4 VCC with hysteresis, located as events) is sampled at the middle of every bit
//   after a start edge, the bytes go to the Console as lines (LF ends a line, CR is dropped, a partial line shows after 50
//   bit times or at 120 characters, other control bytes as \xNN). send (escapes \n \r \t \0 \\ \xNN) goes out on TXD once
//   the bridge is powered (VCC >= 2.5 V) and send_at has passed, again whenever send changes; text typed in the Console goes
//   out with the eol ending (textIn). DTR# / RTS# are outputs, low while dtr / rts = 1. CTS# / DSR# / RI# / DCD# have 50 kOhm
//   pull-ups, flow = 1 holds TXD while CTS# is high. V3 is a 3.3 V regulator output that only sources (20 ohm). W_UART on a
//   framing error and on more than 4096 bytes waiting.
// - i2c_dev: I2C target at addr (0x48, ADDR high adds 1); a write sets the register pointer with its first data byte, the
//   next bytes go to the registers from the pointer on, a read returns them (auto-increment, wraps at size); SDA open drain
//   (50 ohm). spi_dev: CS active low, mode cpol / cpha, the first byte the command (bit 7 read, bits 6..0 the register), MISO
//   push-pull from VDD while CS is low, 0x00 during the command byte. Both: regs (initial values), ro (read-only registers),
//   a live reading value x scale in value_bytes registers from value_reg (big-endian, two's complement), INT open drain low
//   while value >= int_above, inputs at 0.3 / 0.7 VDD located as events, readouts idd, vdd, ptr and reg_XX.
// The pins are models_b.rs Base (j2/mcu-pins.ts): supply current, 1 GOhm leaks, ESD clamps, pull-ups.
import type { BscPart } from '../../types';
import { Dev, Edge, fdStamp, fdIter, smin2, smax2, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, str, has, reached } from '../j1/common';
import { Base } from '../j2/mcu-pins';
import { driveA, driveI } from '../j4/can';

const TABLE: Record<string, string[]> = {
  i2c_dev: ['VDD', 'GND', 'SCL', 'SDA', 'INT', 'ADDR'],
  spi_dev: ['VDD', 'GND', 'SCK', 'MOSI', 'MISO', 'CS', 'INT'],
  usb_uart: ['GND', 'TXD', 'RXD', 'V3', 'UD+', 'UD-', 'NC1', 'NC2', 'CTS', 'DSR', 'RI', 'DCD', 'DTR', 'RTS', 'R232', 'VCC'],
};
/** ic.rs chip_names for these variants: the table, numbers past its end */
const chipNames = (part: BscPart) => part.pins.map((_, pinIndex) => TABLE[part.variant!]?.[pinIndex] ?? String(pinIndex + 1));
/** f64::round: half away from zero */
const rnd = (value: number) => Math.sign(value) * Math.round(Math.abs(value));
const hex2 = (byte: number) => '0x' + byte.toString(16).padStart(2, '0');
type Wd = { code: string; message: string; fix: string; severity: 'warning'; time: number };

/** common.rs Drive (o, h, l): stamped through J4's can.ts helpers */
class Drv {
  constructor(public o: number, public h: number, public l: number) {}
  stampA(ctx: Ctx, conductance: number, highFrac: number) { driveA(ctx, this.o, this.h, this.l, conductance, highFrac); }
  currents(ctx: Ctx, conductance: number, highFrac: number) { return driveI(ctx, this.o, this.h, this.l, conductance, highFrac, 0); }
}

// ------------------------------------------------------------------ usb_uart
/** Most bytes waiting to be sent (older ones are kept, newer dropped with a warning). */
const QMAX = 4096;
/** chip_uart.rs unescape: \n \r \t \0 \\ \xNN, on the UTF-8 bytes */
export function unescape(text: string): number[] {
  const bytes = [...new TextEncoder().encode(text)], out: number[] = [];
  let pos = 0;
  while (pos < bytes.length) {
    if (bytes[pos] === 0x5c && pos + 1 < bytes.length) {
      const next = bytes[pos + 1];
      const escapes: Record<number, number> = { 0x6e: 10, 0x72: 13, 0x74: 9, 0x30: 0, 0x5c: 0x5c };
      if (next in escapes) { out.push(escapes[next]); pos += 2; continue; }
      if (next === 0x78 && pos + 3 < bytes.length) {
        const hexText = String.fromCharCode(bytes[pos + 2], bytes[pos + 3]);
        if (/^[0-9a-fA-F]{2}$/.test(hexText)) { out.push(parseInt(hexText, 16)); pos += 4; continue; }
      }
    }
    out.push(bytes[pos]);
    pos += 1;
  }
  return out;
}
const eolBytes = (eolName: string) => (eolName === 'cr' ? [13] : eolName === 'crlf' ? [13, 10] : eolName === 'none' ? [] : [10]);
/** common.rs fmt: plain below 1e6 (rounded to 1e-9), else exponent form */
const fmtNum = (value: number) => (value === 0 || (Math.abs(value) >= 1e-3 && Math.abs(value) < 1e6) ? String(Math.round(value * 1e9) / 1e9) : value.toExponential().replace('e+', 'e'));

interface UartSt {
  queue: number[]; tx: [number, number, number] | null; txFree: number; rx: [number, number, number] | null;
  line: number[]; lineT: number; sent: string | null; nRx: number; nTx: number; warnedFrame: boolean; warnedQ: boolean;
}
const newSt = (): UartSt => ({ queue: [], tx: null, txFree: 0, rx: null, line: [], lineT: 0, sent: null, nRx: 0, nTx: 0, warnedFrame: false, warnedQ: false });

class UsbUart extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; perStep = true; rust = true;
  b!: Base; idd = 1e-3; txd = 0; dtr = 0; rts = 0; rxd = 0; cts = 0; v3 = 0; vcc = 0; gnd = 0;
  drv: Drv[] = []; edge: Edge[] = [];
  baud = 115200; send = ''; sendAt = 1e-3; eol = 'lf'; flow = false; dtrOn = false; rtsOn = false;
  lv = [true, true]; powered = false; t = 0; st: UartSt = newSt();
  logs: string[] = []; diags: Wd[] = []; built = false;
  regN: number[] = []; rl: number[] = []; rw: number[] = [];
  setup() {
    // UsbUart::update: the parameters in place, the state and the edges kept
    if (this.built) { this.read(); return; }
    const part = this.part, names = chipNames(part), pins = this.n;
    const idx = (pinName: string) => { const found = names.findIndex(name => name.toUpperCase() === pinName.toUpperCase()); return found < 0 ? null : found; };
    const need = (pinName: string) => idx(pinName) ?? 0;
    // V3 is the regulator output, not a supply the chip draws from (Base would pick it as VDD)
    const base = this.b = new Base(pins, names.map(name => (name === 'V3' ? 'V3OUT' : name)));
    this.vcc = base.vdd ?? 0; this.gnd = base.gnd ?? 0;
    // internal 50 k pull-ups on the inputs
    for (const signalName of ['RXD', 'CTS', 'DSR', 'RI', 'DCD']) { const pinIndex = idx(signalName); if (pinIndex !== null) base.pull(pinIndex, this.vcc, 50e3); }
    [this.txd, this.dtr, this.rts, this.rxd, this.cts, this.v3] = ['TXD', 'DTR', 'RTS', 'RXD', 'CTS', 'V3'].map(need);
    this.drv = [this.txd, this.dtr, this.rts].map(pinIndex => new Drv(pins[pinIndex], pins[this.vcc], pins[this.gnd]));
    this.regN = [pins[this.v3], pins[this.vcc], pins[this.gnd]];
    this.read();
    this.edge = [new Edge(1, 20e-9), new Edge(this.dtrOn ? 0 : 1, 20e-9), new Edge(this.rtsOn ? 0 : 1, 20e-9)];
    this.lv = [true, true]; this.powered = false; this.t = 0; this.st = newSt();
    this.built = true;
  }
  read() {
    const part = this.part;
    this.baud = Math.min(Math.max(num(part, 'baud', 115200), 50), 12e6);
    this.send = str(part, 'send') ?? '';
    this.sendAt = Math.max(num(part, 'send_at', 1e-3), 0);
    this.eol = str(part, 'eol') ?? 'lf';
    this.flow = num(part, 'flow', 0) !== 0;
    this.dtrOn = num(part, 'dtr', 0) !== 0;
    this.rtsOn = num(part, 'rts', 0) !== 0;
    this.idd = num(part, 'idd', 1e-3);
  }
  tb() { return 1 / this.baud; }
  level(ctx: Ctx, pin: number, wasHigh: boolean) {
    const supplyV = Math.max(this.b.vddV(ctx), 0.5), pinV = this.b.v(ctx, pin);
    return wasHigh ? pinV >= 0.3 * supplyV : pinV > 0.4 * supplyV;
  }
  enqueue(bytes: number[]) {
    for (const byte of bytes) {
      if (this.st.queue.length >= QMAX) {
        if (!this.st.warnedQ) {
          this.st.warnedQ = true;
          this.diags.push({ code: 'W_UART', message: `${this.id}: more than ${QMAX} bytes are waiting to be sent. The rest were dropped.`, fix: `Send less text at a time, or raise ${this.id} baud.`, severity: 'warning', time: this.t });
        }
        return;
      }
      this.st.queue.push(byte);
    }
  }
  queueSend(now: number) {
    if (this.send === '' || !this.powered || !reached(now, this.sendAt)) return;
    if (this.st.sent === this.send) return;
    this.st.sent = this.send;
    this.enqueue(unescape(this.send));
  }
  flushLine() {
    if (!this.st.line.length) return;
    let text = '';
    for (const byte of this.st.line) text += byte === 9 || (byte >= 0x20 && byte < 0x7f) ? String.fromCharCode(byte) : `\\x${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    this.st.line = [];
    if (this.logs.length < 2000) this.logs.push(text);
  }
  gotByte(byte: number, now: number) {
    this.st.nRx += 1; this.st.lineT = now;
    if (byte === 10) {
      // an empty line still shows (a terminal prints it)
      if (!this.st.line.length) { if (this.logs.length < 2000) this.logs.push(''); } else this.flushLine();
    } else if (byte !== 13) {
      this.st.line.push(byte);
      if (this.st.line.length >= 120) this.flushLine();
    }
  }
  lineDue() { return this.st.line.length ? this.st.lineT + 50 * this.tb() : Infinity; }
  /** sample k at the middle of bit k: 0 = start bit, 1..8 data, 9 stop */
  rxDue() { const frame = this.st.rx; return frame ? frame[0] + (0.5 + frame[1]) * this.tb() : Infinity; }
  txDue() {
    const frame = this.st.tx;
    if (frame) return frame[0] + frame[2] * this.tb();
    return this.st.queue.length && this.powered && !(this.flow && this.lv[1]) ? this.st.txFree : Infinity;
  }
  txStep(now: number) {
    for (let iter = 0; iter < 24; iter++) {
      const frame = this.st.tx;
      if (!frame) {
        if (!this.st.queue.length || !this.powered || (this.flow && this.lv[1]) || !reached(now, this.st.txFree)) break;
        const byte = this.st.queue.shift()!;
        // back to back after the last stop bit, or now when the line was idle
        this.st.tx = [now > this.st.txFree ? now : this.st.txFree, byte, 0];
        continue;
      }
      const [startT, byte, bit] = frame, due = startT + bit * this.tb();
      if (!reached(now, due)) break;
      const bitLevel = bit === 0 ? 0 : bit <= 8 ? (byte >> (bit - 1)) & 1 : 1;
      if (bit <= 9) {
        if (bitLevel !== this.edge[0].target) this.edge[0].go(now, bitLevel);
        this.st.tx = [startT, byte, bit + 1];
      } else { this.st.tx = null; this.st.txFree = due; this.st.nTx += 1; }
    }
  }
  rxStep(now: number) {
    for (let iter = 0; iter < 4; iter++) {
      const frame = this.st.rx;
      if (!frame) return;
      if (!reached(now, this.rxDue())) return;
      const [startT, bit, shiftReg] = frame, lineHigh = this.lv[0];
      if (bit === 0 && lineHigh) { this.st.rx = null; return; }
      if (bit === 0) this.st.rx = [startT, 1, 0];
      else if (bit <= 8) this.st.rx = [startT, bit + 1, (shiftReg | ((lineHigh ? 1 : 0) << (bit - 1))) & 0xff];
      else {
        this.st.rx = null;
        if (lineHigh) this.gotByte(shiftReg, now);
        else if (!this.st.warnedFrame) {
          this.st.warnedFrame = true;
          this.diags.push({ code: 'W_UART', message: `${this.id}: framing error on RXD (the stop bit is low): the sender's baud rate differs from ${fmtNum(this.baud)} baud, or RXD is not a UART signal.`, fix: `Set ${this.id} baud to the sender's rate. RXD idles high.`, severity: 'warning', time: now });
        }
      }
    }
  }
  stampA(ctx: Ctx) {
    this.b.stampLin(ctx);
    for (let ch = 0; ch < 3; ch++) this.drv[ch].stampA(ctx, 1 / 50, this.edge[ch].value(ctx.t));
  }
  stampNL(ctx: Ctx) {
    this.b.stampNL(ctx, this.idd);
    // V3: a 3.3 V regulator output that only sources (tied to a 3.3 V VCC it carries nothing)
    [this.rl, this.rw] = fdIter(ctx, this.regN, this.rl, this.rw); fdStamp(ctx, this.regN, this.rw, v3Reg);
  }
  limitLoad(ctx: Ctx, _pred: boolean) { return this.b.limit(ctx); }
  converged(ctx: Ctx) { return this.b.converged(ctx); }
  event(ctx: Ctx) { return !ctx.dc && (this.level(ctx, this.rxd, this.lv[0]) !== this.lv[0] || (this.flow && this.level(ctx, this.cts, this.lv[1]) !== this.lv[1])); }
  accept(ctx: Ctx) {
    const now = ctx.t;
    this.t = now;
    const rxdHigh = this.level(ctx, this.rxd, this.lv[0]), ctsHigh = this.level(ctx, this.cts, this.lv[1]);
    this.powered = this.b.vddV(ctx) >= 2.5;
    if (ctx.dc) { this.lv = [rxdHigh, ctsHigh]; this.pins(ctx); return; }
    const edgesBefore = this.edge.map(edge => edge.target).join();
    if (!this.powered) this.st.rx = null;
    if (rxdHigh !== this.lv[0]) {
      this.lv[0] = rxdHigh;
      // a falling edge on RXD while idle: a start bit (checked again at half a bit)
      if (!rxdHigh && this.st.rx === null && this.powered) this.st.rx = [now, 0, 0];
    }
    this.lv[1] = ctsHigh;
    this.rxStep(now);
    if (reached(now, this.lineDue())) this.flushLine();
    this.queueSend(now);
    this.txStep(now);
    ([[1, this.dtrOn], [2, this.rtsOn]] as [number, boolean][]).forEach(([ch, asserted]) => { const target = asserted ? 0 : 1; if (this.edge[ch].target !== target) this.edge[ch].go(now, target); });
    if (edgesBefore !== this.edge.map(edge => edge.target).join()) this.changed = true;
    this.pins(ctx);
  }
  nextBreakpoint(now: number) {
    let best = Infinity;
    const take = (when: number) => { if (when > now && when < best && !reached(now, when)) best = when; };
    for (const edge of this.edge) take(edge.nextBreakpoint(now));
    take(this.rxDue()); take(this.txDue()); take(this.lineDue());
    if (this.send !== '' && this.st.sent !== this.send) take(this.sendAt);
    return best;
  }
  pins(ctx: Ctx) {
    const currents = this.n.map(() => 0);
    this.b.pinCurrents(ctx, this.idd, currents);
    [this.txd, this.dtr, this.rts].forEach((pin, ch) => {
      const [sink, highSide, lowSide] = this.drv[ch].currents(ctx, 1 / 50, this.edge[ch].value(this.t));
      currents[pin] += sink; currents[this.vcc] += highSide; currents[this.gnd] += lowSide;
    });
    const v3Currents = [0, 0, 0];
    v3Reg(this.regN.map(node => (node > 0 ? ctx.x[node - 1] : 0)), v3Currents);
    currents[this.v3] += v3Currents[0]; currents[this.vcc] += v3Currents[1]; currents[this.gnd] += v3Currents[2];
    this.pinI = currents;
    this.ex = { idd: this.b.isup(ctx, this.idd), vdd: this.b.vddV(ctx), rx_bytes: this.st.nRx, tx_bytes: this.st.nTx, tx_queued: this.st.queue.length + (this.st.tx ? 1 : 0) };
  }
  ex: Record<string, number> = {};
  extra() { return this.ex; }
  /** Live::send_text: text typed into the Console for this part goes out on TXD with the eol ending */
  textIn(text: string): boolean { this.enqueue([...unescapeNone(text), ...eolBytes(this.eol)]); return true; }
  takeLog() { const entries = this.logs.map(text => ({ t: this.t, text })); this.logs = []; return entries; }
  takeDiags() { const pending = this.diags; this.diags = []; return pending; }
  /** take_state / give_state: the UART state survives a rebuild (an edit), the levels and edges start again */
  save(): any { return JSON.parse(JSON.stringify({ st: this.st, lv: this.lv, e: this.edge.map(edge => edge.target) })); }
  restore(saved: any) { if (saved && saved.st) this.st = JSON.parse(JSON.stringify(saved.st)); }
  /** the state changes only in accept: a turned-down step has nothing to go back to */
  snap() { return null; }
  unsnap(_s: any) {}
}
/** the UTF-8 bytes of typed text, no escapes (text_in sends s.as_bytes()) */
const unescapeNone = (text: string) => [...new TextEncoder().encode(text)];
/** v3_reg: nodes V3, VCC, GND; sources up to min(VCC, 3.3 V) through 20 ohm, never sinks */
function v3Reg(nodeVoltages: ArrayLike<number>, currents: { [k: number]: number }) {
  const v3 = nodeVoltages[0], vcc = nodeVoltages[1], vg = nodeVoltages[2];
  const target = vg + smin2(vcc - vg, 3.3, 0.02);
  const src = smax2(target - v3, 0, 1e-3) / 20;
  currents[0] = -src; currents[1] = src; currents[2] = 0;
}

// ------------------------------------------------------------------ i2c_dev, spi_dev
/** chip_reg.rs parse_int: "0x1F", "0b101", "31", with a leading minus */
function parseInt0(text: string): number | null {
  let body = text.trim(), negative = false;
  if (body.startsWith('-')) { negative = true; body = body.slice(1); }
  let value: number;
  if (/^0[xX]/.test(body)) { if (!/^[+]?[0-9a-fA-F]+$/.test(body.slice(2))) return null; value = parseInt(body.slice(2), 16); }
  else if (/^0[bB]/.test(body)) { if (!/^[+]?[01]+$/.test(body.slice(2))) return null; value = parseInt(body.slice(2), 2); }
  else { if (!/^[+-]?[0-9]+$/.test(body)) return null; value = parseInt(body, 10); }
  return negative ? -value : value;
}
const tokens = (text: string) => text.split(/[ ,;\n\t]/).filter(token => token !== '');
type ParseErr = { code: 'E_PARAM'; message: string; fix: string };

/** chip_reg.rs RegMap: the register file shared by both variants */
class RegMap {
  regs: number[] = []; ro: boolean[] = []; vreg: number | null = null; vbytes = 2; value = 0; scale = 1; intAbove: number | null = null; shown: [number, string][] = [];
  static parse(part: BscPart, maxRegisters: number): RegMap | ParseErr {
    const id = part.id, size = Math.min(Math.max(rnd(num(part, 'size', maxRegisters)), 1), maxRegisters);
    const bad = (what: string, token: string, fix: string): ParseErr => ({ code: 'E_PARAM', message: `${id} ${what}: "${token}" is not valid.`, fix });
    const map = new RegMap();
    map.regs = new Array(size).fill(0);
    const listedIndices: number[] = [];
    for (const token of tokens(str(part, 'regs') ?? '')) {
      const fix = `Write ${id} regs as register=value pairs below ${hex2(size)}, e.g. "0x00=0x12 0x01=0x34".`;
      const eqIndex = token.indexOf('=');
      if (eqIndex < 0) return bad('regs', token, fix);
      const addr = parseInt0(token.slice(0, eqIndex)), value = parseInt0(token.slice(eqIndex + 1));
      if (addr === null || value === null || addr < 0 || addr >= size || value < -128 || value > 255) return bad('regs', token, fix);
      map.regs[addr] = value & 0xff;
      listedIndices.push(addr);
    }
    map.ro = new Array(size).fill(false);
    for (const token of tokens(str(part, 'ro') ?? '')) {
      const fix = `List ${id} read-only registers as numbers or ranges below ${hex2(size)}, e.g. "0x00 0x10-0x13".`;
      const dashIndex = token.indexOf('-');
      const [from, to] = dashIndex > 0 ? [parseInt0(token.slice(0, dashIndex)), parseInt0(token.slice(dashIndex + 1))] : [parseInt0(token), parseInt0(token)];
      if (from === null || to === null || !(from >= 0 && from <= to && to < size)) return bad('ro', token, fix);
      for (let regIndex = from; regIndex <= to; regIndex++) map.ro[regIndex] = true;
    }
    map.vbytes = Math.min(Math.max(rnd(num(part, 'value_bytes', 2)), 1), 2);
    map.vreg = has(part, 'value_reg') ? Math.max(rnd(num(part, 'value_reg', 0)), 0) : null;
    if (map.vreg !== null) {
      if (map.vreg + map.vbytes > size) {
        return { code: 'E_PARAM', message: `${id} value_reg ${hex2(map.vreg)} with ${map.vbytes} byte(s) does not fit in ${size} registers.`, fix: `Set ${id} value_reg below ${hex2(size + 1 - map.vbytes)}.` };
      }
      for (let regIndex = map.vreg; regIndex < map.vreg + map.vbytes; regIndex++) listedIndices.push(regIndex);
    }
    const indices = [...new Set([...Array.from({ length: Math.min(size, 16) }, (_, regIndex) => regIndex), ...listedIndices])].sort((left, right) => left - right);
    map.shown = indices.map(regIndex => [regIndex, `reg_${regIndex.toString(16).padStart(2, '0')}`]);
    map.live(part);
    return map;
  }
  /** the parameters that change in place while running (the dragged reading) */
  live(part: BscPart) {
    this.value = num(part, 'value', 0); this.scale = num(part, 'scale', 1);
    this.intAbove = has(part, 'int_above') ? num(part, 'int_above', 0) : null;
  }
  size() { return this.regs.length; }
  /** byte j (0 = most significant) of the reading */
  valueByte(byteIndex: number) {
    const bits = 8 * this.vbytes, raw = rnd(this.value * this.scale);
    const lo = -(2 ** (bits - 1)), hi = 2 ** bits - 1;
    const clamped = Number.isFinite(raw) ? Math.min(Math.max(raw, lo), hi) : 0;
    return (clamped >> (8 * (this.vbytes - 1 - byteIndex))) & 0xff;
  }
  inValue(regIndex: number) { return this.vreg !== null && regIndex >= this.vreg && regIndex < this.vreg + this.vbytes ? regIndex - this.vreg : null; }
  get(address: number) { const regIndex = address % this.size(), byteIndex = this.inValue(regIndex); return byteIndex !== null ? this.valueByte(byteIndex) : this.regs[regIndex]; }
  set(address: number, byte: number) { const regIndex = address % this.size(); if (!this.ro[regIndex] && this.inValue(regIndex) === null) this.regs[regIndex] = byte; }
  next(regIndex: number) { return (regIndex + 1) % this.size(); }
  intActive() { return this.intAbove !== null && this.value >= this.intAbove; }
}

/** chip_mem.rs I2cT: a bit-level I2C target with a register pointer */
type Ph = 'idle' | 'addr' | 'wr' | 'rd' | 'ign';
type I2cEv = { k: 'start' } | { k: 'stop' } | { k: 'wrote'; b: number; first: boolean } | { k: 'read' };
class I2cT {
  ph: Ph = 'idle'; bit = 0; sh = 0; out = 0xff; mack = false; low = false; first = true; scl = true; sda = true;
  constructor(public addr: number) {}
  step(sclHigh: boolean, sdaHigh: boolean, ready: boolean, events: I2cEv[]) {
    const prevScl = this.scl, prevSda = this.sda;
    this.scl = sclHigh; this.sda = sdaHigh;
    if (sclHigh && prevScl && sdaHigh !== prevSda) {
      this.low = false; this.bit = 0; this.sh = 0;
      if (sdaHigh) { this.ph = 'idle'; events.push({ k: 'stop' }); } else { this.ph = 'addr'; events.push({ k: 'start' }); }
      return;
    }
    if (sclHigh && !prevScl) {
      if ((this.ph === 'addr' || this.ph === 'wr') && this.bit < 8) this.sh = ((this.sh << 1) | (sdaHigh ? 1 : 0)) & 0xff;
      else if (this.ph === 'rd' && this.bit === 8) this.mack = !sdaHigh;
      if (this.ph !== 'idle' && this.ph !== 'ign') this.bit = Math.min(this.bit + 1, 9);
    } else if (!sclHigh && prevScl) {
      if (this.ph === 'addr' && this.bit === 8) {
        if (this.sh >> 1 === this.addr && ready) this.low = true; else this.ph = 'ign';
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
  /** load the byte to send and drive its first bit */
  load(byte: number) { this.out = byte; this.low = ((byte >> 7) & 1) === 0; }
}

/** chip_reg.rs SpiT: a bit-level SPI target in any mode, bytes in on the sample edge, bits out on the shift edge */
type SpiEv = { k: 'select' } | { k: 'deselect' } | { k: 'byte'; b: number };
class SpiT {
  cs = true; sck: boolean; nbit = 0; sh = 0; obyte = 0; obit = 0; out = false;
  constructor(public cpol: boolean, public cpha: boolean) { this.sck = cpol; }
  step(csHigh: boolean, sckHigh: boolean, mosiHigh: boolean, events: SpiEv[]) {
    const prevCs = this.cs, prevSck = this.sck;
    this.cs = csHigh; this.sck = sckHigh;
    if (csHigh) { if (!prevCs) events.push({ k: 'deselect' }); return; }
    if (prevCs) { this.nbit = 0; this.sh = 0; events.push({ k: 'select' }); return; }
    if (sckHigh === prevSck) return;
    // leading edge = SCK leaves its idle level (CPOL); CPHA 0 samples on it, CPHA 1 on the trailing edge
    const leading = sckHigh !== this.cpol;
    if (leading !== this.cpha) {
      this.sh = ((this.sh << 1) | (mosiHigh ? 1 : 0)) & 0xff;
      this.nbit += 1;
      if (this.nbit === 8) { this.nbit = 0; events.push({ k: 'byte', b: this.sh }); this.sh = 0; }
    } else this.shiftOut();
  }
  /** the first byte after CS falls: with CPHA 0 its MSB is on MISO at once */
  start(byte: number) { this.load(byte); if (!this.cpha) this.shiftOut(); }
  load(byte: number) { this.obyte = byte; this.obit = 0; }
  shiftOut() { if (this.obit < 8) { this.out = ((this.obyte >> (7 - this.obit)) & 1) === 1; this.obit += 1; } }
}

const srcOf = (part: BscPart) => ['regs', 'ro', 'size', 'value_reg', 'value_bytes'].map(key => (part.p?.[key] === undefined ? '' : JSON.stringify(part.p[key]))).join('\u0000');

class RegChip extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; perStep = true; rust = true;
  ok = true; spi = false; b!: Base; ins = [0, 0, 0]; lv = [true, true, true]; out = 0; drv!: Drv; intDrv!: Drv; intPin = 0;
  edge = new Edge(0, 20e-9); driving = false; intEdge = new Edge(0, 20e-9);
  idd = 1e-3; t = 0; addr = 72; i2c = new I2cT(72); spit = new SpiT(false, false); first = true; rd = false; ptr = 0; map!: RegMap; src = '';
  built = false;
  setup() {
    const part = this.part;
    // RegChip::update: in place while the register-map text is the same, else built again (no state carried)
    if (this.built && this.ok && srcOf(part) === this.src) { this.liveUpdate(); return; }
    this.loadDiags = [];
    this.spi = part.variant === 'spi_dev';
    const names = chipNames(part), pins = this.n;
    const idx = (pinName: string) => { const found = names.indexOf(pinName); return found < 0 ? 0 : found; };
    const map = RegMap.parse(part, this.spi ? 128 : 256);
    if (!(map instanceof RegMap)) { this.loadDiags = [map]; this.ok = false; this.open = true; this.built = true; return; }
    this.ok = true; this.open = false;
    this.map = map;
    const base = this.b = new Base(pins, names), vdd = base.vdd ?? 0, gnd = base.gnd ?? 0;
    this.ins = this.spi ? [idx('CS'), idx('SCK'), idx('MOSI')] : [idx('SCL'), idx('SDA'), idx('ADDR')];
    this.out = this.spi ? idx('MISO') : idx('SDA');
    this.drv = new Drv(pins[this.out], pins[vdd], pins[gnd]);
    this.intPin = idx('INT');
    this.intDrv = new Drv(pins[this.intPin], pins[vdd], pins[gnd]);
    this.lv = [true, true, true]; this.edge = new Edge(0, 20e-9); this.driving = false;
    this.idd = num(part, 'idd', 1e-3); this.t = 0;
    this.addr = Math.min(Math.max(rnd(num(part, 'addr', 72)), 0), 127);
    this.i2c = new I2cT(this.addr);
    this.spit = new SpiT(num(part, 'cpol', 0) >= 0.5, num(part, 'cpha', 0) >= 0.5);
    this.first = true; this.rd = false; this.ptr = 0;
    this.src = srcOf(part);
    this.intEdge = new Edge(this.map.intActive() ? 1 : 0, 20e-9);
    this.built = true;
  }
  liveUpdate() {
    const part = this.part;
    this.map.live(part);
    this.idd = num(part, 'idd', 1e-3);
    this.addr = Math.min(Math.max(rnd(num(part, 'addr', 72)), 0), 127);
    const cpol = num(part, 'cpol', 0) >= 0.5, cpha = num(part, 'cpha', 0) >= 0.5;
    if (cpol !== this.spit.cpol || cpha !== this.spit.cpha) { this.spit = new SpiT(cpol, cpha); this.spit.cs = this.lv[0]; this.spit.sck = this.lv[1]; }
    const target = this.map.intActive() ? 1 : 0;
    if (target !== this.intEdge.target) this.intEdge.go(this.t, target);
  }
  level(ctx: Ctx, inputIndex: number, wasHigh: boolean) {
    const supplyV = Math.max(this.b.vddV(ctx), 0.5), pinV = this.b.v(ctx, this.ins[inputIndex]);
    return wasHigh ? pinV >= 0.3 * supplyV : pinV > 0.7 * supplyV;
  }
  i2cAddr() { return (this.addr + (this.lv[2] ? 1 : 0)) & 0x7f; }
  /** the output drive (g, w) at t: MISO push-pull while selected, SDA and INT open drain */
  gw(now: number): [number, number] {
    const edgeValue = this.edge.value(now);
    return this.spi ? [this.driving ? 1 / 50 : 0, edgeValue] : [edgeValue / 50, 0];
  }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    this.b.stampLin(ctx);
    const [conductance, highFrac] = this.gw(ctx.t);
    if (conductance > 0) this.drv.stampA(ctx, conductance, highFrac);
    const intDrive = this.intEdge.value(ctx.t);
    if (intDrive > 0) this.intDrv.stampA(ctx, intDrive / 50, 0);
  }
  stampNL(ctx: Ctx) { if (this.ok) this.b.stampNL(ctx, this.idd); }
  limitLoad(ctx: Ctx, _pred: boolean) { return this.ok ? this.b.limit(ctx) : false; }
  converged(ctx: Ctx) { return !this.ok || this.b.converged(ctx); }
  event(ctx: Ctx) {
    if (!this.ok || ctx.dc) return false;
    for (let inputIndex = 0; inputIndex < 3; inputIndex++) if (this.level(ctx, inputIndex, this.lv[inputIndex]) !== this.lv[inputIndex]) return true;
    return false;
  }
  accept(ctx: Ctx) {
    if (!this.ok) return;
    const now = ctx.t;
    this.t = now;
    const nowLevels = [0, 1, 2].map(inputIndex => this.level(ctx, inputIndex, this.lv[inputIndex]));
    if (ctx.dc) {
      this.lv = nowLevels;
      if (!this.spi) { this.i2c.scl = nowLevels[0]; this.i2c.sda = nowLevels[1]; this.i2c.addr = this.i2cAddr(); }
      else {
        // selected at the operating point: drive the command-phase byte (0x00)
        this.spit.step(nowLevels[0], nowLevels[1], nowLevels[2], []);
        this.driving = !nowLevels[0];
      }
      this.pins(ctx);
      return;
    }
    const before = [this.edge.target, this.driving].join();
    this.lv = nowLevels;
    let driveW: number;
    if (!this.spi) {
      this.i2c.addr = this.i2cAddr();
      const events: I2cEv[] = [];
      this.i2c.step(nowLevels[0], nowLevels[1], this.b.vddV(ctx) >= 1, events);
      for (const evt of events) {
        if (evt.k === 'wrote') { if (evt.first) this.ptr = evt.b % this.map.size(); else { this.map.set(this.ptr, evt.b); this.ptr = this.map.next(this.ptr); } }
        else if (evt.k === 'read') { const byteValue = this.map.get(this.ptr); this.ptr = this.map.next(this.ptr); this.i2c.load(byteValue); }
      }
      driveW = this.i2c.low ? 1 : 0;
    } else {
      const events: SpiEv[] = [];
      this.spit.step(nowLevels[0], nowLevels[1], nowLevels[2], events);
      for (const evt of events) {
        if (evt.k === 'select') { this.first = true; this.driving = true; this.spit.start(0); }
        else if (evt.k === 'deselect') this.driving = false;
        else {
          if (this.first) { this.first = false; this.rd = (evt.b & 0x80) !== 0; this.ptr = (evt.b & 0x7f) % this.map.size(); }
          else if (!this.rd) { this.map.set(this.ptr, evt.b); this.ptr = this.map.next(this.ptr); }
          if (this.rd) { const byteValue = this.map.get(this.ptr); this.ptr = this.map.next(this.ptr); this.spit.load(byteValue); } else this.spit.load(0);
        }
      }
      driveW = this.spit.out ? 1 : 0;
    }
    if (driveW !== this.edge.target) this.edge.go(now, driveW);
    if (before !== [this.edge.target, this.driving].join()) this.changed = true;
    this.pins(ctx);
  }
  nextBreakpoint(now: number) { return this.ok ? Math.min(this.edge.nextBreakpoint(now), this.intEdge.nextBreakpoint(now)) : Infinity; }
  pins(ctx: Ctx) {
    const currents = this.n.map(() => 0), base = this.b;
    base.pinCurrents(ctx, this.idd, currents);
    const put = (drive: Drv, pin: number, conductance: number, highFrac: number) => {
      if (conductance <= 0) return;
      const [sink, highSide, lowSide] = drive.currents(ctx, conductance, highFrac);
      currents[pin] += sink;
      if (base.vdd !== null) currents[base.vdd] += highSide;
      if (base.gnd !== null) currents[base.gnd] += lowSide;
    };
    const [conductance, highFrac] = this.gw(this.t);
    put(this.drv, this.out, conductance, highFrac);
    put(this.intDrv, this.intPin, this.intEdge.value(this.t) / 50, 0);
    this.pinI = currents;
    const ex: Record<string, number> = { idd: base.isup(ctx, this.idd), vdd: base.vddV(ctx), ptr: this.ptr };
    for (const [regIndex, name] of this.map.shown) ex[name] = this.map.get(regIndex);
    this.ex = ex;
  }
  ex: Record<string, number> | null = null;
  extra() { return this.ok ? this.ex : null; }
  /** the discrete state for the DC rounds' cycle check (RegChip has no state over an edit: restore keeps nothing) */
  save(): any { return this.ok ? [this.lv, this.edge.target, this.driving, this.ptr, this.intEdge.target] : null; }
  restore(_s: any) {}
}

/** the chip variants ported here, for the chip constructor of j4/chip.ts (ic.rs Chip::build sends them to their files) */
export const CHIP_J6: Record<string, DevCtor> = { usb_uart: UsbUart, i2c_dev: RegChip, spi_dev: RegChip };
/** a chip constructor that builds these variants here and every other one with `base` (J4's Chip) */
export function routeChip(base: DevCtor): DevCtor {
  return function (part: BscPart, nets: number[]) { const Ctor = part.variant !== undefined ? CHIP_J6[part.variant] : undefined; return Ctor ? new Ctor(part, nets) : new base(part, nets); } as unknown as DevCtor;
}

export const DEVICES: Record<string, DevCtor> = {};
export const DISCRETE: string[] = [];
export function dcGroups(_part: BscPart): number[][] | null { return null; }
