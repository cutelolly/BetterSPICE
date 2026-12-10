// The mcu without a program in the MCU language, ported from crates/bs-engine/src/devices/ext/models_b.rs (Gpio) and
// mcu.rs (Mcu): with no program, or a program and no pinmap, the part is the GPIO block, a powered chip whose pins follow
// `gpio` (inputs with Schmitt levels and pulls, push-pull and open-drain outputs, PWM), with brown-out at vbor and a reset
// pin (NRST / RESET, 40 k pull-up); a Rhai program on a `pinmap` ({"PA0": "ain0", "PB1": "out0"}) runs on the ctrl block
// (devices.ts Ctrl) with the mapped pins as its channels and the GPIO block on the rest, the supply, clamps and leaks on
// every pin. McuRun (mcu.ts) hands such a part to McuAlt.
import type { BscPart } from '../../types';
import { Edge, type Ctx } from '../devices';
import { CtrlRs } from './ctrl';
import { Base, isSupply, isGround, base as pinBase } from './mcu-pins';
import { stDrive, driveCurrents } from './ws2812';

type Diag = { code: string; message: string; fix: string; severity?: 'error' | 'warning' };
const pnum = (params: Record<string, any>, key: string, defaultValue: number) => { const rawValue = params[key]; return rawValue === undefined || rawValue === null || rawValue === '' || !isFinite(Number(rawValue)) ? defaultValue : Number(rawValue); };
/** Part::has: the key is there, not null and not an empty text */
const has = (params: Record<string, any>, key: string) => params[key] !== undefined && params[key] !== null && !(typeof params[key] === 'string' && !params[key].trim());
/** str::parse::<f64> (a decimal number, inf, infinity or NaN; no hex, no empty text) */
function parseF(text: string | undefined): number | null {
  if (text === undefined || !/^[+-]?(?:\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?|inf|infinity|nan)$/i.test(text)) return null;
  const lowerText = text.toLowerCase().replace(/^\+/, '');
  if (lowerText === 'inf' || lowerText === 'infinity') return Infinity;
  if (lowerText === '-inf' || lowerText === '-infinity') return -Infinity;
  if (lowerText === 'nan' || lowerText === '-nan') return NaN;
  return Number(text);
}
/** serde_json's map order (a BTreeMap without preserve_order): the keys sorted bytewise */
const sortedKeys = (record: Record<string, unknown>) => Object.keys(record).sort((keyA, keyB) => (keyA < keyB ? -1 : keyA > keyB ? 1 : 0));
/** serde_json Value::to_string of a value that is not a string (the gpio object's numbers, true, null) */
const jsonText = (value: unknown) => (value === undefined ? 'null' : JSON.stringify(value));
const isReset = (pinName: string) => ['NRST', 'RESET', 'NRESET', 'RST', 'RST_N'].includes(pinBase(pinName));

export type Mode = { k: 'in'; pull: number } | { k: 'out'; v: boolean } | { k: 'od'; v: boolean } | { k: 'pwm'; f: number; d: number };
/** models_b.rs parse_mode */
export function parseMode(text: string): Mode | null {
  const tokens = text.trim().toLowerCase().split(/[: ,/@]/).filter(token => token.length > 0);
  const headToken = tokens[0];
  switch (headToken) {
    case 'in': case 'input': case 'hiz': case 'analog': case 'ain': return { k: 'in', pull: 0 };
    case 'in_pu': case 'pu': case 'pullup': case 'input_pullup': return { k: 'in', pull: 1 };
    case 'in_pd': case 'pd': case 'pulldown': case 'input_pulldown': return { k: 'in', pull: -1 };
    case 'out0': case 'low': case '0': return { k: 'out', v: false };
    case 'out1': case 'high': case '1': return { k: 'out', v: true };
    case 'out': return { k: 'out', v: tokens[1] === '1' || tokens[1] === 'high' };
    case 'od': case 'od0': return { k: 'od', v: false };
    case 'od1': return { k: 'od', v: true };
    case 'pwm': {
      const frequency = parseF(tokens[1]) ?? 1e3, duty = parseF(tokens[2]) ?? 0.5;
      if (!(Number.isFinite(frequency) && frequency > 0 && Number.isFinite(duty))) return null;
      return { k: 'pwm', f: frequency, d: Math.min(Math.max(duty, 0), 1) };
    }
    default: return null;
  }
}
/** models_b.rs parse_gpio: (pin index, mode) from `gpio`, an object {"PB0": "out1", "PB1": "pwm 1000 0.25"} or a text
 *  "PB0=out1 PB1=pwm:1000:0.25 PA0:in_pu" */
