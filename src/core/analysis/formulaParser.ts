/**
 * Safe recursive-descent mathematical expression parser & evaluator for custom curve fitting.
 * Zero eval() / zero new Function() — strictly parses algebraic expressions of `x` and named parameters.
 *
 * Supported syntax:
 * - Operators: +, -, *, /, ^ (right-associative power), unary + / -
 * - Implicit multiplication: 2x, a(x-b), (x+1)(x-1), 2exp(-x)
 * - Functions: exp, ln, log, log10, log2, sqrt, abs, sin, cos, tan, asin, acos, atan, sinh, cosh, tanh
 * - Constants: pi, e
 * - Independent variable: x (case-insensitive `x` or `X`, optional leading `y =`)
 * - Free parameters: any other valid identifier (e.g. a, b, c, tau, beta, x0, T_c) up to 8 parameters
 */

type TokenKind = 'num' | 'ident' | 'op' | 'lparen' | 'rparen' | 'comma' | 'eof';

interface Token {
  kind: TokenKind;
  value: string;
  pos: number;
}

type AstNode =
  | { type: 'num'; value: number }
  | { type: 'var' }
  | { type: 'param'; index: number; name: string }
  | { type: 'unary'; op: '+' | '-'; arg: AstNode }
  | { type: 'binary'; op: '+' | '-' | '*' | '/' | '^'; left: AstNode; right: AstNode }
  | { type: 'call'; fn: MathFnName; arg: AstNode };

type MathFnName =
  | 'exp'
  | 'ln'
  | 'log'
  | 'log10'
  | 'log2'
  | 'sqrt'
  | 'abs'
  | 'sin'
  | 'cos'
  | 'tan'
  | 'asin'
  | 'acos'
  | 'atan'
  | 'sinh'
  | 'cosh'
  | 'tanh';

const MATH_FNS: Record<MathFnName, (v: number) => number> = {
  exp: (v) => Math.exp(Math.max(-500, Math.min(500, v))),
  ln: (v) => (v > 0 ? Math.log(v) : Number.NaN),
  log: (v) => (v > 0 ? Math.log(v) : Number.NaN),
  log10: (v) => (v > 0 ? Math.log10(v) : Number.NaN),
  log2: (v) => (v > 0 ? Math.log2(v) : Number.NaN),
  sqrt: (v) => (v >= 0 ? Math.sqrt(v) : Number.NaN),
  abs: (v) => Math.abs(v),
  sin: (v) => Math.sin(v),
  cos: (v) => Math.cos(v),
  tan: (v) => Math.tan(v),
  asin: (v) => Math.asin(v),
  acos: (v) => Math.acos(v),
  atan: (v) => Math.atan(v),
  sinh: (v) => Math.sinh(v),
  cosh: (v) => Math.cosh(v),
  tanh: (v) => Math.tanh(v),
};

const BUILTIN_CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  PI: Math.PI,
  e: Math.E,
};

export interface CompiledFormula {
  source: string;
  paramNames: string[];
  evaluate: (x: number, params: readonly number[]) => number;
}

function tokenize(raw: string): Token[] {
  // Strip optional leading "y =" or "f(x) ="
  const stripped = raw.trim().replace(/^(?:y|f\s*\(\s*x\s*\))\s*=\s*/i, '');
  if (!stripped) {
    throw new Error('Formula is empty.');
  }

  const tokens: Token[] = [];
  let i = 0;
  const n = stripped.length;

  while (i < n) {
    const ch = stripped[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (/[0-9.]/.test(ch)) {
      const start = i;
      let hasDot = ch === '.';
      i++;
      while (i < n && (/[0-9]/.test(stripped[i]!) || (!hasDot && stripped[i] === '.'))) {
        if (stripped[i] === '.') hasDot = true;
        i++;
      }
      // Scientific notation e.g. 1.5e-3
      if (i < n && (stripped[i] === 'e' || stripped[i] === 'E')) {
        const next = stripped[i + 1];
        const next2 = stripped[i + 2];
        if (
          (next && /[0-9]/.test(next)) ||
          ((next === '+' || next === '-') && next2 && /[0-9]/.test(next2))
        ) {
          i++;
          if (stripped[i] === '+' || stripped[i] === '-') i++;
          while (i < n && /[0-9]/.test(stripped[i]!)) i++;
        }
      }
      const numStr = stripped.slice(start, i);
      if (numStr === '.' || !Number.isFinite(Number(numStr))) {
        throw new Error(`Invalid number "${numStr}" at position ${start + 1}.`);
      }
      tokens.push({ kind: 'num', value: numStr, pos: start });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[A-Za-z0-9_]/.test(stripped[i]!)) i++;
      tokens.push({ kind: 'ident', value: stripped.slice(start, i), pos: start });
      continue;
    }

    if (ch === '*' && stripped[i + 1] === '*') {
      tokens.push({ kind: 'op', value: '^', pos: i });
      i += 2;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
      tokens.push({ kind: 'op', value: ch, pos: i });
      i++;
      continue;
    }

    if (ch === '(') {
      tokens.push({ kind: 'lparen', value: '(', pos: i });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', value: ')', pos: i });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', value: ',', pos: i });
      i++;
      continue;
    }

    throw new Error(`Unexpected character "${ch}" at position ${i + 1}.`);
  }

  // Insert implicit multiplication tokens where mathematically unambiguous:
  // e.g. 2x, 2(x+1), (x+1)(x-1), (x+1)x, 2exp(-x)
  const expanded: Token[] = [];
  for (let k = 0; k < tokens.length; k++) {
    const curr = tokens[k]!;
    expanded.push(curr);
    const next = tokens[k + 1];
    if (!next) continue;

    const currIsVal =
      curr.kind === 'num' ||
      curr.kind === 'rparen' ||
      (curr.kind === 'ident' && !(curr.value.toLowerCase() in MATH_FNS));
    const nextStartsFactor = next.kind === 'ident' || next.kind === 'lparen' || next.kind === 'num';

    if (currIsVal && nextStartsFactor) {
      // Do not insert '*' between a function name and '(' (already excluded above),
      // and do not allow `x 2` -> treat `ident lparen` as implicit mul only when ident is not a fn
      if (!(curr.kind === 'num' && next.kind === 'num')) {
        expanded.push({ kind: 'op', value: '*', pos: next.pos });
      }
    }
  }

  expanded.push({ kind: 'eof', value: '', pos: stripped.length });
  return expanded;
}

