/**
 * Glyph content defaults (§4.6).
 *
 * A glyph set is three fields plus a type tag: the characters, the font and the
 * order rule. This module holds the defaults and the one derived number both the
 * panel and the recipes need — the item count of the set, which is what a `choice`
 * quantize stage should default to.
 *
 * Kept out of the panel so a recipe can build a glyph content without importing a
 * React component, and out of normalize.ts so the two cannot drift.
 */

import type { ContentSpec, FontRef } from '../document/types';
import { charsetChars, DEFAULT_CHARSET_ID } from './charsets';
import { splitGlyphs } from '../../render/atlas/segment';

/** The `glyphs` member of the content union. */
export type GlyphContent = Extract<ContentSpec, { type: 'glyphs' }>;

/** The face the app ships, and the one the ASCII look is drawn with. */
export const DEFAULT_GLYPH_FONT: FontRef = { family: 'JuliaMono' };

/** Sort dark → light by measured ink coverage, not by the order typed. */
export const DEFAULT_GLYPH_ORDER: GlyphContent['order'] = 'coverage';

/** The characters a new glyph set starts with: the classic density ramp. */
export const DEFAULT_GLYPH_CHARS: string = charsetChars(DEFAULT_CHARSET_ID);

/** A glyph content with the defaults of §4.6. */
export function makeGlyphContent(chars: string = DEFAULT_GLYPH_CHARS): GlyphContent {
  return {
    type: 'glyphs',
    chars,
    font: { ...DEFAULT_GLYPH_FONT },
    order: DEFAULT_GLYPH_ORDER,
  };
}

/**
 * The item count of a glyph set, clamped to the quantize range 2–64.
 *
 * `choice` maps 0 → 1 onto the ordered set, so the useful number of dither levels
 * is one per glyph: fewer loses tones, more picks the same glyph twice. Clamping
 * keeps a one-glyph set and a hundred-glyph set both inside the control's range.
 */
export function glyphLevels(content: GlyphContent): number {
  const count = splitGlyphs(content.chars).length;
  return Math.max(2, Math.min(64, count));
}
