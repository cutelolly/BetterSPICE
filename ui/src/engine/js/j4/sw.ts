// sw: mechanical switches, crates/bs-engine/src/devices/ext/switch.rs line for line. `state` is the lever position:
// spst / dpst 1 = closed, spdt / toggle / slide / dpdt 0 = com-a and 1 = com-b, push_no / push_nc / tact4 / micro 1 = pressed
// (`pressed` is the alias while `state` is not set), reed 1 = magnet present (or b_field >= b_close, released below
// 0.6 b_close), dipN bit k = switch k + 1 on, rotary 0 .. positions - 1 joins com to p(state + 1). A value set while running
// (Sw::update) applies at the next accepted point: contacts that open start at once, on spdt / dpdt / rotary transfers the
// closing contact starts t_break later (break before make). Every closing bounces for `bounce` seconds. The contacts are
// common.rs Contact (log-linear in R over T_EDGE = 1 us, exact breakpoints at both ends). W_RATING once when a contact's
// current is above imax.
import type { BscPart } from '../../types';
import { Dev, nv, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, has, Contact } from '../j1/common';
import { rating, type Wd } from './bcommon';

const VARIANTS = ['spst', 'spdt', 'toggle', 'slide', 'dpst', 'dpdt', 'push_no', 'push_nc', 'tact4', 'micro', 'reed', 'dip1', 'dip2', 'dip3', 'dip4',
  'dip5', 'dip6', 'dip7', 'dip8', 'dip9', 'dip10', 'rotary'];
const T_EDGE = 1e-6;

/** switch.rs dip_n */
function dipN(v: string | undefined): number | null {
  if (v === undefined || !v.startsWith('dip')) return null;
  const tail = v.slice(3);
  if (!/^\+?[0-9]+$/.test(tail)) return null;
  const count = Number(tail);
  return count >= 1 && count <= 10 ? count : null;
}
/** switch.rs pin_names: the pin count of a variant */
function pinCount(v: string | undefined): number {
  const dip = dipN(v);
  if (dip !== null) return 2 * dip;
  switch (v) {
    case 'spdt': case 'toggle': case 'slide': case 'micro': return 3;
    case 'dpst': case 'tact4': return 4;
    case 'dpdt': return 6;
    case 'rotary': return 9;
    default: return 2;
  }
}
/** switch.rs positions: the number of lever states */
function positions(p: BscPart): number {
  const dip = dipN(p.variant);
  if (dip !== null) return 2 ** dip;
  if (p.variant === 'rotary') { const count = num(p, 'positions', 8); return Number.isNaN(count) ? 2 : Math.min(Math.max(Math.round(count), 2), 8); }
  return 2;
}
/** f64 as u32: NaN 0, saturating */
const u32 = (x: number) => (Number.isNaN(x) ? 0 : Math.min(Math.max(Math.trunc(x), 0), 4294967295));
/** switch.rs read_state */
function readState(p: BscPart, momentary: boolean) {
  const raw = momentary && !has(p, 'state') ? num(p, 'pressed', 0) : num(p, 'state', 0);
  // f64::round: half away from zero (the value is at least 0 here)
  return u32(Math.round(Math.max(raw, 0)));
}

/** switch.rs Rule: closed when bit k of the state is set, when the state equals v, or always (tact4's internal joins) */
type Rule = { k: 'bit'; b: number } | { k: 'eq'; v: number } | { k: 'on' };
const closedBy = (rule: Rule, state: number) => (rule.k === 'bit' ? ((state >>> rule.b) & 1) === 1 : rule.k === 'eq' ? state === rule.v : true);
interface Pole { c: Contact; rule: Rule; a: number; b: number }

