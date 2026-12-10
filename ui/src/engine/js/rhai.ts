// Minimal Rhai-subset interpreter for `ctrl` blocks in the JS live engine (the WASM engine runs real Rhai 1.26, the
// engine's features: checked arithmetic, i64 integers and f64 floats).
// Supports: fn definitions, let/const, assignment (incl. s.x, a[i], += -= *= /= %= **= and the bit op=), if / else if /
// else (also as expression), while, loop, for x in a..b / a..=b / range(a, b) / range(a, b, step) / array, break, continue, return, numbers,
// strings, bools, (), arrays [..], maps #{ k: v }, member access, indexing, calls, unary - + !, binary ** * / % + - < > <=
// >= == != && ||, the bit operators & | ^ << >>, the array / string methods len push pop shift clear insert remove truncate
// contains is_empty and the number functions of Rhai's standard packages.
// Numbers are Rhai's two types: an integer literal (123, 0x1F, 0o17, 0b101, 1_000) is an i64, held as a bigint; one with a
// period or an exponent (2.0, 5., 1e3) is an f64, held as a number; a decimal literal too big for an i64 is an f64.
// Their rules are Rhai's (rhai 1.26.1 func/builtin.rs, packages/arithmetic.rs, logic.rs, math_basic.rs, string_basic.rs,
// types/float.rs): i64 op i64 stays an i64 (division toward zero, % with the sign of the dividend, ** by a non-negative
// power) and overflow, division by zero and a negative power are errors with Rhai's texts; a mixed operation is f64;
// shifts by a negative count go the other way, by 64 or more give 0 (or the sign); f64 comparisons are Rhai's checked
// ones (equal within a relative f64::EPSILON, so 0.1 + 0.2 == 0.3); an f64 prints with ".0" when whole and in exponent
// form beyond 1e13 or below 1e-13, inside an array or map as Rust's f64 Debug; a function is found by the types of its
// arguments (no i64 to f64 conversion: tan(1) is not found, as in Rhai).
// Errors carry line and column (Rhai gives none for a built-in operator evaluated with fast operators on, which is the
// case when the code has no "**" or "eval"); an operation budget stops runaway scripts.

export class ScriptError extends Error {
  constructor(msg: string, public line: number, public col: number) { super(msg); }
}

// 'istr' is the text of a backtick string up to a "${" (the block follows), 'iend' its text after the last block
type Tok = { t: 'num' | 'str' | 'istr' | 'iend' | 'id' | 'p' | 'eof'; v: string; line: number; col: number; float?: boolean; radix?: number; raw?: string };

const isDigit = (character: string | undefined) => character !== undefined && character >= '0' && character <= '9';
const isAlpha = (character: string | undefined) => character !== undefined && /[A-Za-z]/.test(character);
const isWs = (character: string) => /\s/u.test(character);

