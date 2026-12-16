/**
 * The Level 3 text view of a link (rework-plan.md §6, "Formula").
 *
 * One expression tree, three views: the chain of cards (§6 Level 2, chain.ts), the
 * saved JSON, and this text. So the printer and the parser must be exact inverses:
 * `parseFormula(printFormula(e))` deep-equals `e` for everything the printer writes,
 * and printing that again gives the same text.
 *
 *   printFormula(expr, names)   readable text, minimal parentheses
 *   parseFormula(text, names)   hand-written lexer + precedence parser, no dependency
 *   checkFormula(expr, …)       type, arity and setting checks, §5.3 plain language
 *   completions(text, cursor, …)  what may be typed here, for the autocomplete popup
 *
 * The language (§5.1) is small on purpose: no loops, no user JavaScript, and nothing
 * that can reach outside the expression tree.
 *
 * Grammar, lowest precedence first:
 *
 *   formula    ::= expr
 *   expr       ::= or
 *   or         ::= and  { "or"  and }
 *   and        ::= cmp  { "and" cmp }
 *   cmp        ::= sum  { ("<" | ">") sum }
 *   sum        ::= prod { ("+" | "-") prod }
 *   prod       ::= unary { ("*" | "/") unary }
 *   unary      ::= "-" unary | postfix
 *   postfix    ::= primary
 *   primary    ::= number | colour | "if" expr "then" expr "else" expr
 *                | "off" "(" expr ")" | "(" expr ")"
 *                | name [ ":" "off" ] "(" [ args ] ")"
 *                | name
 *   args       ::= arg { "," arg }
 *   arg        ::= expr | key ":" value
 *   value      ::= number | colour | "true" | "false" | string
 *                | "knob" "." name | "[" [ value { "," value } ] "]"
 *                | colour number | word
 *   name       ::= identifier | string
 *   key        ::= identifier
 *   number     ::= digit { digit } [ "." digit { digit } ] [ ("e"|"E") ["+"|"-"] digit { digit } ]
 *   colour     ::= "#" 6hex | "#" 8hex
 *   identifier ::= (letter | "_") { letter | digit | "_" }
 *   word       ::= (letter | digit | "_" | "-") { letter | digit | "_" | "-" }
 */

import type { ChannelId, Color, DerivedChannel, Expr, FunctionId, Knob } from '../document/types';
import { ALL_CHANNEL_IDS, ALL_FUNCTION_IDS } from '../document/types';
import { GRADIENT_MAX, PALETTE_MAX, PALETTE_MIN } from './colorLists';
import { DITHER_ALGORITHMS } from '../dither/ditherAlgorithms';

/* -------------------------------------------------------------------------- */
/* Public types                                                               */
/* -------------------------------------------------------------------------- */

/** What the printer needs to turn an id into the name a user types. */
export interface NameContext {
  derived: DerivedChannel[];
  knobs: Knob[];
}

export interface FormulaError {
  message: string;
  /** Offsets into the formula text. 0–0 when the expression came without text. */
  start: number;
  end: number;
  suggestion?: string;
}

export type FormulaType = 'number' | 'color' | 'bool';

export interface Completion {
  label: string;
  insert: string;
  detail: string;
  kind: 'channel' | 'derived' | 'knob' | 'function' | 'param' | 'value';
}

/* -------------------------------------------------------------------------- */
/* Words                                                                      */
/* -------------------------------------------------------------------------- */

const KEYWORDS = new Set(['if', 'then', 'else', 'off', 'and', 'or', 'true', 'false', 'not']);

const CHANNEL_IDS = new Set<string>(ALL_CHANNEL_IDS);

const FUNCTION_IDS = new Set<string>(ALL_FUNCTION_IDS);

/** The plain names of §5.1, for the messages of §5.3. */
const FUNCTION_LABELS: Record<FunctionId, string> = {
  invert: 'Invert',
  map: 'Remap range',
  curve: 'Curve',
  steps: 'Steps',
  dither: 'Dither',
  smooth: 'Smooth with neighbours',
  contrast: 'Contrast',
  gamma: 'Gamma',
  mix: 'Blend between',
  min: 'Weaker of',
  max: 'Stronger of',
  avg: 'Average of',
  clamp: 'Clamp',
  abs: 'Absolute',
  pow: 'Power',
  sin: 'Sine',
  cos: 'Cosine',
  random: 'Randomness',
  noise: 'Noise',
  gradient: 'Gradient',
  palette: 'Palette',
  rgb: 'Colour from red, green, blue',
  hsl: 'Colour from hue, saturation, lightness',
  brightnessOf: 'Brightness of',
  hueOf: 'Hue of',
  saturationOf: 'Saturation of',
};

function fnLabel(fn: FunctionId): string {
  return FUNCTION_LABELS[fn] ?? fn;
}

const ALGORITHM_IDS: string[] = DITHER_ALGORITHMS.map((algorithm) => algorithm.id);

/* -------------------------------------------------------------------------- */
/* Printing                                                                   */
/* -------------------------------------------------------------------------- */

/** Binding power of each operator, lowest first (§6: or < and < < > < + - < * /). */
const PRECEDENCE: Record<string, number> = {
  or: 1,
  and: 2,
  '<': 3,
  '>': 3,
  '+': 4,
  '-': 4,
  '*': 5,
  '/': 5,
};

const IF_PREC = 0;

/**
 * A number as short text: at most four decimals, no trailing zeros.
 *
 * Four decimals is well under one cell of any grid, and short numbers keep a
 * formula readable. Very large and very small magnitudes keep their exponent form
 * rather than collapsing to zero.
 */
