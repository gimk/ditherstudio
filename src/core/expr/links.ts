/**
 * Level 1 links (rework-plan.md §6, "Link (one click)"): the shape a property
 * takes when the user picks one source from the picker.
 *
 * Two persisted forms, on top of the `Expr` tree:
 *
 *   number property:  map(Q(SRC), 0, 1, outLo, outHi)
 *   colour property:  color                         (direct, colour channel)
 *                     gradient(Q(SRC), stops=[from, to])
 *
 * where
 *
 *   SRC = channel(id) | derived(id) | invert(channel(id) | derived(id))
 *   Q   = absent | steps(<SRC>, n) | dither(<SRC>, algorithm, levels, params)
 *
 * `Q` is the §5.1 quantize stage: posterize (`steps`) or spatial dither. It sits
 * between the source and the output mapping, so a dither changes which tone a
 * cell lands on and the range still maps 0–1 to the property's units. Exactly the
 * persisted shapes the expression engine evaluates:
 *
 *   steps:  { op: 'call', fn: 'steps',  args: [X], params: { n } }
 *   dither: { op: 'call', fn: 'dither', args: [X],
 *             params: { algorithm, levels, ...DitherParams } }
 *
 * A derived channel stores the same chain without the output mapping — `Q(SRC)`
 * — because it is a value, not a property (derivedChannels.ts, §4.5).
 *
 * Everything here is pure and immutable: each setter returns a new `Expr`, and
 * anything that is not exactly one of those shapes reads as `null`, which the
 * inspector shows as "Custom formula" (§6, round-trip rule).
 *
 * Units are the document's: rotation in DEGREES, size as a multiple of the cell
 * (1 = the cell), opacity 0–1, colour as sRGB 0–1 (types.ts, §4.6).
 */

import type { ChannelId, Color, DerivedChannel, Expr, PropertyId } from '../document/types';
import type { DitherAlgorithm, DitherParams } from '../dither/types';

/* -------------------------------------------------------------------------- */
/* Picker groups (§6: plain names, grouped)                                   */
/* -------------------------------------------------------------------------- */

export interface ChannelGroup {
  group: string;
  /** Channels of this group offered in the Level 1 picker. */
  channels: ChannelId[];
}

export const LINK_CHANNEL_GROUPS: readonly ChannelGroup[] = [
  { group: 'Light', channels: ['brightness', 'darkness'] },
  { group: 'Color', channels: ['color', 'red', 'green', 'blue', 'hue', 'saturation'] },
  { group: 'Position', channels: ['x', 'y', 'distanceToCenter', 'angleToCenter'] },
  { group: 'Random', channels: ['random'] },
];

const CHANNEL_LABELS: Record<string, string> = {
  color: 'Color',
  red: 'Red',
  green: 'Green',
  blue: 'Blue',
  alpha: 'Alpha',
  brightness: 'Brightness',
  darkness: 'Darkness',
  hue: 'Hue',
  saturation: 'Saturation',
  chroma: 'Chroma',
  cyan: 'Cyan',
  magenta: 'Magenta',
  yellow: 'Yellow',
  black: 'Black',
  detail: 'Detail',
  edge: 'Edges',
  edgeAngle: 'Edge direction',
  x: 'X',
  y: 'Y',
  row: 'Row',
  col: 'Column',
  index: 'Index',
  distanceToCenter: 'Distance to center',
  angleToCenter: 'Angle to center',
  random: 'Random',
  noise: 'Noise',
  coverage: 'Coverage',
};

export function channelLabel(id: ChannelId): string {
  return CHANNEL_LABELS[id] ?? id;
}

export const BLACK: Color = { r: 0, g: 0, b: 0, a: 1 };
export const WHITE: Color = { r: 1, g: 1, b: 1, a: 1 };

/* -------------------------------------------------------------------------- */
/* Sources: a raw channel or a derived channel (§4.5)                        */
/* -------------------------------------------------------------------------- */

/** A raw sampled channel. */
export interface ChannelSource {
  channel: ChannelId;
}

/** A user-defined channel (`{ op: 'derived', id }`), named in "Your channels". */
export interface DerivedSource {
  derived: string;
}

export type LinkSource = ChannelSource | DerivedSource;