function lex(source: string): Tok[] {
  const tokens: Tok[] = [];
  // col is the column of the next character; Rhai's position of the last character read is col - 1 - lag, where lag
  // counts the characters Rhai's tokenizer read on this line without advancing its position (the "$" of a "\${")
  let position = 0, line = 1, col = 1, lag = 0;
  const advance = (count: number) => { for (let offset = 0; offset < count; offset++) { if (source[position] === '\n') { line++; col = 1; lag = 0; } else col++; position++; } };
  /** the braces open around the lexer: 'T' the brace of a backtick string's "${", 'B' any other */
  const braceKinds: string[] = [];
  /** tokenizer.rs parse_string_literal from just after the opening character (or after the "}" of an interpolation):
   *  escapes (not in a verbatim string), a doubled terminator for one, line continuation in a "..." string, "${"
   *  interpolation in a backtick string; Rhai's error texts and positions */
  const strLit = (terminator: string, verbatim: boolean, allowContinuation: boolean, interpolationEnabled: boolean): { s: string; interpolated: boolean; first: [number, number] | null; open: boolean } => {
    const startPosition: [number, number] = [line, col - 1 - lag];
    let text = '', escape = '', firstPosition: [number, number] | null = null, skipUntilColumn = 0;
    for (;;) {
      if (position >= source.length) {
        if (verbatim || (allowContinuation && escape)) return { s: text, interpolated: false, first: firstPosition, open: true };
        throw new ScriptError('Open string is not terminated', startPosition[0], startPosition[1]);
      }
      // Rhai's position after reading this character: its own column
      let currentPosition: [number, number] = [line, col - lag];
      let character = source[position]; advance(1);
      if (interpolationEnabled && !escape) {
        if (character === '$' && source[position] === '{') return { s: text, interpolated: true, first: firstPosition, open: false };
        // "\${" is a "$" (Rhai reads that "$" without advancing its position), "\$" before anything else stays "\$"
        if (character === '\\' && source[position] === '$' && source[position + 1] === '{') { position++; col++; lag++; character = '$'; }
      }
      if (character === terminator && !escape) {
        if (source[position] !== terminator) return { s: text, interpolated: false, first: firstPosition, open: false };
        currentPosition = [line, col - lag]; advance(1);
      }
      if (!firstPosition) firstPosition = currentPosition;
      if (character === '\r' && source[position] === '\n') continue;
      if (escape) {
        if (character === 'r') { escape = ''; text += '\r'; continue; }
        if (character === 'n') { escape = ''; text += '\n'; continue; }
        if (character === '\\') { escape = ''; text += '\\'; continue; }
        if (character === 't') { escape = ''; text += '\t'; continue; }
        if (character === 'x' || character === 'u' || character === 'U') {
          let escapeSequence = escape + character, codePoint = 0;
          escape = '';
          for (let digitIndex = 0, digitCount = character === 'x' ? 2 : character === 'u' ? 4 : 8; digitIndex < digitCount; digitIndex++) {
            if (position >= source.length) throw new ScriptError(`Invalid escape sequence: '${escapeSequence}'`, currentPosition[0], currentPosition[1]);
            currentPosition = [line, col - lag];
            const hexCharacter = source[position]; advance(1); escapeSequence += hexCharacter;
            if (!/^[0-9a-fA-F]$/.test(hexCharacter)) throw new ScriptError(`Invalid escape sequence: '${escapeSequence}'`, currentPosition[0], currentPosition[1]);
            codePoint = codePoint * 16 + parseInt(hexCharacter, 16);
          }
          if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) throw new ScriptError(`Invalid escape sequence: '${escapeSequence}'`, currentPosition[0], currentPosition[1]);
          text += String.fromCodePoint(codePoint);
          continue;
        }
      } else if (character === '\\' && !verbatim) { escape = '\\'; continue; }
      if (character === '\n') {
        if (verbatim) { text += '\n'; continue; }
        if (allowContinuation && escape) { escape = ''; skipUntilColumn = startPosition[1] + 1; continue; }
        throw new ScriptError('Open string is not terminated', startPosition[0], startPosition[1]);
      }
      if (escape) {
        if (character === terminator) { escape = ''; text += terminator; continue; }
        throw new ScriptError(`Invalid escape sequence: '${escape + character}'`, currentPosition[0], currentPosition[1]);
      }
      if (isWs(character) && currentPosition[1] < skipUntilColumn) continue;
      text += character; skipUntilColumn = 0;
    }
  };
  /** a backtick string's text from here: 'istr' when a "${" follows (its "{" is the next token), else 'iend' / 'str' */
  const tplText = (startLine: number, startColumn: number, textKind: 'str' | 'iend') => {
    const result = strLit('`', true, false, true);
    const tokenPosition = textKind === 'str' ? [startLine, startColumn] : (result.first ?? [0, 0]);
    // tokenizer.rs TokenIterator: a verbatim string that meets the end of the script is not terminated
    if (result.open) throw new ScriptError('Open string is not terminated', tokenPosition[0], tokenPosition[1]);
    if (result.interpolated) {
      tokens.push({ t: 'istr', v: result.s, line: tokenPosition[0], col: tokenPosition[1] });
      tokens.push({ t: 'p', v: '{', line, col: col - lag });
      advance(1); braceKinds.push('T');
    } else tokens.push({ t: textKind, v: result.s, line: tokenPosition[0], col: tokenPosition[1] });
  };
  const P3 = ['..=', '<<=', '>>=', '**='], P2 = ['==', '!=', '<=', '>=', '&&', '||', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '..', '#{', '=>', '::', '**'];
  while (position < source.length) {
    const currentCharacter = source[position];
    if (currentCharacter === ' ' || currentCharacter === '\t' || currentCharacter === '\r' || currentCharacter === '\n') { advance(1); continue; }
    if (currentCharacter === '/' && source[position + 1] === '/') { while (position < source.length && source[position] !== '\n') advance(1); continue; }
    if (currentCharacter === '/' && source[position + 1] === '*') {
      // tokenizer.rs scan_block_comment: block comments nest; one open at the end of the script ends there
      advance(2);
      for (let commentDepth = 1; position < source.length && commentDepth > 0;) {
        if (source[position] === '/' && source[position + 1] === '*') { advance(2); commentDepth++; } else if (source[position] === '*' && source[position + 1] === '/') { advance(2); commentDepth--; } else advance(1);
      }
      continue;
    }
    const tokenLine = line, tokenColumn = col - lag;
    if (isDigit(currentCharacter)) {
      // tokenizer.rs: digits and _ separators, a period followed by a digit (or by a symbol: "5." is 5.0, but not "1..5"
      // nor "1.max"), an exponent with digits or a sign after e, 0x / 0o / 0b integers
      let numberEnd = position, numberText = '', isFloat = false, hasExponent = false, radix = 10;
      const prefixMatch = /^0[xXoObB]/.exec(source.slice(position, position + 2));
      if (prefixMatch) {
        radix = { x: 16, o: 8, b: 2 }[source[position + 1].toLowerCase() as 'x' | 'o' | 'b'];
        const validDigit = radix === 16 ? /[0-9a-fA-F]/ : radix === 8 ? /[0-7]/ : /[01]/;
        numberEnd = position + 2;
        while (numberEnd < source.length && (source[numberEnd] === '_' || validDigit.test(source[numberEnd]))) { if (source[numberEnd] !== '_') numberText += source[numberEnd]; numberEnd++; }
        if (!numberText) throw new ScriptError(`malformed number '${source.slice(position, numberEnd)}'`, tokenLine, tokenColumn);
      } else {
        while (numberEnd < source.length) {
          const digitCharacter = source[numberEnd];
          if (digitCharacter === '_') { numberEnd++; continue; }
          if (isDigit(digitCharacter)) { numberText += digitCharacter; numberEnd++; continue; }
          if (digitCharacter === '.' && !isFloat) {
            const nextCharacter = source[numberEnd + 1];
            if (isDigit(nextCharacter)) { numberText += '.'; numberEnd++; isFloat = true; continue; }
            if (nextCharacter === undefined || nextCharacter === '_' || nextCharacter === '.' || isAlpha(nextCharacter)) break;
            // a symbol (or the end) after the period: a float
            numberText += '.0'; numberEnd++; isFloat = true; break;
          }
          if ((digitCharacter === 'e' || digitCharacter === 'E') && !hasExponent) {
            const nextCharacter = source[numberEnd + 1];
            if (isDigit(nextCharacter)) { numberText += 'e'; numberEnd++; hasExponent = true; isFloat = true; continue; }
            if ((nextCharacter === '+' || nextCharacter === '-') && isDigit(source[numberEnd + 2])) { numberText += 'e' + nextCharacter; numberEnd += 2; hasExponent = true; isFloat = true; continue; }
            break;
          }
          break;
        }
      }
      tokens.push({ t: 'num', v: numberText, line: tokenLine, col: tokenColumn, float: isFloat, radix, raw: source.slice(position, numberEnd) }); advance(numberEnd - position); continue;
    }
    if (/[A-Za-z_]/.test(currentCharacter)) { const identifierMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(position))!; tokens.push({ t: 'id', v: identifierMatch[0], line: tokenLine, col: tokenColumn }); advance(identifierMatch[0].length); continue; }
    if (currentCharacter === '"') {
      advance(1);
      const prefixMatch = strLit('"', false, true, false);
      if (prefixMatch.open) throw new ScriptError('Open string is not terminated', tokenLine, tokenColumn);
      tokens.push({ t: 'str', v: prefixMatch.s, line: tokenLine, col: tokenColumn }); continue;
    }
    if (currentCharacter === '`') {
      advance(1);
      // tokenizer.rs: a backtick at the end of its line starts the text on the next line
      if (source[position] === '\r') { advance(1); if (source[position] === '\n') advance(1); else { line++; col = 1; lag = 0; } }
      else if (source[position] === '\n') advance(1);
      tplText(tokenLine, tokenColumn, 'str'); continue;
    }
    if (currentCharacter === '#' && (source[position + 1] === '"' || source[position + 1] === '#')) {
      // tokenizer.rs parse_raw_string_literal: #"..."#, ##"..."## ..., no escapes, may span lines
      let hashCount = 0;
      while (source[position] === '#') { advance(1); hashCount++; }
      if (source[position] !== '"') { if (position >= source.length) throw new ScriptError('Open string is not terminated', tokenLine, tokenColumn); throw new ScriptError(`Unexpected '${source[position]}'`, tokenLine, tokenColumn); }
      advance(1);
      const closingDelimiter = '"' + '#'.repeat(hashCount), rawEnd = source.indexOf(closingDelimiter, position);
      if (rawEnd < 0) throw new ScriptError('Open string is not terminated', tokenLine, tokenColumn);
      tokens.push({ t: 'str', v: source.slice(position, rawEnd), line: tokenLine, col: tokenColumn }); advance(rawEnd + closingDelimiter.length - position); continue;
    }
    if (currentCharacter === '}' && braceKinds.length) {
      const braceKind = braceKinds.pop();
      tokens.push({ t: 'p', v: '}', line: tokenLine, col: tokenColumn }); advance(1);
      if (braceKind === 'T') tplText(0, 0, 'iend');
      continue;
    }
    const threeCharOperator = P3.find(punctuator => source.startsWith(punctuator, position)), twoCharOperator = P2.find(punctuator => source.startsWith(punctuator, position));
    const punctuator = threeCharOperator || twoCharOperator || currentCharacter;
    if (!threeCharOperator && !twoCharOperator && !'+-*/%<>=!(){}[],;.:?&|^'.includes(currentCharacter)) throw new ScriptError(`unexpected character '${currentCharacter}'`, tokenLine, tokenColumn);
    if (punctuator === '{' || punctuator === '#{') braceKinds.push('B');
    tokens.push({ t: 'p', v: punctuator, line: tokenLine, col: tokenColumn }); advance(punctuator.length);
  }
  tokens.push({ t: 'eof', v: '', line, col: col - lag });
  return tokens;
}

