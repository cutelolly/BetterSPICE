// lamp (lamp / neon): crates/bs-engine/src/devices/ext/leds.rs Lamp, line for line. lamp: an incandescent filament whose
// resistance follows its temperature, r0 (T / 300 K)^1.215 with r_hot = v_rated^2 / p_rated at 2700 K, and whose temperature
// (an internal unknown, the rise over 300 K) follows the heat balance cth dT/dt + k (T^4 - Ta^4) = v^2 / r(T), k from
// p_rated at 2700 K, cth from tau; Newton moves the temperature at most 300 K per iteration. neon: the ssr.rs triac core
// fired above v_strike (both polarities), held at v_maint behind 0.1 v_maint / i_rated until the current drops below 10 uA.
import type { BscPart } from '../../types';
import { Dev, nv, at, stG, stI, JCapState, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, clampf } from '../j1/common';
import { Triac, variantErr, solCtx } from './common-b';

const VARIANTS = ['lamp', 'neon'];
const T_AMB = 300, T_HOT = 2700;
const LAMP_ERR = (dev: Dev) => {
  const variant = dev.part.variant ?? 'lamp';
  if (!VARIANTS.includes(variant)) { dev.loadDiags = [variantErr(dev.id, 'lamp', dev.part.variant, VARIANTS)]; dev.open = true; return false; }
  if (dev.n.length !== 2) { dev.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for lamp with ${dev.n.length} pins (${dev.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }]; dev.open = true; return false; }
  return true;
};

/** the incandescent lamp */
class Lamp extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  nInternal = 1;
  ok = true; r0 = 1; kRad = 1; cth = 1; tLast = T_AMB; st = new JCapState();
  setup() {
    this.ok = LAMP_ERR(this);
    if (!this.ok) { this.nInternal = 0; return; }
    const part = this.part, vRated = num(part, 'v_rated', 12), pRated = num(part, 'p_rated', 5), rHot = vRated * vRated / pRated;
    this.kRad = pRated / (T_HOT ** 4 - T_AMB ** 4);
    const tau = num(part, 'tau', 0.05);
    this.r0 = rHot / Math.pow(T_HOT / T_AMB, 1.215);
    this.cth = tau * 4 * this.kRad * T_HOT ** 3;
  }
  get th() { return this.internal[0]; }
  r(temp: number): [number, number] {
    const clamped = clampf(temp, T_AMB * 0.5, 4000), res = this.r0 * Math.pow(clamped / T_AMB, 1.215);
    return [res, res * 1.215 / clamped];
  }
  /** the filament temperature of the iterate, moved at most 300 K from the last load */
  limitLoad(c: Ctx, _pred: boolean) {
    if (!this.ok) return false;
    let temp = T_AMB + c.x[this.th - 1], limited = false;
    const dt = temp - this.tLast;
    if (Math.abs(dt) > 300) { temp = this.tLast + 300 * Math.sign(dt); limited = true; }
    this.tLast = clampf(temp, T_AMB * 0.5, 4000);
    return limited;
  }
  stampA(c: Ctx) { if (this.ok) at(c, this.th - 1, this.th - 1, this.st.k(c) * this.cth); }
  stampZ(c: Ctx) { if (this.ok) c.z[this.th - 1] -= this.st.hist(c, this.cth * this.st.v); }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    this.xs = c.x;
    const nodeA = this.n[0], nodeB = this.n[1], th = this.th, temp = this.tLast;
    const [res, dRes] = this.r(temp), cond = 1 / res, dCond = -dRes / (res * res), voltage = nv(c, nodeA) - nv(c, nodeB);
    stG(c, nodeA, nodeB, cond);
    at(c, nodeA - 1, th - 1, voltage * dCond);
    at(c, nodeB - 1, th - 1, -voltage * dCond);
    const rise = temp - T_AMB;
    stI(c, nodeA, nodeB, -voltage * dCond * rise);
    // heat balance: cth dT/dt + k (T^4 - Ta^4) = v^2 g(T)
    const radLoss = this.kRad * (temp ** 4 - T_AMB ** 4), dRadLoss = 4 * this.kRad * temp ** 3;
    const power = voltage * voltage * cond, dPowerV = 2 * voltage * cond, dPowerT = voltage * voltage * dCond;
    at(c, th - 1, th - 1, dRadLoss - dPowerT);
    at(c, th - 1, nodeA - 1, -dPowerV);
    at(c, th - 1, nodeB - 1, dPowerV);
    c.z[th - 1] += power - dPowerV * voltage - dPowerT * rise - (radLoss - dRadLoss * rise);
  }
  converged(c: Ctx) { return !this.ok || Math.abs(T_AMB + c.x[this.th - 1] - this.tLast) < 0.1; }
  T = T_AMB; P = 0; xs: Float64Array | null = null;
  accept(c0: Ctx) {
    if (!this.ok) return;
    // the charge of the load at the solution (JsEngine loads the part once more there): cth times the rise it used
    const rise = this.tLast - T_AMB;
    if (c0.dc) { this.st.v = rise; this.st.i = 0; } else this.st.accept(c0, this.cth * rise, this.cth * this.st.v, rise);
    // the pin current and the readouts at the solution
    const sol = solCtx(c0, this.xs), temp = T_AMB + sol.x[this.th - 1], voltage = nv(sol, this.n[0]) - nv(sol, this.n[1]), res = this.r(temp)[0], current = voltage / res;
    this.pinI = [current, -current];
    this.T = temp; this.P = voltage * voltage / res;
  }
  lte(c: Ctx, o: LteRec) { if (this.ok) this.st.rec(c, o, this.cth * (this.tLast - T_AMB), this.cth * this.st.v); }
  snap() { return this.tLast; }
  unsnap(saved: any) { this.tLast = saved; }
  extra() { return this.ok ? { T: this.T, p: this.P } : null; }
}

