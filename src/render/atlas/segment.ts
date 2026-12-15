/**
 * Glyph splitting.
 *
 * A glyph set is a plain string in the document (rework-plan.md §4.6 keeps the
 * built-in charsets as presets), but one "character" is not always one code
 * point: an emoji with a skin-tone modifier, a flag, or a base letter plus a
 * combining mark all belong to one cell, and splitting them by code point would
 * draw half a glyph. So split on grapheme clusters, which is exactly the unit a
 * reader calls a character, and keep every one of them — including spaces, which
 * are a real and useful step in a density ramp.
 */

/** The pieces of `Intl.Segmenter` used here, typed locally: `lib` is ES2020. */
interface GraphemeSegmenter {
  segment(input: string): Iterable<{ segment: string }>;
}

type GraphemeSegmenterConstructor = new (
  locales?: string | string[],
  options?: { granularity?: 'grapheme' },
) => GraphemeSegmenter;

let cached: GraphemeSegmenter | null | undefined;

/**
 * One segmenter per module: building it is the expensive part, and grapheme
 * segmentation does not depend on the input. `null` when the runtime has no
 * `Intl.Segmenter`, so the fallback is picked once.
 */
function segmenter(): GraphemeSegmenter | null {
  if (cached !== undefined) return cached;
  const constructor = (Intl as unknown as { Segmenter?: GraphemeSegmenterConstructor }).Segmenter;
  cached =
    typeof constructor === 'function'
      ? new constructor(undefined, { granularity: 'grapheme' })
      : null;
  return cached;
}

/**
 * Split a glyph string into one entry per drawn glyph, in the given order.
 *
 * Without `Intl.Segmenter` (an old engine) this falls back to code points,
 * which is right for ASCII, block elements and braille, and wrong only for
 * composed emoji and combining marks.
 */
export function splitGlyphs(chars: string): string[] {
  if (chars === '') return [];
  const graphemes = segmenter();
  if (!graphemes) return Array.from(chars);
  const out: string[] = [];
  for (const part of graphemes.segment(chars)) out.push(part.segment);
  return out;
}