const I64_MIN = -(1n << 63n), I64_MAX = (1n << 63n) - 1n;
/** the value of a number token ("-" in front for a negated literal): an i64 as a bigint, else an f64 */
function numLit(token: Tok, negate: boolean): bigint | number {
  if (token.radix && token.radix !== 10) {
    const unsignedValue = BigInt((token.radix === 16 ? '0x' : token.radix === 8 ? '0o' : '0b') + token.v);
    if (unsignedValue >= 1n << 64n) throw new ScriptError(`malformed number '${token.v}'`, token.line, token.col);
    // tokenizer.rs: parsed as u64, taken as an i64
    const value = BigInt.asIntN(64, unsignedValue);
    return negate ? checkedNeg(value, token) : value;
  }
  const literalText = (negate ? '-' : '') + token.v;
  if (!token.float) {
    const value = BigInt(literalText);
    if (value >= I64_MIN && value <= I64_MAX) return value;
  }
  return Number(literalText);
}
function checkedNeg(value: bigint, location: { line: number; col: number }): bigint {
  if (value === I64_MIN) throw new ScriptError(`Negation overflow: -${value}`, location.line, location.col);
  return -value;
}

type Node = { k: string; line: number; col: number; [x: string]: any };

class Parser {
  i = 0;
  /** the variables in scope (parser.rs ParseState stack): a function sees only its parameters and its own lets */
  vars: Map<string, boolean>[] = [new Map()];
  /** the script functions defined so far (parser.rs access_var: a function's name is not an undefined variable) */
  fnNames = new Set<string>();
  constructor(public toks: Tok[]) {}
  get cur() { return this.toks[this.i]; }
  peek(n = 1) { return this.toks[this.i + n]; }
  is(v: string) { const t = this.cur; return t.t === 'p' || t.t === 'id' ? t.v === v : false; }
  eat(v: string) { if (this.is(v)) { this.i++; return true; } return false; }
  expect(v: string): Tok {
    if (!this.is(v)) { const t = this.cur; throw new ScriptError(`expected '${v}' but found ${t.t === 'eof' ? 'end of script' : `'${t.v}'`}`, t.line, t.col); }
    return this.toks[this.i++];
  }
  node(kind: string, token: Tok, extra: Record<string, any>): Node { return { k: kind, line: token.line, col: token.col, ...extra }; }