function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Object.is(value, -0)) return '0';
  const rounded = Math.round(value * 10000) / 10000;
  // A value too small to survive four decimals keeps its own text rather than
  // printing as a zero, and so does a very large one: `1e-7` stays readable and
  // still reads back as the same number.
  if (rounded === 0) return String(value);
  const magnitude = Math.abs(rounded);
  if (magnitude < 0.0001 || magnitude >= 1e7) return String(value);
  return String(rounded);
}

function hexByte(value: number): string {
  const clamped = value <= 0 ? 0 : value >= 1 ? 1 : value;
  const byte = Math.round(clamped * 255);
  return byte.toString(16).padStart(2, '0');
}

/** `#rrggbb`, or `#rrggbbaa` when the colour is not fully opaque. */
function colorToHex(color: Color): string {
  const alpha = Number.isFinite(color.a) ? Math.round(Math.max(0, Math.min(1, color.a)) * 255) : 255;
  const base = `#${hexByte(color.r)}${hexByte(color.g)}${hexByte(color.b)}`;
  return alpha >= 255 ? base : `${base}${hexByte(color.a)}`;
}

function isPlainWord(text: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(text);
}

function quote(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** A name as a formula token: bare when that is unambiguous, quoted otherwise. */
function nameToken(name: string): string {
  if (!isPlainWord(name)) return quote(name);
  if (KEYWORDS.has(name) || CHANNEL_IDS.has(name) || FUNCTION_IDS.has(name)) return quote(name);
  return name;
}

function derivedToken(id: string, names: NameContext): string {
  const found = names.derived.find((channel) => channel.id === id);
  return nameToken(found ? found.name : id);
}

function knobToken(id: string, names: NameContext): string {
  const found = names.knobs.find((knob) => knob.id === id);
  return nameToken(found ? found.name : id);
}

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** A setting value: a number, a flag, a name, a knob, a list, or a gradient stop. */
function printParamValue(value: unknown, names: NameContext): string {
  if (isNumber(value)) return formatNumber(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') {
    return /^[A-Za-z][A-Za-z0-9_-]*$/.test(value) ? value : quote(value);
  }
  if (Array.isArray(value)) {
    const tight = value.length === 2 && value.every(isNumber);
    return `[${value.map((item) => printParamValue(item, names)).join(tight ? ',' : ', ')}]`;
  }
  if (isObj(value)) {
    if (value.op === 'knob' && typeof value.id === 'string') {
      return `knob.${knobToken(value.id, names)}`;
    }
    if (isNumber(value.pos) && isObj(value.color)) {
      return `${colorToHex(value.color as unknown as Color)} ${formatNumber(value.pos)}`;
    }
    // A colour on its own, as in a palette's list: `#rrggbb`.
    if (isNumber(value.r) && isNumber(value.g) && isNumber(value.b)) {
      return colorToHex(value as unknown as Color);
    }
    const entries = Object.keys(value).map(
      (key) => `${key}: ${printParamValue(value[key], names)}`,
    );
    return `{${entries.join(', ')}}`;
  }
  return 'null';
}

function printArgs(
  args: Expr[],
  params: Record<string, unknown> | undefined,
  names: NameContext,
): string {
  const parts: string[] = args.map((arg) => printNode(arg, names, 0));
  for (const key of Object.keys(params ?? {})) {
    if (!isPlainWord(key)) continue;
    parts.push(`${key}: ${printParamValue((params as Record<string, unknown>)[key], names)}`);
  }
  return parts.join(', ');
}

function printNode(expr: Expr, names: NameContext, parentPrecedence: number): string {
  switch (expr.op) {
    case 'num':
      return formatNumber(expr.value);
    case 'color':
      return colorToHex(expr.value);
    case 'channel':
      return expr.id;
    case 'derived':
      return derivedToken(expr.id, names);
    case 'knob':
      return `knob.${knobToken(expr.id, names)}`;

    case 'if': {
      const cond = printNode(expr.cond, names, 1);
      const then = printNode(expr.then, names, 1);
      const otherwise = printNode(expr.else, names, IF_PREC);
      const text = `if ${cond} then ${then} else ${otherwise}`;
      return parentPrecedence > IF_PREC ? `(${text})` : text;
    }

    case 'binary': {
      const precedence = PRECEDENCE[expr.operator] ?? 4;
      const left = printNode(expr.a, names, precedence);
      const right = printNode(expr.b, names, precedence + 1);
      const text = `${left} ${expr.operator} ${right}`;
      if (expr.disabled === true) return `off(${text})`;
      return precedence < parentPrecedence ? `(${text})` : text;
    }

    case 'call': {
      const inner = printArgs(expr.args, expr.params, names);
      const head = expr.disabled === true ? `${expr.fn}:off` : expr.fn;
      return `${head}(${inner})`;
    }
  }
}

/**
 * The formula text of an expression (§6 Level 3).
 *
 * Channels print as their id (`brightness`), derived channels by the name the user
 * gave them, knobs as `knob.<name>`, colours as `#rrggbb`. A call keeps its settings
 * as named arguments after the values — `steps(x, n: 4)` — and a step that is turned
 * off keeps its settings too: `steps:off(x, n: 4)`, `off(a * b)`.
 */
export function printFormula(expr: Expr, names: NameContext): string {
  return printNode(expr, names, 0);
}

/* -------------------------------------------------------------------------- */
/* Parser                                                                     */
/* -------------------------------------------------------------------------- */

type TokenType = 'num' | 'color' | 'ident' | 'string' | 'punct' | 'eof';

interface Token {
  type: TokenType;
  text: string;
  start: number;
  end: number;
  value?: number | Color;
}

class ParseError extends Error {
  constructor(
    message: string,
    readonly start: number,
    readonly end: number,
    readonly suggestion?: string,
  ) {
    super(message);
    this.name = 'ParseError';
  }
}

const NUMBER_RE = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/;
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*/;
const WORD_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const COLOR_RE = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const PUNCTUATION = '(),:.+-*/<>[]';

function hexFromColor(text: string): Color {
  const digits = text.slice(1);
  const byte = (index: number): number => parseInt(digits.slice(index * 2, index * 2 + 2), 16) / 255;
  return {
    r: byte(0),
    g: byte(1),
    b: byte(2),
    a: digits.length === 8 ? byte(3) : 1,
  };
}

/** Turn formula text into tokens, remembering where each one sits. */
function lex(text: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < text.length) {
    const ch = text[index];

    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      index += 1;
      continue;
    }

    if (ch === '#') {
      const rest = text.slice(index);
      const match = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?/.exec(rest);
      if (!match || !COLOR_RE.test(match[0])) {
        throw new ParseError('A colour is written like #ff8800, with six hex digits.', index, index + 1);
      }
      tokens.push({ type: 'color', text: match[0], start: index, end: index + match[0].length, value: hexFromColor(match[0]) });
      index += match[0].length;
      continue;
    }

    if (ch >= '0' && ch <= '9') {
      const match = NUMBER_RE.exec(text.slice(index));
      if (!match) throw new ParseError('This number is not complete.', index, index + 1);
      const value = Number(match[0]);
      if (!Number.isFinite(value)) throw new ParseError('This number is too large.', index, index + match[0].length);
      tokens.push({ type: 'num', text: match[0], start: index, end: index + match[0].length, value });
      index += match[0].length;
      continue;
    }

    if (ch === '.' && /[0-9]/.test(text[index + 1] ?? '')) {
      const match = NUMBER_RE.exec(text.slice(index));
      const text2 = match ? match[0] : '';
      tokens.push({ type: 'num', text: text2, start: index, end: index + text2.length, value: Number(text2) });
      index += text2.length;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const match = IDENT_RE.exec(text.slice(index));
      const word = match ? match[0] : ch;
      tokens.push({ type: 'ident', text: word, start: index, end: index + word.length });
      index += word.length;
      continue;
    }

    if (ch === '"') {
      let cursor = index + 1;
      let value = '';
      let closed = false;
      while (cursor < text.length) {
        const current = text[cursor];
        if (current === '\\' && cursor + 1 < text.length) {
          value += text[cursor + 1];
          cursor += 2;
          continue;
        }
        if (current === '"') {
          closed = true;
          cursor += 1;
          break;
        }
        value += current;
        cursor += 1;
      }
      if (!closed) throw new ParseError('A name in quotes is missing its closing quote.', index, text.length);
      tokens.push({ type: 'string', text: value, start: index, end: cursor });
      index = cursor;
      continue;
    }

    if (PUNCTUATION.includes(ch)) {
      tokens.push({ type: 'punct', text: ch, start: index, end: index + 1 });
      index += 1;
      continue;
    }

    throw new ParseError(`There is no *${ch}* in a formula.`, index, index + 1);
  }

  tokens.push({ type: 'eof', text: '', start: text.length, end: text.length });
  return tokens;
}

