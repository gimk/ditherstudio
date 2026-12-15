/**
 * Glyph atlas: one single-channel signed distance field atlas per glyph set.
 *
 * Follows rework-plan.md §8 ("a single-channel SDF atlas generated in the
 * browser from the font"). Built once per character string and font, then
 * sampled by the glyph shader, which is the same shader path as the analytic
 * shapes — the only difference is where the distance comes from.
 *
 * Two decisions come from §4.6 ("glyphs are no longer tied to monospace advance
 * widths"):
 *
 * 1. **Each glyph is centered on its own ink box**, not on its advance width, so
 *    a narrow `|` and a wide `█` both sit in the middle of their cell and any
 *    font at all is usable.
 * 2. **One font size for the whole set**, fitted so the largest ink box fills the
 *    tile minus the SDF padding. Scaling every glyph by the same factor is what
 *    keeps the relative sizes inside a set: `#` still reads heavier than `.`
 *    because it is a heavier glyph, not because it was drawn bigger.
 *
 * Renders with `OffscreenCanvas` when it exists (a worker, the main thread) and
 * falls back to a DOM canvas, so the same code runs in the engine worker that
 * already reads pixels that way.
 */

import type { FontRef } from '../../core/document/types';
import { makeSdf } from './edt';
import { FALLBACK_FAMILY, fontString } from './fonts';

/** Default tile edge, in device pixels. Big enough for a 8 px SDF range inside. */
export const DEFAULT_TILE_PX = 64;

/** Default SDF range, in pixels. Sets how far from the edge the field is usable. */
export const DEFAULT_RANGE = 8;

/**
 * Atlas width limit. A single channel atlas of this width stays inside every
 * `MAX_TEXTURE_SIZE` in use (2048 covers the small ones), and rows keep growing
 * past that, so a set of any length still packs.
 */
export const MAX_ATLAS_WIDTH = 2048;

/**
 * Font size used to discover the relative ink sizes of a set. The final size is
 * this, scaled by how much of the tile the largest glyph has to fill.
 */
const REFERENCE_FONT_PX = 100;

/** Smallest useful font size: below this a glyph is a smudge, not a glyph. */
const MIN_FONT_PX = 1;

/**
 * Upper bound on the fitted size, in tiles. A set of one thin glyph (`-`, `_`)
 * would otherwise ask for a font thousands of pixels tall: correct per the
 * fitting rule, pointless to render, and slow. 16 tiles is far past any size a
 * real set reaches.
 */
const MAX_FONT_TILES = 16;

/** Ink box measurements for one glyph at one font size, in px. */
interface InkBox {
  /** Space left of the origin (positive: ink starts before the pen). */
  left: number;
  /** Space right of the origin. */
  right: number;
  /** Ink above the baseline. */
  ascent: number;
  /** Ink below the baseline. */
  descent: number;
  /** Ink width and height, never negative. */
  w: number;
  h: number;
}

/** One cell of the atlas. */
export interface AtlasGlyph {
  /** The glyph itself, as one grapheme cluster. */
  char: string;
  /** Tile origin in atlas pixels (top-left corner). */
  x: number;
  y: number;
  /** Ink fraction of the tile, 0–1, measured on the rendered alpha. */
  coverage: number;
  /** Ink box size inside the tile, in px, before the SDF. */
  inkW: number;
  inkH: number;
}

export interface GlyphAtlas {
  width: number;
  height: number;
  /** Single channel, row-major, one byte per pixel. Feed it as `R8`. */
  data: Uint8Array;
  tilePx: number;
  range: number;
  glyphs: AtlasGlyph[];
  /** The one font size all the glyphs were drawn at. */
  fontSizePx: number;
}

export interface BuildGlyphAtlasOptions {
  /** One entry per glyph to pack, in the order the caller wants them indexed. */
  glyphs: string[];
  /** Already passed through `ensureFont`. */
  font: FontRef;
  tilePx?: number;
  range?: number;
}

type Canvas2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/* -------------------------------------------------------------------------- */
/* Canvas                                                                     */
/* -------------------------------------------------------------------------- */

/** A 2D surface to draw glyphs on, from wherever this code happens to run. */
function createSurface(size: number): { ctx: Canvas2D } {
  if (typeof OffscreenCanvas === 'function') {
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('This browser cannot draw glyphs on an OffscreenCanvas.');
    return { ctx };
  }

  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('This browser cannot read glyph pixels from a canvas.');
    return { ctx };
  }

  throw new Error('Glyph atlases need a canvas, and this scope has none.');
}

/* -------------------------------------------------------------------------- */
/* Measurement                                                                */
/* -------------------------------------------------------------------------- */

function measureInk(ctx: Canvas2D, char: string): InkBox {
  const metrics = ctx.measureText(char);
  const left = metrics.actualBoundingBoxLeft || 0;
  const right = metrics.actualBoundingBoxRight || 0;
  const ascent = metrics.actualBoundingBoxAscent || 0;
  const descent = metrics.actualBoundingBoxDescent || 0;
  return {
    left,
    right,
    ascent,
    descent,
    w: Math.max(0, left + right),
    h: Math.max(0, ascent + descent),
  };
}

/**
 * The one font size for a set: the largest ink box of the set, scaled to fill
 * `availablePx`. Measuring at a reference size first keeps this to one pass per
 * glyph instead of a search.
 */