  program(): { fns: Record<string, Node>; body: Node[] } {
    const functions: Record<string, Node> = {}, statements: Node[] = [];
    while (this.cur.t !== 'eof') {
      if (this.is('fn') || (this.is('private') && this.peek().v === 'fn')) {
        this.eat('private');
        const fnToken = this.expect('fn');
        const functionName = this.ident();
        this.expect('(');
        const parameterNames: string[] = [];
        while (!this.is(')')) { parameterNames.push(this.ident()); if (!this.eat(',')) break; }
        this.expect(')');
        const outerScopes = this.vars;
        this.vars = [new Map(parameterNames.map(parameterName => [parameterName, false]))];
        try { functions[functionName] = this.node('fn', fnToken, { name: functionName, params: parameterNames, body: this.block() }); } finally { this.vars = outerScopes; }
        this.fnNames.add(functionName);
        continue;
      }
      const statement = this.stmt();
      if (statement.k === 'nop') continue;
      statements.push(statement);
      // parser.rs parse_global_level: a statement that is not self-terminated needs a ";" before the next one
      if ((this.cur as Tok).t === 'eof') break;
      if (this.is(';')) { if (!selfTerminated(statement)) this.i++; continue; }
      if (!selfTerminated(statement)) throw new ScriptError("Expecting ';' to terminate this statement", this.cur.line, this.cur.col);
    }
    return { fns: functions, body: statements };
  }
  ident(): string {
    const token = this.cur;
    if (token.t !== 'id') throw new ScriptError(`expected a name but found '${token.v || 'end of script'}'`, token.line, token.col);
    this.i++; return token.v;
  }
  block(): Node {
    const openToken = this.expect('{');
    const statements: Node[] = [];
    this.vars.push(new Map());
    try {
      // parser.rs parse_block: statements, each one not self-terminated followed by ";" or the closing "}"
      for (;;) {
        if (this.is('}')) break;
        if (this.cur.t === 'eof') throw new ScriptError("Expecting '}' to terminate this block", this.cur.line, this.cur.col);
        const statement = this.stmt();
        if (statement.k === 'nop') continue;
        statements.push(statement);
        if (this.is('}')) break;
        if (this.eat(';')) continue;
        if (!selfTerminated(statement)) throw new ScriptError("Expecting ';' to terminate this statement", this.cur.line, this.cur.col);
      }
    } finally { this.vars.pop(); }
    this.expect('}');
    return this.node('block', openToken, { body: statements });
  }
  stmt(): Node {
    const startToken = this.cur;
    if (this.eat(';')) return this.node('nop', startToken, {});
    if (this.is('let') || this.is('const')) {
      this.i++;
      const variableName = this.ident();
      const initializer = this.eat('=') ? this.expr() : null;
      this.vars[this.vars.length - 1].set(variableName, startToken.v === 'const');
      return this.node('let', startToken, { name: variableName, init: initializer });
    }
    if (this.is('if')) return this.ifNode();
    if (this.eat('while')) { const cond = this.expr(); return this.node('while', startToken, { cond, body: this.block() }); }
    if (this.eat('loop')) return this.node('while', startToken, { cond: null, body: this.block() });
    if (this.eat('for')) {
      const value = this.ident(); this.expect('in');
      const iterable = this.expr();
      this.vars.push(new Map([[value, false]]));
      try { return this.node('for', startToken, { v: value, it: iterable, body: this.block() }); } finally { this.vars.pop(); }
    }
    if (this.eat('return')) { const expression = this.is(';') || this.is('}') || this.cur.t === 'eof' ? null : this.expr(); return this.node('return', startToken, { e: expression }); }
    if (this.eat('break')) return this.node('break', startToken, {});
    if (this.eat('continue')) return this.node('continue', startToken, {});
    if (this.is('{')) return this.block();
    const expression = this.expr();
    if (['=', '+=', '-=', '*=', '/=', '%=', '**=', '&=', '|=', '^=', '<<=', '>>='].includes(this.cur.v) && this.cur.t === 'p') {
      const operatorToken = this.cur, operator = operatorToken.v; this.i++;
      if (!['id', 'member', 'index'].includes(expression.k)) throw new ScriptError('cannot assign to this expression', expression.line, expression.col);
      // parser.rs: assigning to a constant is refused when the code loads
      if (expression.k === 'id') {
        const constantScope = [...this.vars].reverse().find(m => m.has(expression.name));
        if (constantScope?.get(expression.name)) throw new ScriptError(`Cannot assign to constant ${expression.name}`, expression.line, expression.col);
      }
      const value = this.expr();
      // an op= error is reported at its operator (Rhai's op-assignment position)
      return this.node('assign', startToken, { target: expression, op: operator, v: value, opLine: operatorToken.line, opCol: operatorToken.col });
    }
    return this.node('expr', startToken, { e: expression });
  }
  ifNode(): Node {
    const ifToken = this.expect('if');
    const condition = this.expr();
    const thenBranch = this.block();
    let elseBranch: Node | null = null;
    if (this.eat('else')) elseBranch = this.is('if') ? this.ifNode() : this.block();
    return this.node('if', ifToken, { cond: condition, then: thenBranch, els: elseBranch });
  }
  expr(): Node { return this.binary(0); }
  // Rhai's precedence (tokenizer.rs precedence): || | ^ lowest, then && &, == !=, comparisons, ranges, + -, * / %, ** (binds
  // to the right) and the shifts highest
  static PREC: Record<string, number> = { '||': 1, '|': 1, '^': 1, '&&': 2, '&': 2, '==': 3, '!=': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '..': 5, '..=': 5, '+': 6, '-': 6, '*': 7, '/': 7, '%': 7, '**': 7.5, '<<': 8, '>>': 8 };
  binary(minimumPrecedence: number): Node {
    let left = this.unary();
    for (;;) {
      const operatorToken = this.cur;
      const precedence = operatorToken.t === 'p' ? Parser.PREC[operatorToken.v] : undefined;
      if (precedence === undefined || precedence <= minimumPrecedence) return left;
      this.i++;
      const right = this.binary(operatorToken.v === '**' ? precedence - 0.01 : precedence);
      left = this.node('bin', operatorToken, { op: operatorToken.v, l: left, r: right });
    }
  }
  unary(): Node {
    const token = this.cur;
    // tokenizer.rs: a "-" right before a digit where an expression starts is part of the number (-9223372036854775808 is
    // an i64, -2 ** 2 is 4)
    const nextToken = this.peek();
    if (token.t === 'p' && token.v === '-' && nextToken.t === 'num' && nextToken.line === token.line && nextToken.col === token.col + 1) {
      // tokenizer.rs reads a negated number as decimal: "-0x10" is "Invalid number: 'x10'"
      if (nextToken.radix && nextToken.radix !== 10) throw new ScriptError(`Invalid number: '${(nextToken.raw ?? '').slice(1)}'`, token.line, token.col);
      this.i += 2;
      return this.postfix(this.node('lit', token, { v: numLit(nextToken, true) }));
    }
    if (token.t === 'p' && (token.v === '-' || token.v === '!' || token.v === '+')) { this.i++; return this.node('un', token, { op: token.v, e: this.unary() }); }
    return this.postfix(this.primary());
  }
  postfix(expression: Node): Node {
    for (;;) {
      const token = this.cur;
      if (this.eat('.')) {
        const nameToken = this.cur;
        const name = this.ident();
        if (this.is('(')) { expression = this.node('call', nameToken, { name, args: [expression, ...this.args()] }); continue; } // method call: x.abs(), placed at its name
        // a property is placed at its name (Rhai's Expr::Property position)
        expression = this.node('member', nameToken, { o: expression, name });
      } else if (this.eat('[')) { const indexExpression = this.expr(); this.expect(']'); expression = this.node('index', token, { o: expression, idx: indexExpression }); }
      else return expression;
    }
  }
  args(): Node[] {
    this.expect('(');
    const argumentNodes: Node[] = [];
    while (!this.is(')')) { argumentNodes.push(this.expr()); if (!this.eat(',')) break; }
    this.expect(')');
    return argumentNodes;
  }
  primary(): Node {
    const token = this.cur;
    if (token.t === 'num') { this.i++; return this.node('lit', token, { v: numLit(token, false) }); }
    if (token.t === 'str') { this.i++; return this.node('lit', token, { v: token.v }); }
    if (token.t === 'istr') {
      // parser.rs: an interpolated string is its texts and the values of its "${ ... }" blocks
      this.i++;
      const segments: (string | Node)[] = token.v ? [token.v] : [];
      for (;;) {
        segments.push(this.node('blockx', this.cur, { b: this.block() }));
        const endToken = this.cur;
        if (endToken.t !== 'istr' && endToken.t !== 'iend') throw new ScriptError(`unexpected '${endToken.v}'`, endToken.line, endToken.col);
        this.i++;
        if (endToken.v) segments.push(endToken.v);
        if (endToken.t === 'iend') break;
      }
      return this.node('interp', token, { segs: segments });
    }
    if (this.is('(') && this.peek().t === 'p' && this.peek().v === ')') { this.i += 2; return this.node('lit', token, { v: undefined }); }
    if (this.eat('(')) { const expression = this.expr(); this.expect(')'); return expression; }
    if (this.eat('[')) { const items: Node[] = []; while (!this.is(']')) { items.push(this.expr()); if (!this.eat(',')) break; } this.expect(']'); return this.node('arr', token, { items }); }
    if (this.eat('#{')) {
      const entries: [string, Node][] = [];
      while (!this.is('}')) {
        const keyToken = this.cur; const mapKey = keyToken.t === 'str' ? (this.i++, keyToken.v) : this.ident();
        this.expect(':'); entries.push([mapKey, this.expr()]);
        if (!this.eat(',')) break;
      }
      this.expect('}');
      return this.node('map', token, { ent: entries });
    }
    if (this.is('if')) return this.ifNode();
    // a statement block as an expression: its last statement's value
    if (this.is('{')) return this.node('blockx', token, { b: this.block() });
    if (token.t === 'id') {
      this.i++;
      if (token.v === 'true' || token.v === 'false') return this.node('lit', token, { v: token.v === 'true' });
      if (this.is('(')) return this.node('call', token, { name: token.v, args: this.args() });
      // ctrl.rs compiles with strict variables: a variable that no let, parameter or loop defines in scope is an error
      // when the code loads (parser.rs PERR::VariableUndefined)
      if (!this.fnNames.has(token.v) && !this.vars.some(f => f.has(token.v))) throw new ScriptError(`Undefined variable: ${token.v}`, token.line, token.col);
      return this.node('id', token, { name: token.v });
    }
    throw new ScriptError(token.t === 'eof' ? 'Script is incomplete' : `Unexpected '${token.v}'`, token.line, token.col);
  }
}

/** ast/stmt.rs is_self_terminated: if, switch, while / loop, for and a block need no ";" after them */
const selfTerminated = (node: Node) => node.k === 'if' || node.k === 'while' || node.k === 'for' || node.k === 'block';

class Brk {}
class Cont {}
class Ret { constructor(public v: any) {} }
/** thrown by a builtin whose argument types do not match it: the next candidate is tried, else "Function not found" */
export const NO_FN: unique symbol = Symbol('no matching function');

export interface ScriptHost {
  builtins: Record<string, (...a: any[]) => any>;
  /** max operations per top-level call */
  budget: number;
}

/** an arithmetic error at an operator (no position: fast operators) */
class ArithErr { constructor(public msg: string) {} }

