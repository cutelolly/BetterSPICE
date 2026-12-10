// ssr (dc / photomos / ac): the solid-state relay of crates/bs-engine/src/devices/ext/ssr.rs Ssr, line for line. The input
// is an LED (n 2, vf at 10 mA) whose current switches the command with hysteresis (on at if_on, off below if_off, the
// crossings located as events) after t_on / t_off. dc: a contact out1 -> out2 (ron / roff over T_EDGE, log-linear) with the
// body diode out2 -> out1 (is 1 pA, n 1.3). photomos: the contact alone. ac: the triac core, fired only while |v| < vzc
// (zero cross), held until |i| < ih with the command off. W_RATING once when the load current passes imax.
import type { BscPart } from '../../types';
import { Dev, nv, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, CLed, Contact } from '../j1/common';
import { rating, type Wd } from '../j4/bcommon';
import { Triac, LedCmd, led, T_EDGE, variantErr } from './common-b';

const VARIANTS = ['dc', 'ac', 'photomos'];

class Ssr extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  ok = true; input!: LedCmd; contact: Contact | null = null; body: CLed | null = null; tr: Triac | null = null;
  imax = 2; warned = false; built = false;
  diags: Wd[] = [];
  setup() {
    const part = this.part, variant = part.variant, nets = this.n;
    const prev = this.built && this.ok ? this.save() : null;
    this.loadDiags = [];
    if (variant !== undefined && !VARIANTS.includes(variant)) { this.loadDiags = [variantErr(this.id, 'ssr', variant, VARIANTS)]; this.ok = false; this.open = true; return; }
    if (nets.length !== 4) { this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for ssr with ${nets.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }]; this.ok = false; this.open = true; return; }
    this.ok = true;
    const ifOn = num(part, 'if_on', 5e-3);
    this.input = new LedCmd(led(nets[0], nets[1], num(part, 'vf', 1.2), 10e-3, 2), ifOn, num(part, 'if_off', 0.4 * ifOn), num(part, 't_on', 1e-4), num(part, 't_off', 1e-4));
    const ron = num(part, 'ron', 0.1);
    this.contact = null; this.body = null; this.tr = null;
    if (variant === 'ac') this.tr = new Triac(nets[2], nets[3], ron, num(part, 'roff', 1e6), num(part, 'vtm', 1), num(part, 'ih', 50e-3), num(part, 'vzc', 15));
    else {
      this.contact = new Contact(nets[2], nets[3], ron, num(part, 'roff', 1e7), T_EDGE, false);
      if (variant !== 'photomos') this.body = new CLed(nets[3], nets[2], 1e-12, 1.3);
    }
    this.imax = num(part, 'imax', 2);
    this.warned = false;
    this.pinI = [0, 0, 0, 0];
    if (prev) this.restore(prev);
    this.built = true;
  }
  /** the output current out1 -> out2 at the solution, the blend at time t (the last accepted one for null) */
  outI(c: Ctx, time: number | null): number {
    if (this.tr) return time === null ? this.tr.current(c) : this.tr.currentAt(c, time);
    const ctlContact = this.contact!, vA = nv(c, ctlContact.a), iContact = time === null ? ctlContact.current(c) : (vA - nv(c, ctlContact.b)) * ctlContact.gx(time, vA)[0];
    return this.body ? iContact - this.body.current(c) : iContact;
  }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    this.input.led.stamp(c);
    if (this.tr) this.tr.stamp(c);
    else { this.contact!.stamp(c); this.body?.stamp(c); }
  }
  limitLoad(c: Ctx, _pred: boolean) {
    if (!this.ok) return false;
    let limited = this.input.led.limit(c);
    if (this.body && this.body.limit(c)) limited = true;
    return limited;
  }
  converged(c: Ctx) { return !this.ok || (this.input.led.converged(c) && (!this.body || this.body.converged(c))); }
  event(c: Ctx) {
    if (!this.ok || c.dc) return false;
    return this.input.event(c) || (this.tr !== null && this.tr.event(c, c.t, this.input.cmd));
  }
  accept(c: Ctx) {
    if (!this.ok) return;
    const time = c.t, dcOp = !!c.dc;
    if (!this.warned) {
      const iLoad = Math.abs(this.outI(c, time));
      if (iLoad > this.imax) { this.warned = true; this.diags.push(rating(this.id, 'load current', iLoad, 'A', 'imax', this.imax, time)); }
    }
    let changed = this.input.accept(c, time, dcOp);
    const command = this.input.cmd;
    if (this.tr) { if (this.tr.accept(c, time, command, dcOp)) changed = true; }
    else {
      const ctlContact = this.contact!;
      if (ctlContact.closed() !== command) { if (dcOp) ctlContact.setNow(command); else ctlContact.go(time, command, 0); changed = true; }
      if (ctlContact.accept(time)) changed = true;
    }
    if (changed) this.changed = true;
    const iLed = this.input.led.current(c), iOut = this.outI(c, null);
    this.pinI = [iLed, -iLed, iOut, -iOut];
  }
  nextBreakpoint(time: number) {
    if (!this.ok) return Infinity;
    const breakpoint = this.input.nextBreakpoint(time);
    return Math.min(breakpoint, this.tr ? this.tr.nextBreakpoint(time) : this.contact!.nextBreakpoint(time));
  }
  on() { return this.tr ? this.tr.on() : this.contact!.closed(); }
  /** a turned-down step goes back to the junctions' load points before it */
  snap() { return this.ok ? [this.input.led.vd, this.body ? this.body.vd : 0] : null; }
  unsnap(snapshot: any) { if (this.ok && snapshot) { this.input.led.vd = snapshot[0]; if (this.body) this.body.vd = snapshot[1]; } }
  save() {
    if (!this.ok) return null;
    const saved = [this.warned ? 1 : 0];
    this.input.saveInto(saved);
    if (this.tr) this.tr.saveInto(saved); else saved.push(this.contact!.closed() ? 1 : 0);
    return saved;
  }
  restore(saved: any) {
    if (!this.ok || !Array.isArray(saved) || saved.length < 6) return;
    this.warned = saved[0] !== 0;
    this.input.restoreFrom(saved, 1);
    if (this.tr) this.tr.restoreFrom(saved, 5); else this.contact!.setNow(saved[5] !== 0);
  }
  takeDiags() { const diags = this.diags; this.diags = []; return diags; }
  extra() { return this.ok ? { state: this.on() ? 1 : 0 } : null; }
}

export const DEVICES: Record<string, DevCtor> = { ssr: Ssr };
export const DISCRETE: string[] = ['ssr'];
/** ssr.rs dc_info: the input pair and the output pair */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type === 'ssr' ? [[0, 1], [2, 3]] : null;
}
