// The Arduino-flavoured surface of the MCU language, ported from crates/bs-engine/src/devices/ext/mcu_syntax.rs: lower()
// turns a program with braces, setup / loop, digitalWrite(PIN, HIGH), analogRead(PIN), fn name(a) { ... }, every(50us)
// { ... }, on(BTN, FALLING) { ... } into the line-based text mcu-lang.ts compiles, every lowered line keeping the source
// line and column of its tokens. The same lexer, pin-role inference, inlining of user functions and error texts.
import { didYouMean, tokenizeForSyntax, LangErr, isAlpha, isAlnum, isWs, isDigit } from './mcu-lang';

type K = 'id' | 'num' | 'str' | 'op';
interface T { k: K; s: string; line: number; col: number }
const isOp = (token: T | undefined, symbol: string) => !!token && token.k === 'op' && token.s === symbol;
const isId = (token: T | undefined, text: string) => !!token && token.k === 'id' && token.s === text;
function syn(text: string, anchor: T): T {
  const firstChar = [...text][0];
  const kind: K = firstChar !== undefined && (isAlpha(firstChar) || firstChar === '_') ? 'id' : firstChar !== undefined && (isDigit(firstChar) || firstChar === '-') && text.length > 1 ? 'num' : 'op';
  return { k: kind, s: text, line: anchor.line, col: anchor.col };
}
const synId = (text: string, anchor: T): T => ({ k: 'id', s: text, line: anchor.line, col: anchor.col });
const synNum = (text: string, anchor: T): T => ({ k: 'num', s: text, line: anchor.line, col: anchor.col });
const err = (line: number, col: number, msg: string): never => { throw new LangErr(line, col, msg); };
const errAt = (anchor: T, msg: string): never => err(anchor.line, anchor.col, msg);

const OPS2 = ['&&', '||', '==', '!=', '<=', '>=', '<<', '>>', '+=', '-=', '*=', '/=', '++', '--'];

function lex(source: string): T[] {
  const chars = [...source];
  const tokens: T[] = [];
  let pos = 0, lineNo = 1, lineStart = 0;
  while (pos < chars.length) {
    const ch = chars[pos], colNo = pos - lineStart + 1;
    if (ch === '\n') { lineNo++; pos++; lineStart = pos; }
    else if (isWs(ch)) pos++;
    else if (ch === '#' || (ch === '/' && chars[pos + 1] === '/')) { while (pos < chars.length && chars[pos] !== '\n') pos++; }
    else if (ch === '/' && chars[pos + 1] === '*') {
      const commentLine = lineNo, commentCol = colNo;
      pos += 2;
      for (;;) {
        const cur = chars[pos], next = chars[pos + 1];
        if (cur === undefined) err(commentLine, commentCol, 'this /* comment has no closing */');
        if (cur === '*' && next === '/') { pos += 2; break; }
        if (cur === '\n') { lineNo++; pos++; lineStart = pos; } else pos++;
      }
    } else if (ch === "'" && ((chars[pos + 2] === "'" && chars[pos + 1] !== undefined && chars[pos + 1] !== '\\' && chars[pos + 1] !== "'") || (chars[pos + 1] === '\\' && chars[pos + 3] === "'"))) {
      // a C character constant: 'A' is 65, a backslash n is 10
      let charCode: number, charLength: number;
      if (chars[pos + 1] === '\\') { const escaped = chars[pos + 2]; charCode = escaped === 'n' ? 10 : escaped === 'r' ? 13 : escaped === 't' ? 9 : escaped === '0' ? 0 : escaped.codePointAt(0)!; charLength = 4; }
      else { charCode = chars[pos + 1].codePointAt(0)!; charLength = 3; }
      tokens.push({ k: 'num', s: String(charCode), line: lineNo, col: colNo });
      pos += charLength;
    } else if (ch === '"') {
      const startPos = pos;
      pos++;
      for (;;) {
        const cur = chars[pos];
        if (cur === undefined || cur === '\n') err(lineNo, colNo, 'the text has no closing quote. End it with "');
        if (cur === '"') { pos++; break; }
        if (cur === '\\') pos += 2; else pos++;
      }
      tokens.push({ k: 'str', s: chars.slice(startPos, pos).join(''), line: lineNo, col: colNo });
    } else if (isDigit(ch) || (ch === '.' && isDigit(chars[pos + 1]))) {
      const startPos = pos;
      const isHex = ch === '0' && ['x', 'X', 'b', 'B'].includes(chars[pos + 1] ?? '');
      while (pos < chars.length) {
        const digit = chars[pos];
        // `50%` is a percentage, `7%3` is 7 modulo 3
        const nextChar = chars[pos + 1];
        const isPercent = digit === '%' && !(nextChar !== undefined && (isAlnum(nextChar) || nextChar === '_' || nextChar === '(' || nextChar === '.'));
        if (isAlnum(digit) || digit === '_' || digit === '.' || isPercent || digit === 'µ' || digit === 'Ω') {
          if (!isHex && (digit === 'e' || digit === 'E') && (chars[pos + 1] === '-' || chars[pos + 1] === '+') && isDigit(chars[pos + 2])) { pos += 2; continue; }
          pos++;
        } else break;
      }
      tokens.push({ k: 'num', s: chars.slice(startPos, pos).join(''), line: lineNo, col: colNo });
    } else if (isAlpha(ch) || ch === '_') {
      const startPos = pos;
      while (pos < chars.length && (isAlnum(chars[pos]) || chars[pos] === '_')) pos++;
      tokens.push({ k: 'id', s: chars.slice(startPos, pos).join(''), line: lineNo, col: colNo });
    } else {
      const pairText = chars.slice(pos, pos + 2).join('');
      if (OPS2.includes(pairText)) { tokens.push({ k: 'op', s: pairText, line: lineNo, col: colNo }); pos += 2; }
      else if ('+-*/%()[]{},;:.=<>&|!?~^'.includes(ch)) { tokens.push({ k: 'op', s: ch, line: lineNo, col: colNo }); pos++; }
      else err(lineNo, colNo, `'${ch}' is not part of the language`);
    }
  }
  return tokens;
}

/** mcu_lang.rs blank: comments and strings blanked, newlines kept (the braces test of a program that does not lex) */
function blankBraces(source: string): boolean {
  const chars = [...source];
  let pos = 0;
  while (pos < chars.length) {
    const ch = chars[pos];
    if (ch === '"') { pos++; while (pos < chars.length && chars[pos] !== '"' && chars[pos] !== '\n') { if (chars[pos] === '\\') pos++; pos++; } if (chars[pos] === '"') pos++; }
    else if ((ch === '/' && chars[pos + 1] === '/') || (ch === '#' && chars[pos + 1] !== '{')) { while (pos < chars.length && chars[pos] !== '\n') pos++; }
    else if (ch === '/' && chars[pos + 1] === '*') { pos += 2; while (pos < chars.length && !(chars[pos] === '*' && chars[pos + 1] === '/')) pos++; if (pos < chars.length) pos += 2; }
    else { if (ch === '{' || ch === '}') return true; pos++; }
  }
  return false;
}

/** Does this program use the Arduino-flavoured surface (and so need lower)? */
export function needsLowering(source: string): boolean {
  let tokens: T[];
  try { tokens = lex(source); } catch { return blankBraces(source); }
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    const atLineStart = index === 0 || tokens[index - 1].line < token.line;
    if (token.k === 'op' && ['{', '}', ';', '++', '--', '+=', '-=', '*=', '/=', '&&', '||'].includes(token.s)) return true;
    if (token.k === 'op' && token.s === '!' && tokens[index + 1] !== undefined && !isOp(tokens[index + 1], '=')) return true;
    if (token.k === 'id' && atLineStart) {
      if (['let', 'const', 'fn', 'void', 'setup', 'int', 'float', 'double', 'long', 'bool', 'byte', 'var'].includes(token.s) && tokens[index + 1] !== undefined) return true;
      if (isOp(tokens[index + 1], '(') && !['if', 'while', 'else', 'repeat', 'print'].includes(token.s)) return true;
      if (isOp(tokens[index + 1], '.') && isOp(tokens[index + 3], '(')) return true;
    }
    if (token.k === 'id' && ['HIGH', 'LOW', 'digitalRead', 'digitalWrite', 'analogRead', 'millis', 'micros'].includes(token.s)) return true;
  }
  return false;
}

