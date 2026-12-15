/**
 * Summed-area table over the working image's four premultiplied channels
 * (`rework-plan.md` §4.4).
 *
 * Axis-aligned rectangles — square, rect and brick grids, and any grid whose
 * cells are rotations of the image axes — get their area average in constant time
 * per cell instead of by supersampling. On a 100k-cell grid that is the
 * difference between a few milliseconds and tens.
 *
 * ## Why it is exact for fractional edges
 *
 * A pixel is a *box*, not a point: pixel `i` covers `[i, i+1)` and holds the
 * average of that area. The integral of a piecewise-constant function over a
 * rectangle is then piecewise *bilinear* in the corner coordinates, which means
 * the prefix-sum array `P` — sampled at integer corners — is already the exact
 * antiderivative, and one bilinear read of `P` gives the exact integral from the
 * origin to any fractional point. Four of those reads, added and subtracted, give
 * any rectangle. No per-edge weighting loops, no small-rectangle special case.
 *
 * ## Precision
 *
 * `Float64Array`, as the plan says. The largest value is the sum of every pixel
 * of a channel — about 1.7e7 on a 4096² image — and every subsequent subtraction
 * must not lose the small differences between a cell's average and its
 * neighbours. `Float32` leaves 24 bits, which is not enough.
 *
 * The cost is memory: `(w+1) · (h+1) · 4 · 8` bytes, about 540 MB for a 4096²
 * working image. Build it lazily, and only when a grid actually takes the
 * rectangle path.
 */

import type { WorkingImage } from './workingImage';

/** The four channels of a summed-area table, in premultiplied RGBA order. */
export const SAT_CHANNELS = 4;

export class SummedAreaTable {
  readonly width: number;
  readonly height: number;

  /** `(width + 1) * (height + 1) * 4` prefix sums, interleaved RGBA. */
  readonly data: Float64Array;

  /** Row stride in numbers. */
  private readonly stride: number;

  constructor(image: Pick<WorkingImage, 'width' | 'height' | 'data'>) {
    const w = image.width;
    const h = image.height;
    this.width = w;
    this.height = h;
    this.stride = (w + 1) * SAT_CHANNELS;

    const data = new Float64Array((w + 1) * (h + 1) * SAT_CHANNELS);
    const src = image.data;

    for (let y = 0; y < h; y += 1) {
      // Running row sum, so each cell is one add rather than a loop back to x=0.
      let rowR = 0;
      let rowG = 0;
      let rowB = 0;
      let rowA = 0;
      let s = y * w * 4;
      let p = (y + 1) * this.stride + SAT_CHANNELS;
      let above = y * this.stride + SAT_CHANNELS;
      for (let x = 0; x < w; x += 1) {
        rowR += src[s];
        rowG += src[s + 1];
        rowB += src[s + 2];
        rowA += src[s + 3];
        data[p] = data[above] + rowR;
        data[p + 1] = data[above + 1] + rowG;
        data[p + 2] = data[above + 2] + rowB;
        data[p + 3] = data[above + 3] + rowA;
        s += 4;
        p += SAT_CHANNELS;
        above += SAT_CHANNELS;
      }
    }

    this.data = data;
  }