export class Script {
  fns: Record<string, Node>;
  body: Node[];
  ops = 0;
  host: ScriptHost;
  /** ctrl.rs turns Rhai's fast operators off for code that can reach "**" (reaches_pow_operator); built-in operators
   *  evaluated fast report their errors without a position */
  fastOps: boolean;
  constructor(source: string, host: ScriptHost) {
    const parsedProgram = new Parser(lex(source)).program();
    this.fns = parsedProgram.fns; this.body = parsedProgram.body;
    this.host = host;
    this.fastOps = !(source.includes('**') || source.includes('eval'));
  }
  has(name: string) { return !!this.fns[name]; }
  /** Call a script function. Throws ScriptError. */
  call(name: string, args: any[]): any {
    this.ops = 0;
    return this.invoke(name, args, null);
  }
  private notFound(name: string, args: any[], callSite: Node | null): ScriptError {
    return new ScriptError(`Function not found: ${name} (${args.map(sigType).join(', ')})`, callSite?.line ?? 0, callSite?.col ?? 0);
  }
  private invoke(name: string, args: any[], at: Node | null): any {
    const functionDef = this.fns[name];
    if (functionDef && args.length === functionDef.params.length) {
      const scope: Record<string, any>[] = [Object.fromEntries(functionDef.params.map((parameterName: string, parameterIndex: number) => [parameterName, args[parameterIndex]]))];
      try { return this.exec(functionDef.body, scope); } catch (e) {
        if (e instanceof Ret) return e.v;
        // func/script.rs: an error inside a function called from the script is wrapped (ErrorInFunctionCall) and placed
        // at the call; the operation budget passes straight through
        if (at && e instanceof ScriptError && !/^exceeded /.test(e.message)) {
          throw new ScriptError(`${e.message}${e.line ? ` (line ${e.line}, position ${e.col})` : ''}
in call to function '${name}'`, at.line, at.col);
        }
        throw e;
      }
    }
    const builtin = this.host.builtins[name];
    if (builtin) {
      try {
        const result = builtin(...args);
        if (result !== NO_FN) return result;
      } catch (e) {
        if (e === NO_FN) { /* the next candidate */ }
        else if (e instanceof ScriptError) throw e;
        else if (e instanceof ArithErr) throw new ScriptError(e.msg, at?.line ?? 0, at?.col ?? 0);
        else throw new ScriptError(e instanceof Error ? e.message : String(e), at?.line ?? 0, at?.col ?? 0);
      }
    }
    let result: any;
    try { result = stdCall(name, args); } catch (e) { if (e instanceof ArithErr) throw new ScriptError(e.msg, at?.line ?? 0, at?.col ?? 0); throw e; }
    if (result !== NO_FN) return result;
    // Rhai's own array and string methods (x.len(), list.push(v), ...): the examples' bit-bang scripts use them (D49: the
    // WS2812 chain and both stepper drives halted with E_SCRIPT at their first step)
    const receiver = args[0];
    if (Array.isArray(receiver) || typeof receiver === 'string') {
      const k = (offsetValue: bigint) => { const numericOffset = Number(offsetValue); return numericOffset < 0 ? receiver.length + numericOffset : numericOffset; };
      switch (name) {
        case 'len': if (args.length === 1) return BigInt(receiver.length); break;
        case 'is_empty': if (args.length === 1) return receiver.length === 0; break;
        case 'contains': if (args.length === 2) return Array.isArray(receiver) ? receiver.some(x => eq(x, args[1])) : typeof args[1] === 'string' && receiver.includes(args[1]); break;
      }
      if (Array.isArray(receiver)) {
        switch (name) {
          case 'push': if (args.length === 2) { receiver.push(args[1]); return undefined; } break;
          case 'pop': if (args.length === 1) return receiver.length ? receiver.pop() : undefined; break;
          case 'shift': if (args.length === 1) return receiver.length ? receiver.shift() : undefined; break;
          case 'clear': if (args.length === 1) { receiver.length = 0; return undefined; } break;
          case 'insert': if (args.length === 3 && typeof args[1] === 'bigint') { receiver.splice(Math.max(0, Math.min(receiver.length, k(args[1]))), 0, args[2]); return undefined; } break;
          case 'remove': if (args.length === 2 && typeof args[1] === 'bigint') { const removeIndex = k(args[1]); return removeIndex >= 0 && removeIndex < receiver.length ? receiver.splice(removeIndex, 1)[0] : undefined; } break;
          case 'truncate': if (args.length === 2 && typeof args[1] === 'bigint') { receiver.length = Math.max(0, Math.min(receiver.length, Number(args[1]))); return undefined; } break;
        }
      }
    }
    throw this.notFound(name, args, at);
  }
  private tick(node: Node) {
    if (++this.ops > this.host.budget) throw new ScriptError(`exceeded ${this.host.budget.toLocaleString('en-US').replace(/,/g, ' ')} operations`, node.line, node.col);
  }
  private lookup(scope: Record<string, any>[], name: string, node: Node): Record<string, any> {
    for (let scopeIndex = scope.length - 1; scopeIndex >= 0; scopeIndex--) if (name in scope[scopeIndex]) return scope[scopeIndex];
    throw new ScriptError(`variable '${name}' not found`, node.line, node.col);
  }
  private exec(node: Node, scope: Record<string, any>[]): any {
    this.tick(node);
    switch (node.k) {
      case 'block': {
        scope.push({});
        // a block's value is its last statement's (a function's result without return, with or without a ";")
        try { let value: any; for (const statement of node.body) value = this.exec(statement, scope); return value; } finally { scope.pop(); }
      }
      case 'nop': return undefined;
      case 'let': scope[scope.length - 1][node.name] = node.init ? this.eval(node.init, scope) : undefined; return undefined;
      case 'expr': return this.eval(node.e, scope);
      case 'if': return this.eval(node, scope);
      case 'while': {
        for (;;) {
          if (node.cond && !this.truthy(this.eval(node.cond, scope), node.cond)) break;
          try { this.exec(node.body, scope); } catch (e) { if (e instanceof Brk) break; if (e instanceof Cont) continue; throw e; }
        }
        return undefined;
      }
      case 'for': {
        const iterable = this.eval(node.it, scope);
        const run = (value: any) => {
          scope.push({ [node.v]: value });
          try { this.exec(node.body, scope); } catch (e) { if (e instanceof Brk) return false; if (!(e instanceof Cont)) throw e; } finally { scope.pop(); }
          return true;
        };
        if (Array.isArray(iterable)) { for (const loopValue of iterable.slice()) if (!run(loopValue)) break; }
        else if (iterable && iterable.__range) {
          // an i64 range yields i64s (a range of plain numbers from an older builtin yields numbers)
          const isBigInt = typeof iterable.a === 'bigint';
          const rangeStart = BigInt(iterable.a), rangeEnd = BigInt(iterable.b) + (iterable.incl ? 1n : 0n);
          for (let loopValue = rangeStart; loopValue < rangeEnd; loopValue++) if (!run(isBigInt ? loopValue : Number(loopValue))) break;
        } else if (iterable && iterable.__step) {
          // range(from, to, step): packages/iter_basic.rs StepRange::next, an overflowing step ends it before its value
          let currentValue = iterable.from, dir = iterable.dir;
          while (dir !== 0) {
            const value = currentValue, nextValue = stepAdd(currentValue, iterable.step);
            if (nextValue === null) break;
            currentValue = nextValue;
            if ((dir > 0 && currentValue >= iterable.to) || (dir < 0 && currentValue <= iterable.to)) dir = 0;
            if (!run(value)) break;
          }
        } else throw new ScriptError('for-loop needs a range or an array', node.it.line, node.it.col);
        return undefined;
      }
      case 'return': throw new Ret(node.e ? this.eval(node.e, scope) : undefined);
      case 'break': throw new Brk();
      case 'continue': throw new Cont();
      case 'assign': {
        let value = this.eval(node.v, scope);
        if (node.op !== '=') value = this.binop(node.op.slice(0, -1), this.eval(node.target, scope), value, { line: node.opLine, col: node.opCol }, true);
        const targetNode = node.target;
        if (targetNode.k === 'id') { this.lookup(scope, targetNode.name, targetNode)[targetNode.name] = value; return undefined; }
        const receiver = this.eval(targetNode.o, scope);
        if (targetNode.k === 'member') {
          if (!receiver || typeof receiver !== 'object' || Array.isArray(receiver) || receiver.__range || receiver.__step) throw new ScriptError(`No writable property '${targetNode.name}' - a setter is not registered for type '${typeName(receiver)}' to handle '${typeName(value)}'`, targetNode.line, targetNode.col);
          receiver[targetNode.name] = value; return undefined;
        }
        const indexExpression = this.eval(targetNode.idx, scope);
        if (Array.isArray(receiver)) { receiver[arrayIdx(receiver, indexExpression, targetNode.idx)] = value;
        } else if (receiver && typeof receiver === 'object' && !receiver.__range && !receiver.__step) receiver[String(indexExpression)] = value;
        else throw new ScriptError(`cannot index ${typeName(receiver)}`, targetNode.line, targetNode.col);
        return undefined;
      }
    }
    throw new ScriptError(`unknown statement ${node.k}`, node.line, node.col);
  }
  private truthy(value: any, node: Node): boolean {
    if (typeof value !== 'boolean') throw new ScriptError(`expected a boolean condition, got ${typeName(value)}`, node.line, node.col);
    return value;
  }
  /** a binary operator as Rhai evaluates it (func/builtin.rs, then the packages' functions) */
  private binop(op: string, left: any, right: any, location: { line: number; col: number }, assign = false): any {
    try {
      const result = binary(op, left, right);
      if (result !== NO_FN) return result;
    } catch (e) {
      if (e instanceof ArithErr) {
        const withPosition = assign || !this.fastOps;
        throw new ScriptError(e.msg, withPosition ? location.line : 0, withPosition ? location.col : 0);
      }
      throw e;
    }
    throw new ScriptError(`Function not found: ${op} (${sigType(left)}, ${sigType(right)})`, location.line, location.col);
  }
  private eval(node: Node, scope: Record<string, any>[]): any {
    this.tick(node);
    switch (node.k) {
      case 'lit': return node.v;
      case 'id': return this.lookup(scope, node.name, node)[node.name];
      case 'arr': return node.items.map((x: Node) => this.eval(x, scope));
      case 'map': return Object.fromEntries(node.ent.map(([k, v]: [string, Node]) => [k, this.eval(v, scope)]));
      case 'member': {
        const receiver = this.eval(node.o, scope);
        if ((Array.isArray(receiver) || typeof receiver === 'string') && node.name === 'len') return BigInt(receiver.length);
        if ((Array.isArray(receiver) || typeof receiver === 'string') && node.name === 'is_empty') return receiver.length === 0;
        // the getters of Rhai's number packages (x.floor, n.is_even ...)
        if (typeof receiver === 'number' || typeof receiver === 'bigint') {
          const result = GETTERS.has(node.name) ? stdCall(node.name, [receiver]) : NO_FN;
          if (result !== NO_FN) return result;
        }
        if (!receiver || typeof receiver !== 'object' || Array.isArray(receiver) || receiver.__range || receiver.__step) throw new ScriptError(`Unknown property '${node.name}' - a getter is not registered for type '${typeName(receiver)}'`, node.line, node.col);
        // a map without the property gives () (Rhai without fail_on_invalid_map_property)
        return Object.prototype.hasOwnProperty.call(receiver, node.name) ? receiver[node.name] : undefined;
      }
      case 'index': {
        const receiver = this.eval(node.o, scope), indexExpression = this.eval(node.idx, scope);
        if (Array.isArray(receiver)) return receiver[arrayIdx(receiver, indexExpression, node.idx)];
        if (receiver && typeof receiver === 'object' && !receiver.__range && !receiver.__step) { const propertyKey = String(indexExpression); return Object.prototype.hasOwnProperty.call(receiver, propertyKey) ? receiver[propertyKey] : undefined; }
        throw new ScriptError(`cannot index ${typeName(receiver)}`, node.line, node.col);
      }
      case 'un': {
        const value = this.eval(node.e, scope);
        if (node.op === '!') return !this.truthy(value, node.e);
        if (typeof value === 'bigint') return node.op === '-' ? checkedNeg(value, node) : value;
        if (typeof value === 'number') return node.op === '-' ? -value : value;
        throw new ScriptError(`Function not found: ${node.op} (${sigType(value)})`, node.line, node.col);
      }
      case 'bin': {
        if (node.op === '&&') return this.truthy(this.eval(node.l, scope), node.l) && this.truthy(this.eval(node.r, scope), node.r);
        if (node.op === '||') return this.truthy(this.eval(node.l, scope), node.l) || this.truthy(this.eval(node.r, scope), node.r);
        return this.binop(node.op, this.eval(node.l, scope), this.eval(node.r, scope), node);
      }
      case 'call': return this.invoke(node.name, node.args.map((a: Node) => this.eval(a, scope)), node);
      case 'blockx': return this.exec(node.b, scope);
      case 'interp': {
        // eval/expr.rs InterpolatedString: a string as it is, any other value by its to_string
        let text = '';
        for (const x of node.segs) {
          if (typeof x === 'string') { text += x; continue; }
          const value = this.eval(x, scope);
          text += typeof value === 'string' ? value : toStr(value);
        }
        return text;
      }
      case 'if': {
        if (this.truthy(this.eval(node.cond, scope), node.cond)) return this.exec(node.then, scope);
        return node.els ? (node.els.k === 'if' ? this.eval(node.els, scope) : this.exec(node.els, scope)) : undefined;
      }
    }
    throw new ScriptError(`unknown expression ${node.k}`, node.line, node.col);
  }
}

