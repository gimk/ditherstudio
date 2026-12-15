/**
 * The working image: the decoded source, downscaled to a sane size and converted
 * to the form every later stage reads (`rework-plan.md` §4.1).
 *
 * - **Linear light.** sRGB bytes become linear floats on the way in, so area
 *   averages and mip levels are physically meaningful. Averaging encoded values
 *   darkens edges.
 * - **Premultiplied alpha.** A fully transparent pixel contributes no colour, so
 *   filtering transparent borders does not drag black into the picture. The
 *   sampler un-premultiplies once per cell.
 * - **At most `maxEdge` on the long edge.** Full resolution is kept only for
 *   export; sampling reads this copy. Sampling a 6000 px image with 100k cells
 *   reads far more pixels than the output can show.
 */

import type { MipPyramid } from './mip';
import type { SummedAreaTable } from './sat';
import { SRGB8_TO_LINEAR } from './color';

/** A decoded, downscaled, linear-light, premultiplied copy of the source. */
export interface WorkingImage {
  width: number;
  height: number;
  /** Working pixels per source pixel. 1 when no downscale was needed. */
  scale: number;
  /** RGBA, linear light, premultiplied alpha. `4 * width * height` long. */
  data: Float32Array;
  /**
   * Caches, filled on first use by the sampler.
   *
   * They live on the image rather than in a separate cache keyed by identity
   * because they are derived from these exact floats: any new image is a new
   * object, so a stale table cannot be reached.
   */
  mips?: MipPyramid;
  sat?: SummedAreaTable;
}

/** Largest working copy we keep, on the long edge. */
export const DEFAULT_MAX_EDGE = 4096;

/**
 * Convert a decoded RGBA buffer into a working image.
 *
 * `rgba` is `Uint8ClampedArray` in the browser's order — `ImageData.data` as it
 * comes out of a canvas — and stays untouched. Above `maxEdge` on the long edge
 * the image is box-filtered down in linear light, which is the one downscale that
 * neither aliases nor darkens.
 */
export function makeWorkingImage(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxEdge: number = DEFAULT_MAX_EDGE
): WorkingImage {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  if (rgba.length < w * h * 4) {
    throw new Error(`pixel buffer is ${rgba.length} bytes, expected ${w * h * 4}`);
  }

  const longEdge = Math.max(w, h);
  const limit = Number.isFinite(maxEdge) && maxEdge > 0 ? maxEdge : DEFAULT_MAX_EDGE;
  if (longEdge <= limit) {
    return { width: w, height: h, scale: 1, data: convert(rgba, w, w, h) };
  }

  const scale = limit / longEdge;
  const tw = Math.max(1, Math.round(w * scale));
  const th = Math.max(1, Math.round(h * scale));
  return {
    width: tw,
    height: th,
    scale: tw / w,
    data: boxDownscale(rgba, w, h, tw, th),
  };
}

/**
 * A one-to-one pass: bytes to linear premultiplied floats. No filtering.
 *
 * The LUT is read by the raw byte, so this is three array reads and three
 * multiplies per pixel rather than three `Math.pow` calls.
 */
function convert(
  rgba: Uint8ClampedArray,
  srcW: number,
  dstW: number,
  dstH: number
): Float32Array {
  const out = new Float32Array(dstW * dstH * 4);
  for (let y = 0; y < dstH; y += 1) {
    let s = y * srcW * 4;
    let d = y * dstW * 4;
    for (let x = 0; x < dstW; x += 1) {
      const a = rgba[s + 3] / 255;
      out[d] = SRGB8_TO_LINEAR[rgba[s]] * a;
      out[d + 1] = SRGB8_TO_LINEAR[rgba[s + 1]] * a;
      out[d + 2] = SRGB8_TO_LINEAR[rgba[s + 2]] * a;
      out[d + 3] = a;
      s += 4;
      d += 4;
    }
  }
  return out;
}

/**
 * Area-average down in linear light, in one pass over the source.
 *
 * A box filter, not bilinear: a downscale of more than 2× with bilinear picks one
 * pixel out of each group and throws the rest away, which is exactly how
 * downscaled images get their sparkle. Every source pixel contributes to the
 * target pixel it overlaps, weighted by how much of it is covered, including
 * partial coverage at both ends.
 *
 * The source is linearized as it is read rather than into a full-resolution float
 * buffer first: that buffer would be two gigabytes on a 24-megapixel image.
 */