export function parseGpio(part: BscPart, pinNames: string[]): [number, Mode][] | Diag {
  const gpioSpec = part.p?.gpio;
  const items: [string, string][] = [];
  if (gpioSpec !== undefined && gpioSpec !== null && typeof gpioSpec === 'object' && !Array.isArray(gpioSpec)) {
    for (const pinName of sortedKeys(gpioSpec)) { const modeValue = (gpioSpec as Record<string, unknown>)[pinName]; items.push([pinName, typeof modeValue === 'string' ? modeValue : jsonText(modeValue)]); }
  } else if (gpioSpec !== undefined) {
    for (const token of (typeof gpioSpec === 'string' ? gpioSpec : '').split(/\s+/).filter(Boolean)) {
      const equalIndex = token.indexOf('='), colonIndex = token.indexOf(':');
      items.push(equalIndex >= 0 ? [token.slice(0, equalIndex), token.slice(equalIndex + 1)] : colonIndex >= 0 ? [token.slice(0, colonIndex), token.slice(colonIndex + 1)] : [token, '']);
    }
  }
  const result: [number, Mode][] = [];
  const err = (message: string, fix: string): Diag => ({ code: 'E_PARAM', message, fix });
  for (const [pinName, modeText] of items) {
    const pinIndex = pinNames.findIndex(name => name.toLowerCase() === pinName.toLowerCase());
    if (pinIndex < 0) return err(`${part.id} (mcu) gpio names pin ${pinName}, which the part does not have.`, `Use pin names of ${part.id} (e.g. ${pinNames.slice(0, 4).join(', ')}).`);
    if (isSupply(pinNames[pinIndex]) || isGround(pinNames[pinIndex])) return err(`${part.id} (mcu) gpio sets a mode on the supply pin ${pinName}.`, `Give modes to I/O pins of ${part.id} only.`);
    const mode = parseMode(modeText);
    if (!mode) return err(`${part.id} (mcu) gpio mode "${modeText}" for ${pinName} is not one of in, in_pu, in_pd, out0, out1, od0, od1, pwm:<Hz>:<duty>.`, `Set ${pinName} of ${part.id} to a mode like "out1" or "pwm:1000:0.5".`);
    result.push([pinIndex, mode]);
  }
  return result;
}

interface Io { pin: number; mode: Mode; edge: Edge; lv: boolean }

/** models_b.rs Gpio: the GPIO block of an mcu part; `skip` = the pins someone else drives (the ctrl program). Every pin
 *  but the supplies and grounds gets the Base clamps and leak; the outputs are released while the chip is unpowered
 *  (VDD at or below vbor) or held in reset (the reset pin at or below VDD / 2). */
