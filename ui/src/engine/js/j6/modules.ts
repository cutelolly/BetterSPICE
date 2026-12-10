// The sensor modules, RF parts and the rest of crates/bs-engine/src/devices/ext/modules.rs and models_b.rs, line for line:
// mic (electret: the JFET's drain current i_d + v_sound / 2.2 k behind tanh(V / 0.3); mems_analog: vbias + v_sound behind
// 200 ohm from its own supply, 150 uA; mems_pdm: a first-order sigma-delta modulator clocked by CLK, LR picking the half
// it drives DATA in), gas (heater r_h, sensing Rs = r0 (ppm / ppm0)^-k, ten times high while cold, warming over tau_heat
// with the heater power), the RF passives antenna, attenuator, saw and balun (modules.rs Rlc), peltier (v = r i + S dT,
// cth d(dT)/dt + dT / rth = S T i - i^2 r / 2), ota (Iout = Iabc tanh(vd / 2 Vt), its output compliance and Early
// resistance, one forward-difference block), irrx (models_b.rs Irrx: OUT open collector with 30 k to VS, low n_min carrier
// cycles after a carrier near f0 starts, released t_gap after it stops; the live carrier switch and the NEC frame of
// code) and rfamp (models_b.rs RfAmp: a Thevenin 2 G vin behind z_out compressed by vsat tanh, a pole at f3db, gated by
// the supply).
// irrx's optical link to an IR LED needs the LED's nets appended (engine.rs with_link), which this engine does not do: a
// link reads as no link here.
import type { BscPart } from '../../types';
import { Dev, Edge, nv, stG, stI, at, row, ag0, smax2, softplus, fdStamp, fdIter, VT, type Ctx, type LteRec, type ParamSpec } from '../devices';
import type { DevCtor } from './index';
import { num, has, Cap2 } from '../j1/common';
import { driveI } from '../j4/bcommon';
import { Coil, State, supStamp, supI, OptLink, variantErr } from './common-f';

/** tables.rs names */
const NAMES: Record<string, Record<string, string[]>> = {
  mic: { '*': ['out', 'gnd'], electret: ['out', 'gnd'], mems_analog: ['VDD', 'GND', 'OUT'], mems_pdm: ['VDD', 'GND', 'CLK', 'DATA', 'LR'] },
  irrx: { '*': ['OUT', 'GND', 'VS'] },
  antenna: { '*': ['feed'], mono: ['feed'], dipole: ['feed+', 'feed-'], chip: ['feed', 'gnd'], pcb: ['feed', 'gnd'] },
  saw: { '*': ['IN', 'OUT', 'GND'] },
  balun: { '*': ['UNBAL', 'GND', 'BAL+', 'BAL-'], '1:1': ['UNBAL', 'GND', 'BAL+', 'BAL-'], '1:2': ['UNBAL', 'GND', 'BAL+', 'BAL-'], '1:4': ['UNBAL', 'GND', 'BAL+', 'BAL-'] },
  rfamp: { '*': ['IN', 'OUT', 'VCC', 'GND'] },
  attenuator: { '*': ['IN', 'OUT', 'GND'] },
  peltier: { '*': ['+', '-'] },
  gas: { '*': ['h1', 'h2', 'a', 'b'], mq2: ['h1', 'h2', 'a', 'b'], mq135: ['h1', 'h2', 'a', 'b'], mq7: ['h1', 'h2', 'a', 'b'] },
  ota: { '*': ['in+', 'in-', 'iabc', 'out', 'v+', 'v-'] },
};
const names = (part: BscPart) => { const table = NAMES[part.type]; return (part.variant !== undefined && table[part.variant]) || table['*']; };
const variants = (kind: string) => Object.keys(NAMES[kind]).filter(variant => variant !== '*');
/** models_b.rs check_part: a variant the table does not have */
function badVariant(part: BscPart) { const allowed = variants(part.type); return part.variant !== undefined && allowed.length > 0 && !allowed.includes(part.variant) ? variantErr(part, allowed) : null; }
/** the Drive's matrix part (common.rs Drive::load with c = 0) and its rhs part for a level c */
function driveA(ctx: Ctx, out: number, high: number, low: number, conductance: number, highFrac: number) {
  const nodes = [out, high, low], sourceRow = [conductance, -conductance * highFrac, -conductance * (1 - highFrac)], weights = [1, -highFrac, -(1 - highFrac)];
  for (let rowIndex = 0; rowIndex < 3; rowIndex++) for (let colIndex = 0; colIndex < 3; colIndex++) at(ctx, nodes[rowIndex] - 1, nodes[colIndex] - 1, weights[rowIndex] * sourceRow[colIndex]);
}
function driveZ(ctx: Ctx, out: number, high: number, low: number, conductance: number, highFrac: number, offset: number) {
  const current = -conductance * offset;
  if (current === 0) return;
  if (out > 0) ctx.z[out - 1] -= current;
  if (high > 0) ctx.z[high - 1] += highFrac * current;
  if (low > 0) ctx.z[low - 1] += (1 - highFrac) * current;
}

// --------------------------------------------------------------------- mic

