// The behavioural source of crates/bs-engine/src/devices/bsrc.rs, line for line: SPICE's B source and E / G VALUE / TABLE
// elements of the vendor networks `bspice models equiv` writes. Pins: + -, the control pins the expression reads, one
// s+ s- pair per sensed current (ns). out = "i": the expression flows from + through the source to -; out = "v": V(+) - V(-)
// = expression. The grammar, the precedence and ngspice's numbers (a / b by b +- 1e-32, a negative base only with an
// integer exponent, u(0) = 0.5, ln(0) = -1e99, pwl() continuing its end segments) are bsrc.rs's: see that file.
import type { BscPart } from '../../types';
import { Dev, nv, at, row, stI, type Ctx, type ParamSpec } from '../devices';
import type { DevCtor } from './index';

const MAX_OPS = 20000, MAX_VARS = 64, BIG = 1e300;

type F1 = 'abs' | 'sqrt' | 'exp' | 'expl' | 'ln' | 'log10' | 'sin' | 'cos' | 'tan' | 'asin' | 'acos' | 'atan' | 'sinh' | 'cosh' | 'tanh' | 'asinh' | 'acosh' | 'atanh' | 'floor' | 'ceil' | 'int' | 'nint' | 'sgn' | 'u' | 'uramp' | 'neg' | 'not';
type F2 = '+' | '-' | '*' | '/' | '^' | 'min' | 'max' | '<' | '>' | '<=' | '>=' | '==' | '!=' | '&&' | '||';
type Node =
  | { k: 'num'; v: number }
  | { k: 'v'; a: number; b: number | null }
  | { k: 'i'; s: number }
  | { k: 'time' }
  | { k: 'f1'; f: F1; a: Node }
  | { k: 'f2'; f: F2; a: Node; b: Node }
  | { k: 'cond'; c: Node; a: Node; b: Node }
  | { k: 'pwl'; x: Node; pts: [number, number][] };
type Tok = { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string } | { t: '(' } | { t: ')' } | { t: ',' };

function lex(s: string): Tok[] {
  const tokens: Tok[] = [];
  let pos = 0;
  const digit = (ch: string | undefined) => ch !== undefined && ch >= '0' && ch <= '9';
  const alpha = (ch: string | undefined) => ch !== undefined && /[A-Za-z_]/.test(ch);
  while (pos < s.length) {
    const ch = s[pos];
    if (/\s/.test(ch)) { pos++; continue; }
    if (digit(ch) || (ch === '.' && digit(s[pos + 1]))) {
      const start = pos;
      while (pos < s.length && (digit(s[pos]) || s[pos] === '.')) pos++;
      if (pos < s.length && (s[pos] === 'e' || s[pos] === 'E')) {
        let scan = pos + 1;
        if (scan < s.length && (s[scan] === '+' || s[scan] === '-')) scan++;
        if (digit(s[scan])) { pos = scan; while (digit(s[pos])) pos++; }
      }
      const text = s.slice(start, pos);
      // Rust's f64 parse: digits with at most one point and an exponent
      if (!/^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text)) throw new Error(`the number \`${text}\` does not read`);
      tokens.push({ t: 'num', v: parseFloat(text) });
      if (alpha(s[pos])) throw new Error(`a letter after the number \`${text}\` (the expression takes plain numbers)`);
      continue;
    }
    if (alpha(ch)) {
      const start = pos;
      while (pos < s.length && /[A-Za-z0-9_]/.test(s[pos])) pos++;
      tokens.push({ t: 'id', v: s.slice(start, pos).toLowerCase() });
      continue;
    }
    const pair = s.slice(pos, pos + 2);
    if (['**', '<=', '>=', '==', '!=', '&&', '||'].includes(pair)) { tokens.push({ t: 'op', v: pair === '**' ? '^' : pair }); pos += 2; continue; }
    if (ch === '(') tokens.push({ t: '(' });
    else if (ch === ')') tokens.push({ t: ')' });
    else if (ch === ',') tokens.push({ t: ',' });
    else if ('+-*/^<>!?:'.includes(ch)) tokens.push({ t: 'op', v: ch });
    else throw new Error(`the character \`${ch}\``);
    pos++;
  }
  return tokens;
}

