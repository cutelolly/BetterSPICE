// The ctrl block as crates/bs-engine/src/devices/ctrl.rs runs it, on the JS Rhai subset (rhai.ts): step(s, t, ain) every
// 1 / fs, init(s) before the first call, and the MCU-style peripherals of DEVICES.md "ctrl peripherals": pwm (edge aligned,
// a running channel takes new values at its next period), timer_pwm (complementary output with dead time, center aligned,
// phase), pwm_off (low until the next period), timer_every, adc_config (own rate or a PWM trigger, on_adc), comp_config
// (on_comp at the located crossing), on_edge (every input a digital input at vref / 2), dout, dac, log / print, the Q15
// helpers. Every PWM edge, timer, trigger and sample instant is a breakpoint; comparator and edge crossings are events.
// Pins: in0..in(N-1), out0..out(M-1), gnd. The mcu with a Rhai program on a pinmap (mcu-gpio.ts McuAlt) runs on it.
import { Dev, Edge, nv, stG, stI, type Ctx, type ParamSpec } from '../devices';
import { Script, ScriptError, NO_FN, toStr, f64ToI64, rustMax, rustMin } from '../rhai';
import { Thresh } from './dac';
import { reached, atInstant } from './fsm';
import { eng } from './mcu-pins';

const MAX_OPS = 100000;
const pnum = (params: Record<string, any>, key: string, defaultValue: number) => { const rawValue = params[key]; return rawValue === undefined || rawValue === null || rawValue === '' || !isFinite(Number(rawValue)) ? defaultValue : Number(rawValue); };
/** ctrl.rs num_of: an f64 or an i64 as f64 (a bool as 0 / 1), NaN for anything else */
const numOf = (value: unknown) => (typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : typeof value === 'boolean' ? (value ? 1 : 0) : NaN);
const boolOf = (value: unknown) => (typeof value === 'boolean' ? value : numOf(value) > 0.5);
const isMap = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value) && !(value as { __range?: boolean }).__range;
const mapNum = (map: any, key: string) => { if (!isMap(map) || !(key in map)) return null; const numberValue = numOf(map[key]); return Number.isFinite(numberValue) ? numberValue : null; };
/** an i64 parameter of a registered function (ctrl.rs `ch: i64`): any other type finds no function, as in Rhai */
const int = (value: unknown) => { if (typeof value !== 'bigint') throw NO_FN; return Number(value); };
const i64 = (value: unknown) => { if (typeof value !== 'bigint') throw NO_FN; return value; };
const f64 = (value: unknown) => { if (typeof value !== 'number') throw NO_FN; return value; };
/** an f64 or i64 parameter of the functions ctrl.rs registers for both (sqrt, exp, ln, sin, cos) */
const fi = (value: unknown) => { if (typeof value === 'number') return value; if (typeof value === 'bigint') return Number(value); throw NO_FN; };
/** Dynamic::to_string of a logged value (Rhai's Display: an f64 with ".0" when whole, arrays and maps with their items' Debug) */
const rhaiStr = toStr;
const Q15_ONE = 32768;
const q15Sat = (code: bigint) => (code < -32768n ? -32768n : code > 32767n ? 32767n : code);
const I64_MIN = -(1n << 63n), I64_MAX = (1n << 63n) - 1n;
/** Rust i64 saturating arithmetic */
const sat64 = (value: bigint) => (value < I64_MIN ? I64_MIN : value > I64_MAX ? I64_MAX : value);

interface PwmCfg { freq: number; duty: number; center: boolean; dt: number }
const sane = (config: PwmCfg): PwmCfg => ({
  freq: Number.isFinite(config.freq) && config.freq > 0 ? config.freq : 1,
  duty: Number.isFinite(config.duty) ? Math.min(Math.max(config.duty, 0), 1) : 0,
  center: config.center,
  dt: Number.isFinite(config.dt) ? Math.max(config.dt, 0) : 0,
});
/** (rise, fall) of the period starting at `start` (fall = Infinity for 100 %) */
function windowOf(config: PwmCfg, start: number): [number, number] {
  const period = 1 / config.freq;
  if (config.duty <= 0) return [Infinity, Infinity];
  if (config.duty >= 1) return [start, Infinity];
  if (config.center) return [start + 0.5 * (1 - config.duty) * period, start + 0.5 * (1 + config.duty) * period];
  return [start, start + config.duty * period];
}
type OutMode = { k: 'level' } | { k: 'pwm'; cfg: PwmCfg; start: number; high: boolean; killed: boolean; comp: number | null } | { k: 'comp'; master: number };
interface OutCh { edge: Edge; mode: OutMode; pending: PwmCfg | null }
type AdcMode = { k: 'sync' } | { k: 'rate'; fs: number; next: number } | { k: 'trigger'; ch: number; at: number; next: number; fired: number };
interface AdcCh { bits: number; mode: AdcMode }
interface Comp { ain: number; th: Thresh }
interface Timer { period: number; next: number; name: string }
type Cmd = { k: 'pwm'; ch: number; f: number; d: number } | { k: 'timerPwm'; ch: number; cfg: PwmCfg; comp: number | null; phase: number } | { k: 'pwmOff'; ch: number }
  | { k: 'dout'; ch: number; b: boolean } | { k: 'dac'; ch: number; v: number } | { k: 'every'; p: number; name: string }
  | { k: 'adc'; ch: number; bits: number | null; fs: number | null; trigger: string | null } | { k: 'comp'; ch: number; ain: number; th: number; hyst: number };
