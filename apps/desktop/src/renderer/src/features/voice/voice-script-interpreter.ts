/**
 * Isolated, CSP-safe async JavaScript interpreter for voice `run_app_script`.
 *
 * Uses zero `eval` / `Function` so it runs safely under Electron's strict
 * `script-src 'self' 'wasm-unsafe-eval'` CSP and exposes ONLY the `app` API
 * plus safe pure built-ins (never `window`, `document`, or preload globals).
 */

const MAX_STEPS = 5000;
const BLOCKED_PROPS = new Set([
  '__proto__',
  'prototype',
  'constructor',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

type TokenKind = 'num' | 'str' | 'tpl' | 'regex' | 'id' | 'punc' | 'eof';

interface Token {
  kind: TokenKind;
  value: string;
  pos: number;
}

const MULTI_PUNC = [
  '===',
  '!==',
  '...',
  '??',
  '?.',
  '&&',
  '||',
  '<=',
  '>=',
  '==',
  '!=',
  '=>',
  '+=',
  '-=',
  '++',
  '--',
];

const REGEX_PRECEDERS = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '=',
  '!',
  '?',
  '&&',
  '||',
  '??',
  'return',
  'throw',
  'case',
  'typeof',
]);

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = src.length;

  while (i < len) {
    const ch = src[i]!;

    // Whitespace
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Line comment
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < len && src[i] !== '\n') i += 1;
      continue;
    }

    // Block comment
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    // Regex literal when preceded by an operator/keyword/start
    if (ch === '/') {
      const prev = tokens[tokens.length - 1];
      const canRegex =
        !prev ||
        (prev.kind === 'punc' && REGEX_PRECEDERS.has(prev.value)) ||
        (prev.kind === 'id' && REGEX_PRECEDERS.has(prev.value));

      if (canRegex) {
        const start = i;
        i += 1;
        let inClass = false;
        let pattern = '';

        while (i < len) {
          const c = src[i]!;

          if (c === '\\' && i + 1 < len) {
            pattern += c + src[i + 1]!;
            i += 2;
            continue;
          }

          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) {
            i += 1;
            break;
          }

          pattern += c;
          i += 1;
        }

        let flags = '';

        while (i < len && /[a-z]/i.test(src[i]!)) {
          flags += src[i]!;
          i += 1;
        }

        tokens.push({kind: 'regex', value: `${pattern}\0${flags}`, pos: start});
        continue;
      }
    }

    // String literal
    if (ch === "'" || ch === '"') {
      const start = i;
      const quote = ch;
      i += 1;
      let val = '';

      while (i < len && src[i] !== quote) {
        if (src[i] === '\\' && i + 1 < len) {
          const next = src[i + 1]!;
          i += 2;

          if (next === 'n') val += '\n';
          else if (next === 'r') val += '\r';
          else if (next === 't') val += '\t';
          else val += next;
        } else {
          val += src[i]!;
          i += 1;
        }
      }

      if (src[i] !== quote) {
        throw new SyntaxError(`Unterminated string at position ${start}`);
      }

      i += 1;
      tokens.push({kind: 'str', value: val, pos: start});
      continue;
    }

    // Template literal (raw stored; interpolated at eval time)
    if (ch === '`') {
      const start = i;
      i += 1;
      let val = '';
      let depth = 0;

      while (i < len) {
        const c = src[i]!;

        if (c === '\\' && i + 1 < len) {
          val += c + src[i + 1]!;
          i += 2;
          continue;
        }

        if (c === '$' && src[i + 1] === '{') {
          depth += 1;
          val += '${';
          i += 2;
          continue;
        }

        if (c === '}' && depth > 0) {
          depth -= 1;
          val += c;
          i += 1;
          continue;
        }

        if (c === '`' && depth === 0) {
          i += 1;
          break;
        }

        val += c;
        i += 1;
      }

      tokens.push({kind: 'tpl', value: val, pos: start});
      continue;
    }

    // Number
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const start = i;
      let val = '';

      while (i < len && /[0-9._eE+-]/.test(src[i]!)) {
        if (
          (src[i] === '+' || src[i] === '-') &&
          src[i - 1] !== 'e' &&
          src[i - 1] !== 'E'
        ) {
          break;
        }

        val += src[i]!;
        i += 1;
      }

      tokens.push({kind: 'num', value: val.replace(/_/g, ''), pos: start});
      continue;
    }

    // Identifier
    if (/[a-zA-Z_$]/.test(ch)) {
      const start = i;
      let val = '';

      while (i < len && /[a-zA-Z0-9_$]/.test(src[i]!)) {
        val += src[i]!;
        i += 1;
      }

      tokens.push({kind: 'id', value: val, pos: start});
      continue;
    }

    // Multi-char punctuation
    let matched = false;

    for (const op of MULTI_PUNC) {
      if (src.startsWith(op, i)) {
        tokens.push({kind: 'punc', value: op, pos: i});
        i += op.length;
        matched = true;
        break;
      }
    }

    if (matched) continue;

    tokens.push({kind: 'punc', value: ch, pos: i});
    i += 1;
  }

  tokens.push({kind: 'eof', value: '', pos: len});

  return tokens;
}