export const isDerivedSource = (source: LinkSource): source is DerivedSource =>
  'derived' in source;

/**
 * The label the inspector shows for a source: the plain channel name, or the
 * name the user gave their channel. An id whose channel is gone (a deleted one,
 * a hand-edited file) still reads as its id rather than disappearing.
 */
export function sourceLabel(
  source: LinkSource,
  channels: readonly DerivedChannel[] = [],
): string {
  if (!isDerivedSource(source)) return channelLabel(source.channel);
  const found = channels.find((entry) => entry.id === source.derived);
  return found ? found.name : source.derived;
}

/* -------------------------------------------------------------------------- */
/* Quantize: the stage between the source and the mapping (§5.1)             */
/* -------------------------------------------------------------------------- */

/** `steps(x, n)`: posterize into `n` levels (rework-plan.md §5.1). */
export interface StepsQuantize {
  kind: 'steps';
  n: number;
}

/** `dither(x, algorithm, levels, params)`: spatial dither (§5.1). */
export interface DitherQuantize {
  kind: 'dither';
  algorithm: DitherAlgorithm;
  levels: number;
  params: DitherParams;
}

export type Quantize = StepsQuantize | DitherQuantize;

export const isStepsQuantize = (quantize: Quantize): quantize is StepsQuantize =>
  quantize.kind === 'steps';

export const isDitherQuantize = (quantize: Quantize): quantize is DitherQuantize =>
  quantize.kind === 'dither';

/**
 * Bounds of the two quantize stages, in one place so the control and the readers
 * agree. `dither` levels above the glyph count of a set stop being useful, but
 * the cap is the same as `steps`: a build-time limit, not a rule of the language.
 */
export const QUANTIZE_LIMITS = {
  steps: { min: 2, max: 64, fallback: 4 },
  dither: { min: 2, max: 64, fallback: 4, algorithm: 'atkinson' as DitherAlgorithm },
} as const;

/* -------------------------------------------------------------------------- */
/* Defaults (§6)                                                             */
/* -------------------------------------------------------------------------- */

/**
 * The range a new number link starts at, in the property's own units.
 * §6: `size ← darkness` is 0 → 1.2, `rotation ← anything` is 0 → 360°,
 * `opacity ← anything` is 0 → 1, `choice` maps 0 → 1 onto the ordered set.
 * Properties the table does not name (width, offset, stroke…) get 0 → 1.
 */
export function defaultRange(
  prop: PropertyId,
  channel: ChannelId | null,
): { lo: number; hi: number } {
  if (prop === 'size') {
    return channel === 'darkness' || channel === 'brightness' ? { lo: 0, hi: 1.2 } : { lo: 0, hi: 1 };
  }
  if (prop === 'rotation') return { lo: 0, hi: 360 };
  if (prop === 'opacity') return { lo: 0, hi: 1 };
  // Counts and widths in their own units: a 0–1 range would give a star 3 points
  // and a stroke a fraction of a pixel.
  if (prop === 'points' || prop === 'sides') return { lo: 3, hi: 12 };
  if (prop === 'strokeWidth') return { lo: 0, hi: 4 };
  return { lo: 0, hi: 1 };
}

/* -------------------------------------------------------------------------- */
/* Build                                                                     */
/* -------------------------------------------------------------------------- */

function numNode(value: number): Expr {
  return { op: 'num', value };
}

export function sourceNode(source: LinkSource): Expr {
  return isDerivedSource(source)
    ? { op: 'derived', id: source.derived }
    : { op: 'channel', id: source.channel };
}

/** The source read through the invert step, when it is on: `invert(SRC)`. */
function invertedNode(source: LinkSource, invert: boolean): Expr {
  return invert ? { op: 'call', fn: 'invert', args: [sourceNode(source)] } : sourceNode(source);
}

function quantizeNode(quantize: Quantize, inner: Expr): Expr {
  if (isStepsQuantize(quantize)) {
    return { op: 'call', fn: 'steps', args: [inner], params: { n: quantize.n } };
  }
  return {
    op: 'call',
    fn: 'dither',
    args: [inner],
    params: { algorithm: quantize.algorithm, levels: quantize.levels, ...quantize.params },
  };
}

