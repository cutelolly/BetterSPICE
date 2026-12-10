// fsm: the state machine block, ported from crates/bs-engine/src/devices/fsm.rs. Pins in0..in(N-1), out0..out(M-1), gnd
// (N = inputs, M = outputs, 2 each by default). Each output is vhi or 0 behind rout (50 ohm) with an edge of tr (10 ns);
// inputs switch at vth (vhi / 2) with hyst (2 % of |vhi|) and load their net with 1 GOhm to gnd. A transition fires when
// the machine has been in `from` (* = any) for at least `after` and `when` holds; the first match in list order wins, at
// most 8 in a row at one instant. clk = 0: at every located input edge and timer instant; clk > 0: at its ticks only.
import type { BscPart } from '../../types';
import { Dev, Edge, nv, stG, stI, type Ctx, type ParamSpec } from '../devices';
import { Thresh, jsonParam } from './dac';
import type { DevCtor } from './index';

/** msig.rs at_instant / reached: t is at the instant within 1e-12 + 1e-9 |inst|, or past it */
export const atInstant = (time: number, instant: number) => isFinite(instant) && Math.abs(time - instant) <= 1e-12 + 1e-9 * Math.abs(instant);
export const reached = (time: number, instant: number) => time >= instant || atInstant(time, instant);

type Op = { k: 'in'; n: number } | { k: 'c'; v: boolean } | { k: 'not' } | { k: 'and' } | { k: 'or' };
/** fsm.rs compile: the `when` expression to postfix (! ~, && &, || |, parentheses, in0.., true / 1, false / 0) */
function compile(expr: string, inputCount: number): Op[] {
  type Tok = { t: 'id'; s: string } | { t: '!' | '&' | '|' | '(' | ')' };
  const tokens: Tok[] = [];
  const chars = [...expr];
  let charIndex = 0;
  while (charIndex < chars.length) {
    const currentChar = chars[charIndex];
    if (currentChar === ' ' || currentChar === '\t') charIndex++;
    else if (currentChar === '!' || currentChar === '~') { tokens.push({ t: '!' }); charIndex++; }
    else if (currentChar === '&') { tokens.push({ t: '&' }); charIndex += chars[charIndex + 1] === '&' ? 2 : 1; }
    else if (currentChar === '|') { tokens.push({ t: '|' }); charIndex += chars[charIndex + 1] === '|' ? 2 : 1; }
    else if (currentChar === '(' || currentChar === ')') { tokens.push({ t: currentChar }); charIndex++; }
    else if (/[A-Za-z0-9_]/.test(currentChar)) { const identifierStart = charIndex; while (charIndex < chars.length && /[A-Za-z0-9_]/.test(chars[charIndex])) charIndex++; tokens.push({ t: 'id', s: chars.slice(identifierStart, charIndex).join('') }); }
    else throw new Error(`unexpected character '${currentChar}' at column ${charIndex + 1}`);
  }
  const outputOps: Op[] = [];
  let tokenIndex = 0;
  const tokenName = (token: Tok) => token.t === 'id' ? `Id("${token.s}")` : ({ '!': 'Not', '&': 'And', '|': 'Or', '(': 'L', ')': 'R' } as const)[token.t];
  const parseOr = (): void => { parseAnd(); while (tokens[tokenIndex]?.t === '|') { tokenIndex++; parseAnd(); outputOps.push({ k: 'or' }); } };
  const parseAnd = (): void => { parseUnary(); while (tokens[tokenIndex]?.t === '&') { tokenIndex++; parseUnary(); outputOps.push({ k: 'and' }); } };
  const parseUnary = (): void => {
    const token = tokens[tokenIndex];
    if (!token) throw new Error('expression ends early');
    if (token.t === '!') { tokenIndex++; parseUnary(); outputOps.push({ k: 'not' }); return; }
    if (token.t === '(') { tokenIndex++; parseOr(); if (tokens[tokenIndex]?.t !== ')') throw new Error("missing ')'"); tokenIndex++; return; }
    if (token.t === 'id') {
      tokenIndex++;
      const identifier = token.s;
      if (identifier === 'true' || identifier === '1') { outputOps.push({ k: 'c', v: true }); return; }
      if (identifier === 'false' || identifier === '0') { outputOps.push({ k: 'c', v: false }); return; }
      const inputMatch = /^in([0-9]+)$/.exec(identifier);
      if (inputMatch) { const inputIndex = Number(inputMatch[1]); if (inputIndex < inputCount) { outputOps.push({ k: 'in', n: inputIndex }); return; } throw new Error(`input in${inputIndex} does not exist (the block has ${inputCount} inputs)`); }
      throw new Error(`unknown name '${identifier}' (use in0..in${Math.max(0, inputCount - 1)}, true, false)`);
    }
    throw new Error(`unexpected ${tokenName(token)}`);
  };
  parseOr();
  if (tokenIndex !== tokens.length) throw new Error('extra text after the expression');
  return outputOps;
}
function evalOps(ops: Op[], inputLevels: boolean[]): boolean {
  const stack: boolean[] = [];
  for (const op of ops) {
    if (op.k === 'in') stack.push(inputLevels[op.n]);
    else if (op.k === 'c') stack.push(op.v);
    else if (op.k === 'not') stack.push(!(stack.pop() ?? false));
    else { const right = stack.pop() ?? false, left = stack.pop() ?? false; stack.push(op.k === 'and' ? left && right : left || right); }
  }
  return stack.pop() ?? true;
}
const isTrue = (ops: Op[]) => ops.length === 1 && ops[0].k === 'c' && ops[0].v === true;

