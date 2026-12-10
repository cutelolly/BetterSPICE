// loadsw: the load switch IC, crates/bs-engine/src/devices/ext/power.rs LoadSw line for line (variants loadsw: VIN VOUT ON
// GND, efuse: VIN VOUT EN ILIM GND, ideal_diode: IN OUT CE GND, hiside: IN OUT ON GND). The pass element is a block
// (FdBlock): while it turns on the output follows s V(IN) (s the smoothstep edge over t_rise, a linear voltage ramp through
// gon = 1 / ron), then it is ron, with no reverse current and a 1 nS leak. The efuse holds ILIM at 1 V through 1 kOhm and
// limits the current to k_ilim / R(ILIM), and after t_flt in the limit it trips off until ON is taken low. The ideal diode
// conducts only forward (V(IN) > V(OUT) + 20 mV, a sigmoid of 5 mV). ON above von (relative to GND) is located as an event;
// the quick output discharge (qod, not on the ideal diode) is 100 ohm from VOUT to GND while off.
import type { BscPart } from '../../types';
import { Dev, Edge, nv, stG, fdStamp, sigmoid, smin2, smax2, type Ctx, type FdOut, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num } from '../j1/common';

const VARIANTS = ['loadsw', 'efuse', 'ideal_diode', 'hiside'];
const PINS: Record<string, string[]> = {
  loadsw: ['VIN', 'VOUT', 'ON', 'GND'], efuse: ['VIN', 'VOUT', 'EN', 'ILIM', 'GND'], ideal_diode: ['IN', 'OUT', 'CE', 'GND'], hiside: ['IN', 'OUT', 'ON', 'GND'],
};
const enum K { Plain, Efuse, Ideal }
interface LswP { kind: K; gon: number; kIlim: number; ilim: number }

/** power.rs lsw_i: the currents into [VIN, VOUT, ILIM] at turn-on fraction s */
function lswI(cfg: LswP, blend: number, volts: ArrayLike<number>, cur: FdOut) {
  const vIn = volts[0], vOut = volts[1], vIlim = volts[2];
  const wSmooth = 1e-4;
  let iPass = smax2(cfg.gon * (blend * vIn - vOut), 0, wSmooth) - smax2(0, 0, wSmooth) + 1e-9 * (vIn - vOut);
  if (cfg.kind === K.Efuse) {
    cur[2] = (vIlim - 1) / 1e3;
    const iLimit = cfg.kIlim * smax2(1 - vIlim, 0, 1e-4) / (1e3 * smax2(vIlim, 1e-3, 1e-4));
    const width = 1e-3 * Math.max(iLimit, 1e-6);
    iPass = smin2(iPass, iLimit, width);
  } else if (cfg.kind === K.Ideal) {
    iPass *= sigmoid((vIn - vOut - 0.02) / 0.005);
    cur[2] = 0;
  } else cur[2] = 0;
  cur[0] = iPass;
  cur[1] = -iPass;
}

