// buckic: the buck converter IC, crates/bs-engine/src/devices/ext/power.rs BuckIc line for line (variants async and
// module: VIN SW GND FB EN BST, sync: the same and PG). Averaged current mode: the SW pin sources the inductor current
// I = clamp(kp (vref - V(FB)) + C, -ilim_neg, ilim) while V(SW) stays below dmax V(IN) (the headroom a 10 S source), the
// input draws I V(SW) / V(IN) plus the I^2 ron loss, C the state of an internal integrator node (tau dC/dt = vref - V(FB),
// tau 0.5 ms, 0.05 ms in the switching form) with its anti-windup between -0.1 and 1.1 ilim. With ripple = 1 the transient
// switches at fsw instead: a clock tick turns the high side (ron_hs, VIN to SW) on, the peak current kp e + C or dmax
// turns it off, sync adds the low side (ron_ls) after the dead time and the body diodes; the operating point is the
// averaged steady state. Soft start ramps vref over ss_time after EN rises above ven_on (an EN at the operating point
// starts with the soft start done), EN has 1 MOhm to VIN, BST 1 MOhm to SW, PG is open drain (50 ohm) until
// V(FB) > 0.92 vref, the supply draws iq tanh(V / 0.2). The SW and integrator voltages are step limited (common.rs FdLim).
import type { BscPart } from '../../types';
import { Dev, Edge, nv, stG, stI, at, row, ag0, qhist, recState, fdStamp, JFdLim, smin2, smax2, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, pos } from '../j1/common';

const VARIANTS = ['async', 'sync', 'module'];
interface BuckP { ron: number; dmax: number; kp: number; ilim: number; ineg: number }
const clamp01 = (x: number) => (x > 1 ? 1 : x < 0 ? 0 : x);

/** power.rs buck_core: (switch current, duty) at the block voltages [VIN, SW, GND, C, FB] */
function buckCore(params: BuckP, enable: number, vref: number, blockVoltages: ArrayLike<number>): [number, number] {
  const vinVolt = blockVoltages[0] - blockVoltages[2], swVolt = blockVoltages[1] - blockVoltages[2], integrator = blockVoltages[3], fbVolt = blockVoltages[4] - blockVoltages[2];
  const error = vref - fbVolt, smoothWidth = 1e-4 * params.ilim;
  const commandCurrent = smin2(smax2(params.kp * error + integrator, -params.ineg, smoothWidth), params.ilim, smoothWidth);
  const headroom = 10 * (params.dmax * vinVolt - swVolt);
  const switchCurrent = enable * smax2(smin2(commandCurrent, headroom, smoothWidth), -params.ineg, smoothWidth);
  return [switchCurrent, clamp01(swVolt / Math.max(vinVolt, 0.1))];
}
/** power.rs buck_i: the averaged block's currents into [VIN, SW, GND, C, FB] */
function buckI(params: BuckP, enable: number, vref: number, blockVoltages: ArrayLike<number>, currents: { [k: number]: number }) {
  const [sourceCurrent] = buckCore(params, enable, vref, blockVoltages);
  const vinClamped = Math.max(blockVoltages[0] - blockVoltages[2], 0.1), swVolt = blockVoltages[1] - blockVoltages[2], vinRaw = blockVoltages[0] - blockVoltages[2];
  const bodyDiodeCurrent = pos(swVolt - vinRaw - 0.5, 0.05) / 0.1;
  currents[1] = -sourceCurrent + 1e-6 * swVolt + bodyDiodeCurrent;
  currents[0] = sourceCurrent * Math.max(swVolt, 0) / vinClamped + sourceCurrent * sourceCurrent * params.ron / vinClamped - bodyDiodeCurrent;
  currents[2] = -(currents[0] + currents[1]);
  const integrator = blockVoltages[3], smoothWidth = 1e-3 * params.ilim;
  currents[3] = 10 * (pos(integrator - 1.1 * params.ilim, smoothWidth) - pos(-0.1 * params.ilim - params.ineg - integrator, smoothWidth));
  currents[4] = 0;
}
/** power.rs buck_sw_i: the switching form's currents (high side sh / ron_hs, low side sl / ron_ls, the body diodes) */
function buckSwI(params: BuckP, ronLowSide: number, isSync: boolean, highSideOn: number, lowSideOn: number, blockVoltages: ArrayLike<number>, currents: { [k: number]: number }) {
  const vinVolt = blockVoltages[0] - blockVoltages[2], swVolt = blockVoltages[1] - blockVoltages[2];
  const highSideCurrent = highSideOn / params.ron * (vinVolt - swVolt), lowSideCurrent = lowSideOn / ronLowSide * swVolt;
  const bodyDiodeCurrent = pos(swVolt - vinVolt - 0.5, 0.05) / 0.1;
  const bodyLowCurrent = isSync ? pos(-swVolt - 0.5, 0.05) / 0.1 : 0;
  currents[0] = highSideCurrent - bodyDiodeCurrent;
  currents[1] = -highSideCurrent + lowSideCurrent + 1e-6 * swVolt + bodyDiodeCurrent - bodyLowCurrent;
  currents[2] = -(currents[0] + currents[1]);
  const integrator = blockVoltages[3], smoothWidth = 1e-3 * params.ilim;
  currents[3] = 10 * (pos(integrator - 1.1 * params.ilim, smoothWidth) - pos(-0.1 * params.ilim - integrator, smoothWidth));
  currents[4] = 0;
}

