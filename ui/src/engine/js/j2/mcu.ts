// mcu running a program in the MCU language, ported from crates/bs-engine/src/devices/ext/mcu_run.rs (McuRun) with
// models_b.rs Base (supply current i tanh(v / 0.3), ESD clamps, 1 GOhm leaks, pulls), common.rs Drive / Led, and the
// display oled_i2c of models_b_display.rs (SSD1306 I2C target) that the examples drive. Pins are electrical: push-pull
// outputs are Norton drives (rout, edge tr) from the VDD and GND pins, open-drain lines only pull low, inputs read the pin
// against 0.3 / 0.7 VDD with hysteresis (a pin between them reads a random bit and warns after 1 ms), the ADC quantizes
// against the actual VDD, the DAC drives code / 2^bits of VDD behind rdac, PWM edges sit on breakpoints (a new duty at
// the next period). UART, I2C, SPI and CAN move their lines bit by bit; each thread (main, every, when) keeps its own
// program counter and parks on wait and bus transfers; the chip is in reset during the DC point and below vbor.
// An mcu without a program in the MCU language (the GPIO block of models_b.rs, a Rhai program on a pinmap) runs on McuAlt
// (mcu-gpio.ts). The program debugger (mcu_debug.rs: breakpoints on lines, pause, step, continue and the state of the Code
// tab) is McuRun.debug; JsEngine.debug and debugHalted give it to engine/mcuDebugCore.ts as the WASM engine does.
import type { BscPart } from '../../types';
import { Dev, Edge, type Ctx, type ParamSpec } from '../devices';
import { detectLang, boardAlias } from '../../../editor/symbols/mcu-code';
import { Base, isSupply, isGround, mcuNames, eng } from './mcu-pins';
export { eng };
import { McuAlt } from './mcu-gpio';
import { compile, formatErr, fontBytes, utf8, LangErr, didYouMean, type Program, type Expr, type Item, type PinKind, type BusKind } from './mcu-lang';
import { reached } from './fsm';
import { stDrive, driveCurrents } from './ws2812';
import type { DevCtor } from './index';
import type { DbgCmd, DbgState, DbgPin, DbgBus, DbgThread } from '../../mcuDebugTypes';

const VIL = 0.3, VIH = 0.7, STEP_BUDGET = 200000, SPIN = 10000;
const pnum = (params: Record<string, any>, key: string, fallback: number) => { const value = params[key]; return value === undefined || value === null || value === '' || !isFinite(Number(value)) ? fallback : Number(value); };
/** f64::round: half away from zero */
const rround = (value: number) => (value < 0 ? -Math.round(-value) : Math.round(value));
/** v.round() as i64 (saturating, NaN 0) */
function toI64(value: number): bigint {
  if (isNaN(value)) return 0n;
  const rounded = rround(value);
  if (rounded >= 9223372036854775807) return 9223372036854775807n;
  if (rounded <= -9223372036854775808) return -9223372036854775808n;
  return BigInt(rounded);
}
/** mcu_run.rs fmt_num: whole numbers as integers, else 4 significant digits (or a 4-decimal text when shorter), else e */
export function fmtNum(value: number): string {
  if (isFinite(value) && value === rround(value) && Math.abs(value) < 1e15) return String(Number(toI64(value)));
  if (isFinite(value)) {
    const absValue = Math.abs(value);
    if (absValue >= 1e-3 && absValue < 1e6) {
      const text = value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
      const digits = absValue >= 1000 ? 0 : absValue >= 100 ? 1 : absValue >= 10 ? 2 : absValue >= 1 ? 3 : 4 + Math.floor(-Math.log10(absValue));
      let shorterText = value.toFixed(Math.min(digits, 9));
      if (shorterText.includes('.')) shorterText = shorterText.replace(/0+$/, '').replace(/\.$/, '');
      return shorterText.length <= text.length ? shorterText : text;
    }
    return value.toExponential(3).replace('e+', 'e');
  }
  return isNaN(value) ? 'NaN' : value > 0 ? 'inf' : '-inf';
}

// ------------------------------------------------------------------ the debugger's state (mcu_debug.rs Dbg)
interface Halt { th: number; pc: number; line: number; t: number; bp: boolean }
interface Dbg { bps: number[]; mode: 'run' | 'next'; halted: Halt | null; skip: [number, number] | null; last: (number | null)[]; asked: string }
const dbgNeeded = (debuggerState: Dbg) => debuggerState.bps.length > 0 || debuggerState.mode !== 'run' || debuggerState.halted !== null;
/** the instructions that are not statements of their own (the end / else lines of a block) */
const isControl = (instruction: { k: string }) => instruction.k === 'jmp' || instruction.k === 'back' || instruction.k === 'loopBack' || instruction.k === 'end';

// ------------------------------------------------------------------ runtime state
type Drv = 'none' | 'push' | 'od' | 'dac';
interface Pwm { freq: number; duty: number; pend: number | null; start: number; dead: number }
function pwmLevels(pwmState: Pwm, t: number): [boolean, boolean] {
  if (pwmState.duty <= 0) return [false, true];
  if (pwmState.duty >= 1) return [true, false];
  const period = 1 / pwmState.freq, offTime = pwmState.start + pwmState.duty * period;
  const mainLevel = reached(t, pwmState.start + pwmState.dead) && !reached(t, offTime) && pwmState.dead < pwmState.duty * period;
  const compLevel = reached(t, offTime + pwmState.dead) && offTime + pwmState.dead < pwmState.start + period;
  return [mainLevel, compLevel];
}
interface Pin { k: number; name: string; kind: PinKind; drv: Drv; edge: Edge; init: number; lv: boolean; val: number; pwm: Pwm | null; track: boolean; floatChk: boolean; midSince: number; ocSince: number; warned: boolean; dutyKey: string }
type St = { k: 'idle' } | { k: 'ready' } | { k: 'sleep'; u: number } | { k: 'bus' } | { k: 'rx'; b: number; v: number } | { k: 'dead' };
interface Th { pc: number; st: St; slots: number[]; tb: number; passT: number; spin: number; next: number }
type Act = { k: 'set'; line: number; v: boolean } | { k: 'sample'; line: number } | { k: 'ack' } | { k: 'high'; line: number } | { k: 'done' };
type XKind = 'plain' | 'i2cw' | 'i2cr' | 'spi' | 'can';
interface Xfer { th: number; t0: number; acts: [number, Act][]; k: number; samples: boolean[]; ok: boolean; kind: XKind; into: number | null; line: number }
interface Frame { id: number; data: number[] }
type Rx = { k: 'idle' } | { k: 'uart'; t0: number; n: number; sr: number }
  | { k: 'can'; t0: number; n: number; bits: boolean[]; run: number; last: boolean; need: number; tail: number; skip: boolean; ok: boolean } | { k: 'cool'; u: number };
interface BusRt { name: string; kind: BusKind; rate: number; pins: number[]; xf: Xfer | null; queue: Xfer[]; byte: number[]; id: number; ack: number; rxq: Frame[]; rx: Rx; ackDrive: [number, number] | null; idleSince: number; warned: string[] }

const bitsOf = (bytes: number[]) => bytes.flatMap(byte => [7, 6, 5, 4, 3, 2, 1, 0].map(bitIndex => ((byte >> bitIndex) & 1) === 1));
function bytesOf(bits: boolean[]): number[] { const bytes: number[] = []; for (let start = 0; start < bits.length; start += 8) { let acc = 0; for (const bit of bits.slice(start, start + 8)) acc = ((acc << 1) | (bit ? 1 : 0)) & 0xff; bytes.push(acc); } return bytes; }
function combine(bytes: number[]): number { let acc = 0; for (const byte of bytes.slice(0, 6)) acc = acc * 256 + byte; return acc; }
export function crc15(bits: boolean[]): number {
  let crc = 0;
  for (const bit of bits) { const next = bit !== (((crc >> 14) & 1) === 1); crc = (crc << 1) & 0x7fff; if (next) crc ^= 0x4599; }
  return crc;
}
/** the bits on the wire of a standard data frame (stuffed) and the index of the ACK slot */
export function canBits(id: number, data: number[]): [boolean[], number] {
  const rawBits: boolean[] = [false];
  for (let index = 10; index >= 0; index--) rawBits.push(((id >> index) & 1) === 1);
  rawBits.push(false, false, false);
  for (let index = 3; index >= 0; index--) rawBits.push(((data.length >> index) & 1) === 1);
  rawBits.push(...bitsOf(data));
  const crc = crc15(rawBits);
  for (let index = 14; index >= 0; index--) rawBits.push(((crc >> index) & 1) === 1);
  const wireBits: boolean[] = [];
  let lastBit: boolean | null = null, runLength = 0;
  for (const bit of rawBits) {
    wireBits.push(bit);
    if (bit === lastBit) runLength++; else { lastBit = bit; runLength = 1; }
    if (runLength === 5) { wireBits.push(!bit); lastBit = !bit; runLength = 1; }
  }
  wireBits.push(true);
  const ackIndex = wireBits.length;
  wireBits.push(true, true);
  for (let index = 0; index < 10; index++) wireBits.push(true);
  return [wireBits, ackIndex];
}

type DiagOut = { code: string; message: string; fix: string; severity?: 'error' | 'warning'; time?: number };

