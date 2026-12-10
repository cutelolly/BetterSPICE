// The MCU language compiler, ported from crates/bs-engine/src/devices/ext/mcu_lang.rs (tokenize, the parser, compile):
// one instruction list per thread (the main program, each every, each when) that mcu.ts interprets against the pins. The
// same grammar, precedence, error texts and instruction set as the Rust compiler (docs/MCU_PERIPHERALS.md). A program in
// the Arduino style is lowered first (mcu-syntax.ts, mcu_syntax.rs) and its line numbers mapped back.
import { needsLowering, lower } from './mcu-syntax';

export type Tk = { k: 'id'; s: string } | { k: 'num'; v: number; u: string } | { k: 'str'; s: string } | { k: 'op'; s: string };
interface Tok { t: Tk; col: number }
export class LangErr extends Error { constructor(public line: number, public col: number, public msg: string) { super(msg); } }
const err = (line: number, col: number, msg: string): never => { throw new LangErr(line, col, msg); };

const OPS = ['<=', '>=', '==', '!=', '<<', '>>', '+', '-', '*', '/', '%', '(', ')', ',', '<', '>', '=', '&', '|', '.'];
// Rust char classes (char::is_alphabetic, is_alphanumeric, is_whitespace)
export const isAlpha = (ch: string | undefined) => ch !== undefined && /^\p{Alphabetic}$/u.test(ch);
export const isAlnum = (ch: string | undefined) => ch !== undefined && /^[\p{Alphabetic}\p{N}]$/u.test(ch);
export const isWs = (ch: string | undefined) => ch !== undefined && /^\s$/u.test(ch);
export const isDigit = (ch: string | undefined) => ch !== undefined && ch >= '0' && ch <= '9';
export const isIdent = (text: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(text);

/** Rust's Display of an f64 (no exponent: 1e-7 is 0.0000001, 1e21 is 1000000000000000000000) */
export function rustF64(value: number): string {
  if (!isFinite(value)) return isNaN(value) ? 'NaN' : value > 0 ? 'inf' : '-inf';
  if (Object.is(value, -0)) return '-0';
  const plainText = String(value);
  if (!/e/.test(plainText)) return plainText;
  const negative = value < 0, [mantissaText, exponentText] = Math.abs(value).toString().split('e'), exponent = Number(exponentText), [intPart, fracPart = ''] = mantissaText.split('.');
  const digits = intPart + fracPart;
  let result: string;
  if (exponent >= 0) { const pointAt = intPart.length + exponent; result = digits.length <= pointAt ? digits + '0'.repeat(pointAt - digits.length) : digits.slice(0, pointAt) + '.' + digits.slice(pointAt); }
  else result = '0.' + '0'.repeat(-exponent - 1) + digits;
  return (negative ? '-' : '') + result;
}

export function didYouMean(name: string, candidates: string[]): string {
  const distance = (leftText: string, rightText: string) => {
    const left = [...leftText], right = [...rightText];
    const table: number[][] = Array.from({ length: left.length + 1 }, (_, row) => { const cells = new Array(right.length + 1).fill(0); cells[0] = row; return cells; });
    for (let col = 0; col <= right.length; col++) table[0][col] = col;
    for (let row = 1; row <= left.length; row++) for (let col = 1; col <= right.length; col++) {
      table[row][col] = Math.min(table[row - 1][col - 1] + (left[row - 1] !== right[col - 1] ? 1 : 0), table[row - 1][col] + 1, table[row][col - 1] + 1);
      if (row > 1 && col > 1 && left[row - 1] === right[col - 2] && left[row - 2] === right[col - 1]) table[row][col] = Math.min(table[row][col], table[row - 2][col - 2] + 1);
    }
    return table[left.length][right.length];
  };
  const limit = Math.min(2, Math.max(1, Math.floor([...name].length / 3)));
  let best: [number, string] | null = null;
  const lower = (text: string) => text.replace(/[A-Z]/g, ch => ch.toLowerCase());
  for (const candidate of candidates) {
    if (candidate === name) continue;
    const dist = distance(lower(name), lower(candidate));
    if (dist <= limit && (!best || dist < best[0])) best = [dist, candidate];
  }
  return best ? ` Did you mean ${best[1]}?` : '';
}

function stripComment(line: string): string {
  let inString = false;
  for (let pos = 0; pos < line.length; pos++) {
    const ch = line[pos];
    if (ch === '"') inString = !inString;
    else if (ch === '\\' && inString) pos++;
    else if (ch === '#' && !inString) return line.slice(0, pos);
    else if (ch === '/' && !inString && line[pos + 1] === '/') return line.slice(0, pos);
  }
  return line;
}

function unitScale(suffix: string): [number, string] | null {
  if (suffix === '') return [1, ' '];
  if (suffix === '%') return [0.01, '%'];
  const units: [string, string][] = [['baud', ' '], ['bps', ' '], ['bits', ' '], ['bit', ' '], ['Hz', 'H'], ['hz', 'H'], ['ohm', 'O'], ['Ohm', 'O'], ['Ω', 'O'], ['V', 'V'], ['v', 'V'], ['A', 'A'], ['s', 's'], ['S', 's']];
  let prefix = suffix, unit = ' ';
  for (const [unitText, code] of units) if (suffix.endsWith(unitText)) { prefix = suffix.slice(0, suffix.length - unitText.length); unit = code; break; }
  const scales: Record<string, number> = { '': 1, p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, meg: 1e6, G: 1e9 };
  if (!(prefix in scales)) return null;
  return [scales[prefix], unit];
}
/** Rust str::parse::<f64> of digits, dots and an exponent */
function parseF64(text: string): number | null { if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text)) return null; return Number(text); }