function fitFontSize(
  ctx: Canvas2D,
  glyphs: string[],
  family: string,
  availablePx: number,
): number {
  ctx.font = fontString(REFERENCE_FONT_PX, family);

  let widest = 0;
  let tallest = 0;
  for (const char of glyphs) {
    const ink = measureInk(ctx, char);
    if (ink.w > widest) widest = ink.w;
    if (ink.h > tallest) tallest = ink.h;
  }

  const largest = Math.max(widest, tallest);
  if (largest <= 0) return REFERENCE_FONT_PX;

  const fitted = (REFERENCE_FONT_PX * availablePx) / largest;
  const ceiling = MAX_FONT_TILES * availablePx;
  return Math.max(MIN_FONT_PX, Math.min(fitted, ceiling));
}

/* -------------------------------------------------------------------------- */
/* Rendering                                                                  */
/* -------------------------------------------------------------------------- */

interface RenderedTile {
  coverage: number;
  inkW: number;
  inkH: number;
  /** Signed distance tile, 0–255; absent when the SDF was not asked for. */
  sdf?: Uint8Array;
}

/**
 * Draw every glyph, centered on its ink box, and read back its alpha.
 *
 * A glyph with no ink at all (a space, an unsupported character in this font)
 * leaves the tile transparent, which is also the correct input for the SDF: an
 * empty tile becomes "fully outside", so a space renders as nothing instead of
 * as a bogus edge.
 */
function renderTiles(
  glyphs: string[],
  font: FontRef,
  tilePx: number,
  range: number,
  withSdf: boolean,
): { fontSizePx: number; tiles: RenderedTile[] } {
  const tile = Math.max(2, Math.floor(tilePx));
  const family = font.family?.trim() || FALLBACK_FAMILY;
  const { ctx } = createSurface(tile);

  const available = Math.max(1, tile - 2 * range);
  const fontSizePx = glyphs.length > 0 ? fitFontSize(ctx, glyphs, family, available) : REFERENCE_FONT_PX;
  ctx.font = fontString(fontSizePx, family);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';

  const pixels = tile * tile;
  const alpha = new Uint8ClampedArray(pixels);
  const tiles: RenderedTile[] = [];

  for (const char of glyphs) {
    const ink = measureInk(ctx, char);
    ctx.clearRect(0, 0, tile, tile);

    if (ink.w > 0 && ink.h > 0) {
      // Center the ink box, not the advance width (§4.6).
      const drawX = tile / 2 - (ink.right - ink.left) / 2;
      const drawY = tile / 2 + (ink.ascent - ink.descent) / 2;
      ctx.fillText(char, drawX, drawY);
    }

    const image = ctx.getImageData(0, 0, tile, tile).data;
    let sum = 0;
    for (let i = 0; i < pixels; i++) {
      const value = image[i * 4 + 3];
      alpha[i] = value;
      sum += value;
    }

    const rendered: RenderedTile = {
      coverage: sum / (255 * pixels),
      inkW: ink.w,
      inkH: ink.h,
    };
    if (withSdf) rendered.sdf = makeSdf(alpha, tile, tile, range);
    tiles.push(rendered);
  }

  return { fontSizePx, tiles };
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Measure how much ink each glyph puts on its tile, 0–1, without building an
 * SDF. This is what auto ordering needs, and it is much cheaper than a full
 * atlas: same rendering, no distance transform.
 *
 * `range` only affects the font size that fills the tile, so it must match the
 * range of the atlas the ordering will be used with; it defaults to the same
 * value `buildGlyphAtlas` uses.
 */
export function measureCoverage(
  glyphs: string[],
  font: FontRef,
  tilePx: number = DEFAULT_TILE_PX,
  range: number = DEFAULT_RANGE,
): number[] {
  return renderTiles(glyphs, font, tilePx, range, false).tiles.map((tile) => tile.coverage);
}

/**
 * Build the atlas for one glyph set.
 *
 * `font` must already be loaded — `await ensureFont(font)` — because everything
 * here is synchronous and a font that is still loading renders as its fallback,
 * which would bake the wrong shapes into the atlas.
 *
 * Glyphs keep their input order and their index: `glyphs[i]` is the tile of
 * input `i` even when the same character appears twice, so callers can map an
 * ordering (see `orderGlyphs`) straight onto the atlas without a second lookup.
 */
export function buildGlyphAtlas({
  glyphs,
  font,
  tilePx = DEFAULT_TILE_PX,
  range = DEFAULT_RANGE,
}: BuildGlyphAtlasOptions): GlyphAtlas {
  const tile = Math.max(2, Math.floor(tilePx));
  const { fontSizePx, tiles } = renderTiles(glyphs, font, tile, range, true);

  const count = glyphs.length;
  const columns = count === 0 ? 0 : Math.max(1, Math.min(count, Math.floor(MAX_ATLAS_WIDTH / tile)));
  const rows = columns === 0 ? 0 : Math.ceil(count / columns);
  const width = columns * tile;
  const height = rows * tile;

  // Unused cells of the last row read as "far outside", so a sampler that runs
  // off a tile sees empty space and not an edge.
  const data = new Uint8Array(width * height).fill(255);
  const placed: AtlasGlyph[] = [];

  for (let i = 0; i < count; i++) {
    const column = columns === 0 ? 0 : i % columns;
    const row = columns === 0 ? 0 : Math.floor(i / columns);
    const x = column * tile;
    const y = row * tile;
    const sdf = tiles[i].sdf;

    if (sdf) {
      for (let ty = 0; ty < tile; ty++) {
        const from = ty * tile;
        data.set(sdf.subarray(from, from + tile), (y + ty) * width + x);
      }
    }

    placed.push({
      char: glyphs[i],
      x,
      y,
      coverage: tiles[i].coverage,
      inkW: tiles[i].inkW,
      inkH: tiles[i].inkH,
    });
  }

  return { width, height, data, tilePx: tile, range, glyphs: placed, fontSizePx };
}
