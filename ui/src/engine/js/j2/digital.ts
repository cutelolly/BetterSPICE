// The logic-analyzer channels of the JS live engine, as the WASM engine gives them (engine.rs digital_names, record_digital;
// live.rs digital_channels, take_digital; bs-wasm digitalChannels, takeDigital): every part with digital values (Rust
// Device::digital) has channels "<part id>.<name>" of a width (1 for a bit, else a bus), fixed at load; the values are
// recorded at the start (every channel), after every accepted step and after a debugger command (the ones that changed),
// and drained by takeDigital as { t, ch, value } with NaN for an unknown value.
// A part of this engine gives its values with a method digital(out) (j2 parts: mcu, its GPIO block, ctrl, display, fsm,
// dac, ws2812); the devices.ts types whose Rust parts have channels are read here (logic.rs Logic, mixed.rs PwmGen,
// ics.rs Comparator and Timer555, digital.rs Chip for gate, thermal.rs Fuse and ThermR for pptc) and so are the ports of J1
// and J4 that have channels in Rust (logic, relay, amux, pwmctl, ledctl, vco, can, hbridge2, sw, pfd, divider, hbridge,
// gatedrv, pir / ultrasonic / touch, xo).
import type { Dev } from '../devices';

/** [name, width, value]: value NaN = unknown (Rust DigitalValue::UNKNOWN) */
export type DigOut = [string, number, number][];
const b = (value: unknown) => (value ? 1 : 0);
/** a part whose load gave an error (it is not built in Rust, so it has no channels); a warning keeps them */
const bad = (device: Dev) => device.loadDiags.some(diagnostic => diagnostic.severity !== 'warning');
const LOGIC = new Set(['not', 'and', 'or', 'nand', 'nor', 'xor']);
const FLOPS = new Set(['dff', 'jkff', 'tff', 'dlatch', 'srlatch']);

