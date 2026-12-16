/**
 * Derived channels (§4.5): user-named formulas shared by every layer.
 *
 * A derived channel is a `DerivedChannel { id, name, expr }` in the document. Uses
 * point at it by **id**, never by name, so renaming one cannot break a link; the
 * name is what the picker shows. Cycles are impossible to build through the UI
 * (the picker refuses a source that would close a loop) and are guarded here, so
 * an imported file cannot hang the engine either.
 *
 * The definition is a chain — `Q(SRC)`, with an optional invert — the same shape
 * a Level 1 link wraps around (links.ts). Everything in this module is pure.
 */

import type { DerivedChannel, Expr, Project, PropertyId, PropValue } from '../document/types';

/* -------------------------------------------------------------------------- */
/* Names                                                                     */
/* -------------------------------------------------------------------------- */

/** Longest name the sanitizer keeps. Long enough for a sentence, short enough to show. */
export const MAX_CHANNEL_NAME = 32;

/** The base name a channel gets when nothing usable was typed. */
export const FALLBACK_CHANNEL_NAME = 'channel';

/**
 * A name as it may be stored: letters, digits and underscore.
 *
 * Every other run of characters becomes one underscore, because a formula
 * (Phase 3) has to be able to write the name without quoting it, and because two
 * names that look the same on screen must not be two different things. Accents are
 * dropped rather than transliterated — "luminance brute" is a rename away.
 */
export function sanitizeChannelName(input: string): string {
  const ascii = input.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const cleaned = ascii
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, MAX_CHANNEL_NAME);
  if (cleaned === '') return '';
  // A name that starts with a digit reads like a number in a formula.
  return /^[0-9]/.test(cleaned) ? `${FALLBACK_CHANNEL_NAME}_${cleaned}` : cleaned;
}