/** an array position as Rhai takes it (negative from the end), its errors at the index expression */
function arrayIdx(array: any[], index: any, location: Node): number {
  if (typeof index !== 'bigint') throw new ScriptError(`Data type incorrect: ${typeName(index)} (expecting i64)`, location.line, location.col);
  const normalizedIndex = index < 0n ? BigInt(array.length) + index : index;
  if (normalizedIndex < 0n || normalizedIndex >= BigInt(array.length)) throw new ScriptError(`Array index ${index} out of bounds: only ${array.length} element${array.length === 1 ? '' : 's'} in array`, location.line, location.col);
  return Number(normalizedIndex);
}

// ------------------------------------------------------------------ Rhai's operators on its types

const EPS = 2.220446049250313e-16;
/** Rust f64::max: NaN gives the other argument */
const rmax = (a: number, b: number) => (Number.isNaN(a) ? b : Number.isNaN(b) ? a : a >= b ? a : b);
const rmin = (a: number, b: number) => (Number.isNaN(a) ? b : Number.isNaN(b) ? a : a <= b ? a : b);
/** func/builtin.rs impl_float, checked: comparisons relative to the larger magnitude (absolute when one side is 0) */
function fcmp(op: string, x: number, y: number): boolean {
  const max = x * y === 0 ? 1 : rmax(Math.abs(x), Math.abs(y));
  if (max === 0) return op === '==' || op === '>=' || op === '<=';
  switch (op) {
    case '==': return Math.abs(x - y) / max <= EPS;
    case '!=': return Math.abs(x - y) / max > EPS;
    case '>': return (x - y) / max > EPS;
    case '>=': return (x - y) / max > -EPS;
    case '<': return (y - x) / max > EPS;
    default: return (y - x) / max > -EPS;
  }
}
const isNum = (v: any) => typeof v === 'number' || typeof v === 'bigint';
const kind = (v: any) => (v === undefined || v === null ? 'unit' : Array.isArray(v) ? 'array' : typeof v === 'object' ? (v.__range ? (v.incl ? 'rangei' : 'range') : 'map') : typeof v);
/** Rhai's == of two values (arrays and maps element by element, i64 and f64 compared as f64, other mixed types unequal) */
function eq(left: any, right: any): boolean {
  if (typeof left === 'bigint' && typeof right === 'bigint') return left === right;
  if (isNum(left) && isNum(right)) return fcmp('==', Number(left), Number(right));
  const ka = kind(left), kb = kind(right);
  if (ka !== kb) return false;
  switch (ka) {
    case 'unit': return true;
    case 'array': return left.length === right.length && left.every((item: any, index: number) => eq(item, right[index]));
    case 'map': { const keysA = Object.keys(left), keysB = Object.keys(right); return keysA.length === keysB.length && keysA.every(mapKey => Object.prototype.hasOwnProperty.call(right, mapKey) && eq(left[mapKey], right[mapKey])); }
    case 'range': case 'rangei': return left.a === right.a && left.b === right.b;
    default: return left === right;
  }
}
function arith(msg: string): never { throw new ArithErr(msg); }
const ovf = (v: bigint) => v < I64_MIN || v > I64_MAX;
/** packages/arithmetic.rs shift_left / shift_right (checked) */
function shl(x: bigint, y: bigint): bigint {
  if (y > 0xffffffffn) return 0n;
  if (y < 0n) return shr(x, y === I64_MIN ? I64_MAX : -y);
  if (y >= 64n) return 0n;
  return BigInt.asIntN(64, x << y);
}
function shr(x: bigint, y: bigint): bigint {
  if (y > 0xffffffffn) return x >> 63n;
  if (y < 0n) return shl(x, y === I64_MIN ? I64_MAX : -y);
  if (y >= 64n) return x >> 63n;
  return x >> y;
}
function binary(op: string, a: any, b: any): any {
  if (typeof a === 'bigint' && typeof b === 'bigint') {
    switch (op) {
      case '+': { const r = a + b; return ovf(r) ? arith(`Addition overflow: ${a} + ${b}`) : r; }
      case '-': { const r = a - b; return ovf(r) ? arith(`Subtraction overflow: ${a} - ${b}`) : r; }
      case '*': { const r = a * b; return ovf(r) ? arith(`Multiplication overflow: ${a} * ${b}`) : r; }
      case '/': if (b === 0n) arith(`Division by zero: ${a} / ${b}`); { const r = a / b; return ovf(r) ? arith(`Division overflow: ${a} / ${b}`) : r; }
      case '%': if (b === 0n || (a === I64_MIN && b === -1n)) arith(`Modulo division by zero or overflow: ${a} % ${b}`); return a % b;
      case '**': {
        if (b > 0xffffffffn) arith(`Exponential overflow: ${a} ** ${b}`);
        if (b < 0n) arith(`Integer raised to a negative power: ${a} ** ${b}`);
        if (a === 0n) return b === 0n ? 1n : 0n;
        if (a === 1n) return 1n;
        if (a === -1n) return b % 2n === 0n ? 1n : -1n;
        // |a| >= 2 overflows within 63 factors
        let r = 1n;
        for (let k = 0n; k < b; k++) { r *= a; if (ovf(r)) arith(`Exponential overflow: ${a} ** ${b}`); }
        return r;
      }
      case '<<': return shl(a, b);
      case '>>': return shr(a, b);
      case '&': return a & b;
      case '|': return a | b;
      case '^': return a ^ b;
      case '==': return a === b;
      case '!=': return a !== b;
      case '<': return a < b;
      case '>': return a > b;
      case '<=': return a <= b;
      case '>=': return a >= b;
      case '..': return { __range: true, a, b, incl: false };
      case '..=': return { __range: true, a, b, incl: true };
    }
    return NO_FN;
  }
  if (isNum(a) && isNum(b)) {
    const x = Number(a), y = Number(b);
    switch (op) {
      case '+': return x + y;
      case '-': return x - y;
      case '*': return x * y;
      case '/': return x / y;
      case '%': return x % y;
      case '**': return Math.pow(x, y);
      case '==': case '!=': case '<': case '>': case '<=': case '>=': return fcmp(op, x, y);
    }
    return NO_FN;
  }
  const ka = kind(a), kb = kind(b);
  if (ka === 'boolean' && kb === 'boolean') {
    switch (op) {
      case '==': return a === b; case '!=': return a !== b;
      case '<': return a < b; case '>': return a > b; case '<=': return a <= b; case '>=': return a >= b;
      case '&': return a && b; case '|': return a || b; case '^': return a !== b;
    }
    return NO_FN;
  }
  if (ka === 'string' && kb === 'string') {
    switch (op) {
      case '+': return a + b;
      case '==': return a === b; case '!=': return a !== b;
      case '<': return a < b; case '>': return a > b; case '<=': return a <= b; case '>=': return a >= b;
    }
    return NO_FN;
  }
  if (op === '+') {
    // string_more.rs: a string and any other value joined by its to_string (() adds nothing)
    if (ka === 'string') return kb === 'unit' ? a : a + toStr(b);
    if (kb === 'string') return ka === 'unit' ? b : toStr(a) + b;
    if (ka === 'array' && kb === 'array') return [...a, ...b];
  }
  if (op === '==' || op === '!=') {
    if (ka === kb && (ka === 'unit' || ka === 'array' || ka === 'map' || ka === 'range' || ka === 'rangei')) return op === '==' ? eq(a, b) : !eq(a, b);
    if (ka === 'unit' && kb === 'unit') return op === '==';
  }
  if (ka === 'unit' && kb === 'unit' && ['<', '>', '<=', '>='].includes(op)) return false;
  // func/builtin.rs: comparisons of two different types (not both numbers) are false, != true
  if (ka !== kb && ['==', '!=', '<', '>', '<=', '>='].includes(op)) return op === '!=';
  return NO_FN;
}