/* -------------------------------------------------------------------------- */
/* Suggestions                                                                */
/* -------------------------------------------------------------------------- */

/** Levenshtein distance, the usual dynamic-programming form. */
function distance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let previous: number[] = [];
  for (let j = 0; j <= b.length; j += 1) previous.push(j);
  for (let i = 1; i <= a.length; i += 1) {
    const current: number[] = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      const removal = (previous[j] ?? 0) + 1;
      const insertion = (current[j - 1] ?? 0) + 1;
      current.push(Math.min(substitution, removal, insertion));
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/** The closest candidate, when one is close enough to be worth naming. */
function suggest(word: string, candidates: string[]): string | undefined {
  const lower = word.toLowerCase();
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const d = distance(lower, candidate.toLowerCase());
    if (d < bestDistance) {
      bestDistance = d;
      best = candidate;
    }
  }
  const limit = Math.max(1, Math.ceil(word.length / 3));
  return best !== undefined && bestDistance <= limit ? best : undefined;
}

/* -------------------------------------------------------------------------- */
/* Setting values                                                             */
/* -------------------------------------------------------------------------- */

function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (ch === '[' || ch === '(' || ch === '{') depth += 1;
    else if (ch === ']' || ch === ')' || ch === '}') depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim());
}

function unquote(text: string): string {
  return text
    .slice(1, -1)
    .replace(/\\(.)/g, (_, ch: string) => ch);
}

/**
 * A setting value as written after `key:`: a number, a flag, a name, a knob, a list
 * of those, or a gradient stop (`#ffffff 1`).
 */