const F1_NAMES: Record<string, F1> = { abs: 'abs', sqrt: 'sqrt', exp: 'exp', expl: 'expl', ln: 'ln', log: 'ln', log10: 'log10', sin: 'sin', cos: 'cos', tan: 'tan', asin: 'asin', acos: 'acos', atan: 'atan', sinh: 'sinh', cosh: 'cosh', tanh: 'tanh', asinh: 'asinh', acosh: 'acosh', atanh: 'atanh', floor: 'floor', ceil: 'ceil', int: 'int', nint: 'nint', sgn: 'sgn', u: 'u', uramp: 'uramp' };

class Parser {
  k = 0; depth = 0;
  constructor(private t: Tok[]) {}
  peek(): Tok | undefined { return this.t[this.k]; }
  isOp(o: string) { const p = this.peek(); return p !== undefined && p.t === 'op' && p.v === o; }
  eat(o: string) { if (!this.isOp(o)) throw new Error(`\`${o}\` expected`); this.k++; }
  expr(): Node {
    if (++this.depth > 200) throw new Error('the expression is nested too deep');
    const cond = this.or();
    let node = cond;
    if (this.isOp('?')) { this.k++; const thenNode = this.expr(); this.eat(':'); const elseNode = this.expr(); node = { k: 'cond', c: cond, a: thenNode, b: elseNode }; }
    this.depth--;
    return node;
  }
  bin(ops: string[], next: () => Node): Node {
    let left = next();
    for (;;) {
      const op = ops.find(x => this.isOp(x));
      if (op === undefined) return left;
      this.k++;
      left = { k: 'f2', f: op as F2, a: left, b: next() };
    }
  }
  or(): Node { return this.bin(['||'], () => this.and()); }
  and(): Node { return this.bin(['&&'], () => this.eq()); }
  eq(): Node { return this.bin(['==', '!='], () => this.rel()); }
  rel(): Node { return this.bin(['<=', '>=', '<', '>'], () => this.add()); }
  add(): Node { return this.bin(['+', '-'], () => this.mul()); }
  mul(): Node { return this.bin(['*', '/'], () => this.unary()); }
  unary(): Node {
    if (this.isOp('-')) { this.k++; return { k: 'f1', f: 'neg', a: this.unary() }; }
    if (this.isOp('+')) { this.k++; return this.unary(); }
    if (this.isOp('!')) { this.k++; return { k: 'f1', f: 'not', a: this.unary() }; }
    return this.pow();
  }
  pow(): Node {
    let left = this.atom();
    while (this.isOp('^')) {
      this.k++;
      const right = this.isOp('-') || this.isOp('+') || this.isOp('!') ? this.unaryAtom() : this.atom();
      left = { k: 'f2', f: '^', a: left, b: right };
    }
    return left;
  }
  unaryAtom(): Node {
    if (this.isOp('-')) { this.k++; return { k: 'f1', f: 'neg', a: this.unaryAtom() }; }
    if (this.isOp('+')) { this.k++; return this.unaryAtom(); }
    if (this.isOp('!')) { this.k++; return { k: 'f1', f: 'not', a: this.unaryAtom() }; }
    return this.atom();
  }
  args(): Node[] {
    if (this.peek()?.t !== '(') throw new Error('`(` expected');
    this.k++;
    const list: Node[] = [];
    if (this.peek()?.t === ')') { this.k++; return list; }
    for (;;) {
      list.push(this.expr());
      const tok = this.peek();
      if (tok?.t === ',') this.k++;
      else if (tok?.t === ')') { this.k++; return list; }
      else throw new Error('`,` or `)` expected');
    }
  }
  static index(n: Node): number {
    if (n.k === 'num' && n.v >= 0 && Number.isInteger(n.v) && n.v < 1e6) return n.v;
    throw new Error('v() and i() take pin / branch numbers');
  }
  atom(): Node {
    const tok = this.peek();
    if (tok === undefined) throw new Error('the expression ends early');
    this.k++;
    if (tok.t === 'num') return { k: 'num', v: tok.v };
    if (tok.t === '(') { const inner = this.expr(); if (this.peek()?.t !== ')') throw new Error('`)` expected'); this.k++; return inner; }
    if (tok.t !== 'id') throw new Error(`\`${JSON.stringify(tok)}\` where an operand belongs`);
    const id = tok.v;
    if (id === 'time') return { k: 'time' };
    // the constants of ngspice-47's B source (checked on the dll: V=2*pi*e gives 17.0794684), as a name without `(`
    if (this.peek()?.t !== '(' && (id === 'pi' || id === 'e')) return { k: 'num', v: id === 'pi' ? Math.PI : Math.E };
    const args = this.args(), nargs = args.length;
    const one = (fn: F1): Node => { if (nargs !== 1) throw new Error(`${id}() takes one argument`); return { k: 'f1', f: fn, a: args[0] }; };
    const two = (fn: F2): Node => { if (nargs !== 2) throw new Error(`${id}() takes two arguments`); return { k: 'f2', f: fn, a: args[0], b: args[1] }; };
    if (id === 'v') {
      if (nargs === 1) return { k: 'v', a: Parser.index(args[0]), b: null };
      if (nargs === 2) return { k: 'v', a: Parser.index(args[0]), b: Parser.index(args[1]) };
      throw new Error('v() takes one or two pins');
    }
    if (id === 'i' && nargs === 1) return { k: 'i', s: Parser.index(args[0]) };
    if (id in F1_NAMES) return one(F1_NAMES[id]);
    if (id === 'min') return two('min');
    if (id === 'max') return two('max');
    if (id === 'pow' || id === 'pwr') return two('^');
    if (id === 'if' && nargs === 3) return { k: 'cond', c: args[0], a: args[1], b: args[2] };
    if (id === 'limit' && nargs === 3) {
      const [arg, loBound, hiBound] = args;
      return { k: 'f2', f: 'min', a: { k: 'f2', f: 'max', a: arg, b: { k: 'f2', f: 'min', a: loBound, b: hiBound } }, b: { k: 'f2', f: 'max', a: loBound, b: hiBound } };
    }
    if (id === 'pwl' && nargs >= 3 && nargs % 2 === 1) {
      const pts: [number, number][] = [];
      for (let idx = 1; idx < nargs; idx += 2) {
        const px = numOf(args[idx]), py = numOf(args[idx + 1]);
        if (px === null || py === null) throw new Error('pwl() takes number points');
        pts.push([px, py]);
      }
      for (let idx = 1; idx < pts.length; idx++) if (!(pts[idx - 1][0] < pts[idx][0])) throw new Error('the pwl() points must be in ascending x');
      return { k: 'pwl', x: args[0], pts };
    }
    throw new Error(`the function \`${id}\` with ${nargs} argument${nargs === 1 ? '' : 's'}`);
  }
}

