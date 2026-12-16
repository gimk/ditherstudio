/**
 * Chain ↔ tree conversion and the immutable chain helpers (rework-plan.md §6).
 *
 * The document stores `Expr`; the Level 2 UI shows a `Chain` (chainTypes.ts). This
 * file is the only place that knows both shapes:
 *
 *   toChain(expr)      read an expression as a chain, or as `{ custom }` when it has
 *                      no chain shape (§6 round-trip rule: nothing is lost)
 *   fromChain(chain)   write the exact expression the contract in chainTypes.ts names
 *   chainPrefixes(c)   the expression after each stage, for the per-card histograms
 *
 * Every function here is pure. The `uid` of a step is UI state, never persisted, so
 * `fromChain` ignores it and `toChain` mints a fresh one.
 */

import type { ChannelId, Color, Expr, PropertyId } from '../document/types';
import type { DitherAlgorithm, DitherParams } from '../dither/types';
import type {
  Chain,
  ChainOutput,
  ChainSource,
  ChainView,
  CombineMode,
  ParamValue,
  Step,
} from './chainTypes';
import { BLACK, WHITE, defaultRange } from './links';
import { PALETTE_MAX, PALETTE_MIN } from './colorLists';

/* -------------------------------------------------------------------------- */
/* Ids                                                                        */
/* -------------------------------------------------------------------------- */

let uidCounter = 0;

/**
 * A new step id.
 *
 * Steps are keyed by it for React and drag and drop. It carries a counter and a
 * random tail so two uids never collide, even across a reload of the editor.
 */