function parseValueText(raw: string, names: NameContext): unknown {
  const text = raw.trim();
  if (text === '') throw new Error('A setting needs a value.');

  if (text.startsWith('[') && text.endsWith(']')) {
    const inner = text.slice(1, -1).trim();
    if (inner === '') return [];
    return splitTopLevel(inner).map((part) => parseValueText(part, names));
  }

  if (text === 'true') return true;
  if (text === 'false') return false;

  if (text.startsWith('"') && text.endsWith('"')) return unquote(text);

  if (COLOR_RE.test(text)) return hexFromColor(text);

  const stop = /^(#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?)\s+(-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)$/.exec(text);
  if (stop && stop[1] !== undefined && stop[2] !== undefined) {
    return { pos: Number(stop[2]), color: hexFromColor(stop[1]) };
  }

  if (/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return Number(text);

  if (text.startsWith('knob.')) {
    const name = text.slice('knob.'.length).replace(/^"|"$/g, '');
    const knob = names.knobs.find((entry) => entry.name === name || entry.id === name);
    if (knob) return { op: 'knob', id: knob.id };
    throw new Error(`There is no knob called *${name}*.`);
  }

  if (WORD_RE.test(text)) return text;

  throw new Error('This setting is not finished.');
}

/* -------------------------------------------------------------------------- */
/* Parser                                                                     */
/* -------------------------------------------------------------------------- */

class Parser {
  private index = 0;

  constructor(
    private readonly text: string,
    private readonly tokens: Token[],
    private readonly names: NameContext,
  ) {}

  /* ---------------------------------------------------------------------- */

  parse(): Expr {
    const expr = this.parseExpr(1);
    const token = this.peek();
    if (token.type !== 'eof') {
      throw new ParseError(
        `After the end of the formula there is *${token.text}*.`,
        token.start,
        token.end,
      );
    }
    return expr;
  }

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.index + offset, this.tokens.length - 1)] ?? {
      type: 'eof',
      text: '',
      start: this.text.length,
      end: this.text.length,
    };
  }

  private next(): Token {
    const token = this.peek();
    if (token.type !== 'eof') this.index += 1;
    return token;
  }

  private atPunct(text: string, offset = 0): boolean {
    const token = this.peek(offset);
    return token.type === 'punct' && token.text === text;
  }

  private atIdent(text: string, offset = 0): boolean {
    const token = this.peek(offset);
    return token.type === 'ident' && token.text === text;
  }

  private expectPunct(text: string): Token {
    const token = this.peek();
    if (token.type !== 'punct' || token.text !== text) {
      throw new ParseError(`*${text}* belongs here.`, token.start, token.end);
    }
    return this.next();
  }

  private expectIdent(text: string): Token {
    const token = this.peek();
    if (token.type !== 'ident' || token.text !== text) {
      throw new ParseError(`*${text}* belongs here.`, token.start, token.end);
    }
    return this.next();
  }

  /* ---------------------------------------------------------------------- */

  private operatorAtCursor(): string | null {
    const token = this.peek();
    if (token.type === 'ident' && (token.text === 'or' || token.text === 'and')) return token.text;
    if (token.type === 'punct' && ['<', '>', '+', '-', '*', '/'].includes(token.text)) return token.text;
    return null;
  }

  private parseExpr(minPrecedence: number): Expr {
    let left = this.parseUnary();
    for (;;) {
      const operator = this.operatorAtCursor();
      if (!operator) break;
      const precedence = PRECEDENCE[operator] ?? 4;
      if (precedence < minPrecedence) break;
      this.next();
      const right = this.parseExpr(precedence + 1);
      left = {
        op: 'binary',
        operator: operator as Extract<Expr, { op: 'binary' }>['operator'],
        a: left,
        b: right,
      };
    }
    return left;
  }

  private parseUnary(): Expr {
    if (this.atPunct('-')) {
      this.next();
      const operand = this.parseUnary();
      if (operand.op === 'num') return { op: 'num', value: -operand.value };
      return { op: 'binary', operator: '-', a: { op: 'num', value: 0 }, b: operand };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Expr {
    const token = this.peek();

    if (token.type === 'num') {
      this.next();
      return { op: 'num', value: Number(token.value) };
    }

    if (token.type === 'color') {
      this.next();
      return { op: 'color', value: token.value as Color };
    }

    if (token.type === 'punct' && token.text === '(') {
      this.next();
      const inner = this.parseExpr(1);
      this.expectPunct(')');
      return inner;
    }

    if (token.type === 'string') {
      this.next();
      const channel = this.names.derived.find((entry) => entry.name === token.text);
      if (channel) return { op: 'derived', id: channel.id };
      throw new ParseError(`There is no channel called *${token.text}*.`, token.start, token.end);
    }

    if (token.type === 'ident') return this.parseNamed();

    throw new ParseError('A value belongs here.', token.start, token.end);
  }

  /** A bare word: a keyword form, a channel, a derived name, a knob or a call. */
  private parseNamed(): Expr {
    const token = this.next();
    const word = token.text;

    if (word === 'if') {
      const cond = this.parseExpr(1);
      this.expectIdent('then');
      const then = this.parseExpr(1);
      this.expectIdent('else');
      const otherwise = this.parseExpr(1);
      return { op: 'if', cond, then, else: otherwise };
    }

    if (word === 'off' && this.atPunct('(')) {
      this.next();
      const inner = this.parseExpr(1);
      this.expectPunct(')');
      if (inner.op !== 'call' && inner.op !== 'binary') {
        throw new ParseError(
          '*off* needs a step or an operator inside: off(invert(x)).',
          token.start,
          token.end,
        );
      }
      return { ...inner, disabled: true };
    }

    if (word === 'not') {
      throw new ParseError(
        'There is no *not*: write the test the other way round, like brightness < 0.5.',
        token.start,
        token.end,
      );
    }

    if (word === 'true' || word === 'false' || word === 'then' || word === 'else') {
      throw new ParseError(
        `*${word}* can only be used as a setting, not as a value here.`,
        token.start,
        token.end,
      );
    }

    if (word === 'knob' && this.atPunct('.')) {
      this.next();
      const nameToken = this.peek();
      if (nameToken.type !== 'ident' && nameToken.type !== 'string') {
        throw new ParseError('A knob name belongs after *knob.*.', nameToken.start, nameToken.end);
      }
      this.next();
      const knob = this.names.knobs.find(
        (entry) => entry.name === nameToken.text || entry.id === nameToken.text,
      );
      if (!knob) {
        const names = this.names.knobs.map((entry) => entry.name);
        const hint = suggest(nameToken.text, names);
        throw new ParseError(
          `There is no knob called *${nameToken.text}*.${hint ? ` Did you mean *${hint}*?` : ''}`,
          nameToken.start,
          nameToken.end,
          hint,
        );
      }
      return { op: 'knob', id: knob.id };
    }

    const disabledCall = this.atPunct(':') && this.atIdent('off', 1) && this.atPunct('(', 2);

    if (disabledCall || this.atPunct('(')) {
      if (!FUNCTION_IDS.has(word)) {
        const hint = suggest(word, [...FUNCTION_IDS]);
        throw new ParseError(
          `There is no function called *${word}*.${hint ? ` Did you mean *${hint}*?` : ''}`,
          token.start,
          token.end,
          hint,
        );
      }
      return this.parseCall(word as FunctionId, disabledCall);
    }

    if (CHANNEL_IDS.has(word)) return { op: 'channel', id: word as ChannelId };

    const derived = this.names.derived.find((entry) => entry.name === word);
    if (derived) return { op: 'derived', id: derived.id };

    if (FUNCTION_IDS.has(word)) {
      throw new ParseError(
        `*${word}* needs its values in brackets, like ${word}(x).`,
        token.start,
        token.end,
      );
    }

    const hint = suggest(word, [
      ...ALL_CHANNEL_IDS,
      ...this.names.derived.map((entry) => entry.name),
      ...this.names.knobs.map((entry) => entry.name),
      ...ALL_FUNCTION_IDS,
    ]);
    throw new ParseError(
      `There is no name *${word}*.${hint ? ` Did you mean *${hint}*?` : ''}`,
      token.start,
      token.end,
      hint,
    );
  }

  private parseCall(fn: FunctionId, disabled: boolean): Expr {
    if (disabled) {
      this.next();
      this.expectIdent('off');
    }
    this.expectPunct('(');

    const args: Expr[] = [];
    const params: Record<string, unknown> = {};

    if (this.atPunct(')')) {
      this.next();
    } else {
      for (;;) {
        if (this.isNamedArgument()) {
          const key = this.next().text;
          this.expectPunct(':');
          params[key] = this.parseNamedValue(key);
        } else {
          args.push(this.parseExpr(1));
        }

        if (this.atPunct(',')) {
          this.next();
          continue;
        }
        this.expectPunct(')');
        break;
      }
    }

    const call: Extract<Expr, { op: 'call' }> = { op: 'call', fn, args };
    if (Object.keys(params).length > 0) call.params = params;
    if (disabled) call.disabled = true;
    return call;
  }

  /** `key:` — but not `name:off(`, which is a step that is turned off. */
  private isNamedArgument(): boolean {
    const token = this.peek();
    if (token.type !== 'ident' || !this.atPunct(':', 1)) return false;
    if (this.atIdent('off', 2) && this.atPunct('(', 3)) return false;
    return true;
  }

  /**
   * A named setting: the raw text up to the next top-level `,` or `)`, so a list or
   * a gradient stop keeps its own punctuation.
   */
  private parseNamedValue(key: string): unknown {
    const start = this.peek();
    let depth = 0;
    let cursor = this.index;
    for (;;) {
      const token = this.tokens[cursor];
      if (!token || token.type === 'eof') break;
      if (token.type === 'punct') {
        if (token.text === '[' || token.text === '(' || token.text === '{') depth += 1;
        else if (token.text === ']' || token.text === ')' || token.text === '}') {
          if (depth === 0) break;
          depth -= 1;
        } else if (token.text === ',' && depth === 0) break;
      }
      cursor += 1;
    }

    const endToken = this.tokens[cursor];
    const end = endToken && endToken.type !== 'eof' ? endToken.start : this.text.length;
    const raw = this.text.slice(start.start, end).trim();

    if (raw === '') {
      throw new ParseError(`*${key}* needs a value.`, start.start, start.end);
    }

    let value: unknown;
    try {
      value = parseValueText(raw, this.names);
    } catch (error) {
      throw new ParseError(
        error instanceof Error ? error.message : `*${key}* needs a value.`,
        start.start,
        Math.max(start.end, end),
      );
    }

    this.index = Math.min(cursor, this.tokens.length - 1);
    return value;
  }
}

/* -------------------------------------------------------------------------- */
/* parseFormula                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Read formula text (§5.1) into an expression tree.
 *
 * Accepts every shape `printFormula` writes, and any call of a function in §5.1 even
 * when no chain step maps to it. An unknown name gives the closest one in
 * "Did you mean …?" and the exact span, which is what the inline squiggle needs.
 */
export function parseFormula(
  text: string,
  names: NameContext,
): { expr: Expr } | { error: FormulaError } {
  try {
    const tokens = lex(text);
    const parser = new Parser(text, tokens, names);
    return { expr: parser.parse() };
  } catch (error) {
    if (error instanceof ParseError) {
      const out: FormulaError = { message: error.message, start: error.start, end: error.end };
      if (error.suggestion !== undefined) out.suggestion = error.suggestion;
      return { error: out };
    }
    return {
      error: {
        message: error instanceof Error ? error.message : 'This formula cannot be read.',
        start: 0,
        end: Math.max(0, text.length),
      },
    };
  }
}

/* -------------------------------------------------------------------------- */
/* checkFormula                                                               */
/* -------------------------------------------------------------------------- */

const SPAN_START = 0;
const SPAN_END = 0;

function errorAt(message: string, suggestion?: string): FormulaError {
  const out: FormulaError = { message, start: SPAN_START, end: SPAN_END };
  if (suggestion !== undefined) out.suggestion = suggestion;
  return out;
}

const MSG_COLOR_AS_NUMBER =
  "*Color* can't be used here, this needs a number. Use *brightnessOf* to convert it.";
const MSG_NUMBER_AS_COLOR =
  "*Number* can't be used here, this needs a color. Use *gradient* to convert it.";
const MSG_NEEDS_TEST = 'This needs a yes-or-no test here, like *brightness > 0.5*.';

/** Argument and setting rules per function (§5.1, and the shapes the evaluator reads). */
function checkCall(call: Extract<Expr, { op: 'call' }>, names: NameContext, out: FormulaError[]): FormulaType {
  const label = fnLabel(call.fn);
  const params = call.params ?? {};

  const expectArgs = (min: number, max: number): boolean => {
    const count = call.args.length;
    if (count >= min && count <= max) return true;
    const wanted =
      min === max ? `${min}` : max === Number.POSITIVE_INFINITY ? `at least ${min}` : `${min} to ${max}`;
    const noun = max === 1 ? 'value' : 'values';
    out.push(errorAt(`*${label}* takes ${wanted} ${noun}, it got ${count}.`));
    return false;
  };

  const requireNumber = (index: number): void => {
    const arg = call.args[index];
    if (!arg) return;
    const type = inferType(arg, names, out);
    if (type === 'color') out.push(errorAt(MSG_COLOR_AS_NUMBER));
  };

  const requireColor = (index: number): void => {
    const arg = call.args[index];
    if (!arg) return;
    const type = inferType(arg, names, out);
    if (type !== 'color') out.push(errorAt(MSG_NUMBER_AS_COLOR));
  };

  const requireParam = (key: string): void => {
    if (!(key in params)) {
      out.push(errorAt(`*${label}* needs *${key}*. Add ${key}: … inside the brackets.`));
    }
  };

  const unknownParams = (allowed: string[]): void => {
    for (const key of Object.keys(params)) {
      if (!allowed.includes(key)) {
        const hint = suggest(key, allowed);
        out.push(
          errorAt(
            `*${label}* has no setting *${key}*.${hint ? ` Did you mean *${hint}*?` : ''}`,
            hint,
          ),
        );
      }
    }
  };

  const numericParam = (key: string): void => {
    if (!(key in params)) return;
    const value = params[key];
    if (isNumber(value)) return;
    if (isObj(value) && value.op === 'knob' && typeof value.id === 'string') {
      if (!names.knobs.some((knob) => knob.id === value.id)) {
        out.push(errorAt(`There is no knob called *${value.id}*.`));
      }
      return;
    }
    out.push(errorAt(`*${label}* needs a number for *${key}*.`));
  };

  const allNumbers = (count: number): void => {
    for (let index = 0; index < count; index += 1) requireNumber(index);
  };

  switch (call.fn) {
    case 'invert':
      expectArgs(1, 1);
      allNumbers(1);
      unknownParams([]);
      return 'number';

    case 'map':
      expectArgs(5, 5);
      allNumbers(5);
      unknownParams([]);
      return 'number';

    case 'curve':
      expectArgs(1, 1);
      allNumbers(1);
      unknownParams(['points']);
      requireParam('points');
      if ('points' in params && !isPoints(params.points)) {
        out.push(errorAt('*Curve* needs *points* as pairs like [[0, 0], [1, 1]].'));
      }
      return 'number';

    case 'steps':
      expectArgs(1, 1);
      allNumbers(1);
      unknownParams(['n']);
      requireParam('n');
      numericParam('n');
      return 'number';

    case 'dither': {
      expectArgs(1, 1);
      allNumbers(1);
      unknownParams(['algorithm', 'levels', 'intensity', 'scale', 'angle', 'frequency', 'seed', 'serpentine']);
      requireParam('algorithm');
      requireParam('levels');
      numericParam('levels');
      for (const key of ['intensity', 'scale', 'angle', 'frequency', 'seed']) numericParam(key);
      if ('serpentine' in params && typeof params.serpentine !== 'boolean') {
        out.push(errorAt('*Dither* needs *serpentine* to be true or false.'));
      }
      if ('algorithm' in params) {
        const algorithm = params.algorithm;
        if (typeof algorithm !== 'string') {
          out.push(errorAt('*Dither* needs an algorithm name for *algorithm*.'));
        } else if (!ALGORITHM_IDS.includes(algorithm)) {
          const hint = suggest(algorithm, ALGORITHM_IDS);
          out.push(
            errorAt(
              `There is no dither called *${algorithm}*.${hint ? ` Did you mean *${hint}*?` : ''}`,
              hint,
            ),
          );
        }
      }
      return 'number';
    }

    case 'smooth':
      expectArgs(1, 1);
      allNumbers(1);
      unknownParams(['radius']);
      requireParam('radius');
      numericParam('radius');
      return 'number';

    case 'contrast':
      expectArgs(1, 1);
      allNumbers(1);
      unknownParams(['amount']);
      requireParam('amount');
      numericParam('amount');
      return 'number';

    case 'gamma':
      expectArgs(1, 1);
      allNumbers(1);
      unknownParams(['g']);
      requireParam('g');
      numericParam('g');
      return 'number';

    case 'mix':
      expectArgs(3, 3);
      unknownParams([]);
      if (call.args.length === 3) {
        const first = inferType(call.args[0], names, out);
        const second = inferType(call.args[1], names, out);
        requireNumber(2);
        if (first === 'color' || second === 'color') {
          if (first !== 'color') out.push(errorAt(MSG_NUMBER_AS_COLOR));
          if (second !== 'color') out.push(errorAt(MSG_NUMBER_AS_COLOR));
          return 'color';
        }
      }
      return 'number';

    case 'min':
    case 'max':
    case 'avg':
      expectArgs(1, Number.POSITIVE_INFINITY);
      unknownParams([]);
      for (let index = 0; index < call.args.length; index += 1) requireNumber(index);
      return 'number';

    case 'clamp':
      expectArgs(2, 3);
      allNumbers(call.args.length);
      unknownParams([]);
      return 'number';

    case 'abs':
    case 'sin':
    case 'cos':
      expectArgs(1, 1);
      allNumbers(1);
      unknownParams([]);
      return 'number';

    case 'pow':
      expectArgs(2, 2);
      allNumbers(2);
      unknownParams([]);
      return 'number';

    case 'random':
    case 'noise':
      expectArgs(0, 1);
      allNumbers(call.args.length);
      unknownParams([]);
      return 'number';

    case 'gradient':
      expectArgs(1, 1);
      allNumbers(1);
      unknownParams(['stops']);
      requireParam('stops');
      if ('stops' in params && !isStops(params.stops)) {
        out.push(errorAt('*Gradient* needs *stops* like [#000000 0, #ffffff 1].'));
      } else if (Array.isArray(params.stops) && params.stops.length > GRADIENT_MAX) {
        out.push(errorAt(`*Gradient* takes at most ${GRADIENT_MAX} stops.`));
      }
      return 'color';

    case 'palette':
      expectArgs(1, 1);
      allNumbers(1);
      unknownParams(['colors']);
      requireParam('colors');
      if ('colors' in params) {
        if (!isColorList(params.colors)) {
          out.push(errorAt('*Palette* needs *colors* like [#000000, #ffffff].'));
        } else if (params.colors.length < PALETTE_MIN) {
          out.push(errorAt(`*Palette* needs at least ${PALETTE_MIN} colours.`));
        } else if (params.colors.length > PALETTE_MAX) {
          out.push(errorAt(`*Palette* takes at most ${PALETTE_MAX} colours.`));
        }
      }
      return 'color';

    case 'rgb':
      if (call.args.length === 3) {
        allNumbers(3);
        unknownParams([]);
        return 'color';
      }
      expectArgs(1, 1);
      requireColor(0);
      unknownParams([]);
      return 'color';

    case 'hsl':
      expectArgs(3, 3);
      allNumbers(3);
      unknownParams([]);
      return 'color';

    case 'brightnessOf':
    case 'hueOf':
    case 'saturationOf':
      expectArgs(1, 1);
      requireColor(0);
      unknownParams([]);
      return 'number';
  }
}

function isPoints(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((point) => Array.isArray(point) && point.length === 2 && point.every(isNumber))
  );
}