// ------------------------------------------------------------------ roles
type Role = 'out' | 'in' | 'analog' | 'pwm' | 'dac';
const PHRASE: Record<Role, string> = { out: 'a digital output', in: 'a digital input', analog: 'an analog input', pwm: 'a pwm output', dac: 'a dac output' };
type Use = 'write' | 'interrupt' | 'read' | 'analog' | 'pwm' | 'dac' | 'modeOut' | 'modeIn' | 'modePullup' | 'modePulldown';
interface PinInfo { name: string; phys: string | null; explicit: T[]; role: Role | null; pull: number; freq: string | null; uses: [Use, number, number][] }
type Decl = { k: 'pin'; p: PinInfo } | { k: 'bus'; kind: string; toks: T[]; pins: string[] };

function boardLike(name: string) { return /^[A-Za-z][A-Z0-9_]*$/.test(name) && /[0-9]/.test(name) && name.length <= 10; }
function stmtStart(tokens: T[], index: number) { return index === 0 || tokens[index - 1].line < tokens[index].line || (tokens[index - 1].k === 'op' && [';', '{', '}'].includes(tokens[index - 1].s)); }
function stmtTokens(tokens: T[], index: number): T[] {
  const lineNo = tokens[index].line;
  let end = index;
  while (end < tokens.length && tokens[end].line === lineNo && !(tokens[end].k === 'op' && [';', '{', '}'].includes(tokens[end].s))) end++;
  return tokens.slice(index, end);
}
const BUS_KINDS = ['uart', 'i2c', 'spi', 'can'];

function collect(tokens: T[]): Decl[] {
  const declarations: Decl[] = [];
  const assignedNames = new Set<string>();
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index].k === 'id' && isOp(tokens[index + 1], '=') && !isOp(tokens[index + 2], '=') && !(index > 0 && isOp(tokens[index - 1], '.'))) {
      const isStmtStart = stmtStart(tokens, index) || (index > 0 && tokens[index - 1].k === 'id' && stmtStart(tokens, index - 1)) || (index > 1 && tokens[index - 1].k === 'id' && tokens[index - 2].k === 'id' && stmtStart(tokens, index - 2));
      const isConstPin = index > 0 && isId(tokens[index - 1], 'const') && tokens[index + 2] !== undefined && tokens[index + 2].k === 'id' && boardLike(tokens[index + 2].s);
      if (isStmtStart && !isConstPin) assignedNames.add(tokens[index].s);
    }
  }
  const findPin = (name: string): PinInfo => {
    const declaration = declarations.find(candidate => candidate.k === 'pin' && candidate.p.name === name);
    if (declaration && declaration.k === 'pin') return declaration.p;
    const pinInfo: PinInfo = { name, phys: null, explicit: [], role: null, pull: 0, freq: null, uses: [] };
    declarations.push({ k: 'pin', p: pinInfo });
    return pinInfo;
  };
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token.k !== 'id') { index++; continue; }
    const start = stmtStart(tokens, index);
    if (start && token.s === 'pin' && tokens[index + 1]?.k === 'id' && tokens[index + 2] !== undefined && stmtTokens(tokens, index).length >= 3) {
      const statement = stmtTokens(tokens, index);
      const name = statement[1].s, kindAt = isOp(statement[2], '=') ? 4 : 2, kindWord = statement[kindAt]?.s ?? '';
      if (['out', 'in', 'analog', 'dac', 'pwm', 'complement'].includes(kindWord)) {
        const pinInfo = findPin(name);
        pinInfo.explicit = statement.slice();
        pinInfo.phys = kindAt === 4 ? statement[3]?.s ?? null : null;
        pinInfo.role = kindWord === 'out' || kindWord === 'complement' ? 'out' : kindWord === 'in' ? 'in' : kindWord === 'analog' ? 'analog' : kindWord === 'dac' ? 'dac' : 'pwm';
      }
      index += statement.length;
      continue;
    }
    if (start && token.s === 'bus' && tokens[index + 1]?.k === 'id' && tokens[index + 2] !== undefined && BUS_KINDS.includes(tokens[index + 2].s) && stmtTokens(tokens, index).length >= 3) {
      const statement = stmtTokens(tokens, index);
      const kind = statement[2].s, roleCount = kind === 'uart' || kind === 'can' || kind === 'i2c' ? 2 : 4;
      const pinNames: string[] = [];
      for (const pinToken of statement.slice(3, 3 + roleCount)) { if (pinToken.k !== 'id') break; pinNames.push(pinToken.s); }
      declarations.push({ k: 'bus', kind, toks: statement.slice(), pins: pinNames });
      index += statement.length;
      continue;
    }
    if (start && token.s === 'const') {
      const statement = stmtTokens(tokens, index);
      const eqIndex = statement.findIndex(x => isOp(x, '='));
      if (eqIndex >= 2 && statement.length === eqIndex + 2 && statement[eqIndex + 1].k === 'id' && boardLike(statement[eqIndex + 1].s) && !assignedNames.has(statement[eqIndex + 1].s) && statement[eqIndex - 1].k === 'id') findPin(statement[eqIndex - 1].s).phys = statement[eqIndex + 1].s;
      index += Math.max(statement.length, 1);
      continue;
    }
    if (isOp(tokens[index + 1], '(') && !(index > 0 && isOp(tokens[index - 1], '.'))) {
      const functionName = token.s;
      let usage: Use | null = null;
      if (functionName === 'digitalWrite' || functionName === 'toggle') usage = 'write';
      else if (functionName === 'digitalRead') usage = 'read';
      else if (functionName === 'attachInterrupt' || functionName === 'on') usage = 'interrupt';
      else if (functionName === 'analogRead' || functionName === 'volts') usage = 'analog';
      else if (functionName === 'pwm' || functionName === 'analogWrite' || functionName === 'duty') usage = 'pwm';
      else if (functionName === 'dac') usage = 'dac';
      else if (functionName === 'pinMode') usage = 'modeOut';
      const firstArg = tokens[index + 2];
      if (usage && firstArg) {
        const known = firstArg.k === 'id' && firstArg.s !== 'HIGH' && firstArg.s !== 'LOW';
        if (known && (isOp(tokens[index + 3], ',') || isOp(tokens[index + 3], ')'))) {
          if (functionName === 'pinMode') { const modeWord = tokens[index + 4]?.s ?? ''; usage = modeWord === 'OUTPUT' ? 'modeOut' : modeWord === 'INPUT' ? 'modeIn' : modeWord === 'INPUT_PULLUP' ? 'modePullup' : modeWord === 'INPUT_PULLDOWN' ? 'modePulldown' : 'modeIn'; }
          const pinInfo = findPin(firstArg.s);
          pinInfo.uses.push([usage, firstArg.line, firstArg.col]);
          if (functionName === 'pwm' && pinInfo.freq === null) {
            const separator = tokens[index + 3], freqToken = tokens[index + 4], commaToken = tokens[index + 5];
            if (separator && freqToken && commaToken && isOp(separator, ',') && freqToken.k === 'num' && isOp(commaToken, ',')) pinInfo.freq = freqToken.s;
          }
        }
      }
    }
    index++;
  }
  return declarations;
}

