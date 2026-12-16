/**
 * Field evaluation of an expression tree (rework-plan.md §5.2).
 *
 * Expressions are evaluated **over all cells at once**: every node produces a
 * `Float32Array` of length `count`, or three of them for a colour. That is what
 * later lets neighbouring steps (`dither`, `smooth`) run at all, and it keeps the
 * per-cell cost at a plain memory read.
 *
 * Two rules the plan sets and this file keeps:
 *
 * - **Memoized by structural hash.** Two properties that both read `invert(brightness)`
 *   evaluate it once. The caller passes one `EvalCache` for all properties of a
 *   frame (see `createEvalCache`); without one, each call is independent.
 * - **Everything is 0–1.** Channels already are (§4.5), and the adapters of §4.7
 *   live here: a colour read where a number is needed goes through its OKLab
 *   lightness, a number read where a colour is needed through a black → white
 *   gradient.
 *
 * **Spatial nodes are barriers** (§5.2). `dither` and `smooth` need the
 * neighbouring cells, so their input is evaluated as a full field first and the
 * op then runs over the grid's logical raster (`fieldOps.ts`). Nothing below
 * them can be pointwise, which is why they take no part in the fusion step the
 * plan describes. `steps` is pointwise, and is here because it belongs to the
 * same family of level-set ops.
 *
 * **Derived channels are named nodes in the same cache** (§4.5): `derived` reads
 * a channel's expression, memoized by channel id plus expression hash, so a
 * channel two properties read is evaluated once and a cycle is reported instead
 * of recursing.
 *
 * **A step's parameters are numbers or knobs.** Any numeric parameter may be
 * `{ op: 'knob', id }` instead of a number (chainTypes.ts, §6 "Knobs"), and it
 * then reads `ctx.knobs[id]`; a `knob` argument is an ordinary node and always
 * has been. A disabled step passes its input through, on `call` and on `binary`
 * alike, which is what the chain editor's eye toggle stores.
 *
 * No code generation yet (that is §5.2 step 2, later): every node is a straight
 * typed-array loop, which is fast enough for 100k cells and simple enough to
 * debug.
 */

import { evaluateMonotoneCubicSpline } from '../adjust/curves';
import type { ChannelStore, ColorField } from '../channels/compute';
import type { ChannelId, Color, DerivedChannel, Expr } from '../document/types';
import type { CellBuffer } from '../grid/types';
import { DITHER_ALGORITHMS } from '../dither/ditherAlgorithms';
import { ditherField, smoothField, stepsField } from '../dither/fieldOps';
import type { DitherAlgorithm, DitherParams } from '../dither/types';
import { linearRgbToOklab, makeOklab, srgbToLinear } from '../sampling/color';

/** One number per cell. */
export type NumberField = Float32Array;

/** One RGB triple per cell, sRGB-encoded 0–1 (the document's colour space). */
export type FieldColor = ColorField;

/** What every node evaluates to. */
export type Field = NumberField | FieldColor;

export interface EvalContext {
  /** Lazy channel source; only the channels an expression reads are computed. */
  channels: ChannelStore;
  /** Number of cells, i.e. the length of every field. */
  count: number;
  /** Knob values by knob id. A missing knob reads as 0. */
  knobs: Record<string, number>;
  /**
   * The cells the fields belong to. The spatial ops (`dither`, `smooth`) read
   * the logical raster through it; a pointwise expression never touches it.
   */
  cells: CellBuffer;
  /** The project's derived channels, by id: what `{ op: 'derived' }` reads. */
  derived: DerivedChannel[];
  /**
   * Shared memo for one frame. Pass the same object to every property's
   * `evaluate` call and repeated sub-expressions are computed once.
   */
  cache?: EvalCache;
}

/** Memo of evaluated sub-expressions, keyed by structural hash. */
export interface EvalCache {
  readonly fields: Map<string, Field>;
  /**
   * Derived channels being evaluated, outermost first. A channel that appears
   * twice is a cycle, and the plan's wording says so instead of overflowing the
   * stack (§5.3).
   */
  readonly derivedStack: string[];
}

export function createEvalCache(): EvalCache {
  return { fields: new Map<string, Field>(), derivedStack: [] };
}

/* -------------------------------------------------------------------------- */
/* Structural hash                                                            */
/* -------------------------------------------------------------------------- */

/**
 * A stable string for an expression: object keys sorted, so two trees that
 * differ only in key order hash the same.
 */
export function exprKey(expr: Expr): string {
  return stableString(expr);
}