type Node =
  | {type: 'Program'; body: Node[]}
  | {type: 'Block'; body: Node[]}
  | {type: 'Return'; arg: Node | null}
  | {type: 'Throw'; arg: Node}
  | {type: 'Break'}
  | {type: 'Continue'}
  | {type: 'VarDecl'; pattern: Pattern; init: Node | null}
  | {type: 'If'; test: Node; consequent: Node; alternate: Node | null}
  | {type: 'While'; test: Node; body: Node}
  | {type: 'ForOf'; name: string; iterable: Node; body: Node}
  | {
      type: 'For';
      init: Node | null;
      test: Node | null;
      update: Node | null;
      body: Node;
    }
  | {
      type: 'Try';
      block: Node;
      catchParam: string | null;
      handler: Node | null;
      finalizer: Node | null;
    }
  | {type: 'ExprStmt'; expr: Node}
  | {type: 'Literal'; value: unknown}
  | {type: 'Template'; raw: string}
  | {type: 'Ident'; name: string}
  | {type: 'Array'; elements: Array<{spread: boolean; node: Node}>}
  | {
      type: 'Object';
      props: Array<{
        spread: boolean;
        key?: string;
        computedKey?: Node;
        value: Node;
      }>;
    }
  | {type: 'Arrow'; params: string[]; body: Node; isAsync: boolean}
  | {type: 'Unary'; op: string; arg: Node}
  | {type: 'Update'; op: '++' | '--'; prefix: boolean; arg: Node}
  | {type: 'Await'; arg: Node}
  | {type: 'Binary'; op: string; left: Node; right: Node}
  | {type: 'Logical'; op: '&&' | '||' | '??'; left: Node; right: Node}
  | {type: 'Conditional'; test: Node; consequent: Node; alternate: Node}
  | {type: 'Assign'; op: '=' | '+=' | '-='; left: Node; right: Node}
  | {
      type: 'Member';
      object: Node;
      prop: Node;
      computed: boolean;
      optional: boolean;
    }
  | {
      type: 'Call';
      callee: Node;
      args: Array<{spread: boolean; node: Node}>;
      optional: boolean;
    }
  | {type: 'New'; callee: Node; args: Array<{spread: boolean; node: Node}>};

type Pattern =
  | {kind: 'ident'; name: string}
  | {kind: 'object'; entries: Array<{key: string; alias: string}>}
  | {kind: 'array'; names: string[]};