/** the neon glow lamp */
class Neon extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  ok = true; tr!: Triac; vStrike = 90; built = false;
  setup() {
    this.ok = LAMP_ERR(this);
    if (!this.ok) return;
    const part = this.part, vMaint = num(part, 'v_maint', 60), iRated = num(part, 'i_rated', 1e-3);
    const prev = this.built ? this.tr : null;
    // maintaining voltage plus a dynamic resistance giving i_rated at 10 % above it
    this.tr = new Triac(this.n[0], this.n[1], 0.1 * vMaint / iRated, 1e10, vMaint, 10e-6, null);
    if (prev) { this.tr.edge = prev.edge.clone(); this.tr.tAcc = prev.tAcc; }
    this.vStrike = num(part, 'v_strike', 90);
    this.built = true;
  }
  cmd(c: Ctx) { return Math.abs(nv(c, this.n[0]) - nv(c, this.n[1])) > this.vStrike; }
  stampNL(c: Ctx) { if (this.ok) this.tr.stamp(c); }
  event(c: Ctx) { return this.ok && !c.dc && this.tr.event(c, c.t, this.cmd(c)); }
  accept(c: Ctx) {
    if (!this.ok) return;
    if (this.tr.accept(c, c.t, this.cmd(c), !!c.dc)) this.changed = true;
    const current = this.tr.current(c);
    this.pinI = [current, -current];
  }
  nextBreakpoint(time: number) { return this.ok ? this.tr.nextBreakpoint(time) : Infinity; }
  snap() { return null; }
  unsnap(_s: any) {}
  extra() { return this.ok ? { glow: this.tr.on() ? 1 : 0 } : null; }
}

const LampOrNeon = function (part: BscPart, nodes: number[]) { return part.variant === 'neon' ? new Neon(part, nodes) : new Lamp(part, nodes); } as unknown as DevCtor;
export const DEVICES: Record<string, DevCtor> = { lamp: LampOrNeon };
export const DISCRETE: string[] = [];
/** leds.rs dc_info: both pins in one group */
export function dcGroups(part: BscPart): number[][] | null {
  return part.type === 'lamp' ? [[0, 1]] : null;
}