function stableString(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableString).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const parts: string[] = [];
  for (const key of keys) {
    const item = record[key];
    if (item === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${stableString(item)}`);
  }
  return `{${parts.join(',')}}`;
}

/* -------------------------------------------------------------------------- */
/* Kind handling                                                             */
/* -------------------------------------------------------------------------- */

function isColorField(value: Field): value is FieldColor {
  return !(value instanceof Float32Array);
}

/**
 * A colour field read as numbers, through OKLab lightness (§4.7).
 *
 * The colour is sRGB-encoded, so it goes through the transfer function first:
 * OKLab is defined on linear light, and skipping the step would map mid-grey to
 * the wrong value.
 */
export function brightnessOf(field: FieldColor, out?: NumberField): NumberField {
  const n = field.r.length;
  const target = out && out.length === n ? out : new Float32Array(n);
  const lab = makeOklab();
  for (let i = 0; i < n; i += 1) {
    const r = srgbToLinear(field.r[i]);
    const g = srgbToLinear(field.g[i]);
    const b = srgbToLinear(field.b[i]);
    target[i] = linearRgbToOklab(r, g, b, lab).l;
  }
  return target;
}

/** A number field read as colours, through a black → white gradient (§4.7). */
export function grayscaleOf(field: NumberField): FieldColor {
  const n = field.length;
  const out: FieldColor = {
    r: new Float32Array(n),
    g: new Float32Array(n),
    b: new Float32Array(n),
  };
  for (let i = 0; i < n; i += 1) {
    const v = field[i];
    out.r[i] = v;
    out.g[i] = v;
    out.b[i] = v;
  }
  return out;
}

/** The field as numbers, converting a colour through its lightness. */
export function asNumbers(field: Field): NumberField {
  return isColorField(field) ? brightnessOf(field) : field;
}

/** The field as colours, converting numbers through grayscale. */
export function asColors(field: Field): FieldColor {
  return isColorField(field) ? field : grayscaleOf(field);
}

/* -------------------------------------------------------------------------- */
/* Evaluate                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Evaluate `expr` for `ctx.count` cells.
 *
 * Throws for anything not implemented yet, with the plan's wording
 * (`function steps is not available yet`), so a half-built document says what it
 * is missing instead of drawing something wrong.
 */
export function evaluate(expr: Expr, ctx: EvalContext): Field {
  const cache = ctx.cache ?? createEvalCache();
  return evaluateNode(expr, ctx, cache);
}

function evaluateNode(expr: Expr, ctx: EvalContext, cache: EvalCache): Field {
  // A `derived` node is memoized by `computeDerived` instead, under a key that
  // carries the channel's own body: caching it here by id alone would serve the
  // value of an older body of the same channel.
  if (expr.op === 'derived') return computeDerived(expr, ctx, cache);

  const key = exprKey(expr);
  const hit = cache.fields.get(key);
  if (hit) return hit;

  const value = compute(expr, ctx, cache);
  cache.fields.set(key, value);
  return value;
}

function compute(expr: Expr, ctx: EvalContext, cache: EvalCache): Field {
  switch (expr.op) {
    case 'num':
      return filled(ctx.count, expr.value);

    case 'color':
      return broadcastColor(ctx.count, expr.value);

    case 'channel':
      return ctx.channels.get(expr.id) as Field;

    case 'knob':
      return filled(ctx.count, ctx.knobs[expr.id] ?? 0);

    case 'derived':
      return computeDerived(expr, ctx, cache);

    case 'binary':
      return computeBinary(expr, ctx, cache);

    case 'if':
      return computeIf(expr, ctx, cache);

    case 'call':
      return computeCall(expr, ctx, cache);

    default: {
      // Exhaustiveness: a new Expr variant lands here until it is implemented.
      const unknown = expr as { op?: unknown };
      throw new Error(`expression ${String(unknown.op)} is not available yet`);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Derived channels                                                          */
/* -------------------------------------------------------------------------- */

/**
 * A derived channel by id, or undefined. A document may be mid-edit, so the
 * lookup is by id and never assumes the list is sorted or unique.
 */
function findDerived(derived: DerivedChannel[], id: string): DerivedChannel | undefined {
  for (let i = 0; i < derived.length; i += 1) {
    if (derived[i].id === id) return derived[i];
  }
  return undefined;
}

/** The name a message uses: the user's name, or the id when it has none. */
function channelLabel(channel: DerivedChannel): string {
  return channel.name && channel.name.length > 0 ? channel.name : channel.id;
}

/**
 * `{ op: 'derived', id }`: evaluate the channel's own expression (§4.5).
 *
 * Memoized by channel id **and** expression hash, so renaming or re-editing a
 * channel cannot serve a value computed from its old body, and two properties
 * that read the same channel pay for it once.
 */
function computeDerived(
  expr: Extract<Expr, { op: 'derived' }>,
  ctx: EvalContext,
  cache: EvalCache,
): Field {
  const channel = findDerived(ctx.derived, expr.id);
  if (!channel) throw new Error(`unknown channel ${expr.id}`);

  const key = `derived:${channel.id}:${exprKey(channel.expr)}`;
  const hit = cache.fields.get(key);
  if (hit) return hit;

  // Already on the stack means the channel is its own ancestor: a cycle, not a
  // deep document.
  if (cache.derivedStack.includes(channel.id)) {
    throw new Error(`channel "${channelLabel(channel)}" refers to itself`);
  }

  cache.derivedStack.push(channel.id);
  try {
    const value = evaluateNode(channel.expr, ctx, cache);
    cache.fields.set(key, value);
    return value;
  } finally {
    cache.derivedStack.pop();
  }
}

function computeBinary(
  expr: Extract<Expr, { op: 'binary' }>,
  ctx: EvalContext,
  cache: EvalCache,
): Field {
  // A disabled combine step passes the chain so far through (§7.1, chainTypes.ts).
  // Read defensively: the flag is optional and an older saved file has none.
  if ((expr as { disabled?: boolean }).disabled) return evaluateNode(expr.a, ctx, cache);

  const a = asNumbers(evaluateNode(expr.a, ctx, cache));
  const b = asNumbers(evaluateNode(expr.b, ctx, cache));
  const n = ctx.count;
  const out = new Float32Array(n);
  const op = expr.operator;

  for (let i = 0; i < n; i += 1) {
    const x = a[i];
    const y = b[i];
    switch (op) {
      case '+':
        out[i] = x + y;
        break;
      case '-':
        out[i] = x - y;
        break;
      case '*':
        out[i] = x * y;
        break;
      case '/':
        // A zero divisor reads as 0 rather than as Infinity: a link must never
        // paint NaN into a vertex buffer.
        out[i] = y === 0 ? 0 : x / y;
        break;
      case '<':
        out[i] = x < y ? 1 : 0;
        break;
      case '>':
        out[i] = x > y ? 1 : 0;
        break;
      case 'and':
        out[i] = x > 0.5 && y > 0.5 ? 1 : 0;
        break;
      case 'or':
        out[i] = x > 0.5 || y > 0.5 ? 1 : 0;
        break;
      default:
        throw new Error(`operator ${String(op)} is not available yet`);
    }
  }
  return out;
}

function computeIf(expr: Extract<Expr, { op: 'if' }>, ctx: EvalContext, cache: EvalCache): Field {
  const cond = asNumbers(evaluateNode(expr.cond, ctx, cache));
  const thenField = evaluateNode(expr.then, ctx, cache);
  const elseField = evaluateNode(expr.else, ctx, cache);
  const n = ctx.count;

  // The type is the type of the `then` branch; the other branch is adapted
  // through the same rules as everywhere else (§4.7).
  if (isColorField(thenField)) {
    const yes = thenField;
    const no = asColors(elseField);
    const out: FieldColor = {
      r: new Float32Array(n),
      g: new Float32Array(n),
      b: new Float32Array(n),
    };
    for (let i = 0; i < n; i += 1) {
      const pick = cond[i] > 0.5;
      out.r[i] = pick ? yes.r[i] : no.r[i];
      out.g[i] = pick ? yes.g[i] : no.g[i];
      out.b[i] = pick ? yes.b[i] : no.b[i];
    }
    return out;
  }

  const yes = thenField;
  const no = asNumbers(elseField);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = cond[i] > 0.5 ? yes[i] : no[i];
  return out;
}

function computeCall(
  expr: Extract<Expr, { op: 'call' }>,
  ctx: EvalContext,
  cache: EvalCache,
): Field {
  // A disabled step passes its first argument through (§7.1).
  if (expr.disabled) {
    const first = expr.args[0];
    if (!first) throw new Error(`function ${expr.fn} has no input`);
    return evaluateNode(first, ctx, cache);
  }

  const n = ctx.count;
  const arg = (index: number): Expr => {
    const node = expr.args[index];
    if (!node) throw new Error(`function ${expr.fn} is missing argument ${index + 1}`);
    return node;
  };
  const num = (index: number): NumberField => asNumbers(evaluateNode(arg(index), ctx, cache));

  switch (expr.fn) {
    case 'invert': {
      const a = num(0);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i += 1) out[i] = 1 - a[i];
      return out;
    }

    case 'map': {
      // map(x, inLo, inHi, outLo, outHi): a clamped range mapping. Clamping the
      // normalised position (not the result) keeps a reversed range working.
      const x = num(0);
      const inLo = num(1);
      const inHi = num(2);
      const outLo = num(3);
      const outHi = num(4);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i += 1) {
        const span = inHi[i] - inLo[i];
        const t = span === 0 ? 0 : (x[i] - inLo[i]) / span;
        const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
        out[i] = outLo[i] + (outHi[i] - outLo[i]) * clamped;
      }
      return out;
    }

    case 'clamp': {
      const x = num(0);
      const lo = expr.args.length > 2 ? num(1) : null;
      const hi = expr.args.length > 2 ? num(2) : null;
      const out = new Float32Array(n);
      for (let i = 0; i < n; i += 1) {
        const low = lo ? lo[i] : 0;
        const high = hi ? hi[i] : 1;
        const v = x[i];
        out[i] = v < low ? low : v > high ? high : v;
      }
      return out;
    }

    case 'mix': {
      const a = evaluateNode(arg(0), ctx, cache);
      const b = evaluateNode(arg(1), ctx, cache);
      const t = num(2);
      if (isColorField(a) || isColorField(b)) {
        const from = asColors(a);
        const to = asColors(b);
        const out: FieldColor = {
          r: new Float32Array(n),
          g: new Float32Array(n),
          b: new Float32Array(n),
        };
        for (let i = 0; i < n; i += 1) {
          const k = t[i];
          out.r[i] = from.r[i] + (to.r[i] - from.r[i]) * k;
          out.g[i] = from.g[i] + (to.g[i] - from.g[i]) * k;
          out.b[i] = from.b[i] + (to.b[i] - from.b[i]) * k;
        }
        return out;
      }
      const out = new Float32Array(n);
      for (let i = 0; i < n; i += 1) out[i] = a[i] + (b[i] - a[i]) * t[i];
      return out;
    }

    case 'min':
    case 'max':
    case 'avg': {
      const args = expr.args.map((_, index) => num(index));
      const count = Math.max(1, args.length);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i += 1) {
        let value = args.length > 0 ? args[0][i] : 0;
        if (expr.fn === 'min') {
          for (let a = 1; a < args.length; a += 1) value = Math.min(value, args[a][i]);
        } else if (expr.fn === 'max') {
          for (let a = 1; a < args.length; a += 1) value = Math.max(value, args[a][i]);
        } else {
          let sum = value;
          for (let a = 1; a < args.length; a += 1) sum += args[a][i];
          value = sum / count;
        }
        out[i] = value;
      }
      return out;
    }

    case 'abs': {
      const a = num(0);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i += 1) out[i] = Math.abs(a[i]);
      return out;
    }

    case 'pow': {
      const a = num(0);
      const e = num(1);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i += 1) out[i] = Math.pow(a[i], e[i]);
      return out;
    }

    case 'steps': {
      // Pointwise: posterize into `n` levels. No raster, no neighbours.
      const input = num(0);
      return stepsField(input, paramNumber(expr.params, 'n', DEFAULT_STEPS, ctx));
    }

    case 'dither': {
      // Spatial barrier: the input is a full field first, then the algorithm
      // runs over the logical raster (§5.2, `fieldOps.ts`).
      const input = num(0);
      return ditherField(
        input,
        ctx.cells,
        algorithmParam(expr.params),
        paramNumber(expr.params, 'levels', DEFAULT_LEVELS, ctx),
        ditherParamsOf(expr.params, ctx),
      );
    }

    case 'smooth': {
      // Spatial barrier as well: an average over the neighbouring cells.
      const input = num(0);
      return smoothField(input, ctx.cells, paramNumber(expr.params, 'radius', DEFAULT_RADIUS, ctx));
    }

    case 'curve': {
      // Pointwise: the existing monotone spline, through a 1024-entry LUT.
      return curveField(num(0), expr.params);
    }

    case 'contrast': {
      // Pointwise: an S-curve around mid-grey. `amount` 0 is the identity.
      const amount = paramNumber(expr.params, 'amount', 0, ctx);
      return contrastField(num(0), amount);
    }

    case 'gamma': {
      // Pointwise: x^(1/g). `g` 1 is the identity, above 1 lightens.
      return gammaField(num(0), paramNumber(expr.params, 'g', 1, ctx));
    }

    case 'gradient':
      return computeGradient(expr, ctx, cache);

    case 'palette':
      return computePalette(expr, ctx, cache);

    case 'brightnessOf': {
      const input = evaluateNode(arg(0), ctx, cache);
      return isColorField(input) ? brightnessOf(input) : input.slice();
    }

    case 'rgb': {
      // rgb(c) passes a colour through; rgb(r, g, b) builds one from three fields.
      if (expr.args.length === 1) return asColors(evaluateNode(arg(0), ctx, cache));
      const r = num(0);
      const g = num(1);
      const b = num(2);
      const out: FieldColor = {
        r: new Float32Array(n),
        g: new Float32Array(n),
        b: new Float32Array(n),
      };
      for (let i = 0; i < n; i += 1) {
        out.r[i] = r[i];
        out.g[i] = g[i];
        out.b[i] = b[i];
      }
      return out;
    }

    default:
      throw new Error(`function ${expr.fn} is not available yet`);
  }
}

/* -------------------------------------------------------------------------- */
/* Step parameters                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Defaults for a step whose parameters are missing or unusable.
 *
 * A half-written document is normal — the chain-of-steps UI adds a step before
 * the user picks a level count — so every parameter falls back rather than
 * throwing: a wrong-but-plausible picture beats a blank canvas (§5.3).
 */
const DEFAULT_STEPS = 4;
const DEFAULT_LEVELS = 4;
const DEFAULT_RADIUS = 1;
const DEFAULT_ALGORITHM: DitherAlgorithm = 'floyd-steinberg';

/** The ids `applyDitherAlgorithm` knows, for rejecting a stale or misspelt one. */
const ALGORITHM_IDS = new Set<string>(DITHER_ALGORITHMS.map((algorithm) => algorithm.id));

/** A knob reference stored where a number belongs (`{ op: 'knob', id }`). */
interface KnobRef {
  op: 'knob';
  id: string;
}

/** True when a parameter is a knob reference rather than a plain number. */
export function isKnobRef(value: unknown): value is KnobRef {
  if (value === null || typeof value !== 'object') return false;
  const ref = value as { op?: unknown; id?: unknown };
  return ref.op === 'knob' && typeof ref.id === 'string';
}

/**
 * The value of a knob, for a parameter that names one (§6 "Knobs").
 *
 * A parameter that references a knob the document does not have is a real
 * mistake, not a half-written one: it throws, so the error names the knob and
 * the chain editor can point at the field.
 */
function knobValue(id: string, ctx: EvalContext): number {
  const value = ctx.knobs[id];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`unknown knob ${id}`);
  return value;
}

/**
 * A finite number from `params`, or `fallback` when absent or invalid.
 *
 * A knob reference reads the knob's value for this frame, which is what makes a
 * slider drag a single bind-stage re-run rather than a document edit.
 */
function paramNumber(
  params: Record<string, unknown> | undefined,
  name: string,
  fallback: number,
  ctx: EvalContext,
): number {
  const raw = params?.[name];
  if (isKnobRef(raw)) return knobValue(raw.id, ctx);
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

/** The dither algorithm named in `params.algorithm`, or Floyd–Steinberg. */
function algorithmParam(params: Record<string, unknown> | undefined): DitherAlgorithm {
  const raw = params?.algorithm;
  return typeof raw === 'string' && ALGORITHM_IDS.has(raw) ? (raw as DitherAlgorithm) : DEFAULT_ALGORITHM;
}

/**
 * The tuning fields of `DitherParams`, read from `params` and type-checked.
 *
 * Absent and invalid are the same thing here: the algorithm's own default. An
 * empty result is `undefined` so the resolver keeps its fast path. A knob
 * reference is resolved like any other numeric parameter.
 */
function ditherParamsOf(
  params: Record<string, unknown> | undefined,
  ctx: EvalContext,
): DitherParams | undefined {
  if (!params) return undefined;
  const out: DitherParams = {};
  const fields = out as Record<string, number | boolean | undefined>;
  for (const name of ['intensity', 'scale', 'angle', 'frequency', 'seed']) {
    const raw = params[name];
    if (isKnobRef(raw)) fields[name] = knobValue(raw.id, ctx);
    else if (typeof raw === 'number' && Number.isFinite(raw)) fields[name] = raw;
  }
  if (typeof params.serpentine === 'boolean') out.serpentine = params.serpentine;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** A gradient stop as stored in `params.stops`. */
interface GradientStop {
  pos: number;
  color: Color;
}

function readStops(params: Record<string, unknown> | undefined): GradientStop[] {
  const raw = params?.stops;
  if (!Array.isArray(raw)) return [];
  const stops: GradientStop[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const stop = raw[i] as { pos?: unknown; color?: unknown } | null;
    if (!stop || typeof stop !== 'object') continue;
    const color = stop.color as Partial<Color> | undefined;
    if (!color || typeof color !== 'object') continue;
    const r = typeof color.r === 'number' ? color.r : 0;
    const g = typeof color.g === 'number' ? color.g : 0;
    const b = typeof color.b === 'number' ? color.b : 0;
    const pos = typeof stop.pos === 'number' && Number.isFinite(stop.pos) ? stop.pos : 0;
    stops.push({ pos, color: { r, g, b, a: typeof color.a === 'number' ? color.a : 1 } });
  }
  // Sorted, so the interpolation only ever looks at one interval.
  stops.sort((a, b) => a.pos - b.pos);
  return stops;
}

function computeGradient(
  expr: Extract<Expr, { op: 'call' }>,
  ctx: EvalContext,
  cache: EvalCache,
): FieldColor {
  const stops = readStops(expr.params);
  if (stops.length < 2) throw new Error('gradient needs at least two stops');
  const source = expr.args[0];
  if (!source) throw new Error('function gradient is missing argument 1');
  const x = asNumbers(evaluateNode(source, ctx, cache));
  const n = ctx.count;
  const out: FieldColor = {
    r: new Float32Array(n),
    g: new Float32Array(n),
    b: new Float32Array(n),
  };

  // Linear interpolation in sRGB for now (§4.7: a later step can work in OKLab).
  for (let i = 0; i < n; i += 1) {
    const v = x[i];
    let index = 1;
    while (index < stops.length - 1 && v > stops[index].pos) index += 1;
    const hi = stops[index];
    const lo = stops[index - 1];
    const span = hi.pos - lo.pos;
    let t = span === 0 ? 0 : (v - lo.pos) / span;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    out.r[i] = lo.color.r + (hi.color.r - lo.color.r) * t;
    out.g[i] = lo.color.g + (hi.color.g - lo.color.g) * t;
    out.b[i] = lo.color.b + (hi.color.b - lo.color.b) * t;
  }
  return out;
}

/** `params.colors` of a palette, in order. Entries that are not colours are skipped. */
function readPaletteColors(params: Record<string, unknown> | undefined): Color[] {
  const raw = params?.colors;
  if (!Array.isArray(raw)) return [];
  const colors: Color[] = [];
  for (const item of raw) {
    const color = item as Partial<Color> | null;
    if (!color || typeof color !== 'object') continue;
    colors.push({
      r: typeof color.r === 'number' ? color.r : 0,
      g: typeof color.g === 'number' ? color.g : 0,
      b: typeof color.b === 'number' ? color.b : 0,
      a: typeof color.a === 'number' ? color.a : 1,
    });
  }
  return colors;
}

/**
 * `palette(X, colors)`: the value picks one colour from the list, with no blending.
 * 0 gives the first colour, 1 the last, and the range is cut into `n` equal bands
 * (colours[min(n − 1, floor(x · n))]). Values outside 0–1 are clamped first.
 */
function computePalette(
  expr: Extract<Expr, { op: 'call' }>,
  ctx: EvalContext,
  cache: EvalCache,
): FieldColor {
  const colors = readPaletteColors(expr.params);
  if (colors.length < 2) throw new Error('palette needs at least two colours');
  const source = expr.args[0];
  if (!source) throw new Error('function palette is missing argument 1');
  const x = asNumbers(evaluateNode(source, ctx, cache));
  const n = ctx.count;
  const last = colors.length - 1;
  const out: FieldColor = {
    r: new Float32Array(n),
    g: new Float32Array(n),
    b: new Float32Array(n),
  };
  for (let i = 0; i < n; i += 1) {
    const v = x[i];
    // `!(v > 0)` also catches NaN, which reads as 0.
    const band = !(v > 0) ? 0 : v >= 1 ? last : Math.min(last, Math.floor(v * colors.length));
    const picked = colors[band];
    out.r[i] = picked.r;
    out.g[i] = picked.g;
    out.b[i] = picked.b;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Curve, contrast, gamma (§5.1, §6 "steps")                                 */
/* -------------------------------------------------------------------------- */

/**
 * `curve` resolution: samples of the monotone spline.
 *
 * 1024 is what the plan asks for (§5.2, "LUT of 1024"): the tone curve is a
 * smooth function of a value that is itself continuous, so a 1024-step table is
 * finer than a cell can show and cheaper than a spline evaluation per cell.
 */
const CURVE_LUT_SIZE = 1024;

/** How many curves to keep. The chain editor previews a handful at a time. */
const CURVE_CACHE_MAX = 16;

/** Built LUTs, keyed by the points they come from. */
const curveLuts = new Map<string, Float32Array>();

/** The points in `params.points`, type-checked and sorted by x. */
function readCurvePoints(params: Record<string, unknown> | undefined): [number, number][] {
  const raw = params?.points;
  if (!Array.isArray(raw)) return [];
  const points: [number, number][] = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const x = item[0];
    const y = item[1];
    if (typeof x !== 'number' || !Number.isFinite(x)) continue;
    if (typeof y !== 'number' || !Number.isFinite(y)) continue;
    points.push([x, y]);
  }
  points.sort((a, b) => a[0] - b[0]);
  return points;
}

/** The LUT of a curve, built once per distinct point list. */
function curveLut(points: [number, number][]): Float32Array {
  const cacheKey = JSON.stringify(points);
  const hit = curveLuts.get(cacheKey);
  if (hit) return hit;

  const lut = new Float32Array(CURVE_LUT_SIZE);
  for (let i = 0; i < CURVE_LUT_SIZE; i += 1) {
    lut[i] = evaluateMonotoneCubicSpline(points, i / (CURVE_LUT_SIZE - 1));
  }
  // A tiny LRU: the editor drags one curve, and the map must not grow forever.
  if (curveLuts.size >= CURVE_CACHE_MAX) {
    const oldest = curveLuts.keys().next();
    if (!oldest.done) curveLuts.delete(oldest.value);
  }
  curveLuts.set(cacheKey, lut);
  return lut;
}

/**
 * `curve(x, points)`: the existing tone curve, applied to a field.
 *
 * The spline clamps its own output to 0–1 and its ends to the first and last
 * point, so a value outside 0–1 reads the end of the curve. A curve with fewer
 * than two points is the identity rather than an error: the editor adds the
 * second point after the first.
 */
function curveField(input: NumberField, params: Record<string, unknown> | undefined): NumberField {
  const points = readCurvePoints(params);
  if (points.length < 2) return input.slice();
  const lut = curveLut(points);
  const n = input.length;
  const out = new Float32Array(n);
  const last = CURVE_LUT_SIZE - 1;
  for (let i = 0; i < n; i += 1) {
    const v = input[i];
    const pos = v <= 0 ? 0 : v >= 1 ? 1 : v;
    out[i] = lut[Math.round(pos * last)];
  }
  return out;
}

/**
 * `contrast(x, amount)`: an S-curve around mid-grey, output clamped 0–1.
 *
 * The shape is the smoothstep curve and its exact inverse, blended from the
 * identity by `amount`:
 *
 * - `amount > 0` pushes values away from 0.5 along `smoothstep`, which steepens
 *   the middle and flattens both ends — the "S" a contrast control means;
 * - `amount < 0` pulls them back along the inverse of `smoothstep`, which opens
 *   the middle and compresses the ends;
 * - `amount = 0` is the identity, bit for bit, so a neutral step never changes a
 *   frame.
 *
 * Both shapes pass through 0, 0.5 and 1, so black and white stay put and no
 * amount can clip a midtone.
 */
function contrastField(input: NumberField, amount: number): NumberField {
  const n = input.length;
  const out = new Float32Array(n);
  const k = Number.isFinite(amount) ? (amount < -1 ? -1 : amount > 1 ? 1 : amount) : 0;
  if (k === 0) {
    out.set(input);
    return out;
  }
  for (let i = 0; i < n; i += 1) {
    const raw = input[i];
    const x = raw <= 0 ? 0 : raw >= 1 ? 1 : raw;
    const s = x * x * (3 - 2 * x);
    const shape = k > 0 ? s : 0.5 - Math.sin(Math.asin(1 - 2 * x) / 3);
    const y = x + (shape - x) * Math.abs(k);
    out[i] = y <= 0 ? 0 : y >= 1 ? 1 : y;
  }
  return out;
}

/**
 * `gamma(x, g)`: `x^(1/g)`, the midtone curve of a levels control.
 *
 * `g = 1` is the identity; `g > 1` lightens the midtones and `g < 1` darkens
 * them, which is the convention a photographer expects from "gamma 2.2". `g` is
 * clamped to 0.05–20 so a slider cannot produce an Infinity exponent, and a
 * negative input reads as 0 (a fractional power of a negative number is NaN,
 * and a NaN must never reach a vertex buffer). The output is **not** clamped:
 * `gamma` sits between a range map and an output range in a chain, and clipping
 * here would quietly change a link that maps to, say, 0.2–1.5.
 */
function gammaField(input: NumberField, g: number): NumberField {
  const n = input.length;
  const out = new Float32Array(n);
  const safe = Number.isFinite(g) ? (g < 0.05 ? 0.05 : g > 20 ? 20 : g) : 1;
  if (safe === 1) {
    out.set(input);
    return out;
  }
  const exponent = 1 / safe;
  for (let i = 0; i < n; i += 1) {
    const v = input[i];
    out[i] = Math.pow(v > 0 ? v : 0, exponent);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                   */
/* -------------------------------------------------------------------------- */

function filled(count: number, value: number): NumberField {
  const out = new Float32Array(Math.max(0, count));
  const v = Number.isFinite(value) ? value : 0;
  if (v !== 0) out.fill(v);
  return out;
}

function broadcastColor(count: number, color: Color): FieldColor {
  const n = Math.max(0, count);
  const out: FieldColor = {
    r: new Float32Array(n),
    g: new Float32Array(n),
    b: new Float32Array(n),
  };
  out.r.fill(color.r);
  out.g.fill(color.g);
  out.b.fill(color.b);
  return out;
}

/* -------------------------------------------------------------------------- */
/* Dependency tracking (§5.2 step 5)                                         */
/* -------------------------------------------------------------------------- */

/** What one expression reads. Used to build stage cache keys, nothing else. */
export interface ExpressionDependencies {
  /** Raw channels read, directly or through a derived channel. */
  channels: Set<ChannelId>;
  /** Derived channels read, including those reached through another one. */
  derived: Set<string>;
  /** Knobs read. */
  knobs: Set<string>;
  /**
   * True when the tree holds an enabled `dither` or `smooth`: its input has to
   * be computed as a full field before it can run, so the property cannot be
   * evaluated per cell and cannot be fused into a pointwise loop.
   */
  spatial: boolean;
}

/**
 * What `expr` reads, following derived references (§5.2 step 5).
 *
 * The engine builds a cache key from this, so a property re-binds when a channel
 * it reads changes and not when an unrelated one does. A cycle stops the walk
 * instead of recursing — `evaluate` reports it when the property is evaluated.
 */
export function dependencies(expr: Expr, derived: DerivedChannel[]): ExpressionDependencies {
  const out: ExpressionDependencies = {
    channels: new Set<ChannelId>(),
    derived: new Set<string>(),
    knobs: new Set<string>(),
    spatial: false,
  };
  collectDependencies(expr, derived, out, new Set<string>());
  return out;
}

function collectDependencies(
  expr: Expr,
  derived: DerivedChannel[],
  out: ExpressionDependencies,
  visiting: Set<string>,
): void {
  switch (expr.op) {
    case 'channel':
      out.channels.add(expr.id);
      return;

    case 'knob':
      out.knobs.add(expr.id);
      return;

    case 'derived': {
      out.derived.add(expr.id);
      if (visiting.has(expr.id)) return;
      const channel = findDerived(derived, expr.id);
      if (!channel) return;
      visiting.add(expr.id);
      collectDependencies(channel.expr, derived, out, visiting);
      return;
    }

    case 'call': {
      const args = expr.disabled ? expr.args.slice(0, 1) : expr.args;
      if (!expr.disabled && (expr.fn === 'dither' || expr.fn === 'smooth')) out.spatial = true;
      for (const arg of args) collectDependencies(arg, derived, out, visiting);
      // Step parameters may name knobs too (§6): a knob read only there still
      // has to be in the bind key, or dragging it would not redraw anything.
      if (!expr.disabled) collectParamKnobs(expr.params, out);
      return;
    }

    case 'binary': {
      collectDependencies(expr.a, derived, out, visiting);
      // A disabled combine step reads only the chain so far (chainTypes.ts).
      if (!(expr as { disabled?: boolean }).disabled) {
        collectDependencies(expr.b, derived, out, visiting);
      }
      return;
    }

    case 'if':
      collectDependencies(expr.cond, derived, out, visiting);
      collectDependencies(expr.then, derived, out, visiting);
      collectDependencies(expr.else, derived, out, visiting);
      return;

    default:
      // num, color: no reads.
      return;
  }
}

/**
 * Knob ids named by a step's `params`, at any depth.
 *
 * Parameters are plain JSON — numbers, knob references, arrays of stops, strings
 * — so the walk is on values, not on a schema: a knob is a knob wherever the
 * editor stored it.
 */
function collectParamKnobs(params: Record<string, unknown> | undefined, out: ExpressionDependencies): void {
  if (!params) return;
  walkParamValues(params, out);
}

function walkParamValues(value: unknown, out: ExpressionDependencies): void {
  if (isKnobRef(value)) {
    out.knobs.add(value.id);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) walkParamValues(item, out);
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) walkParamValues(item, out);
  }
}