class Parser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(offset = 0): Token {
    return (
      this.tokens[this.pos + offset] ?? this.tokens[this.tokens.length - 1]!
    );
  }

  private next(): Token {
    const t = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos += 1;

    return t;
  }

  private isPunc(v: string, offset = 0): boolean {
    const t = this.peek(offset);

    return t.kind === 'punc' && t.value === v;
  }

  private isId(v: string, offset = 0): boolean {
    const t = this.peek(offset);

    return t.kind === 'id' && t.value === v;
  }

  private expectPunc(v: string): void {
    const t = this.next();

    if (t.kind !== 'punc' || t.value !== v) {
      throw new SyntaxError(
        `Expected '${v}' at pos ${t.pos}, got '${t.value}'`,
      );
    }
  }

  private consumeSemi(): void {
    if (this.isPunc(';')) this.next();
  }

  parseProgram(): Node {
    const body: Node[] = [];

    while (this.peek().kind !== 'eof') {
      if (this.isPunc(';')) {
        this.next();
        continue;
      }

      body.push(this.parseStatement());
    }

    return {type: 'Program', body};
  }

  private parseStatement(): Node {
    if (this.isPunc('{')) return this.parseBlock();

    if (this.isId('const') || this.isId('let') || this.isId('var')) {
      return this.parseVarDecl();
    }

    if (this.isId('return')) {
      this.next();

      if (this.isPunc(';') || this.isPunc('}') || this.peek().kind === 'eof') {
        this.consumeSemi();

        return {type: 'Return', arg: null};
      }

      const arg = this.parseExpression();
      this.consumeSemi();

      return {type: 'Return', arg};
    }

    if (this.isId('throw')) {
      this.next();
      const arg = this.parseExpression();
      this.consumeSemi();

      return {type: 'Throw', arg};
    }

    if (this.isId('break')) {
      this.next();
      this.consumeSemi();

      return {type: 'Break'};
    }

    if (this.isId('continue')) {
      this.next();
      this.consumeSemi();

      return {type: 'Continue'};
    }

    if (this.isId('if')) return this.parseIf();
    if (this.isId('while')) return this.parseWhile();
    if (this.isId('for')) return this.parseFor();
    if (this.isId('try')) return this.parseTry();

    // Named function declaration -> assign arrow to local var
    if (
      (this.isId('async') && this.isId('function', 1)) ||
      this.isId('function')
    ) {
      const fnExpr = this.parseFunctionDeclOrExpr();

      if (fnExpr.name) {
        return {
          type: 'VarDecl',
          pattern: {kind: 'ident', name: fnExpr.name},
          init: fnExpr.node,
        };
      }

      return {type: 'ExprStmt', expr: fnExpr.node};
    }

    const expr = this.parseExpression();
    this.consumeSemi();

    return {type: 'ExprStmt', expr};
  }

  private parseBlock(): Node {
    this.expectPunc('{');
    const body: Node[] = [];

    while (!this.isPunc('}') && this.peek().kind !== 'eof') {
      if (this.isPunc(';')) {
        this.next();
        continue;
      }

      body.push(this.parseStatement());
    }

    this.expectPunc('}');

    return {type: 'Block', body};
  }

  private parsePattern(): Pattern {
    if (this.isPunc('{')) {
      this.next();
      const entries: Array<{key: string; alias: string}> = [];

      while (!this.isPunc('}') && this.peek().kind !== 'eof') {
        const key = this.next().value;
        let alias = key;

        if (this.isPunc(':')) {
          this.next();
          alias = this.next().value;
        }

        entries.push({key, alias});
        if (this.isPunc(',')) this.next();
      }

      this.expectPunc('}');

      return {kind: 'object', entries};
    }

    if (this.isPunc('[')) {
      this.next();
      const names: string[] = [];

      while (!this.isPunc(']') && this.peek().kind !== 'eof') {
        names.push(this.next().value);
        if (this.isPunc(',')) this.next();
      }

      this.expectPunc(']');

      return {kind: 'array', names};
    }

    return {kind: 'ident', name: this.next().value};
  }

  private parseVarDecl(skipSemi = false): Node {
    this.next(); // const/let/var
    const pattern = this.parsePattern();
    let init: Node | null = null;

    if (this.isPunc('=')) {
      this.next();
      init = this.parseExpression();
    }

    if (!skipSemi) this.consumeSemi();

    return {type: 'VarDecl', pattern, init};
  }

  private parseIf(): Node {
    this.next();
    this.expectPunc('(');
    const test = this.parseExpression();
    this.expectPunc(')');
    const consequent = this.parseStatement();
    let alternate: Node | null = null;

    if (this.isId('else')) {
      this.next();
      alternate = this.parseStatement();
    }

    return {type: 'If', test, consequent, alternate};
  }

  private parseWhile(): Node {
    this.next();
    this.expectPunc('(');
    const test = this.parseExpression();
    this.expectPunc(')');
    const body = this.parseStatement();

    return {type: 'While', test, body};
  }

  private parseFor(): Node {
    this.next();
    this.expectPunc('(');

    // Check for `for (const x of iterable)`
    const saved = this.pos;

    if (this.isId('const') || this.isId('let') || this.isId('var')) {
      this.next();

      if (this.peek().kind === 'id' && this.isId('of', 1)) {
        const name = this.next().value;
        this.next(); // 'of'
        const iterable = this.parseExpression();
        this.expectPunc(')');
        const body = this.parseStatement();

        return {type: 'ForOf', name, iterable, body};
      }
    }

    this.pos = saved;
    let init: Node | null = null;

    if (!this.isPunc(';')) {
      init =
        this.isId('const') || this.isId('let') || this.isId('var')
          ? this.parseVarDecl(true)
          : this.parseExpression();
    }

    this.expectPunc(';');
    const test = this.isPunc(';') ? null : this.parseExpression();
    this.expectPunc(';');
    const update = this.isPunc(')') ? null : this.parseExpression();
    this.expectPunc(')');
    const body = this.parseStatement();

    return {type: 'For', init, test, update, body};
  }

  private parseTry(): Node {
    this.next();
    const block = this.parseBlock();
    let catchParam: string | null = null;
    let handler: Node | null = null;
    let finalizer: Node | null = null;

    if (this.isId('catch')) {
      this.next();

      if (this.isPunc('(')) {
        this.next();
        catchParam = this.next().value;
        this.expectPunc(')');
      }

      handler = this.parseBlock();
    }

    if (this.isId('finally')) {
      this.next();
      finalizer = this.parseBlock();
    }

    return {type: 'Try', block, catchParam, handler, finalizer};
  }

  private parseFunctionDeclOrExpr(): {name: string | null; node: Node} {
    let isAsync = false;

    if (this.isId('async')) {
      isAsync = true;
      this.next();
    }

    this.next(); // 'function'
    let name: string | null = null;

    if (this.peek().kind === 'id') {
      name = this.next().value;
    }

    this.expectPunc('(');
    const params: string[] = [];

    while (!this.isPunc(')') && this.peek().kind !== 'eof') {
      params.push(this.next().value);
      if (this.isPunc(',')) this.next();
    }

    this.expectPunc(')');
    const body = this.parseBlock();

    return {name, node: {type: 'Arrow', params, body, isAsync}};
  }

  parseExpression(): Node {
    return this.parseAssign();
  }

  private parseAssign(): Node {
    const left = this.parseConditional();

    if (this.isPunc('=') || this.isPunc('+=') || this.isPunc('-=')) {
      const op = this.next().value as '=' | '+=' | '-=';
      const right = this.parseAssign();

      return {type: 'Assign', op, left, right};
    }

    return left;
  }

  private parseConditional(): Node {
    const test = this.parseNullish();

    if (this.isPunc('?')) {
      this.next();
      const consequent = this.parseAssign();
      this.expectPunc(':');
      const alternate = this.parseAssign();

      return {type: 'Conditional', test, consequent, alternate};
    }

    return test;
  }

  private parseNullish(): Node {
    let left = this.parseOr();

    while (this.isPunc('??')) {
      this.next();
      left = {type: 'Logical', op: '??', left, right: this.parseOr()};
    }

    return left;
  }

  private parseOr(): Node {
    let left = this.parseAnd();

    while (this.isPunc('||')) {
      this.next();
      left = {type: 'Logical', op: '||', left, right: this.parseAnd()};
    }

    return left;
  }

  private parseAnd(): Node {
    let left = this.parseEquality();

    while (this.isPunc('&&')) {
      this.next();
      left = {type: 'Logical', op: '&&', left, right: this.parseEquality()};
    }

    return left;
  }

  private parseEquality(): Node {
    let left = this.parseRelational();

    while (
      this.isPunc('===') ||
      this.isPunc('!==') ||
      this.isPunc('==') ||
      this.isPunc('!=')
    ) {
      const op = this.next().value;
      left = {type: 'Binary', op, left, right: this.parseRelational()};
    }

    return left;
  }

  private parseRelational(): Node {
    let left = this.parseAdditive();

    while (
      this.isPunc('<') ||
      this.isPunc('<=') ||
      this.isPunc('>') ||
      this.isPunc('>=') ||
      this.isId('in')
    ) {
      const op = this.next().value;
      left = {type: 'Binary', op, left, right: this.parseAdditive()};
    }

    return left;
  }

  private parseAdditive(): Node {
    let left = this.parseMultiplicative();

    while (this.isPunc('+') || this.isPunc('-')) {
      const op = this.next().value;
      left = {type: 'Binary', op, left, right: this.parseMultiplicative()};
    }

    return left;
  }

  private parseMultiplicative(): Node {
    let left = this.parseUnary();

    while (this.isPunc('*') || this.isPunc('/') || this.isPunc('%')) {
      const op = this.next().value;
      left = {type: 'Binary', op, left, right: this.parseUnary()};
    }

    return left;
  }

  private parseUnary(): Node {
    if (this.isId('await')) {
      this.next();

      return {type: 'Await', arg: this.parseUnary()};
    }

    if (
      this.isPunc('!') ||
      this.isPunc('-') ||
      this.isPunc('+') ||
      this.isId('typeof')
    ) {
      const op = this.next().value;

      return {type: 'Unary', op, arg: this.parseUnary()};
    }

    if (this.isPunc('++') || this.isPunc('--')) {
      const op = this.next().value as '++' | '--';

      return {type: 'Update', op, prefix: true, arg: this.parsePostfix()};
    }

    return this.parsePostfix();
  }

  private parsePostfix(): Node {
    let node = this.parseCallMember();

    if (this.isPunc('++') || this.isPunc('--')) {
      const op = this.next().value as '++' | '--';
      node = {type: 'Update', op, prefix: false, arg: node};
    }

    return node;
  }

  private parseCallMember(): Node {
    let node = this.parsePrimary();

    while (true) {
      if (this.isPunc('.') || this.isPunc('?.')) {
        const optional = this.next().value === '?.';

        if (optional && this.isPunc('(')) {
          const args = this.parseArgList();
          node = {type: 'Call', callee: node, args, optional: true};
          continue;
        }

        if (optional && this.isPunc('[')) {
          this.next();
          const prop = this.parseExpression();
          this.expectPunc(']');
          node = {
            type: 'Member',
            object: node,
            prop,
            computed: true,
            optional: true,
          };

          continue;
        }

        const propName = this.next().value;
        node = {
          type: 'Member',
          object: node,
          prop: {type: 'Literal', value: propName},
          computed: false,
          optional,
        };

        continue;
      }

      if (this.isPunc('[')) {
        this.next();
        const prop = this.parseExpression();
        this.expectPunc(']');
        node = {
          type: 'Member',
          object: node,
          prop,
          computed: true,
          optional: false,
        };

        continue;
      }

      if (this.isPunc('(')) {
        const args = this.parseArgList();
        node = {type: 'Call', callee: node, args, optional: false};
        continue;
      }

      break;
    }

    return node;
  }

  private parseArgList(): Array<{spread: boolean; node: Node}> {
    this.expectPunc('(');
    const args: Array<{spread: boolean; node: Node}> = [];

    while (!this.isPunc(')') && this.peek().kind !== 'eof') {
      let spread = false;

      if (this.isPunc('...')) {
        spread = true;
        this.next();
      }

      args.push({spread, node: this.parseAssign()});
      if (this.isPunc(',')) this.next();
    }

    this.expectPunc(')');

    return args;
  }

  private tryParseArrow(): Node | null {
    const saved = this.pos;
    let isAsync = false;

    if (this.isId('async')) {
      isAsync = true;
      this.next();
    }

    // Single param: `x => ...`
    if (this.peek().kind === 'id' && this.isPunc('=>', 1)) {
      const param = this.next().value;
      this.next(); // =>
      const body = this.isPunc('{') ? this.parseBlock() : this.parseAssign();

      return {type: 'Arrow', params: [param], body, isAsync};
    }

    // Parenthesized params: `(a, b) => ...`
    if (this.isPunc('(')) {
      this.next();
      const params: string[] = [];
      let valid = true;

      while (!this.isPunc(')') && this.peek().kind !== 'eof') {
        if (this.peek().kind !== 'id') {
          valid = false;
          break;
        }

        params.push(this.next().value);

        if (this.isPunc(',')) this.next();
        else if (!this.isPunc(')')) {
          valid = false;
          break;
        }
      }

      if (valid && this.isPunc(')') && this.isPunc('=>', 1)) {
        this.next(); // )
        this.next(); // =>
        const body = this.isPunc('{') ? this.parseBlock() : this.parseAssign();

        return {type: 'Arrow', params, body, isAsync};
      }
    }

    this.pos = saved;

    return null;
  }

  private parsePrimary(): Node {
    const arrow = this.tryParseArrow();
    if (arrow) return arrow;

    if (
      (this.isId('async') && this.isId('function', 1)) ||
      this.isId('function')
    ) {
      return this.parseFunctionDeclOrExpr().node;
    }

    if (this.isId('new')) {
      this.next();
      const callee = this.parsePrimary();
      const args = this.isPunc('(') ? this.parseArgList() : [];

      return {type: 'New', callee, args};
    }

    const t = this.peek();

    if (t.kind === 'num') {
      this.next();

      return {type: 'Literal', value: Number(t.value)};
    }

    if (t.kind === 'str') {
      this.next();

      return {type: 'Literal', value: t.value};
    }

    if (t.kind === 'tpl') {
      this.next();

      return {type: 'Template', raw: t.value};
    }

    if (t.kind === 'regex') {
      this.next();
      const [pattern, flags] = t.value.split('\0');

      return {type: 'Literal', value: new RegExp(pattern ?? '', flags ?? '')};
    }

    if (t.kind === 'id') {
      this.next();
      if (t.value === 'true') return {type: 'Literal', value: true};
      if (t.value === 'false') return {type: 'Literal', value: false};
      if (t.value === 'null') return {type: 'Literal', value: null};
      if (t.value === 'undefined') return {type: 'Literal', value: undefined};

      return {type: 'Ident', name: t.value};
    }

    if (this.isPunc('(')) {
      this.next();
      const expr = this.parseExpression();
      this.expectPunc(')');

      return expr;
    }

    if (this.isPunc('[')) {
      this.next();
      const elements: Array<{spread: boolean; node: Node}> = [];

      while (!this.isPunc(']') && this.peek().kind !== 'eof') {
        let spread = false;

        if (this.isPunc('...')) {
          spread = true;
          this.next();
        }

        elements.push({spread, node: this.parseAssign()});
        if (this.isPunc(',')) this.next();
      }

      this.expectPunc(']');

      return {type: 'Array', elements};
    }

    if (this.isPunc('{')) {
      this.next();
      const props: Array<{
        spread: boolean;
        key?: string;
        computedKey?: Node;
        value: Node;
      }> = [];

      while (!this.isPunc('}') && this.peek().kind !== 'eof') {
        if (this.isPunc('...')) {
          this.next();
          props.push({spread: true, value: this.parseAssign()});
        } else if (this.isPunc('[')) {
          this.next();
          const computedKey = this.parseExpression();
          this.expectPunc(']');
          this.expectPunc(':');
          props.push({spread: false, computedKey, value: this.parseAssign()});
        } else {
          const keyTok = this.next();

          if (this.isPunc(':')) {
            this.next();
            props.push({
              spread: false,
              key: keyTok.value,
              value: this.parseAssign(),
            });
          } else {
            props.push({
              spread: false,
              key: keyTok.value,
              value: {type: 'Ident', name: keyTok.value},
            });
          }
        }

        if (this.isPunc(',')) this.next();
      }

      this.expectPunc('}');

      return {type: 'Object', props};
    }

    throw new SyntaxError(`Unexpected token '${t.value}' at pos ${t.pos}`);
  }
}