function numOf(node: Node): number | null {
  if (node.k === 'num') return node.v;
  if (node.k === 'f1' && node.f === 'neg') { const neg = numOf(node.a); return neg === null ? null : -neg; }
  return null;
}

export function parseExpr(s: string): Node {
  const tokens = lex(s);
  if (!tokens.length) throw new Error('the expression is empty');
  const parser = new Parser(tokens);
  const root = parser.expr();
  if (parser.k !== tokens.length) throw new Error(`text after the end of the expression (\`${JSON.stringify(tokens[parser.k])}\`)`);
  return root;
}

type Op = { o: 'num'; v: number } | { o: 'var'; k: number } | { o: 'time' } | { o: 'f1'; f: F1 } | { o: 'f2'; f: F2 } | { o: 'cond' } | { o: 'pwl'; pts: [number, number][] };
export interface Prog { pins: number[]; senses: number; ops: Op[]; usesTime: boolean }

/** bsrc.rs Prog::compile */
export function compileExpr(src: string, npins: number, ns: number): Prog {
  const root = parseExpr(src);
  const pins: number[] = [], ops: Op[] = [], senses: number[] = [];
  let usesTime = false;
  const varPin = (pin: number) => { let slot = pins.indexOf(pin); if (slot < 0) { pins.push(pin); slot = pins.length - 1; } return slot; };
  const emit = (node: Node): void => {
    switch (node.k) {
      case 'num': ops.push({ o: 'num', v: node.v }); break;
      case 'v': ops.push({ o: 'var', k: varPin(node.a) }); if (node.b !== null) { ops.push({ o: 'var', k: varPin(node.b) }); ops.push({ o: 'f2', f: '-' }); } break;
      case 'i': senses.push(node.s); ops.push({ o: 'var', k: -1 - node.s }); break;
      case 'time': usesTime = true; ops.push({ o: 'time' }); break;
      case 'f1': emit(node.a); ops.push({ o: 'f1', f: node.f }); break;
      case 'f2': emit(node.a); emit(node.b); ops.push({ o: 'f2', f: node.f }); break;
      case 'cond': emit(node.c); emit(node.a); emit(node.b); ops.push({ o: 'cond' }); break;
      case 'pwl': emit(node.x); ops.push({ o: 'pwl', pts: node.pts }); break;
    }
  };
  emit(root);
  const ctlEnd = npins - 2 * ns;
  if (ctlEnd < 0) throw new Error('more sense branches than pins');
  const overPin = pins.find(k => k >= ctlEnd);
  if (overPin !== undefined) throw new Error(`v(${overPin}) refers past the control pins (the part has ${npins} pins, ${ns} sense branch${ns === 1 ? '' : 'es'})`);
  const overSense = senses.find(s => s >= ns);
  if (overSense !== undefined) throw new Error(`i(${overSense}) refers past the ${ns} sense branch${ns === 1 ? '' : 'es'}`);
  const nPin = pins.length;
  for (const op of ops) if (op.o === 'var' && op.k < 0) op.k = nPin + (-1 - op.k);
  if (ops.length > MAX_OPS) throw new Error(`${ops.length} operations (${MAX_OPS} are handled)`);
  if (nPin + ns > MAX_VARS) throw new Error(`${nPin + ns} variables (${MAX_VARS} are handled)`);
  return { pins, senses: ns, ops, usesTime };
}