/** Device::digital of a part, false when it has none. */
export function digitalOf(device: Dev, channels: DigOut): boolean {
  const digitalMethod = (device as unknown as { digital?: (output: DigOut) => void }).digital;
  if (typeof digitalMethod === 'function') { digitalMethod.call(device, channels); return true; }
  const deviceFields = device as unknown as Record<string, any>, type = device.part.type;
  // subckt.rs Equiv (j6/subckt.ts, its part the equivalent's): one unit's channels as they are, several units' with the
  // unit number after each name
  if (Array.isArray(deviceFields.units) && deviceFields.units.length && Array.isArray(deviceFields.units[0]) && deviceFields.units[0][0]?.part) {
    if (bad(device)) return false;
    if (deviceFields.units.length === 1) return digitalOf(deviceFields.units[0][0], channels);
    const initialCount = channels.length;
    deviceFields.units.forEach(([unit]: [Dev], unitIndex: number) => { const unitChannels: DigOut = []; digitalOf(unit, unitChannels); for (const [name, width, value] of unitChannels) channels.push([`${name}${unitIndex + 1}`, width, value]); });
    return channels.length > initialCount;
  }
  if (LOGIC.has(type)) { channels.push(['out', 1, b(deviceFields.out?.[0])]); return true; }
  if (FLOPS.has(type)) { channels.push(['q', 1, b(deviceFields.out?.[0])]); return true; }
  switch (type) {
    case 'counter4': channels.push(['q', 4, Number(deviceFields.state) & 15]); return true;
    case 'pwmgen': case 'comparator': channels.push(['out', 1, b(deviceFields.high)]); return true;
    case 'timer555': channels.push(['q', 1, b(deviceFields.q)]); return true;
    case 'fuse': channels.push(['blown', 1, b(deviceFields.blown)]); return true;
    // thermal.rs ThermR (a pptc only): tripped while R at the last linearisation temperature (t_last, the solve's own,
    // not the accepted one) is above 100 r_ref, r_ref the post-trip one after the first trip
    case 'pptc':
      if (deviceFields.pptc === null || deviceFields.pptc === undefined || typeof deviceFields.r !== 'function' || !deviceFields.law) return false;
      channels.push(['tripped', 1, b(deviceFields.r(deviceFields.tLast)[0] > 100 * deviceFields.pptc)]); return true;
    case 'gate': channels.push(['in', Math.min(64, Number(deviceFields.nin) || 1), Number(deviceFields.lv) || 0], ['out', 1, Number(deviceFields.outNow) || 0]); return true;
    // the ports of J1 (j1/) and J4 (j4/), read from their fields: digital.rs Chip, relay.rs Relay, amux.rs Amux, ctrl_pwm.rs
    // PwmCtl (pwmctl, ledctl), blocks.rs Vco, iface.rs Can, power2.rs Hbridge2
    case 'logic':
      if (!deviceFields.ok || !Array.isArray(deviceFields.ins) || !Array.isArray(deviceFields.outs)) return false;
      channels.push(['in', Math.min(64, deviceFields.ins.length), Number(deviceFields.lv) || 0], ['out', Math.min(64, deviceFields.outs.length), Number(deviceFields.outNow) || 0]); return true;
    case 'relay': case 'relay_latch':
      if (typeof deviceFields.driven !== 'function' || typeof deviceFields.uiState !== 'function' || !deviceFields.ok) return false;
      channels.push(['coil', 1, b(deviceFields.driven())], ['state', 1, b(deviceFields.uiState() > 0.5)]); return true;
    case 'amux':
      if (!deviceFields.ok || !Array.isArray(deviceFields.secs)) return false;
      deviceFields.secs.forEach((section: { cur: number | null }, sectionIndex: number) => channels.push([deviceFields.secs.length === 1 ? 'ch' : `ch${sectionIndex}`, 5, section.cur ?? 31]));
      return true;
    case 'pwmctl': case 'ledctl':
      if (!deviceFields.gate || typeof deviceFields.gate.high !== 'function' || device.loadDiags.length) return false;
      channels.push(['gate', 1, b(deviceFields.gate.high())], ['run', 1, b(deviceFields.run)]); return true;
    case 'vco': if (device.loadDiags.length) return false; channels.push(['out', 1, b(deviceFields.high)]); return true;
    case 'can': if (typeof deviceFields.bits !== 'number' || device.loadDiags.length) return false; channels.push(['dominant', 1, b(deviceFields.bits & 4)]); return true;
    case 'hbridge2': if (!deviceFields.ok || !Array.isArray(deviceFields.ins) || device.loadDiags.length) return false; channels.push(['in', deviceFields.ins.length, Number(deviceFields.lv) || 0]); return true;
    // switch.rs Sw, blocks.rs Pfd and Divider, ctrl.rs Hbridge and GateDrv, modules.rs Module, osc.rs Xo (J4's j4/ ports)
    case 'sw': if (!deviceFields.ok || typeof deviceFields.width !== 'number') return false; channels.push(['state', deviceFields.width, deviceFields.width === 1 ? b(deviceFields.state !== 0) : Number(deviceFields.state) || 0]); return true;
    case 'pfd': if (!deviceFields.up?.edge || !deviceFields.dn?.edge || bad(device)) return false; channels.push(['up', 1, b(deviceFields.up.edge.target > 0)], ['dn', 1, b(deviceFields.dn.edge.target > 0)]); return true;
    case 'divider': if (typeof deviceFields.high !== 'function' || !deviceFields.out || bad(device)) return false; channels.push(['out', 1, b(deviceFields.high())]); return true;
    case 'hbridge': if (!deviceFields.ok || !Array.isArray(deviceFields.lv) || bad(device)) return false; channels.push(['in1', 1, b(deviceFields.lv[0])], ['in2', 1, b(deviceFields.lv[1])]); return true;
    case 'gatedrv': {
      if (!deviceFields.ok || !Array.isArray(deviceFields.outs) || !deviceFields.outs.length || bad(device)) return false;
      const names = deviceFields.outs.length === 2 ? ['ho', 'lo'] : deviceFields.outs[0][2] ? ['ho'] : ['out'];
      deviceFields.outs.forEach((output: [{ high: () => boolean }, number, boolean], outputIndex: number) => channels.push([names[outputIndex], 1, b(output[0].high())]));
      return true;
    }
    case 'pir': case 'ultrasonic': case 'touch': if (!deviceFields.ok || !deviceFields.lvl || bad(device)) return false; channels.push(['out', 1, b(deviceFields.lvl.target > 0.5)]); return true;
    case 'xo': if (!deviceFields.edge || bad(device)) return false; channels.push(['out', 1, b(deviceFields.running && deviceFields.edge.target > 0.5)]); return true;
  }
  return j6Digital(device, deviceFields, type, channels);
}