function tokenize(line: string, lineNo: number): Tok[] {
  const chars = [...stripComment(line)];
  const tokens: Tok[] = [];
  let pos = 0;
  while (pos < chars.length) {
    const ch = chars[pos], colNo = pos + 1;
    if (isWs(ch)) pos++;
    else if (ch === '"') {
      let stringText = '';
      pos++;
      for (;;) {
        const cur = chars[pos];
        if (cur === undefined) err(lineNo, colNo, 'the text has no closing quote. End it with "');
        if (cur === '"') { pos++; break; }
        if (cur === '\\') { const escape = chars[pos + 1]; stringText += escape === 'n' ? '\n' : escape === 'r' ? '\r' : escape === 't' ? '\t' : escape === undefined ? '\\' : escape; pos += 2; }
        else { stringText += cur; pos++; }
      }
      tokens.push({ t: { k: 'str', s: stringText }, col: colNo });
    } else if (isDigit(ch) || (ch === '.' && isDigit(chars[pos + 1]))) {
      const startPos = pos;
      if (ch === '0' && ['x', 'X', 'b', 'B'].includes(chars[pos + 1] ?? '')) {
        const radix = chars[pos + 1] === 'x' || chars[pos + 1] === 'X' ? 16 : 2;
        pos += 2;
        const digitsStart = pos;
        const isRadixDigit = (digit: string) => radix === 16 ? /^[0-9a-fA-F]$/.test(digit) : digit === '0' || digit === '1';
        while (pos < chars.length && (isRadixDigit(chars[pos]) || chars[pos] === '_')) pos++;
        const digitText = chars.slice(digitsStart, pos).filter(digit => digit !== '_').join('');
        // u64::from_str_radix: an empty or too long text is not a number
        if (!digitText.length || (radix === 16 ? digitText.replace(/^0+/, '').length > 16 : digitText.replace(/^0+/, '').length > 64)) err(lineNo, colNo, `${chars.slice(startPos, pos).join('')} is not a number`);
        const numberValue = Number(BigInt((radix === 16 ? '0x' : '0b') + digitText));
        if (pos < chars.length && isAlnum(chars[pos])) err(lineNo, colNo, `${chars.slice(startPos, pos + 1).join('')} is not a number. Hex numbers look like 0x3C`);
        tokens.push({ t: { k: 'num', v: numberValue, u: ' ' }, col: colNo });
        continue;
      }
      while (pos < chars.length && (isDigit(chars[pos]) || chars[pos] === '.' || chars[pos] === '_')) pos++;
      let numberText = chars.slice(startPos, pos).filter(digit => digit !== '_').join('');
      if (pos < chars.length && (chars[pos] === 'e' || chars[pos] === 'E') && (isDigit(chars[pos + 1]) || ((chars[pos + 1] === '-' || chars[pos + 1] === '+') && isDigit(chars[pos + 2])))) {
        const expStart = pos;
        pos += 2;
        while (pos < chars.length && isDigit(chars[pos])) pos++;
        numberText += chars.slice(expStart, pos).join('');
      }
      if (pos + 1 < chars.length && 'pnumkKMGR'.includes(chars[pos]) && isDigit(chars[pos + 1]) && !numberText.includes('.')) {
        const prefix = chars[pos];
        pos++;
        const digitsStart = pos;
        while (pos < chars.length && isDigit(chars[pos])) pos++;
        numberText = `${numberText}.${chars.slice(digitsStart, pos).join('')}`;
        let unitText = '';
        while (pos < chars.length && (isAlpha(chars[pos]) || chars[pos] === 'Ω')) { unitText += chars[pos]; pos++; }
        const unit = unitScale(`${prefix === 'R' ? '' : prefix}${unitText}`);
        if (!unit) err(lineNo, colNo, `${chars.slice(startPos, pos).join('')} is not a number with a unit. Write e.g. 4k7, 10ms, 25kHz`);
        const numberValue = parseF64(numberText);
        if (numberValue === null) err(lineNo, colNo, `${numberText} is not a number`);
        tokens.push({ t: { k: 'num', v: numberValue! * unit![0], u: unit![1] }, col: colNo });
        continue;
      }
      const numberValue = parseF64(numberText);
      if (numberValue === null) err(lineNo, colNo, `${numberText} is not a number`);
      // `50%` is a percentage, `7%3` is 7 modulo 3: a % right before a digit, a name or a bracket is the operator
      const isPercent = (index: number) => { const next = chars[index + 1]; return !(next !== undefined && (isAlnum(next) || next === '_' || next === '(' || next === '.')); };
      let unitEnd = pos;
      while (unitEnd < chars.length && (isAlpha(chars[unitEnd]) || (chars[unitEnd] === '%' && isPercent(unitEnd)) || chars[unitEnd] === 'Ω' || chars[unitEnd] === 'µ')) unitEnd++;
      const unitText = chars.slice(pos, unitEnd).join('');
      pos = unitEnd;
      const unit = unitScale(unitText);
      if (!unit) err(lineNo, colNo, `${numberText}${unitText} is not a number with a unit. Write e.g. 10ms, 100us, 25kHz, 3.3V, 4k7, 50%`);
      tokens.push({ t: { k: 'num', v: numberValue! * unit![0], u: unit![1] }, col: colNo });
    } else if (isAlpha(ch) || ch === '_') {
      const startPos = pos;
      while (pos < chars.length && (isAlnum(chars[pos]) || chars[pos] === '_')) pos++;
      tokens.push({ t: { k: 'id', s: chars.slice(startPos, pos).join('') }, col: colNo });
    } else {
      const pairText = chars.slice(pos, pos + 2).join('');
      const op = OPS.find(candidate => pairText.startsWith(candidate));
      if (!op) err(lineNo, colNo, `'${ch}' is not part of the language`);
      pos += op!.length;
      tokens.push({ t: { k: 'op', s: op! }, col: colNo });
    }
  }
  return tokens;
}

/** The tokens of one piece of text (numbers with units become values), for mcu-syntax.ts; null when it does not tokenize. */
export function tokenizeForSyntax(text: string): Tk[] | null { try { return tokenize(text, 1).map(token => token.t); } catch { return null; } }

// ------------------------------------------------------------------ program
export type BusKind = 'uart' | 'i2c' | 'spi' | 'can';
export type PinKind =
  | { k: 'out'; od: boolean; high: boolean } | { k: 'in'; pull: number } | { k: 'analog'; bits: number } | { k: 'dac'; bits: number }
  | { k: 'pwm'; freq: number } | { k: 'comp'; of: number; dead: number } | { k: 'bus'; bus: number; line: number };
export interface PinDecl { name: string; kind: PinKind; line: number; phys: string | null }
export interface BusDecl { name: string; kind: BusKind; rate: number; pins: number[]; line: number }
export type Field = 'byte' | 'id' | 'len' | 'ack' | 'counts';
export type Func = 'min' | 'max' | 'abs' | 'clamp' | 'round' | 'floor' | 'map';
export type Bin = 'add' | 'sub' | 'mul' | 'div' | 'rem' | 'lt' | 'gt' | 'le' | 'ge' | 'eq' | 'ne' | 'and' | 'or' | 'band' | 'bor' | 'shl' | 'shr';
export type Expr =
  | { k: 'num'; v: number } | { k: 'var'; i: number } | { k: 'pin'; i: number } | { k: 'field'; i: number; bus: boolean; f: Field; arg: Expr | null }
  | { k: 'time' } | { k: 'neg'; a: Expr } | { k: 'not'; a: Expr } | { k: 'bin'; op: Bin; a: Expr; b: Expr } | { k: 'call'; f: Func; args: Expr[] };
export type Item = { k: 'str'; s: string } | { k: 'expr'; e: Expr } | { k: 'font'; s: string };
export type Ins =
  | { k: 'set'; pin: number; e: Expr } | { k: 'level'; pin: number; op: number } | { k: 'var'; v: number; e: Expr } | { k: 'wait'; e: Expr }
  | { k: 'jmp'; to: number } | { k: 'jz'; e: Expr; to: number } | { k: 'repInit'; s: number; e: Expr } | { k: 'repTest'; s: number; to: number }
  | { k: 'back'; to: number } | { k: 'loopBack'; to: number } | { k: 'print'; items: Item[]; nonl: boolean }
  | { k: 'send'; bus: number; items: Item[]; into: number | null } | { k: 'read'; bus: number; addr: Expr | null; n: Expr | null; v: number } | { k: 'end' };
export type Trig = { k: 'main' } | { k: 'every'; per: number } | { k: 'rise'; pin: number } | { k: 'fall'; pin: number } | { k: 'change'; pin: number } | { k: 'gets'; bus: number };
export interface Thread { trig: Trig; code: Ins[]; lines: number[] }
export interface Program { pins: PinDecl[]; buses: BusDecl[]; vars: string[]; threads: Thread[]; nslots: number }

