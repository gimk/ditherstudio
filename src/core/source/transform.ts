/**
 * Source transform: the affine map between **output units** and **source image
 * pixels** (rework-plan.md §4.1).
 *
 * Framing is a single 2×3 affine matrix, not a chain of `ctx` calls. Two
 * consumers need it in opposite directions and both need it to be the same
 * numbers:
 *
 * - sampling maps each cell footprint from output units into image pixels
 *   (`outputToImage`), so area averages over any footprint stay correct;
 * - the source overlay and the crop marquee map pointer positions back from
 *   output units into the image (`imageToOutput`, plus `outputToImage` for the
 *   hit test).
 *
 * A matrix is what makes the two exactly inverse instead of two copies of the
 * same maths that drift apart.
 *
 * No DOM here: the maths is portable to a worker.
 */

import type { NormalizedRect, SourceSpec } from '../document/types';

/**
 * A 2D affine transform, stored flat:
 *
 * ```
 * x' = a*x + c*y + e
 * y' = b*x + d*y + f
 * ```
 *
 * The same layout as `DOMMatrix`'s `a b c d e f` and as the 6 numbers of an SVG
 * `matrix()`, with the translation last.
 */
export type Affine2D = [number, number, number, number, number, number];

/** A pair of coordinates written in place, so hot loops do not allocate. */
export type MutableCoords = Float32Array | Float64Array | number[];

/** Does nothing: the output maps one-to-one onto the image. */
export function identityAffine(): Affine2D {
  return [1, 0, 0, 1, 0, 0];
}

/**
 * The inverse transform.
 *
 * A singular matrix (a zero-width crop, a zero scale) has no inverse; rather
 * than produce NaNs that would poison every cell, it throws. Callers that can
 * carry a zero size sanitize it before building the transform.
 */
export function invertAffine(m: Affine2D): Affine2D {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    throw new Error('affine transform is not invertible');
  }
  const inv = 1 / det;
  return [
    d * inv,
    -b * inv,
    -c * inv,
    a * inv,
    (-d * e + c * f) * inv,
    (b * e - a * f) * inv,
  ];
}

/**
 * The transform that applies `first`, then `second` — i.e. `second ∘ first`.
 *
 * Composition is written in the order the image actually goes through it, which
 * is the order the framing rules read in: crop, then fit/scale, then flip, then
 * rotate, then place on the canvas.
 */
export function multiplyAffine(first: Affine2D, second: Affine2D): Affine2D {
  const [a1, b1, c1, d1, e1, f1] = first;
  const [a2, b2, c2, d2, e2, f2] = second;
  return [
    a2 * a1 + c2 * b1,
    b2 * a1 + d2 * b1,
    a2 * c1 + c2 * d1,
    b2 * c1 + d2 * d1,
    a2 * e1 + c2 * f1 + e2,
    b2 * e1 + d2 * f1 + f2,
  ];
}