/** The channels of J6's ports (j6/), read from their fields as each Rust part's Device::digital gives them (beta hunt HM2-4:
 *  none of them had a channel): ctrl_uc.rs Uc384x, prot.rs Thyristor, ssr.rs Ssr, opto.rs Opto, power2.rs Charger, mech.rs
 *  Encoder and Solenoid, iface.rs LvlShift / Rs485 / Rs232 / Isolator, sensors.rs Hall, blocks.rs Adc / Sh / Deadtime / Uvlo /
 *  Ocp, analog.rs Timer556, ctrl.rs Supervisor, motors.rs Bldc, modules.rs PdmMic, models_b.rs Irrx (subckt.rs Equiv in digitalOf). */
function j6Digital(device: Dev, deviceFields: Record<string, any>, type: string, channels: DigOut): boolean {
  if (deviceFields.ok === false || bad(device)) return false;
  switch (type) {
    case 'uc384x': if (!deviceFields.eo) return false; channels.push(['out', 1, b(deviceFields.eo.target > 0.5)], ['run', 1, b(deviceFields.run)]); return true;
    case 'scr': case 'triac': case 'diac': case 'gdt': if (!deviceFields.th?.main) return false; channels.push(['on', 1, b(deviceFields.th.main.on())]); return true;
    case 'ssr': if (typeof deviceFields.on !== 'function' || !deviceFields.input) return false; channels.push(['state', 1, b(deviceFields.on())]); return true;
    case 'opto':
      if (!deviceFields.out) return false;
      if (deviceFields.out.kind === 'triac') { channels.push(['state', 1, b(deviceFields.out.tr.on())]); return true; }
      if (deviceFields.out.kind === 'logic') { channels.push(['out_low', 1, b(deviceFields.out.on)]); return true; }
      return false;
    // power2.rs ChgState::Charging (j6/power2.ts const enum Chg: Off 0, Charging 1, Done 2)
    case 'charger': if (typeof deviceFields.st !== 'number' || !deviceFields.pv) return false; channels.push(['charging', 1, b(deviceFields.st === 1)]); return true;
    case 'encoder': if (!deviceFields.a?.closed || !deviceFields.b?.closed) return false; channels.push(['A', 1, b(deviceFields.a.closed())], ['B', 1, b(deviceFields.b.closed())]); return true;
    case 'solenoid': if (typeof deviceFields.x !== 'number' || typeof deviceFields.stroke !== 'number') return false; channels.push(['in', 1, b(deviceFields.x > 0.5 * deviceFields.stroke)]); return true;
    case 'lvlshift': if (!Array.isArray(deviceFields.ch) || !deviceFields.ch.length) return false; channels.push(['io', 2 * deviceFields.ch.length + 1, Number(deviceFields.bits) || 0]); return true;
    case 'rs485': if (typeof deviceFields.bits !== 'number' || !deviceFields.ro) return false; channels.push(['RO', 1, b((deviceFields.bits & 8) === 8)]); return true;
    case 'rs232': if (typeof deviceFields.bits !== 'number' || !deviceFields.vp) return false; channels.push(['in', 4, deviceFields.bits]); return true;
    case 'isolator': if (!Array.isArray(deviceFields.chans) || !deviceFields.chans.length) return false; channels.push(['in', deviceFields.chans.length, deviceFields.bits & 0xff]); return true;
    case 'hall': if (typeof deviceFields.kind !== 'string' || deviceFields.kind === 'linear') return false; channels.push(['out_low', 1, b(deviceFields.on)]); return true;
    case 'adc':
      if (typeof deviceFields.code !== 'number' || !deviceFields.built) return false;
      channels.push(['d', Math.min(64, deviceFields.bits), deviceFields.code]);
      if (deviceFields.sd) channels.push(['bs', 1, b(deviceFields.bit)]);
      return true;
    case 'sh': if (!deviceFields.ctrl || !deviceFields.track) return false; channels.push(['track', 1, b(deviceFields.ctrl.state)]); return true;
    case 'deadtime': if (!deviceFields.a?.edge || !deviceFields.b?.edge) return false; channels.push(['outA', 1, b(deviceFields.a.edge.target > 0)], ['outB', 1, b(deviceFields.b.edge.target > 0)]); return true;
    case 'uvlo': if (!deviceFields.th || !deviceFields.out) return false; channels.push(['ok', 1, b(deviceFields.th.state)]); return true;
    case 'ocp': if (!deviceFields.out) return false; channels.push(['fault', 1, b(deviceFields.fault)]); return true;
    // analog.rs Timer556: both halves' Timer555 channels, one after the other (the same names twice, as Rust)
    case 'timer556': { if (!deviceFields.a || !deviceFields.b) return false; const initialCount = channels.length; digitalOf(deviceFields.a, channels); digitalOf(deviceFields.b, channels); return channels.length > initialCount; }
    case 'supervisor': if (!deviceFields.out || typeof deviceFields.out.high !== 'function') return false; channels.push(['out', 1, b(deviceFields.out.high())]); return true;
    case 'bldc': if (!Array.isArray(deviceFields.halls) || !deviceFields.halls.length) return false; channels.push(['hall', 3, Number(deviceFields.hallBits) || 0]); return true;
    case 'mic': if (device.part.variant !== 'mems_pdm' || !deviceFields.drive) return false; channels.push(['data', 1, b(deviceFields.bit)]); return true;
    case 'irrx': if (!deviceFields.lvl) return false; channels.push(['out', 1, b(deviceFields.lvl.target > 0.5)]); return true;
  }
  return false;
}