function mapNode(source: Expr, lo: number, hi: number): Expr {
  return { op: 'call', fn: 'map', args: [source, numNode(0), numNode(1), numNode(lo), numNode(hi)] };
}

function gradientNode(source: Expr, from: Color, to: Color): Expr {
  return {
    op: 'call',
    fn: 'gradient',
    args: [source],
    params: { stops: [{ pos: 0, color: from }, { pos: 1, color: to }] },
  };
}

/**
 * A new Level 1 link for `prop`, with the default mapping of §6.
 *
 * `source` takes a bare channel id — the one-click case — or any picker source,
 * so a derived channel makes a link without going through an intermediate step.
 */
export function makeLink(prop: PropertyId, source: ChannelId | LinkSource): Expr {
  const resolved: LinkSource = typeof source === 'string' ? { channel: source } : source;
  if (prop === 'color') {
    // Colour from colour needs no conversion; a number source goes through a
    // black → white gradient, which reads as grayscale.
    if (!isDerivedSource(resolved) && resolved.channel === 'color') {
      return sourceNode({ channel: 'color' });
    }
    return gradientNode(writeChain({ source: resolved, invert: false }), BLACK, WHITE);
  }
  const channel = isDerivedSource(resolved) ? null : resolved.channel;
  const { lo, hi } = defaultRange(prop, channel);
  return mapNode(writeChain({ source: resolved, invert: false }), lo, hi);
}

/* -------------------------------------------------------------------------- */
/* Read                                                                      */
/* -------------------------------------------------------------------------- */

/** A source, its invert and its quantize: everything a property link wraps. */
export interface SourceChain {
  source: LinkSource;
  invert: boolean;
  /** Absent: the source passes straight into the mapping. */
  quantize?: Quantize;
}

/** `map(...)` link: a number property driven by a source through a range. */
export interface NumberLinkChannel {
  channel: ChannelId;
  /** Never set on a channel link; present so the two sources discriminate. */
  derived?: never;
  invert: boolean;
  quantize?: Quantize;
  outLo: number;
  outHi: number;
}

export interface NumberLinkDerived {
  derived: string;
  channel?: never;
  invert: boolean;
  quantize?: Quantize;
  outLo: number;
  outHi: number;
}

export type NumberLink = NumberLinkChannel | NumberLinkDerived;

/** `gradient(...)` link: a colour property driven by a number source. */
export interface GradientLinkChannel {
  channel: ChannelId;
  derived?: never;
  invert: boolean;
  quantize?: Quantize;
  gradient: [Color, Color];
}

export interface GradientLinkDerived {
  derived: string;
  channel?: never;
  invert: boolean;
  quantize?: Quantize;
  gradient: [Color, Color];
}

export type GradientLink = GradientLinkChannel | GradientLinkDerived;

/** Direct `channel('color')`: a colour property following the cell colour. */
export interface DirectColorLink {
  channel: 'color';
  direct: true;
}

export type Level1Link = NumberLink | GradientLink | DirectColorLink;

export const isNumberLink = (link: Level1Link): link is NumberLink => 'outLo' in link;
export const isGradientLink = (link: Level1Link): link is GradientLink => 'gradient' in link;
export const isDirectColorLink = (link: Level1Link): link is DirectColorLink => 'direct' in link;

/** True when a link reads a derived channel rather than a raw one. */
export const isDerivedLink = (
  link: Level1Link,
): link is NumberLinkDerived | GradientLinkDerived =>
  !isDirectColorLink(link) && link.derived !== undefined;

/** The source of a link, in picker form. */
export function linkSource(link: NumberLink | GradientLink): LinkSource {
  return link.derived !== undefined ? { derived: link.derived } : { channel: link.channel };
}

/** The chain a link reads, for the editors that change one stage at a time. */
export function linkChain(link: NumberLink | GradientLink): SourceChain {
  return link.quantize
    ? { source: linkSource(link), invert: link.invert, quantize: link.quantize }
    : { source: linkSource(link), invert: link.invert };
}

/** A bare `channel(id)` / `derived(id)` node, or null. */
function readSourceNode(expr: Expr): LinkSource | null {
  if (expr.op === 'channel') return { channel: expr.id };
  if (expr.op === 'derived') return { derived: expr.id };
  return null;
}