export class Gpio {
  b: Base;
  io: Io[] = [];
  rst: number | null = null;
  idd: number; rout: number; vbor: number;
  run = true; tAcc = 0;
  pwmDuty: [string, number][] = [];
  constructor(part: BscPart, public nets: number[], public names: string[], modes: [number, Mode][], skipPins: number[]) {
    const params = part.p ?? {};
    this.b = new Base(nets, names);
    this.rout = Math.max(pnum(params, 'rout', 25), 1e-3);
    const transitionTime = pnum(params, 'tr', 10e-9), pullResistance = pnum(params, 'r_pull', 40e3);
    const vdd = this.b.vdd, gnd = this.b.gnd;
    for (let pinIndex = 0; pinIndex < names.length; pinIndex++) {
      if (isSupply(names[pinIndex]) || isGround(names[pinIndex]) || skipPins.includes(pinIndex)) continue;
      const mode = modes.find(entry => entry[0] === pinIndex)?.[1] ?? { k: 'in', pull: 0 };
      if (isReset(names[pinIndex])) { this.rst = this.io.length; if (vdd !== null) this.b.pull(pinIndex, vdd, pullResistance); }
      if (mode.k === 'in' && mode.pull === 1 && vdd !== null) this.b.pull(pinIndex, vdd, pullResistance);
      if (mode.k === 'in' && mode.pull === -1 && gnd !== null) this.b.pull(pinIndex, gnd, pullResistance);
      if (mode.k === 'pwm') this.pwmDuty.push([`${names[pinIndex]}_duty`, mode.d]);
      const initialLevel = mode.k === 'out' || mode.k === 'od' ? (mode.v ? 1 : 0) : mode.k === 'pwm' ? (mode.d > 0 ? 1 : 0) : 0;
      this.io.push({ pin: pinIndex, mode, edge: new Edge(initialLevel, transitionTime), lv: false });
    }
    this.idd = pnum(params, 'idd', 10e-3);
    this.vbor = pnum(params, 'vbor', 1.8);
  }
  runNow(context: Ctx) {
    const vdd = this.b.vddV(context);
    const resetOk = this.rst === null || this.b.v(context, this.io[this.rst].pin) > 0.5 * vdd;
    return vdd > this.vbor && resetOk;
  }
  /** the output level wanted at time t */
  static want(io: Io, t: number): number {
    const mode = io.mode;
    if (mode.k === 'out' || mode.k === 'od') return mode.v ? 1 : 0;
    if (mode.k === 'pwm') { const periodIndex = Math.floor(t * mode.f + 1e-9); return t * mode.f - periodIndex < mode.d - 1e-9 ? 1 : 0; }
    return 0;
  }
  /** (g, w) of an output's drive at time t */
  drive(io: Io, t: number): [number, number] {
    if (!this.run) return [0, 0];
    const level = io.edge.value(t), kind = io.mode.k;
    if (kind === 'out' || kind === 'pwm') return [1 / this.rout, level];
    if (kind === 'od') return [Math.max((1 - level) / this.rout, 0), 0];
    return [0, 0];
  }
  static isOut(io: Io) { return io.mode.k !== 'in'; }
  /** the linear stamps (leaks, pulls) and the output drives at c.t */
  stampA(context: Ctx) {
    this.b.stampLin(context);
    const vddNet = this.b.vdd === null ? 0 : this.nets[this.b.vdd], gndNet = this.b.gnd === null ? 0 : this.nets[this.b.gnd];
    for (const io of this.io) {
      if (!Gpio.isOut(io)) continue;
      const [conductance, level] = this.drive(io, context.t);
      if (conductance > 0) stDrive(context, this.nets[io.pin], vddNet, gndNet, conductance, level);
    }
  }
  limit(context: Ctx) { return this.b.limit(context); }
  stampNL(context: Ctx) { this.b.stampNL(context, this.idd); }
  converged(context: Ctx) { return this.b.converged(context); }
  event(context: Ctx) { return !context.dc && this.runNow(context) !== this.run; }
  accept(context: Ctx): boolean {
    const t = context.t;
    this.tAcc = t;
    let changed = false;
    const running = this.runNow(context);
    if (running !== this.run) { this.run = running; changed = true; }
    const vdd = this.b.vddV(context);
    for (const io of this.io) {
      const pinVoltage = this.b.v(context, io.pin);
      io.lv = io.lv ? pinVoltage > 0.4 * vdd : pinVoltage > 0.6 * vdd;
      if (io.mode.k === 'in') continue;
      const wantedLevel = Gpio.want(io, t + 1e-12);
      if (wantedLevel !== io.edge.target) {
        if (context.dc) { const newEdge = new Edge(wantedLevel, io.edge.tr); io.edge = newEdge; } else io.edge.go(t, wantedLevel);
        changed = true;
      }
    }
    return changed;
  }
  nextBreakpoint(t: number) {
    let nextTime = Infinity;
    for (const io of this.io) {
      nextTime = Math.min(nextTime, io.edge.nextBreakpoint(t));
      const mode = io.mode;
      if (mode.k === 'pwm' && mode.d > 0 && mode.d < 1) {
        const periodIndex = Math.floor(t * mode.f + 1e-9);
        for (const candidate of [(periodIndex + mode.d) / mode.f, (periodIndex + 1) / mode.f, (periodIndex + 1 + mode.d) / mode.f]) if (candidate > t * (1 + 1e-12) + 1e-15) { nextTime = Math.min(nextTime, candidate); break; }
      }
    }
    return nextTime;
  }
  maxStep() { let stepLimit = Infinity; for (const io of this.io) if (io.mode.k === 'pwm') stepLimit = Math.min(stepLimit, 0.25 / io.mode.f); return stepLimit; }
  /** Device::pin_currents (the caller cleared out) */
  pinCurrents(context: Ctx, currents: number[]) {
    this.b.pinCurrents(context, this.idd, currents);
    const vdd = this.b.vdd, gnd = this.b.gnd;
    for (const io of this.io) {
      if (!Gpio.isOut(io)) continue;
      const [conductance, level] = this.drive(io, this.tAcc);
      if (conductance > 0) {
        const [pinCurrent, highSideCurrent, lowSideCurrent] = driveCurrents(context, this.nets[io.pin], vdd === null ? 0 : this.nets[vdd], gnd === null ? 0 : this.nets[gnd], conductance, level);
        currents[io.pin] += pinCurrent;
        if (vdd !== null) currents[vdd] += highSideCurrent;
        if (gnd !== null) currents[gnd] += lowSideCurrent;
      }
    }
  }
  readouts(context: Ctx): Record<string, number> {
    const values: Record<string, number> = { idd: this.b.isup(context, this.idd), vdd: this.b.vddV(context), run: this.run ? 1 : 0 };
    for (const [dutyKey, duty] of this.pwmDuty) values[dutyKey] = this.run ? duty : 0;
    return values;
  }
  /** Device::digital: an output's driven level (an open drain released reads its pin), an input's Schmitt level */
  digital(samples: [string, number, number][]) {
    for (const io of this.io) {
      const level = Gpio.isOut(io) && this.run ? (io.mode.k === 'od' && io.edge.target > 0.5 ? io.lv : io.edge.target > 0.5) : io.lv;
      samples.push([this.names[io.pin], 1, level ? 1 : 0]);
    }
  }
  snap(): unknown { return { io: this.io.map(io => [io.edge.clone(), io.lv] as [Edge, boolean]), run: this.run, tAcc: this.tAcc }; }
  unsnap(snapshot: any) { this.io.forEach((io, index) => { io.edge = snapshot.io[index][0].clone(); io.lv = snapshot.io[index][1]; }); this.run = snapshot.run; this.tAcc = snapshot.tAcc; }
}