class McuRun extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true; perStep = true;
  prog!: Program;
  b!: Base;
  pins: Pin[] = [];
  buses: BusRt[] = [];
  th: Th[] = [];
  vars: number[] = [];
  vddNom = 3.3; rout = 25; rdac = 100; imax = 25e-3; vbor = 1.8; idd = 10e-3; tick = 1e-3;
  run = false; dcChecked = false; t = 0;
  logs: { t: number; text: string }[] = []; logDrop = false; pend = ''; pendT = 0;
  diags: DiagOut[] = [];
  rng = 0n; failed = false;
  setup() {
    const part = this.part, params = part.p ?? {};
    const code = typeof params.code === 'string' ? params.code : '';
    this.open = false;
    this.loadDiags = [];
    this.alt = null;
    if (!code.trim() || detectLang(code, params.lang) !== 'mcu') {
      // mcu.rs Mcu::build: no program, or no pinmap, is the GPIO block of models_b.rs; a Rhai program on a pinmap runs on
      // the ctrl block with the GPIO block on the other pins (mcu-gpio.ts)
      const alternate = new McuAlt(part, this.n, mcuNames(part));
      this.loadDiags = alternate.diags;
      this.alt = alternate;
      this.diags = []; this.logs = [];
      return;
    }
    let program: Program;
    try { program = compile(code); } catch (error) {
      if (error instanceof LangErr) { this.loadDiags = [{ code: 'E_SCRIPT', message: formatErr(this.id, error), fix: `Fix line ${error.line} of the program of ${this.id}.` }]; return; }
      throw error;
    }
    this.prog = program;
    const pinNames = mcuNames(part);
    const base = new Base(this.n, pinNames);
    this.b = base;
    if (base.vdd === null || base.gnd === null) { this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (mcu) has no VDD / GND pin for its program.`, fix: `Give ${this.id} supply pins named VDD and GND.` }]; return; }
    const vdd = base.vdd, gnd = base.gnd;
    this.rout = Math.max(1e-3, pnum(params, 'rout', 25));
    const edgeTime = Math.max(1e-12, pnum(params, 'tr', 10e-9)), pullResistance = Math.max(1, pnum(params, 'r_pull', 40e3));
    const variant = part.variant ?? '';
    this.pins = [];
    for (const pinDecl of program.pins) {
      const byName = (pinName: string) => { let index = pinNames.indexOf(pinName); if (index < 0) { const alias = boardAlias(variant, pinName); if (alias !== undefined) index = pinNames.indexOf(alias); } return index >= 0 ? index : null; };
      let pinIndex: number | null;
      if (pinDecl.phys !== null) { pinIndex = byName(pinDecl.phys); if (pinIndex === null && (variant === '' || variant === 'generic')) pinIndex = byName(pinDecl.name); }
      else pinIndex = byName(pinDecl.name);
      if (pinIndex === null) {
        const wantedName = pinDecl.phys ?? pinDecl.name;
        this.loadDiags = [{ code: 'E_SCRIPT', message: `${this.id} line ${pinDecl.line} col 1: ${wantedName} is not a pin of this chip (${pinNames.filter(pinName => !isSupply(pinName) && !isGround(pinName)).slice(0, 6).join(', ')}).${didYouMean(wantedName, pinNames)}`, fix: `Use the generic MCU (its pins follow the program) or a pin name of ${this.id}.` }];
        return;
      }
      if (pinIndex === vdd || pinIndex === gnd) { this.loadDiags = [{ code: 'E_SCRIPT', message: `${this.id} line ${pinDecl.line} col 1: ${pinDecl.name} is a supply pin.`, fix: `Declare I/O pins only in ${this.id}.` }]; return; }
      let driveKind: Drv, initLevel: number, isTracked: boolean, checkFloat: boolean, pullMode: number;
      const kind = pinDecl.kind;
      if (kind.k === 'out') [driveKind, initLevel, isTracked, checkFloat, pullMode] = [kind.od ? 'od' : 'push', kind.high ? 1 : 0, kind.od, false, 0];
      else if (kind.k === 'in') [driveKind, initLevel, isTracked, checkFloat, pullMode] = ['none', 0, true, kind.pull === 0, kind.pull];
      else if (kind.k === 'analog') [driveKind, initLevel, isTracked, checkFloat, pullMode] = ['none', 0, false, false, 2];
      else if (kind.k === 'dac') [driveKind, initLevel, isTracked, checkFloat, pullMode] = ['dac', 0, false, false, 2];
      else if (kind.k === 'pwm' || kind.k === 'comp') [driveKind, initLevel, isTracked, checkFloat, pullMode] = ['push', 0, false, false, 0];
      else {
        const busKind = program.buses[kind.bus].kind, lineIndex = kind.line;
        if ((busKind === 'uart' || busKind === 'can') && lineIndex === 0) [driveKind, initLevel, isTracked, checkFloat, pullMode] = ['push', 1, false, false, 0];
        else if (busKind === 'uart' || busKind === 'can') [driveKind, initLevel, isTracked, checkFloat, pullMode] = ['none', 0, true, true, 0];
        else if (busKind === 'i2c') [driveKind, initLevel, isTracked, checkFloat, pullMode] = ['od', 1, true, false, 0];
        else if (lineIndex === 2) [driveKind, initLevel, isTracked, checkFloat, pullMode] = ['none', 0, false, false, 0];
        else if (lineIndex === 3) [driveKind, initLevel, isTracked, checkFloat, pullMode] = ['push', 1, false, false, 0];
        else [driveKind, initLevel, isTracked, checkFloat, pullMode] = ['push', 0, false, false, 0];
      }
      if (pullMode === 1) base.pull(pinIndex, vdd, pullResistance); else if (pullMode === -1) base.pull(pinIndex, gnd, pullResistance); else if (pullMode === 0) base.pull(pinIndex, vdd, 1e9);
      const deadTime = program.pins.find(otherPin => otherPin.kind.k === 'comp' && program.pins[otherPin.kind.of].name === pinDecl.name);
      const pwm: Pwm | null = kind.k === 'pwm' ? { freq: kind.freq, duty: 0, pend: null, start: 0, dead: deadTime && deadTime.kind.k === 'comp' ? deadTime.kind.dead : 0 } : null;
      this.pins.push({ k: pinIndex, name: pinDecl.name, kind, drv: driveKind, edge: new Edge(initLevel, edgeTime), init: initLevel, lv: initLevel > 0.5, val: initLevel, pwm, track: isTracked, floatChk: checkFloat, midSince: NaN, ocSince: NaN, warned: false, dutyKey: pwm ? `${pinDecl.name}_duty` : '' });
    }
    this.buses = program.buses.map(busDecl => ({ name: busDecl.name, kind: busDecl.kind, rate: busDecl.rate, pins: busDecl.pins.slice(), xf: null, queue: [], byte: [], id: 0, ack: 0, rxq: [], rx: { k: 'idle' }, ackDrive: null, idleSince: Infinity, warned: [] }));
    this.th = program.threads.map(() => ({ pc: 0, st: { k: 'idle' }, slots: new Array(program.nslots).fill(0), tb: 0, passT: 0, spin: 0, next: Infinity }));
    this.vars = new Array(program.vars.length).fill(0);
    this.vddNom = Math.max(0.1, pnum(params, 'vdd', 3.3));
    this.rdac = Math.max(1e-3, pnum(params, 'rdac', 100));
    this.imax = Math.max(1e-6, pnum(params, 'imax', 25e-3));
    this.vbor = pnum(params, 'vbor', 1.8);
    this.idd = pnum(params, 'idd', 10e-3);
    this.tick = Math.max(1e-7, pnum(params, 'tick', 1e-3));
    // seed: fold of the id's bytes, a.rotate_left(5) ^ b, from 0x9E3779B97F4A7C15, then | 1
    let seed = 0x9E3779B97F4A7C15n;
    for (const seedByte of utf8(this.id)) seed = (BigInt.asUintN(64, (seed << 5n) | (seed >> 59n))) ^ BigInt(seedByte);
    this.rng = seed | 1n;
    this.run = false; this.dcChecked = false; this.t = 0; this.failed = false;
    this.logs = []; this.logDrop = false; this.pend = ''; this.diags = [];
  }
  ok() { return !this.open && !this.loadDiags.length; }
  /** the part without a program in the MCU language (mcu-gpio.ts): every Device method goes there */
  alt: McuAlt | null = null;
  altRo: Record<string, number> | null = null;
  randBit(): boolean {
    let state = this.rng;
    state ^= BigInt.asUintN(64, state << 13n); state ^= state >> 7n; state ^= BigInt.asUintN(64, state << 17n);
    this.rng = state;
    return (state & 1n) === 1n;
  }
  v(context: Ctx, pinIndex: number) { return this.b.v(context, this.pins[pinIndex].k); }
  warnOnce(code: string, msg: string, fix: string, t: number) {
    if (this.diags.some(diagnostic => diagnostic.message === msg)) return;
    this.diags.push({ code, message: msg, fix, severity: 'warning', time: t });
  }
  scriptErr(threadIndex: number, pc: number, msg: string, t: number) {
    const lineNo = this.prog.threads[threadIndex].lines[pc] ?? 1;
    this.diags.push({ code: 'E_SCRIPT', message: `${this.id} line ${lineNo} col 1: ${msg}`, fix: `Fix line ${lineNo} of the program of ${this.id}.`, severity: 'error', time: t });
    this.failed = true;
  }
  // -------------------------------------------------------------- pins
  drive(pinIndex: number, level: number, t: number) { const edge = this.pins[pinIndex].edge; if (edge.target !== level) edge.go(t, level); }
  setLine(busIndex: number, lineIndex: number, high: boolean, t: number) { this.drive(this.buses[busIndex].pins[lineIndex], high ? 1 : 0, t); }
  lineHigh(context: Ctx, busIndex: number, lineIndex: number) { return this.v(context, this.buses[busIndex].pins[lineIndex]) > VIH * this.b.vddV(context); }
  readDigital(context: Ctx, pinIndex: number) {
    const vdd = this.b.vddV(context), voltage = this.v(context, pinIndex);
    if (voltage >= VIH * vdd) return 1;
    if (voltage <= VIL * vdd) return 0;
    return this.randBit() ? 1 : 0;
  }
  adc(context: Ctx, pinIndex: number): [number, number] {
    const kind = this.pins[pinIndex].kind, bits = kind.k === 'analog' ? kind.bits : 12;
    const reference = Math.max(this.b.vddV(context), 1e-9), levels = Math.max(Math.pow(2, bits) - 1, 1);
    const count = rround(Math.min(Math.max(this.v(context, pinIndex), 0), reference) / reference * levels);
    return [count * reference / levels, count];
  }
  writePin(pinIndex: number, rawValue: number, t: number, threadIndex: number, pc: number) {
    const value = isFinite(rawValue) ? rawValue : 0, pin = this.pins[pinIndex], kind = pin.kind;
    if (kind.k === 'out') { const isHigh = value !== 0; pin.val = isHigh ? 1 : 0; this.drive(pinIndex, isHigh ? 1 : 0, t); }
    else if (kind.k === 'pwm') {
      const duty = Math.min(Math.max(value, 0), 1);
      if (value > 1 + 1e-9 && value <= 100 && !pin.warned) {
        pin.warned = true;
        const pinName = pin.name, lineNo = this.prog.threads[threadIndex].lines[pc] ?? 1;
        this.warnOnce('E_SCRIPT', `${this.id} line ${lineNo}: ${pinName} = ${fmtNum(value)} is above 1. A pwm duty goes from 0 to 1 (write ${pinName} = 0.5 or ${pinName} = 50%).`, `Scale the duty of ${pinName} to a value from 0 to 1.`, t);
      }
      pin.val = duty;
      if (pin.pwm) pin.pwm.pend = duty;
    } else if (kind.k === 'dac') {
      const levels = Math.max(Math.pow(2, kind.bits) - 1, 1);
      const count = rround(Math.min(Math.max(value / this.vddNom, 0), 1) * levels);
      pin.val = count / levels * this.vddNom;
      this.drive(pinIndex, count / levels, t);
    }
  }
  pwmTick(t: number) {
    for (let pinIndex = 0; pinIndex < this.pins.length; pinIndex++) {
      const pwmState = this.pins[pinIndex].pwm;
      if (!pwmState) continue;
      const period = 1 / pwmState.freq;
      if (reached(t, pwmState.start + period)) {
        const periods = Math.max(1, Math.floor((t - pwmState.start) / period + 1e-9));
        pwmState.start += periods * period;
        if (pwmState.pend !== null) { pwmState.duty = pwmState.pend; pwmState.pend = null; }
      }
      this.drive(pinIndex, pwmLevels(pwmState, t)[0] ? 1 : 0, t);
    }
    for (let pinIndex = 0; pinIndex < this.pins.length; pinIndex++) {
      const kind = this.pins[pinIndex].kind;
      if (kind.k === 'comp') { const pwmState = this.pins[kind.of].pwm; if (pwmState) this.drive(pinIndex, pwmLevels(pwmState, t)[1] ? 1 : 0, t); }
    }
  }
  // -------------------------------------------------------------- start / reset
  start(t: number) {
    for (const pin of this.pins) {
      pin.edge = new Edge(pin.init, pin.edge.tr); pin.val = pin.init; pin.midSince = NaN; pin.ocSince = NaN;
      if (pin.pwm) pin.pwm = { freq: pin.pwm.freq, duty: 0, pend: null, start: t, dead: pin.pwm.dead };
    }
    for (const bus of this.buses) { bus.xf = null; bus.queue = []; bus.rxq = []; bus.rx = { k: 'idle' }; bus.ackDrive = null; }
    this.vars.fill(0);
    this.pend = '';
    this.th.forEach((thread, threadIndex) => {
      thread.pc = 0; thread.spin = 0; thread.tb = t; thread.passT = t; thread.slots.fill(0); thread.st = { k: 'idle' }; thread.next = Infinity;
      const trigger = this.prog.threads[threadIndex].trig;
      if (trigger.k === 'main') thread.st = { k: 'ready' }; else if (trigger.k === 'every') thread.next = t + trigger.per;
    });
  }
  // -------------------------------------------------------------- expressions
  eval(expression: Expr, context: Ctx, t: number): number {
    switch (expression.k) {
      case 'num': return expression.v;
      case 'var': return this.vars[expression.i];
      case 'time': return t;
      case 'pin': {
        const kind = this.pins[expression.i].kind;
        if (kind.k === 'in' || (kind.k === 'out' && kind.od)) return this.readDigital(context, expression.i);
        if (kind.k === 'analog') return this.adc(context, expression.i)[0];
        return this.pins[expression.i].val;
      }
      case 'field': {
        if (expression.bus) {
          const fieldValue = expression.arg ? Math.max(this.eval(expression.arg, context, t), 0) : 0;
          // `as usize`: cut toward zero, NaN 0
          const fieldIndex = isNaN(fieldValue) ? 0 : Math.trunc(fieldValue);
          const bus = this.buses[expression.i];
          if (expression.f === 'byte') return bus.byte[fieldIndex] ?? 0;
          if (expression.f === 'id') return bus.id;
          if (expression.f === 'len') return bus.byte.length;
          if (expression.f === 'ack') return bus.ack;
          return 0;
        }
        return this.adc(context, expression.i)[1];
      }
      case 'neg': return -this.eval(expression.a, context, t);
      case 'not': return this.eval(expression.a, context, t) === 0 ? 1 : 0;
      case 'bin': {
        const leftValue = this.eval(expression.a, context, t);
        if (expression.op === 'and' && leftValue === 0) return 0;
        if (expression.op === 'or' && leftValue !== 0) return 1;
        const rightValue = this.eval(expression.b, context, t);
        switch (expression.op) {
          case 'add': return leftValue + rightValue;
          case 'sub': return leftValue - rightValue;
          case 'mul': return leftValue * rightValue;
          case 'div': return rightValue === 0 ? 0 : leftValue / rightValue;
          case 'rem': return rightValue === 0 ? 0 : leftValue % rightValue;
          case 'lt': return leftValue < rightValue ? 1 : 0;
          case 'gt': return leftValue > rightValue ? 1 : 0;
          case 'le': return leftValue <= rightValue ? 1 : 0;
          case 'ge': return leftValue >= rightValue ? 1 : 0;
          case 'eq': return Math.abs(leftValue - rightValue) <= 1e-12 * Math.max(Math.abs(leftValue), Math.abs(rightValue)) ? 1 : 0;
          case 'ne': return Math.abs(leftValue - rightValue) > 1e-12 * Math.max(Math.abs(leftValue), Math.abs(rightValue)) ? 1 : 0;
          case 'and': case 'or': return rightValue !== 0 ? 1 : 0;
          case 'band': return Number(BigInt.asIntN(64, toI64(leftValue) & toI64(rightValue)));
          case 'bor': return Number(BigInt.asIntN(64, toI64(leftValue) | toI64(rightValue)));
          case 'shl': { const shift = toI64(rightValue), amount = shift < 0n ? 0n : shift > 63n ? 63n : shift; return Number(BigInt.asIntN(64, toI64(leftValue) << amount)); }
          case 'shr': { const shift = toI64(rightValue), amount = shift < 0n ? 0n : shift > 63n ? 63n : shift; return Number(toI64(leftValue) >> amount); }
        }
        return 0;
      }
      case 'call': {
        const slotValues = [0, 0, 0, 0, 0];
        expression.args.slice(0, 5).forEach((argument, index) => { slotValues[index] = this.eval(argument, context, t); });
        switch (expression.f) {
          case 'min': return rmin(slotValues[0], slotValues[1]);
          case 'max': return rmax(slotValues[0], slotValues[1]);
          case 'abs': return Math.abs(slotValues[0]);
          case 'clamp': return rmin(rmax(slotValues[0], slotValues[1]), slotValues[2]);
          case 'round': return rround(slotValues[0]);
          case 'floor': return Math.floor(slotValues[0]);
          case 'map': return slotValues[2] === slotValues[1] ? slotValues[3] : slotValues[3] + (slotValues[0] - slotValues[1]) * (slotValues[4] - slotValues[3]) / (slotValues[2] - slotValues[1]);
        }
      }
    }
    return 0;
  }
  itemBytes(items: Item[], context: Ctx, t: number): number[] {
    const bytes: number[] = [];
    for (const item of items) {
      if (item.k === 'str') bytes.push(...utf8(item.s));
      else if (item.k === 'font') fontBytes(item.s, bytes);
      else { const value = this.eval(item.e, context, t); bytes.push(Number(BigInt.asUintN(8, toI64(isFinite(value) ? value : 0)))); }
    }
    return bytes;
  }
  // -------------------------------------------------------------- bus transfers
  queue(busIndex: number, transfer: Xfer, t: number) {
    const bus = this.buses[busIndex];
    if (!bus.xf) { transfer.t0 = t; bus.xf = transfer; } else if (bus.queue.length < 64) bus.queue.push(transfer);
  }
  i2cActs(busIndex: number, address: number, data: number[], readCount: number): [number, Act][] {
    const SDA = 0, SCL = 1, quarter = 0.25 / this.buses[busIndex].rate;
    const actions: [number, Act][] = [[0, { k: 'high', line: SDA }], [0, { k: 'high', line: SCL }], [quarter, { k: 'set', line: SDA, v: false }], [3 * quarter, { k: 'set', line: SCL, v: false }]];
    let clockTime = 4 * quarter;
    const pushBit = (value: boolean, middleAct: Act | null) => {
      actions.push([clockTime, { k: 'set', line: SDA, v: value }], [clockTime + quarter, { k: 'set', line: SCL, v: true }], [clockTime + 2 * quarter, { k: 'high', line: SCL }]);
      if (middleAct) actions.push([clockTime + 2 * quarter, middleAct]);
      actions.push([clockTime + 3 * quarter, { k: 'set', line: SCL, v: false }]);
      clockTime += 4 * quarter;
    };
    const addressByte = ((address << 1) | (readCount > 0 ? 1 : 0)) & 0xff;
    for (const bit of bitsOf([addressByte])) pushBit(bit, null);
    pushBit(true, { k: 'ack' });
    if (readCount === 0) {
      const dataBits = bitsOf(data);
      for (let start = 0; start < dataBits.length; start += 8) { for (const bit of dataBits.slice(start, start + 8)) pushBit(bit, null); pushBit(true, { k: 'ack' }); }
    } else {
      for (let readIndex = 0; readIndex < readCount; readIndex++) { for (let bitIndex = 0; bitIndex < 8; bitIndex++) pushBit(true, { k: 'sample', line: SDA }); pushBit(readIndex + 1 === readCount, null); }
    }
    actions.push(...McuRun.i2cStop(quarter, clockTime));
    return actions;
  }
  static i2cStop(quarter: number, clockTime: number): [number, Act][] { return [[clockTime, { k: 'set', line: 0, v: false }], [clockTime + quarter, { k: 'set', line: 1, v: true }], [clockTime + 2 * quarter, { k: 'set', line: 0, v: true }], [clockTime + 3 * quarter, { k: 'done' }]]; }
  spiActs(busIndex: number, data: number[]): [number, Act][] {
    const SCK = 0, MOSI = 1, MISO = 2, CS = 3, half = 0.5 / this.buses[busIndex].rate;
    const actions: [number, Act][] = [[0, { k: 'set', line: CS, v: false }]];
    let clockTime = half;
    for (const bit of bitsOf(data)) {
      actions.push([clockTime, { k: 'set', line: SCK, v: false }], [clockTime, { k: 'set', line: MOSI, v: bit }], [clockTime + half, { k: 'set', line: SCK, v: true }], [clockTime + half, { k: 'sample', line: MISO }]);
      clockTime += 2 * half;
    }
    actions.push([clockTime, { k: 'set', line: SCK, v: false }], [clockTime + half, { k: 'set', line: CS, v: true }], [clockTime + half, { k: 'set', line: MOSI, v: false }], [clockTime + 2 * half, { k: 'done' }]);
    return actions;
  }
  uartActs(busIndex: number, data: number[]): [number, Act][] {
    const bitTime = 1 / this.buses[busIndex].rate, actions: [number, Act][] = [];
    data.forEach((byte, index) => {
      const startTime = index * 10 * bitTime;
      actions.push([startTime, { k: 'set', line: 0, v: false }]);
      for (let bitIndex = 0; bitIndex < 8; bitIndex++) actions.push([startTime + (1 + bitIndex) * bitTime, { k: 'set', line: 0, v: ((byte >> bitIndex) & 1) === 1 }]);
      actions.push([startTime + 9 * bitTime, { k: 'set', line: 0, v: true }]);
    });
    actions.push([data.length * 10 * bitTime, { k: 'done' }]);
    return actions;
  }
  canActs(busIndex: number, id: number, data: number[]): [number, Act][] {
    const bitTime = 1 / this.buses[busIndex].rate, [wireBits, ackIndex] = canBits(id, data), actions: [number, Act][] = [];
    wireBits.forEach((bit, index) => { actions.push([index * bitTime, { k: 'set', line: 0, v: bit }]); if (index === ackIndex) actions.push([(index + 0.5) * bitTime, { k: 'sample', line: 1 }]); });
    actions.push([wireBits.length * bitTime, { k: 'done' }]);
    return actions;
  }
  busStep(context: Ctx, t: number) {
    for (let busIndex = 0; busIndex < this.buses.length; busIndex++) {
      for (;;) {
        const bus = this.buses[busIndex];
        if (bus.kind === 'can' && bus.xf && bus.xf.k === 0) {
          const startTime = this.canStart(busIndex);
          if (!reached(t, startTime) || bus.rx.k !== 'idle') break;
          bus.xf.t0 = t;
        }
        const transfer = bus.xf;
        if (!transfer) break;
        const entry = transfer.acts[transfer.k];
        if (!entry) { this.finish(busIndex, t); continue; }
        const [atTime, action] = entry;
        if (!reached(t, transfer.t0 + atTime)) break;
        transfer.k++;
        if (action.k === 'set') this.setLine(busIndex, action.line, action.v, t);
        else if (action.k === 'sample') { const sample = this.lineHigh(context, busIndex, action.line); if (bus.xf) bus.xf.samples.push(sample); }
        else if (action.k === 'high') { if (!this.lineHigh(context, busIndex, action.line)) this.lineFail(context, busIndex, action.line, t); }
        else if (action.k === 'ack') {
          if (this.lineHigh(context, busIndex, 0)) {
            const quarter = 0.25 / bus.rate, activeTransfer = bus.xf!, elapsed = t - activeTransfer.t0;
            activeTransfer.acts.length = activeTransfer.k;
            activeTransfer.acts.push([elapsed + quarter, { k: 'set', line: 1, v: false }], ...McuRun.i2cStop(quarter, elapsed + 2 * quarter));
            activeTransfer.ok = false;
          }
        } else this.finish(busIndex, t);
      }
    }
  }
  lineFail(context: Ctx, busIndex: number, lineIndex: number, t: number) {
    const bus = this.buses[busIndex], pinIndex = bus.pins[lineIndex], pinName = this.pins[pinIndex].name, voltage = this.v(context, pinIndex), vdd = this.b.vddV(context);
    let msg: string, fix: string;
    if (voltage > VIL * vdd) {
      msg = `${this.id} bus ${bus.name}: ${pinName} sits at ${eng(voltage, 'V')} when released (a high needs ${eng(VIH * vdd, 'V')}): the I2C line has no pull-up resistor, so the transfer fails.`;
      fix = `Add a pull-up resistor (2.2 kΩ to 10 kΩ) from ${pinName} to VDD. I2C lines are open-drain.`;
    } else {
      msg = `${this.id} bus ${bus.name}: ${pinName} stays low (${eng(voltage, 'V')}) when released: the line is held low (a target holding it, a short to ground, or a pull-up far too weak for the bus capacitance).`;
      fix = `Check what pulls ${pinName} low. Use a stronger pull-up (2.2 kΩ to 4.7 kΩ) for a fast bus.`;
    }
    if (!bus.warned.includes(pinName)) { bus.warned.push(pinName); this.diags.push({ code: 'W_MCU_BUS', message: msg, fix, severity: 'warning', time: t }); }
    const transfer = bus.xf!, elapsed = t - transfer.t0;
    transfer.acts.length = transfer.k;
    transfer.acts.push([elapsed, { k: 'set', line: 0, v: true }], [elapsed, { k: 'set', line: 1, v: true }], [elapsed, { k: 'done' }]);
    transfer.ok = false;
  }
  finish(busIndex: number, t: number) {
    const bus = this.buses[busIndex], transfer = bus.xf;
    if (!transfer) return;
    bus.xf = null;
    let result: number | null = null;
    if (transfer.kind === 'i2cw') bus.ack = transfer.ok ? 1 : 0;
    else if (transfer.kind === 'i2cr') { bus.ack = transfer.ok ? 1 : 0; bus.byte = transfer.ok ? bytesOf(transfer.samples) : []; result = transfer.ok ? combine(bus.byte) : 0; }
    else if (transfer.kind === 'spi') { bus.byte = bytesOf(transfer.samples); result = combine(bus.byte); }
    else if (transfer.kind === 'can') bus.ack = transfer.samples.length && !transfer.samples[0] ? 1 : 0;
    if (transfer.kind === 'i2cw' && !transfer.ok && !bus.warned.includes('nack') && !bus.warned.length) {
      bus.warned.push('nack');
      this.diags.push({ code: 'W_MCU_BUS', message: `${this.id} bus ${bus.name}: no target answered (NACK) on line ${transfer.line}. ${bus.name}.ack = 0.`, fix: 'Check the target address (7-bit, e.g. 0x3C for an SSD1306), its supply and its wiring.', severity: 'warning', time: t });
    }
    if (transfer.kind === 'can' && bus.ack === 0 && !bus.warned.includes('canack')) {
      bus.warned.push('canack');
      this.diags.push({ code: 'W_MCU_BUS', message: `${this.id} bus ${bus.name}: nobody acknowledged the CAN frame sent on line ${transfer.line} (${bus.name}.ack = 0).`, fix: 'Connect a second node (with a when ... gets block) on the same bus, at the same bit rate, with 120 Ω terminations on CANH-CANL.', severity: 'warning', time: t });
    }
    if (transfer.into !== null && result !== null) this.vars[transfer.into] = result;
    if (transfer.th >= 0) { const thread = this.th[transfer.th]; if (thread && thread.st.k === 'bus') { thread.st = { k: 'ready' }; thread.tb = t; thread.spin = 0; } }
    const nextTransfer = bus.queue.shift();
    if (nextTransfer) { nextTransfer.t0 = t; bus.xf = nextTransfer; }
  }
  // -------------------------------------------------------------- receivers
  canStart(busIndex: number) { const bus = this.buses[busIndex]; return Math.max(bus.xf ? bus.xf.t0 : Infinity, bus.idleSince + 11 / bus.rate); }
  rxPin(busIndex: number) { return this.buses[busIndex].pins[1]; }
  rxEdge(busIndex: number, t: number) {
    const bus = this.buses[busIndex];
    if (bus.rx.k !== 'idle') return;
    if (bus.kind === 'uart') bus.rx = { k: 'uart', t0: t, n: 0, sr: 0 };
    else if (bus.kind === 'can' && (!bus.xf || bus.xf.k === 0) && t - bus.idleSince >= 10 / bus.rate) bus.rx = { k: 'can', t0: t, n: 0, bits: [], run: 0, last: true, need: Infinity, tail: 0, skip: false, ok: false };
  }
  rxNext(busIndex: number) {
    const bus = this.buses[busIndex], bitTime = 1 / bus.rate, receiver = bus.rx;
    if (receiver.k === 'uart') return receiver.t0 + (1.5 + receiver.n) * bitTime;
    if (receiver.k === 'can') return receiver.t0 + (receiver.n + 0.5) * bitTime;
    if (receiver.k === 'cool') return receiver.u;
    return Infinity;
  }
  rxStep(t: number) {
    for (let busIndex = 0; busIndex < this.buses.length; busIndex++) {
      const bus = this.buses[busIndex];
      if (bus.ackDrive) {
        const [driveAt, releaseAt] = bus.ackDrive;
        if (reached(t, releaseAt)) { this.setLine(busIndex, 0, true, t); bus.ackDrive = null; } else if (reached(t, driveAt)) this.setLine(busIndex, 0, false, t);
      }
      for (let round = 0; round < 4; round++) {
        if (!reached(t, this.rxNext(busIndex))) break;
        const level = this.pins[this.rxPin(busIndex)].lv, bitTime = 1 / bus.rate;
        let frame: Frame | null = null, warning: [string, string] | null = null;
        const receiver = bus.rx;
        bus.rx = { k: 'idle' };
        if (receiver.k === 'uart') {
          if (receiver.n < 8) bus.rx = { k: 'uart', t0: receiver.t0, n: receiver.n + 1, sr: receiver.sr | ((level ? 1 : 0) << receiver.n) };
          else if (level) frame = { id: 0, data: [receiver.sr] };
          else warning = [`${this.id} bus ${bus.name}: framing error (the stop bit is low): the sender's baud rate differs from ${fmtNum(bus.rate)} baud, or RX is not a UART signal.`, `Use the same baud rate on both sides of ${bus.name}. RX idles high.`];
        } else if (receiver.k === 'can') {
          let nextState: Rx | null = null;
          const current = receiver;
          if (current.bits.length < current.need) {
            if (current.run === 5) {
              if (level === current.last) nextState = { k: 'cool', u: t + 11 * bitTime };
              else { current.last = level; current.run = 1; }
            } else {
              if (level === current.last) current.run++; else { current.last = level; current.run = 1; }
              current.bits.push(level);
              if (current.bits.length === 19) { let dlc = 0; for (const bit of current.bits.slice(15, 19)) dlc = (dlc << 1) | (bit ? 1 : 0); current.need = 19 + 8 * Math.min(dlc, 8) + 15; }
              if (current.bits.length === current.need) {
                let crc = 0; for (const bit of current.bits.slice(current.need - 15)) crc = (crc << 1) | (bit ? 1 : 0);
                current.ok = crc === crc15(current.bits.slice(0, current.need - 15));
                current.skip = current.run === 5;
              }
            }
          } else if (current.skip) current.skip = false;
          else {
            current.tail++;
            if (current.tail === 1) {
              if (current.ok) {
                let frameId = 0; for (const bit of current.bits.slice(1, 12)) frameId = (frameId << 1) | (bit ? 1 : 0);
                const dlc = (current.need - 34) / 8;
                frame = { id: frameId, data: bytesOf(current.bits.slice(19, 19 + 8 * dlc)) };
                bus.ackDrive = [t + 0.5 * bitTime, t + 1.5 * bitTime];
              }
            } else nextState = { k: 'cool', u: t + 10 * bitTime };
          }
          bus.rx = nextState ?? { ...current, n: current.n + 1 };
        }
        if (frame && bus.rxq.length < 256) bus.rxq.push(frame);
        if (warning) this.warnOnce('W_MCU_BUS', warning[0], warning[1], t);
      }
    }
  }
  deliver(t: number) {
    for (let threadIndex = 0; threadIndex < this.th.length; threadIndex++) {
      const thread = this.th[threadIndex], state = thread.st, trigger = this.prog.threads[threadIndex].trig;
      if (state.k === 'rx') {
        const frame = this.buses[state.b].rxq.shift();
        if (frame) { this.vars[state.v] = frame.data[0] ?? 0; this.buses[state.b].byte = frame.data; thread.st = { k: 'ready' }; thread.tb = t; }
      } else if (state.k === 'idle' && trigger.k === 'gets') {
        const frame = this.buses[trigger.bus].rxq.shift();
        if (frame) { this.buses[trigger.bus].id = frame.id; this.buses[trigger.bus].byte = frame.data; thread.st = { k: 'ready' }; thread.pc = 0; thread.tb = t; }
      }
    }
  }
  // -------------------------------------------------------------- interpreter
  runThread(threadIndex: number, context: Ctx, t: number) {
    const program = this.prog, code = program.threads[threadIndex].code, thread = this.th[threadIndex];
    let steps = 0;
    for (;;) {
      steps++;
      if (steps > STEP_BUDGET) { this.scriptErr(threadIndex, thread.pc, 'the program ran 200 000 steps without letting time pass. Put a wait in the loop', t); thread.st = { k: 'dead' }; return; }
      const pc = thread.pc, instruction = code[pc];
      if (!instruction) { thread.st = { k: 'idle' }; return; }
      if (this.dbg && this.dbgCheck(threadIndex, pc, steps === 1, t)) return;
      thread.pc = pc + 1;
      switch (instruction.k) {
        case 'set': this.writePin(instruction.pin, this.eval(instruction.e, context, t), t, threadIndex, pc); break;
        case 'level': this.writePin(instruction.pin, instruction.op === 0 ? 0 : instruction.op === 1 ? 1 : this.pins[instruction.pin].val === 0 ? 1 : 0, t, threadIndex, pc); break;
        case 'var': this.vars[instruction.v] = this.eval(instruction.e, context, t); break;
        case 'wait': {
          const duration = this.eval(instruction.e, context, t);
          if (duration > 0 && isFinite(duration)) {
            const untilTime = thread.tb + duration;
            if (untilTime > t) { thread.st = { k: 'sleep', u: untilTime }; thread.spin = 0; return; }
            thread.tb = untilTime;
          }
          break;
        }
        case 'jmp': thread.pc = instruction.to; break;
        case 'jz': if (this.eval(instruction.e, context, t) === 0) thread.pc = instruction.to; break;
        case 'repInit': { const repeatCount = this.eval(instruction.e, context, t); thread.slots[instruction.s] = isFinite(repeatCount) ? Math.max(rround(repeatCount), 0) : 0; break; }
        case 'repTest': if (thread.slots[instruction.s] <= 0) thread.pc = instruction.to; else thread.slots[instruction.s] -= 1; break;
        case 'back':
          thread.pc = instruction.to;
          thread.spin++;
          if (thread.spin > SPIN) { thread.spin = 0; const untilTime = thread.tb + this.tick; thread.st = { k: 'sleep', u: untilTime > t ? untilTime : t + this.tick }; return; }
          break;
        case 'loopBack':
          thread.pc = instruction.to;
          if (reached(thread.passT, thread.tb)) {
            let untilTime = thread.tb + this.tick;
            if (!(untilTime > t)) untilTime = t + this.tick;
            thread.passT = untilTime; thread.st = { k: 'sleep', u: untilTime }; thread.spin = 0;
            return;
          }
          thread.passT = thread.tb;
          break;
        case 'print': {
          let text = '';
          for (const item of instruction.items) {
            if (text) text += ' ';
            text += item.k === 'expr' ? fmtNum(this.eval(item.e, context, t)) : item.s;
          }
          if (this.pend && t > this.pendT + 1e-12) { const pendingText = this.pend; this.pend = ''; if (this.logs.length < 2000) this.logs.push({ t: this.pendT, text: pendingText }); }
          if (instruction.nonl) { this.pend += text; this.pendT = t; break; }
          const lineText = this.pend ? this.pend + text : text;
          this.pend = '';
          if (this.logs.length < 2000) this.logs.push({ t, text: lineText });
          else if (!this.logDrop) { this.logDrop = true; this.logs.push({ t, text: 'printing faster than the Console shows. Some lines were dropped' }); }
          break;
        }
        case 'send': {
          const busIndex = instruction.bus, lineNo = program.threads[threadIndex].lines[pc], kind = this.buses[busIndex].kind;
          let actions: [number, Act][], transferKind: XKind;
          if (kind === 'uart') { actions = this.uartActs(busIndex, this.itemBytes(instruction.items, context, t)); transferKind = 'plain'; }
          else if (kind === 'spi') { actions = this.spiActs(busIndex, this.itemBytes(instruction.items, context, t)); transferKind = 'spi'; }
          else if (kind === 'i2c') {
            const firstItem = instruction.items[0];
            const address = Number(toI64(firstItem.k === 'expr' ? this.eval(firstItem.e, context, t) : 0));
            if (!(address >= 0 && address <= 127)) { this.scriptErr(threadIndex, pc, `I2C address ${address} is not 7-bit (0 to 0x7F). Write the 7-bit address, e.g. 0x3C, not 0x78`, t); thread.st = { k: 'dead' }; return; }
            actions = this.i2cActs(busIndex, address, this.itemBytes(instruction.items.slice(1), context, t), 0); transferKind = 'i2cw';
          } else {
            const firstItem = instruction.items[0];
            const frameId = Number(toI64(firstItem.k === 'expr' ? this.eval(firstItem.e, context, t) : 0));
            const bytes = this.itemBytes(instruction.items.slice(1), context, t);
            if (!(frameId >= 0 && frameId <= 0x7ff) || bytes.length > 8) { this.scriptErr(threadIndex, pc, bytes.length > 8 ? `a CAN frame carries at most 8 data bytes, this one has ${bytes.length}` : `CAN id ${frameId} is not an 11-bit id (0 to 0x7FF)`, t); thread.st = { k: 'dead' }; return; }
            actions = this.canActs(busIndex, frameId, bytes); transferKind = 'can';
          }
          this.queue(busIndex, { th: threadIndex, t0: t, acts: actions, k: 0, samples: [], ok: true, kind: transferKind, into: instruction.into, line: lineNo }, t);
          thread.st = { k: 'bus' };
          this.busStep(context, t);
          if (thread.st.k === 'bus') return;
          break;
        }
        case 'read': {
          const busIndex = instruction.bus, lineNo = program.threads[threadIndex].lines[pc], bus = this.buses[busIndex];
          if (bus.kind === 'uart') {
            const frame = bus.rxq.shift();
            if (frame) { this.vars[instruction.v] = frame.data[0] ?? 0; bus.byte = frame.data; }
            else { thread.st = { k: 'rx', b: busIndex, v: instruction.v }; return; }
          } else {
            const count = rround(instruction.n ? this.eval(instruction.n, context, t) : 1);
            if (!(count >= 1 && count <= 32)) { this.scriptErr(threadIndex, pc, `read takes 1 to 32 bytes, not ${fmtNum(count)}`, t); thread.st = { k: 'dead' }; return; }
            let actions: [number, Act][], transferKind: XKind;
            if (bus.kind === 'i2c') {
              const address = Number(toI64(instruction.addr ? this.eval(instruction.addr, context, t) : 0));
              if (!(address >= 0 && address <= 127)) { this.scriptErr(threadIndex, pc, `I2C address ${address} is not 7-bit (0 to 0x7F)`, t); thread.st = { k: 'dead' }; return; }
              actions = this.i2cActs(busIndex, address, [], count); transferKind = 'i2cr';
            } else { actions = this.spiActs(busIndex, new Array(count).fill(0)); transferKind = 'spi'; }
            this.queue(busIndex, { th: threadIndex, t0: t, acts: actions, k: 0, samples: [], ok: true, kind: transferKind, into: instruction.v, line: lineNo }, t);
            thread.st = { k: 'bus' };
            this.busStep(context, t);
            if (thread.st.k === 'bus') return;
          }
          break;
        }
        case 'end': thread.st = { k: 'idle' }; thread.pc = 0; return;
      }
    }
  }
  runReady(context: Ctx, t: number) {
    const threadCount = this.th.length;
    for (let round = 0; round < 64; round++) {
      let anyReady = false;
      // every / when blocks first (like interrupts), then the main program
      for (let slot = 0; slot < threadCount; slot++) {
        const threadIndex = slot + 1 < threadCount ? slot + 1 : 0;
        if (this.th[threadIndex].st.k === 'ready' && !this.failed) { anyReady = true; this.runThread(threadIndex, context, t); if (this.dbg && this.isHalted()) return; }
      }
      this.busStep(context, t);
      this.deliver(t);
      if (!anyReady) break;
    }
  }
  checks(context: Ctx, t: number) {
    const vdd = this.b.vddV(context);
    for (let pinIndex = 0; pinIndex < this.pins.length; pinIndex++) {
      const pin = this.pins[pinIndex], voltage = this.v(context, pinIndex);
      if (pin.floatChk && !pin.warned) {
        const isMid = voltage > VIL * vdd && voltage < VIH * vdd;
        if (!isMid) pin.midSince = NaN;
        else if (isNaN(pin.midSince)) pin.midSince = t;
        else if (t - pin.midSince >= 1e-3) {
          pin.warned = true;
          const pinName = pin.name;
          const hint = pin.kind.k === 'in' ? `write pin ${pinName} in pullup (or pulldown), or add a 10 kΩ resistor to VDD or GND` : `connect ${pinName} to the other side's TX (a UART line idles high)`;
          this.diags.push({ code: 'W_MCU_PIN', message: `${this.id} pin ${pinName} floats: it sits at ${eng(voltage, 'V')}, between the logic levels ${eng(VIL * vdd, 'V')} and ${eng(VIH * vdd, 'V')}, so it reads random values.`, fix: `Give ${pinName} a defined level: ${hint}.`, severity: 'warning', time: t });
        }
      }
      if (pin.drv !== 'none' && !pin.edge.moving(t) && !pin.warned) {
        const [conductance, level] = this.driveGw(pinIndex, t);
        if (conductance > 0) {
          const pinCurrent = driveCurrents(context, this.n[pin.k], this.n[this.b.vdd!], this.n[this.b.gnd!], conductance, level)[0];
          const isOver = Math.abs(pinCurrent) > this.imax;
          if (!isOver) pin.ocSince = NaN; else if (isNaN(pin.ocSince)) pin.ocSince = t;
          if (isOver && t - pin.ocSince >= 10e-6) {
            pin.warned = true;
            const pinName = pin.name, isHigh = level > 0.5, isShort = (isHigh && voltage < VIL * vdd) || (!isHigh && voltage > VIH * vdd);
            const message = isShort
              ? `${this.id} pin ${pinName} drives ${isHigh ? 'high' : 'low'} but sits at ${eng(voltage, 'V')} (${eng(Math.abs(pinCurrent), 'A')} through the pin): it is shorted to ${isHigh ? 'ground' : 'a supply'} or fights another output.`
              : `${this.id} pin ${pinName} ${pinCurrent < 0 ? 'sources' : 'sinks'} ${eng(Math.abs(pinCurrent), 'A')} (an MCU pin is rated about ${eng(this.imax, 'A')}).`;
            this.diags.push({ code: 'W_MCU_PIN', message, fix: `Add a series resistor on ${pinName} (e.g. 330 Ω for an LED) or drive the load through a transistor. Never tie two outputs together.`, severity: 'warning', time: t });
          }
        }
      }
    }
  }
  driveGw(pinIndex: number, t: number): [number, number] {
    if (!this.run) return [0, 0];
    const pin = this.pins[pinIndex], level = pin.edge.value(t);
    if (pin.drv === 'push') return [1 / this.rout, level];
    if (pin.drv === 'od') return [Math.max((1 - level) / this.rout, 0), 0];
    if (pin.drv === 'dac') return [1 / this.rdac, level];
    return [0, 0];
  }
  schmitt(context: Ctx, pinIndex: number) { const vdd = this.b.vddV(context), voltage = this.v(context, pinIndex); return this.pins[pinIndex].lv ? voltage >= VIL * vdd : voltage > VIH * vdd; }
  dcCheck(context: Ctx) {
    const vdd = this.b.vddV(context);
    for (const bus of this.buses) {
      if (bus.kind !== 'spi') continue;
      const pinIndex = bus.pins[3], voltage = this.v(context, pinIndex);
      if (voltage > VIL * vdd && voltage < VIH * vdd) {
        const pinName = this.pins[pinIndex].name;
        this.diags.push({ code: 'W_MCU_BUS', message: `${this.id} bus ${bus.name}: chip select ${pinName} floats (${eng(voltage, 'V')}) while the MCU is in reset: the SPI target may be selected at power-up.`, fix: `Add a 10 kΩ pull-up from ${pinName} to VDD so the target stays deselected until the program runs.`, severity: 'warning', time: 0 });
      }
    }
  }
  // -------------------------------------------------------------- the device
  stampA(context: Ctx) {
    if (!this.ok()) return;
    if (this.alt) { this.alt.stampA(context); return; }
    this.b.stampLin(context);
    if (!this.run) return;
    const vdd = this.n[this.b.vdd!], gnd = this.n[this.b.gnd!];
    for (let pinIndex = 0; pinIndex < this.pins.length; pinIndex++) { const [conductance, level] = this.driveGw(pinIndex, context.t); if (conductance > 0) stDrive(context, this.n[this.pins[pinIndex].k], vdd, gnd, conductance, level); }
  }
  stampZ(context: Ctx) { if (this.alt && this.ok()) this.alt.stampZ(context); }
  limitLoad(context: Ctx, _pred: boolean) { return this.ok() ? (this.alt ? this.alt.limit(context) : this.b.limit(context)) : false; }
  stampNL(context: Ctx) { if (this.ok()) { if (this.alt) this.alt.stampNL(context); else this.b.stampNL(context, this.idd); } }
  converged(context: Ctx) { return this.ok() ? (this.alt ? this.alt.converged(context) : this.b.converged(context)) : true; }
  maxStep() { return this.alt && this.ok() ? this.alt.maxStep() : Infinity; }
  save() { return this.alt && this.ok() ? this.alt.save() : null; }
  restore(state: any) { if (this.alt && this.ok()) this.alt.restore(state); }
  snap() { return this.alt && this.ok() ? this.alt.snap() : null; }
  unsnap(state: any) { if (this.alt && this.ok() && state) this.alt.unsnap(state); }
  event(context: Ctx) {
    if (this.alt) return this.ok() && this.alt.event(context);
    if (context.dc || !this.ok()) return false;
    const isUp = this.b.vddV(context) > this.vbor;
    if (isUp !== this.run) return true;
    return this.run && this.pins.some((pin, pinIndex) => pin.track && this.schmitt(context, pinIndex) !== pin.lv);
  }
  accept(context: Ctx) {
    if (!this.ok()) return;
    if (this.alt) {
      this.t = context.t;
      if (this.alt.accept(context, this.pinI)) this.changed = true;
      const fatalError = this.alt.fatal();
      if (fatalError && !this.fatal) this.fatal = fatalError;
      this.altRo = this.alt.ctrl ? null : this.alt.gpio.readouts(context);
      return;
    }
    this.acceptState(context);
    // mcu_run.rs pin_currents at the accepted point
    const currents = this.pinI;
    currents.fill(0);
    this.b.pinCurrents(context, this.idd, currents);
    const vddIndex = this.b.vdd!, gndIndex = this.b.gnd!;
    for (let pinIndex = 0; pinIndex < this.pins.length; pinIndex++) {
      const [conductance, level] = this.driveGw(pinIndex, this.t);
      if (conductance > 0) { const [pinCurrent, highCurrent, lowCurrent] = driveCurrents(context, this.n[this.pins[pinIndex].k], this.n[vddIndex], this.n[gndIndex], conductance, level); currents[this.pins[pinIndex].k] += pinCurrent; currents[vddIndex] += highCurrent; currents[gndIndex] += lowCurrent; }
    }
    this.lastIdd = this.b.isup(context, this.idd); this.lastVdd = this.b.vddV(context);
  }
  acceptState(context: Ctx) {
    const now = context.t;
    this.t = now;
    if (context.dc) { if (!this.dcChecked) { this.dcChecked = true; this.dcCheck(context); } return; }
    if (this.dbg) this.dbgRelease();
    const isUp = this.b.vddV(context) > this.vbor;
    if (!isUp) { const wasRunning = this.run; this.run = false; if (wasRunning) this.changed = true; return; }
    let hasChanged = false;
    if (!this.run) {
      this.run = true;
      hasChanged = true;
      this.start(Math.min(context.tp ?? now, now));
      for (let pinIndex = 0; pinIndex < this.pins.length; pinIndex++) this.pins[pinIndex].lv = this.schmitt(context, pinIndex);
      for (let busIndex = 0; busIndex < this.buses.length; busIndex++) if (this.buses[busIndex].kind === 'can') this.buses[busIndex].idleSince = this.pins[this.rxPin(busIndex)].lv ? now : Infinity;
    }
    if (this.failed) { if (hasChanged) this.changed = true; return; }
    const program = this.prog;
    for (let pinIndex = 0; pinIndex < this.pins.length; pinIndex++) {
      const pin = this.pins[pinIndex];
      if (!pin.track) continue;
      const level = this.schmitt(context, pinIndex);
      if (level === pin.lv) continue;
      pin.lv = level;
      if (pin.kind.k === 'bus' && pin.kind.line === 1) {
        const busKind = this.buses[pin.kind.bus].kind;
        if (!level && (busKind === 'uart' || busKind === 'can')) this.rxEdge(pin.kind.bus, now);
        if (busKind === 'can') this.buses[pin.kind.bus].idleSince = level ? now : Infinity;
      }
      program.threads.forEach((threadDef, threadIndex) => {
        const trigger = threadDef.trig;
        const isHit = (trigger.k === 'rise' && trigger.pin === pinIndex && level) || (trigger.k === 'fall' && trigger.pin === pinIndex && !level) || (trigger.k === 'change' && trigger.pin === pinIndex);
        if (isHit && this.th[threadIndex].st.k === 'idle') { this.th[threadIndex].st = { k: 'ready' }; this.th[threadIndex].pc = 0; this.th[threadIndex].tb = now; }
      });
    }
    // a line only a bus peripheral reads (SPI MISO) follows the pin on every accepted step
    for (let pinIndex = 0; pinIndex < this.pins.length; pinIndex++) { const pin = this.pins[pinIndex]; if (!pin.track && pin.drv === 'none' && pin.kind.k !== 'analog') pin.lv = this.schmitt(context, pinIndex); }
    const previousTargets = this.pins.map(pin => pin.edge.target);
    this.rxStep(now);
    this.pwmTick(now);
    this.busStep(context, now);
    for (let threadIndex = 0; threadIndex < this.th.length; threadIndex++) {
      const thread = this.th[threadIndex];
      if (thread.st.k === 'sleep' && reached(now, thread.st.u)) { thread.tb = thread.st.u; thread.st = { k: 'ready' }; }
      const trigger = program.threads[threadIndex].trig;
      if (trigger.k === 'every' && reached(now, thread.next)) {
        const dueTime = thread.next, periods = Math.max(Math.floor((now - dueTime) / trigger.per + 1e-9), 0) + 1;
        thread.next = dueTime + periods * trigger.per;
        if (thread.st.k === 'idle') { thread.st = { k: 'ready' }; thread.pc = 0; thread.tb = dueTime; }
      }
    }
    this.deliver(now);
    this.runReady(context, now);
    this.pwmTick(now);
    this.checks(context, now);
    if (hasChanged || this.pins.some((pin, pinIndex) => pin.edge.target !== previousTargets[pinIndex])) this.changed = true;
  }
  nextBreakpoint(t: number) {
    if (this.alt) return this.ok() ? this.alt.nextBreakpoint(t) : Infinity;
    if (!this.ok() || !this.run) return Infinity;
    let nextTime = Infinity;
    const consider = (candidate: number) => { if (candidate > t && candidate < nextTime && !reached(t, candidate)) nextTime = candidate; };
    for (const thread of this.th) { if (thread.st.k === 'sleep') consider(thread.st.u); consider(thread.next); }
    for (const pin of this.pins) {
      consider(pin.edge.nextBreakpoint(t));
      const pwmState = pin.pwm;
      if (pwmState) {
        const period = 1 / pwmState.freq;
        if (pwmState.pend !== null || (pwmState.duty > 0 && pwmState.duty < 1)) {
          const periodIndex = Math.max(Math.floor((t - pwmState.start) / period + 1e-9), 0), periodStart = pwmState.start + periodIndex * period;
          consider(periodStart + pwmState.duty * period); consider(periodStart + period); consider(periodStart + period + pwmState.duty * period);
          if (pwmState.dead > 0) { consider(periodStart + pwmState.dead); consider(periodStart + pwmState.duty * period + pwmState.dead); consider(periodStart + period + pwmState.dead); consider(periodStart + period + pwmState.duty * period + pwmState.dead); }
        }
      }
    }
    this.buses.forEach((bus, busIndex) => {
      if (bus.xf) { if (bus.kind === 'can' && bus.xf.k === 0) consider(this.canStart(busIndex)); else { const stepEntry = bus.xf.acts[bus.xf.k]; if (stepEntry) consider(bus.xf.t0 + stepEntry[0]); } }
      consider(this.rxNext(busIndex));
      if (bus.ackDrive) { consider(bus.ackDrive[0]); consider(bus.ackDrive[1]); }
    });
    return nextTime;
  }
  extra() {
    if (!this.ok()) return null;
    if (this.alt) return this.alt.ctrl ? this.alt.ctrl.extra() : this.altRo;
    const extraValues: Record<string, number> = { idd: this.lastIdd, vdd: this.lastVdd, run: this.run ? 1 : 0 };
    for (const pin of this.pins) if (pin.pwm) extraValues[pin.dutyKey] = this.run ? pin.pwm.duty : 0;
    return extraValues;
  }
  /** the readouts idd and vdd at the last accepted point */
  lastIdd = 0; lastVdd = 0;
  dcAccept(context: Ctx) { this.accept(context); }
  // -------------------------------------------------------------- the program debugger (mcu_debug.rs)
  /** null while no breakpoint, pause or step is set */
  dbg: Dbg | null = null;
  isHalted() { return !!this.dbg?.halted; }
  /** Before thread k runs the instruction at pc (`first`: the first one of this run): stop there? A stop keeps the
   *  program counter and the thread ready. */
  dbgCheck(threadIndex: number, pc: number, isFirst: boolean, t: number): boolean {
    const debuggerState = this.dbg!, threadDef = this.prog.threads[threadIndex];
    const lineNo = threadDef.lines[pc] ?? 1, previousPc = debuggerState.last[threadIndex];
    debuggerState.last[threadIndex] = pc;
    if (debuggerState.skip && debuggerState.skip[0] === threadIndex && debuggerState.skip[1] === pc) { debuggerState.skip = null; return false; }
    const isStatement = !isControl(threadDef.code[pc]) && (isFirst || previousPc === null || previousPc + 1 !== pc || threadDef.lines[previousPc] !== lineNo);
    if (!isStatement) return false;
    const atBreakpoint = debuggerState.bps.includes(lineNo);
    if (atBreakpoint || debuggerState.mode === 'next') {
      debuggerState.halted = { th: threadIndex, pc, line: lineNo, t, bp: atBreakpoint };
      debuggerState.mode = 'run';
      // on resume this thread runs from pc again: it is not a new statement then
      debuggerState.last[threadIndex] = null;
      return true;
    }
    return false;
  }
  /** accept while halted (the engine stepped without resuming first): carry on from the stop */
  dbgRelease() { const debuggerState = this.dbg; if (debuggerState?.halted) { debuggerState.skip = [debuggerState.halted.th, debuggerState.halted.pc]; debuggerState.halted = null; } }
  /** the rest of the halted instant (other ready threads, bus and receive work); true when a pin changed */
  dbgResume(context: Ctx): boolean {
    const debuggerState = this.dbg, halted = debuggerState?.halted;
    if (!debuggerState || !halted) return false;
    debuggerState.halted = null;
    debuggerState.skip = [halted.th, halted.pc];
    const t = this.t, previousTargets = this.pins.map(pin => pin.edge.target);
    this.runReady(context, t);
    if (!this.isHalted()) { this.pwmTick(t); this.checks(context, t); }
    return this.pins.some((pin, pinIndex) => pin.edge.target !== previousTargets[pinIndex]);
  }
  threadName(threadIndex: number): string {
    const program = this.prog, trigger = program.threads[threadIndex].trig;
    switch (trigger.k) {
      case 'main': return 'main';
      case 'every': return `every ${eng(trigger.per, 's')}`;
      case 'rise': return `when ${program.pins[trigger.pin].name} rises`;
      case 'fall': return `when ${program.pins[trigger.pin].name} falls`;
      case 'change': return `when ${program.pins[trigger.pin].name} changes`;
      default: return `when ${program.buses[trigger.bus].name} gets`;
    }
  }
  pinKindWord(pinIndex: number): string {
    const kind = this.pins[pinIndex].kind;
    switch (kind.k) {
      case 'out': return kind.od ? 'open drain' : 'out';
      case 'in': return kind.pull === 1 ? 'in, pull-up' : kind.pull === -1 ? 'in, pull-down' : 'in';
      case 'analog': return `analog ${kind.bits} bit`;
      case 'dac': return `dac ${kind.bits} bit`;
      case 'pwm': return `pwm ${eng(kind.freq, 'Hz')}`;
      case 'comp': return 'complement';
      default: {
        const bus = this.prog.buses[kind.bus];
        const lineNames = bus.kind === 'uart' || bus.kind === 'can' ? ['TX', 'RX'] : bus.kind === 'i2c' ? ['SDA', 'SCL'] : ['SCK', 'MOSI', 'MISO', 'CS'];
        return `${bus.name} ${bus.kind} ${lineNames[kind.line] ?? 'line'}`;
      }
    }
  }
  /** the debugger state the Code tab shows (engine/mcuDebugTypes.ts DbgState) */
  dbgState(context: Ctx): DbgState {
    const program = this.prog, debuggerState = this.dbg, halted = debuggerState?.halted ?? null;
    const lines = [...new Set(program.threads.flatMap(threadDef => threadDef.code.flatMap((instruction, pc) => (isControl(instruction) ? [] : [threadDef.lines[pc]]))))].sort((left, right) => left - right);
    const pins = this.pins.map((pin, pinIndex) => {
      const readout: DbgPin = { name: pin.name, kind: this.pinKindWord(pinIndex), volts: this.v(context, pinIndex), level: pin.lv, value: pin.val };
      const kind = pin.kind;
      if (kind.k === 'analog') { const [volts, count] = this.adc(context, pinIndex); readout.value = volts; readout.code = count; }
      else if (kind.k === 'pwm') { readout.duty = pin.pwm ? pin.pwm.duty : 0; if (pin.pwm && pin.pwm.pend !== null) readout.next = pin.pwm.pend; }
      else if (kind.k === 'in' || kind.k === 'bus') readout.value = pin.lv ? 1 : 0;
      else if (kind.k === 'out' && kind.od) readout.read = pin.lv ? 1 : 0;
      return readout;
    });
    const buses: DbgBus[] = this.buses.map(bus => {
      const readout: DbgBus = { name: bus.name, kind: bus.kind, rate: bus.rate, busy: bus.xf !== null, queued: bus.queue.length, bytes: bus.byte.slice(), rx: bus.rxq.length };
      if (bus.kind === 'i2c') readout.ack = bus.ack; else if (bus.kind === 'can') readout.id = bus.id;
      return readout;
    });
    const threads: DbgThread[] = this.th.map((thread, threadIndex) => {
      const isMain = program.threads[threadIndex].trig.k === 'main';
      const [stateText, untilTime] = thread.st.k === 'idle' ? [isMain ? 'done' : 'waiting', null] : thread.st.k === 'ready' ? ['ready', null] : thread.st.k === 'sleep' ? ['in wait', thread.st.u]
        : thread.st.k === 'bus' ? ['on the bus', null] : thread.st.k === 'rx' ? ['reading', null] : ['stopped', null];
      const lineNo = thread.st.k === 'idle' ? null : program.threads[threadIndex].lines[thread.pc] ?? null;
      return { name: this.threadName(threadIndex), state: halted && halted.th === threadIndex ? 'paused' : stateText as string, line: lineNo, until: untilTime as number | null };
    });
    return {
      armed: !!debuggerState && dbgNeeded(debuggerState), halted: !!halted, line: halted ? halted.line : null, thread: halted ? this.threadName(halted.th) : null,
      why: halted ? (halted.bp ? 'breakpoint' : debuggerState!.asked === 'pause' ? 'pause' : 'step') : null, t: halted ? halted.t : this.t,
      running: this.run, failed: this.failed, bps: debuggerState ? debuggerState.bps.slice() : [], lines, vars: program.vars.map((name, index) => [name, this.vars[index]] as [string, number]),
      pins, vdd: this.b.vddV(context), buses, threads,
    };
  }
  /** Device::debug: a debugger command and the state after it; null for an mcu without a program in the MCU language */
  debug(cmd: DbgCmd, context: Ctx): [DbgState, boolean] | null {
    if (this.alt || !this.ok() || !this.prog) return null;
    const threadCount = this.th.length;
    let hasChanged = false;
    const ensureDebugger = () => (this.dbg ??= { bps: [], mode: 'run', halted: null, skip: null, last: new Array(threadCount).fill(null), asked: 'run' });
    switch (cmd?.op) {
      case 'bp': {
        const lineList = Array.isArray((cmd as { lines?: unknown }).lines) ? (cmd as { lines: unknown[] }).lines : [];
        ensureDebugger().bps = [...new Set(lineList.filter((value): value is number => typeof value === 'number' && value >= 1).map(value => Math.trunc(value)))].sort((left, right) => left - right);
        break;
      }
      case 'pause': case 'step': {
        const debuggerState = ensureDebugger();
        debuggerState.mode = 'next'; debuggerState.asked = cmd.op;
        if (debuggerState.halted) hasChanged = this.dbgResume(context);
        break;
      }
      case 'cont': if (this.dbg) this.dbg.mode = 'run'; hasChanged = this.dbgResume(context); break;
      case 'off': if (this.dbg) { this.dbg.mode = 'run'; this.dbg.bps = []; } hasChanged = this.dbgResume(context); break;
    }
    // nothing left to watch for: the interpreter runs without the debugger
    if (this.dbg && !dbgNeeded(this.dbg)) this.dbg = null;
    return [this.dbgState(context), hasChanged];
  }
  /** mcu_run.rs digital: every pin but the analog and DAC ones, its driven level (an open drain released and the inputs:
   *  the level the chip reads); without a program in the MCU language the ctrl block's or the GPIO block's */
  digital(out: [string, number, number][]) {
    if (!this.ok()) return;
    if (this.alt) { if (this.alt.ctrl) this.alt.ctrl.digital(out); else this.alt.gpio.digital(out); return; }
    for (const pin of this.pins) {
      if (pin.kind.k === 'analog' || pin.kind.k === 'dac') continue;
      const level = pin.drv === 'push' && this.run ? pin.edge.target > 0.5 : pin.drv === 'od' && this.run && pin.edge.target < 0.5 ? false : pin.lv;
      out.push([pin.name, 1, level ? 1 : 0]);
    }
  }
  takeDiags() { if (this.alt?.ctrl) return this.alt.ctrl.takeDiags(); const diagnostics = this.diags; this.diags = []; return diagnostics; }
  takeLog() { if (this.alt?.ctrl) return this.alt.ctrl.takeLog(); const logs = this.logs; this.logs = []; return logs; }
}
/** f64::min / max: NaN is ignored */
const rmin = (left: number, right: number) => (isNaN(left) ? right : isNaN(right) ? left : Math.min(left, right));
const rmax = (left: number, right: number) => (isNaN(left) ? right : isNaN(right) ? left : Math.max(left, right));

export const DEVICES: Record<string, DevCtor> = { mcu: McuRun };
export const DISCRETE: string[] = ['mcu'];
/** models_b.rs dc_info (ic placeholder_dc): every pin has its 1 GOhm leak to ground */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'mcu') return null;
  return [[...part.pins.map((_, pinIndex) => pinIndex), -1]];
}