export function newUid(): string {
  uidCounter += 1;
  return `st${uidCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/* -------------------------------------------------------------------------- */
/* Small readers                                                              */
/* -------------------------------------------------------------------------- */

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** A number parameter, or a knob reference, as written in `params`. */
function paramOf(value: unknown): ParamValue | null {
  if (isNumber(value)) return value;
  if (isObj(value) && value.op === 'knob' && typeof value.id === 'string') {
    return { op: 'knob', id: value.id };
  }
  return null;
}

/** A number parameter, or a knob reference, as written in an argument position. */
function paramOfExpr(expr: Expr | undefined): ParamValue | null {
  if (!expr) return null;
  if (expr.op === 'num') return expr.value;
  if (expr.op === 'knob') return { op: 'knob', id: expr.id };
  return null;
}

/**
 * `disabled: true` only when it is on, so an enabled step stays byte-identical to a
 * step that was never disabled (`false` would be a second way to say nothing).
 */
function withDisabledStep(step: Step, disabled: boolean): Step {
  if (disabled) step.disabled = true;
  return step;
}

/** The two expression nodes that carry the flag: a step call, and a two-input operator. */
type DisableableExpr = Extract<Expr, { op: 'call' } | { op: 'binary' }>;

/** The same flag on an expression node. */
function withDisabledExpr(expr: DisableableExpr, disabled: boolean): Expr {
  if (disabled) expr.disabled = true;
  return expr;
}

function isDisabled(expr: Expr): boolean {
  return 'disabled' in expr && expr.disabled === true;
}

/** A knob parameter as stored in `params`: a plain number or `{ op: 'knob' }`. */
function paramToParam(value: ParamValue): number | { op: 'knob'; id: string } {
  return typeof value === 'number' ? value : { op: 'knob', id: value.id };
}

/** A knob parameter as an argument expression. */
function paramToExpr(value: ParamValue): Expr {
  return typeof value === 'number' ? { op: 'num', value } : { op: 'knob', id: value.id };
}

function readSource(expr: Expr): ChainSource | null {
  switch (expr.op) {
    case 'channel':
      return { kind: 'channel', id: expr.id };
    case 'derived':
      return { kind: 'derived', id: expr.id };
    case 'knob':
      return { kind: 'knob', id: expr.id };
    case 'num':
      return { kind: 'number', value: expr.value };
    default:
      return null;
  }
}

function readColor(value: unknown): Color | null {
  if (!isObj(value)) return null;
  const { r, g, b } = value;
  if (!isNumber(r) || !isNumber(g) || !isNumber(b)) return null;
  const a = isNumber(value.a) ? value.a : 1;
  return { r, g, b, a };
}

/** `params.stops` as stop colours, or null when it is not a usable gradient. */
function readStops(value: unknown): { pos: number; color: Color }[] | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const stops: { pos: number; color: Color }[] = [];
  for (const raw of value) {
    if (!isObj(raw)) return null;
    const color = readColor(raw.color);
    if (!color || !isNumber(raw.pos)) return null;
    stops.push({ pos: raw.pos, color });
  }
  return stops;
}

/** `params.colors` of a palette as colours, or null when it is not a usable palette. */
function readColors(value: unknown): Color[] | null {
  if (!Array.isArray(value) || value.length < PALETTE_MIN || value.length > PALETTE_MAX) return null;
  const colors: Color[] = [];
  for (const raw of value) {
    const color = readColor(raw);
    if (!color) return null;
    colors.push(color);
  }
  return colors;
}

/** `params.points` as curve control points, or null. */
function readPoints(value: unknown): [number, number][] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const points: [number, number][] = [];
  for (const raw of value) {
    if (!Array.isArray(raw) || raw.length !== 2) return null;
    const [x, y] = raw;
    if (!isNumber(x) || !isNumber(y)) return null;
    points.push([x, y]);
  }
  return points;
}

/* -------------------------------------------------------------------------- */
/* Reading an expression as a chain (§6)                                      */
/* -------------------------------------------------------------------------- */

/**
 * The output mapping at the outside of a link, and the expression under it.
 *
 * Only the output shapes of §6 count: `map(X, 0, 1, lo, hi)` for a number property,
 * and `gradient(X, stops)` or `palette(X, colors)` for a colour one. A disabled call
 * is not an output — it passes its input through, so reading it as a mapping would
 * lose the flag — and it is read as an ordinary step instead (a `remap`) or as a
 * custom formula.
 */
function readOutput(expr: Expr): { output: ChainOutput; inner: Expr } | null {
  if (expr.op !== 'call' || isDisabled(expr)) return null;
  const params = expr.params ?? {};

  if (expr.fn === 'map' && expr.args.length === 5) {
    const [, inLo, inHi, outLo, outHi] = expr.args;
    const plain = inLo.op === 'num' && inLo.value === 0 && inHi.op === 'num' && inHi.value === 1;
    if (!plain) return null;
    const lo = paramOfExpr(outLo);
    const hi = paramOfExpr(outHi);
    if (lo === null || hi === null) return null;
    return { output: { kind: 'range', lo, hi }, inner: expr.args[0] };
  }

  if (expr.fn === 'gradient' && expr.args.length === 1) {
    const stops = readStops(params.stops);
    if (!stops) return null;
    return { output: { kind: 'gradient', stops }, inner: expr.args[0] };
  }

  if (expr.fn === 'palette' && expr.args.length === 1) {
    const colors = readColors(params.colors);
    if (!colors) return null;
    return { output: { kind: 'palette', colors }, inner: expr.args[0] };
  }

  return null;
}

function combineStep(
  mode: CombineMode,
  other: Chain,
  amount: ParamValue | undefined,
  disabled: boolean,
): Step {
  const step: Extract<Step, { kind: 'combine' }> = { uid: newUid(), kind: 'combine', mode, other };
  if (amount !== undefined) step.amount = amount;
  return withDisabledStep(step, disabled);
}

/** One step node and the expression it reads. */
function readStepNode(expr: Expr): { step: Step; inner: Expr } | null {
  if (expr.op === 'binary') {
    const mode: CombineMode | null =
      expr.operator === '*'
        ? 'multiply'
        : expr.operator === '+'
          ? 'add'
          : expr.operator === '-'
            ? 'subtract'
            : null;
    if (!mode) return null;
    const other = readChainExpr(expr.b);
    if (!other) return null;
    return { step: combineStep(mode, other, undefined, isDisabled(expr)), inner: expr.a };
  }

  if (expr.op !== 'call') return null;

  const call = expr;
  const args = call.args;
  const params = call.params ?? {};
  const disabled = isDisabled(call);
  const single = args.length === 1 ? args[0] : null;

  switch (call.fn) {
    case 'invert': {
      if (!single) return null;
      return { step: withDisabledStep({ uid: newUid(), kind: 'invert' }, disabled), inner: single };
    }

    case 'map': {
      if (args.length !== 5) return null;
      const inLo = paramOfExpr(args[1]);
      const inHi = paramOfExpr(args[2]);
      const outLo = paramOfExpr(args[3]);
      const outHi = paramOfExpr(args[4]);
      if (inLo === null || inHi === null || outLo === null || outHi === null) return null;
      return {
        step: withDisabledStep({ uid: newUid(), kind: 'remap', inLo, inHi, outLo, outHi }, disabled),
        inner: args[0],
      };
    }

    case 'curve': {
      if (!single) return null;
      const points = readPoints(params.points);
      if (!points) return null;
      return { step: withDisabledStep({ uid: newUid(), kind: 'curve', points }, disabled), inner: single };
    }

    case 'contrast': {
      if (!single) return null;
      const amount = paramOf(params.amount);
      if (amount === null) return null;
      return { step: withDisabledStep({ uid: newUid(), kind: 'contrast', amount }, disabled), inner: single };
    }

    case 'gamma': {
      if (!single) return null;
      const g = paramOf(params.g);
      if (g === null) return null;
      return { step: withDisabledStep({ uid: newUid(), kind: 'gamma', g }, disabled), inner: single };
    }

    case 'steps': {
      if (!single) return null;
      const n = paramOf(params.n);
      if (n === null) return null;
      return { step: withDisabledStep({ uid: newUid(), kind: 'steps', n }, disabled), inner: single };
    }

    case 'dither': {
      if (!single) return null;
      const algorithm = params.algorithm;
      if (typeof algorithm !== 'string' || algorithm === '') return null;
      const levels = paramOf(params.levels);
      if (levels === null) return null;
      const rest: Record<string, unknown> = { ...params };
      delete rest.algorithm;
      delete rest.levels;
      const step = {
        uid: newUid(),
        kind: 'dither' as const,
        algorithm: algorithm as DitherAlgorithm,
        levels,
        params: rest as DitherParams,
      };
      return { step: withDisabledStep(step, disabled), inner: single };
    }

    case 'smooth': {
      if (!single) return null;
      const radius = paramOf(params.radius);
      if (radius === null) return null;
      return { step: withDisabledStep({ uid: newUid(), kind: 'smooth', radius }, disabled), inner: single };
    }

    case 'clamp': {
      if (args.length !== 3) return null;
      const lo = paramOfExpr(args[1]);
      const hi = paramOfExpr(args[2]);
      if (lo === null || hi === null) return null;
      return { step: withDisabledStep({ uid: newUid(), kind: 'clamp', lo, hi }, disabled), inner: args[0] };
    }

    case 'avg':
    case 'max':
    case 'min': {
      if (args.length !== 2) return null;
      const other = readChainExpr(args[1]);
      if (!other) return null;
      const mode: CombineMode =
        call.fn === 'avg' ? 'average' : call.fn === 'max' ? 'max' : 'min';
      return { step: combineStep(mode, other, undefined, disabled), inner: args[0] };
    }

    case 'mix': {
      if (args.length !== 3) return null;
      const other = readChainExpr(args[1]);
      const amount = paramOfExpr(args[2]);
      if (!other || amount === null) return null;
      return { step: combineStep('blend', other, amount, disabled), inner: args[0] };
    }

    default:
      return null;
  }
}

/**
 * Read `expr` as a chain, or null when it has no chain shape.
 *
 * Outside in: an optional output mapping, then the steps, then a source. The first
 * argument of every step continues the chain; the second input of a combination is
 * read as a chain of its own (that is the indented sub-chain of §6).
 */
function readChainExpr(expr: Expr): Chain | null {
  let node = expr;
  let output: ChainOutput = { kind: 'direct' };

  const outer = readOutput(node);
  if (outer) {
    output = outer.output;
    node = outer.inner;
  }

  const steps: Step[] = [];
  for (;;) {
    const read = readStepNode(node);
    if (!read) break;
    steps.push(read.step);
    node = read.inner;
  }

  const source = readSource(node);
  if (!source) return null;

  steps.reverse();
  return { source, steps, output };
}

/**
 * The Level 2 view of a link (§6).
 *
 * A formula with no chain shape — `if`, `pow(brightness, x)`, a comparison — comes
 * back as `{ custom: expr }`: one "Custom formula" card, still editable as text.
 */
export function toChain(expr: Expr): ChainView {
  const chain = readChainExpr(expr);
  return chain ?? { custom: expr };
}

/* -------------------------------------------------------------------------- */
/* Writing a chain as an expression                                           */
/* -------------------------------------------------------------------------- */

function sourceExpr(source: ChainSource): Expr {
  switch (source.kind) {
    case 'channel':
      return { op: 'channel', id: source.id };
    case 'derived':
      return { op: 'derived', id: source.id };
    case 'knob':
      return { op: 'knob', id: source.id };
    case 'number':
      return { op: 'num', value: source.value };
  }
}

/** The expression of one step, applied to `inner`. */
function stepExpr(step: Step, inner: Expr): Expr {
  const disabled = step.disabled === true;
  switch (step.kind) {
    case 'invert':
      return withDisabledExpr({ op: 'call', fn: 'invert', args: [inner] }, disabled);

    case 'remap':
      return withDisabledExpr(
        {
          op: 'call',
          fn: 'map',
          args: [
            inner,
            paramToExpr(step.inLo),
            paramToExpr(step.inHi),
            paramToExpr(step.outLo),
            paramToExpr(step.outHi),
          ],
        },
        disabled,
      );

    case 'curve':
      return withDisabledExpr(
        {
          op: 'call',
          fn: 'curve',
          args: [inner],
          params: { points: step.points.map(([x, y]) => [x, y]) },
        },
        disabled,
      );

    case 'contrast':
      return withDisabledExpr(
        { op: 'call', fn: 'contrast', args: [inner], params: { amount: paramToParam(step.amount) } },
        disabled,
      );

    case 'gamma':
      return withDisabledExpr(
        { op: 'call', fn: 'gamma', args: [inner], params: { g: paramToParam(step.g) } },
        disabled,
      );

    case 'steps':
      return withDisabledExpr(
        { op: 'call', fn: 'steps', args: [inner], params: { n: paramToParam(step.n) } },
        disabled,
      );

    case 'dither':
      return withDisabledExpr(
        {
          op: 'call',
          fn: 'dither',
          args: [inner],
          params: {
            algorithm: step.algorithm,
            levels: paramToParam(step.levels),
            ...step.params,
          },
        },
        disabled,
      );

    case 'smooth':
      return withDisabledExpr(
        { op: 'call', fn: 'smooth', args: [inner], params: { radius: paramToParam(step.radius) } },
        disabled,
      );

    case 'clamp':
      return withDisabledExpr(
        { op: 'call', fn: 'clamp', args: [inner, paramToExpr(step.lo), paramToExpr(step.hi)] },
        disabled,
      );

    case 'combine': {
      const other = fromChain(step.other);
      switch (step.mode) {
        case 'multiply':
          return withDisabledExpr({ op: 'binary', operator: '*', a: inner, b: other }, disabled);
        case 'add':
          return withDisabledExpr({ op: 'binary', operator: '+', a: inner, b: other }, disabled);
        case 'subtract':
          return withDisabledExpr({ op: 'binary', operator: '-', a: inner, b: other }, disabled);
        case 'average':
          return withDisabledExpr({ op: 'call', fn: 'avg', args: [inner, other] }, disabled);
        case 'max':
          return withDisabledExpr({ op: 'call', fn: 'max', args: [inner, other] }, disabled);
        case 'min':
          return withDisabledExpr({ op: 'call', fn: 'min', args: [inner, other] }, disabled);
        case 'blend':
          return withDisabledExpr(
            {
              op: 'call',
              fn: 'mix',
              args: [inner, other, paramToExpr(step.amount ?? 0.5)],
            },
            disabled,
          );
      }
      return inner;
    }
  }
}

function outputExpr(output: ChainOutput, inner: Expr): Expr {
  switch (output.kind) {
    case 'range':
      return {
        op: 'call',
        fn: 'map',
        args: [
          inner,
          { op: 'num', value: 0 },
          { op: 'num', value: 1 },
          paramToExpr(output.lo),
          paramToExpr(output.hi),
        ],
      };
    case 'gradient':
      return {
        op: 'call',
        fn: 'gradient',
        args: [inner],
        params: { stops: output.stops.map((stop) => ({ pos: stop.pos, color: { ...stop.color } })) },
      };
    case 'palette':
      return {
        op: 'call',
        fn: 'palette',
        args: [inner],
        params: { colors: output.colors.map((color) => ({ ...color })) },
      };
    case 'direct':
      return inner;
  }
}

/**
 * The persisted expression of a chain: the exact shapes chainTypes.ts lists.
 *
 * `toChain(fromChain(c))` gives back `c` (up to uids) and `fromChain(toChain(e))`
 * gives back `e` for every chain-shaped expression, with one documented exception:
 * a *last* `remap` step whose input range is already 0–1 writes the same expression
 * as an output range, so it reads back as the range it is equal to.
 */
export function fromChain(chain: Chain): Expr {
  let expr = sourceExpr(chain.source);
  for (const step of chain.steps) expr = stepExpr(step, expr);
  return outputExpr(chain.output, expr);
}

/* -------------------------------------------------------------------------- */
/* Per-step expressions, for the histograms of §6                             */
/* -------------------------------------------------------------------------- */

/**
 * The expression after every stage: `[source, after step 1, …, after the last, with
 * output]`, so a card's mini histogram is one row of this list.
 *
 * The list has `steps.length + 2` entries; the last one is the finished link.
 */
export function chainPrefixes(chain: Chain): Expr[] {
  const out: Expr[] = [sourceExpr(chain.source)];
  let current = out[0];
  for (const step of chain.steps) {
    current = stepExpr(step, current);
    out.push(current);
  }
  out.push(outputExpr(chain.output, current));
  return out;
}

/* -------------------------------------------------------------------------- */
/* Defaults (§6)                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The chain a new link starts at, with the defaults of §6 — the same table
 * `makeLink` in links.ts uses:
 *
 * - `color` from the colour channel: direct (no conversion needed)
 * - `color` from a number: a black → white gradient, which reads as grayscale
 * - `<number property>`: `map(X, 0, 1, lo, hi)` with the property's own range
 * - `'derived'`: a derived channel body, so no output mapping at all
 */
export function defaultChainFor(target: PropertyId | 'derived', source: ChainSource): Chain {
  if (target === 'derived') return { source, steps: [], output: { kind: 'direct' } };

  if (target === 'color') {
    const direct = source.kind === 'channel' && source.id === 'color';
    return {
      source,
      steps: [],
      output: direct
        ? { kind: 'direct' }
        : {
            kind: 'gradient',
            stops: [
              { pos: 0, color: { ...BLACK } },
              { pos: 1, color: { ...WHITE } },
            ],
          },
    };
  }

  const channel: ChannelId | null = source.kind === 'channel' ? source.id : null;
  const { lo, hi } = defaultRange(target, channel);
  return { source, steps: [], output: { kind: 'range', lo, hi } };
}

/* -------------------------------------------------------------------------- */
/* Immutable helpers                                                          */
/* -------------------------------------------------------------------------- */

/**
 * The step at `key` in the chain, or undefined.
 *
 * `key` is either a position in the top-level `steps` list, or the uid of a step
 * anywhere in the chain — combinations included (find by uid anywhere).
 */
export function stepAt(chain: Chain, index: number): Step | undefined;
export function stepAt(chain: Chain, uid: string): Step | undefined;
export function stepAt(chain: Chain, key: number | string): Step | undefined {
  if (typeof key === 'number') {
    const step = chain.steps[key];
    return step ?? undefined;
  }
  return findStepIn(chain, key);
}

/** Walk the chain and its sub-chains, depth first, in reading order. */
export function chainSteps(chain: Chain): Step[] {
  const out: Step[] = [];
  for (const step of chain.steps) {
    out.push(step);
    if (step.kind === 'combine') out.push(...chainSteps(step.other));
  }
  return out;
}

/**
 * `next` with the step uids of `prev` carried over, so a re-read chain keeps the
 * same React keys and the cards keep their open panels and focus.
 *
 * A step takes the uid of the step at the same position in `prev` when both
 * have the same kind; combinations do the same inside their `other` chain.
 * Steps with no match keep their own new uid.
 */
export function keepUids(prev: Chain, next: Chain): Chain {
  return {
    ...next,
    steps: next.steps.map((step, index) => {
      const old = prev.steps[index];
      if (!old || old.kind !== step.kind) return step;
      if (step.kind === 'combine' && old.kind === 'combine') {
        return { ...step, uid: old.uid, other: keepUids(old.other, step.other) };
      }
      return { ...step, uid: old.uid };
    }),
  };
}

/** The step with this uid, wherever it sits, or undefined. */
export function findStep(chain: Chain, uid: string): Step | undefined {
  return findStepIn(chain, uid);
}

function findStepIn(chain: Chain, uid: string): Step | undefined {
  for (const step of chain.steps) {
    if (step.uid === uid) return step;
    if (step.kind === 'combine') {
      const nested = findStepIn(step.other, uid);
      if (nested) return nested;
    }
  }
  return undefined;
}

/** Replace the step with this uid wherever it sits; a chain with no such step is returned as is. */
function mapStep(chain: Chain, uid: string, change: (step: Step) => Step): {
  chain: Chain;
  found: boolean;
} {
  let found = false;
  const steps: Step[] = [];
  for (const step of chain.steps) {
    if (step.uid === uid) {
      found = true;
      steps.push(change(step));
      continue;
    }
    if (step.kind === 'combine') {
      const nested = mapStep(step.other, uid, change);
      if (nested.found) {
        found = true;
        steps.push({ ...step, other: nested.chain });
        continue;
      }
    }
    steps.push(step);
  }
  return { chain: found ? { ...chain, steps } : chain, found };
}

/** Drop the step with this uid, wherever it sits. */
function withoutStep(chain: Chain, uid: string): { chain: Chain; found: boolean } {
  let found = false;
  const steps: Step[] = [];
  for (const step of chain.steps) {
    if (step.uid === uid) {
      found = true;
      continue;
    }
    if (step.kind === 'combine') {
      const nested = withoutStep(step.other, uid);
      if (nested.found) {
        found = true;
        steps.push({ ...step, other: nested.chain });
        continue;
      }
    }
    steps.push(step);
  }
  return { chain: found ? { ...chain, steps } : chain, found };
}

/** The position of a step in the top-level list, or −1. */
function topIndex(chain: Chain, key: number | string): number {
  if (typeof key === 'number') {
    return key >= 0 && key < chain.steps.length ? key : -1;
  }
  return chain.steps.findIndex((step) => step.uid === key);
}

/** Insert a step at `index` in the top-level list. The index is clamped, so -1 is the front. */
export function insertStep(chain: Chain, index: number, step: Step): Chain {
  const at = Math.max(0, Math.min(chain.steps.length, Math.round(index)));
  const steps = [...chain.steps];
  steps.splice(at, 0, step);
  return { ...chain, steps };
}

/** Remove the step at `index`, or with this uid anywhere in the chain. */
export function removeStep(chain: Chain, key: number | string): Chain {
  if (typeof key === 'string') return withoutStep(chain, key).chain;
  if (key < 0 || key >= chain.steps.length) return chain;
  return { ...chain, steps: chain.steps.filter((_, position) => position !== key) };
}

/**
 * Move a step inside the top-level list. Both keys may be a position or a uid.
 *
 * `to` is the position the step ends up at in the new list, so moving the first
 * step of three to 2 puts it last.
 */
export function moveStep(chain: Chain, from: number | string, to: number | string): Chain {
  const start = topIndex(chain, from);
  if (start < 0) return chain;

  let target: number;
  if (typeof to === 'number') {
    target = Math.round(to);
  } else {
    const at = topIndex(chain, to);
    // A uid target names a step of the old list: the moved step's own removal
    // shifts everything after it down by one.
    target = at < 0 ? chain.steps.length : at > start ? at - 1 : at;
  }

  const steps = [...chain.steps];
  const [moved] = steps.splice(start, 1);
  const end = Math.max(0, Math.min(steps.length, target));
  steps.splice(end, 0, moved);
  return { ...chain, steps };
}

/**
 * Patch the step with this uid, wherever it sits. `uid` and `kind` stay as they
 * were unless the patch changes them; `disabled: false` is dropped rather than
 * stored, so an enabled step is byte-identical to one that was never disabled.
 */
export function updateStep(chain: Chain, uid: string, patch: Partial<Step>): Chain {
  return mapStep(chain, uid, (step) => {
    const next = { ...step, ...patch, uid: step.uid } as Step;
    if (next.disabled !== true) delete next.disabled;
    return next;
  }).chain;
}

/** Flip the eye toggle of the step with this uid: a disabled step passes its input through. */
export function toggleStep(chain: Chain, uid: string): Chain {
  return mapStep(chain, uid, (step) => {
    const next = { ...step };
    if (next.disabled === true) delete next.disabled;
    else next.disabled = true;
    return next;
  }).chain;
}
