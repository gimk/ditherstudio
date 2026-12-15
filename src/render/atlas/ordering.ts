/**
 * Glyph ordering, and the coverage scale a `choice` property maps over.
 *
 * A density ramp only works if the set is sorted by ink (rework-plan.md §4.6,
 * "auto ordering: coverage is measured by rendering each glyph, so any user
 * string is sorted dark → light automatically"). Users can opt out — "keep my
 * order" is a real preference for a set like ` .oO0` that is already deliberate —
 * but even then the coverage still has to be normalized, because the choice
 * property is a 0–1 number and needs to know where this set's lightest and
 * heaviest glyph sit.
 *
 * Pure and index-based: nothing is reordered, glyphs stay where the document put
 * them, and the returned indexes are what the atlas and the instance buffer use.
 */

export type GlyphOrderMode = 'coverage' | 'manual';

export interface GlyphOrder {
  /** Indexes into `glyphs`, in draw order, least ink first. */
  order: number[];
  /** Coverage rescaled so the lightest is 0 and the heaviest is 1, in `order`. */
  normalized: number[];
}

/** Spread below which coverage differences count as a tie. */
const EPSILON = 1e-9;

/**
 * Order a glyph set and normalize its coverage.
 *
 * - `'coverage'` sorts least ink first. Ties keep the user's order, so a set of
 *   equal-coverage glyphs is never shuffled into something unfamiliar.
 * - `'manual'` keeps the given order untouched; only the coverage is normalized.
 *
 * A set whose glyphs all have the same coverage (one glyph, or `  ` ) normalizes
 * to all zeros: with no spread there is nothing to spread across, and 0 keeps
 * every cell on the first glyph rather than splitting them arbitrarily.
 */
export function orderGlyphs(
  glyphs: string[],
  coverage: number[],
  mode: GlyphOrderMode,
): GlyphOrder {
  const count = glyphs.length;
  const values: number[] = [];
  for (let i = 0; i < count; i++) {
    const value = coverage[i];
    values.push(typeof value === 'number' && Number.isFinite(value) ? value : 0);
  }

  const order: number[] = [];
  for (let i = 0; i < count; i++) order.push(i);

  if (mode === 'coverage') {
    // Array.prototype.sort is stable, but the explicit index tiebreak keeps that
    // true whatever the engine does.
    order.sort((a, b) => values[a] - values[b] || a - b);
  }

  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }

  const spread = count > 0 ? max - min : 0;
  const normalized: number[] = [];
  for (const index of order) {
    normalized.push(spread > EPSILON ? (values[index] - min) / spread : 0);
  }

  return { order, normalized };
}