const fin = (x: number) => (Number.isNaN(x) ? 0 : Math.min(Math.max(x, -BIG), BIG));
const sgn = (a: number) => (a > 0 ? 1 : a < 0 ? -1 : 0);
/** round half to even (ngspice nint) */
function nint(x: number): number { const r = Math.round(x); return Math.abs(x - Math.trunc(x)) === 0.5 ? 2 * Math.round(x / 2) : r; }
function power(x: number, y: number): [number, number, number] {
  if (x > 0) { const v = Math.pow(x, y); return [v, y * Math.pow(x, y - 1), v * Math.log(x)]; }
  if (x === 0) { if (y > 0) return [0, y === 1 ? 1 : 0, 0]; return [y === 0 ? 1 : 0, 0, 0]; }
  const r = Math.round(y);
  // within 4.5e-11 of an integer (measured on the dll, bsrc.rs power)
  if (Math.abs(y - r) <= 4.5e-11) return [Math.pow(x, r), r * Math.pow(x, r - 1), 0];
  return [0, 0, 0];
}
function pwl(p: [number, number][], x: number): [number, number] {
  if (p.length === 1) return [p[0][1], 0];
  const n = p.length;
  let k: number;
  if (x <= p[0][0]) k = 0;
  else if (x >= p[n - 1][0]) k = n - 2;
  else { let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p[m][0] <= x) lo = m; else hi = m; } k = lo; }
  const [x0, y0] = p[k], [x1, y1] = p[k + 1];
  const s = (y1 - y0) / (x1 - x0);
  return [y0 + s * (x - x0), s];
}
function f1(f: F1, a: number): [number, number] {
  switch (f) {
    case 'neg': return [-a, -1];
    case 'not': return [a === 0 ? 1 : 0, 0];
    case 'abs': return [Math.abs(a), sgn(a)];
    case 'sqrt': if (a > 0) { const s = Math.sqrt(a); return [s, 0.5 / s]; } return [0, 0];
    case 'exp': { const v = Math.exp(Math.min(a, 700)); return [v, a > 700 ? 0 : v]; }
    // ngspice's exp in its LTspice compatibility (Simulate's mode): exp(14) (1 + x - 14) above 14
    case 'expl': { if (a > 14) { const e = Math.exp(14); return [e * (1 + a - 14), e]; } const v = Math.exp(a); return [v, v]; }
    case 'ln': return a > 0 ? [Math.log(a), 1 / a] : [-1e99, 0];
    case 'log10': return a > 0 ? [Math.log10(a), 1 / (a * Math.LN10)] : [-1e99, 0];
    case 'sin': return [Math.sin(a), Math.cos(a)];
    case 'cos': return [Math.cos(a), -Math.sin(a)];
    case 'tan': { const t = Math.tan(a); return [t, 1 + t * t]; }
    case 'asin': return Math.abs(a) < 1 ? [Math.asin(a), 1 / Math.sqrt(1 - a * a)] : [Math.asin(Math.min(Math.max(a, -1), 1)), 0];
    case 'acos': return Math.abs(a) < 1 ? [Math.acos(a), -1 / Math.sqrt(1 - a * a)] : [Math.acos(Math.min(Math.max(a, -1), 1)), 0];
    case 'atan': return [Math.atan(a), 1 / (1 + a * a)];
    case 'sinh': { const b = Math.min(Math.max(a, -700), 700); return [Math.sinh(b), Math.cosh(b)]; }
    case 'cosh': { const b = Math.min(Math.max(a, -700), 700); return [Math.cosh(b), Math.sinh(b)]; }
    case 'tanh': { const t = Math.tanh(a); return [t, 1 - t * t]; }
    case 'asinh': return [Math.asinh(a), 1 / Math.sqrt(a * a + 1)];
    case 'acosh': return a > 1 ? [Math.acosh(a), 1 / Math.sqrt(a * a - 1)] : [0, 0];
    case 'atanh': return Math.abs(a) < 1 ? [Math.atanh(a), 1 / (1 - a * a)] : [a > 0 ? BIG : -BIG, 0];
    case 'floor': return [Math.floor(a), 0];
    case 'ceil': return [Math.ceil(a), 0];
    case 'int': return [Math.trunc(a), 0];
    case 'nint': return [nint(a), 0];
    case 'sgn': return [sgn(a), 0];
    case 'u': return [a > 0 ? 1 : a < 0 ? 0 : 0.5, 0];
    case 'uramp': return a > 0 ? [a, 1] : [0, 0];
  }
}
function f2(f: F2, a: number, b: number): [number, number, number] {
  const B = (c: boolean): [number, number, number] => [c ? 1 : 0, 0, 0];
  switch (f) {
    case '+': return [a + b, 1, 1];
    case '-': return [a - b, 1, -1];
    case '*': return [a * b, b, a];
    case '/': { const d = b >= 0 ? b + 1e-32 : b - 1e-32, q = a / d; return [q, 1 / d, -q / d]; }
    case '^': return power(a, b);
    case 'min': return a <= b ? [a, 1, 0] : [b, 0, 1];
    case 'max': return a >= b ? [a, 1, 0] : [b, 0, 1];
    case '<': return B(a < b);
    case '>': return B(a > b);
    case '<=': return B(a <= b);
    case '>=': return B(a >= b);
    case '==': return B(a === b);
    case '!=': return B(a !== b);
    case '&&': return B(a !== 0 && b !== 0);
    case '||': return B(a !== 0 || b !== 0);
  }
}