const KEYWORDS = ['pin', 'bus', 'loop', 'every', 'when', 'end', 'if', 'else', 'while', 'repeat', 'wait', 'print', 'nonl', 'send', 'read', 'into', 'on', 'off', 'toggle', 'high', 'low', 'is', 'and', 'or', 'not', 'rises', 'falls', 'changes', 'gets', 'time',
  'true', 'false', 'font', 'out', 'in', 'analog', 'dac', 'pwm', 'pullup', 'pulldown', 'opendrain', 'bits', 'uart', 'i2c', 'spi', 'can'];
const FUNCS: Record<string, [Func, number]> = { min: ['min', 2], max: ['max', 2], abs: ['abs', 1], clamp: ['clamp', 3], round: ['round', 1], floor: ['floor', 1], map: ['map', 5] };
const funcOf = (name: string) => Object.prototype.hasOwnProperty.call(FUNCS, name) ? FUNCS[name] : null;

function tkText(token: Tk): string {
  if (token.k === 'id') return token.s;
  if (token.k === 'num') return rustF64(token.v);
  if (token.k === 'str') return `"${token.s}"`;
  return token.s;
}

class Cur {
  k = 0;
  constructor(public t: Tok[], public ln: number) {}
  peek(): Tk | undefined { return this.t[this.k]?.t; }
  col(): number { const token = this.t[this.k]; return token ? token.col : this.t.length ? this.t[this.t.length - 1].col + 1 : 1; }
  next(): Tk | undefined { const token = this.t[this.k]?.t; this.k++; return token; }
  isOp(opSymbol: string) { const token = this.peek(); return token?.k === 'op' && token.s === opSymbol; }
  isWord(wordText: string) { const token = this.peek(); return token?.k === 'id' && token.s === wordText; }
  done() { return this.k >= this.t.length; }
  word(what: string): string { const colNo = this.col(), token = this.next(); if (token?.k === 'id') return token.s; return err(this.ln, colNo, `expected ${what}`); }
  endOfLine(after: string) { if (!this.done()) err(this.ln, this.col(), `unexpected ${tkText(this.t[this.k].t)} after ${after}. Put one statement per line`); }
}

type Term = { k: 'end' } | { k: 'else'; cond: Expr | null } | { k: 'eof' };
const busWord = (kind: BusKind) => kind;

class Parser {
  li = 0;
  prog: Program = { pins: [], buses: [], vars: [], threads: [], nslots: 0 };
  assigned: boolean[] = [];
  firstRead: ([number, number] | null)[] = [];
  constructor(public lines: { n: number; toks: Tok[] }[]) {}
  pin(name: string) { const index = this.prog.pins.findIndex(declaration => declaration.name === name); return index < 0 ? null : index; }
  bus(name: string) { const index = this.prog.buses.findIndex(declaration => declaration.name === name); return index < 0 ? null : index; }
  var(name: string) {
    const index = this.prog.vars.indexOf(name);
    if (index >= 0) return index;
    this.prog.vars.push(name); this.assigned.push(false); this.firstRead.push(null);
    return this.prog.vars.length - 1;
  }
  checkNewName(name: string, line: number, col: number) {
    if (KEYWORDS.includes(name) || funcOf(name)) err(line, col, `${name} is a word of the language. Pick another name`);
    if (name === 'VDD' || name === 'GND') err(line, col, `${name} is the supply pin. Pick another name`);
    if (['HIGH', 'LOW', 'INPUT', 'OUTPUT', 'INPUT_PULLUP', 'INPUT_PULLDOWN', 'RISING', 'FALLING', 'CHANGE'].includes(name)) err(line, col, `${name} is a constant of the Arduino-style language. Pick another name`);
    if (this.pin(name) !== null || this.bus(name) !== null) err(line, col, `${name} is declared twice. Give every pin and bus its own name`);
  }

  declPin(cur: Cur) {
    const colNo = cur.col();
    const name = cur.word('a pin name after pin, e.g. pin LED out');
    this.checkNewName(name, cur.ln, colNo);
    let phys: string | null = null;
    if (cur.isOp('=')) {
      cur.next();
      const physCol = cur.col(), token = cur.next();
      if (token?.k === 'id') phys = token.s; else err(cur.ln, physCol, `write the chip pin after =, e.g. pin ${name} = PA0 analog`);
    }
    const kindCol = cur.col(), kindToken = cur.next();
    if (kindToken?.k !== 'id') err(cur.ln, kindCol, `say what ${name} is: pin ${name} out, in, analog, dac or pwm 1kHz`);
    const kindWord = (kindToken as { s: string }).s;
    let kind: PinKind;
    if (kindWord === 'out') {
      let od = false, high = false;
      for (let option = cur.peek(); option?.k === 'id'; option = cur.peek()) {
        if (option.s === 'opendrain') od = true; else if (option.s === 'high') high = true; else if (option.s === 'low') high = false;
        else err(cur.ln, cur.col(), `${option.s} is not an option of an output. Write opendrain or high`);
        cur.next();
      }
      kind = { k: 'out', od, high };
    } else if (kindWord === 'in') {
      const token = cur.peek();
      let pull = 0;
      if (token?.k === 'id' && token.s === 'pullup') pull = 1;
      else if (token?.k === 'id' && token.s === 'pulldown') pull = -1;
      else if (token !== undefined) err(cur.ln, cur.col(), 'an input takes pullup or pulldown, or nothing');
      if (pull !== 0) cur.next();
      kind = { k: 'in', pull };
    } else if (kindWord === 'analog' || kindWord === 'dac') {
      let bits = 12;
      const token = cur.peek();
      if (token?.k === 'num' && token.u === ' ') {
        const bitsCol = cur.col();
        if (token.v >= 1 && token.v <= 24 && Number.isInteger(token.v)) { bits = token.v; cur.next(); } else err(cur.ln, bitsCol, 'bits takes a number from 1 to 24, e.g. 12bit');
      } else if (cur.isWord('bits')) {
        cur.next();
        const bitsCol = cur.col(), numberToken = cur.next();
        if (numberToken?.k === 'num' && numberToken.v >= 1 && numberToken.v <= 24) bits = Math.trunc(numberToken.v); else err(cur.ln, bitsCol, 'bits takes a number from 1 to 24, e.g. bits 10');
      }
      kind = kindWord === 'analog' ? { k: 'analog', bits } : { k: 'dac', bits };
    } else if (kindWord === 'pwm') {
      const freqCol = cur.col(), numberToken = cur.next();
      let freq = 1e3;
      if (numberToken?.k === 'num' && numberToken.v > 0 && (numberToken.u === 'H' || numberToken.u === ' ')) freq = numberToken.v;
      else if (numberToken?.k === 'num') err(cur.ln, freqCol, 'a pwm frequency is in Hz, e.g. pin FAN pwm 25kHz');
      kind = { k: 'pwm', freq };
    } else if (kindWord === 'complement') {
      const mainCol = cur.col();
      const main = cur.word(`the pwm pin ${name} complements, e.g. pin ${name} complement HI dead 200ns`);
      const mainPin = this.pin(main);
      if (mainPin === null) return err(cur.ln, mainCol, `${main} is not declared. Declare the pwm pin first: pin ${main} pwm 20kHz`);
      if (this.prog.pins[mainPin].kind.k !== 'pwm') err(cur.ln, mainCol, `${main} is not a pwm pin. A complement follows a pin declared pin ${main} pwm 20kHz`);
      if (this.prog.pins.some(declaration => declaration.kind.k === 'comp' && declaration.kind.of === mainPin)) err(cur.ln, mainCol, `${main} already has a complementary pin. A pwm pin has at most one`);
      let dead = 0;
      if (cur.isWord('dead')) {
        cur.next();
        const deadCol = cur.col(), numberToken = cur.next();
        if (numberToken?.k === 'num' && numberToken.u === 's' && numberToken.v >= 0) dead = numberToken.v;
        else if (numberToken?.k === 'num' && numberToken.u === ' ' && numberToken.v === 0) dead = 0;
        else err(cur.ln, deadCol, 'dead takes a time, e.g. dead 200ns');
      }
      kind = { k: 'comp', of: mainPin, dead };
    } else if (kindWord === 'input' || kindWord === 'output' || kindWord === 'adc') return err(cur.ln, kindCol, `write ${kindWord === 'input' ? 'in' : kindWord === 'output' ? 'out' : 'analog'} instead of ${kindWord}`);
    else return err(cur.ln, kindCol, `${kindWord} is not a pin kind. Write out, in, analog, dac, pwm or complement`);
    cur.endOfLine('the pin declaration');
    this.prog.pins.push({ name, kind, line: cur.ln, phys });
  }

