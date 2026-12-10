// The shared pieces of J6 group B (scr, triac, diac, gdt, ssr, opto, lamp), line for line from
// crates/bs-engine/src/devices/ext/ssr.rs: the triac output core (Triac) and the LED command logic with hysteresis and
// delays (LedCmd).
import { nv, stG, stI, Edge, sigmoid, softplus, VT, type Ctx } from '../devices';
import { CLed } from '../j1/common';

/** The solution of an accepted step: `xs` is the x of the part's stamp context, the engine's iterate array, which holds the
 *  solution once the step is accepted (JsEngine hands accept and lte the solution too, and the parts that own states load
 *  once more there, as engine.rs load_states_at_solution does). Rust gives pin currents and readouts at the solution. */
export const solCtx = (ctx: Ctx, solution: Float64Array | null): Ctx => (solution && solution !== ctx.x && solution.length === ctx.x.length ? { ...ctx, x: solution } : ctx);
/** common.rs T_EDGE: the on / off blend of a contact or a triac moves over this time */
export const T_EDGE = 1e-6;
/** common.rs Led::new: a junction a -> k whose saturation current gives vf at iref (emission n) */
export const led = (anode: number, cathode: number, vForward: number, iRef: number, emission: number) => new CLed(anode, cathode, iRef / Math.exp(vForward / (emission * VT)), emission);
/** the E_PARAM of an unknown variant (common.rs variant_err) */
export function variantErr(id: string, kind: string, variant: string | undefined, allowed: string[]) {
  return { code: 'E_PARAM', message: `${id} (${kind}) variant ${variant ?? ''} is unknown. Allowed values: ${allowed.join(', ')}.`, fix: `Set ${id} variant to one of ${allowed.join(', ')}.` };
}

const W0 = 0.02;
/** ssr.rs srelu: the smooth relu of corner W0 and its slope */
const srelu = (dv: number): [number, number] => [W0 * softplus(dv / W0), sigmoid(dv / W0)];

/** ssr.rs Triac: a bidirectional thyristor output between nodes a (MT2) and b (MT1), i = v / roff + w(s) f(v) with
 *  f(v) = (sp(v - vtm) - sp(-v - vtm)) / ron and w(s) = (ron / roff)^(1 - s), the on / off blend s an Edge over T_EDGE.
 *  Fires on its command (only while |v| < vzc when it has a zero-cross window), holds until |i| < ih and the command is off. */