function resolveRoles(declarations: Decl[]) {
  const strongUse = (usage: Use) => usage === 'write' || usage === 'interrupt' || usage === 'analog' || usage === 'pwm' || usage === 'dac';
  const roleOf = (usage: Use): Role => usage === 'write' || usage === 'modeOut' ? 'out' : usage === 'analog' ? 'analog' : usage === 'pwm' ? 'pwm' : usage === 'dac' ? 'dac' : 'in';
  for (const declaration of declarations) {
    if (declaration.k !== 'pin') continue;
    const pinInfo = declaration.p;
    if (pinInfo.explicit.length) continue;
    const firstStrong = pinInfo.uses.find(use => strongUse(use[0]));
    let role: Role;
    if (firstStrong) role = roleOf(firstStrong[0]);
    else { const modeUse = pinInfo.uses.find(use => ['modeOut', 'modeIn', 'modePullup', 'modePulldown'].includes(use[0])); role = modeUse ? roleOf(modeUse[0]) : 'in'; }
    for (const [usage, lineNo, colNo] of pinInfo.uses) {
      const fits = (role === 'out' && ['write', 'read', 'modeOut'].includes(usage)) || (role === 'in' && ['interrupt', 'read', 'modeIn', 'modePullup', 'modePulldown'].includes(usage))
        || (role === 'analog' && (usage === 'analog' || usage === 'modeIn')) || (role === 'pwm' && (usage === 'pwm' || usage === 'modeOut')) || (role === 'dac' && (usage === 'dac' || usage === 'modeOut'));
      if (!fits) {
        const firstLine = (firstStrong ?? pinInfo.uses[0])[1];
        const hint = role === 'analog' && usage === 'read' ? ` Read it with analogRead(${pinInfo.name}) or volts(${pinInfo.name}).` : role === 'pwm' && usage === 'read' ? ` Read its duty with duty(${pinInfo.name}).` : '';
        err(lineNo, colNo, `${pinInfo.name} is ${PHRASE[role]} on line ${firstLine} and ${PHRASE[roleOf(usage)]} here, but a pin has one role.${hint}`);
      }
    }
    pinInfo.pull = pinInfo.uses.some(use => use[0] === 'modePullup') ? 1 : pinInfo.uses.some(use => use[0] === 'modePulldown') ? -1 : 0;
    pinInfo.role = role;
  }
}

// ------------------------------------------------------------------ syntax tree
interface Node { head: T[]; body: Node[] | null; els: Node | null }
type End = 'semi' | 'brace' | 'line' | 'close' | 'eof';
class P {
  i = 0;
  unclosed: T | null = null;
  constructor(public toks: T[]) {}
  readStmt(): [T[], End] {
    const statementTokens: T[] = [], openBrackets: T[] = [];
    let depth = 0;
    while (this.i < this.toks.length) {
      const token = this.toks[this.i];
      if (depth > 0 && token.k === 'op' && (token.s === '{' || token.s === '}')) { this.unclosed = openBrackets[openBrackets.length - 1] ?? null; return [statementTokens, 'eof']; }
      const previous = statementTokens[statementTokens.length - 1];
      if (previous && depth === 0 && token.line > previous.line && !(previous.k === 'op' && [',', '+', '-', '*', '/', '&&', '||', '==', '!=', '<', '>', '<=', '>=', '&', '|', '=', '(', '!'].includes(previous.s))) {
        if (isOp(token, '{')) { this.i++; return [statementTokens, 'brace']; }
        return [statementTokens, 'line'];
      }
      if (token.k === 'op') {
        if (token.s === '(' || token.s === '[') { depth++; openBrackets.push(token); }
        else if (token.s === ')' || token.s === ']') { depth--; openBrackets.pop(); }
        else if (token.s === ';' && depth <= 0) { this.i++; return [statementTokens, 'semi']; }
        else if (token.s === '{' && depth <= 0) { this.i++; return [statementTokens, 'brace']; }
        else if (token.s === '}' && depth <= 0) return [statementTokens, 'close'];
      }
      statementTokens.push(token);
      this.i++;
    }
    if (depth > 0) this.unclosed = openBrackets[openBrackets.length - 1] ?? null;
    return [statementTokens, 'eof'];
  }
  block(isTop: boolean, openerToken: T | null): Node[] {
    const nodes: Node[] = [];
    for (;;) {
      if (this.i >= this.toks.length) { if (isTop) return nodes; return errAt(openerToken!, 'this { has no matching }'); }
      if (isOp(this.toks[this.i], '}')) { if (isTop) errAt(this.toks[this.i], 'this } has no matching {'); this.i++; return nodes; }
      if (isOp(this.toks[this.i], ';')) { this.i++; continue; }
      const [headTokens, endKind] = this.readStmt();
      const unclosedToken = this.unclosed;
      if (unclosedToken) { this.unclosed = null; errAt(unclosedToken, `this ${unclosedToken.s} has no matching ${unclosedToken.s === '(' ? ')' : ']'}`); }
      if (!headTokens.length) {
        if (endKind === 'brace') { const openBrace = this.toks[this.i - 1]; nodes.push(...this.block(false, openBrace)); }
        continue;
      }
      const node: Node = { head: headTokens, body: null, els: null };
      if (endKind === 'brace') { const openBrace = this.toks[this.i - 1]; node.body = this.block(false, openBrace); }
      this.attachElse(node);
      nodes.push(node);
    }
  }
  attachElse(node: Node) {
    if (!isNewIf(node)) return;
    if (this.i < this.toks.length && isId(this.toks[this.i], 'else')) {
      const [headTokens, endKind] = this.readStmt();
      const elseNode: Node = { head: headTokens, body: null, els: null };
      if (endKind === 'brace') { const openBrace = this.toks[this.i - 1]; elseNode.body = this.block(false, openBrace); }
      if (elseNode.body === null && elseNode.head.length > 1 && !isId(elseNode.head[1], 'if')) { const restTokens = elseNode.head.splice(1); elseNode.body = [{ head: restTokens, body: null, els: null }]; }
      this.attachElse(elseNode);
      node.els = elseNode;
    }
  }
}
function closeParen(headTokens: T[], openIndex: number): number | null {
  let depth = 0;
  for (let index = openIndex; index < headTokens.length; index++) {
    if (isOp(headTokens[index], '(')) depth++;
    else if (isOp(headTokens[index], ')')) { depth--; if (depth === 0) return index + 1; }
  }
  return null;
}
function tailStmt(headTokens: T[]): number | null {
  const openIndex = isId(headTokens[0], 'else') ? 2 : 1;
  if (!isOp(headTokens[openIndex], '(')) return null;
  const afterClose = closeParen(headTokens, openIndex);
  if (afterClose === null) return null;
  const token = headTokens[afterClose];
  if (!token) return null;
  if (token.k === 'op' && token.s !== '(' && token.s !== '{') return null;
  if (token.k === 'id' && ['and', 'or', 'is', 'not'].includes(token.s)) return null;
  if (token.k === 'num' || token.k === 'str') return null;
  return afterClose;
}
function isNewIf(node: Node) {
  const headTokens = node.head;
  const isIfHead = isId(headTokens[0], 'if') || (isId(headTokens[0], 'else') && isId(headTokens[1], 'if'));
  return isIfHead && (node.body !== null || tailStmt(headTokens) !== null);
}