/** `SRC` or `invert(SRC)` — no quantize stage. */
function readSourceStep(expr: Expr | undefined): { source: LinkSource; invert: boolean } | null {
  if (!expr) return null;
  const direct = readSourceNode(expr);
  if (direct) return { source: direct, invert: false };
  if (expr.op === 'call' && expr.fn === 'invert' && expr.args.length === 1) {
    const inner = readSourceNode(expr.args[0]);
    if (inner) return { source: inner, invert: true };
  }
  return null;
}

/**
 * Read a `steps` or `dither` call as a quantize stage, or null.
 *
 * The algorithm is kept as written: an id this build does not know still round
 * trips, and the picker shows its own fallback for it. Anything else about the
 * params is passed through untouched, so a parameter added later survives a save
 * and a reload.
 */
export function readQuantize(expr: Expr | undefined | null): Quantize | null {
  if (!expr || expr.op !== 'call' || expr.args.length !== 1) return null;
  const params = expr.params;
  if (!params) return null;

  if (expr.fn === 'steps') {
    const n = params.n;
    return typeof n === 'number' && Number.isFinite(n) ? { kind: 'steps', n } : null;
  }

  if (expr.fn === 'dither') {
    const algorithm = params.algorithm;
    const levels = params.levels;
    if (typeof algorithm !== 'string' || algorithm === '') return null;
    if (typeof levels !== 'number' || !Number.isFinite(levels)) return null;
    const rest: Record<string, unknown> = { ...params };
    delete rest.algorithm;
    delete rest.levels;
    return { kind: 'dither', algorithm: algorithm as DitherAlgorithm, levels, params: rest as DitherParams };
  }

  return null;
}

/**
 * Read `Q(SRC)`: a source, an optional invert and an optional quantize stage.
 * This is a whole derived channel definition (§4.5), and the inner half of a
 * Level 1 property link.
 */
export function readChain(expr: Expr | undefined | null): SourceChain | null {
  if (!expr) return null;
  const quantize = readQuantize(expr);
  if (quantize) {
    const inner = readSourceStep(expr.op === 'call' ? expr.args[0] : undefined);
    if (!inner) return null;
    return { source: inner.source, invert: inner.invert, quantize };
  }
  return readSourceStep(expr);
}

/** The persisted expression of a chain: `Q(SRC)`, `invert(SRC)` or `SRC`. */
export function writeChain(chain: SourceChain): Expr {
  const inner = invertedNode(chain.source, chain.invert);
  return chain.quantize ? quantizeNode(chain.quantize, inner) : inner;
}

/** A stop colour as stored in `params.stops`, or null when it is not one. */
function readStopColor(value: unknown): Color | null {
  if (!value || typeof value !== 'object') return null;
  const c = value as Partial<Color>;
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (!ok(c.r) || !ok(c.g) || !ok(c.b)) return null;
  return { r: c.r, g: c.g, b: c.b, a: ok(c.a) ? c.a : 1 };
}

/** The two gradient colours of a `gradient(...)` call, or null. */
function readStops(expr: Extract<Expr, { op: 'call' }>): [Color, Color] | null {
  const stops = expr.params?.stops;
  if (!Array.isArray(stops) || stops.length !== 2) return null;
  const colors: Color[] = [];
  for (const stop of stops) {
    if (!stop || typeof stop !== 'object') return null;
    const color = readStopColor((stop as { color?: unknown }).color);
    if (!color) return null;
    colors.push(color);
  }
  return [colors[0], colors[1]];
}