/** The channels of a loaded circuit and the edges recorded since the last take. */
export class DigitalLog {
  names: { name: string; width: number; part: string }[] = [];
  devs: Dev[] = [];
  last: number[] = [];
  t: number[] = []; ch: number[] = []; value: number[] = [];
  private buf: DigOut = [];
  /** the parts' channels, fixed from here (engine.rs Engine::new) */
  constructor(devs: Dev[]) {
    for (const device of devs) {
      this.buf.length = 0;
      if (!digitalOf(device, this.buf) || !this.buf.length) continue;
      this.devs.push(device);
      for (const [name, width] of this.buf) this.names.push({ name: `${device.id}.${name}`, width: width, part: device.id });
    }
  }
  /** engine.rs record_digital: every value on the first call, else the ones that changed */
  record(time: number) {
    if (!this.devs.length) return;
    const firstRecord = this.last.length === 0;
    let channelIndex = 0;
    for (const device of this.devs) {
      this.buf.length = 0;
      digitalOf(device, this.buf);
      for (const [, , value] of this.buf) {
        if (firstRecord) { this.last.push(value); this.push(time, channelIndex, value); }
        else if (channelIndex < this.last.length && !Object.is(this.last[channelIndex], value) && !(Number.isNaN(value) && Number.isNaN(this.last[channelIndex]))) { this.last[channelIndex] = value; this.push(time, channelIndex, value); }
        channelIndex++;
      }
    }
  }
  private push(time: number, channelIndex: number, value: number) {
    // a log nobody drains (a script run without a logic analyzer) stops growing at 4 M edges
    if (this.t.length >= 4e6) return;
    this.t.push(time); this.ch.push(channelIndex); this.value.push(value);
  }
  take(): { t: Float64Array; ch: Uint32Array; value: Float64Array } {
    const result = { t: Float64Array.from(this.t), ch: Uint32Array.from(this.ch), value: Float64Array.from(this.value) };
    this.t = []; this.ch = []; this.value = [];
    return result;
  }
}