export class Triac {
  edge = new Edge(0, T_EDGE);
  unidirectional = false;
  lratio: number;
  tAcc = 0;
  constructor(public a: number, public b: number, public ron: number, public roff: number, public vtm: number, public ih: number, public vzc: number | null) {
    this.lratio = Math.log(ron / roff);
  }
  iv(voltage: number, time: number): [number, number] {
    const blend = this.edge.value(time), weight = Math.exp((1 - blend) * this.lratio);
    const [pos, dPos] = srelu(voltage - this.vtm);
    const [neg, dNeg] = this.unidirectional ? [0, 0] : srelu(-voltage - this.vtm);
    const fwd = (pos - neg) / this.ron, dFwd = (dPos + dNeg) / this.ron;
    return [voltage / this.roff + weight * fwd, 1 / this.roff + weight * dFwd];
  }
  v(c: Ctx) { return nv(c, this.a) - nv(c, this.b); }
  /** Triac::load: linearised at the iterate, the blend at the step's time */
  stamp(c: Ctx) { const voltage = this.v(c), [current, conductance] = this.iv(voltage, c.t); stG(c, this.a, this.b, conductance); stI(c, this.a, this.b, current - conductance * voltage); }
  /** the current a -> b at the solution, the blend at the last accepted time */
  current(c: Ctx) { return this.iv(this.v(c), this.tAcc)[0]; }
  currentAt(c: Ctx, time: number) { return this.iv(this.v(c), time)[0]; }
  on() { return this.edge.target > 0.5; }
  saveInto(o: number[]) { o.push(this.edge.from, this.edge.target, this.edge.t0); }
  restoreFrom(saved: number[], offset: number) {
    if (saved.length >= offset + 3) { const edge = new Edge(0, this.edge.tr); edge.from = saved[offset]; edge.target = saved[offset + 1]; edge.t0 = saved[offset + 2]; this.edge = edge; }
  }
  canFire(c: Ctx) { return this.vzc === null || Math.abs(this.v(c)) < this.vzc; }
  /** a discrete change is due at the solution with command `cmd` */
  event(c: Ctx, time: number, command: boolean) {
    // a firing completes its turn-on before the holding current is judged
    if (this.on()) return !command && !this.edge.moving(time) && Math.abs(this.currentAt(c, time)) < this.ih;
    return command && this.canFire(c);
  }
  /** Triac::accept: true when the state changed */
  accept(c: Ctx, time: number, command: boolean, dcOp: boolean): boolean {
    const fire = !this.on() && command && (dcOp || this.canFire(c));
    const quench = this.on() && !command && (dcOp || (!this.edge.moving(time) && Math.abs(this.currentAt(c, time)) < this.ih));
    this.tAcc = time;
    if (fire || quench) {
      const to = fire ? 1 : 0;
      if (dcOp) this.edge = new Edge(to, this.edge.tr);
      else this.edge.go(time, to);
      return true;
    }
    return false;
  }
  nextBreakpoint(time: number) { return this.edge.nextBreakpoint(time); }
  setNow(onState: boolean) { this.edge = new Edge(onState ? 1 : 0, this.edge.tr); }
  snap(): [Edge, number] { return [this.edge.clone(), this.tAcc]; }
  unsnap(snapshot: [Edge, number]) { this.edge = snapshot[0].clone(); this.tAcc = snapshot[1]; }
}

/** ssr.rs LedCmd: an LED input with hysteresis (lit at if_on, dark below if_off) and turn-on / turn-off delays */
export class LedCmd {
  lit = false; cmd = false; pend: [number, boolean] | null = null;
  constructor(public led: CLed, public ifOn: number, public ifOff: number, public tOn: number, public tOff: number) {}
  saveInto(out: number[]) { const [pendTime, pendLit] = this.pend ? [this.pend[0], this.pend[1] ? 1 : 0] : [-1, 0]; out.push(this.lit ? 1 : 0, this.cmd ? 1 : 0, pendTime, pendLit); }
  restoreFrom(saved: number[], offset: number) {
    if (saved.length >= offset + 4) { this.lit = saved[offset] !== 0; this.cmd = saved[offset + 1] !== 0; this.pend = saved[offset + 2] >= 0 ? [saved[offset + 2], saved[offset + 3] !== 0] : null; }
  }
  cls(current: number) { return this.lit ? current >= this.ifOff : current >= this.ifOn; }
  event(c: Ctx) { return this.cls(this.led.current(c)) !== this.lit; }
  /** true when lit or cmd changed */
  accept(c: Ctx, time: number, dcOp: boolean): boolean {
    let changed = false;
    const litNow = this.cls(this.led.current(c));
    if (litNow !== this.lit) {
      this.lit = litNow; changed = true;
      if (dcOp) { this.cmd = litNow; this.pend = null; }
      else if (litNow === this.cmd) this.pend = null;
      else this.pend = [time + (litNow ? this.tOn : this.tOff), litNow];
    }
    if (this.pend) {
      const [pendTime, pendLit] = this.pend;
      if (time >= pendTime - 1e-15 - Math.abs(pendTime) * 1e-13) { this.cmd = pendLit; this.pend = null; changed = true; }
    }
    return changed;
  }
  nextBreakpoint(time: number) { return this.pend && this.pend[0] > time ? this.pend[0] : Infinity; }
  snap(): [boolean, boolean, [number, boolean] | null] { return [this.lit, this.cmd, this.pend ? [this.pend[0], this.pend[1]] : null]; }
  unsnap(snapshot: [boolean, boolean, [number, boolean] | null]) { [this.lit, this.cmd] = [snapshot[0], snapshot[1]]; this.pend = snapshot[2] ? [snapshot[2][0], snapshot[2][1]] : null; }
}