/** A list of colours, at least one; the count limits are checked by the caller. */
function isColorList(value: unknown): value is unknown[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.every((item) => isObj(item) && isNumber(item.r) && isNumber(item.g) && isNumber(item.b))
  );
}

function isStops(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.every((stop) => isObj(stop) && isNumber(stop.pos) && isObj(stop.color))
  );
}

/** The type a node produces, reporting every problem it finds on the way. */
function inferType(node: Expr, names: NameContext, out: FormulaError[]): FormulaType {
  switch (node.op) {
    case 'num':
      return 'number';

    case 'color':
      return 'color';

    case 'channel':
      return node.id === 'color' ? 'color' : 'number';

    case 'derived': {
      const found = names.derived.find((channel) => channel.id === node.id);
      if (!found) out.push(errorAt(`There is no channel called *${node.id}*.`));
      return 'number';
    }

    case 'knob': {
      const found = names.knobs.find((knob) => knob.id === node.id);
      if (!found) out.push(errorAt(`There is no knob called *${node.id}*.`));
      return 'number';
    }

    case 'if': {
      const cond = inferType(node.cond, names, out);
      if (cond === 'color') out.push(errorAt(MSG_NEEDS_TEST));
      const then = inferType(node.then, names, out);
      const otherwise = inferType(node.else, names, out);
      if (then !== otherwise) {
        out.push(
          errorAt(
            then === 'color'
              ? 'The two answers of *if* must both be colors or both be numbers.'
              : 'The two answers of *if* must both be numbers or both be colors.',
          ),
        );
        return then === 'color' || otherwise === 'color' ? 'color' : 'number';
      }
      return then;
    }

    case 'binary': {
      const left = inferType(node.a, names, out);
      const right = inferType(node.b, names, out);
      const operator = node.operator;
      const comparison = operator === '<' || operator === '>' || operator === 'and' || operator === 'or';
      if (comparison) {
        if (left === 'color' || right === 'color') out.push(errorAt(MSG_NEEDS_TEST));
        return 'bool';
      }
      if (left === 'color') out.push(errorAt(MSG_COLOR_AS_NUMBER));
      if (right === 'color') out.push(errorAt(MSG_COLOR_AS_NUMBER));
      return 'number';
    }

    case 'call':
      return checkCall(node, names, out);
  }
}