/** modules.rs Mic (electret, mems_analog) */
class Mic extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  mems = false; out = 0; gnd = 1; vdd = -1; amp = 0; f = 1e3; iD = 0.5e-3; vbias = 0.9; ok = true;
  setup() {
    const part = this.part, bad = badVariant(part);
    if (bad) { this.ok = false; this.loadDiags = [bad]; return; }
    const pinNames = names(part), pinIndex = (name: string) => pinNames.indexOf(name);
    this.mems = (part.variant ?? 'electret') === 'mems_analog';
    if (this.mems) { this.out = pinIndex('OUT'); this.gnd = pinIndex('GND'); this.vdd = pinIndex('VDD'); } else { this.out = pinIndex('out'); this.gnd = pinIndex('gnd'); this.vdd = -1; }
    const ampPerPa = Math.pow(10, num(part, 'sens', -42) / 20);
    this.amp = ampPerPa * Math.pow(10, (num(part, 'spl', 94) - 94) / 20) * Math.sqrt(2);
    this.f = num(part, 'tone_f', 1e3); this.iD = num(part, 'i_d', 0.5e-3); this.vbias = num(part, 'vbias', 0.9);
  }
  vs(time: number) { return this.amp * Math.sin(2 * Math.PI * this.f * time); }
  ie(voltage: number, time: number): [number, number] {
    const tanhV = Math.tanh(voltage / 0.3), current = Math.max(this.iD + this.vs(time) / 2.2e3, 0);
    return [current * tanhV, current * (1 - tanhV * tanhV) / 0.3];
  }
  hi() { return this.vdd >= 0 ? this.n[this.vdd] : this.n[this.gnd]; }
  stampA(ctx: Ctx) { if (this.ok && this.mems) driveA(ctx, this.n[this.out], this.hi(), this.n[this.gnd], 1 / 200, 0); }
  stampZ(ctx: Ctx) { if (this.ok && this.mems) driveZ(ctx, this.n[this.out], this.hi(), this.n[this.gnd], 1 / 200, 0, this.vbias + this.vs(ctx.t)); }
  stampNL(ctx: Ctx) {
    if (!this.ok) return;
    const outNode = this.n[this.out], groundNode = this.n[this.gnd];
    if (this.mems) { supStamp(ctx, this.n[this.vdd], groundNode, 150e-6); return; }
    const voltage = nv(ctx, outNode) - nv(ctx, groundNode), [current, conductance] = this.ie(voltage, ctx.t);
    stG(ctx, outNode, groundNode, conductance + 1e-9); stI(ctx, outNode, groundNode, current - conductance * voltage);
  }
  maxStep() { return this.ok ? 1 / (20 * this.f) : Infinity; }
  accept(ctx: Ctx) {
    if (!this.ok) return;
    // pin currents at the last solution: the tone phase is not stored, the DC part is used (modules.rs pin_currents)
    const currents = this.n.map(() => 0), outNode = this.n[this.out], groundNode = this.n[this.gnd];
    if (this.mems) {
      const [sink, highSide, lowSide] = driveI(ctx, outNode, this.hi(), groundNode, 1 / 200, 0, this.vbias), supply = supI(ctx, this.n[this.vdd], groundNode, 150e-6);
      currents[this.out] += sink; currents[this.vdd] += highSide + supply; currents[this.gnd] += lowSide - supply;
    } else {
      const current = this.ie(nv(ctx, outNode) - nv(ctx, groundNode), 0)[0];
      currents[this.out] += current; currents[this.gnd] -= current;
    }
    this.pinI = currents;
  }
}