/** bsrc.rs eval: the value at the variables x and time t, the gradient into grad */
export function evalProg(prog: Prog, vars: ArrayLike<number>, time: number, grad: number[]): number {
  const nVars = prog.pins.length + prog.senses;
  const stack: number[] = [];
  const grads: number[] = [];
  for (const op of prog.ops) {
    switch (op.o) {
      case 'num': stack.push(op.v); for (let j = 0; j < nVars; j++) grads.push(0); break;
      case 'var': { stack.push(vars[op.k]); const base = grads.length; for (let j = 0; j < nVars; j++) grads.push(0); grads[base + op.k] = 1; break; }
      case 'time': stack.push(time); for (let j = 0; j < nVars; j++) grads.push(0); break;
      case 'f1': {
        const top = stack.length - 1, [value, deriv] = f1(op.f, stack[top]);
        stack[top] = value;
        for (let j = top * nVars; j < (top + 1) * nVars; j++) grads[j] = fin(grads[j] * deriv);
        break;
      }
      case 'f2': {
        const top = stack.length - 2, [value, derivA, derivB] = f2(op.f, stack[top], stack[top + 1]);
        stack[top] = value; stack.pop();
        for (let j = 0; j < nVars; j++) grads[top * nVars + j] = fin(derivA * grads[top * nVars + j] + derivB * grads[(top + 1) * nVars + j]);
        grads.length = (top + 1) * nVars;
        break;
      }
      case 'cond': {
        const top = stack.length - 3, pick = stack[top] !== 0 ? top + 1 : top + 2;
        stack[top] = stack[pick]; stack.length = top + 1;
        for (let j = 0; j < nVars; j++) grads[top * nVars + j] = grads[pick * nVars + j];
        grads.length = (top + 1) * nVars;
        break;
      }
      case 'pwl': {
        const top = stack.length - 1, [value, deriv] = pwl(op.pts, stack[top]);
        stack[top] = value;
        for (let j = top * nVars; j < (top + 1) * nVars; j++) grads[j] = fin(grads[j] * deriv);
        break;
      }
    }
  }
  for (let j = 0; j < nVars; j++) grad[j] = grads[j];
  return fin(stack[0]);
}