/**
 * Check that an expression fits where it is used (§5.1 type rules, §4.7 adapters), and
 * that every function gets the values and settings it needs.
 *
 * Messages read the way §5.3 asks: plain language, naming what is wrong and what to
 * type instead. The text is not available here, so every span is 0–0; a caller with
 * the text maps each message back to its own span.
 */
export function checkFormula(
  expr: Expr,
  names: NameContext,
  expected: FormulaType,
): FormulaError[] {
  const out: FormulaError[] = [];
  const actual = inferType(expr, names, out);

  if (expected === 'bool') {
    if (actual === 'color') out.push(errorAt(MSG_NEEDS_TEST));
    return out;
  }

  if (expected === 'number' && actual === 'color') out.push(errorAt(MSG_COLOR_AS_NUMBER));
  if (expected === 'color' && actual !== 'color') out.push(errorAt(MSG_NUMBER_AS_COLOR));

  return out;
}

/* -------------------------------------------------------------------------- */
/* completions                                                                */
/* -------------------------------------------------------------------------- */

function detailOfChannel(id: string): string {
  return `channel · ${id}`;
}

/**
 * What may be typed at `cursor` (§6, autocomplete).
 *
 * Three contexts, decided by what is around the cursor:
 *
 * - inside a call, at the start of an argument: the settings of that function
 * - after `key:`: the values that setting takes — dither algorithm ids, a flag, a
 *   number
 * - anywhere else: channels, the user's derived channels, knobs, and functions
 */