const MAXCH = 160;
/** mcu.rs parse_pinmap: (pin name, channel kind 'a' / 'o', channel number) */
function parsePinmap(part: BscPart): [string, string, number][] | Diag {
  const pinmap = part.p?.pinmap;
  if (pinmap === null || typeof pinmap !== 'object' || Array.isArray(pinmap)) return [];
  const entries: [string, string, number][] = [];
  for (const pinName of sortedKeys(pinmap)) {
    const channelValue = (pinmap as Record<string, unknown>)[pinName], channelText = typeof channelValue === 'string' ? channelValue : '';
    const [kind, numberText] = channelText.startsWith('ain') ? ['a', channelText.slice(3)] : channelText.startsWith('out') ? ['o', channelText.slice(3)] : ['?', ''];
    // Rust formats the serde Value: a text in quotes
    const channelLiteral = jsonText(channelValue);
    if (!/^\+?[0-9]+$/.test(numberText)) return { code: 'E_PARAM', message: `${part.id} (mcu) pinmap entry ${pinName} = ${channelLiteral} is not ainN or outN.`, fix: `Map ${pinName} of ${part.id} to a channel like "ain0" or "out1".` };
    const channelIndex = Number(numberText.replace(/^\+/, ''));
    if (channelIndex >= MAXCH) return { code: 'E_PARAM', message: `${part.id} (mcu) pinmap entry ${pinName} = ${channelLiteral}: the channel number must be below ${MAXCH - 1}.`, fix: `Use channel numbers from 0 to ${MAXCH - 2} for ${part.id}.` };
    entries.push([pinName, kind, channelIndex]);
  }
  return entries;
}