// ------------------------------------------------------------------ lowering
const TYPES = ['int', 'float', 'double', 'long', 'bool', 'boolean', 'byte', 'char', 'short', 'unsigned', 'uint8_t', 'uint16_t', 'uint32_t', 'int8_t', 'int16_t', 'int32_t', 'var'];
const isIntType = (word: string) => ['int', 'long', 'short', 'byte', 'char', 'unsigned', 'uint8_t', 'uint16_t', 'uint32_t', 'int8_t', 'int16_t', 'int32_t'].includes(word);
const BUILTINS = ['pinMode', 'digitalWrite', 'digitalRead', 'analogRead', 'analogWrite', 'analogReadResolution', 'volts', 'duty', 'pwm', 'dac', 'toggle', 'millis', 'micros', 'delay', 'delayMicroseconds', 'every', 'on', 'attachInterrupt', 'min', 'max', 'abs', 'clamp', 'round', 'floor'];
interface FnDef { params: string[]; body: Node[]; locals: Set<string>; at: T }
export interface OutLine { text: string; spans: [number, number, number][] }
export class Lowered {
  constructor(public lines: OutLine[]) {}
  text() { return this.lines.map(outLine => outLine.text).join('\n') + '\n'; }
  srcLine(lineNo: number) { const outLine = this.lines[lineNo - 1]; return outLine && outLine.spans.length ? outLine.spans[0][1] : 1; }
  remap(error: LangErr): LangErr {
    const outLine = this.lines[error.line - 1];
    if (!outLine) return error;
    let bestSpan = outLine.spans[0];
    for (const span of outLine.spans) if (span[0] <= error.col) bestSpan = span;
    return bestSpan ? new LangErr(bestSpan[1], bestSpan[2] + Math.max(0, error.col - bestSpan[0]), error.msg) : error;
  }
}
function lineOf(tokens: T[]): OutLine {
  let text = '';
  const spans: [number, number, number][] = [];
  for (const token of tokens) { if (text) text += ' '; spans.push([[...text].length + 1, token.line, token.col]); text += token.s; }
  return { text, spans };
}
function splitArgs(tokens: T[]): T[][] {
  const args: T[][] = [];
  let current: T[] = [], depth = 0;
  for (const token of tokens) {
    if (isOp(token, '(') || isOp(token, '[')) depth++; else if (isOp(token, ')') || isOp(token, ']')) depth--;
    if (depth === 0 && isOp(token, ',')) { args.push(current); current = []; } else current.push(token);
  }
  if (current.length || args.length) args.push(current);
  return args;
}
function joinCommas(args: T[][], anchor: T): T[] { const merged: T[] = []; args.forEach((argList, index) => { if (index > 0) merged.push(syn(',', anchor)); merged.push(...argList); }); return merged; }
function withUnit(numToken: T, unit: string): T {
  const isPlain = /^[0-9._]*$/.test(numToken.s) || (/[eE]/.test(numToken.s) && /^[0-9.eE+-]*$/.test(numToken.s));
  return isPlain ? { k: 'num', s: numToken.s + unit, line: numToken.line, col: numToken.col } : numToken;
}
function periodOf(token: T): number | null {
  const tokens = tokenizeForSyntax(token.s);
  const first = tokens?.[0];
  if (first?.k === 'num' && first.u === 's' && first.v > 0) return first.v;
  if (first?.k === 'num' && first.u === 'H' && first.v > 0) return 1 / first.v;
  return null;
}
function periodUnitIsFreq(token: T) { const first = tokenizeForSyntax(token.s)?.[0]; return first?.k === 'num' && first.u === 'H'; }
function declaredFreq(explicitTokens: T[]): string | null { const pwmAt = explicitTokens.findIndex(token => isId(token, 'pwm')); if (pwmAt < 0) return null; const freqToken = explicitTokens[pwmAt + 1]; return freqToken && freqToken.k === 'num' ? freqToken.s : null; }
function freqHz(text: string): number | null { const first = tokenizeForSyntax(text)?.[0]; return first?.k === 'num' ? first.v : null; }

