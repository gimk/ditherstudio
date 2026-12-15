/**
 * Level 1 links (rework-plan.md §6, "Link (one click)"): the shape a property
 * takes when the user picks one channel from the source picker.
 *
 * Two persisted forms, on top of the `Expr` tree:
 *
 *   number property:  map(SRC, 0, 1, outLo, outHi)
 *   colour property:  color                         (direct, colour channel)
 *                     gradient(SRC, stops=[from, to])
 *
 * where `SRC` is `channel(id)` or `invert(channel(id))`.
 *
 * Everything here is pure and immutable: each setter returns a new `Expr`, and
 * anything that is not exactly one of those shapes reads as `null`, which the
 * inspector shows as "Custom formula" (§6, round-trip rule).
 *
 * Units are the document's: rotation in DEGREES, size as a multiple of the cell
 * (1 = the cell), opacity 0–1, colour as sRGB 0–1 (types.ts, §4.6).
 */

import type { ChannelId, Color, Expr, PropertyId } from '../document/types';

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
/* Defaults (§6)                                                             */
/* -------------------------------------------------------------------------- */

/**
 * The range a new number link starts at, in the property's own units.
 * §6: `size ← darkness` is 0 → 1.2, `rotation ← anything` is 0 → 360°,
 * `opacity ← anything` is 0 → 1. Properties the table does not name (width,
 * offset, stroke…) get the plain 0 → 1.
 */
export function defaultRange(prop: PropertyId, channel: ChannelId): { lo: number; hi: number } {
  if (prop === 'size') {
    return channel === 'darkness' || channel === 'brightness' ? { lo: 0, hi: 1.2 } : { lo: 0, hi: 1 };
  }
  if (prop === 'rotation') return { lo: 0, hi: 360 };
  if (prop === 'opacity') return { lo: 0, hi: 1 };
  return { lo: 0, hi: 1 };
}

/* -------------------------------------------------------------------------- */
/* Build                                                                     */
/* -------------------------------------------------------------------------- */

function numNode(value: number): Expr {
  return { op: 'num', value };
}

function channelNode(channel: ChannelId): Expr {
  return { op: 'channel', id: channel };
}

function sourceNode(channel: ChannelId, invert: boolean): Expr {
  return invert ? { op: 'call', fn: 'invert', args: [channelNode(channel)] } : channelNode(channel);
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

/** A new Level 1 link for `prop`, with the default mapping of §6. */
export function makeLink(prop: PropertyId, channel: ChannelId): Expr {
  if (prop === 'color') {
    // Colour from colour needs no conversion; a number channel goes through a
    // black → white gradient, which reads as grayscale.
    if (channel === 'color') return channelNode('color');
    return gradientNode(channelNode(channel), BLACK, WHITE);
  }
  const { lo, hi } = defaultRange(prop, channel);
  return mapNode(channelNode(channel), lo, hi);
}

/* -------------------------------------------------------------------------- */
/* Read                                                                      */
/* -------------------------------------------------------------------------- */

/** `map(...)` link: a number property driven by a channel through a range. */
export interface NumberLink {
  channel: ChannelId;
  invert: boolean;
  outLo: number;
  outHi: number;
}

/** `gradient(...)` link: a colour property driven by a number channel. */
export interface GradientLink {
  channel: ChannelId;
  invert: boolean;
  gradient: [Color, Color];
}

/** Direct `channel('color')`: a colour property following the cell colour. */
export interface DirectColorLink {
  channel: 'color';
  direct: true;
}

export type Level1Link = NumberLink | GradientLink | DirectColorLink;

export const isNumberLink = (link: Level1Link): link is NumberLink => 'outLo' in link;
export const isGradientLink = (link: Level1Link): link is GradientLink => 'gradient' in link;
export const isDirectColorLink = (link: Level1Link): link is DirectColorLink => 'direct' in link;

function readSource(expr: Expr | undefined): { channel: ChannelId; invert: boolean } | null {
  if (!expr) return null;
  if (expr.op === 'channel') return { channel: expr.id, invert: false };
  if (expr.op === 'call' && expr.fn === 'invert' && expr.args.length === 1) {
    const inner = expr.args[0];
    if (inner.op === 'channel') return { channel: inner.id, invert: true };
  }
  return null;
}

/** A stop colour as stored in `params.stops`, or null when it is not one. */
function readStopColor(value: unknown): Color | null {
  if (!value || typeof value !== 'object') return null;
  const c = value as Partial<Color>;
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (!ok(c.r) || !ok(c.g) || !ok(c.b)) return null;
  return { r: c.r, g: c.g, b: c.b, a: ok(c.a) ? c.a : 1 };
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
    const source = readSource(expr.args[0]);
    const inLo = expr.args[1];
    const inHi = expr.args[2];
    const outLo = expr.args[3];
    const outHi = expr.args[4];
    if (!source) return null;
    // The level 1 map is always from the channel's own 0–1 range.
    if (inLo.op !== 'num' || inLo.value !== 0) return null;
    if (inHi.op !== 'num' || inHi.value !== 1) return null;
    if (outLo.op !== 'num' || outHi.op !== 'num') return null;
    return {
      channel: source.channel,
      invert: source.invert,
      outLo: outLo.value,
      outHi: outHi.value,
    };
  }

  if (expr.fn === 'gradient') {
    const source = readSource(expr.args[0]);
    if (!source || expr.args.length !== 1) return null;
    const stops = expr.params?.stops;
    if (!Array.isArray(stops) || stops.length !== 2) return null;
    const colors: Color[] = [];
    for (const stop of stops) {
      if (!stop || typeof stop !== 'object') return null;
      const color = readStopColor((stop as { color?: unknown }).color);
      if (!color) return null;
      colors.push(color);
    }
    return { channel: source.channel, invert: source.invert, gradient: [colors[0], colors[1]] };
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* Setters — immutable                                                       */
/* -------------------------------------------------------------------------- */

/** Replace the channel a Level 1 link reads, keeping its step, range and colours. */
export function setChannel(expr: Expr, channel: ChannelId): Expr {
  const link = readLink(expr);
  if (!link) return expr;

  if (isDirectColorLink(link)) {
    // A colour property leaving the direct colour channel needs a gradient.
    return channel === 'color' ? expr : gradientNode(channelNode(channel), BLACK, WHITE);
  }

  if (isGradientLink(link)) {
    // The colour channel is already a colour: drop the gradient, stay honest.
    if (channel === 'color') return channelNode('color');
    const call = expr as Extract<Expr, { op: 'call' }>;
    return { ...call, args: [sourceNode(channel, link.invert), ...call.args.slice(1)] };
  }

  const call = expr as Extract<Expr, { op: 'call' }>;
  return { ...call, args: [sourceNode(channel, link.invert), ...call.args.slice(1)] };
}

/** Turn the source around (1 − x), or back. Only meaningful for number links and gradients. */
export function setInvert(expr: Expr, invert: boolean): Expr {
  const link = readLink(expr);
  if (!link || isDirectColorLink(link)) return expr;
  const call = expr as Extract<Expr, { op: 'call' }>;
  return { ...call, args: [sourceNode(link.channel, invert), ...call.args.slice(1)] };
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