// ------------------------------------------------------------------ Rhai's standard functions on numbers

const GETTERS = new Set(['floor', 'ceiling', 'round', 'int', 'fraction', 'is_nan', 'is_finite', 'is_infinite', 'is_zero', 'is_odd', 'is_even']);
const F1: Record<string, (x: number) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, asin: Math.asin, acos: Math.acos,
  atan: Math.atan, asinh: Math.asinh, acosh: Math.acosh, atanh: Math.atanh, sqrt: Math.sqrt, exp: Math.exp, ln: Math.log, log: Math.log10,
  floor: Math.floor, ceiling: Math.ceil, int: Math.trunc, fraction: x => x - Math.trunc(x), abs: Math.abs,
  // Rust f64::round: half away from zero
  round: x => (x < 0 ? -Math.round(-x) : Math.round(x)),
  to_radians: x => x * (Math.PI / 180), to_degrees: x => x * (180 / Math.PI), to_float: x => x,
};
/** Rust `x as i64` of an f64: toward zero, saturating, NaN 0 */
export function f64ToI64(x: number): bigint {
  if (Number.isNaN(x)) return 0n;
  if (x >= 9223372036854775807) return I64_MAX;
  if (x <= -9223372036854775808) return I64_MIN;
  return BigInt(Math.trunc(x));
}
/** a function of Rhai's packages for these argument types, NO_FN when there is none */
function stdCall(name: string, a: any[]): any {
  const x = a[0], y = a[1];
  if (a.length === 0) { if (name === 'PI') return Math.PI; if (name === 'E') return Math.E; }
  if (a.length === 1) {
    if (typeof x === 'number') {
      const f = F1[name];
      if (f) return f(x);
      switch (name) {
        case 'sign': if (x === 0) return 0n; if (Number.isNaN(x)) arith('Sign of NaN is undefined'); return x > 0 ? 1n : -1n;
        case 'is_nan': return Number.isNaN(x);
        case 'is_finite': return Number.isFinite(x);
        case 'is_infinite': return x === Infinity || x === -Infinity;
        case 'is_zero': return x === 0;
        case 'to_int': if (x > 9223372036854775807 || x < -9223372036854775808) arith(`Integer overflow: to_int(${rustDisplay(x)})`); return f64ToI64(x);
      }
    }
    if (typeof x === 'bigint') {
      switch (name) {
        case 'abs': return x < 0n ? checkedAbs(x) : x;
        case 'sign': return x > 0n ? 1n : x < 0n ? -1n : 0n;
        case 'is_zero': return x === 0n;
        case 'is_odd': return x % 2n !== 0n;
        case 'is_even': return x % 2n === 0n;
        case 'to_int': return x;
        case 'to_float': return Number(x);
        case 'to_hex': return BigInt.asUintN(64, x).toString(16);
        case 'to_octal': return BigInt.asUintN(64, x).toString(8);
        case 'to_binary': return BigInt.asUintN(64, x).toString(2);
      }
    }
    if (name === 'to_string') return toStr(x);
    if (name === 'to_debug') return toDebug(x);
  }
  if (a.length === 3 && name === 'range') {
    const z = a[2];
    if ((typeof x === 'bigint' && typeof y === 'bigint' && typeof z === 'bigint') || (typeof x === 'number' && typeof y === 'number' && typeof z === 'number')) return stepRange(x, y, z);
  }
  if (a.length === 2) {
    if (typeof x === 'number' && typeof y === 'number') {
      switch (name) {
        case 'atan': return Math.atan2(x, y);
        case 'hypot': return Math.hypot(x, y);
        case 'log': return Math.log(x) / Math.log(y);
        case 'max': return x >= y ? x : y;
        case 'min': return x <= y ? x : y;
      }
    }
    if (typeof x === 'bigint' && typeof y === 'bigint') {
      switch (name) {
        case 'max': return x >= y ? x : y;
        case 'min': return x <= y ? x : y;
        case 'range': return { __range: true, a: x, b: y, incl: false };
      }
    }
    if (isNum(x) && isNum(y) && (name === 'max' || name === 'min')) { const p = Number(x), q = Number(y); return name === 'max' ? (p >= q ? p : q) : (p <= q ? p : q); }
  }
  return NO_FN;
}
/** from + step for a StepRange: checked for i64 (null on overflow), plain for f64 (packages/iter_basic.rs) */
function stepAdd(p: any, q: any): any {
  if (typeof p === 'bigint') { const r = p + (q as bigint); return ovf(r) ? null : r; }
  return p + q;
}
/** range(from, to, step) of i64 or f64 (packages/iter_basic.rs StepRange::new): a step that does not move `from` is an
 *  error, a step away from `to` (or from == to) gives an empty range */