/** Map one point. Allocates a 2-element array. */
export function applyAffine(m: Affine2D, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/** Map one point into `out[0..1]`. The hot-loop variant. */
export function applyAffineInto(
  m: Affine2D,
  x: number,
  y: number,
  out: MutableCoords
): void {
  out[0] = m[0] * x + m[2] * y + m[4];
  out[1] = m[1] * x + m[3] * y + m[5];
}

/** Smallest crop span we accept, as a fraction of the source. */
const CROP_MIN_SPAN = 1e-4;

/**
 * An absent, malformed or inverted crop resolves to the whole frame; a partial
 * one is clamped into it. Never returns zero width or height, so nothing
 * downstream divides by zero.
 */
export function resolveCrop(crop?: NormalizedRect | null): NormalizedRect {
  const full: NormalizedRect = { x: 0, y: 0, w: 1, h: 1 };
  if (!crop) return full;
  const { x, y, w, h } = crop;
  if (![x, y, w, h].every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return full;
  }
  const cw = Math.min(1, Math.max(CROP_MIN_SPAN, w));
  const ch = Math.min(1, Math.max(CROP_MIN_SPAN, h));
  return {
    x: Math.min(1 - cw, Math.max(0, x)),
    y: Math.min(1 - ch, Math.max(0, y)),
    w: cw,
    h: ch,
  };
}

/** The cropped part of the image, in source pixels. */
export interface CropRectInImage {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/** The cropped part of the image, in source pixels. Never zero-sized. */
export function cropRectInImage(
  source: SourceSpec,
  imageW: number,
  imageH: number
): CropRectInImage {
  const crop = resolveCrop(source.crop);
  return {
    sx: imageW * crop.x,
    sy: imageH * crop.y,
    sw: Math.max(1e-6, imageW * crop.w),
    sh: Math.max(1e-6, imageH * crop.h),
  };
}

/** The size of the framed image in output units, before rotation. */
export interface FramedSize {
  /** Width of the cropped image drawn in output units. */
  w: number;
  /** Height of the cropped image drawn in output units. */
  h: number;
}

/**
 * The cropped image's size in output units: fit, then scale.
 *
 * Exposed because panels size the grid against it ("how big is the picture in
 * output units"), which is not the same question as "where do its corners land".
 */
export function framedSizeInOutput(
  source: SourceSpec,
  imageW: number,
  imageH: number,
  canvasW: number,
  canvasH: number
): FramedSize {
  const { sw, sh } = cropRectInImage(source, imageW, imageH);
  const fit = source.framing.fit;
  let w: number;
  let h: number;
  if (fit === 'stretch') {
    w = canvasW;
    h = canvasH;
  } else {
    const s =
      fit === 'cover'
        ? Math.max(canvasW / sw, canvasH / sh)
        : Math.min(canvasW / sw, canvasH / sh);
    w = sw * s;
    h = sh * s;
  }
  const scale = Number.isFinite(source.framing.scale) ? source.framing.scale : 1;
  return { w: nonZero(w * scale), h: nonZero(h * scale) };
}

/** Keep a length usable as a scale denominator. */
function nonZero(n: number): number {
  return Number.isFinite(n) && Math.abs(n) > 1e-9 ? n : 1e-9;
}

/**
 * Source image pixels → output units.
 *
 * Built in the order the framing rules read, so each step is one named matrix
 * and the composition order is visible:
 *
 * 1. crop — image pixels become 0–1 coordinates inside the crop rect;
 * 2. flip — mirror inside that rect (about its centre);
 * 3. size — stretch those 0–1 coordinates to the fitted size, centred on 0,0;
 * 4. rotate — the framing rotation, clockwise on screen (y is down);
 * 5. place — translate to the canvas centre plus the offset.
 *
 * `scale` and the offsets are applied at steps 3 and 5 rather than before step
 * 1: scale around the canvas centre is what the UI shows, and an offset is a
 * fraction of the canvas, not of the image.
 */
export function imageToOutput(
  source: SourceSpec,
  imageW: number,
  imageH: number,
  canvasW: number,
  canvasH: number
): Affine2D {
  const { sx, sy, sw, sh } = cropRectInImage(source, imageW, imageH);
  const { w: drawW, h: drawH } = framedSizeInOutput(source, imageW, imageH, canvasW, canvasH);
  const framing = source.framing;

  // 1. crop: pixels → 0–1 within the crop rect.
  const crop: Affine2D = [1 / sw, 0, 0, 1 / sh, -sx / sw, -sy / sh];

  // 2–3. flip and size: 0–1 within the rect → centred output units.
  const mx = framing.flipX ? -1 : 1;
  const my = framing.flipY ? -1 : 1;
  const size: Affine2D = [mx * drawW, 0, 0, my * drawH, mx * -0.5 * drawW, my * -0.5 * drawH];

  // 4–5. rotate about the canvas centre, then translate.
  const rad = ((Number.isFinite(framing.rotation) ? framing.rotation : 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const tx = canvasW / 2 + (Number.isFinite(framing.offsetX) ? framing.offsetX : 0) * canvasW;
  const ty = canvasH / 2 + (Number.isFinite(framing.offsetY) ? framing.offsetY : 0) * canvasH;
  const place: Affine2D = [cos, sin, -sin, cos, tx, ty];

  return multiplyAffine(multiplyAffine(crop, size), place);
}

/**
 * Output units (canvas pixels at 1×) → source image pixels.
 *
 * The transform every sampler needs: hand it a cell footprint in output units
 * and it reads the source at the right place.
 *
 * Framing rules, in the order they apply:
 *
 * - `crop` selects the part of the image that is framed; absent means all of it.
 * - `fit` places that rect into the canvas, centred: `contain` leaves margin
 *   on one axis, `cover` overflows on one axis, `stretch` ignores the aspect.
 * - `scale` multiplies the fitted size, around the canvas centre (1 = fitted).
 * - `offsetX` / `offsetY` move the image by a fraction of the canvas width /
 *   height — 0.5 is half a canvas to the right.
 * - `rotation` is degrees clockwise on screen (y down), around the canvas centre.
 * - `flipX` / `flipY` mirror the cropped image inside its own rect.
 *
 * If the image, the canvas or the framing is degenerate the result is still
 * finite, so a half-typed document does not produce NaNs in every cell.
 */
export function outputToImage(
  source: SourceSpec,
  imageW: number,
  imageH: number,
  canvasW: number,
  canvasH: number
): Affine2D {
  const direct = imageToOutput(source, imageW, imageH, canvasW, canvasH);
  return invertAffine(sanitizeAffine(direct));
}

/**
 * Replace a singular or non-finite linear part with the identity, and a
 * non-finite translation with zero.
 *
 * Only reachable from a degenerate framing (a zero size that survived
 * `framedSizeInOutput`), but the sampler must never see a NaN: one NaN in the
 * transform spreads to every cell.
 */
function sanitizeAffine(m: Affine2D): Affine2D {
  const [a, b, c, d, e, f] = m;
  if (![a, b, c, d, e, f].every((n) => Number.isFinite(n))) return identityAffine();
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) return identityAffine();
  return m;
}

/**
 * The four corners of the **cropped image rect**, in output units, as
 * `[x0, y0, x1, y1, x2, y2, x3, y3]` in the order top-left, top-right,
 * bottom-right, bottom-left of the *image* (so a flip moves them, not the
 * order).
 *
 * This is the "what part of the output actually holds picture" test: a cell
 * whose footprint lies entirely outside this quad samples nothing, whatever the
 * grid does. Returned as one `Float32Array` so the caller can transform and
 * test without allocating per cell.
 */
export function imageQuadInOutput(
  source: SourceSpec,
  imageW: number,
  imageH: number,
  canvasW: number,
  canvasH: number
): Float32Array {
  const { sx, sy, sw, sh } = cropRectInImage(source, imageW, imageH);
  const m = imageToOutput(source, imageW, imageH, canvasW, canvasH);
  const out = new Float32Array(8);
  const px = [sx, sx + sw, sx + sw, sx];
  const py = [sy, sy, sy + sh, sy + sh];
  for (let i = 0; i < 4; i += 1) {
    out[i * 2] = m[0] * px[i] + m[2] * py[i] + m[4];
    out[i * 2 + 1] = m[1] * px[i] + m[3] * py[i] + m[5];
  }
  return out;
}