  declBus(cur: Cur) {
    const colNo = cur.col();
    const name = cur.word('a bus name after bus, e.g. bus OLED i2c SDA SCL');
    this.checkNewName(name, cur.ln, colNo);
    const kindCol = cur.col();
    const kindWord = cur.word('the bus kind: uart, i2c, spi or can');
    const busKinds: Record<string, [BusKind, string[], number]> = { uart: ['uart', ['TX', 'RX'], 9600], i2c: ['i2c', ['SDA', 'SCL'], 100e3], spi: ['spi', ['SCK', 'MOSI', 'MISO', 'CS'], 1e6], can: ['can', ['TX', 'RX'], 500e3] };
    if (!Object.prototype.hasOwnProperty.call(busKinds, kindWord)) err(cur.ln, kindCol, `${kindWord} is not a bus kind. Write uart, i2c, spi or can`);
    const [kind, roleNames, defaultRate] = busKinds[kindWord];
    const busIndex = this.prog.buses.length, pinIndices: number[] = [];
    for (let roleIndex = 0; roleIndex < roleNames.length; roleIndex++) {
      const pinCol = cur.col(), token = cur.peek();
      if (token?.k !== 'id') err(cur.ln, pinCol, `name the ${kindWord} pins: bus ${name} ${kindWord} ${roleNames.join(' ')}`);
      const pinName = (token as { s: string }).s;
      cur.next();
      this.checkNewName(pinName, cur.ln, pinCol);
      pinIndices.push(this.prog.pins.length);
      this.prog.pins.push({ name: pinName, kind: { k: 'bus', bus: busIndex, line: roleIndex }, line: cur.ln, phys: null });
    }
    const rateCol = cur.col(), token = cur.peek();
    let rate: number;
    if (token?.k === 'num' && token.v > 0) { rate = token.v; cur.next(); }
    else if (token === undefined) rate = defaultRate;
    else return err(cur.ln, rateCol, `the last word is the rate, e.g. ${({ uart: '115200', i2c: '400kHz', spi: '1MHz', can: '500k' } as const)[kind]}`);
    cur.endOfLine('the bus declaration');
    this.prog.buses.push({ name, kind, rate, pins: pinIndices, line: cur.ln });
  }