  /**
   * The mean of the four channels over `[x0, x1) × [y0, y1)` in pixel units, and
   * the fraction of that rectangle that is inside the image.
   *
   * The mean is written into `out[0..3]` in premultiplied RGBA order. The covered
   * fraction is the returned value: 1 when the rectangle is wholly inside, 0 when
   * it misses, and the area ratio when it straddles an edge — which is exactly the
   * `coverage` channel, so no separate test is needed.
   *
   * An empty or inverted rectangle returns 0 with `out` zeroed.
   */
  rectMean(x0: number, y0: number, x1: number, y1: number, out: Float32Array): number {
    const w = this.width;
    const h = this.height;

    const requestedW = x1 - x0;
    const requestedH = y1 - y0;
    if (!(requestedW > 0) || !(requestedH > 0)) {
      out[0] = 0;
      out[1] = 0;
      out[2] = 0;
      out[3] = 0;
      return 0;
    }

    // Clip to the image; the clipped area is what can be sampled.
    const cx0 = x0 < 0 ? 0 : x0 > w ? w : x0;
    const cx1 = x1 < 0 ? 0 : x1 > w ? w : x1;
    const cy0 = y0 < 0 ? 0 : y0 > h ? h : y0;
    const cy1 = y1 < 0 ? 0 : y1 > h ? h : y1;
    const area = (cx1 - cx0) * (cy1 - cy0);
    if (!(area > 0)) {
      out[0] = 0;
      out[1] = 0;
      out[2] = 0;
      out[3] = 0;
      return 0;
    }

    /*
     * The integral over the rectangle is
     * `F(x1, y1) - F(x0, y1) - F(x1, y0) + F(x0, y0)`, where `F` is the prefix sum
     * read bilinearly. Everything below is that, written out: the four corners'
     * prefix offsets and weights are computed once and then read for all four
     * channels. This is the hot loop of the whole pipeline at 100k cells, so it is
     * `prepare`-and-`read` inlined rather than as method calls.
     */
    const stride = this.stride;
    const d = this.data;

    let ix = Math.floor(cx0);
    let tx0 = cx0 - ix;
    if (ix >= w) {
      ix = w - 1;
      tx0 = 1;
    } else if (ix < 0) {
      ix = 0;
      tx0 = 0;
    }
    let iy = Math.floor(cy0);
    let ty0 = cy0 - iy;
    if (iy >= h) {
      iy = h - 1;
      ty0 = 1;
    } else if (iy < 0) {
      iy = 0;
      ty0 = 0;
    }
    const p00 = iy * stride + ix * SAT_CHANNELS;
    const q00 = p00 + stride;

    let jx = Math.floor(cx1);
    let tx1 = cx1 - jx;
    if (jx >= w) {
      jx = w - 1;
      tx1 = 1;
    } else if (jx < 0) {
      jx = 0;
      tx1 = 0;
    }
    const p10 = iy * stride + jx * SAT_CHANNELS;
    const q10 = p10 + stride;

    let ky = Math.floor(cy1);
    let ty1 = cy1 - ky;
    if (ky >= h) {
      ky = h - 1;
      ty1 = 1;
    } else if (ky < 0) {
      ky = 0;
      ty1 = 0;
    }
    const p01 = ky * stride + ix * SAT_CHANNELS;
    const q01 = p01 + stride;
    const p11 = ky * stride + jx * SAT_CHANNELS;
    const q11 = p11 + stride;

    const inv = 1 / area;
    for (let c = 0; c < SAT_CHANNELS; c += 1) {
      const x0Top = d[p00 + c] + (d[p00 + c + SAT_CHANNELS] - d[p00 + c]) * tx0;
      const x0Bottom = d[q00 + c] + (d[q00 + c + SAT_CHANNELS] - d[q00 + c]) * tx0;
      const f00 = x0Top + (x0Bottom - x0Top) * ty0;

      const x1Top = d[p10 + c] + (d[p10 + c + SAT_CHANNELS] - d[p10 + c]) * tx1;
      const x1Bottom = d[q10 + c] + (d[q10 + c + SAT_CHANNELS] - d[q10 + c]) * tx1;
      const f10 = x1Top + (x1Bottom - x1Top) * ty0;

      const y1Left = d[p01 + c] + (d[p01 + c + SAT_CHANNELS] - d[p01 + c]) * tx0;
      const y1Right = d[p11 + c] + (d[p11 + c + SAT_CHANNELS] - d[p11 + c]) * tx1;
      const f01 = y1Left + (d[q01 + c] + (d[q01 + c + SAT_CHANNELS] - d[q01 + c]) * tx0 - y1Left) * ty1;
      const f11 = y1Right + (d[q11 + c] + (d[q11 + c + SAT_CHANNELS] - d[q11 + c]) * tx1 - y1Right) * ty1;

      out[c] = (f11 - f01 - f10 + f00) * inv;
    }

    const covered = area / (requestedW * requestedH);
    return covered > 1 ? 1 : covered;
  }
}