const PDM_VDD = 0, PDM_GND = 1, PDM_CLK = 2, PDM_DATA = 3, PDM_LR = 4;
/** modules.rs PdmMic (mic mems_pdm) */
class PdmMic extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true; perStep = true;
  amp = 0; f = 1e3; acc = 0; bit = false; clk = false; lr = false; drive = new Edge(0, 2e-9); en = new Edge(0, 2e-9); ones = 0; bits = 0; tAcc = 0;
  setup() {
    const part = this.part;
    this.amp = Math.min(Math.pow(10, (num(part, 'spl', 94) - 94 + num(part, 'sens_dbfs', -26)) / 20), 1);
    this.f = num(part, 'tone_f', 1e3);
  }
  levels(ctx: Ctx): [boolean, boolean] {
    const pins = this.n, ground = nv(ctx, pins[PDM_GND]), supply = Math.max(nv(ctx, pins[PDM_VDD]) - ground, 0.5), clockV = nv(ctx, pins[PDM_CLK]) - ground;
    return [this.clk ? clockV > 0.4 * supply : clockV > 0.6 * supply, nv(ctx, pins[PDM_LR]) - ground > 0.5 * supply];
  }
  g(now: number) { return this.en.value(now) / 100 + 1e-9; }
  stampA(ctx: Ctx) {
    const pins = this.n;
    driveA(ctx, pins[PDM_DATA], pins[PDM_VDD], pins[PDM_GND], this.g(ctx.t), this.drive.value(ctx.t));
    stG(ctx, pins[PDM_CLK], pins[PDM_GND], 1e-6); stG(ctx, pins[PDM_LR], pins[PDM_GND], 1e-6);
  }
  stampNL(ctx: Ctx) { supStamp(ctx, this.n[PDM_VDD], this.n[PDM_GND], 0.6e-3); }
  event(ctx: Ctx) { if (ctx.dc) return false; const [clockHigh, lrHigh] = this.levels(ctx); return clockHigh !== this.clk || lrHigh !== this.lr; }
  accept(ctx: Ctx) {
    this.tAcc = ctx.t;
    const [clockHigh, lrHigh] = this.levels(ctx), edge = clockHigh !== this.clk;
    this.clk = clockHigh; this.lr = lrHigh;
    if (!ctx.dc && edge) {
      // our half: CLK high for LR low, CLK low for LR high
      if (clockHigh !== lrHigh) {
        const input = this.amp * Math.sin(2 * Math.PI * this.f * ctx.t), feedback = this.bit ? 1 : -1;
        this.acc += input - feedback;
        this.bit = this.acc >= 0;
        this.bits++; this.ones += this.bit ? 1 : 0;
        this.drive.goDelayed(ctx.t, 15e-9, this.bit ? 1 : 0);
        this.en.goDelayed(ctx.t, 15e-9, 1);
      } else this.en.goDelayed(ctx.t, 5e-9, 0);
      this.changed = true;
    }
    const pins = this.n, currents = pins.map(() => 0);
    const [sink, highSide, lowSide] = driveI(ctx, pins[PDM_DATA], pins[PDM_VDD], pins[PDM_GND], this.g(this.tAcc), this.drive.value(this.tAcc), 0);
    currents[PDM_DATA] += sink; currents[PDM_VDD] += highSide; currents[PDM_GND] += lowSide;
    const quiescent = supI(ctx, pins[PDM_VDD], pins[PDM_GND], 0.6e-3);
    currents[PDM_VDD] += quiescent; currents[PDM_GND] -= quiescent;
    for (const pin of [PDM_CLK, PDM_LR]) { const leak = (nv(ctx, pins[pin]) - nv(ctx, pins[PDM_GND])) * 1e-6; currents[pin] += leak; currents[PDM_GND] -= leak; }
    this.pinI = currents;
  }
  nextBreakpoint(now: number) { return Math.min(this.drive.nextBreakpoint(now), this.en.nextBreakpoint(now)); }
  extra() { return { density: this.bits > 0 ? this.ones / this.bits : 0.5 }; }
  snap() { return [this.acc, this.bit, this.clk, this.lr, this.drive.clone(), this.en.clone(), this.ones, this.bits, this.tAcc]; }
  unsnap(saved: any) { [this.acc, this.bit, this.clk, this.lr] = saved; this.drive = saved[4].clone(); this.en = saved[5].clone(); this.ones = saved[6]; this.bits = saved[7]; this.tAcc = saved[8]; }
}
const MicAny = function (part: BscPart, nets: number[]) { return part.variant === 'mems_pdm' ? new PdmMic(part, nets) : new Mic(part, nets); } as unknown as DevCtor;

// ------------------------------------------------------------- rf passives