/** The name to store for `desired`, given the other channels' names. */
export function uniqueChannelName(
  desired: string,
  channels: readonly DerivedChannel[],
  /** The channel being renamed: its own name does not count as taken. */
  exceptId?: string,
): string {
  const base = sanitizeChannelName(desired) || FALLBACK_CHANNEL_NAME;
  const taken = new Set(
    channels.filter((entry) => entry.id !== exceptId).map((entry) => entry.name.toLowerCase()),
  );
  if (!taken.has(base.toLowerCase())) return base;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${base}_${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base}_${channels.length + 1}`;
}

/** The default name for the next channel: `channel_1`, `channel_2`, … */
export function nextChannelName(channels: readonly DerivedChannel[]): string {
  const taken = new Set(channels.map((entry) => entry.name.toLowerCase()));
  for (let n = 1; n < 1000; n += 1) {
    const candidate = `${FALLBACK_CHANNEL_NAME}_${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${FALLBACK_CHANNEL_NAME}_${channels.length + 1}`;
}

/* -------------------------------------------------------------------------- */
/* References                                                                */
/* -------------------------------------------------------------------------- */

/** Every derived-channel id an expression reads, in the order it reads them. */
export function derivedRefs(expr: Expr, out: string[] = []): string[] {
  switch (expr.op) {
    case 'derived':
      out.push(expr.id);
      return out;
    case 'call':
      for (const arg of expr.args) derivedRefs(arg, out);
      return out;
    case 'binary':
      derivedRefs(expr.a, out);
      derivedRefs(expr.b, out);
      return out;
    case 'if':
      derivedRefs(expr.cond, out);
      derivedRefs(expr.then, out);
      derivedRefs(expr.else, out);
      return out;
    default:
      return out;
  }
}

/** True when `expr` reads the channel `id` anywhere inside it. */
export function referencesDerived(expr: Expr, id: string): boolean {
  return derivedRefs(expr).includes(id);
}

/**
 * The ids a channel's definition reads directly. An id with no channel behind it
 * stays in the list: the caller decides whether a dangling reference is an error.
 */
export function channelSources(
  channels: readonly DerivedChannel[],
  id: string,
): string[] {
  const channel = channels.find((entry) => entry.id === id);
  return channel ? derivedRefs(channel.expr) : [];
}

/**
 * Ids that must not be offered as a source when editing `editingId`: the channel
 * itself, and every channel that (transitively) reads it, because either would
 * close a loop.
 */
export function cycleIds(channels: readonly DerivedChannel[], editingId: string): string[] {
  const blocked = new Set<string>([editingId]);
  // Anything already reading the edited channel would close a loop, and so would
  // anything reading those, so walk the reverse edges to a fixed point.
  let changed = true;
  while (changed) {
    changed = false;
    for (const channel of channels) {
      if (blocked.has(channel.id)) continue;
      if (derivedRefs(channel.expr).some((ref) => blocked.has(ref))) {
        blocked.add(channel.id);
        changed = true;
      }
    }
  }
  return [...blocked];
}

/* -------------------------------------------------------------------------- */
/* Uses and deletion                                                         */
/* -------------------------------------------------------------------------- */

/** Deep copy with `{ op: 'derived', id }` replaced by `replacement` (or null, to drop it). */
function substitute(expr: Expr, id: string, replacement: Expr | null, depth = 0): Expr {
  if (depth > 32) return expr; // a cyclic file must not recurse forever.
  switch (expr.op) {
    case 'derived':
      return expr.id === id ? (replacement ?? expr) : expr;
    case 'call': {
      const args = expr.args.map((arg) => substitute(arg, id, replacement, depth + 1));
      return args.some((arg, index) => arg !== expr.args[index]) ? { ...expr, args } : expr;
    }
    case 'binary': {
      const a = substitute(expr.a, id, replacement, depth + 1);
      const b = substitute(expr.b, id, replacement, depth + 1);
      return a === expr.a && b === expr.b ? expr : { ...expr, a, b };
    }
    case 'if': {
      const cond = substitute(expr.cond, id, replacement, depth + 1);
      const then = substitute(expr.then, id, replacement, depth + 1);
      const otherwise = substitute(expr.else, id, replacement, depth + 1);
      return cond === expr.cond && then === expr.then && otherwise === expr.else
        ? expr
        : { ...expr, cond, then, else: otherwise };
    }
    default:
      return expr;
  }
}

export interface ChannelUse {
  /** Which property of the layer drives it. */
  prop: string;
  layerId: string;
}

/**
 * Where a channel is used: every property link of every layer, and a draw order
 * that sorts by a formula. The inspector counts these to warn before a delete.
 */
export function channelUses(project: Project, id: string): ChannelUse[] {
  const uses: ChannelUse[] = [];
  for (const grid of project.grids) {
    for (const content of grid.contents) {
      for (const [prop, value] of Object.entries(content.props)) {
        if (value && value.kind === 'link' && referencesDerived(value.expr, id)) {
          uses.push({ prop, layerId: content.id });
        }
      }
      if (content.order.by === 'value' && referencesDerived(content.order.expr, id)) {
        uses.push({ prop: 'order', layerId: content.id });
      }
    }
  }
  return uses;
}

/**
 * Remove a channel from the project, replacing every use with its definition.
 *
 * This is what makes a delete safe rather than destructive: the link keeps
 * doing what it did, it just carries the formula inline from now on. Channels
 * that read the deleted one are rewritten the same way, so nothing keeps a
 * dangling reference.
 */
export function deleteChannel(project: Project, id: string): Project {
  const channel = project.channels.find((entry) => entry.id === id);
  if (!channel) return project;

  const replaceIn = (expr: Expr): Expr => substitute(expr, id, channel.expr);

  return {
    ...project,
    channels: project.channels
      .filter((entry) => entry.id !== id)
      .map((entry) =>
        referencesDerived(entry.expr, id) ? { ...entry, expr: replaceIn(entry.expr) } : entry,
      ),
    grids: project.grids.map((grid) => ({
      ...grid,
      contents: grid.contents.map((content) => ({
        ...content,
        props: replaceInProps(content.props, replaceIn),
        order:
          content.order.by === 'value'
            ? { ...content.order, expr: replaceIn(content.order.expr) }
            : content.order,
      })),
    })),
  };
}

/** Rewrite every link of a property map through `replaceIn`. */
export function replaceInProps(
  props: Partial<Record<PropertyId, PropValue>>,
  replaceIn: (expr: Expr) => Expr,
): Partial<Record<PropertyId, PropValue>> {
  const out: Partial<Record<PropertyId, PropValue>> = {};
  for (const key of Object.keys(props) as PropertyId[]) {
    const value = props[key];
    out[key] = value && value.kind === 'link' ? { ...value, expr: replaceIn(value.expr) } : value;
  }
  return out;
}