class Em {
  out: OutLine[] = []; top: OutLine[] = []; threads: OutLine[] = []; loop: OutLine[] = []; inits: OutLine[] = [];
  callId = 0; stack: string[] = []; scopes: [Map<string, string>, string | null][] = [];
  dt: T[] | null = null; depth = 0; dbId = 0; seenLoop: number | null = null; ints = new Set<string>();
  constructor(public fns: Map<string, FnDef>, public pins: PinInfo[], public userVars: Set<string>, public adcBits: number | null) {}
  emit(tokens: T[]) { this.out.push(lineOf(tokens)); }
  rename(name: string) { const scope = this.scopes[this.scopes.length - 1]; if (scope) { const renamed = scope[0].get(name); if (renamed !== undefined) return renamed; } return name; }
  pinArg(argTokens: T[], what: string, anchor: T): string {
    if (argTokens.length === 1 && argTokens[0].k === 'id') {
      if (['HIGH', 'LOW', 'INPUT', 'OUTPUT', 'INPUT_PULLUP', 'INPUT_PULLDOWN', 'RISING', 'FALLING', 'CHANGE'].includes(argTokens[0].s)) errAt(argTokens[0], `${argTokens[0].s} is a level or a mode, not a pin. The pin comes first: ${what}(PIN, ...)`);
      return argTokens[0].s;
    }
    return errAt(argTokens[0] ?? anchor, `${what} takes a pin name first, e.g. ${what}(LED, ...)`);
  }
  pinInfo(name: string) { return this.pins.find(pin => pin.name === name); }
  rx(tokens: T[]): T[] {
    const result: T[] = [];
    let index = 0;
    while (index < tokens.length) {
      const token = tokens[index];
      if (token.k === 'op') {
        if (token.s === '&&') result.push(synId('and', token));
        else if (token.s === '||') result.push(synId('or', token));
        else if (token.s === '!') {
          let end = index + 1;
          if (end < tokens.length && tokens[end].k === 'id') {
            end++;
            if (end < tokens.length && isOp(tokens[end], '(')) end = closeParen(tokens, end) ?? tokens.length;
            if (end + 1 < tokens.length && isOp(tokens[end], '.') && tokens[end + 1].k === 'id') end += 2;
          } else if (end < tokens.length && isOp(tokens[end], '(')) end = closeParen(tokens, end) ?? tokens.length;
          else if (end < tokens.length) end++;
          if (end === index + 1) errAt(token, '! needs something to negate, e.g. !done');
          const innerTokens = this.rx(tokens.slice(index + 1, end));
          result.push(syn('(', token), synId('not', token), ...innerTokens, syn(')', token));
          index = end;
          continue;
        } else if (['++', '--', '+=', '-=', '*=', '/='].includes(token.s)) errAt(token, `${token.s} is a statement, not a value. Write it on its own line`);
        else if (token.s === '?' || token.s === ':') errAt(token, 'there is no a ? b : c. Use if ... else');
        else if (token.s === '[' || token.s === ']') errAt(token, 'arrays are not part of the language yet. Use one variable per value');
        else if (token.s === '^' || token.s === '~') errAt(token, `${token.s} is not part of the language. Use & | << >> for bits`);
        else result.push(token);
      } else if (token.k === 'id') {
        const isAfterDot = index > 0 && isOp(tokens[index - 1], '.');
        const isCall = isOp(tokens[index + 1], '(') && !isAfterDot;
        if (isAfterDot) result.push(token);
        else if (isCall) {
          const closeIndex = closeParen(tokens, index + 1);
          if (closeIndex === null) errAt(token, `${token.s}( has no closing )`);
          const innerTokens = tokens.slice(index + 2, closeIndex! - 1), rawArgs = splitArgs(innerTokens), name = token.s;
          if (['digitalRead', 'volts', 'duty', 'analogRead'].includes(name)) {
            if (rawArgs.length !== 1) errAt(token, `${name} takes one pin, e.g. ${name}(PIN)`);
            const pinName = this.pinArg(rawArgs[0], name, token);
            result.push(synId(pinName, token));
            if (name === 'analogRead') result.push(syn('.', token), synId('counts', token));
          } else if (name === 'millis' || name === 'micros') {
            if (rawArgs.length) errAt(token, `${name}() takes nothing`);
            for (const symbol of ['(', 'floor', '(', 'time', '*', name === 'millis' ? '1000' : '1000000', '+', '0.001', ')', ')']) result.push(syn(symbol, token));
          } else if (['min', 'max', 'abs', 'clamp', 'round', 'floor', 'map', 'constrain'].includes(name)) {
            const argLists = rawArgs.map(argTokens => this.rx(argTokens));
            result.push(synId(name === 'constrain' ? 'clamp' : name, token), syn('(', token), ...joinCommas(argLists, token), syn(')', token));
          } else if (this.fns.has(name)) {
            const argLists = rawArgs.map(argTokens => this.rx(argTokens));
            result.push(synId(this.inlineCall(name, argLists, token), token));
          } else if (['pinMode', 'digitalWrite', 'analogWrite', 'pwm', 'dac', 'toggle', 'delay', 'delayMicroseconds', 'attachInterrupt', 'analogReadResolution', 'on', 'every'].includes(name)) {
            errAt(token, `${name}(...) does something and gives no value. Write it on a line of its own`);
          } else errAt(token, `${name} is not a function of the language.${didYouMean(name, [...BUILTINS, ...this.fns.keys()])}`);
          index = closeIndex!;
          continue;
        } else if (token.s === 'HIGH') result.push(synNum('1', token));
        else if (token.s === 'LOW') result.push(synNum('0', token));
        else if (token.s === 'dt' && this.dt !== null && !this.userVars.has('dt')) { for (const dtToken of this.dt) result.push({ k: dtToken.k, s: dtToken.s, line: token.line, col: token.col }); }
        else result.push({ k: 'id', s: this.rename(token.s), line: token.line, col: token.col });
      } else result.push(token);
      index++;
    }
    return result;
  }
  inlineCall(name: string, argLists: T[][], anchor: T): string {
    const fnDef = this.fns.get(name)!;
    if (fnDef.params.length !== argLists.length) errAt(anchor, `${name} takes ${fnDef.params.length} value${fnDef.params.length === 1 ? '' : 's'}, got ${argLists.length}`);
    if (this.stack.includes(name)) errAt(anchor, `${name} calls itself. A function cannot call itself, use a loop`);
    if (this.stack.length >= 16) errAt(anchor, 'functions call each other more than 16 deep');
    this.callId++;
    const prefix = `${name}_${this.callId}_`;
    fnDef.params.forEach((paramName, index) => this.emit([synId(`${prefix}${paramName}`, anchor), syn('=', anchor), ...argLists[index]]));
    const resultName = `${prefix}ret`;
    this.emit([synId(resultName, anchor), syn('=', anchor), synNum('0', anchor)]);
    const renames = new Map<string, string>();
    for (const localName of [...fnDef.params, ...fnDef.locals]) renames.set(localName, `${prefix}${localName}`);
    this.scopes.push([renames, resultName]);
    this.stack.push(name);
    try { this.nodes(fnDef.body, true); } finally { this.stack.pop(); this.scopes.pop(); }
    return resultName;
  }
  nodes(nodeList: Node[], isTail: boolean) { nodeList.forEach((node, index) => this.node(node, isTail && index + 1 === nodeList.length)); }
  body(node: Node, isTail: boolean) { if (node.body) { this.depth++; try { this.nodes(node.body, isTail); } finally { this.depth--; } } }
  condTokens(headTokens: T[], fromIndex: number): [T[], number] {
    if (!isOp(headTokens[fromIndex], '(')) errAt(headTokens[Math.min(fromIndex, headTokens.length - 1)], `${headTokens[0].s} needs its condition in brackets: ${headTokens[0].s} (...) {`);
    const afterClose = closeParen(headTokens, fromIndex);
    if (afterClose === null) err(headTokens[fromIndex].line, headTokens[fromIndex].col, 'a ( has no matching )');
    return [headTokens.slice(fromIndex + 1, afterClose! - 1), afterClose!];
  }
  hasUserCall(tokens: T[]) { return tokens.some((token, index) => token.k === 'id' && this.fns.has(token.s) && isOp(tokens[index + 1], '(')); }
  ifChain(node: Node, isTail: boolean) {
    let current: Node = node, isFirst = true;
    for (;;) {
      const headTokens = current.head, isElse = isId(headTokens[0], 'else');
      if (isElse && !isId(headTokens[1], 'if')) { this.emit([headTokens[0]]); this.blockOrStmt(current, isTail); break; }
      const fromIndex = isElse ? 2 : 1;
      const [conditionTokens] = this.condTokens(headTokens, fromIndex);
      if (!isFirst && this.hasUserCall(conditionTokens)) errAt(headTokens[0], 'else if cannot call your own functions. Compute the value in a variable before the if');
      const conditionExpr = this.rx(conditionTokens);
      const outputTokens: T[] = [];
      if (isElse) outputTokens.push(headTokens[0]);
      outputTokens.push(synId('if', headTokens[fromIndex - 1]), syn('(', headTokens[fromIndex]), ...conditionExpr, syn(')', headTokens[fromIndex]));
      this.emit(outputTokens);
      this.blockOrStmt(current, isTail);
      isFirst = false;
      if (current.els) current = current.els; else break;
    }
    this.emit([synId('end', node.head[0])]);
  }
  blockOrStmt(node: Node, isTail: boolean) {
    if (node.body) return this.body(node, isTail);
    const afterClose = tailStmt(node.head);
    if (afterClose !== null) this.simple(node.head.slice(afterClose), isTail, node.head[0]);
  }
  node(node: Node, isTail: boolean) {
    const headTokens = node.head;
    if (!headTokens.length) return;
    const word = headTokens[0].k === 'id' ? headTokens[0].s : '';
    const hasBody = node.body !== null;
    if ((word === 'pin' || word === 'bus') && headTokens[1]?.k === 'id') {
      if (this.depth > 0 || this.scopes.length) errAt(headTokens[0], `${word} only works at the top of the program, outside blocks and functions`);
      return;
    }
    if ((word === 'fn' || word === 'void') && hasBody) {
      const name = headTokens[1]?.s ?? '';
      if (name === 'setup') return this.setupBlock(node);
      if (name === 'loop') return this.loopBlock(node);
      return;
    }
    if (TYPES.includes(word) && hasBody && headTokens[1]?.k === 'id' && isOp(headTokens[2], '(')) return;
    if (word === 'setup' && hasBody) return this.setupBlock(node);
    if (word === 'loop' && hasBody) return this.loopBlock(node);
    if (word === 'every' && hasBody) return this.everyBlock(node);
    if (word === 'on' && hasBody && isOp(headTokens[1], '(')) return this.onBlock(node);
    if (word === 'if' && isNewIf(node)) return this.ifChain(node, isTail);
    if (word === 'while' && (hasBody || tailStmt(headTokens) !== null)) {
      const [conditionTokens] = this.condTokens(headTokens, 1);
      if (this.hasUserCall(conditionTokens)) errAt(headTokens[0], 'a while condition cannot call your own functions. Call it inside the loop and keep the result in a variable');
      const conditionExpr = this.rx(conditionTokens);
      this.emit([headTokens[0], syn('(', headTokens[0]), ...conditionExpr, syn(')', headTokens[0])]);
      this.blockOrStmt(node, false);
      this.emit([synId('end', headTokens[0])]);
      return;
    }
    if (word === 'repeat' && (hasBody || tailStmt(headTokens) !== null)) {
      const [conditionTokens] = this.condTokens(headTokens, 1);
      const conditionExpr = this.rx(conditionTokens);
      this.emit([headTokens[0], ...conditionExpr]);
      this.blockOrStmt(node, false);
      this.emit([synId('end', headTokens[0])]);
      return;
    }
    if (['for', 'do', 'switch', 'break', 'continue', 'goto'].includes(word)) {
      const hint = word === 'for' ? 'use repeat (n) { ... } or a while loop' : word === 'do' ? 'use a while loop' : word === 'switch' ? 'use if / else if / else' : 'restructure the loop with an if';
      errAt(headTokens[0], `${word} is not part of the language. ${hint}`);
    }
    if (hasBody) errAt(headTokens[0], `${headTokens[0].s} does not take a { block. Blocks belong to setup, loop, every, on, if, while, repeat and fn`);
    this.simple(headTokens, isTail, headTokens[0]);
  }
  setupBlock(node: Node) {
    if (this.depth > 0 || this.scopes.length) errAt(node.head[0], 'setup only works at the top of the program');
    if (node.body) this.nodes(node.body, false);
  }
  loopBlock(node: Node) {
    if (this.depth > 0 || this.scopes.length) errAt(node.head[0], 'loop only works at the top of the program');
    if (this.seenLoop !== null) errAt(node.head[0], `a program has one loop (line ${this.seenLoop}). Use every(...) for other periodic work`);
    this.seenLoop = node.head[0].line;
    const savedOutput = this.out;
    this.out = [];
    this.emit([synId('loop', node.head[0])]);
    try { this.body(node, false); } finally {
      this.emit([synId('end', node.head[0])]);
      const blockOutput = this.out; this.out = savedOutput; this.loop.push(...blockOutput);
    }
  }
  everyBlock(node: Node) {
    const headTokens = node.head;
    if (this.depth > 0 || this.scopes.length) errAt(headTokens[0], 'every only works at the top of the program');
    const [argTokens] = this.condTokens(headTokens, 1);
    if (argTokens.length !== 1 || argTokens[0].k !== 'num') errAt(headTokens[0], 'every takes a fixed time like every(50us) or a rate like every(20kHz)');
    if (periodOf(argTokens[0]) === null) errAt(argTokens[0], 'every takes a fixed time like every(50us) or a rate like every(20kHz)');
    const savedOutput = this.out;
    this.out = [];
    this.emit([headTokens[0], argTokens[0]]);
    this.dt = freqHz(argTokens[0].s) !== null && periodUnitIsFreq(argTokens[0]) ? [syn('(', argTokens[0]), synNum('1', argTokens[0]), syn('/', argTokens[0]), argTokens[0], syn(')', argTokens[0])] : [argTokens[0]];
    try { this.body(node, false); } finally {
      this.dt = null;
      this.emit([synId('end', headTokens[0])]);
      const blockOutput = this.out; this.out = savedOutput; this.threads.push(...blockOutput);
    }
  }
  static edgeWord(token: T): string { return token.s === 'RISING' ? 'rises' : token.s === 'FALLING' ? 'falls' : token.s === 'CHANGE' ? 'changes' : errAt(token, 'the edge is RISING, FALLING or CHANGE'); }
  onBlock(node: Node) {
    const headTokens = node.head;
    if (this.depth > 0 || this.scopes.length) errAt(headTokens[0], 'on(...) only works at the top of the program');
    const [argTokens] = this.condTokens(headTokens, 1);
    const argLists = splitArgs(argTokens);
    if (argLists.length < 2 || argLists.length > 3 || argLists[0].length !== 1 || argLists[1].length !== 1) errAt(headTokens[0], 'write on(PIN, FALLING) { ... } or on(PIN, FALLING, debounce: 20ms) { ... }');
    const pinToken = argLists[0][0], edgeWord = Em.edgeWord(argLists[1][0]), debounceToken = this.debounceArg(argLists[2] ?? null, headTokens[0]);
    const savedOutput = this.out;
    this.out = [];
    try { this.whenBlock(pinToken, edgeWord, debounceToken, () => this.body(node, false), headTokens[0]); } finally { const blockOutput = this.out; this.out = savedOutput; this.threads.push(...blockOutput); }
  }
  debounceArg(argTokens: T[] | null, anchor: T): T | null {
    if (!argTokens) return null;
    const valueTokens = argTokens.filter(token => !(isId(token, 'debounce') || isOp(token, ':')));
    if (valueTokens.length !== 1 || valueTokens[0].k !== 'num') errAt(argTokens[0] ?? anchor, 'debounce takes a time like debounce: 20ms');
    return withUnit(valueTokens[0], 'ms');
  }
  whenBlock(pinToken: T, edgeWord: string, debounceToken: T | null, callback: () => void, anchor: T) {
    if (!this.pinInfo(pinToken.s)) errAt(pinToken, `${pinToken.s} is not a pin`);
    this.emit([synId('when', anchor), pinToken, synId(edgeWord, anchor)]);
    if (debounceToken) {
      this.dbId++;
      const debounceName = `db_${pinToken.s}_${this.dbId}`;
      this.inits.push(lineOf([synId(debounceName, anchor), syn('=', anchor), syn('-1000', anchor)]));
      this.emit([synId('if', anchor), synId('time', anchor), syn('-', anchor), synId(debounceName, anchor), syn('>=', anchor), debounceToken]);
      this.emit([synId(debounceName, anchor), syn('=', anchor), synId('time', anchor)]);
      try { callback(); } finally { this.emit([synId('end', anchor)]); this.emit([synId('end', anchor)]); }
      return;
    }
    try { callback(); } finally { this.emit([synId('end', anchor)]); }
  }
  truncAfter(target: string, anchor: T) {
    if (this.ints.has(target)) { const readTarget = () => synId(target, anchor); this.emit([readTarget(), syn('=', anchor), readTarget(), syn('-', anchor), readTarget(), syn('%', anchor), synNum('1', anchor)]); }
  }
  simple(statementTokens: T[], isTail: boolean, _anchor: T) {
    if (!statementTokens.length) return;
    const firstToken = statementTokens[0], word = firstToken.k === 'id' ? firstToken.s : '';
    if (word === 'let' || word === 'const' || word === 'var' || TYPES.includes(word)) {
      let index = 1;
      while (index < statementTokens.length && statementTokens[index].k === 'id' && (TYPES.includes(statementTokens[index].s) || statementTokens[index].s === 'const') && statementTokens[index + 1]?.k === 'id') index++;
      const declarationHead = statementTokens.slice(0, index);
      const isInteger = declarationHead.some(token => token.k === 'id' && isIntType(token.s)) && !declarationHead.some(token => token.k === 'id' && (token.s === 'float' || token.s === 'double'));
      for (const itemTokens of splitArgs(statementTokens.slice(index))) {
        if (!itemTokens.length) continue;
        if (itemTokens[0].k !== 'id') errAt(itemTokens[0], 'a declaration names a variable: let level = 0');
        const nameToken = itemTokens[0];
        const pinInfo = this.pinInfo(nameToken.s);
        if (pinInfo && pinInfo.phys !== null && word === 'const') continue;
        const outputTokens: T[] = [{ k: 'id', s: this.rename(nameToken.s), line: nameToken.line, col: nameToken.col }, syn('=', nameToken)];
        if (itemTokens.length >= 3 && isOp(itemTokens[1], '=')) outputTokens.push(...this.rx(itemTokens.slice(2)));
        else if (itemTokens.length === 1) outputTokens.push(synNum('0', nameToken));
        else errAt(itemTokens[1], 'write let x = 5 (a variable takes its value with =)');
        const outputName = outputTokens[0].s;
        this.emit(outputTokens);
        if (isInteger) { this.ints.add(outputName); this.truncAfter(outputName, nameToken); }
      }
      return;
    }
    if (word === 'return') {
      const scope = this.scopes[this.scopes.length - 1];
      if (!scope || scope[1] === null) errAt(firstToken, 'return only works inside a function');
      if (!isTail) errAt(firstToken, 'return must be the last statement of its branch. Put the rest in an else');
      if (statementTokens.length > 1) this.emit([synId(scope[1]!, firstToken), syn('=', firstToken), ...this.rx(statementTokens.slice(1))]);
      return;
    }
    if (firstToken.k === 'id' && isOp(statementTokens[1], '(')) {
      const closeIndex = closeParen(statementTokens, 1);
      if (closeIndex !== null && closeIndex === statementTokens.length) return this.callStmt(firstToken.s, statementTokens.slice(2, closeIndex - 1), firstToken);
    }
    if (word === 'Serial' && isOp(statementTokens[1], '.') && statementTokens[2]?.k === 'id' && isOp(statementTokens[3], '(')) {
      const closeIndex = closeParen(statementTokens, 3) ?? statementTokens.length;
      const innerTokens = statementTokens.slice(4, Math.max(Math.max(0, closeIndex - 1), 4));
      const method = statementTokens[2].s;
      if (method === 'begin' || method === 'flush' || method === 'end') return;
      if (method === 'print' || method === 'write') return this.printStmt(innerTokens, firstToken, true);
      if (method === 'println') return this.printStmt(innerTokens, firstToken, false);
      errAt(statementTokens[2], `Serial.${method} is not available. Use Serial.println(a, b) to write to the Console`);
    }
    if (firstToken.k === 'id' && statementTokens.length >= 2 && statementTokens[1].k === 'op' && ['++', '--', '+=', '-=', '*=', '/='].includes(statementTokens[1].s)) {
      const targetName = this.rename(firstToken.s), operatorSymbol = statementTokens[1].s[0];
      let rightTokens: T[];
      if (statementTokens[1].s === '++' || statementTokens[1].s === '--') { if (statementTokens.length !== 2) errAt(statementTokens[2], 'x++ stands alone on its line'); rightTokens = [synNum('1', statementTokens[1])]; }
      else { if (statementTokens.length < 3) errAt(statementTokens[1], `${statementTokens[1].s} needs a value after it`); rightTokens = this.rx(statementTokens.slice(2)); }
      this.emit([{ k: 'id', s: targetName, line: firstToken.line, col: firstToken.col }, syn('=', statementTokens[1]), { k: 'id', s: targetName, line: firstToken.line, col: firstToken.col }, syn(operatorSymbol, statementTokens[1]), syn('(', statementTokens[1]), ...rightTokens, syn(')', statementTokens[1])]);
      this.truncAfter(this.rename(firstToken.s), firstToken);
      return;
    }
    if (firstToken.k === 'id' && isOp(statementTokens[1], '=')) {
      const targetName = this.rename(firstToken.s), rightTokens = this.rx(statementTokens.slice(2));
      this.emit([{ k: 'id', s: targetName, line: firstToken.line, col: firstToken.col }, statementTokens[1], ...rightTokens]);
      this.truncAfter(this.rename(firstToken.s), firstToken);
      return;
    }
    if (['end', 'else', 'loop', 'pin', 'bus'].includes(word)) { this.emit(statementTokens.slice()); return; }
    this.emit(this.rx(statementTokens.slice()));
  }
  printStmt(argTokens: T[], anchor: T, noNewline: boolean) {
    const outputTokens: T[] = [synId('print', anchor)];
    let isFirst = true;
    for (const arg of splitArgs(argTokens)) {
      if (!arg.length) continue;
      if (!isFirst) outputTokens.push(syn(',', anchor));
      isFirst = false;
      if (arg.length === 1 && arg[0].k === 'str') outputTokens.push(arg[0]);
      else outputTokens.push(syn('(', anchor), ...this.rx(arg), syn(')', anchor));
    }
    if (noNewline) outputTokens.push(synId('nonl', anchor));
    this.emit(outputTokens);
  }
  callStmt(name: string, argTokens: T[], anchor: T) {
    const argLists = splitArgs(argTokens);
    const requireArgs = (count: number, usageText: string) => { if (argLists.length !== count) errAt(anchor, `${name} takes ${count} value${count === 1 ? '' : 's'}: ${usageText}`); };
    switch (name) {
      case 'pinMode':
        requireArgs(2, 'pinMode(PIN, OUTPUT)');
        this.pinArg(argLists[0], name, anchor);
        if (!(argLists[1].length === 1 && ['OUTPUT', 'INPUT', 'INPUT_PULLUP', 'INPUT_PULLDOWN'].includes(argLists[1][0].s))) errAt(argLists[1][0] ?? anchor, 'the mode is OUTPUT, INPUT, INPUT_PULLUP or INPUT_PULLDOWN');
        return;
      case 'analogReadResolution': requireArgs(1, 'analogReadResolution(12)'); return;
      case 'digitalWrite': {
        requireArgs(2, 'digitalWrite(PIN, HIGH)');
        const pinName = this.pinArg(argLists[0], name, anchor), valueTokens = argLists[1];
        if (valueTokens.length === 1 && ['HIGH', '1', 'true'].includes(valueTokens[0].s)) this.emit([synId(pinName, anchor), synId('on', anchor)]);
        else if (valueTokens.length === 1 && ['LOW', '0', 'false'].includes(valueTokens[0].s)) this.emit([synId(pinName, anchor), synId('off', anchor)]);
        else this.emit([synId(pinName, anchor), syn('=', anchor), ...this.rx(valueTokens)]);
        return;
      }
      case 'toggle': { requireArgs(1, 'toggle(PIN)'); const pinName = this.pinArg(argLists[0], name, anchor); this.emit([synId(pinName, anchor), synId('toggle', anchor)]); return; }
      case 'pwm': {
        requireArgs(3, 'pwm(PIN, 25kHz, 0.4)');
        const pinName = this.pinArg(argLists[0], name, anchor), freqTokens = argLists[1], pinInfo = this.pinInfo(pinName);
        if (pinInfo) {
          const wantedFreq = pinInfo.freq ?? declaredFreq(pinInfo.explicit);
          if (wantedFreq !== null) {
            const isNumberLiteral = freqTokens.length === 1 && freqTokens[0].k === 'num';
            const isSameFreq = isNumberLiteral && freqHz(freqTokens[0].s) === freqHz(wantedFreq);
            if (!isSameFreq && isNumberLiteral) errAt(freqTokens[0], `${pinName} already runs at ${wantedFreq}. A pwm pin has one frequency, set where it is first used`);
            if (!isSameFreq && !isNumberLiteral) errAt(freqTokens[0] ?? anchor, `the frequency of ${pinName} is fixed (${wantedFreq}). It cannot be an expression. Use duty(${pinName}, d) to change the duty`);
          }
        }
        this.emit([synId(pinName, anchor), syn('=', anchor), ...this.rx(argLists[2])]);
        return;
      }
      case 'duty': case 'dac': {
        requireArgs(2, `${name}(PIN, value)`);
        const pinName = this.pinArg(argLists[0], name, anchor);
        this.emit([synId(pinName, anchor), syn('=', anchor), ...this.rx(argLists[1])]);
        return;
      }
      case 'analogWrite': {
        requireArgs(2, 'analogWrite(PIN, 0..255)');
        const pinName = this.pinArg(argLists[0], name, anchor);
        this.emit([synId(pinName, anchor), syn('=', anchor), syn('(', anchor), ...this.rx(argLists[1]), syn(')', anchor), syn('/', anchor), synNum('255', anchor)]);
        return;
      }
      case 'delay': case 'delayMicroseconds': {
        requireArgs(1, `${name}(500)`);
        const unitText = name === 'delay' ? 'ms' : 'us', delayArg = argLists[0];
        if (delayArg.length === 1 && delayArg[0].k === 'num') this.emit([synId('wait', anchor), withUnit(delayArg[0], unitText)]);
        else this.emit([synId('wait', anchor), syn('(', anchor), ...this.rx(delayArg), syn(')', anchor), syn('*', anchor), synNum(name === 'delay' ? '0.001' : '0.000001', anchor)]);
        return;
      }
      case 'attachInterrupt': {
        if (this.depth > 0 || this.scopes.length) errAt(anchor, 'attachInterrupt only works at the top of the program or in setup');
        if (argLists.length < 3 || argLists.length > 4 || argLists[0].length !== 1 || argLists[1].length !== 1 || argLists[2].length !== 1) errAt(anchor, 'write attachInterrupt(PIN, handler, FALLING) or attachInterrupt(PIN, handler, FALLING, 20ms)');
        const handlerToken = argLists[1][0];
        if (!this.fns.has(handlerToken.s)) errAt(handlerToken, `${handlerToken.s} is not a function. Write fn ${handlerToken.s}() { ... } first.${didYouMean(handlerToken.s, [...this.fns.keys()])}`);
        const edgeWord = Em.edgeWord(argLists[2][0]), debounceToken = this.debounceArg(argLists[3] ?? null, anchor), pinToken = argLists[0][0];
        const savedOutput = this.out;
        this.out = [];
        try { this.whenBlock(pinToken, edgeWord, debounceToken, () => { this.inlineCall(handlerToken.s, [], handlerToken); }, anchor); } finally { const blockOutput = this.out; this.out = savedOutput; this.threads.push(...blockOutput); }
        return;
      }
      case 'print': case 'println': case 'log': return this.printStmt(argTokens, anchor, false);
    }
    if (this.fns.has(name)) { this.inlineCall(name, argLists.map(arg => this.rx(arg)), anchor); return; }
    if (['every', 'on', 'setup', 'loop', 'if', 'while', 'repeat'].includes(name)) errAt(anchor, `${name}(...) needs a { block after it`);
    errAt(anchor, `${name} is not a statement or function of the language.${didYouMean(name, [...BUILTINS, ...this.fns.keys(), 'Serial.println', 'print', 'toggle'])}`);
  }
}