/** modules.rs Rlc: elements (kind, a, b, value): 0 R, 1 L (a branch), 2 C; node k >= pins = internal node, -1 = ground */
class Rlc extends Dev {
  spec: ParamSpec = {};
  el: [number, number, number, number][] = []; coils: Coil[] = []; caps: Cap2[] = []; mutual: number | null = null; f1 = new State(); f2 = new State(); ok = true;
  setup() {
    const part = this.part, pinCount = this.n.length, bad = badVariant(part);
    if (bad) { this.ok = false; this.loadDiags = [bad]; return; }
    const elements: [number, number, number, number][] = [];
    let internalCount = 0;
    this.mutual = null;
    if (part.type === 'antenna') {
      const radiationR = num(part, 'r_rad', 50), reactance = num(part, 'x', 0), f0 = num(part, 'f0', 2.45e9);
      const [nodeA, nodeB] = pinCount === 1 ? [0, -1] : [0, 1];
      if (reactance === 0) elements.push([0, nodeA, nodeB, radiationR]);
      else {
        internalCount = 1;
        elements.push([0, nodeA, pinCount, radiationR]);
        if (reactance > 0) elements.push([1, pinCount, nodeB, reactance / (2 * Math.PI * f0)]); else elements.push([2, pinCount, nodeB, 1 / (2 * Math.PI * f0 * -reactance)]);
      }
    } else if (part.type === 'attenuator') {
      const ratio = Math.pow(10, num(part, 'atten_db', 10) / 20), z0 = num(part, 'z0', 50);
      const shuntR = z0 * (ratio + 1) / (ratio - 1), seriesR = z0 * (ratio * ratio - 1) / (2 * ratio);
      elements.push([0, 0, 2, shuntR], [0, 0, 1, seriesR], [0, 1, 2, shuntR]);
    } else if (part.type === 'saw') {
      const f0 = num(part, 'f0', 433.92e6), bw = num(part, 'bw', 1e6), insertionLoss = num(part, 'il_db', 2.5), z0 = num(part, 'z0', 50);
      const seriesR = 2 * z0 * (Math.pow(10, insertionLoss / 20) - 1), inductance = (f0 / bw) * (2 * z0 + seriesR) / (2 * Math.PI * f0), capacitance = 1 / (Math.pow(2 * Math.PI * f0, 2) * inductance);
      internalCount = 2;
      elements.push([0, 0, pinCount, Math.max(seriesR, 1e-3)], [2, pinCount, pinCount + 1, capacitance], [1, pinCount + 1, 1, inductance]);
    } else {
      const ratio = part.variant === '1:2' ? Math.SQRT2 : part.variant === '1:4' ? 2 : num(part, 'ratio', 1);
      const primaryL = num(part, 'lp', 200e-9), coupling = num(part, 'k', 0.9999);
      elements.push([1, 0, 1, primaryL], [1, 2, 3, primaryL * ratio * ratio]);
      this.mutual = coupling * Math.sqrt(primaryL * primaryL * ratio * ratio);
    }
    this.el = elements; this.nInternal = internalCount; this.nBranch = elements.filter(element => element[0] === 1).length;
    this.coils = []; this.caps = [];
  }
  node(ref: number) { return ref < 0 ? 0 : ref < this.n.length ? this.n[ref] : this.internal[ref - this.n.length]; }
  prep() {
    if (this.coils.length || this.caps.length || !this.el.length) return;
    let branchRow = this.br;
    for (const [kind, nodeA, nodeB, value] of this.el) {
      if (kind === 1) { const coil = new Coil(this.node(nodeA), this.node(nodeB), 0, this.mutual === null ? value : 0); coil.br = branchRow++; this.coils.push(coil); }
      else if (kind === 2) this.caps.push(new Cap2(this.node(nodeA), this.node(nodeB)));
    }
  }
  vals(kind: number) { return this.el.filter(element => element[0] === kind).map(element => element[3]); }
  stampA(ctx: Ctx) {
    if (!this.ok) return;
    this.prep();
    const capValues = this.vals(2);
    for (const [kind, nodeA, nodeB, value] of this.el) if (kind === 0) stG(ctx, this.node(nodeA), this.node(nodeB), 1 / value);
    this.coils.forEach(coil => coil.stampA(ctx));
    this.caps.forEach((cap, index) => cap.stampA(ctx, capValues[index]));
    if (this.mutual !== null) {
      const [ind1, ind2] = this.vals(1), g = ag0(ctx), [branch1, branch2] = [this.coils[0].br, this.coils[1].br];
      at(ctx, branch1, branch1, -g * ind1); at(ctx, branch2, branch2, -g * ind2); at(ctx, branch1, branch2, -g * this.mutual); at(ctx, branch2, branch1, -g * this.mutual);
    }
  }
  stampZ(ctx: Ctx) {
    if (!this.ok) return;
    this.prep();
    const capValues = this.vals(2);
    this.coils.forEach(coil => coil.stampZ(ctx));
    this.caps.forEach((cap, index) => cap.stampZ(ctx, capValues[index]));
    if (this.mutual !== null) { ctx.z[this.coils[0].br] += this.f1.hist(ctx); ctx.z[this.coils[1].br] += this.f2.hist(ctx); }
  }
  fl(ctx: Ctx): [number, number] { const [ind1, ind2] = this.vals(1), current1 = ctx.x[this.coils[0].br], current2 = ctx.x[this.coils[1].br], mutual = this.mutual!; return [ind1 * current1 + mutual * current2, mutual * current1 + ind2 * current2]; }
  accept(ctx: Ctx) {
    if (!this.ok) return;
    this.prep();
    const capValues = this.vals(2);
    this.coils.forEach(coil => coil.accept(ctx));
    this.caps.forEach((cap, index) => cap.accept(ctx, capValues[index]));
    if (this.mutual !== null) { const [flux1, flux2] = this.fl(ctx); this.f1.accept(ctx, flux1); this.f2.accept(ctx, flux2); }
    const pinCount = this.n.length, currents = this.n.map(() => 0);
    let coilIndex = 0, capIndex = 0;
    for (const [kind, nodeA, nodeB, value] of this.el) {
      const current = kind === 0 ? (nv(ctx, this.node(nodeA)) - nv(ctx, this.node(nodeB))) / value : kind === 1 ? this.coils[coilIndex++].i(ctx) : this.caps[capIndex++].current();
      if (nodeA >= 0 && nodeA < pinCount) currents[nodeA] += current;
      if (nodeB >= 0 && nodeB < pinCount) currents[nodeB] -= current;
    }
    this.pinI = currents;
  }
  lte(ctx: Ctx, rec: LteRec) {
    if (!this.ok) return;
    this.prep();
    const capValues = this.vals(2);
    // the Rust order of the states: each element's in turn (a Coil's flux, a Cap2's charge), the coupled fluxes last
    let coilIndex = 0, capIndex = 0;
    for (const [kind] of this.el) { if (kind === 1) this.coils[coilIndex++].rec(ctx, rec); else if (kind === 2) { this.caps[capIndex].rec(ctx, rec, capValues[capIndex]); capIndex++; } }
    if (this.mutual !== null) { const [flux1, flux2] = this.fl(ctx); this.f1.rec(ctx, rec, flux1); this.f2.rec(ctx, rec, flux2); }
  }
}

// ----------------------------------------------------------------- peltier

/** modules.rs Peltier: the module a branch (r, no L), dT an internal node with cth 5 J/K */
class Peltier extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  nBranch = 1; nInternal = 1;
  coil = new Coil(0, 0, 2, 0); r = 2; s = 0.05; rth = 1; cth = 5; st = new State(false);
  setup() { const part = this.part; this.r = num(part, 'r', 2); this.coil.r = this.r; this.s = num(part, 'seebeck', 0.05); this.rth = num(part, 'rth', 1); }
  th() { return this.internal[0]; }
  prep() { this.coil.a = this.n[0]; this.coil.b = this.n[1]; this.coil.br = this.br; }
  stampA(ctx: Ctx) {
    this.prep();
    this.coil.stampA(ctx);
    const thermalRow = row(this.th()), branchRow = this.br;
    at(ctx, branchRow, thermalRow, -this.s);
    at(ctx, thermalRow, thermalRow, 1 / this.rth + ag0(ctx) * this.cth);
  }
  stampZ(ctx: Ctx) { this.prep(); this.coil.stampZ(ctx); ctx.z[row(this.th())] -= this.st.hist(ctx); }
  stampNL(ctx: Ctx) {
    const branchRow = this.br, thermalRow = row(this.th()), current = ctx.x[branchRow];
    const heatFlow = this.s * 300 * current - 0.5 * current * current * this.r, heatSlope = this.s * 300 - current * this.r;
    at(ctx, thermalRow, branchRow, -heatSlope);
    ctx.z[thermalRow] += heatFlow - heatSlope * current;
  }
  accept(ctx: Ctx) {
    this.prep();
    this.coil.accept(ctx);
    this.st.accept(ctx, this.cth * nv(ctx, this.th()));
    const current = this.coil.i(ctx);
    this.pinI = [current, -current];
    this.dT = nv(ctx, this.th());
  }
  dT = 0;
  lte(ctx: Ctx, rec: LteRec) { this.prep(); this.coil.rec(ctx, rec); this.st.rec(ctx, rec, this.cth * nv(ctx, this.th())); }
  extra() { return { dT: this.dT }; }
}