type DiagOut = { code: string; message: string; fix: string; severity?: 'error' | 'warning'; time?: number };

/** "pwm0_mid" -> [0, 1] */
function parseTrigger(text: string): [number, number] | null {
  if (!text.startsWith('pwm')) return null;
  const rest = text.slice(3), separator = rest.indexOf('_');
  if (separator < 0) return null;
  const numberText = rest.slice(0, separator), kind = rest.slice(separator + 1);
  const point = kind === 'start' || kind === 'rise' ? 0 : kind === 'mid' || kind === 'center' ? 1 : kind === 'end' || kind === 'fall' ? 2 : -1;
  if (point < 0 || !/^\+?[0-9]+$/.test(numberText)) return null;
  return [Number(numberText), point];
}

export class CtrlRs extends Dev {
  spec: ParamSpec = {};
  ni = 2; no = 2;
  fs = 1e5; bits = 12; vref = 3.3; vhi = 3.3; rout = 50;
  script: Script | null = null;
  state: Record<string, any> = {};
  cmds: Cmd[] = [];
  logs: { t: number; text: string }[] = [];
  queued = 0;
  inited = false; nextSample = 0; failed = false; t = 0;
  hasInit = false; hasOnAdc = false; hasOnComp = false;
  outs: OutCh[] = [];
  ainLast: number[] = [];
  adcs: AdcCh[] = [];
  comps: Comp[] = [];
  edges: Thresh[] = [];
  timers: Timer[] = [];
  diags: DiagOut[] = [];
  setup() {
    const params = this.part.p ?? {};
    // a value or code edit rebuilds the Rust part with its state carried over (ctrl.rs take_state / give_state: the
    // script state survives, init does not run again)
    const previousState = this.script && this.ok() ? this.save() : null;
    this.loadDiags = [];
    this.script = null;
    this.ni = Math.max(Math.trunc(pnum(params, 'inputs', 2)), 0); this.no = Math.max(Math.trunc(pnum(params, 'outputs', 2)), 0);
    if (this.n.length < this.ni + this.no + 1) {
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (ctrl) has ${this.n.length} pins. With ${this.ni} inputs and ${this.no} outputs it needs ${this.ni + this.no + 1}.`, fix: `Set inputs and outputs of ${this.id} to its pins or re-place it.` }];
      return;
    }
    const code = typeof params.code === 'string' ? params.code : 'fn step(s, t, ain) { }';
    try { this.script = new Script(code, { builtins: this.builtins(), budget: MAX_OPS }); } catch (error) {
      const scriptError = error as ScriptError;
      this.loadDiags = [{ code: 'E_SCRIPT', message: `${this.id} line ${scriptError.line} col ${scriptError.col}: ${scriptError.message}`, fix: `Fix the code of ${this.id} at that position.` }];
      return;
    }
    const hasArity = (functionName: string, parameterCount: number) => this.script!.fns[functionName]?.params.length === parameterCount;
    if (!hasArity('step', 3)) { this.loadDiags = [{ code: 'E_SCRIPT', message: `${this.id}: the code has no step(s, t, ain) function.`, fix: `Add fn step(s, t, ain) { ... } to ${this.id}.` }]; return; }
    this.hasInit = hasArity('init', 1); this.hasOnAdc = hasArity('on_adc', 3); this.hasOnComp = hasArity('on_comp', 3);
    const transitionTime = Math.max(pnum(params, 'tr', 1e-8), 1e-12);
    this.outs = Array.from({ length: this.no }, () => ({ edge: new Edge(0, transitionTime), mode: { k: 'level' }, pending: null }));
    this.bits = Math.trunc(Math.min(Math.max(pnum(params, 'bits', 12), 1), 32));
    this.vref = Math.max(pnum(params, 'vref', 3.3), 1e-9);
    this.fs = Math.max(pnum(params, 'fs', 1e5), 1e-3);
    this.vhi = pnum(params, 'vhi', 3.3);
    this.rout = Math.max(pnum(params, 'rout', 50), 1e-6);
    this.state = {}; this.cmds = []; this.logs = []; this.inited = false; this.nextSample = 0; this.diags = []; this.failed = false; this.t = 0;
    this.ainLast = new Array(this.ni).fill(0);
    this.adcs = Array.from({ length: this.ni }, () => ({ bits: this.bits, mode: { k: 'sync' } }));
    this.comps = []; this.timers = [];
    this.edges = hasArity('on_edge', 3) ? Array.from({ length: this.ni }, () => new Thresh(0.5 * this.vref, 0.02 * this.vref)) : [];
    if (previousState) this.restore(previousState);
  }
  ok() { return !this.loadDiags.length; }
  /** the functions ctrl.rs registers (make_rhai, script_math) with their parameter types; a call whose types do not match
   *  goes on to Rhai's own functions (rhai.ts), as Rhai's search does */
  builtins(): Record<string, (...args: any[]) => any> {
    const queue = (command: Cmd) => { this.cmds.push(command); };
    const log = (value: unknown) => { if (this.queued < 20) { this.queued++; this.logs.push({ t: this.t, text: rhaiStr(value) }); } };
    const floatFn = (fn: (x: number) => number) => (value: unknown) => fn(f64(value));
    const numericFn = (fn: (x: number) => number) => (value: unknown) => fn(fi(value));
    const checkArity = (count: number, args: unknown[]) => { if (args.length !== count) throw NO_FN; };
    return {
      pwm: (...args) => { checkArity(3, args); queue({ k: 'pwm', ch: int(args[0]), f: numOf(args[1]), d: numOf(args[2]) }); },
      timer_pwm: (...args) => {
        if (args.length === 3) { queue({ k: 'timerPwm', ch: int(args[0]), cfg: { freq: numOf(args[1]), duty: numOf(args[2]), center: false, dt: 0 }, comp: null, phase: 0 }); return; }
        checkArity(4, args);
        const channel = int(args[0]), options = args[3];
        if (!isMap(options)) throw NO_FN;
        const cfg = { freq: numOf(args[1]), duty: numOf(args[2]), center: 'center_aligned' in options ? boolOf(options.center_aligned) : false, dt: Math.max(mapNum(options, 'deadtime') ?? 0, 0) };
        const comp = typeof options.complementary === 'bigint' ? Number(options.complementary) : null;
        queue({ k: 'timerPwm', ch: channel, cfg, comp, phase: mapNum(options, 'phase') ?? 0 });
      },
      pwm_off: (...args) => { checkArity(1, args); queue({ k: 'pwmOff', ch: int(args[0]) }); },
      timer_every: (...args) => { checkArity(2, args); if (typeof args[1] !== 'string') throw NO_FN; queue({ k: 'every', p: numOf(args[0]), name: args[1] }); },
      adc_config: (...args) => { checkArity(2, args); const channel = int(args[0]), options = args[1]; if (!isMap(options)) throw NO_FN; queue({ k: 'adc', ch: channel, bits: mapNum(options, 'bits'), fs: mapNum(options, 'fs'), trigger: typeof options.trigger === 'string' ? options.trigger : null }); },
      comp_config: (...args) => { checkArity(2, args); const channel = int(args[0]), options = args[1]; if (!isMap(options)) throw NO_FN; queue({ k: 'comp', ch: channel, ain: typeof options.ain === 'bigint' ? Number(options.ain) : channel, th: mapNum(options, 'threshold') ?? 1, hyst: Math.max(mapNum(options, 'hyst') ?? 0, 0) }); },
      dout: (...args) => { checkArity(2, args); queue({ k: 'dout', ch: int(args[0]), b: boolOf(args[1]) }); },
      dac: (...args) => { checkArity(2, args); queue({ k: 'dac', ch: int(args[0]), v: numOf(args[1]) }); },
      // log(x) of an f64 is the registered log10 (found before the Dynamic one), log(x, b) of two f64 the log to base b;
      // anything else is logged as text
      log: (...args) => {
        if (args.length === 2) return Math.log(f64(args[0])) / Math.log(f64(args[1]));
        checkArity(1, args);
        if (typeof args[0] === 'number') return Math.log10(args[0]);
        log(args[0]); return undefined;
      },
      // print() prints an empty line; debug goes to Rhai's on_debug, which ctrl.rs does not set (no Console line)
      print: (...args) => { if (args.length === 0) { log(''); return; } checkArity(1, args); log(args[0]); },
      debug: (...args) => { if (args.length > 1) throw NO_FN; },
      clamp: (...args) => { checkArity(3, args); const [value, low, high] = [numOf(args[0]), numOf(args[1]), numOf(args[2])]; return value < low ? low : value > high ? high : value; },
      sat: (...args) => { checkArity(3, args); return rustMin(rustMax(numOf(args[0]), numOf(args[1])), numOf(args[2])); },
      // Q15: i64 codes in -32768..32767, saturating (q15 rounds half away from zero, `as i64` saturates, NaN 0)
      q15: (...args) => { checkArity(1, args); const scaled = numOf(args[0]) * Q15_ONE; return q15Sat(f64ToI64(scaled < 0 ? -Math.round(-scaled) : Math.round(scaled))); },
      q15_to_f: (...args) => { checkArity(1, args); return Number(i64(args[0])) / Q15_ONE; },
      q15_mul: (...args) => { checkArity(2, args); return q15Sat(sat64(i64(args[0]) * i64(args[1])) >> 15n); },
      q15_add: (...args) => { checkArity(2, args); return q15Sat(sat64(i64(args[0]) + i64(args[1]))); },
      q15_sub: (...args) => { checkArity(2, args); return q15Sat(sat64(i64(args[0]) - i64(args[1]))); },
      // min / max of (f64, f64), (i64, f64), (f64, i64): f64::min / max (NaN gives the other); two i64 stay Rhai's (an i64)
      min: (...args) => { checkArity(2, args); if (typeof args[0] === 'bigint' && typeof args[1] === 'bigint') throw NO_FN; return rustMin(fi(args[0]), fi(args[1])); },
      max: (...args) => { checkArity(2, args); if (typeof args[0] === 'bigint' && typeof args[1] === 'bigint') throw NO_FN; return rustMax(fi(args[0]), fi(args[1])); },
      pi: (...args) => { checkArity(0, args); return Math.PI; },
      sqrt: numericFn(Math.sqrt), exp: numericFn(Math.exp), ln: numericFn(Math.log), sin: numericFn(Math.sin), cos: numericFn(Math.cos),
      tan: floatFn(Math.tan), sinh: floatFn(Math.sinh), cosh: floatFn(Math.cosh), tanh: floatFn(Math.tanh),
      asin: floatFn(Math.asin), acos: floatFn(Math.acos), asinh: floatFn(Math.asinh), acosh: floatFn(Math.acosh), atanh: floatFn(Math.atanh),
      atan: (...args) => (args.length === 1 ? Math.atan(f64(args[0])) : (checkArity(2, args), Math.atan2(f64(args[0]), f64(args[1])))),
      hypot: (...args) => { checkArity(2, args); return Math.hypot(f64(args[0]), f64(args[1])); },
    };
  }
  quantize(voltage: number, bits: number) {
    const levels = Math.max(Math.pow(2, bits) - 1, 1);
    const code = Math.round(Math.min(Math.max(voltage, 0), this.vref) / this.vref * levels);
    return code * this.vref / levels;
  }
  runErr(error: unknown, what: string, t: number) {
    this.failed = true;
    const scriptError = error instanceof ScriptError ? error : new ScriptError(String(error), 0, 0);
    const diag: DiagOut = /^exceeded/.test(scriptError.message)
      ? { code: 'E_SCRIPT', message: `${this.id}: ${what}() exceeded 100 000 operations at t = ${eng(t, 's')}.`, fix: `Simplify ${what}() in ${this.id} or remove an endless loop.`, severity: 'error', time: t }
      : { code: 'E_SCRIPT', message: `${scriptError.line ? `${this.id} line ${scriptError.line} col ${scriptError.col}` : this.id}: ${scriptError.message}`, fix: `Fix the code of ${this.id} at that position.`, severity: 'error', time: t };
    // a script error stops the run (live.rs advance stops at an error of a part): the engine reports it once
    this.fatal = { code: diag.code, message: diag.message, fix: diag.fix };
  }
  /** a script function; false after a script error */
  call(name: string, args: any[], t: number): boolean {
    if (this.failed || !this.script) return false;
    try { this.script.call(name, args); return true; } catch (error) { this.runErr(error, name, t); return false; }
  }
  ensureInit(t: number) {
    if (!this.inited) { this.inited = true; if (this.hasInit && !this.call('init', [this.state], t)) return false; }
    return !this.failed;
  }
  bad(what: string, channelNumber: number, channelCount: number, t: number) {
    if (this.diags.some(diag => diag.message.includes(what))) return;
    this.diags.push({ code: 'E_SCRIPT', message: `${this.id}: ${what} ${channelNumber} does not exist. The block has ${channelCount}.`, fix: `Use ${what} 0 to ${Math.max(channelCount - 1, 0)} or raise the count of ${this.id}.`, severity: 'warning', time: t });
  }
  outIdx(channelNumber: number, t: number): number | null {
    if (channelNumber >= 0 && channelNumber < this.outs.length) return channelNumber;
    this.bad('output channel', channelNumber, this.outs.length, t);
    return null;
  }
  setLevel(channelIndex: number, level: number, t: number, dc: boolean) {
    const output = this.outs[channelIndex];
    if (output.edge.target === level) return false;
    if (dc) output.edge = new Edge(level, output.edge.tr); else output.edge.go(t, level);
    return true;
  }
  /** the commands the script queued, at time t */
  applyCmds(t: number, dc: boolean): boolean {
    const commands = this.cmds; this.cmds = [];
    let changed = false;
    const highLevel = this.vhi;
    for (const command of commands) {
      if (command.k === 'pwm') { const channelIndex = this.outIdx(command.ch, t); if (channelIndex === null) continue; if (this.startPwm(channelIndex, sane({ freq: command.f, duty: command.d, center: false, dt: 0 }), null, 0, t, dc)) changed = true; }
      else if (command.k === 'timerPwm') {
        const channelIndex = this.outIdx(command.ch, t); if (channelIndex === null) continue;
        let complementaryChannel: number | null = null;
        if (command.comp !== null) { const compIndex = this.outIdx(command.comp, t); complementaryChannel = compIndex !== null && compIndex !== channelIndex ? compIndex : null; }
        if (this.startPwm(channelIndex, sane(command.cfg), complementaryChannel, command.phase, t, dc)) changed = true;
      } else if (command.k === 'pwmOff') {
        const channelIndex = this.outIdx(command.ch, t); if (channelIndex === null) continue;
        const mode = this.outs[channelIndex].mode;
        if (mode.k === 'pwm') { const wasHigh = mode.high; this.outs[channelIndex].mode = { ...mode, high: false, killed: true }; if (wasHigh && this.drive(channelIndex, false, t)) changed = true; }
      } else if (command.k === 'dout') { const channelIndex = this.outIdx(command.ch, t); if (channelIndex === null) continue; this.release(channelIndex); if (this.setLevel(channelIndex, command.b ? highLevel : 0, t, dc)) changed = true; }
      else if (command.k === 'dac') {
        const channelIndex = this.outIdx(command.ch, t); if (channelIndex === null) continue;
        this.release(channelIndex);
        const level = Number.isFinite(command.v) ? Math.min(Math.max(command.v, 0), Math.max(highLevel, 0)) : 0;
        if (this.setLevel(channelIndex, level, t, dc)) changed = true;
      } else if (command.k === 'every') {
        if (Number.isFinite(command.p) && command.p > 0) {
          const timer = this.timers.find(entry => entry.name === command.name);
          if (timer) timer.period = command.p; else if (this.timers.length < 16) this.timers.push({ period: command.p, next: t + command.p, name: command.name });
        }
      } else if (command.k === 'adc') {
        if (command.ch < 0 || command.ch >= this.adcs.length) { this.bad('input channel', command.ch, this.adcs.length, t); continue; }
        const adc = this.adcs[command.ch];
        if (command.bits !== null) adc.bits = Math.trunc(Math.min(Math.max(command.bits, 1), 32));
        if (command.trigger !== null) {
          const trigger = parseTrigger(command.trigger);
          if (trigger) adc.mode = { k: 'trigger', ch: trigger[0], at: trigger[1], next: Infinity, fired: -Infinity };
          else {
            this.diags.push({ code: 'E_SCRIPT', message: `${this.id}: adc_config trigger "${command.trigger}" is unknown. Use "pwmN_start", "pwmN_mid" or "pwmN_end".`, fix: `Fix the trigger of adc_config in ${this.id}.`, severity: 'warning', time: t });
            adc.mode = { k: 'sync' };
          }
        } else if (command.fs !== null && command.fs > 0) adc.mode = { k: 'rate', fs: command.fs, next: t + 1 / command.fs };
        else adc.mode = { k: 'sync' };
        this.updateTriggers(t);
      } else if (command.k === 'comp') {
        if (command.ain < 0 || command.ain >= this.ni) { this.bad('input channel', command.ain, this.ni, t); continue; }
        const comparatorIndex = Math.max(command.ch, 0), comparator: Comp = { ain: command.ain, th: new Thresh(command.th, command.hyst) };
        if (comparatorIndex < this.comps.length) this.comps[comparatorIndex] = comparator;
        else if (comparatorIndex < 16) { while (this.comps.length < comparatorIndex) this.comps.push({ ain: 0, th: new Thresh(Infinity, 0) }); this.comps.push(comparator); }
      }
    }
    return changed;
  }
  /** stop PWM on channel k (and free its complementary slave) */
  release(channelIndex: number) {
    const mode = this.outs[channelIndex].mode;
    if (mode.k === 'pwm' && mode.comp !== null) this.outs[mode.comp].mode = { k: 'level' };
    this.outs[channelIndex].mode = { k: 'level' };
    this.outs[channelIndex].pending = null;
  }
  startPwm(channelIndex: number, cfg: PwmCfg, comp: number | null, phase: number, t: number, dc: boolean): boolean {
    const mode = this.outs[channelIndex].mode;
    if (mode.k === 'pwm' && mode.comp === comp) { this.outs[channelIndex].pending = cfg; return false; }
    this.release(channelIndex);
    if (comp !== null) { this.release(comp); this.outs[comp].mode = { k: 'comp', master: channelIndex }; }
    const start = t + Math.min(Math.max(phase, 0), 1) / cfg.freq;
    this.outs[channelIndex].mode = { k: 'pwm', cfg, start, high: false, killed: false, comp };
    if (dc) {
      this.outs[channelIndex].edge = new Edge(0, this.outs[channelIndex].edge.tr);
      if (comp !== null) this.outs[comp].edge = new Edge(this.vhi, this.outs[comp].edge.tr);
    }
    this.pwmTick(t);
    this.updateTriggers(t);
    return true;
  }
  /** a PWM master (and its complementary output) high or low at t, the rising edges after the dead time */
  drive(channelIndex: number, high: boolean, t: number): boolean {
    const mode = this.outs[channelIndex].mode;
    const deadTime = mode.k === 'pwm' ? mode.cfg.dt : 0, complementary = mode.k === 'pwm' ? mode.comp : null;
    const delay = complementary !== null ? deadTime : 0;
    if (high) { this.outs[channelIndex].edge.goDelayed(t, delay, this.vhi); if (complementary !== null) this.outs[complementary].edge.go(t, 0); }
    else { this.outs[channelIndex].edge.go(t, 0); if (complementary !== null) this.outs[complementary].edge.goDelayed(t, delay, this.vhi); }
    return true;
  }
  /** every PWM channel to time t (period starts, edges, kills) */
  pwmTick(t: number): boolean {
    let changed = false, newPeriod = false;
    for (let channelIndex = 0; channelIndex < this.outs.length; channelIndex++) {
      const mode = this.outs[channelIndex].mode;
      if (mode.k !== 'pwm') continue;
      let cfg = mode.cfg, start = mode.start, killed = mode.killed;
      const period = 1 / cfg.freq;
      if (reached(t, start + period)) {
        const periods = Math.max(Math.floor((t - start) / period + 1e-9), 1);
        start += periods * period;
        const pending = this.outs[channelIndex].pending;
        if (pending) { cfg = pending; this.outs[channelIndex].pending = null; }
        killed = false;
        newPeriod = true;
      }
      const [rise, fall] = windowOf(cfg, start);
      const shouldBeHigh = !killed && reached(t, rise) && !(reached(t, fall) && Number.isFinite(fall));
      this.outs[channelIndex].mode = { k: 'pwm', cfg, start, high: shouldBeHigh, killed, comp: mode.comp };
      const edge = this.outs[channelIndex].edge;
      if (shouldBeHigh !== mode.high || (newPeriod && shouldBeHigh && !edge.moving(t) && edge.target === 0)) { if (this.drive(channelIndex, shouldBeHigh, t)) changed = true; }
    }
    if (newPeriod) this.updateTriggers(t);
    return changed;
  }
  /** the next trigger instant of every PWM-triggered ADC channel (after t) */
  updateTriggers(t: number) {
    for (const adc of this.adcs) {
      const mode = adc.mode;
      if (mode.k !== 'trigger') continue;
      const output = this.outs[mode.ch]?.mode;
      let next = Infinity;
      if (output && output.k === 'pwm') {
        const period = 1 / output.cfg.freq;
        const pickInstant = (periodStart: number) => {
          const [riseTime, fallTime] = windowOf(output.cfg, periodStart), windowEnd = Number.isFinite(fallTime) ? fallTime : periodStart + period;
          if (mode.at === 0) return Math.min(riseTime, periodStart + period);
          if (mode.at === 1) return Number.isFinite(riseTime) ? 0.5 * (riseTime + windowEnd) : periodStart + 0.5 * period;
          return Math.min(windowEnd, periodStart + period);
        };
        const candidate = pickInstant(output.start);
        next = candidate > mode.fired + 1e-15 && (candidate > t || atInstant(t, candidate)) ? candidate : pickInstant(output.start + period);
      }
      adc.mode = { ...mode, next };
    }
  }
  ain(context: Ctx, inputIndex: number) { return nv(context, this.n[inputIndex]) - nv(context, this.gnd()); }
  gnd() { return this.n[this.ni + this.no]; }
  /** convert input k now and call on_adc */
  convert(context: Ctx, inputIndex: number, t: number, dc: boolean) {
    const quantized = this.quantize(this.ain(context, inputIndex), this.adcs[inputIndex].bits);
    this.ainLast[inputIndex] = quantized;
    if (this.hasOnAdc && this.ensureInit(t) && this.call('on_adc', [this.state, BigInt(inputIndex), quantized], t)) return this.applyCmds(t, dc);
    return false;
  }
  sample(context: Ctx, t: number, dc: boolean) {
    if (!this.ensureInit(t)) return false;
    const samples: number[] = [];
    for (let inputIndex = 0; inputIndex < this.ni; inputIndex++) {
      if (this.adcs[inputIndex].mode.k === 'sync') { const quantized = this.quantize(this.ain(context, inputIndex), this.adcs[inputIndex].bits); this.ainLast[inputIndex] = quantized; samples.push(quantized); }
      else samples.push(this.ainLast[inputIndex]);
    }
    if (!this.call('step', [this.state, t, samples], t)) return false;
    return this.applyCmds(t, dc);
  }
  // -------------------------------------------------------------- the device
  stampA(context: Ctx) {
    if (!this.ok()) return;
    const groundNet = this.gnd();
    for (let inputIndex = 0; inputIndex < this.ni; inputIndex++) stG(context, this.n[inputIndex], groundNet, 1e-6);
    for (let outputIndex = 0; outputIndex < this.no; outputIndex++) stG(context, this.n[this.ni + outputIndex], groundNet, 1 / this.rout);
  }
  stampZ(context: Ctx) {
    if (!this.ok()) return;
    const groundNet = this.gnd();
    for (let outputIndex = 0; outputIndex < this.no; outputIndex++) { const outputVoltage = this.outs[outputIndex].edge.value(context.t); if (outputVoltage) stI(context, groundNet, this.n[this.ni + outputIndex], outputVoltage / this.rout); }
  }
  event(context: Ctx) {
    if (!this.ok()) return false;
    for (const comparator of this.comps) if (comparator.th.want(this.ain(context, comparator.ain)) !== comparator.th.state) return true;
    for (let inputIndex = 0; inputIndex < this.edges.length; inputIndex++) if (this.edges[inputIndex].want(this.ain(context, inputIndex)) !== this.edges[inputIndex].state) return true;
    return false;
  }
  accept(context: Ctx) {
    if (!this.ok()) return;
    const t = context.t, dc = !!context.dc;
    this.t = t;
    let changed = this.pwmTick(t);
    // comparators (cycle-by-cycle limits act within this time point)
    for (let comparatorIndex = 0; comparatorIndex < this.comps.length; comparatorIndex++) {
      const comparator = this.comps[comparatorIndex], inputVoltage = this.ain(context, comparator.ain);
      if (dc) { comparator.th.init(inputVoltage); continue; }
      if (comparator.th.update(inputVoltage) && this.hasOnComp && this.ensureInit(t) && this.call('on_comp', [this.state, BigInt(comparatorIndex), comparator.th.state], t)) { if (this.applyCmds(t, dc)) changed = true; }
    }
    // GPIO edges
    for (let inputIndex = 0; inputIndex < this.edges.length; inputIndex++) {
      const inputVoltage = this.ain(context, inputIndex);
      if (dc) { this.edges[inputIndex].init(inputVoltage); continue; }
      if (this.edges[inputIndex].update(inputVoltage) && this.ensureInit(t) && this.call('on_edge', [this.state, BigInt(inputIndex), this.edges[inputIndex].state], t)) { if (this.applyCmds(t, dc)) changed = true; }
    }
    // periodic timers
    for (let timerIndex = 0; timerIndex < this.timers.length; timerIndex++) {
      const timer = this.timers[timerIndex];
      if (!reached(t, timer.next)) continue;
      const periods = Math.max(Math.floor((t - timer.next) / timer.period + 1e-9), 0) + 1;
      timer.next += periods * timer.period;
      if (this.ensureInit(t) && this.call(timer.name, [this.state, t], t)) { if (this.applyCmds(t, dc)) changed = true; }
    }
    // ADC channels with their own clock or a PWM trigger
    for (let channelIndex = 0; channelIndex < this.adcs.length; channelIndex++) {
      const mode = this.adcs[channelIndex].mode;
      if (mode.k === 'rate' && reached(t, mode.next)) {
        const periods = Math.max(Math.floor((t - mode.next) * mode.fs + 1e-9), 0) + 1;
        this.adcs[channelIndex].mode = { k: 'rate', fs: mode.fs, next: mode.next + periods / mode.fs };
        if (this.convert(context, channelIndex, t, dc)) changed = true;
      } else if (mode.k === 'trigger' && reached(t, mode.next)) {
        this.adcs[channelIndex].mode = { ...mode, next: Infinity, fired: mode.next };
        if (this.convert(context, channelIndex, t, dc)) changed = true;
        this.updateTriggers(t);
      }
    }
    // the main step at fs
    if (reached(t, this.nextSample)) {
      if (this.sample(context, t, dc)) changed = true;
      this.nextSample = (Math.floor(t * this.fs + 1e-6) + 1) / this.fs;
    }
    if (this.pwmTick(t)) changed = true;
    if (changed) this.changed = true;
    this.pinCurrents(context);
  }
  pinCurrents(context: Ctx) {
    const groundVoltage = nv(context, this.gnd());
    let groundCurrent = 0;
    for (let inputIndex = 0; inputIndex < this.ni; inputIndex++) { const current = (nv(context, this.n[inputIndex]) - groundVoltage) * 1e-6; this.pinI[inputIndex] = current; groundCurrent -= current; }
    for (let outputIndex = 0; outputIndex < this.no; outputIndex++) { const current = (nv(context, this.n[this.ni + outputIndex]) - groundVoltage - this.outs[outputIndex].edge.value(this.t)) / this.rout; this.pinI[this.ni + outputIndex] = current; groundCurrent -= current; }
    this.pinI[this.ni + this.no] = groundCurrent;
  }
  nextBreakpoint(t: number) {
    if (!this.ok()) return Infinity;
    let nextTime = this.nextSample > t ? this.nextSample : this.nextSample + 1 / this.fs;
    const consider = (candidate: number) => { if (candidate > t && candidate < nextTime) nextTime = candidate; };
    for (const output of this.outs) {
      consider(output.edge.nextBreakpoint(t));
      if (output.mode.k === 'pwm') { const [riseTime, fallTime] = windowOf(output.mode.cfg, output.mode.start); consider(riseTime); consider(fallTime); consider(output.mode.start + 1 / output.mode.cfg.freq); }
    }
    for (const timer of this.timers) consider(timer.next);
    for (const adc of this.adcs) if (adc.mode.k !== 'sync') consider(adc.mode.next);
    return nextTime;
  }
  /** Device::digital: outK (the level asked for, above vhi / 2) and adcK (the last code of each input) */
  digital(samples: [string, number, number][]) {
    for (let outputIndex = 0; outputIndex < this.outs.length; outputIndex++) samples.push([outputIndex < 16 ? `out${outputIndex}` : 'outN', 1, this.outs[outputIndex].edge.target > 0.5 * this.vhi ? 1 : 0]);
    const effectiveBits = Math.min(this.bits, 32), levels = Math.pow(2, effectiveBits) - 1;
    for (let inputIndex = 0; inputIndex < this.ainLast.length; inputIndex++) samples.push([inputIndex < 16 ? `adc${inputIndex}` : 'adcN', effectiveBits, Math.round(this.ainLast[inputIndex] / this.vref * levels)]);
  }
  takeDiags() { const diags = this.diags; this.diags = []; return diags; }
  takeLog() { const logs = this.logs; this.logs = []; this.queued = 0; return logs; }
  /** Live::edit keeps the script state, clocks, timers and PWM channels (ctrl.rs take_state / give_state) */
  save() {
    return { state: this.state, inited: this.inited, nextSample: this.nextSample, t: this.t, timers: this.timers.map(timer => ({ ...timer })), comps: this.comps.map(comparator => ({ ain: comparator.ain, th: Object.assign(Object.create(Thresh.prototype), comparator.th) })),
      outs: this.outs.map(output => ({ edge: output.edge.clone(), mode: output.mode, pending: output.pending })), ainLast: this.ainLast.slice(), adcs: this.adcs.map(adc => ({ bits: adc.bits, mode: { ...adc.mode } })) };
  }
  restore(savedState: any) {
    if (!savedState || typeof savedState !== 'object' || !('inited' in savedState) || !this.ok()) return;
    this.state = savedState.state; this.inited = savedState.inited; this.nextSample = savedState.nextSample; this.t = savedState.t; this.timers = savedState.timers.map((timer: Timer) => ({ ...timer })); this.comps = savedState.comps;
    if (savedState.outs.length === this.outs.length) this.outs.forEach((output, outputIndex) => { const edge = savedState.outs[outputIndex].edge.clone(); edge.tr = output.edge.tr; output.edge = edge; output.mode = savedState.outs[outputIndex].mode; output.pending = savedState.outs[outputIndex].pending; });
    if (savedState.ainLast.length === this.ainLast.length) { this.ainLast = savedState.ainLast.slice(); this.adcs = savedState.adcs.map((adc: AdcCh) => ({ bits: adc.bits, mode: { ...adc.mode } })); }
  }
  // a step the engine turns down leaves the state as it was: it changes in accept only
  snap() { return null; }
  unsnap(_s: any) {}
}