/** Read the Level 1 shape of an expression, or null when it is anything else. */
export function readLink(expr: Expr | undefined | null): Level1Link | null {
  if (!expr) return null;

  if (expr.op === 'channel') {
    return expr.id === 'color' ? { channel: 'color', direct: true } : null;
  }

  if (expr.op !== 'call') return null;

  if (expr.fn === 'map') {
    if (expr.args.length !== 5) return null;
    const chain = readChain(expr.args[0]);
    const inLo = expr.args[1];
    const inHi = expr.args[2];
    const outLo = expr.args[3];
    const outHi = expr.args[4];
    if (!chain) return null;
    // The level 1 map is always from the source's own 0–1 range.
    if (inLo.op !== 'num' || inLo.value !== 0) return null;
    if (inHi.op !== 'num' || inHi.value !== 1) return null;
    if (outLo.op !== 'num' || outHi.op !== 'num') return null;
    const range = { outLo: outLo.value, outHi: outHi.value };
    const step = chain.quantize ? { quantize: chain.quantize } : {};
    return isDerivedSource(chain.source)
      ? { derived: chain.source.derived, invert: chain.invert, ...step, ...range }
      : { channel: chain.source.channel, invert: chain.invert, ...step, ...range };
  }

  if (expr.fn === 'gradient') {
    if (expr.args.length !== 1) return null;
    const chain = readChain(expr.args[0]);
    const colors = readStops(expr);
    if (!chain || !colors) return null;
    const step = chain.quantize ? { quantize: chain.quantize } : {};
    return isDerivedSource(chain.source)
      ? { derived: chain.source.derived, invert: chain.invert, ...step, gradient: colors }
      : { channel: chain.source.channel, invert: chain.invert, ...step, gradient: colors };
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* Setters — immutable                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Replace the chain inside a `map(...)` or `gradient(...)` link, keeping every
 * other argument (the output range, the gradient colours) as it was.
 */
function withChain(expr: Expr, update: (chain: SourceChain) => SourceChain): Expr {
  const link = readLink(expr);
  if (!link || isDirectColorLink(link)) return expr;
  const call = expr as Extract<Expr, { op: 'call' }>;
  return { ...call, args: [writeChain(update(linkChain(link))), ...call.args.slice(1)] };
}

/**
 * Replace the source a Level 1 link reads, keeping its invert, quantize, range and
 * colours. A colour property that leaves the direct colour channel needs a
 * gradient, and a gradient that arrives on the colour channel drops it.
 */
export function setSource(expr: Expr, source: LinkSource): Expr {
  const link = readLink(expr);
  if (!link) return expr;

  if (isDirectColorLink(link)) {
    if (!isDerivedSource(source) && source.channel === 'color') return expr;
    return gradientNode(writeChain({ source, invert: false }), BLACK, WHITE);
  }

  if (isGradientLink(link) && !isDerivedSource(source) && source.channel === 'color') {
    return sourceNode({ channel: 'color' });
  }

  return withChain(expr, (chain) => ({ ...chain, source }));
}

/**
 * Replace the channel a Level 1 link reads. Kept as a thin name for
 * `setSource(expr, { channel })`, because that is what the raw-channel callers
 * mean and what the picker used before derived channels existed.
 */
export function setChannel(expr: Expr, channel: ChannelId): Expr {
  return setSource(expr, { channel });
}

/** Turn the source around (1 − x), or back. Only meaningful for number links and gradients. */
export function setInvert(expr: Expr, invert: boolean): Expr {
  return withChain(expr, (chain) => ({ ...chain, invert }));
}

/**
 * Add, change or remove the quantize stage. `undefined` passes the source
 * straight into the mapping again. Ignored on any other shape — a direct colour
 * link has no number to quantize.
 */
export function setQuantize(expr: Expr, quantize: Quantize | undefined): Expr {
  return withChain(expr, (chain) =>
    quantize
      ? { source: chain.source, invert: chain.invert, quantize }
      : { source: chain.source, invert: chain.invert },
  );
}

/** Change the output range of a number link. Ignored on any other shape. */
export function setRange(expr: Expr, lo: number, hi: number): Expr {
  const link = readLink(expr);
  if (!link || !isNumberLink(link)) return expr;
  const call = expr as Extract<Expr, { op: 'call' }>;
  const args = [...call.args];
  args[3] = numNode(lo);
  args[4] = numNode(hi);
  return { ...call, args };
}

/** Change the two colours of a gradient link. Ignored on any other shape. */
export function setGradient(expr: Expr, from: Color, to: Color): Expr {
  const link = readLink(expr);
  if (!link || !isGradientLink(link)) return expr;
  const call = expr as Extract<Expr, { op: 'call' }>;
  return {
    ...call,
    params: { ...call.params, stops: [{ pos: 0, color: from }, { pos: 1, color: to }] },
  };
}