  // ---------------------------------------------------------- expressions
  expr(cur: Cur): Expr { let left = this.andE(cur); while (cur.isWord('or')) { cur.next(); const right = this.andE(cur); left = { k: 'bin', op: 'or', a: left, b: right }; } return left; }
  andE(cur: Cur): Expr { let left = this.notE(cur); while (cur.isWord('and')) { cur.next(); const right = this.notE(cur); left = { k: 'bin', op: 'and', a: left, b: right }; } return left; }
  notE(cur: Cur): Expr { if (cur.isWord('not')) { cur.next(); return { k: 'not', a: this.notE(cur) }; } return this.borE(cur); }
  borE(cur: Cur): Expr { let left = this.bandE(cur); while (cur.isOp('|')) { cur.next(); const right = this.bandE(cur); left = { k: 'bin', op: 'bor', a: left, b: right }; } return left; }
  bandE(cur: Cur): Expr { let left = this.eqE(cur); while (cur.isOp('&')) { cur.next(); const right = this.eqE(cur); left = { k: 'bin', op: 'band', a: left, b: right }; } return left; }
  eqE(cur: Cur): Expr {
    let left = this.relE(cur);
    if (cur.isWord('is')) {
      cur.next();
      let negated = false;
      if (cur.isWord('not')) { cur.next(); negated = true; }
      const wordCol = cur.col(), token = cur.next();
      let isHigh: boolean;
      if (token?.k === 'id' && (token.s === 'high' || token.s === 'on')) isHigh = true;
      else if (token?.k === 'id' && (token.s === 'low' || token.s === 'off')) isHigh = false;
      else return err(cur.ln, wordCol, 'write is high or is low');
      const comparison: Expr = { k: 'bin', op: isHigh ? 'ne' : 'eq', a: left, b: { k: 'num', v: 0 } };
      return negated ? { k: 'not', a: comparison } : comparison;
    }
    for (;;) {
      let operator: Bin;
      if (cur.isOp('==')) operator = 'eq'; else if (cur.isOp('!=')) operator = 'ne';
      else if (cur.isOp('=')) return err(cur.ln, cur.col(), 'to compare, write == (one = sets a value)');
      else return left;
      cur.next();
      const right = this.relE(cur);
      left = { k: 'bin', op: operator, a: left, b: right };
    }
  }
  relE(cur: Cur): Expr {
    let left = this.shiftE(cur);
    for (;;) {
      const operator: Bin | null = cur.isOp('<') ? 'lt' : cur.isOp('>') ? 'gt' : cur.isOp('<=') ? 'le' : cur.isOp('>=') ? 'ge' : null;
      if (!operator) return left;
      cur.next();
      left = { k: 'bin', op: operator, a: left, b: this.shiftE(cur) };
    }
  }
  shiftE(cur: Cur): Expr { let left = this.addE(cur); for (;;) { const operator: Bin | null = cur.isOp('<<') ? 'shl' : cur.isOp('>>') ? 'shr' : null; if (!operator) return left; cur.next(); left = { k: 'bin', op: operator, a: left, b: this.addE(cur) }; } }
  addE(cur: Cur): Expr { let left = this.mulE(cur); for (;;) { const operator: Bin | null = cur.isOp('+') ? 'add' : cur.isOp('-') ? 'sub' : null; if (!operator) return left; cur.next(); left = { k: 'bin', op: operator, a: left, b: this.mulE(cur) }; } }
  mulE(cur: Cur): Expr { let left = this.unary(cur); for (;;) { const operator: Bin | null = cur.isOp('*') ? 'mul' : cur.isOp('/') ? 'div' : cur.isOp('%') ? 'rem' : null; if (!operator) return left; cur.next(); left = { k: 'bin', op: operator, a: left, b: this.unary(cur) }; } }
  unary(cur: Cur): Expr { if (cur.isOp('-')) { cur.next(); return { k: 'neg', a: this.unary(cur) }; } return this.primary(cur); }
  primary(cur: Cur): Expr {
    const colNo = cur.col(), lineNo = cur.ln, token = cur.next();
    if (token === undefined) return err(lineNo, colNo, 'the line ends where a value is expected');
    if (token.k === 'num') return { k: 'num', v: token.v };
    if (token.k === 'op' && token.s === '(') {
      const groupedExpr = this.expr(cur);
      if (!cur.isOp(')')) err(lineNo, cur.col(), 'a ( has no matching )');
      cur.next();
      return groupedExpr;
    }
    if (token.k === 'str') return err(lineNo, colNo, 'text can only be printed or sent: print "..." or send BUS "..."');
    if (token.k !== 'id') return err(lineNo, colNo, `expected a value, got ${tkText(token)}`);
    const wordText = token.s;
    if (wordText === 'true' || wordText === 'high' || wordText === 'on') return { k: 'num', v: 1 };
    if (wordText === 'false' || wordText === 'low' || wordText === 'off') return { k: 'num', v: 0 };
    if (wordText === 'time') return { k: 'time' };
    const functionSpec = funcOf(wordText);
    if (functionSpec) {
      const [functionId, arity] = functionSpec;
      if (!cur.isOp('(')) err(lineNo, cur.col(), `${wordText} needs its values in brackets, e.g. ${wordText}(${new Array(arity).fill('x').join(', ')})`);
      cur.next();
      const callArgs: Expr[] = [];
      for (;;) { callArgs.push(this.expr(cur)); if (cur.isOp(',')) { cur.next(); continue; } break; }
      if (!cur.isOp(')')) err(lineNo, cur.col(), `${wordText}(...) is missing its )`);
      cur.next();
      if (callArgs.length !== arity) err(lineNo, colNo, `${wordText} takes ${arity} value${arity === 1 ? '' : 's'}, got ${callArgs.length}`);
      return { k: 'call', f: functionId, args: callArgs };
    }
    const pinIndex = this.pin(wordText), busIndex = this.bus(wordText);
    if (cur.isOp('.')) {
      cur.next();
      const fieldCol = cur.col();
      const fieldText = cur.word('a field after the dot, e.g. .byte');
      if (!['byte', 'id', 'len', 'ack', 'counts'].includes(fieldText)) err(lineNo, fieldCol, `${fieldText} is not a field. Use .byte, .byte(k), .id, .len, .ack or .counts`);
      const field = fieldText as Field;
      let fieldArg: Expr | null = null;
      if (field === 'byte' && cur.isOp('(')) {
        cur.next();
        fieldArg = this.expr(cur);
        if (!cur.isOp(')')) err(lineNo, cur.col(), 'byte(k) is missing its )');
        cur.next();
      }
      if (busIndex !== null) {
        const busKind = this.prog.buses[busIndex].kind;
        const allowed = field === 'byte' ? true : field === 'id' || field === 'len' ? busKind === 'can' : field === 'ack' ? busKind === 'i2c' || busKind === 'can' : false;
        if (!allowed) err(lineNo, fieldCol, `${wordText} is a ${busWord(busKind)} bus. It has no .${fieldText}`);
        return { k: 'field', i: busIndex, bus: true, f: field, arg: fieldArg };
      }
      if (pinIndex !== null) {
        if (field !== 'counts' || this.prog.pins[pinIndex].kind.k !== 'analog') err(lineNo, fieldCol, `only analog pins have a field (.counts). ${wordText} has no .${fieldText}`);
        return { k: 'field', i: pinIndex, bus: false, f: field, arg: null };
      }
      return err(lineNo, colNo, `${wordText} is not a pin or bus`);
    }
    if (pinIndex !== null) {
      const pinKind = this.prog.pins[pinIndex].kind;
      if (pinKind.k === 'bus') { const busName = this.prog.buses[pinKind.bus].name; err(lineNo, colNo, `${wordText} is a line of bus ${busName}. Read data with ${busName}.byte`); }
      return { k: 'pin', i: pinIndex };
    }
    if (busIndex !== null) err(lineNo, colNo, `${wordText} is a bus. Read a field like ${wordText}.byte`);
    if (KEYWORDS.includes(wordText)) err(lineNo, colNo, `${wordText} cannot be used as a value here`);
    if (!isIdent(wordText)) err(lineNo, colNo, `${wordText} is not a name`);
    const varIndex = this.var(wordText);
    if (this.firstRead[varIndex] === null) this.firstRead[varIndex] = [lineNo, colNo];
    return { k: 'var', i: varIndex };
  }
  items(cur: Cur): Item[] {
    const itemList: Item[] = [];
    while (!cur.done() && !cur.isWord('into') && !cur.isWord('nonl')) {
      const token = cur.peek();
      if (token?.k === 'str') { itemList.push({ k: 'str', s: token.s }); cur.next(); }
      else if (cur.isWord('font')) {
        cur.next();
        const fontCol = cur.col(), fontText = cur.next();
        if (fontText?.k === 'str') itemList.push({ k: 'font', s: fontText.s }); else err(cur.ln, fontCol, 'font takes a text: font "HELLO"');
      } else {
        if (cur.isOp(',')) { cur.next(); continue; }
        itemList.push({ k: 'expr', e: this.expr(cur) });
      }
    }
    return itemList;
  }
  intoVar(cur: Cur, required: boolean, what: string): number | null {
    if (cur.isWord('into')) {
      cur.next();
      const varCol = cur.col();
      const name = cur.word('a variable name after into');
      if (this.pin(name) !== null || this.bus(name) !== null || KEYWORDS.includes(name) || funcOf(name)) err(cur.ln, varCol, `${name} cannot hold a value. Use a variable name like x`);
      const varIndex = this.var(name);
      this.assigned[varIndex] = true;
      cur.endOfLine('the variable');
      return varIndex;
    }
    if (required) return err(cur.ln, cur.col(), `${what} needs into and a variable, e.g. ${what} into x`);
    cur.endOfLine('the values');
    return null;
  }