/** bsrc.rs BSrc */
class BSrc extends Dev {
  spec: ParamSpec = { out: { def: 'i', str: true }, expr: { def: '', str: true }, ns: { def: 0 } };
  nl = true; iter = true;
  prog: Prog = { pins: [], senses: 0, ops: [{ o: 'num', v: 0 }], usesTime: false };
  volt = false; ns = 0;
  xl: number[] = []; g: number[] = []; tl = 0;
  setup() {
    const params = this.part.p ?? {};
    const outKind = String(params.out ?? 'i').trim().toLowerCase();
    this.ns = Math.min(64, Math.max(0, Math.round(Number(params.ns ?? 0)) || 0));
    const bad = (msg: string) => { this.loadDiags = [{ code: 'E_PARAM', message: `${this.id} (bsrc): ${msg}.`, fix: 'Write expr in the grammar of DEVICES.md (bsrc), out = "v" or "i".', severity: 'error' }]; this.fatal = { code: 'E_PARAM', message: `${this.id} (bsrc): ${msg}.`, fix: 'Write expr in the grammar of DEVICES.md (bsrc), out = "v" or "i".' }; };
    if (outKind !== 'v' && outKind !== 'i') { bad('out must be "v" or "i"'); return; }
    this.volt = outKind === 'v';
    if (this.n.length < 2 + 2 * this.ns) { bad(`${this.n.length} pins for the output and ${this.ns} sense branches`); return; }
    if (typeof params.expr !== 'string') { bad('has no expr'); return; }
    try { this.prog = compileExpr(params.expr, this.n.length, this.ns); } catch (err) { bad(`the expression does not read: ${(err as Error).message}`); return; }
    const nVars = this.prog.pins.length + this.ns;
    this.xl = new Array(nVars).fill(0);
    this.g = new Array(nVars).fill(0);
    // the sense branches first, then the output branch (out = v)
    this.nBranch = this.ns + (this.volt ? 1 : 0);
  }
  private vars(c: Ctx, vals: number[]) {
    const nPins = this.prog.pins.length;
    for (let idx = 0; idx < nPins; idx++) vals[idx] = nv(c, this.n[this.prog.pins[idx]]);
    for (let idx = 0; idx < this.ns; idx++) vals[nPins + idx] = c.x[this.br + idx];
  }
  private senseRows(idx: number): [number, number] { const base = this.n.length - 2 * this.ns; return [row(this.n[base + 2 * idx]), row(this.n[base + 2 * idx + 1])]; }
  stampA(c: Ctx) {
    const [nodeP, nodeM] = [row(this.n[0]), row(this.n[1])];
    if (this.volt) { const vRow = this.br + this.ns; at(c, nodeP, vRow, 1); at(c, nodeM, vRow, -1); at(c, vRow, nodeP, 1); at(c, vRow, nodeM, -1); }
    for (let idx = 0; idx < this.ns; idx++) { const [sp, sm] = this.senseRows(idx), iRow = this.br + idx; at(c, sp, iRow, 1); at(c, sm, iRow, -1); at(c, iRow, sp, 1); at(c, iRow, sm, -1); }
  }
  stampNL(c: Ctx) {
    const value = evalProg(this.prog, this.xl, this.tl = c.t, this.g);
    let offset = value;
    for (let idx = 0; idx < this.g.length; idx++) offset -= this.g[idx] * this.xl[idx];
    const nPins = this.prog.pins.length;
    const col = (idx: number) => (idx < nPins ? row(this.n[this.prog.pins[idx]]) : this.br + (idx - nPins));
    if (this.volt) {
      const vRow = this.br + this.ns;
      c.z[vRow] += offset;
      for (let idx = 0; idx < this.g.length; idx++) at(c, vRow, col(idx), -this.g[idx]);
    } else {
      const [nodeP, nodeM] = [row(this.n[0]), row(this.n[1])];
      stI(c, this.n[0], this.n[1], offset);
      for (let idx = 0; idx < this.g.length; idx++) { at(c, nodeP, col(idx), this.g[idx]); at(c, nodeM, col(idx), -this.g[idx]); }
    }
  }
  update(c: Ctx) {
    const vals = new Array(this.xl.length).fill(0);
    this.vars(c, vals);
    let moved = 0;
    for (let idx = 0; idx < vals.length; idx++) { moved = Math.max(moved, Math.abs(vals[idx] - this.xl[idx]) - 1e-9 - 1e-6 * Math.abs(vals[idx])); this.xl[idx] = vals[idx]; }
    return moved > 0 ? moved : 0;
  }
  accept(c: Ctx) {
    const vals = new Array(this.xl.length).fill(0);
    this.vars(c, vals);
    const grads = new Array(this.xl.length).fill(0);
    const current = this.volt ? c.x[this.br + this.ns] : evalProg(this.prog, vals, c.t, grads);
    this.pinI = this.n.map(() => 0);
    this.pinI[0] = current; this.pinI[1] = -current;
    const base = this.n.length - 2 * this.ns;
    for (let idx = 0; idx < this.ns; idx++) { const senseI = c.x[this.br + idx]; this.pinI[base + 2 * idx] = senseI; this.pinI[base + 2 * idx + 1] = -senseI; }
  }
}

export const DEVICES: Record<string, DevCtor> = { bsrc: BSrc as unknown as DevCtor };
export const DISCRETE: string[] = [];
/** checks.rs dc_info for bsrc: out = v joins + and -, every sense pair is a 0 V branch; the control pins draw nothing */
export function dcGroups(part: BscPart): number[][] | null {
  if (part.type !== 'bsrc') return null;
  const n = part.pins.length, ns = Math.min(Math.max(0, Math.round(Number(part.p?.ns ?? 0)) || 0), Math.floor(Math.max(0, n - 2) / 2));
  const groups: number[][] = [];
  if (String(part.p?.out ?? 'i').trim().toLowerCase() === 'v') groups.push([0, 1]);
  for (let k = 0; k < ns; k++) groups.push([n - 2 * ns + 2 * k, n - 2 * ns + 2 * k + 1]);
  return groups;
}