function evalAst(node: AstNode, x: number, params: readonly number[]): number {
  switch (node.type) {
    case 'num':
      return node.value;
    case 'var':
      return x;
    case 'param':
      return params[node.index] ?? 0;
    case 'unary': {
      const v = evalAst(node.arg, x, params);
      return node.op === '-' ? -v : v;
    }
    case 'binary': {
      const l = evalAst(node.left, x, params);
      const r = evalAst(node.right, x, params);
      switch (node.op) {
        case '+':
          return l + r;
        case '-':
          return l - r;
        case '*':
          return l * r;
        case '/':
          return Math.abs(r) < 1e-300 ? Number.NaN : l / r;
        case '^':
          if (l < 0 && !Number.isInteger(r)) return Number.NaN;
          return Math.pow(l, r);
      }
    }
    case 'call': {
      const v = evalAst(node.arg, x, params);
      return MATH_FNS[node.fn](v);
    }
  }
}

/**
 * Compile a custom formula string such as `a * exp(-b / x) + c` into a fast, safe AST evaluator.
 */
export function compileCustomFormula(formula: string): CompiledFormula {
  const tokens = tokenize(formula);
  let cursor = 0;
  const paramNames: string[] = [];
  const paramIndexMap = new Map<string, number>();

  const peek = () => tokens[cursor]!;
  const consume = () => tokens[cursor++]!;

  function registerParam(name: string): number {
    const existing = paramIndexMap.get(name);
    if (existing !== undefined) return existing;
    if (paramNames.length >= 8) {
      throw new Error('Custom formulas support up to 8 parameters.');
    }
    const idx = paramNames.length;
    paramNames.push(name);
    paramIndexMap.set(name, idx);
    return idx;
  }

  function parseExpression(): AstNode {
    let left = parseTerm();
    while (peek().kind === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value as '+' | '-';
      const right = parseTerm();
      left = { type: 'binary', op, left, right };
    }
    return left;
  }

  function parseTerm(): AstNode {
    let left = parseUnary();
    while (peek().kind === 'op' && (peek().value === '*' || peek().value === '/')) {
      const op = consume().value as '*' | '/';
      const right = parseUnary();
      left = { type: 'binary', op, left, right };
    }
    return left;
  }

  function parsePower(): AstNode {
    const base = parsePrimary();
    if (peek().kind === 'op' && peek().value === '^') {
      consume();
      const exp = parseUnary(); // Allow signed exponents and right-associative powers.
      return { type: 'binary', op: '^', left: base, right: exp };
    }
    return base;
  }

  function parseUnary(): AstNode {
    if (peek().kind === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value as '+' | '-';
      const arg = parseUnary();
      return { type: 'unary', op, arg };
    }
    return parsePower();
  }

  function parsePrimary(): AstNode {
    const tok = peek();
    if (tok.kind === 'num') {
      consume();
      return { type: 'num', value: Number(tok.value) };
    }

    if (tok.kind === 'lparen') {
      consume();
      const inner = parseExpression();
      if (peek().kind !== 'rparen') {
        throw new Error('Missing closing parenthesis ")".');
      }
      consume();
      return inner;
    }

    if (tok.kind === 'ident') {
      consume();
      const name = tok.value;
      const lower = name.toLowerCase();

      if (lower in MATH_FNS) {
        if (peek().kind !== 'lparen') {
          throw new Error(`Function "${name}" requires parentheses, e.g. ${name}(x).`);
        }
        consume();
        const arg = parseExpression();
        if (peek().kind !== 'rparen') {
          throw new Error(`Missing closing parenthesis after ${name}(...).`);
        }
        consume();
        return { type: 'call', fn: lower as MathFnName, arg };
      }

      if (name === 'x' || name === 'X') {
        return { type: 'var' };
      }

      if (name in BUILTIN_CONSTANTS) {
        return { type: 'num', value: BUILTIN_CONSTANTS[name]! };
      }

      const idx = registerParam(name);
      return { type: 'param', index: idx, name };
    }

    throw new Error(`Unexpected token "${tok.value || 'end of formula'}".`);
  }

  const ast = parseExpression();
  if (peek().kind !== 'eof') {
    throw new Error(`Unexpected trailing token "${peek().value}".`);
  }
  if (paramNames.length === 0) {
    throw new Error('Include at least one free parameter (e.g. a, b, c) alongside x.');
  }

  const cleanSource = formula.trim().replace(/^(?:y|f\s*\(\s*x\s*\))\s*=\s*/i, '');
  return {
    source: cleanSource,
    paramNames,
    evaluate: (x: number, params: readonly number[]) => evalAst(ast, x, params),
  };
}