  // ---------------------------------------------------------- statements
  static emit(thread: Thread, instruction: Ins, lineNo: number) { thread.code.push(instruction); thread.lines.push(lineNo); return thread.code.length - 1; }
  static patch(thread: Thread, atIndex: number, target: number) { const instruction = thread.code[atIndex]; if (instruction.k === 'jmp' || instruction.k === 'jz' || instruction.k === 'repTest') instruction.to = target; }
  stmts(thread: Thread, isTop: boolean, opener: string): Term {
    const afterLoop = { l: null as number | null };
    while (this.li < this.lines.length) {
      const lineIndex = this.li++;
      const lineNo = this.lines[lineIndex].n;
      const term = this.stmt(thread, isTop, this.lines[lineIndex].toks, lineNo, afterLoop);
      if (term) {
        if (isTop) err(lineNo, 1, `${term.k === 'end' ? 'end' : 'else'} without an open block (loop, every, when, if, while, repeat)`);
        return term;
      }
    }
    if (!isTop) { const lineNo = this.lines.length ? this.lines[this.lines.length - 1].n : 1; err(lineNo, 1, `the ${opener} block has no end. Close it with end`); }
    return { k: 'eof' };
  }
  block(thread: Thread, opener: string, lineNo: number) {
    const term = this.stmts(thread, false, opener);
    if (term.k === 'else') err(lineNo, 1, `else belongs to an if, not to ${opener}`);
    if (term.k === 'eof') err(lineNo, 1, `the ${opener} block has no end`);
  }
  ifChain(thread: Thread, condition: Expr, lineNo: number) {
    const jumpZero = Parser.emit(thread, { k: 'jz', e: condition, to: 0 }, lineNo);
    const term = this.stmts(thread, false, 'if');
    if (term.k === 'end') Parser.patch(thread, jumpZero, thread.code.length);
    else if (term.k === 'else' && term.cond === null) {
      const jump = Parser.emit(thread, { k: 'jmp', to: 0 }, lineNo);
      Parser.patch(thread, jumpZero, thread.code.length);
      const elseTerm = this.stmts(thread, false, 'else');
      if (elseTerm.k !== 'end') err(this.lines[this.li - 1].n, 1, 'an if has only one else. Close it with end');
      Parser.patch(thread, jump, thread.code.length);
    } else if (term.k === 'else') {
      const jump = Parser.emit(thread, { k: 'jmp', to: 0 }, lineNo);
      Parser.patch(thread, jumpZero, thread.code.length);
      const elseLine = this.lines[this.li - 1].n;
      this.ifChain(thread, term.cond!, elseLine);
      Parser.patch(thread, jump, thread.code.length);
    } else err(lineNo, 1, 'the if block has no end');
  }
  timeExpr(cur: Cur, what: string): Expr {
    const colNo = cur.col(), token = cur.peek();
    if (token?.k === 'num' && cur.t.length === cur.k + 1) {
      if (token.u === 'H') err(cur.ln, colNo, `${what} takes a time like 10ms, not a frequency`);
      if (token.u !== 's' && token.v !== 0) { const timeText = tkText(token); err(cur.ln, colNo, `${what} ${timeText} needs a unit: write ${what} ${timeText}ms or ${what} ${timeText}s`); }
    }
    if (cur.done()) err(cur.ln, colNo, `${what} needs a time, e.g. ${what} 10ms`);
    return this.expr(cur);
  }
  stmt(thread: Thread, isTop: boolean, tokens: Tok[], lineNo: number, afterLoop: { l: number | null }): Term | null {
    if (!tokens.length) return null;
    const cur = new Cur(tokens, lineNo);
    const startCol = cur.col(), firstToken = cur.peek();
    if (firstToken === undefined) return null;
    if (firstToken.k !== 'id') return err(lineNo, startCol, `a line starts with a statement or a name, not ${tkText(firstToken)}`);
    const wordText = firstToken.s;
    const requireTop = (feature: string) => { if (!isTop) err(lineNo, startCol, `${feature} only works at the top of the program, outside other blocks`); };
    const isDeclaration = ['pin', 'bus', 'every', 'when'].includes(wordText);
    if (isTop && !isDeclaration && afterLoop.l !== null) err(lineNo, startCol, `this never runs: the loop on line ${afterLoop.l} repeats forever. Move it above the loop or into every / when`);
    switch (wordText) {
      case 'pin': case 'bus':
        requireTop(wordText); cur.next();
        if (wordText === 'pin') this.declPin(cur); else this.declBus(cur);
        break;
      case 'loop': {
        requireTop('loop'); cur.next(); cur.endOfLine('loop');
        if (afterLoop.l !== null) err(lineNo, startCol, 'a program has one loop. Use every for other periodic work');
        const loopStart = thread.code.length;
        this.block(thread, 'loop', lineNo);
        Parser.emit(thread, { k: 'loopBack', to: loopStart }, lineNo);
        afterLoop.l = lineNo;
        break;
      }
      case 'every': {
        requireTop('every'); cur.next();
        const periodCol = cur.col(), numberToken = cur.next(), atEnd = cur.done();
        let period: number;
        if (numberToken?.k === 'num' && numberToken.u === 's' && atEnd && numberToken.v > 0) period = numberToken.v;
        else if (numberToken?.k === 'num' && numberToken.u === 'H' && atEnd && numberToken.v > 0) period = 1 / numberToken.v;
        else return err(lineNo, periodCol, 'every takes a fixed time like every 1ms (or a rate like every 1kHz)');
        const everyThread: Thread = { trig: { k: 'every', per: period }, code: [], lines: [] };
        this.block(everyThread, 'every', lineNo);
        Parser.emit(everyThread, { k: 'end' }, lineNo);
        this.prog.threads.push(everyThread);
        break;
      }
      case 'when': {
        requireTop('when'); cur.next();
        const nameCol = cur.col();
        const pinName = cur.word('a pin or bus name: when BTN falls, when UART gets');
        const eventCol = cur.col();
        const eventWord = cur.word('rises, falls, changes or gets');
        cur.endOfLine('the event');
        let trigger: Trig;
        const busIndex = this.bus(pinName), pinIndex = this.pin(pinName);
        if (busIndex !== null) {
          if (eventWord !== 'gets') err(lineNo, eventCol, `a bus event is gets: when ${pinName} gets`);
          const busKind = this.prog.buses[busIndex].kind;
          if (busKind !== 'uart' && busKind !== 'can') err(lineNo, nameCol, `${pinName} is the ${busKind} master. Only uart and can buses receive on their own`);
          trigger = { k: 'gets', bus: busIndex };
        } else if (pinIndex !== null) {
          if (this.prog.pins[pinIndex].kind.k !== 'in') err(lineNo, nameCol, `${pinName} is not a digital input. Edge events need pin ${pinName} in`);
          if (eventWord === 'rises') trigger = { k: 'rise', pin: pinIndex };
          else if (eventWord === 'falls') trigger = { k: 'fall', pin: pinIndex };
          else if (eventWord === 'changes') trigger = { k: 'change', pin: pinIndex };
          else return err(lineNo, eventCol, `a pin event is rises, falls or changes: when ${pinName} falls`);
        } else return err(lineNo, nameCol, `${pinName} is not declared. Declare it first (pin ${pinName} in)`);
        const whenThread: Thread = { trig: trigger, code: [], lines: [] };
        this.block(whenThread, 'when', lineNo);
        Parser.emit(whenThread, { k: 'end' }, lineNo);
        this.prog.threads.push(whenThread);
        break;
      }
      case 'end': cur.next(); cur.endOfLine('end'); return { k: 'end' };
      case 'else':
        cur.next();
        if (cur.isWord('if')) { cur.next(); const condition = this.expr(cur); cur.endOfLine('the condition'); return { k: 'else', cond: condition }; }
        cur.endOfLine('else');
        return { k: 'else', cond: null };
      case 'if': {
        cur.next();
        if (cur.done()) err(lineNo, cur.col(), 'if needs a condition, e.g. if BTN is low');
        const condition = this.expr(cur);
        cur.endOfLine('the condition');
        this.ifChain(thread, condition, lineNo);
        break;
      }
      case 'while': {
        cur.next();
        if (cur.done()) err(lineNo, cur.col(), 'while needs a condition, e.g. while BTN is high');
        const condition = this.expr(cur);
        cur.endOfLine('the condition');
        const loopStart = thread.code.length;
        const jumpZero = Parser.emit(thread, { k: 'jz', e: condition, to: 0 }, lineNo);
        this.block(thread, 'while', lineNo);
        Parser.emit(thread, { k: 'back', to: loopStart }, lineNo);
        Parser.patch(thread, jumpZero, thread.code.length);
        break;
      }
      case 'repeat': {
        cur.next();
        if (cur.done()) err(lineNo, cur.col(), 'repeat needs a count, e.g. repeat 8');
        const countExpr = this.expr(cur);
        cur.endOfLine('the count');
        const slotIndex = this.prog.nslots++;
        Parser.emit(thread, { k: 'repInit', s: slotIndex, e: countExpr }, lineNo);
        const testIndex = Parser.emit(thread, { k: 'repTest', s: slotIndex, to: 0 }, lineNo);
        this.block(thread, 'repeat', lineNo);
        Parser.emit(thread, { k: 'back', to: testIndex }, lineNo);
        Parser.patch(thread, testIndex, thread.code.length);
        break;
      }
      case 'wait': {
        cur.next();
        const waitExpr = this.timeExpr(cur, 'wait');
        cur.endOfLine('the time');
        Parser.emit(thread, { k: 'wait', e: waitExpr }, lineNo);
        break;
      }
      case 'print': {
        cur.next();
        const itemList = this.items(cur);
        if (cur.isWord('into')) err(lineNo, cur.col(), 'print shows values. It has no into');
        const noNewline = cur.isWord('nonl');
        if (noNewline) cur.next();
        cur.endOfLine('the values');
        Parser.emit(thread, { k: 'print', items: itemList, nonl: noNewline }, lineNo);
        break;
      }
      case 'send': case 'read': {
        cur.next();
        const busCol = cur.col();
        const busName = cur.word(`a bus name after ${wordText}`);
        const busIndex = this.bus(busName);
        if (busIndex === null) return err(lineNo, busCol, `${busName} is not a bus. Declare it, e.g. bus ${busName} uart TX RX 9600`);
        const busKind = this.prog.buses[busIndex].kind;
        if (wordText === 'send') {
          const itemList = this.items(cur);
          if (!itemList.length) err(lineNo, cur.col(), `send ${busName} needs something to send`);
          const intoVarIndex = this.intoVar(cur, false, 'send');
          if (busKind === 'i2c' || busKind === 'can') {
            if (itemList[0].k !== 'expr') err(lineNo, busCol, `the first value after send ${busName} is the ${busKind === 'i2c' ? 'address, e.g. send OLED 0x3C 0x00 0xAF' : 'frame id, e.g. send CAN 0x123 1 2 3'}`);
            if (intoVarIndex !== null) err(lineNo, busCol, `send on ${busKind} has no into. Read the answer with ${busKind === 'i2c' ? 'read' : 'when ... gets'}`);
          } else if (busKind === 'uart' && intoVarIndex !== null) err(lineNo, busCol, 'a uart send has no into. Receive with read or when ... gets');
          Parser.emit(thread, { k: 'send', bus: busIndex, items: itemList, into: intoVarIndex }, lineNo);
        } else {
          let addressExpr: Expr | null = null, countExpr: Expr | null = null;
          if (busKind === 'i2c') {
            if (cur.done() || cur.isWord('into')) err(lineNo, cur.col(), `write read ${busName} ADDRESS COUNT into x, e.g. read ${busName} 0x48 2 into t`);
            addressExpr = this.borE(cur);
            countExpr = cur.isWord('into') ? { k: 'num', v: 1 } : this.borE(cur);
          } else if (busKind === 'spi') countExpr = cur.isWord('into') || cur.done() ? { k: 'num', v: 1 } : this.borE(cur);
          else if (busKind === 'can') err(lineNo, busCol, `receive CAN frames with when ${busName} gets`);
          const varIndex = this.intoVar(cur, true, `read ${busName}`)!;
          Parser.emit(thread, { k: 'read', bus: busIndex, addr: addressExpr, n: countExpr, v: varIndex }, lineNo);
        }
        break;
      }
      default: {
        cur.next();
        const pinIndex = this.pin(wordText);
        if (pinIndex !== null) {
          const pinKind = this.prog.pins[pinIndex].kind, nextToken = cur.peek();
          const levelWord = nextToken?.k === 'id' && ['on', 'off', 'toggle', 'high', 'low'].includes(nextToken.s) ? nextToken.s : null;
          if (levelWord) {
            if (pinKind.k !== 'out') err(lineNo, startCol, pinHint(wordText, pinKind, true));
            cur.next();
            cur.endOfLine(levelWord);
            Parser.emit(thread, { k: 'level', pin: pinIndex, op: levelWord === 'on' || levelWord === 'high' ? 1 : levelWord === 'off' || levelWord === 'low' ? 0 : 2 }, lineNo);
          } else if (cur.isOp('=')) {
            cur.next();
            if (['in', 'analog', 'bus', 'comp'].includes(pinKind.k)) err(lineNo, startCol, pinHint(wordText, pinKind, false));
            const valueExpr = this.expr(cur);
            cur.endOfLine('the value');
            Parser.emit(thread, { k: 'set', pin: pinIndex, e: valueExpr }, lineNo);
          } else err(lineNo, cur.col(), pinHint(wordText, pinKind, false));
        } else if (this.bus(wordText) !== null) err(lineNo, startCol, `${wordText} is a bus. Use send ${wordText} ... or read ${wordText} ...`);
        else if (cur.isOp('=')) {
          if (KEYWORDS.includes(wordText) || funcOf(wordText)) err(lineNo, startCol, `${wordText} is a word of the language. Pick another variable name`);
          cur.next();
          const valueExpr = this.expr(cur);
          cur.endOfLine('the value');
          const varIndex = this.var(wordText);
          this.assigned[varIndex] = true;
          Parser.emit(thread, { k: 'var', v: varIndex, e: valueExpr }, lineNo);
        } else {
          const nextWordToken = cur.peek();
          if (nextWordToken?.k === 'id' && ['on', 'off', 'toggle', 'high', 'low'].includes(nextWordToken.s)) err(lineNo, startCol, `${wordText} is not declared. Declare it first: pin ${wordText} out.${didYouMean(wordText, this.prog.pins.map(pin => pin.name))}`);
          err(lineNo, startCol, `${wordText} is not a statement. See the syntax list (pin, loop, wait, if, NAME on, NAME = value ...).${didYouMean(wordText, KEYWORDS)}`);
        }
      }
    }
    return null;
  }
}