function stepRange(from: any, to: any, step: any) {
  let dir = 0;
  const n = stepAdd(from, step);
  if (n !== null) {
    if (n === from) arith("step value cannot be zero\nin call to function 'range'");
    if (from < to && n > from) dir = 1;
    else if (from > to && n < from) dir = -1;
  }
  return { __step: true, from, to, step, dir };
}
function checkedAbs(x: bigint): bigint { if (x === I64_MIN) arith(`Negation overflow: -${x}`); return -x; }
export { rmax as rustMax, rmin as rustMin };

// ------------------------------------------------------------------ printing (to_string, to_debug)

/** the shortest digits of a finite non-zero |x| and the power of ten of the first one */
function digitsOf(x: number): [string, number] {
  const [m, e] = Math.abs(x).toExponential().split('e');
  return [m.replace('.', ''), Number(e)];
}
function plain(d: string, e: number): string {
  if (e < 0) return '0.' + '0'.repeat(-e - 1) + d;
  if (d.length <= e + 1) return d + '0'.repeat(e + 1 - d.length);
  return d.slice(0, e + 1) + '.' + d.slice(e + 1);
}
const lowerExp = (d: string, e: number) => d[0] + (d.length > 1 ? '.' + d.slice(1) : '') + 'e' + e;
/** Rust's Display of an f64: plain decimal, the shortest digits ("-0" for -0.0) */
export function rustDisplay(x: number): string {
  if (Number.isNaN(x)) return 'NaN';
  if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf';
  if (x === 0) return Object.is(x, -0) ? '-0' : '0';
  const [d, e] = digitsOf(x);
  return (x < 0 ? '-' : '') + plain(d, e);
}
const MAX_NATURAL = Math.fround(1e13), MIN_NATURAL = Math.fround(1e-13);
/** types/float.rs FloatWrapper Display (to_string, print of an f64) */
export function floatStr(x: number): string {
  const ax = Math.abs(x);
  if (ax === 0) return '0.0';
  if (ax > MAX_NATURAL || ax < MIN_NATURAL) {
    if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf';
    const [d, e] = digitsOf(x);
    return (x < 0 ? '-' : '') + lowerExp(d, e);
  }
  const s = rustDisplay(x);
  return Number.isInteger(x) ? s + '.0' : s;
}
/** Rust's Debug of an f64 (an f64 inside an array or a map): exponent form below 1e-4 and from 1e16 */
export function floatDebug(x: number): string {
  if (Number.isNaN(x)) return 'NaN';
  if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf';
  if (x === 0) return Object.is(x, -0) ? '-0.0' : '0.0';
  const ax = Math.abs(x), [d, e] = digitsOf(x), sg = x < 0 ? '-' : '';
  if (ax < 1e-4 || ax >= 1e16) return sg + lowerExp(d, e);
  const s = plain(d, e);
  return sg + (s.includes('.') ? s : s + '.0');
}
/** Rust's Debug of a str */
function strDebug(s: string): string {
  let o = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    o += ch === '"' ? '\\"' : ch === '\\' ? '\\\\' : ch === '\n' ? '\\n' : ch === '\r' ? '\\r' : ch === '\t' ? '\\t' : ch === '\0' ? '\\0'
      : c < 0x20 || c === 0x7f ? `\\u{${c.toString(16)}}` : ch;
  }
  return o + '"';
}
const rangeStr = (r: any) => `${r.a}${r.incl ? '..=' : '..'}${r.b}`;
const items = (v: any) => (Array.isArray(v) ? `[${v.map(toDebug).join(', ')}]`
  : `#{${Object.keys(v).sort((p, q) => (p < q ? -1 : p > q ? 1 : 0)).map(k => `${strDebug(k)}: ${toDebug(v[k])}`).join(', ')}}`);
/** Rhai's to_string of a value (print, log, string + value) */
export function toStr(v: any): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return floatStr(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'object') return v.__range ? rangeStr(v) : v.__step ? 'range' : items(v);
  return String(v);
}
/** Rhai's to_debug of a value (the items of an array or a map) */
export function toDebug(v: any): string {
  if (v === undefined || v === null) return '()';
  if (typeof v === 'string') return strDebug(v);
  if (typeof v === 'number') return floatDebug(v);
  return toStr(v);
}

function typeName(v: any): string {
  if (v === undefined || v === null) return '()';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'object') return v.__range || v.__step ? 'range' : 'map';
  if (typeof v === 'bigint') return 'i64';
  if (typeof v === 'number') return 'f64';
  if (typeof v === 'boolean') return 'bool';
  return typeof v === 'string' ? 'string' : typeof v;
}
/** a type in a "Function not found" signature (func/call.rs gen_fn_call_signature) */
const sigType = (v: any) => (typeof v === 'string' ? '&str | ImmutableString | String' : typeName(v));
export const rangeOf = (a: bigint, b: bigint) => ({ __range: true, a, b, incl: false });