class ReturnSignal {
  constructor(readonly value: unknown) {}
}
class BreakSignal {}
class ContinueSignal {}

class Env {
  private readonly vars = new Map<string, unknown>();

  constructor(private readonly parent: Env | null = null) {}

  define(name: string, value: unknown): void {
    this.vars.set(name, value);
  }

  get(name: string): unknown {
    if (this.vars.has(name)) return this.vars.get(name);
    if (this.parent) return this.parent.get(name);

    throw new ReferenceError(`${name} is not defined`);
  }

  set(name: string, value: unknown): void {
    if (this.vars.has(name)) {
      this.vars.set(name, value);

      return;
    }

    if (this.parent) {
      this.parent.set(name, value);

      return;
    }

    throw new ReferenceError(`${name} is not defined`);
  }
}

function assertSafeProp(prop: unknown): string | number | symbol {
  const key = String(prop);

  if (BLOCKED_PROPS.has(key)) {
    throw new Error(`Access to '${key}' is not allowed in voice scripts`);
  }

  return typeof prop === 'number' ? prop : key;
}

function createSafeGlobals(app: unknown): Env {
  const root = new Env();
  root.define('app', app);
  root.define('Array', Array);
  root.define('Object', {
    keys: Object.keys,
    values: Object.values,
    entries: Object.entries,
    fromEntries: Object.fromEntries,
    assign: Object.assign,
  });

  root.define('JSON', JSON);
  root.define('Math', Math);
  root.define('String', String);
  root.define('Number', Number);
  root.define('Boolean', Boolean);
  root.define('RegExp', RegExp);
  root.define('Date', Date);
  root.define('Error', Error);
  root.define('Promise', {
    all: Promise.all.bind(Promise),
    allSettled: Promise.allSettled.bind(Promise),
    resolve: Promise.resolve.bind(Promise),
    reject: Promise.reject.bind(Promise),
  });

  root.define('parseInt', Number.parseInt);
  root.define('parseFloat', Number.parseFloat);
  root.define('isNaN', Number.isNaN);
  root.define('isFinite', Number.isFinite);

  return root;
}