function pinHint(name: string, kind: PinKind, level: boolean): string {
  switch (kind.k) {
    case 'out': return `write ${name} on, ${name} off, ${name} toggle or ${name} = 1`;
    case 'pwm': return `${name} is a pwm pin. Write ${name} = 0.5 for 50 % duty`;
    case 'dac': return `${name} is a dac pin. Write ${name} = 1.2V`;
    case 'in': return `${name} is an input. It cannot be set${level ? ' on or off' : ''}. Declare it pin ${name} out to drive it`;
    case 'analog': return `${name} is an analog input. It cannot be set. Read it: x = ${name}`;
    case 'bus': return `${name} is a bus line. The bus drives it. Use send / read on the bus`;
    case 'comp': return `${name} is a complementary pwm pin. It follows its pwm pin. Set the duty on that pin`;
  }
}

/** Rust str::lines: split at \n, a \r before it dropped, no last empty line after a final \n */
export function rustLines(text: string): string[] {
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.map(line => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

/** Compile a program (mcu_lang.rs compile): errors name the line and column the user wrote. */
export function compile(source: string): Program {
  if (needsLowering(source)) {
    const lowered = lower(source);
    let program: Program;
    try { program = compilePlain(lowered.text()); } catch (error) { if (error instanceof LangErr) throw lowered.remap(error); throw error; }
    for (const thread of program.threads) thread.lines = thread.lines.map(line => lowered.srcLine(line));
    for (const pinDecl of program.pins) pinDecl.line = lowered.srcLine(pinDecl.line);
    for (const busDecl of program.buses) busDecl.line = lowered.srcLine(busDecl.line);
    return program;
  }
  return compilePlain(source);
}

function compilePlain(source: string): Program {
  const parsedLines: { n: number; toks: Tok[] }[] = [];
  rustLines(source).forEach((lineText, lineIndex) => { const lineTokens = tokenize(lineText, lineIndex + 1); if (lineTokens.length) parsedLines.push({ n: lineIndex + 1, toks: lineTokens }); });
  const parser = new Parser(parsedLines);
  const mainThread: Thread = { trig: { k: 'main' }, code: [], lines: [] };
  parser.stmts(mainThread, true, 'program');
  const lastLine = mainThread.lines.length ? mainThread.lines[mainThread.lines.length - 1] : 1;
  Parser.emit(mainThread, { k: 'end' }, lastLine);
  parser.prog.threads.unshift(mainThread);
  for (let varIndex = 0; varIndex < parser.prog.vars.length; varIndex++) {
    if (parser.assigned[varIndex]) continue;
    const varName = parser.prog.vars[varIndex];
    const [readLine, readCol] = parser.firstRead[varIndex] ?? [1, 1];
    const candidates = [...parser.prog.pins.map(pin => pin.name), ...parser.prog.vars.filter((_, assignedIndex) => parser.assigned[assignedIndex])];
    err(readLine, readCol, `${varName} has no value: set it first (e.g. ${varName} = 0) or declare it as a pin (pin ${varName} in).${didYouMean(varName, candidates)}`);
  }
  return parser.prog;
}

export const formatErr = (partId: string, error: LangErr) => `${partId} line ${error.line} col ${error.col}: ${error.msg}`;

/** 5x7 font, ASCII 0x20..0x5A, 5 column bytes each (bit 0 = top row) */
const FONT5X7: number[][] = [
  [0x00, 0x00, 0x00, 0x00, 0x00], [0x00, 0x00, 0x5F, 0x00, 0x00], [0x00, 0x07, 0x00, 0x07, 0x00], [0x14, 0x7F, 0x14, 0x7F, 0x14], [0x24, 0x2A, 0x7F, 0x2A, 0x12],
  [0x23, 0x13, 0x08, 0x64, 0x62], [0x36, 0x49, 0x55, 0x22, 0x50], [0x00, 0x05, 0x03, 0x00, 0x00], [0x00, 0x1C, 0x22, 0x41, 0x00], [0x00, 0x41, 0x22, 0x1C, 0x00],
  [0x08, 0x2A, 0x1C, 0x2A, 0x08], [0x08, 0x08, 0x3E, 0x08, 0x08], [0x00, 0x50, 0x30, 0x00, 0x00], [0x08, 0x08, 0x08, 0x08, 0x08], [0x00, 0x60, 0x60, 0x00, 0x00],
  [0x20, 0x10, 0x08, 0x04, 0x02], [0x3E, 0x51, 0x49, 0x45, 0x3E], [0x00, 0x42, 0x7F, 0x40, 0x00], [0x42, 0x61, 0x51, 0x49, 0x46], [0x21, 0x41, 0x45, 0x4B, 0x31],
  [0x18, 0x14, 0x12, 0x7F, 0x10], [0x27, 0x45, 0x45, 0x45, 0x39], [0x3C, 0x4A, 0x49, 0x49, 0x30], [0x01, 0x71, 0x09, 0x05, 0x03], [0x36, 0x49, 0x49, 0x49, 0x36],
  [0x06, 0x49, 0x49, 0x29, 0x1E], [0x00, 0x36, 0x36, 0x00, 0x00], [0x00, 0x56, 0x36, 0x00, 0x00], [0x00, 0x08, 0x14, 0x22, 0x41], [0x14, 0x14, 0x14, 0x14, 0x14],
  [0x41, 0x22, 0x14, 0x08, 0x00], [0x02, 0x01, 0x51, 0x09, 0x06], [0x32, 0x49, 0x79, 0x41, 0x3E], [0x7E, 0x11, 0x11, 0x11, 0x7E], [0x7F, 0x49, 0x49, 0x49, 0x36],
  [0x3E, 0x41, 0x41, 0x41, 0x22], [0x7F, 0x41, 0x41, 0x22, 0x1C], [0x7F, 0x49, 0x49, 0x49, 0x41], [0x7F, 0x09, 0x09, 0x01, 0x01], [0x3E, 0x41, 0x41, 0x51, 0x32],
  [0x7F, 0x08, 0x08, 0x08, 0x7F], [0x00, 0x41, 0x7F, 0x41, 0x00], [0x20, 0x40, 0x41, 0x3F, 0x01], [0x7F, 0x08, 0x14, 0x22, 0x41], [0x7F, 0x40, 0x40, 0x40, 0x40],
  [0x7F, 0x02, 0x04, 0x02, 0x7F], [0x7F, 0x04, 0x08, 0x10, 0x7F], [0x3E, 0x41, 0x41, 0x41, 0x3E], [0x7F, 0x09, 0x09, 0x09, 0x06], [0x3E, 0x41, 0x51, 0x21, 0x5E],
  [0x7F, 0x09, 0x19, 0x29, 0x46], [0x46, 0x49, 0x49, 0x49, 0x31], [0x01, 0x01, 0x7F, 0x01, 0x01], [0x3F, 0x40, 0x40, 0x40, 0x3F], [0x1F, 0x20, 0x40, 0x20, 0x1F],
  [0x7F, 0x20, 0x18, 0x20, 0x7F], [0x63, 0x14, 0x08, 0x14, 0x63], [0x03, 0x04, 0x78, 0x04, 0x03], [0x61, 0x51, 0x49, 0x45, 0x43],
];
/** column bytes of a text in the 5x7 font, one blank column after each character */
export function fontBytes(text: string, bytes: number[]) {
  for (const char of text) {
    // char::to_ascii_uppercase leaves anything but a-z as it is
    const codePoint = (char >= 'a' && char <= 'z' ? char.toUpperCase() : char).codePointAt(0)!;
    bytes.push(...(codePoint >= 0x20 && codePoint <= 0x5a ? FONT5X7[codePoint - 0x20] : FONT5X7[31]), 0);
  }
}
/** text bytes as UTF-8 (Rust as_bytes) */
export function utf8(text: string): number[] { return [...new TextEncoder().encode(text)]; }