class BuckIc extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; perStep = true; rust = true;
  ok = true; built = false;
  pv: BuckP = { ron: 0.1, dmax: 0.95, kp: 2, ilim: 3, ineg: 0 };
  fd = new JFdLim([[1, 2], [3, 2]], 1); fdV: number[] = [0, 0, 0, 0, 0]; fdFresh = false;
  vref = 0.8; ss = 1e-3; venOn = 1.2; iq = 0.5e-3; hasPg = false; hasBst = false;
  enOn = false; tEn = 0; enE = new Edge(0, 1e-6); tAcc = 0;
  ripple = false; sync = false; tPer = 2e-6; ronLs = 0.08; dt = 2e-8;
  hs = new Edge(0, 5e-9); ls = new Edge(0, 5e-9); tTick = 0; tNext = 0; hsOn = false; tran = false;
  /** the integrator's charge tau C: the last two accepted values and the derivative at the last */
  q1 = 0; q2 = 0; c1 = 0;
  setup() {
    const part = this.part, variant = part.variant ?? 'async';
    this.ok = VARIANTS.includes(variant) && this.n.length >= 6;
    if (!this.ok) {
      this.loadDiags = [{ code: 'E_MODEL', message: `The JS live engine has no model for buckic variant ${variant} with ${this.n.length} pins (${this.id}), so it is left open.`, fix: 'Use the WASM engine or Simulate for this part type.', severity: 'warning' }];
      this.open = true; this.nInternal = 0; return;
    }
    this.nInternal = 1;
    // a value set on a built part rebuilds it with its state (live.rs set_param: a part without update rebuilds, save /
    // restore keep the converter from soft-starting again)
    const prevState = this.built ? this.save() : null;
    this.pv = { ron: num(part, 'ron_hs', 0.1), dmax: num(part, 'dmax', 0.95), kp: num(part, 'kp', 2), ilim: num(part, 'ilim', 3), ineg: num(part, 'ilim_neg', 0) };
    this.fd = new JFdLim([[1, 2], [3, 2]], 1); this.fdFresh = false;
    this.hasPg = this.n.length > 6;
    this.hasBst = this.n[5] !== this.n[1];
    this.vref = num(part, 'vref', 0.8); this.ss = num(part, 'ss_time', 1e-3); this.venOn = num(part, 'ven_on', 1.2); this.iq = num(part, 'iq', 0.5e-3);
    this.enOn = false; this.tEn = 0; this.enE = new Edge(0, 1e-6); this.tAcc = 0;
    this.ripple = num(part, 'ripple', 0) > 0.5; this.sync = variant === 'sync';
    this.tPer = 1 / num(part, 'fsw', 5e5); this.ronLs = num(part, 'ron_ls', 0.08); this.dt = num(part, 'deadtime', 2e-8);
    this.hs = new Edge(0, 5e-9); this.ls = new Edge(0, 5e-9); this.tTick = 0; this.tNext = 0; this.hsOn = false; this.tran = false;
    if (prevState) this.restore(prevState);
    this.built = true;
  }
  get dnode() { return this.internal[0] ?? 0; }
  nodes() { const nodes = this.n; return [nodes[0], nodes[1], nodes[2], this.dnode, nodes[3]]; }
  tau() { return this.ripple ? 5e-5 : 5e-4; }
  vrefAt(time: number) { return !this.enOn ? 0 : this.ss <= 0 ? this.vref : this.vref * clamp01((time - this.tEn) / this.ss); }
  /** the peak current command kp e + C */
  ipk(ctx: Ctx, time: number) {
    const nodes = this.n, error = this.vrefAt(time) - (nv(ctx, nodes[3]) - nv(ctx, nodes[2])), command = this.pv.kp * error + nv(ctx, this.dnode);
    return command > this.pv.ilim ? this.pv.ilim : command < 0 ? 0 : command;
  }
  peakReached(ctx: Ctx, time: number) {
    const nodes = this.n, highSideCurrent = this.hs.value(time) / this.pv.ron * (nv(ctx, nodes[0]) - nv(ctx, nodes[1]));
    return time >= this.tTick + 1e-7 && highSideCurrent > this.ipk(ctx, time);
  }
  /** the clock, peak-current and max-duty transitions of the switching form */
  switching(ctx: Ctx, time: number): boolean {
    const eps = 1e-15 + 1e-12 * Math.abs(time);
    if (!this.enOn) {
      const changed = this.hsOn || this.ls.target > 0.5;
      this.hsOn = false; this.hs.go(time, 0); this.ls.go(time, 0);
      return changed;
    }
    let changed = false;
    if (time >= this.tNext - eps) {
      this.tTick = Math.max(this.tNext, time - this.tPer);
      this.tNext = this.tTick + this.tPer;
      if (this.ipk(ctx, time) > 1e-3 * this.pv.ilim) {
        this.hsOn = true;
        this.ls.go(time, 0);
        this.hs.goDelayed(time, this.sync ? this.dt : 0, 1);
      }
      changed = true;
    } else if (this.hsOn && (time >= this.tTick + this.pv.dmax * this.tPer - eps || this.peakReached(ctx, time))) {
      this.hsOn = false;
      this.hs.go(time, 0);
      if (this.sync) this.ls.goDelayed(time, this.dt, 1);
      changed = true;
    }
    return changed;
  }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    const nodes = this.n, integratorNode = this.dnode;
    if (this.hasBst) stG(ctx, nodes[5], nodes[1], 1e-6);
    stG(ctx, nodes[4], nodes[0], 1e-6);
    // duty integrator: tau dC/dt = vref - V(FB) (k = 1), a 1 nS leak, discharged while disabled
    const integratorRow = row(integratorNode);
    at(ctx, integratorRow, integratorRow, 1e-9 + ag0(ctx) * this.tau() + (this.enOn ? 0 : 1));
    at(ctx, integratorRow, row(nodes[3]), 1); at(ctx, integratorRow, row(nodes[2]), -1);
  }
  stampZ(ctx: Ctx) {
    if (!this.ok) return;
    const integratorRow = row(this.dnode);
    ctx.z[integratorRow] += this.vrefAt(ctx.t) - qhist(ctx, this.q1, this.q2, this.c1);
  }
  fdPoint(ctx: Ctx) {
    const nodes = this.nodes(), voltages = this.fdV;
    for (let index = 0; index < 5; index++) voltages[index] = nv(ctx, nodes[index]);
    this.fd.apply(voltages);
    return this.fd.limited;
  }
  limitLoad(ctx: Ctx, _pred: boolean) {
    if (!this.ok) return false;
    const limited = this.fdPoint(ctx);
    this.fdFresh = true;
    return limited;
  }
  stampNL(ctx: Ctx) {
    if (!this.ok) return;
    // the iterations without a limiting pass first (the DC solve's first) limit here
    if (!this.fdFresh) this.fdPoint(ctx);
    this.fdFresh = false;
    const params = this.pv, time = ctx.t;
    if (this.ripple && !ctx.dc) {
      const highSideOn = this.hs.value(time), lowSideOn = this.ls.value(time), ronLowSide = this.ronLs, isSync = this.sync;
      fdStamp(ctx, this.nodes(), this.fdV, (voltages, currents) => buckSwI(params, ronLowSide, isSync, highSideOn, lowSideOn, voltages, currents));
    } else {
      const enableGate = this.enE.value(time), vrefVoltage = this.vrefAt(time);
      fdStamp(ctx, this.nodes(), this.fdV, (voltages, currents) => buckI(params, enableGate, vrefVoltage, voltages, currents));
    }
    const nodes = this.n;
    if (this.hasPg) {
      const isGood = nv(ctx, nodes[3]) - nv(ctx, nodes[2]) > 0.92 * this.vref && this.enOn;
      stG(ctx, nodes[6], nodes[2], isGood ? 1e-9 : 1 / 50);
    }
    const supplyVolt = nv(ctx, nodes[0]) - nv(ctx, nodes[2]), tanhV = Math.tanh(supplyVolt / 0.2), gSupply = this.iq * (1 - tanhV * tanhV) / 0.2;
    stG(ctx, nodes[0], nodes[2], gSupply); stI(ctx, nodes[0], nodes[2], this.iq * tanhV - gSupply * supplyVolt);
  }
  event(ctx: Ctx) {
    if (!this.ok || ctx.dc) return false;
    return (nv(ctx, this.n[4]) - nv(ctx, this.n[2]) > this.venOn) !== this.enOn || (this.ripple && this.hsOn && this.peakReached(ctx, ctx.t));
  }
  accept(ctx: Ctx) {
    if (!this.ok) return;
    const time = ctx.t;
    this.tAcc = time;
    this.tran = !ctx.dc;
    // the integrator's history (LoadCtx::integrate's state at the accepted point)
    const integratorCharge = this.tau() * nv(ctx, this.dnode);
    if (ctx.dc) { this.q1 = integratorCharge; this.q2 = integratorCharge; this.c1 = 0; }
    else { this.c1 = ag0(ctx) * integratorCharge + qhist(ctx, this.q1, this.q2, this.c1); this.q2 = this.q1; this.q1 = integratorCharge; }
    const enabled = nv(ctx, this.n[4]) - nv(ctx, this.n[2]) > this.venOn;
    let changed = false;
    if (this.ripple && !ctx.dc && enabled === this.enOn) changed = this.switching(ctx, time);
    else {
      // the operating point is the averaged steady state: switching starts at t = 0
      if (this.ripple && ctx.dc) this.tNext = time;
      if (enabled !== this.enOn) {
        this.enOn = enabled;
        // enabled at the operating point: soft start already over
        this.tEn = ctx.dc ? time - this.ss : time;
        const level = enabled ? 1 : 0;
        if (ctx.dc) this.enE = new Edge(level, 1e-6); else this.enE.go(time, level);
        changed = true;
      }
    }
    if (changed) this.changed = true;
    this.pins(ctx);
  }
  lte(ctx: Ctx, o: LteRec) {
    if (!this.ok) return;
    const integratorCharge = this.tau() * nv(ctx, this.dnode);
    recState(ctx, o, ctx.dc ? this.q1 : integratorCharge, ag0(ctx) * integratorCharge + qhist(ctx, this.q1, this.q2, this.c1));
  }
  pins(ctx: Ctx) {
    const nodes = this.n, pinCurrents = nodes.map(() => 0), blockVoltages = this.nodes().map(node => nv(ctx, node)), blockCurrents = [0, 0, 0, 0, 0], time = this.tAcc;
    if (this.ripple && this.tran) buckSwI(this.pv, this.ronLs, this.sync, this.hs.value(time), this.ls.value(time), blockVoltages, blockCurrents);
    else buckI(this.pv, this.enE.value(time), this.vrefAt(time), blockVoltages, blockCurrents);
    pinCurrents[0] += blockCurrents[0]; pinCurrents[1] += blockCurrents[1]; pinCurrents[2] += blockCurrents[2];
    const quiescentCurrent = this.iq * Math.tanh((nv(ctx, nodes[0]) - nv(ctx, nodes[2])) / 0.2);
    pinCurrents[0] += quiescentCurrent; pinCurrents[2] -= quiescentCurrent;
    if (this.hasBst) { const bstCurrent = (nv(ctx, nodes[5]) - nv(ctx, nodes[1])) * 1e-6; pinCurrents[5] += bstCurrent; pinCurrents[1] -= bstCurrent; }
    const enCurrent = (nv(ctx, nodes[4]) - nv(ctx, nodes[0])) * 1e-6;
    pinCurrents[4] += enCurrent; pinCurrents[0] -= enCurrent;
    if (this.hasPg) {
      const isGood = nv(ctx, nodes[3]) - nv(ctx, nodes[2]) > 0.92 * this.vref && this.enOn;
      const pgCurrent = (nv(ctx, nodes[6]) - nv(ctx, nodes[2])) * (isGood ? 1e-9 : 1 / 50);
      pinCurrents[6] += pgCurrent; pinCurrents[2] -= pgCurrent;
    }
    this.pinI = pinCurrents;
    this.duty = buckCore(this.pv, 1, this.vrefAt(time), blockVoltages)[1];
  }
  duty = 0;
  nextBreakpoint(time: number) {
    if (!this.ok) return Infinity;
    const softStartEnd = this.tEn + this.ss;
    let next = this.enOn && softStartEnd > time ? softStartEnd : Infinity;
    next = Math.min(next, this.enE.nextBreakpoint(time));
    if (this.ripple) {
      next = Math.min(next, this.hs.nextBreakpoint(time), this.ls.nextBreakpoint(time));
      if (this.enOn) for (const eventTime of [this.tNext, this.tTick + this.pv.dmax * this.tPer, this.tTick + 1e-7]) if (eventTime > time + 1e-15) next = Math.min(next, eventTime);
    }
    return next;
  }
  /** power.rs save: a topology edit must not soft-start the converter again */
  save() {
    if (!this.ok) return null;
    const edgeState = (edge: Edge) => [edge.from, edge.target, edge.t0];
    return [this.enOn ? 1 : 0, this.tEn, this.tTick, this.tNext, this.hsOn ? 1 : 0, this.tran ? 1 : 0, ...edgeState(this.enE), ...edgeState(this.hs), ...edgeState(this.ls)];
  }
  restore(state: any) {
    if (!this.ok || !Array.isArray(state) || state.length < 15) return;
    this.enOn = state[0] !== 0; this.tEn = state[1]; this.tTick = state[2]; this.tNext = state[3]; this.hsOn = state[4] !== 0; this.tran = state[5] !== 0;
    const rebuildEdge = (edge: Edge, offset: number) => { const rebuilt = new Edge(0, edge.tr); rebuilt.from = state[offset]; rebuilt.target = state[offset + 1]; rebuilt.t0 = state[offset + 2]; return rebuilt; };
    this.enE = rebuildEdge(this.enE, 6); this.hs = rebuildEdge(this.hs, 9); this.ls = rebuildEdge(this.ls, 12);
  }
  extra() { return this.ok ? { duty: this.duty } : null; }
}

export const DEVICES: Record<string, DevCtor> = { buckic: BuckIc };
export const DISCRETE = ['buckic'];
/** power.rs dc_info: every pin but PG in one group (BST has its 1 MOhm to SW) */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'buckic') return null;
  const pinCount = Math.min(part.pins.length, part.variant === 'sync' ? 7 : 6);
  return [Array.from({ length: pinCount }, (_, index) => index).filter(index => index !== 6)];
}