export function completions(text: string, cursor: number, names: NameContext): Completion[] {
  const at = Math.max(0, Math.min(text.length, cursor));

  let wordStart = at;
  while (wordStart > 0 && /[A-Za-z0-9_.]/.test(text[wordStart - 1] ?? '')) wordStart -= 1;
  const prefix = text.slice(wordStart, at);

  const frame = openCallAt(text, wordStart);
  const segment = frame ? text.slice(frame.separator + 1, wordStart) : '';

  const named = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*$/.exec(segment);
  if (frame && named && named[1] !== undefined) {
    return valueCompletions(named[1], prefix);
  }

  if (frame && segment.trim() === '') {
    return paramCompletions(frame.name);
  }

  return identifierCompletions(prefix, names);
}

interface CallFrame {
  name: string;
  /** Offset of the `(` or of the last `,` inside it. */
  separator: number;
}

/** The identifier before the `(` at `open`, ignoring a `:off` marker. */
function calleeBefore(text: string, open: number): string {
  let end = open;
  while (end > 0 && /\s/.test(text[end - 1] ?? '')) end -= 1;
  let start = end;
  while (start > 0 && /[A-Za-z0-9_]/.test(text[start - 1] ?? '')) start -= 1;
  const name = text.slice(start, end);
  if (name === 'off') {
    let before = start;
    while (before > 0 && /\s/.test(text[before - 1] ?? '')) before -= 1;
    if (before > 0 && text[before - 1] === ':') {
      let inner = before - 1;
      while (inner > 0 && /\s/.test(text[inner - 1] ?? '')) inner -= 1;
      let innerStart = inner;
      while (innerStart > 0 && /[A-Za-z0-9_]/.test(text[innerStart - 1] ?? '')) innerStart -= 1;
      return text.slice(innerStart, inner);
    }
  }
  return name;
}