class Sw extends Dev {
  spec: ParamSpec = {};
  perStep = true;
  ok = true; built = false; variant: string | undefined = undefined;
  poles: Pole[] = []; momentary = false; reed = false; bClose = 1e-3; magnet = false; state = 0; want = 0;
  tBreak = 0; bounce = 0; imax = 3; width = 1; warned = false;
  diags: Wd[] = [];
  setup() {
    const part = this.part, variantName = part.variant;
    this.loadDiags = [];
    if (variantName !== undefined && !VARIANTS.includes(variantName)) {
      this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (sw) variant ${variantName} is unknown. Allowed values: ${VARIANTS.join(', ')}.`, fix: `Set ${this.id} variant to one of ${VARIANTS.join(', ')}.` }];
      this.ok = false; this.open = true; return;
    }
    if (this.n.length !== pinCount(variantName)) {
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for sw variant ${variantName ?? 'spst'} with ${this.n.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      this.ok = false; this.open = true; return;
    }
    // a value set on a built switch is Sw::update: the lever (or the magnet with its hysteresis), bounce, ron / roff; the
    // contacts keep where they are and the change applies at the next accepted point
    if (this.built && this.ok && this.variant === variantName) { this.applyUpdate(part); return; }
    this.ok = true; this.variant = variantName;
    const pins = this.n, pinTotal = pins.length;
    this.momentary = variantName === 'push_no' || variantName === 'push_nc' || variantName === 'tact4' || variantName === 'micro';
    this.reed = variantName === 'reed';
    const lever = readState(part, this.momentary);
    const ron = num(part, 'ron', 0.02), roff = num(part, 'roff', 1e9);
    const rules: [number, number, Rule][] = [];
    let transfer = false;
    const dipSize = dipN(variantName);
    if (dipSize !== null) {
      for (let bit = 0; bit < Math.floor(pinTotal / 2); bit++) rules.push([2 * bit, 2 * bit + 1, { k: 'bit', b: bit }]);
    } else {
      switch (variantName) {
        case 'spdt': case 'toggle': case 'slide': case 'micro':
          rules.push([0, 1, { k: 'eq', v: 0 }], [0, 2, { k: 'eq', v: 1 }]); transfer = true; break;
        case 'dpst': rules.push([0, 1, { k: 'bit', b: 0 }], [2, 3, { k: 'bit', b: 0 }]); break;
        case 'dpdt':
          rules.push([0, 1, { k: 'eq', v: 0 }], [0, 2, { k: 'eq', v: 1 }], [3, 4, { k: 'eq', v: 0 }], [3, 5, { k: 'eq', v: 1 }]); transfer = true; break;
        case 'push_nc': rules.push([0, 1, { k: 'eq', v: 0 }]); break;
        case 'tact4': rules.push([0, 1, { k: 'on' }], [2, 3, { k: 'on' }], [0, 2, { k: 'bit', b: 0 }]); break;
        case 'rotary': {
          const posCount = positions(part);
          for (let pos = 1; pos < Math.min(pinTotal, posCount + 1); pos++) rules.push([0, pos, { k: 'eq', v: pos - 1 }]);
          transfer = true; break;
        }
        default: rules.push([0, 1, { k: 'bit', b: 0 }]);
      }
    }
    this.bClose = num(part, 'b_close', 1e-3);
    this.magnet = this.reed && num(part, 'b_field', 0) >= this.bClose;
    this.state = this.magnet ? 1 : lever;
    this.want = this.state;
    this.poles = rules.map(([nodeA, nodeB, rule]) => ({ c: new Contact(pins[nodeA], pins[nodeB], ron, roff, T_EDGE, closedBy(rule, this.state)), rule, a: nodeA, b: nodeB }));
    const small = (this.momentary && variantName !== 'micro') || dipSize !== null;
    this.width = dipSize !== null ? dipSize : variantName === 'rotary' ? 3 : 1;
    this.tBreak = transfer ? num(part, 't_break', 1e-3) : 0;
    this.bounce = num(part, 'bounce', 0);
    this.imax = num(part, 'imax', small ? 0.05 : 3);
    this.warned = false; this.diags = [];
    this.pinI = this.n.map(() => 0);
    this.built = true;
  }
  /** Sw::update */
  applyUpdate(part: BscPart): number {
    const lever = readState(part, this.momentary);
    if (this.reed) {
      const field = num(part, 'b_field', 0);
      this.bClose = num(part, 'b_close', 1e-3);
      if (field >= this.bClose) this.magnet = true;
      else if (field < 0.6 * this.bClose) this.magnet = false;
    }
    this.want = this.magnet ? 1 : lever;
    this.bounce = num(part, 'bounce', 0);
    const ron = num(part, 'ron', 0.02), roff = num(part, 'roff', 1e9);
    for (const pole of this.poles) pole.c.setR(ron, roff);
    return 0;
  }
  stampA(c: Ctx) { if (this.ok) for (const pole of this.poles) pole.c.stamp(c); }
  accept(c: Ctx) {
    if (!this.ok) return;
    const t = c.t;
    if (!this.warned) {
      for (const pole of this.poles) {
        // Contact::current_at: at the solution and this time
        const vAtA = nv(c, pole.c.a), iContact = Math.abs((vAtA - nv(c, pole.c.b)) * pole.c.gx(t, vAtA)[0]);
        if (iContact > this.imax) { this.warned = true; this.diags.push(rating(this.id, 'contact current', iContact, 'A', 'imax', this.imax, t)); break; }
      }
    }
    let ch = false;
    if (this.want !== this.state) {
      this.state = this.want;
      const stateValue = this.state;
      for (const pole of this.poles) {
        const closed = closedBy(pole.rule, stateValue);
        if (c.dc) pole.c.setNow(closed);
        else if (closed !== pole.c.closed()) {
          if (closed) pole.c.go(t + this.tBreak, true, this.bounce);
          else pole.c.go(t, false, 0);
        }
      }
      ch = true;
    }
    for (const pole of this.poles) if (pole.c.accept(t)) ch = true;
    if (ch) this.changed = true;
    this.pins(c);
  }
  pins(c: Ctx) {
    const out = this.n.map(() => 0);
    for (const pole of this.poles) { const i = pole.c.current(c); out[pole.a] += i; out[pole.b] -= i; }
    this.pinI = out;
  }
  nextBreakpoint(t: number) {
    let earliest = Infinity;
    for (const pole of this.poles) earliest = Math.min(earliest, pole.c.nextBreakpoint(t));
    return earliest;
  }
  // switch.rs has no save / restore: an edit rebuilds the switch at the lever of its parameters, the contacts at rest
  takeDiags() { const d = this.diags; this.diags = []; return d; }
  extra() { return { state: this.state }; }
}

export const DEVICES: Record<string, DevCtor> = { sw: Sw };
export const DISCRETE = ['sw'];
/** switch.rs dc_info: the dip and dpst pairs, the two dpdt poles, else every pin */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'sw') return null;
  const pinTotal = part.pins.length, variantName = part.variant;
  if (dipN(variantName) !== null || variantName === 'dpst') return Array.from({ length: Math.floor(pinTotal / 2) }, (_, index) => [2 * index, 2 * index + 1]);
  if (variantName === 'dpdt') return [[0, 1, 2], [3, 4, 5]];
  return [Array.from({ length: pinTotal }, (_, pin) => pin)];
}