class LoadSw extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  ok = true; built = false;
  pv: LswP = { kind: K.Plain, gon: 1 / 0.03, kIlim: 1e5, ilim: 2 };
  /** block pins VIN, VOUT, ILIM (-1 none), the control and GND pins */
  bp = [0, 1, -1]; ctl = 2; gnd = 3;
  edge = new Edge(0, 1e-3); von = 1; qod = true; tAcc = 0; on = false; inLimitSince: number | null = null; tFlt = 1e-3; tripped = false;
  fv = [0, 0, 0];
  setup() {
    const part = this.part, variant = part.variant ?? 'loadsw';
    this.ok = VARIANTS.includes(variant) && this.n.length === PINS[variant].length;
    if (!this.ok) {
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for loadsw variant ${variant} with ${this.n.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      this.open = true; return;
    }
    // a value set on a built part rebuilds it with its state (live.rs set_param: LoadSw has no update)
    const prev = this.built ? this.save() : null;
    const names = PINS[variant], pinIndexOf = (name: string) => names.indexOf(name);
    const kind = variant === 'efuse' ? K.Efuse : variant === 'ideal_diode' ? K.Ideal : K.Plain;
    this.pv = { kind, gon: 1 / num(part, 'ron', 0.03), kIlim: num(part, 'k_ilim', 1e5), ilim: num(part, 'ilim', 2) };
    const vIn = pinIndexOf('VIN') >= 0 ? pinIndexOf('VIN') : pinIndexOf('IN'), vOut = pinIndexOf('VOUT') >= 0 ? pinIndexOf('VOUT') : pinIndexOf('OUT');
    this.bp = [vIn, vOut, pinIndexOf('ILIM')];
    this.ctl = pinIndexOf('ON') >= 0 ? pinIndexOf('ON') : pinIndexOf('EN') >= 0 ? pinIndexOf('EN') : pinIndexOf('CE');
    this.gnd = pinIndexOf('GND');
    this.edge = new Edge(0, num(part, 't_rise', 1e-3));
    this.von = num(part, 'von', 1);
    this.qod = num(part, 'qod', 1) >= 0.5 && kind !== K.Ideal;
    this.tAcc = 0; this.on = false; this.inLimitSince = null; this.tFlt = num(part, 't_flt', 1e-3); this.tripped = false;
    if (prev) this.restore(prev);
    this.built = true;
  }
  node(pin: number) { return pin < 0 ? 0 : this.n[pin]; }
  nodes() { return [this.node(this.bp[0]), this.node(this.bp[1]), this.node(this.bp[2])]; }
  onLevel(c: Ctx) { return nv(c, this.n[this.ctl]) - nv(c, this.n[this.gnd]) > this.von; }
  stampNL(c: Ctx) {
    if (!this.ok) return;
    const blend = this.edge.value(c.t), cfg = this.pv, nodes = this.nodes(), volts = this.fv;
    for (let j = 0; j < 3; j++) volts[j] = nv(c, nodes[j]);
    fdStamp(c, nodes, volts, (vd, iv) => lswI(cfg, blend, vd, iv));
    // quick output discharge 100 ohm while off
    if (this.qod) stG(c, this.n[this.bp[1]], this.n[this.gnd], (1 - blend) / 100 + 1e-12);
  }
  event(c: Ctx) { return this.ok && !c.dc && this.onLevel(c) !== this.on; }
  accept(c: Ctx) {
    if (!this.ok) return;
    this.tAcc = c.t;
    const level = this.onLevel(c);
    let changed = false;
    if (level !== this.on) {
      this.on = level;
      if (!level) this.tripped = false;
      changed = true;
    }
    // efuse thermal shutdown after t_flt in current limit
    if (this.pv.kind === K.Efuse && this.on && !this.tripped) {
      const blend = this.edge.value(c.t), nodes = this.nodes(), volts = nodes.map(node => nv(c, node)), cur = [0, 0, 0];
      lswI(this.pv, blend, volts, cur);
      const limiting = cur[0] < 0.95 * this.pv.gon * (volts[0] - volts[1]) && blend > 0.99;
      if (limiting && this.inLimitSince === null) this.inLimitSince = c.t;
      else if (limiting && c.t - this.inLimitSince! > this.tFlt) { this.tripped = true; changed = true; }
      else if (!limiting) this.inLimitSince = null;
    }
    const target = this.on && !this.tripped ? 1 : 0;
    if (this.edge.target !== target) {
      if (c.dc) { this.edge = new Edge(target, this.edge.tr); this.edge.t0 = -1; } else this.edge.go(c.t, target);
      changed = true;
    }
    if (changed) this.changed = true;
    this.pins(c);
  }
  pins(c: Ctx) {
    const pinCurrents = this.n.map(() => 0), blend = this.edge.value(this.tAcc), nodes = this.nodes(), volts = nodes.map(node => nv(c, node)), cur = [0, 0, 0];
    lswI(this.pv, blend, volts, cur);
    pinCurrents[this.bp[0]] += cur[0]; pinCurrents[this.bp[1]] += cur[1];
    if (this.bp[2] >= 0) pinCurrents[this.bp[2]] += cur[2];
    if (this.qod) {
      const iQod = (nv(c, this.n[this.bp[1]]) - nv(c, this.n[this.gnd])) * ((1 - blend) / 100 + 1e-12);
      pinCurrents[this.bp[1]] += iQod; pinCurrents[this.gnd] -= iQod;
    }
    this.pinI = pinCurrents;
  }
  nextBreakpoint(time: number) { return this.ok ? this.edge.nextBreakpoint(time) : Infinity; }
  /** power.rs save: an eFuse that tripped stays off across a topology edit */
  save() { return this.ok ? [this.on ? 1 : 0, this.tripped ? 1 : 0, this.inLimitSince ?? -1, this.edge.from, this.edge.target, this.edge.t0] : null; }
  restore(saved: any) {
    if (!this.ok || !Array.isArray(saved) || saved.length < 6) return;
    this.on = saved[0] !== 0; this.tripped = saved[1] !== 0; this.inLimitSince = saved[2] >= 0 ? saved[2] : null;
    const edge = new Edge(0, this.edge.tr); edge.from = saved[3]; edge.target = saved[4]; edge.t0 = saved[5]; this.edge = edge;
  }
  extra() { return this.ok ? { on: this.edge.target, fault: this.tripped ? 1 : 0 } : null; }
}

export const DEVICES: Record<string, DevCtor> = { loadsw: LoadSw };
export const DISCRETE = ['loadsw'];
/** power.rs dc_info: every pin in one group (no PG, NC or BST on a load switch) */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'loadsw') return null;
  const names = PINS[part.variant ?? 'loadsw'] ?? PINS.loadsw, n = Math.min(part.pins.length, names.length);
  return [Array.from({ length: n }, (_, pin) => pin)];
}