// --------------------------------------------------------------------- gas

/** modules.rs gas_curve: (r0, ppm0, k) per variant */
export function gasCurve(variant: string | undefined): [number, number, number] {
  return variant === 'mq135' ? [76.6e3, 116.6, 1 / 2.769] : variant === 'mq7' ? [10e3, 99.04, 1 / 1.518] : [10e3, 574.25, 1 / 2.222];
}
/** common.rs fmt: plain below 1e6 (rounded to 1e-9), else exponent form (inf as Rust prints it) */
const fmtNum = (value: number) => (!isFinite(value) ? (isNaN(value) ? 'NaN' : value > 0 ? 'inf' : '-inf') : value === 0 || (Math.abs(value) >= 1e-3 && Math.abs(value) < 1e6) ? String(Math.round(value * 1e9) / 1e9) : value.toExponential().replace('e+', 'e'));
/** modules.rs gas_rs: Rs = r0 (ppm / ppm0)^-k, the variant's curve for the keys the part does not set */
export function gasRs(part: BscPart): number {
  const [r0, ppm0, k] = gasCurve(part.variant);
  return num(part, 'r0', r0) * Math.pow(num(part, 'ppm', 100) / num(part, 'ppm0', ppm0), -num(part, 'k', k));
}
/** modules.rs gas_rs_check: E_PARAM when the curve gives no finite resistance above 0 */
function gasRsErr(part: BscPart, sensorRs: number) {
  const [, ppm0, k] = gasCurve(part.variant);
  return {
    code: 'E_PARAM',
    message: `${part.id} (gas) sensor curve r0 (ppm / ppm0)^-k gives Rs = ${fmtNum(sensorRs)} with k = ${fmtNum(num(part, 'k', k))}, ppm = ${fmtNum(num(part, 'ppm', 100))} and ppm0 = ${fmtNum(num(part, 'ppm0', ppm0))}: no finite resistance above 0.`,
    fix: `Set ${part.id} k to the slope of its data sheet curve (about 0.3 to 0.7 for the MQ sensors), or bring ppm closer to ppm0.`,
    severity: 'error' as const,
  };
}
/** modules.rs Gas */
class Gas extends Dev {
  spec: ParamSpec = {};
  perStep = true;
  rh = 33; rsClean = 10e3; tau = 30; warm = 0; pRef = 25 / 33; built = false; ok = true;
  setup() {
    const part = this.part;
    if (this.built) {
      // Gas::update: the same curve as the build. A value that gives no finite Rs is refused and the old Rs stays
      if (!this.ok) return;
      const sensorRs = gasRs(part);
      if (isFinite(sensorRs) && sensorRs > 0) { this.rsClean = sensorRs; this.loadDiags = []; } else this.loadDiags = [gasRsErr(part, sensorRs)];
      return;
    }
    this.built = true;
    const bad = badVariant(part);
    if (bad) { this.ok = false; this.loadDiags = [bad]; return; }
    const sensorRs = gasRs(part);
    if (!(isFinite(sensorRs) && sensorRs > 0)) { this.ok = false; this.loadDiags = [gasRsErr(part, sensorRs)]; return; }
    this.rh = num(part, 'r_h', 33);
    this.rsClean = sensorRs;
    this.tau = num(part, 'tau_heat', 30); this.pRef = 25 / this.rh;
  }
  rs() { return this.rsClean * (1 + 9 * (1 - Math.min(Math.max(this.warm, 0), 1))); }
  stampA(ctx: Ctx) { if (!this.ok) return; stG(ctx, this.n[0], this.n[1], 1 / this.rh); stG(ctx, this.n[2], this.n[3], 1 / this.rs()); }
  accept(ctx: Ctx) {
    if (!this.ok) return;
    const heaterV = nv(ctx, this.n[0]) - nv(ctx, this.n[1]), power = heaterV * heaterV / this.rh, targetWarm = Math.min(power / this.pRef, 1.5);
    const elapsed = Math.max(ctx.t - (ctx.tp ?? ctx.t), 0), previousWarm = this.warm;
    this.warm = ctx.dc ? targetWarm : targetWarm + (this.warm - targetWarm) * Math.exp(-elapsed / this.tau);
    if (Math.abs(this.warm - previousWarm) > 1e-3) this.changed = true;
    const heaterCurrent = heaterV / this.rh, sensorCurrent = (nv(ctx, this.n[2]) - nv(ctx, this.n[3])) / this.rs();
    this.pinI = [heaterCurrent, -heaterCurrent, sensorCurrent, -sensorCurrent];
  }
  extra() { return this.ok ? { rs: this.rs(), warm: this.warm } : null; }
  save() { return [this.warm]; }
  restore(saved: any) { if (Array.isArray(saved) && saved.length >= 1) this.warm = saved[0]; }
}

