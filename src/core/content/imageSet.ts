/**
 * Image-set content (rework-plan.md §4.6 "Images (mosaic)"): the pure part.
 *
 * An image set reaches the GPU as one square thumbnail per image, all the same
 * size, one per layer of a texture array (§8). This module holds what does not
 * need a DOM:
 *
 * - the thumbnail geometry: an image is scaled to fit the square, centred, and
 *   the empty band around it is filled by **repeating the edge pixels** outward,
 *   so linear filtering and mipmaps never pull a dark fringe into a tile edge;
 * - the colour features matching reads: the mean colour in OKLab, averaged in
 *   linear light (as sampling does, §4.4), once over the centre square (what a
 *   `fill` cell of aspect 1 shows) and once over the whole image (what `fit`
 *   shows);
 * - the set order: by brightness, or as imported.
 *
 * Decoding and drawing the thumbnails is in `src/assets/imageSetAnalysis.ts`.
 */

import type { ContentSpec } from '../document/types';
import { DEFAULT_IMAGE_VARIETY } from '../document/normalize';
import { linearRgbToOklab, makeOklab, SRGB8_TO_LINEAR } from '../sampling/color';

/** The `images` member of the content union. */
export type ImageContent = Extract<ContentSpec, { type: 'images' }>;

/**
 * Thumbnail edge in pixels: 128, the plan's interactive size (§4.6). Mipmapped
 * on the GPU, so a small cell reads a small level, not an aliased 128 px one.
 */
export const THUMB_SIZE = 128;

/**
 * Most images one set holds.
 *
 * One texture-array layer per image, and WebGL2 only promises 256 layers; real
 * GPUs give 2048. At 128 px with mipmaps, 1024 images take about 85 MB of
 * texture memory, which is the real limit.
 */
export const MAX_SET_IMAGES = 1024;

/**
 * What the instances stage needs of a set: its colours, not its pixels. The
 * pixels stay with the renderer, on the main thread.
 */
export interface ImageSetColors {
  count: number;
  /** OKLab `l, a, b` per image, over the centre square (`fill`). */
  labFill: Float32Array;
  /** OKLab `l, a, b` per image, over the whole image (`fit`). */
  labFit: Float32Array;
}

/** An image content with the defaults of §4.6 and §4.7. */
export function makeImageContent(setId = ''): ImageContent {
  return {
    type: 'images',
    setId,
    fit: 'fill',
    order: 'brightness',
    pick: 'match',
    variety: DEFAULT_IMAGE_VARIETY,
    matchDither: 0,
  };
}

/* -------------------------------------------------------------------------- */
/* Thumbnail geometry                                                         */
/* -------------------------------------------------------------------------- */

/** Where the image sits inside its square thumbnail, in pixels. */
export interface ContentRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The rectangle an image of `aspect` (width / height) takes in a square of
 * `size`: as large as fits, centred, at least one pixel on each side.
 */
export function contentRect(aspect: number, size: number): ContentRect {
  const safe = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  let w = size;
  let h = size;
  if (safe >= 1) h = Math.max(1, Math.min(size, Math.round(size / safe)));
  else w = Math.max(1, Math.min(size, Math.round(size * safe)));
  return { x: Math.floor((size - w) / 2), y: Math.floor((size - h) / 2), w, h };
}

/**
 * Fill the band around `rect` with the nearest edge pixel, in place.
 *
 * The shader only ever shows the content rectangle, but linear filtering reads
 * half a texel past it and every mip level reads further. With the band left
 * transparent black, every tile would get a dark rim at small sizes.
 */
export function padThumbnail(rgba: Uint8Array | Uint8ClampedArray, size: number, rect: ContentRect): void {
  const x0 = rect.x;
  const y0 = rect.y;
  const x1 = rect.x + rect.w - 1;
  const y1 = rect.y + rect.h - 1;
  for (let y = 0; y < size; y += 1) {
    const sy = y < y0 ? y0 : y > y1 ? y1 : y;
    const inRow = sy === y;
    for (let x = 0; x < size; x += 1) {
      const sx = x < x0 ? x0 : x > x1 ? x1 : x;
      if (inRow && sx === x) continue;
      const to = (y * size + x) * 4;
      const from = (sy * size + sx) * 4;
      rgba[to] = rgba[from];
      rgba[to + 1] = rgba[from + 1];
      rgba[to + 2] = rgba[from + 2];
      rgba[to + 3] = rgba[from + 3];
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Features                                                                   */
/* -------------------------------------------------------------------------- */

/** Mean colours of one thumbnail, OKLab. */
export interface ThumbnailFeatures {
  /** The centre square of the content: what a square `fill` cell shows. */
  fill: { l: number; a: number; b: number };
  /** The whole content rectangle: what a `fit` cell shows. */
  fit: { l: number; a: number; b: number };
}

/**
 * Mean OKLab colour over a rectangle of an sRGB thumbnail, alpha-weighted, in
 * linear light. A fully transparent rectangle reads as mid grey, so a blank
 * PNG still has a place in the set rather than NaN.
 */
function meanLab(
  rgba: Uint8Array | Uint8ClampedArray,
  size: number,
  rect: ContentRect,
): { l: number; a: number; b: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  let weight = 0;
  for (let y = rect.y; y < rect.y + rect.h; y += 1) {
    for (let x = rect.x; x < rect.x + rect.w; x += 1) {
      const i = (y * size + x) * 4;
      const alpha = rgba[i + 3] / 255;
      if (alpha <= 0) continue;
      r += SRGB8_TO_LINEAR[rgba[i]] * alpha;
      g += SRGB8_TO_LINEAR[rgba[i + 1]] * alpha;
      b += SRGB8_TO_LINEAR[rgba[i + 2]] * alpha;
      weight += alpha;
    }
  }
  if (weight <= 0) {
    const grey = SRGB8_TO_LINEAR[128];
    const lab = linearRgbToOklab(grey, grey, grey, makeOklab());
    return { l: lab.l, a: lab.a, b: lab.b };
  }
  const lab = linearRgbToOklab(r / weight, g / weight, b / weight, makeOklab());
  return { l: lab.l, a: lab.a, b: lab.b };
}

/** The centre square of a content rectangle. */
export function centreSquare(rect: ContentRect): ContentRect {
  const side = Math.min(rect.w, rect.h);
  return {
    x: rect.x + Math.floor((rect.w - side) / 2),
    y: rect.y + Math.floor((rect.h - side) / 2),
    w: side,
    h: side,
  };
}

/** Both mean colours of one thumbnail (§4.6: "mean color (OKLab), mean brightness"). */
export function thumbnailFeatures(
  rgba: Uint8Array | Uint8ClampedArray,
  size: number,
  rect: ContentRect,
): ThumbnailFeatures {
  return { fill: meanLab(rgba, size, centreSquare(rect)), fit: meanLab(rgba, size, rect) };
}

/* -------------------------------------------------------------------------- */
/* Order                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * `order[rank]` = image index, rank 0 first.
 *
 * `brightness` sorts dark → light, so `choice ← brightness` puts dark images in
 * dark cells, as a glyph set sorted by ink does. Ties keep the import order.
 */
export function imageOrder(lightness: Float32Array, mode: ImageContent['order']): Int32Array {
  const n = lightness.length;
  const order = new Int32Array(n);
  for (let i = 0; i < n; i += 1) order[i] = i;
  if (mode === 'brightness') {
    const sorted = Array.from(order).sort((p, q) => lightness[p] - lightness[q] || p - q);
    order.set(sorted);
  }
  return order;
}