function collectLocals(nodeList: Node[], locals: Set<string>) {
  for (const node of nodeList) {
    const headTokens = node.head, firstToken = headTokens[0];
    if (firstToken) {
      const word = firstToken.s;
      if (firstToken.k === 'id' && (word === 'let' || word === 'var' || TYPES.includes(word))) {
        let index = 1;
        while (index < headTokens.length && headTokens[index].k === 'id' && TYPES.includes(headTokens[index].s) && headTokens[index + 1]?.k === 'id') index++;
        for (const partTokens of splitArgs(headTokens.slice(index))) if (partTokens[0] && partTokens[0].k === 'id') locals.add(partTokens[0].s);
      }
    }
    if (node.body) collectLocals(node.body, locals);
    if (node.els) collectLocals([node.els], locals);
  }
}
function collectFns(nodeList: Node[], definitions: Map<string, FnDef>) {
  for (const node of nodeList) {
    const headTokens = node.head, firstToken = headTokens[0];
    if (!firstToken) continue;
    const isFunction = node.body !== null && firstToken.k === 'id' && (((firstToken.s === 'fn' || firstToken.s === 'void') && headTokens[1]?.k === 'id') || (TYPES.includes(firstToken.s) && headTokens[1]?.k === 'id' && isOp(headTokens[2], '(')));
    if (!isFunction) continue;
    const name = headTokens[1].s;
    if (name === 'setup' || name === 'loop') continue;
    const openIndex = headTokens.findIndex(token => isOp(token, '('));
    if (openIndex < 0) err(firstToken.line, firstToken.col, `write fn ${name}(a, b) { ... }`);
    const closeIndex = closeParen(headTokens, openIndex);
    if (closeIndex === null) err(firstToken.line, firstToken.col, 'a ( has no matching )');
    const params: string[] = [];
    for (const paramTokens of splitArgs(headTokens.slice(openIndex + 1, closeIndex! - 1))) {
      const paramToken = [...paramTokens].reverse().find(token => token.k === 'id');
      if (paramToken) params.push(paramToken.s); else errAt(paramTokens[0], 'a parameter is a name, e.g. fn f(x, y)');
    }
    if (definitions.has(name)) errAt(headTokens[1], `${name} is defined twice`);
    if (BUILTINS.includes(name) || ['map', 'constrain', 'print', 'log', 'volts'].includes(name)) errAt(headTokens[1], `${name} is a word of the language. Pick another function name`);
    const body = node.body!;
    const locals = new Set<string>();
    collectLocals(body, locals);
    for (const paramName of params) locals.delete(paramName);
    definitions.set(name, { params, body, locals, at: firstToken });
  }
}
function userVars(tokens: T[]): Set<string> {
  const names = new Set<string>();
  for (let index = 0; index < tokens.length; index++) if (tokens[index].k === 'id' && isOp(tokens[index + 1], '=')) names.add(tokens[index].s);
  return names;
}