// --------------------------------------------------------------------- ota

/** modules.rs OTA_ROUT_IABC: rout is given at Iabc = 500 uA (the CA3080 data sheet condition) */
const OTA_ROUT_IABC = 500e-6;
function otaI(rout: number, nodeVoltages: ArrayLike<number>, currents: { [k: number]: number; length: number }) {
  const diffV = nodeVoltages[0] - nodeVoltages[1];
  const tailCurrent = 0.05 * softplus((nodeVoltages[2] - nodeVoltages[5] - 1.2) / 0.05) / 100;
  let outputCurrent = tailCurrent * Math.tanh(diffV / (2 * VT));
  const compliance = (level: number) => 0.5 * (1 + Math.tanh((level - 0.8) / 0.05));
  const sourceCurrent = smax2(outputCurrent, 0, 1e-12), compressedSource = sourceCurrent * compliance(nodeVoltages[4] - nodeVoltages[3]);
  outputCurrent = compressedSource + (outputCurrent - sourceCurrent) * compliance(nodeVoltages[3] - nodeVoltages[5]);
  currents[0] = 0; currents[1] = 0;
  const earlyCurrent = (nodeVoltages[3] - 0.5 * (nodeVoltages[4] + nodeVoltages[5])) * tailCurrent / (OTA_ROUT_IABC * rout);
  currents[2] = tailCurrent; currents[3] = -outputCurrent + earlyCurrent; currents[4] = compressedSource - 0.5 * earlyCurrent; currents[5] = -(currents[2] + currents[3] + currents[4]);
}
/** modules.rs Ota: one forward-difference block over its six pins */
class Ota extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  rout = 1e7; lv: number[] = []; lw: number[] = []; ex = { i_out: 0, i_abc: 0 };
  private f = (nodeVoltages: ArrayLike<number>, currents: { [k: number]: number; length: number }) => otaI(this.rout, nodeVoltages, currents);
  setup() { this.rout = num(this.part, 'rout', 1e7); }
  stampNL(ctx: Ctx) { [this.lv, this.lw] = fdIter(ctx, this.n, this.lv, this.lw); fdStamp(ctx, this.n, this.lw, this.f as any); }
  accept(ctx: Ctx) {
    const nodeV = this.n.map(node => nv(ctx, node)), currents = new Array<number>(Math.max(this.n.length, 6)).fill(0);
    otaI(this.rout, nodeV, currents);
    this.pinI = currents.slice(0, this.n.length);
    this.ex = { i_out: -currents[3], i_abc: currents[2] };
  }
  extra() { return this.ex; }
}

// ---------------------------------------------------------------- irrx