class Evaluator {
  private steps = 0;

  private tick(): void {
    this.steps += 1;

    if (this.steps > MAX_STEPS) {
      throw new Error('Voice script exceeded maximum execution steps');
    }
  }

  private async evalTemplate(raw: string, env: Env): Promise<string> {
    let out = '';
    let i = 0;

    while (i < raw.length) {
      if (raw[i] === '\\' && i + 1 < raw.length) {
        const next = raw[i + 1]!;
        i += 2;
        if (next === 'n') out += '\n';
        else if (next === 'r') out += '\r';
        else if (next === 't') out += '\t';
        else out += next;
        continue;
      }

      if (raw[i] === '$' && raw[i + 1] === '{') {
        i += 2;
        let depth = 1;
        let exprSrc = '';

        while (i < raw.length && depth > 0) {
          if (raw[i] === '{') depth += 1;
          else if (raw[i] === '}') {
            depth -= 1;

            if (depth === 0) {
              i += 1;
              break;
            }
          }

          exprSrc += raw[i]!;
          i += 1;
        }

        const parser = new Parser(tokenize(exprSrc));
        const val = await this.evalNode(parser.parseExpression(), env);
        out += val === undefined || val === null ? '' : String(val);
        continue;
      }

      out += raw[i]!;
      i += 1;
    }

    return out;
  }