function boxDownscale(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Float32Array {
  const out = new Float32Array(dstW * dstH * 4);
  const xScale = srcW / dstW;
  const yScale = srcH / dstH;

  // The source columns each target column touches, precomputed once because the
  // horizontal spans repeat for every target row.
  const xFrom = new Int32Array(dstW);
  const xTo = new Int32Array(dstW);
  for (let tx = 0; tx < dstW; tx += 1) {
    const start = tx * xScale;
    xFrom[tx] = Math.max(0, Math.floor(start));
    xTo[tx] = Math.min(srcW, Math.ceil(start + xScale));
  }

  for (let ty = 0; ty < dstH; ty += 1) {
    const startY = ty * yScale;
    const endY = startY + yScale;
    const fromY = Math.max(0, Math.floor(startY));
    const toY = Math.min(srcH, Math.ceil(endY));

    for (let tx = 0; tx < dstW; tx += 1) {
      const startX = tx * xScale;
      const endX = startX + xScale;
      const fromX = xFrom[tx];
      const toX = xTo[tx];

      let ar = 0;
      let ag = 0;
      let ab = 0;
      let aa = 0;
      let weight = 0;

      for (let sy = fromY; sy < toY; sy += 1) {
        const wy = Math.min(endY, sy + 1) - Math.max(startY, sy);
        if (wy <= 0) continue;
        let s = (sy * srcW + fromX) * 4;
        for (let sx = fromX; sx < toX; sx += 1) {
          const wx = Math.min(endX, sx + 1) - Math.max(startX, sx);
          if (wx > 0) {
            const w = wx * wy;
            const a = rgba[s + 3] / 255;
            ar += SRGB8_TO_LINEAR[rgba[s]] * a * w;
            ag += SRGB8_TO_LINEAR[rgba[s + 1]] * a * w;
            ab += SRGB8_TO_LINEAR[rgba[s + 2]] * a * w;
            aa += a * w;
            weight += w;
          }
          s += 4;
        }
      }

      const d = (ty * dstW + tx) * 4;
      if (weight > 0) {
        const inv = 1 / weight;
        out[d] = ar * inv;
        out[d + 1] = ag * inv;
        out[d + 2] = ab * inv;
        out[d + 3] = aa * inv;
      }
    }
  }
  return out;
}

/**
 * A smaller copy of a working image, by the same box filter as `boxDownscale`
 * (§4.2: the Adjust stage runs on a copy matched to the grid, not on the full
 * working image).
 *
 * The input is already linear and premultiplied, so the average is a plain
 * weighted sum of the four planes — no linearization, no alpha handling. Two
 * passes, horizontal then vertical, so the cost is one pass over the pixels per
 * axis instead of one over the source per target pixel.
 *
 * `targetLongEdge` at or above the current long edge returns **the same object**:
 * there is nothing to downscale, and the caller's identity-based caches stay
 * valid.
 */
export function downscaleWorkingImage(img: WorkingImage, targetLongEdge: number): WorkingImage {
  const longEdge = Math.max(img.width, img.height);
  const target = Math.round(targetLongEdge);
  if (!Number.isFinite(target) || target <= 0) return img;
  if (target >= longEdge) return img;

  const ratio = target / longEdge;
  const width = Math.max(1, Math.round(img.width * ratio));
  const height = Math.max(1, Math.round(img.height * ratio));
  if (width >= img.width && height >= img.height) return img;

  const src = img.data;
  const tmp = new Float32Array(width * img.height * 4);

  // Horizontal: the source columns each target column touches, computed once
  // because the spans repeat on every row.
  const xScale = img.width / width;
  const xFrom = new Int32Array(width);
  const xTo = new Int32Array(width);
  for (let tx = 0; tx < width; tx += 1) {
    const start = tx * xScale;
    xFrom[tx] = Math.max(0, Math.floor(start));
    xTo[tx] = Math.min(img.width, Math.ceil(start + xScale));
  }

  for (let y = 0; y < img.height; y += 1) {
    const row = y * img.width * 4;
    const outRow = y * width * 4;
    for (let tx = 0; tx < width; tx += 1) {
      const start = tx * xScale;
      const end = start + xScale;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let weight = 0;
      for (let sx = xFrom[tx]; sx < xTo[tx]; sx += 1) {
        const w = Math.min(end, sx + 1) - Math.max(start, sx);
        if (w <= 0) continue;
        const o = row + sx * 4;
        r += src[o] * w;
        g += src[o + 1] * w;
        b += src[o + 2] * w;
        a += src[o + 3] * w;
        weight += w;
      }
      const d = outRow + tx * 4;
      if (weight > 0) {
        const inv = 1 / weight;
        tmp[d] = r * inv;
        tmp[d + 1] = g * inv;
        tmp[d + 2] = b * inv;
        tmp[d + 3] = a * inv;
      }
    }
  }

  // Vertical: same idea on the intermediate rows.
  const out = new Float32Array(width * height * 4);
  const yScale = img.height / height;
  const yFrom = new Int32Array(height);
  const yTo = new Int32Array(height);
  for (let ty = 0; ty < height; ty += 1) {
    const start = ty * yScale;
    yFrom[ty] = Math.max(0, Math.floor(start));
    yTo[ty] = Math.min(img.height, Math.ceil(start + yScale));
  }

  const rowLength = width * 4;
  for (let ty = 0; ty < height; ty += 1) {
    const start = ty * yScale;
    const end = start + yScale;
    const outRow = ty * rowLength;
    // The overlaps of the rows in the span do not sum to 1 unless the span is
    // exactly `yScale` wide, and they are clipped at the first and last row, so
    // the divisor is what was accumulated rather than `yScale`.
    let weight = 0;
    for (let sy = yFrom[ty]; sy < yTo[ty]; sy += 1) {
      const w = Math.min(end, sy + 1) - Math.max(start, sy);
      if (w <= 0) continue;
      const row = sy * rowLength;
      for (let i = 0; i < rowLength; i += 1) out[outRow + i] += tmp[row + i] * w;
      weight += w;
    }
    if (weight > 0 && weight !== 1) {
      const inv = 1 / weight;
      for (let i = 0; i < rowLength; i += 1) out[outRow + i] *= inv;
    }
  }

  return { width, height, scale: img.scale * (width / img.width), data: out };
}