/** The innermost unfinished call at `at`, with the offset of its last top-level comma. */
function openCallAt(text: string, at: number): CallFrame | null {
  const stack: CallFrame[] = [];
  for (let index = 0; index < at; index += 1) {
    const ch = text[index];
    if (ch === '(') {
      stack.push({ name: calleeBefore(text, index), separator: index });
    } else if (ch === ')') {
      stack.pop();
    } else if (ch === ',' && stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top) top.separator = index;
    }
  }
  const top = stack[stack.length - 1];
  return top ?? null;
}

/** The settings a function takes, as `key: ` snippets. */
function paramCompletions(name: string): Completion[] {
  if (!FUNCTION_IDS.has(name)) return [];
  const keys: Record<string, string[]> = {
    curve: ['points'],
    steps: ['n'],
    dither: ['algorithm', 'levels', 'intensity', 'scale', 'angle', 'frequency', 'seed', 'serpentine'],
    smooth: ['radius'],
    contrast: ['amount'],
    gamma: ['g'],
    gradient: ['stops'],
    palette: ['colors'],
  };
  const found = keys[name] ?? [];
  return found.map((key) => ({
    label: key,
    insert: `${key}: `,
    detail: `${key} of ${fnLabel(name as FunctionId)}`,
    kind: 'param' as const,
  }));
}

/** The values after `key:` — algorithm ids, flags, and nothing where a number belongs. */
function valueCompletions(key: string, prefix: string): Completion[] {
  const lower = prefix.toLowerCase();
  const matches = (value: string): boolean => value.toLowerCase().startsWith(lower);

  if (key === 'algorithm') {
    return DITHER_ALGORITHMS.filter((algorithm) => matches(algorithm.id)).map((algorithm) => ({
      label: algorithm.id,
      insert: algorithm.id,
      detail: `${algorithm.name} · ${algorithm.family}`,
      kind: 'value' as const,
    }));
  }

  if (key === 'serpentine') {
    return ['true', 'false']
      .filter(matches)
      .map((value) => ({ label: value, insert: value, detail: 'flag', kind: 'value' as const }));
  }

  return [];
}

/** Channels, derived channels, knobs and functions that start with `prefix`. */
function identifierCompletions(prefix: string, names: NameContext): Completion[] {
  const lower = prefix.toLowerCase();
  const matches = (value: string): boolean => value.toLowerCase().startsWith(lower);

  if (lower.startsWith('knob.')) {
    const rest = lower.slice('knob.'.length);
    return names.knobs
      .filter((knob) => knob.name.toLowerCase().startsWith(rest))
      .map((knob) => ({
        label: `knob.${knob.name}`,
        insert: `knob.${nameToken(knob.name)}`,
        detail: 'knob',
        kind: 'knob' as const,
      }));
  }

  const out: Completion[] = [];
  for (const id of ALL_CHANNEL_IDS) {
    if (!matches(id)) continue;
    out.push({ label: id, insert: id, detail: detailOfChannel(id), kind: 'channel' });
  }
  for (const channel of names.derived) {
    if (!matches(channel.name)) continue;
    out.push({
      label: channel.name,
      insert: nameToken(channel.name),
      detail: 'your channel',
      kind: 'derived',
    });
  }
  for (const knob of names.knobs) {
    if (!matches(`knob.${knob.name}`)) continue;
    out.push({
      label: `knob.${knob.name}`,
      insert: `knob.${nameToken(knob.name)}`,
      detail: 'knob',
      kind: 'knob',
    });
  }
  for (const fn of ALL_FUNCTION_IDS) {
    if (!matches(fn)) continue;
    out.push({ label: fn, insert: `${fn}(`, detail: fnLabel(fn), kind: 'function' });
  }
  return out;
}