  async evalNode(node: Node, env: Env): Promise<unknown> {
    this.tick();

    switch (node.type) {
      case 'Program': {
        let last: unknown;

        for (const stmt of node.body) {
          last = await this.evalNode(stmt, env);
        }

        return last;
      }

      case 'Block': {
        const blockEnv = new Env(env);
        let last: unknown;

        for (const stmt of node.body) {
          last = await this.evalNode(stmt, blockEnv);
        }

        return last;
      }

      case 'ExprStmt':
        return this.evalNode(node.expr, env);

      case 'Return':
        throw new ReturnSignal(
          node.arg ? await this.evalNode(node.arg, env) : undefined,
        );

      case 'Throw':
        throw await this.evalNode(node.arg, env);

      case 'Break':
        throw new BreakSignal();

      case 'Continue':
        throw new ContinueSignal();

      case 'VarDecl': {
        const val = node.init ? await this.evalNode(node.init, env) : undefined;
        this.bindPattern(node.pattern, val, env);

        return undefined;
      }

      case 'If': {
        const cond = await this.evalNode(node.test, env);

        if (cond) return this.evalNode(node.consequent, env);
        if (node.alternate) return this.evalNode(node.alternate, env);

        return undefined;
      }

      case 'While': {
        while (await this.evalNode(node.test, env)) {
          try {
            await this.evalNode(node.body, env);
          } catch (sig) {
            if (sig instanceof BreakSignal) break;
            if (sig instanceof ContinueSignal) continue;
            throw sig;
          }
        }

        return undefined;
      }

      case 'ForOf': {
        const iter = await this.evalNode(node.iterable, env);

        if (
          iter == null ||
          typeof (iter as Iterable<unknown>)[Symbol.iterator] !== 'function'
        ) {
          throw new TypeError('Value is not iterable');
        }

        for (const item of iter as Iterable<unknown>) {
          const loopEnv = new Env(env);
          loopEnv.define(node.name, item);

          try {
            await this.evalNode(node.body, loopEnv);
          } catch (sig) {
            if (sig instanceof BreakSignal) break;
            if (sig instanceof ContinueSignal) continue;
            throw sig;
          }
        }

        return undefined;
      }

      case 'For': {
        const loopEnv = new Env(env);
        if (node.init) await this.evalNode(node.init, loopEnv);

        while (!node.test || (await this.evalNode(node.test, loopEnv))) {
          try {
            await this.evalNode(node.body, loopEnv);
          } catch (sig) {
            if (sig instanceof BreakSignal) break;

            if (sig instanceof ContinueSignal) {
              if (node.update) await this.evalNode(node.update, loopEnv);
              continue;
            }

            throw sig;
          }

          if (node.update) await this.evalNode(node.update, loopEnv);
        }

        return undefined;
      }

      case 'Try': {
        try {
          return await this.evalNode(node.block, env);
        } catch (err) {
          if (
            err instanceof ReturnSignal ||
            err instanceof BreakSignal ||
            err instanceof ContinueSignal
          ) {
            throw err;
          }

          if (!node.handler) throw err;
          const catchEnv = new Env(env);
          if (node.catchParam) catchEnv.define(node.catchParam, err);

          return await this.evalNode(node.handler, catchEnv);
        } finally {
          if (node.finalizer) await this.evalNode(node.finalizer, env);
        }
      }

      case 'Literal':
        return node.value;

      case 'Template':
        return this.evalTemplate(node.raw, env);

      case 'Ident':
        return env.get(node.name);

      case 'Array': {
        const arr: unknown[] = [];

        for (const el of node.elements) {
          const val = await this.evalNode(el.node, env);

          if (el.spread) {
            arr.push(...(val as Iterable<unknown>));
          } else {
            arr.push(val);
          }
        }

        return arr;
      }

      case 'Object': {
        const obj: Record<string, unknown> = {};

        for (const p of node.props) {
          const val = await this.evalNode(p.value, env);

          if (p.spread) {
            if (val && typeof val === 'object') {
              for (const [k, v] of Object.entries(
                val as Record<string, unknown>,
              )) {
                if (!BLOCKED_PROPS.has(k)) obj[k] = v;
              }
            }
          } else {
            const key = p.computedKey
              ? String(assertSafeProp(await this.evalNode(p.computedKey, env)))
              : String(assertSafeProp(p.key));

            obj[key] = val;
          }
        }

        return obj;
      }

      case 'Arrow': {
        if (node.isAsync) {
          return async (...callArgs: unknown[]) => {
            const fnEnv = new Env(env);
            node.params.forEach((p, idx) => fnEnv.define(p, callArgs[idx]));

            try {
              const res = await this.evalNode(node.body, fnEnv);

              return node.body.type === 'Block' ? undefined : res;
            } catch (sig) {
              if (sig instanceof ReturnSignal) return sig.value;
              throw sig;
            }
          };
        }

        // Sync arrow for array callbacks like `.filter(t => t.failed)`
        return (...callArgs: unknown[]) => {
          const fnEnv = new Env(env);
          node.params.forEach((p, idx) => fnEnv.define(p, callArgs[idx]));

          try {
            const res = this.evalSync(node.body, fnEnv);

            return node.body.type === 'Block' ? undefined : res;
          } catch (sig) {
            if (sig instanceof ReturnSignal) return sig.value;
            throw sig;
          }
        };
      }

      case 'Await':
        return await this.evalNode(node.arg, env);

      case 'Unary': {
        if (node.op === 'typeof' && node.arg.type === 'Ident') {
          try {
            return typeof env.get(node.arg.name);
          } catch {
            return 'undefined';
          }
        }

        const val = await this.evalNode(node.arg, env);
        if (node.op === '!') return !val;
        if (node.op === '-') return -Number(val);
        if (node.op === '+') return +Number(val);
        if (node.op === 'typeof') return typeof val;

        return undefined;
      }

      case 'Update': {
        if (node.arg.type !== 'Ident') {
          throw new SyntaxError('Unsupported update target');
        }

        const prev = Number(env.get(node.arg.name));
        const next = node.op === '++' ? prev + 1 : prev - 1;
        env.set(node.arg.name, next);

        return node.prefix ? next : prev;
      }

      case 'Logical': {
        const left = await this.evalNode(node.left, env);
        if (node.op === '&&')
          return left ? this.evalNode(node.right, env) : left;
        if (node.op === '||')
          return left ? left : this.evalNode(node.right, env);

        return left ?? this.evalNode(node.right, env);
      }

      case 'Conditional': {
        const test = await this.evalNode(node.test, env);

        return test
          ? this.evalNode(node.consequent, env)
          : this.evalNode(node.alternate, env);
      }

      case 'Binary': {
        const l = await this.evalNode(node.left, env);
        const r = await this.evalNode(node.right, env);

        return applyBinary(node.op, l, r);
      }

      case 'Assign': {
        const rhs = await this.evalNode(node.right, env);

        if (node.left.type === 'Ident') {
          const next =
            node.op === '='
              ? rhs
              : applyBinary(node.op[0]!, env.get(node.left.name), rhs);

          env.set(node.left.name, next);

          return next;
        }

        if (node.left.type === 'Member') {
          const obj = (await this.evalNode(node.left.object, env)) as Record<
            string | number,
            unknown
          >;

          const key = assertSafeProp(
            await this.evalNode(node.left.prop, env),
          ) as string | number;

          const next =
            node.op === '=' ? rhs : applyBinary(node.op[0]!, obj[key], rhs);

          obj[key] = next;

          return next;
        }

        throw new SyntaxError('Unsupported assignment target');
      }

      case 'Member': {
        const obj = await this.evalNode(node.object, env);

        if (obj == null) {
          if (node.optional) return undefined;
          throw new TypeError('Cannot read properties of null or undefined');
        }

        const key = assertSafeProp(await this.evalNode(node.prop, env));

        return (obj as Record<string | number | symbol, unknown>)[key];
      }

      case 'Call': {
        let thisArg: unknown;
        let fn: unknown;

        if (node.callee.type === 'Member') {
          thisArg = await this.evalNode(node.callee.object, env);

          if (thisArg == null) {
            if (node.callee.optional || node.optional) return undefined;
            throw new TypeError('Cannot call method on null or undefined');
          }

          const key = assertSafeProp(
            await this.evalNode(node.callee.prop, env),
          );

          fn = (thisArg as Record<string | number | symbol, unknown>)[key];
        } else {
          fn = await this.evalNode(node.callee, env);
        }

        if (fn == null && node.optional) return undefined;

        if (typeof fn !== 'function') {
          throw new TypeError('Target is not a function');
        }

        const args: unknown[] = [];

        for (const a of node.args) {
          const v = await this.evalNode(a.node, env);

          if (a.spread) args.push(...(v as Iterable<unknown>));
          else args.push(v);
        }

        return await (fn as (...a: unknown[]) => unknown).apply(thisArg, args);
      }

      case 'New': {
        const Ctor = await this.evalNode(node.callee, env);

        if (Ctor !== RegExp && Ctor !== Date && Ctor !== Error) {
          throw new Error('Constructor is not allowed in voice scripts');
        }

        const args: unknown[] = [];

        for (const a of node.args) {
          args.push(await this.evalNode(a.node, env));
        }

        return new (Ctor as new (...a: unknown[]) => unknown)(...args);
      }
    }
  }