/** mcu.rs Mcu (a Rhai program on a pinmap: the ctrl block on the mapped pins, the GPIO block on the rest) and the GPIO
 *  block alone (no program, or no pinmap). The pin currents, stamps and states of both, in the order of the Rust part. */
export class McuAlt {
  gpio!: Gpio;
  ctrl: CtrlRs | null = null;
  /** ctrl pin k -> MCU pin index */
  map: number[] = [];
  diags: Diag[] = [];
  constructor(public p: BscPart, public nets: number[], pinNames: string[]) {
    const modes = parseGpio(p, pinNames);
    if (!Array.isArray(modes)) { this.diags.push(modes); return; }
    const pinmap = parsePinmap(p);
    if (!Array.isArray(pinmap)) { this.diags.push(pinmap); return; }
    if (!pinmap.length || !has(p.p ?? {}, 'code')) { this.gpio = new Gpio(p, nets, pinNames, modes, []); return; }
    const groundIndex = pinNames.findIndex(name => { const upperName = name.toUpperCase(); return upperName.startsWith('GND') || upperName.startsWith('VSS'); });
    if (groundIndex < 0) { this.diags.push({ code: 'E_PARAM', message: `${p.id} (mcu) has no GND / VSS pin for its program.`, fix: `Give ${p.id} a pinout with a GND pin.` }); return; }
    const analogChannels: [number, number][] = [], outputChannels: [number, number][] = [];
    for (const [pinName, kind, channelIndex] of pinmap) {
      const pinIndex = pinNames.indexOf(pinName);
      if (pinIndex < 0) { this.diags.push({ code: 'E_PARAM', message: `${p.id} (mcu) pinmap names pin ${pinName}, which the part does not have.`, fix: `Use pin names of ${p.id} (e.g. ${pinNames.slice(0, 4).join(', ')}).` }); return; }
      (kind === 'a' ? analogChannels : outputChannels).push([channelIndex, pinIndex]);
    }
    const compareChannels = (channelA: [number, number], channelB: [number, number]) => channelA[0] - channelB[0] || channelA[1] - channelB[1];
    analogChannels.sort(compareChannels); outputChannels.sort(compareChannels);
    const inputCount = analogChannels.length ? analogChannels[analogChannels.length - 1][0] + 1 : 0, outputCount = outputChannels.length ? outputChannels[outputChannels.length - 1][0] + 1 : 0;
    // channels without a pin sit on the ground pin
    const channelPins = new Array(inputCount + outputCount + 1).fill(groundIndex);
    for (const [channelIndex, pinIndex] of analogChannels) channelPins[channelIndex] = pinIndex;
    for (const [channelIndex, pinIndex] of outputChannels) channelPins[inputCount + channelIndex] = pinIndex;
    const params = p.p ?? {}, vdd = pnum(params, 'vdd', 3.3);
    const ctrlPart: BscPart = { ...p, type: 'ctrl', variant: undefined, pins: channelPins.map(pinIndex => p.pins[pinIndex]), p: { ...params, inputs: inputCount, outputs: outputCount, ...(has(params, 'vref') ? {} : { vref: vdd }), ...(has(params, 'vhi') ? {} : { vhi: vdd }), ...(has(params, 'rout') ? {} : { rout: 25 }) } };
    const ctrl = new CtrlRs(ctrlPart, channelPins.map(pinIndex => nets[pinIndex]));
    ctrl.init();
    if (ctrl.loadDiags.length) { this.diags.push(...ctrl.loadDiags); return; }
    // supply current, ESD clamps and leaks on every pin (mapped ones too, as on a real MCU); the unmapped pins follow
    // their gpio modes
    const mappedPins = [...analogChannels, ...outputChannels].map(entry => entry[1]);
    this.gpio = new Gpio(p, nets, pinNames, modes, mappedPins);
    if (channelPins.length > MAXCH) { this.diags.push({ code: 'E_PARAM', message: `${p.id} (mcu) maps more than ${MAXCH - 1} channels.`, fix: `Map fewer pins of ${p.id}.` }); return; }
    this.ctrl = ctrl; this.map = channelPins;
  }
  stampA(context: Ctx) { this.ctrl?.stampA(context); this.gpio.stampA(context); }
  stampZ(context: Ctx) { this.ctrl?.stampZ(context); }
  limit(context: Ctx) { return this.gpio.limit(context); }
  stampNL(context: Ctx) { this.gpio.stampNL(context); }
  converged(context: Ctx) { return (this.ctrl ? this.ctrl.converged(context) : true) && this.gpio.converged(context); }
  event(context: Ctx) { return (this.ctrl ? this.ctrl.event(context) : false) || this.gpio.event(context); }
  /** accept: the ctrl block, then the GPIO block; true when a discrete state changed. The pin currents into out. */
  accept(context: Ctx, currents: number[]): boolean {
    let changed = false;
    if (this.ctrl) {
      this.ctrl.changed = false;
      if (context.dc) this.ctrl.dcAccept(context); else this.ctrl.accept(context);
      changed = this.ctrl.changed; this.ctrl.changed = false;
      if (this.ctrl.matrixChanged) changed = true;
    }
    changed = this.gpio.accept(context) || changed;
    currents.fill(0);
    this.gpio.pinCurrents(context, currents);
    if (this.ctrl) this.map.forEach((pinIndex, channelIndex) => { currents[pinIndex] += this.ctrl!.pinI[channelIndex]; });
    return changed;
  }
  nextBreakpoint(t: number) { return Math.min(this.ctrl ? this.ctrl.nextBreakpoint(t) : Infinity, this.gpio.nextBreakpoint(t)); }
  maxStep() { return Math.min(this.ctrl ? this.ctrl.maxStep() : Infinity, this.gpio.maxStep()); }
  /** mcu.rs readouts: the ctrl block's with a program, else the GPIO block's (idd, vdd, run, the pwm duties) */
  extra(context: Ctx | null): Record<string, number> | null { return this.ctrl ? this.ctrl.extra() : context ? this.gpio.readouts(context) : null; }
  fatal() { return this.ctrl?.fatal ?? null; }
  save() { return this.ctrl ? this.ctrl.save() : null; }
  restore(savedState: any) { if (this.ctrl) this.ctrl.restore(savedState); }
  snap() { return [this.ctrl ? this.ctrl.snap() : null, this.gpio.snap()]; }
  unsnap(snapshot: any) { if (this.ctrl) this.ctrl.unsnap(snapshot[0]); this.gpio.unsnap(snapshot[1]); }
}