const IR_OUT = 0, IR_GND = 1, IR_VS = 2;
/** models_b.rs nec: the NEC frame of a 32-bit code from t0, (start, end) of each carrier burst */
function nec(code: number, startTime: number): [number, number][] {
  const bursts: [number, number][] = [[startTime, startTime + 9e-3]];
  let cursor = startTime + 9e-3 + 4.5e-3;
  for (let bitIndex = 0; bitIndex < 32; bitIndex++) {
    const bit = ((code >>> bitIndex) & 1) === 1;
    bursts.push([cursor, cursor + 562.5e-6]);
    cursor += 562.5e-6 + (bit ? 1687.5e-6 : 562.5e-6);
  }
  bursts.push([cursor, cursor + 562.5e-6]);
  return bursts;
}
/** models_b.rs Irrx (TSOP38238 / VS1838B) */
class Irrx extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true; perStep = true;
  lvl = new Edge(1, 1e-6); f0 = 38e3; dOn = 10 / 38e3; tGap = 300e-6; iTh = 1e-3; bursts: [number, number][] = [];
  ir = false; irOn = Infinity; irOff = -1; em: OptLink | null = null; light = false; runOn = Infinity; last = -1; cycles = 0; fOn = Infinity; fOff = -1; tAcc = 0; built = false;
  setup() {
    const part = this.part;
    if (this.built) {
      const carrierOn = num(part, 'carrier', 0) >= 0.5;
      if (carrierOn !== this.ir) { this.ir = carrierOn; if (carrierOn) { this.irOn = this.tAcc; this.irOff = Infinity; } else this.irOff = this.tAcc; }
      return;
    }
    this.built = true;
    this.f0 = num(part, 'f0', 38e3);
    // `code as u32`: a saturating cast of the number
    const codeNumber = num(part, 'code', 0), codeValue = Number.isNaN(codeNumber) ? 0 : Math.min(Math.max(Math.trunc(codeNumber), 0), 4294967295);
    this.bursts = has(part, 'code') ? nec(codeValue, 10e-3) : [];
    this.ir = num(part, 'carrier', 0) >= 0.5;
    this.irOn = this.ir ? -1 : Infinity; this.irOff = this.ir ? Infinity : -1;
    this.dOn = num(part, 'n_min', 10) / this.f0; this.tGap = num(part, 't_gap', 300e-6); this.iTh = num(part, 'i_th', 1e-3);
    this.em = OptLink.from(part, this.n);
  }
  win(start: number, end: number, now: number) { return end - start >= this.dOn && now >= start + this.dOn && now < end + this.tGap; }
  detected(now: number) {
    const liveCarrier = this.win(this.irOn, this.irOff, now) || (this.ir && now >= this.irOn + this.dOn);
    const opticalLink = this.win(this.fOn, this.fOff, now) || (this.cycles > 0 && now >= this.runOn + this.dOn);
    return liveCarrier || opticalLink || this.bursts.some(([start, end]) => this.win(start, end, now));
  }
  drive(now: number) { return Math.max((1 - this.lvl.value(now)) / 50, 1e-9); }
  emI(ctx: Ctx) { return this.em ? this.em.iv(this.em.v(ctx))[0] : 0; }
  stampA(ctx: Ctx) {
    const pins = this.n;
    driveA(ctx, pins[IR_OUT], pins[IR_VS], pins[IR_GND], this.drive(ctx.t), 0);
    stG(ctx, pins[IR_OUT], pins[IR_VS], 1 / 30e3);
  }
  stampNL(ctx: Ctx) { supStamp(ctx, this.n[IR_VS], this.n[IR_GND], 0.4e-3, 0.3, 1e-12); }
  event(ctx: Ctx) { return !ctx.dc && this.em !== null && (this.emI(ctx) > this.iTh) !== this.light; }
  accept(ctx: Ctx) {
    const now = ctx.t;
    this.tAcc = now;
    if (this.em) {
      const litNow = this.emI(ctx) > this.iTh;
      if (litNow !== this.light) {
        this.light = litNow;
        if (litNow && !ctx.dc) {
          const matchesRate = Math.abs((now - this.last) * this.f0 - 1) <= 0.1;
          if (this.cycles > 0 && matchesRate) this.cycles++;
          else {
            if (this.cycles > 0) { this.fOn = this.runOn; this.fOff = this.last + 0.5 / this.f0; }
            this.runOn = now; this.cycles = 1;
          }
          this.last = now;
        }
      }
      if (this.cycles > 0 && now >= this.last + 1.5 / this.f0 - 1e-12) { this.fOn = this.runOn; this.fOff = this.last + 0.5 / this.f0; this.cycles = 0; }
    }
    const targetLevel = this.detected(now + 1e-12) ? 0 : 1;
    if (targetLevel !== this.lvl.target) {
      if (ctx.dc) this.lvl = new Edge(targetLevel, this.lvl.tr); else this.lvl.go(now, targetLevel);
      this.changed = true;
    }
    const pins = this.n, currents = pins.map(() => 0);
    const [sink, highSide, lowSide] = driveI(ctx, pins[IR_OUT], pins[IR_VS], pins[IR_GND], this.drive(this.tAcc), 0, 0);
    currents[IR_OUT] += sink; currents[IR_VS] += highSide; currents[IR_GND] += lowSide;
    const supplyCurrent = supI(ctx, pins[IR_VS], pins[IR_GND], 0.4e-3, 0.3, 1e-12);
    currents[IR_VS] += supplyCurrent; currents[IR_GND] -= supplyCurrent;
    const pullCurrent = (nv(ctx, pins[IR_OUT]) - nv(ctx, pins[IR_VS])) / 30e3;
    currents[IR_OUT] += pullCurrent; currents[IR_VS] -= pullCurrent;
    this.pinI = currents;
  }
  nextBreakpoint(now: number) {
    let best = this.lvl.nextBreakpoint(now);
    const consider = (when: number) => { if (when > now && when < best) best = when; };
    for (const [start, end] of this.bursts) { consider(start + this.dOn); consider(end + this.tGap); }
    consider(this.irOn + this.dOn); consider(this.irOff + this.tGap); consider(this.fOff + this.tGap);
    if (this.cycles > 0) { consider(this.runOn + this.dOn); consider(this.last + 1.5 / this.f0); }
    return best;
  }
  extra() { return { out: this.lvl.target, carrier: this.ir || this.cycles > 0 || this.bursts.some(([start, end]) => this.tAcc >= start && this.tAcc < end) ? 1 : 0 }; }
  save() { return [this.ir ? 1 : 0, this.irOn, this.irOff]; }
  restore(saved: any) { if (Array.isArray(saved) && saved.length === 3) { this.ir = saved[0] > 0.5; this.irOn = saved[1]; this.irOff = saved[2]; } }
  snap() { return [this.lvl.clone(), this.light, this.runOn, this.last, this.cycles, this.fOn, this.fOff, this.tAcc, this.ir, this.irOn, this.irOff]; }
  unsnap(saved: any) { this.lvl = saved[0].clone(); [, this.light, this.runOn, this.last, this.cycles, this.fOn, this.fOff, this.tAcc, this.ir, this.irOn, this.irOff] = saved; }
}

// ---------------------------------------------------------------- rfamp