  private evalSync(node: Node, env: Env): unknown {
    this.tick();

    switch (node.type) {
      case 'Literal':
        return node.value;
      case 'Ident':
        return env.get(node.name);

      case 'Unary': {
        const v = this.evalSync(node.arg, env);
        if (node.op === '!') return !v;
        if (node.op === '-') return -Number(v);
        if (node.op === '+') return +Number(v);
        if (node.op === 'typeof') return typeof v;

        return undefined;
      }

      case 'Logical': {
        const l = this.evalSync(node.left, env);
        if (node.op === '&&') return l ? this.evalSync(node.right, env) : l;
        if (node.op === '||') return l ? l : this.evalSync(node.right, env);

        return l ?? this.evalSync(node.right, env);
      }

      case 'Conditional':
        return this.evalSync(node.test, env)
          ? this.evalSync(node.consequent, env)
          : this.evalSync(node.alternate, env);
      case 'Binary':
        return applyBinary(
          node.op,
          this.evalSync(node.left, env),
          this.evalSync(node.right, env),
        );

      case 'Member': {
        const obj = this.evalSync(node.object, env);

        if (obj == null) {
          if (node.optional) return undefined;
          throw new TypeError('Cannot read properties of null or undefined');
        }

        const key = assertSafeProp(this.evalSync(node.prop, env));

        return (obj as Record<string | number | symbol, unknown>)[key];
      }

      case 'Call': {
        let thisArg: unknown;
        let fn: unknown;

        if (node.callee.type === 'Member') {
          thisArg = this.evalSync(node.callee.object, env);

          if (thisArg == null) {
            if (node.callee.optional || node.optional) return undefined;
            throw new TypeError('Cannot call method on null or undefined');
          }

          const key = assertSafeProp(this.evalSync(node.callee.prop, env));
          fn = (thisArg as Record<string | number | symbol, unknown>)[key];
        } else {
          fn = this.evalSync(node.callee, env);
        }

        if (fn == null && node.optional) return undefined;
        if (typeof fn !== 'function')
          throw new TypeError('Target is not a function');

        const args = node.args.map(a => this.evalSync(a.node, env));

        return (fn as (...a: unknown[]) => unknown).apply(thisArg, args);
      }

      case 'Object': {
        const obj: Record<string, unknown> = {};

        for (const p of node.props) {
          const val = this.evalSync(p.value, env);

          if (p.spread && val && typeof val === 'object') {
            for (const [k, v] of Object.entries(
              val as Record<string, unknown>,
            )) {
              if (!BLOCKED_PROPS.has(k)) obj[k] = v;
            }
          } else if (!p.spread) {
            const key = p.computedKey
              ? String(assertSafeProp(this.evalSync(p.computedKey, env)))
              : String(assertSafeProp(p.key));

            obj[key] = val;
          }
        }

        return obj;
      }

      case 'Array':
        return node.elements.map(e => this.evalSync(e.node, env));

      case 'Block': {
        const blockEnv = new Env(env);

        for (const stmt of node.body) {
          this.evalSync(stmt, blockEnv);
        }

        return undefined;
      }

      case 'Return':
        throw new ReturnSignal(
          node.arg ? this.evalSync(node.arg, env) : undefined,
        );
      case 'Throw':
        throw this.evalSync(node.arg, env);
      case 'Break':
        throw new BreakSignal();
      case 'Continue':
        throw new ContinueSignal();

      case 'VarDecl': {
        const v = node.init ? this.evalSync(node.init, env) : undefined;
        this.bindPattern(node.pattern, v, env);

        return undefined;
      }

      case 'ExprStmt':
        return this.evalSync(node.expr, env);

      case 'If': {
        const cond = this.evalSync(node.test, env);

        if (cond) return this.evalSync(node.consequent, env);
        if (node.alternate) return this.evalSync(node.alternate, env);

        return undefined;
      }

      case 'Assign': {
        const rhs = this.evalSync(node.right, env);

        if (node.left.type === 'Ident') {
          const next =
            node.op === '='
              ? rhs
              : applyBinary(node.op[0]!, env.get(node.left.name), rhs);

          env.set(node.left.name, next);

          return next;
        }

        if (node.left.type === 'Member') {
          const obj = this.evalSync(node.left.object, env) as Record<
            string | number,
            unknown
          >;

          const key = assertSafeProp(this.evalSync(node.left.prop, env)) as
            | string
            | number;

          const next =
            node.op === '=' ? rhs : applyBinary(node.op[0]!, obj[key], rhs);

          obj[key] = next;

          return next;
        }

        throw new SyntaxError('Unsupported assignment target');
      }

      case 'Update': {
        if (node.arg.type !== 'Ident') {
          throw new SyntaxError('Unsupported update target');
        }

        const prev = Number(env.get(node.arg.name));
        const next = node.op === '++' ? prev + 1 : prev - 1;
        env.set(node.arg.name, next);

        return node.prefix ? next : prev;
      }

      default:
        throw new Error(
          `Unsupported expression '${node.type}' inside sync callback`,
        );
    }
  }