/** Lower a program in the new style to the line-based MCU language (mcu_syntax.rs lower). */
export function lower(code: string): Lowered {
  const tokens = lex(code);
  const declarations = collect(tokens);
  resolveRoles(declarations);
  const tree = new P(tokens).block(true, null);
  const fns = new Map<string, FnDef>();
  collectFns(tree, fns);
  const pins = declarations.filter(declaration => declaration.k === 'pin').map(declaration => (declaration as { p: PinInfo }).p);
  let adcBits: number | null = null;
  for (let index = 0; index < tokens.length; index++) {
    if (isId(tokens[index], 'analogReadResolution') && tokens[index + 2]?.k === 'num' && /^[0-9]+$/.test(tokens[index + 2].s)) {
      const bits = Number(tokens[index + 2].s);
      if (bits >= 1 && bits <= 24) adcBits = bits;
    }
  }
  const em = new Em(fns, pins, userVars(tokens), adcBits);
  em.nodes(tree, false);
  const lines: OutLine[] = [];
  for (const declaration of declarations) {
    if (declaration.k === 'bus') { lines.push(lineOf(declaration.toks)); continue; }
    const pinInfo = declaration.p;
    if (pinInfo.explicit.length) { lines.push(lineOf(pinInfo.explicit)); continue; }
    const anchor: T = { k: 'id', s: '', line: pinInfo.uses[0]?.[1] ?? 1, col: pinInfo.uses[0]?.[2] ?? 1 };
    const outputTokens = [synId('pin', anchor), synId(pinInfo.name, anchor)];
    if (pinInfo.phys !== null) outputTokens.push(syn('=', anchor), synId(pinInfo.phys, anchor));
    switch (pinInfo.role ?? 'in') {
      case 'out': outputTokens.push(synId('out', anchor)); break;
      case 'in': outputTokens.push(synId('in', anchor)); if (pinInfo.pull > 0) outputTokens.push(synId('pullup', anchor)); else if (pinInfo.pull < 0) outputTokens.push(synId('pulldown', anchor)); break;
      case 'analog': outputTokens.push(synId('analog', anchor)); if (em.adcBits !== null) outputTokens.push(synId('bits', anchor), synNum(String(em.adcBits), anchor)); break;
      case 'dac': outputTokens.push(synId('dac', anchor)); break;
      case 'pwm': outputTokens.push(synId('pwm', anchor), synNum(pinInfo.freq ?? '490Hz', anchor)); break;
    }
    lines.push(lineOf(outputTokens));
  }
  lines.push(...em.inits, ...em.out, ...em.top, ...em.threads, ...em.loop);
  if (!lines.length) lines.push({ text: '', spans: [] });
  return new Lowered(lines);
}