/** models_b.rs tanh_fund: the fundamental amplitude of tanh(a sin th) */
function tanhFund(driveLevel: number) {
  const steps = 400;
  let sum = 0;
  for (let step = 0; step < steps; step++) { const angle = Math.PI * (step + 0.5) / steps; sum += Math.tanh(driveLevel * Math.sin(angle)) * Math.sin(angle); }
  return 2 / Math.PI * sum * Math.PI / steps;
}
/** models_b.rs a_1db: the drive level at which tanh compresses its fundamental by 1 dB */
function a1db() {
  const target = Math.pow(10, -1 / 20);
  let low = 0.01, high = 3;
  for (let iteration = 0; iteration < 60; iteration++) { const midpoint = 0.5 * (low + high); if (tanhFund(midpoint) / midpoint > target) low = midpoint; else high = midpoint; }
  return 0.5 * (low + high);
}
let A1DB: number | null = null;
/** models_b.rs RfAmp (IN, OUT, VCC, GND; Y internal) */
class RfAmp extends Dev {
  spec: ParamSpec = {};
  nl = true; iter = true; rust = true;
  nInternal = 1;
  av = 1; vsat = 1; vccOn = 2.7; tau = 1; icc = 30e-3; zIn = 50; zOut = 50; cy!: Cap2;
  lvT: number[] = []; lwT: number[] = []; lvO: number[] = []; lwO: number[] = [];
  setup() {
    const part = this.part, p1db = num(part, 'p1db', 15);
    this.zOut = num(part, 'z_out', 50);
    if (A1DB === null) A1DB = a1db();
    const peakVolt = Math.sqrt(2 * 50 * Math.pow(10, (p1db - 30) / 10));
    this.vsat = peakVolt * (50 + this.zOut) / 50 / tanhFund(A1DB);
    const gain = Math.pow(10, num(part, 'gain_db', 15) / 20);
    this.av = gain * (50 + this.zOut) / 50; this.vccOn = num(part, 'vcc_min', 2.7);
    this.tau = 1 / (2 * Math.PI * num(part, 'f3db', 3e9));
    this.icc = num(part, 'icc', 30e-3); this.zIn = num(part, 'z_in', 50);
  }
  y() { return this.internal[0]; }
  tgtN() { return [this.y(), this.n[0], this.n[3], this.n[2]]; }
  outN() { return [this.n[1], this.n[2], this.n[3], this.y()]; }
  private ft = (nodeVoltages: ArrayLike<number>, currents: { [k: number]: number }) => {
    const vin = nodeVoltages[1] - nodeVoltages[2], powerGate = 0.5 * (1 + Math.tanh((nodeVoltages[3] - nodeVoltages[2] - 0.8 * this.vccOn) / (0.1 * this.vccOn)));
    const driveVolt = powerGate * this.vsat * Math.tanh(this.av * vin / this.vsat);
    currents[0] = nodeVoltages[0] - (nodeVoltages[2] + driveVolt); currents[1] = 0; currents[2] = 0; currents[3] = 0;
  };
  private fo = (nodeVoltages: ArrayLike<number>, currents: { [k: number]: number }) => {
    const outputCurrent = (nodeVoltages[0] - nodeVoltages[3]) / this.zOut;
    currents[0] = outputCurrent; currents[1] = smax2(-outputCurrent, 0, 1e-7); currents[2] = -smax2(outputCurrent, 0, 1e-7); currents[3] = 0;
  };
  prep() { if (!this.cy) this.cy = new Cap2(this.y(), 0); }
  stampA(ctx: Ctx) { this.prep(); this.cy.stampA(ctx, this.tau); stG(ctx, this.n[0], this.n[3], 1 / this.zIn); }
  stampZ(ctx: Ctx) { this.prep(); this.cy.stampZ(ctx, this.tau); }
  stampNL(ctx: Ctx) {
    const targetNodes = this.tgtN(), outNodes = this.outN();
    [this.lvT, this.lwT] = fdIter(ctx, targetNodes, this.lvT, this.lwT); fdStamp(ctx, targetNodes, this.lwT, this.ft as any);
    [this.lvO, this.lwO] = fdIter(ctx, outNodes, this.lvO, this.lwO); fdStamp(ctx, outNodes, this.lwO, this.fo as any);
    supStamp(ctx, this.n[2], this.n[3], this.icc, 0.3, 1e-12);
  }
  accept(ctx: Ctx) {
    this.prep();
    this.cy.accept(ctx, this.tau);
    const currents = [0, 0, 0, 0];
    this.fo(this.outN().map(node => nv(ctx, node)), currents);
    const inputCurrent = (nv(ctx, this.n[0]) - nv(ctx, this.n[3])) / this.zIn, supplyCurrent = supI(ctx, this.n[2], this.n[3], this.icc, 0.3, 1e-12);
    this.pinI = [inputCurrent, currents[0], currents[1] + supplyCurrent, currents[2] - inputCurrent - supplyCurrent];
    this.iccNow = supplyCurrent;
  }
  iccNow = 0;
  lte(ctx: Ctx, rec: LteRec) { this.prep(); this.cy.rec(ctx, rec, this.tau); }
  extra() { return { icc: this.iccNow }; }
}

export const DEVICES: Record<string, DevCtor> = {
  mic: MicAny, antenna: Rlc, attenuator: Rlc, saw: Rlc, balun: Rlc, peltier: Peltier, gas: Gas, ota: Ota, irrx: Irrx, rfamp: RfAmp,
};
export const DISCRETE: string[] = ['gas', 'irrx'];
/** modules.rs / models_b.rs dc_info */
export function dcGroups(part: BscPart): number[][] | null {
  if (!(part.type in DEVICES)) return null;
  const pinCount = part.pins.length;
  switch (part.type) {
    case 'gas': case 'balun': return [[0, 1], [2, 3]];
    case 'saw': return [[0, 2], [1, 2]];
    case 'antenna': if (pinCount === 1) return [[0, -1]]; break;
    case 'irrx': case 'rfamp': { const count = Math.min(pinCount, NAMES[part.type]['*'].length); return [Array.from({ length: count }, (_, pinIndex) => pinIndex)]; }
  }
  return [Array.from({ length: pinCount }, (_, pinIndex) => pinIndex)];
}
void row;