  private bindPattern(pattern: Pattern, value: unknown, env: Env): void {
    if (pattern.kind === 'ident') {
      env.define(pattern.name, value);

      return;
    }

    if (pattern.kind === 'object') {
      const obj = (value ?? {}) as Record<string, unknown>;

      for (const entry of pattern.entries) {
        const key = String(assertSafeProp(entry.key));
        env.define(entry.alias, obj[key]);
      }

      return;
    }

    const arr = Array.isArray(value) ? value : [];

    pattern.names.forEach((name, idx) => {
      env.define(name, arr[idx]);
    });
  }
}

function applyBinary(op: string, l: unknown, r: unknown): unknown {
  switch (op) {
    case '+':
      return typeof l === 'string' || typeof r === 'string'
        ? String(l) + String(r)
        : Number(l) + Number(r);
    case '-':
      return Number(l) - Number(r);
    case '*':
      return Number(l) * Number(r);
    case '/':
      return Number(l) / Number(r);
    case '%':
      return Number(l) % Number(r);
    case '===':
      return l === r;
    case '!==':
      return l !== r;
    case '==':
      // eslint-disable-next-line eqeqeq
      return l == r;
    case '!=':
      // eslint-disable-next-line eqeqeq
      return l != r;
    case '<':
      return (l as number) < (r as number);
    case '<=':
      return (l as number) <= (r as number);
    case '>':
      return (l as number) > (r as number);
    case '>=':
      return (l as number) >= (r as number);
    case 'in':
      return Boolean(r && typeof r === 'object' && String(l) in (r as object));
    default:
      throw new Error(`Unsupported operator '${op}'`);
  }
}

/**
 * Evaluates a voice app script in an isolated, zero-eval sandbox exposing only `app`.
 * Automatically invokes top-level arrow/function wrappers like `async () => { ... }`.
 */
export async function evalIsolatedVoiceScript(
  code: string,
  app: unknown,
): Promise<unknown> {
  const parser = new Parser(tokenize(code));
  const ast = parser.parseProgram();
  const evaluator = new Evaluator();
  const env = createSafeGlobals(app);

  try {
    const output = await evaluator.evalNode(ast, env);

    if (typeof output === 'function') {
      return await (output as (a: unknown) => unknown)(app);
    }

    return output;
  } catch (sig) {
    if (sig instanceof ReturnSignal) return sig.value;
    throw sig;
  }
}