interface Trans { from: number | null; to: number; after: number; when: Op[] }
const pnum = (params: Record<string, any>, key: string, fallback: number) => { const rawValue = params[key]; return rawValue === undefined || rawValue === null || rawValue === '' || !isFinite(Number(rawValue)) ? fallback : Number(rawValue); };

class Fsm extends Dev {
  spec: ParamSpec = {};
  ni = 2; no = 2;
  names: string[] = [];
  outv: number[] = [];
  trans: Trans[] = [];
  clk = 0; nextTick = 0; vhi = 5; rout = 50;
  state = 0; tEnter = 0;
  th: Thresh[] = [];
  bits: boolean[] = [];
  edges: Edge[] = [];
  setup() {
    const params = this.part.p ?? {};
    const inputCount = Math.trunc(Math.max(0, pnum(params, 'inputs', 2))), outputCount = Math.trunc(Math.max(0, pnum(params, 'outputs', 2)));
    this.ni = inputCount; this.no = outputCount;
    const partId = this.id;
    const fail = (message: string, fix = `Fix the states / transitions of ${partId}.`) => { this.loadDiags = [{ code: 'E_PARAM', message: message, fix }]; };
    if (this.n.length !== inputCount + outputCount + 1) return fail(`${partId} (fsm) has ${this.n.length} pins. With inputs = ${inputCount} and outputs = ${outputCount} it needs ${inputCount + outputCount + 1}.`, `Set inputs/outputs of ${partId} to match its pins.`);
    const failWithDetail = (detail: string) => fail(`${partId} (fsm): ${detail}.`);
    let states = jsonParam(params, 'states');
    if (states === undefined || states === null) states = [];
    if (!Array.isArray(states)) return failWithDetail('states must be a list of {name, out}');
    const stateDefs: any[] = states.length ? states : [{ name: 's0', out: 0 }];
    this.names = []; this.outv = [];
    for (let stateIndex = 0; stateIndex < stateDefs.length; stateIndex++) {
      const stateDef = stateDefs[stateIndex];
      const stateName = stateDef && typeof stateDef.name === 'string' ? stateDef.name : `s${stateIndex}`;
      if (this.names.includes(stateName)) return failWithDetail(`state ${stateName} is defined twice`);
      const outputValue = stateDef?.out;
      let outputBits = 0;
      if (outputValue === undefined || outputValue === null) outputBits = 0;
      else if (typeof outputValue === 'number') outputBits = Math.floor(Math.max(0, outputValue));
      else if (typeof outputValue === 'string') {
        for (let bitIndex = 0; bitIndex < [...outputValue].length; bitIndex++) {
          const bitChar = [...outputValue][bitIndex];
          if (bitChar === '1') { if (bitIndex < 64) outputBits += Math.pow(2, bitIndex); }
          else if (bitChar !== '0') return failWithDetail(`state ${stateName} out "${outputValue}" must be a string of 0 and 1`);
        }
      } else if (Array.isArray(outputValue)) {
        outputValue.forEach((bitValue, bitIndex) => { const bitOn = typeof bitValue === 'number' ? bitValue !== 0 : typeof bitValue === 'boolean' ? bitValue : false; if (bitOn && bitIndex < 64) outputBits += Math.pow(2, bitIndex); });
      } else return failWithDetail(`state ${stateName} out ${JSON.stringify(outputValue)} must be a list, bit string or number`);
      this.names.push(stateName); this.outv.push(outputBits);
    }
    const findState = (stateName: string) => { const stateIndex = this.names.indexOf(stateName); return stateIndex < 0 ? null : stateIndex; };
    let transitionDefs = jsonParam(params, 'transitions');
    if (transitionDefs === undefined || transitionDefs === null) transitionDefs = [];
    if (!Array.isArray(transitionDefs)) return failWithDetail('transitions must be a list');
    this.trans = [];
    for (let transitionIndex = 0; transitionIndex < transitionDefs.length; transitionIndex++) {
      const transitionDef = transitionDefs[transitionIndex] ?? {};
      const fromName = typeof transitionDef.from === 'string' ? transitionDef.from : '*';
      let fromState: number | null = null;
      if (fromName !== '*') { fromState = findState(fromName); if (fromState === null) return failWithDetail(`transition ${transitionIndex + 1} goes from unknown state ${fromName}`); }
      if (typeof transitionDef.to !== 'string') return failWithDetail(`transition ${transitionIndex + 1} has no "to"`);
      const toState = findState(transitionDef.to);
      if (toState === null) return failWithDetail(`transition ${transitionIndex + 1} goes to unknown state ${transitionDef.to}`);
      const after = Math.max(0, typeof transitionDef.after === 'number' ? transitionDef.after : 0);
      let when: Op[] = [{ k: 'c', v: true }];
      if (typeof transitionDef.when === 'string') { try { when = compile(transitionDef.when, inputCount); } catch (error) { return failWithDetail(`transition ${transitionIndex + 1} when "${transitionDef.when}": ${(error as Error).message}`); } }
      if (after === 0 && isTrue(when) && fromState === toState) continue;
      this.trans.push({ from: fromState, to: toState, after, when });
    }
    this.state = 0;
    if (typeof params.initial === 'string') { const initialState = findState(params.initial); if (initialState === null) return failWithDetail(`initial state ${params.initial} is not in states`); this.state = initialState; }
    this.vhi = pnum(params, 'vhi', 5);
    const threshold = pnum(params, 'vth', 0.5 * this.vhi);
    this.rout = Math.max(1e-6, pnum(params, 'rout', 50));
    const transitionTime = pnum(params, 'tr', 1e-8);
    this.th = Array.from({ length: inputCount }, () => new Thresh(threshold, pnum(params, 'hyst', 0.02 * Math.abs(this.vhi))));
    this.bits = new Array(inputCount).fill(false);
    this.edges = Array.from({ length: outputCount }, () => new Edge(0, transitionTime));
    this.clk = Math.max(0, pnum(params, 'clk', 0));
    this.nextTick = 0; this.tEnter = 0;
    this.drive(0, true);
  }
  gnd() { return this.n[this.ni + this.no]; }
  /** fsm.rs digital: the state as a bus of the bits its count needs, and each output */
  digital(channels: [string, number, number][]) {
    if (this.loadDiags.length) return;
    const stateCountBits = Math.max(this.names.length, 2) - 1;
    channels.push(['state', Math.max(1, 32 - Math.clz32(stateCountBits)), this.state]);
    for (let outputIndex = 0; outputIndex < this.no; outputIndex++) channels.push([outputIndex < 16 ? `out${outputIndex}` : 'outN', 1, this.bit(outputIndex) ? 1 : 0]);
  }
  bit(outputIndex: number) { return Math.floor(this.outv[this.state] / Math.pow(2, outputIndex)) % 2 === 1; }
  drive(time: number, dcPoint: boolean) {
    for (let outputIndex = 0; outputIndex < this.no; outputIndex++) {
      const outputVoltage = this.bit(outputIndex) ? this.vhi : 0, edge = this.edges[outputIndex];
      if (edge.target !== outputVoltage || dcPoint) { if (dcPoint) this.edges[outputIndex] = new Edge(outputVoltage, edge.tr); else edge.go(time, outputVoltage); }
    }
  }
  stepMachine(time: number): boolean {
    let changed = false;
    for (let pass = 0; pass < 8; pass++) {
      let nextState: number | null = null;
      for (const transition of this.trans) {
        if (transition.from !== null && transition.from !== this.state) continue;
        if (transition.from === null && transition.to === this.state) continue;
        if (!reached(time, this.tEnter + transition.after)) continue;
        if (evalOps(transition.when, this.bits)) { nextState = transition.to; break; }
      }
      if (nextState === null) break;
      this.state = nextState; this.tEnter = time; changed = true;
    }
    return changed;
  }
  stampA(ctx: Ctx) {
    if (this.loadDiags.length) return;
    const groundNode = this.gnd();
    for (let inputIndex = 0; inputIndex < this.ni; inputIndex++) stG(ctx, this.n[inputIndex], groundNode, 1e-9);
    for (let outputIndex = 0; outputIndex < this.no; outputIndex++) stG(ctx, this.n[this.ni + outputIndex], groundNode, 1 / this.rout);
  }
  stampZ(ctx: Ctx) {
    if (this.loadDiags.length) return;
    const groundNode = this.gnd();
    for (let outputIndex = 0; outputIndex < this.no; outputIndex++) { const outputVoltage = this.edges[outputIndex].value(ctx.t); if (outputVoltage) stI(ctx, this.n[this.ni + outputIndex], groundNode, -outputVoltage / this.rout); }
  }
  event(ctx: Ctx) {
    if (this.clk !== 0 || this.loadDiags.length) return false;
    const groundVoltage = nv(ctx, this.gnd());
    for (let inputIndex = 0; inputIndex < this.ni; inputIndex++) if (this.th[inputIndex].want(nv(ctx, this.n[inputIndex]) - groundVoltage) !== this.th[inputIndex].state) return true;
    return false;
  }
  accept(ctx: Ctx) {
    if (this.loadDiags.length) return;
    const groundVoltage = nv(ctx, this.gnd());
    for (let inputIndex = 0; inputIndex < this.ni; inputIndex++) {
      const inputVoltage = nv(ctx, this.n[inputIndex]) - groundVoltage;
      if (ctx.dc) this.th[inputIndex].init(inputVoltage); else this.th[inputIndex].update(inputVoltage);
      this.bits[inputIndex] = this.th[inputIndex].state;
    }
    if (ctx.dc) {
      const previousTargets = this.edges.map(edge => edge.target);
      this.drive(ctx.t, true);
      if (this.edges.some((edge, outputIndex) => edge.target !== previousTargets[outputIndex])) this.changed = true;
    } else {
      let processTick = true;
      if (this.clk > 0) {
        processTick = reached(ctx.t, this.nextTick);
        if (processTick) this.nextTick = (Math.floor(ctx.t * this.clk + 1e-6) + 1) / this.clk;
      }
      if (processTick && this.stepMachine(ctx.t)) { this.drive(ctx.t, false); this.changed = true; }
    }
    // fsm.rs pin_currents at the accepted point
    let groundCurrent = 0;
    for (let inputIndex = 0; inputIndex < this.ni; inputIndex++) { const inputCurrent = (nv(ctx, this.n[inputIndex]) - groundVoltage) * 1e-9; this.pinI[inputIndex] = inputCurrent; groundCurrent -= inputCurrent; }
    for (let outputIndex = 0; outputIndex < this.no; outputIndex++) { const outputCurrent = (nv(ctx, this.n[this.ni + outputIndex]) - groundVoltage - this.edges[outputIndex].value(ctx.t)) / this.rout; this.pinI[this.ni + outputIndex] = outputCurrent; groundCurrent -= outputCurrent; }
    this.pinI[this.ni + this.no] = groundCurrent;
  }
  nextBreakpoint(time: number) {
    let nextBreakpoint = Infinity;
    if (this.clk > 0) {
      for (const tickTime of [this.nextTick, this.nextTick + 1 / this.clk]) if (tickTime > time && tickTime < nextBreakpoint) nextBreakpoint = tickTime;
    } else {
      for (const transition of this.trans) if ((transition.from === null || transition.from === this.state) && transition.after > 0) { const transitionTime = this.tEnter + transition.after; if (transitionTime > time && transitionTime < nextBreakpoint) nextBreakpoint = transitionTime; }
    }
    for (const edge of this.edges) nextBreakpoint = Math.min(nextBreakpoint, edge.nextBreakpoint(time));
    return nextBreakpoint;
  }
  extra() { return { state: this.state }; }
  save() { return [this.state, this.tEnter, this.nextTick]; }
  restore(saved: any) {
    if (Array.isArray(saved) && saved.length === 3 && Math.trunc(saved[0]) < this.names.length) {
      this.state = Math.trunc(saved[0]); this.tEnter = saved[1]; this.nextTick = saved[2];
      this.drive(0, true);
    }
  }
  snap() { return [this.state, this.tEnter, this.nextTick, this.edges.map(edge => edge.clone()), this.th.map(threshold => threshold.state), this.bits.slice()]; }
  unsnap(snapshot: any) { [this.state, this.tEnter, this.nextTick] = snapshot; this.edges = snapshot[3].map((edge: Edge) => edge.clone()); snapshot[4].forEach((state: boolean, inputIndex: number) => { this.th[inputIndex].state = state; }); this.bits = snapshot[5].slice(); }
}

export const DEVICES: Record<string, DevCtor> = { fsm: Fsm };
export const DISCRETE: string[] = ['fsm'];
export function dcGroups(_part: BscPart): number[][] | null { return null; }
