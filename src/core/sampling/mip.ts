/**
 * A mip pyramid of the working image (`rework-plan.md` §4.4).
 *
 * Supersampling reads N points per cell. Reading them from level 0 aliases: the
 * points are further apart than a pixel, so some pixels are read and their
 * neighbours are not, and the cell's average depends on where the points happened
 * to land. Reading from the level whose pixels match the point spacing is the
 * standard fix, and it makes the result stable when the grid rotates by a fraction
 * of a degree.
 *
 * Levels are built by a 2×2 box filter in linear premultiplied light, which is the
 * same space the sampler averages in — so a mip level is already an average, and
 * reading one point from it is a correct sample of that area.
 */

import type { WorkingImage } from './workingImage';

/** One level of the pyramid. Level 0 is the working image itself. */
export interface MipLevel {
  width: number;
  height: number;
  /** RGBA, linear light, premultiplied. */
  data: Float32Array;
}

export class MipPyramid {
  /** Level 0 first. Built down to a single pixel. */
  readonly levels: MipLevel[];

  /** Level-0 dimensions: sample coordinates are always in these. */
  readonly sourceWidth: number;
  readonly sourceHeight: number;

  constructor(image: Pick<WorkingImage, 'width' | 'height' | 'data'>) {
    const levels: MipLevel[] = [
      { width: image.width, height: image.height, data: image.data },
    ];
    while (levels[levels.length - 1].width > 1 || levels[levels.length - 1].height > 1) {
      levels.push(halve(levels[levels.length - 1]));
    }
    this.levels = levels;
    this.sourceWidth = image.width;
    this.sourceHeight = image.height;
  }

  /** Number of levels. Level indices above this clamp to the smallest level. */
  get levelCount(): number {
    return this.levels.length;
  }

  /**
   * Bilinear sample at a point given in **level-0 pixel coordinates**, where the
   * centre of pixel `i` is at `i + 0.5`.
   *
   * A point outside the image is transparent (`out` zeroed) — a cell that hangs
   * off the edge must not smear the border colour outwards. Inside, the edge
   * pixels are extended, which only affects the outermost half pixel.
   *
   * `level` is clamped into range, so a caller computing it from a spacing does
   * not need to know how deep the pyramid is.
   */
  sampleBilinear(level: number, x: number, y: number, out: Float32Array): void {
    if (
      !(x >= 0) ||
      !(y >= 0) ||
      !(x <= this.sourceWidth) ||
      !(y <= this.sourceHeight)
    ) {
      out[0] = 0;
      out[1] = 0;
      out[2] = 0;
      out[3] = 0;
      return;
    }

    const index = level < 0 ? 0 : level >= this.levels.length ? this.levels.length - 1 : level | 0;
    const lv = this.levels[index];
    const step = 1 << index;

    // Level-0 coordinates → this level's, where a pixel centre is at i + 0.5.
    const lx = x / step - 0.5;
    const ly = y / step - 0.5;

    let x0 = Math.floor(lx);
    let y0 = Math.floor(ly);
    const fx = lx - x0;
    const fy = ly - y0;
    let x1 = x0 + 1;
    let y1 = y0 + 1;

    // Edge extension: clamp, so the outside of the image is not treated as black.
    if (x0 < 0) x0 = 0;
    if (y0 < 0) y0 = 0;
    if (x1 > lv.width - 1) x1 = lv.width - 1;
    if (y1 > lv.height - 1) y1 = lv.height - 1;
    if (x0 > lv.width - 1) x0 = lv.width - 1;
    if (y0 > lv.height - 1) y0 = lv.height - 1;

    const d = lv.data;
    const rowStride = lv.width * 4;
    const p00 = y0 * rowStride + x0 * 4;
    const p10 = y0 * rowStride + x1 * 4;
    const p01 = y1 * rowStride + x0 * 4;
    const p11 = y1 * rowStride + x1 * 4;

    for (let c = 0; c < 4; c += 1) {
      const top = d[p00 + c] + (d[p10 + c] - d[p00 + c]) * fx;
      const bottom = d[p01 + c] + (d[p11 + c] - d[p01 + c]) * fx;
      out[c] = top + (bottom - top) * fy;
    }
  }
}

/** The next level down: a 2×2 box average, with the odd edge column/row kept. */
function halve(level: MipLevel): MipLevel {
  const w = Math.max(1, level.width >> 1);
  const h = Math.max(1, level.height >> 1);
  const out = new Float32Array(w * h * 4);
  const src = level.data;
  const srcW = level.width;
  const srcH = level.height;

  for (let y = 0; y < h; y += 1) {
    const y0 = Math.min(srcH - 1, y * 2);
    const y1 = Math.min(srcH - 1, y * 2 + 1);
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.min(srcW - 1, x * 2);
      const x1 = Math.min(srcW - 1, x * 2 + 1);

      const a = (y0 * srcW + x0) * 4;
      const b = (y0 * srcW + x1) * 4;
      const c = (y1 * srcW + x0) * 4;
      const e = (y1 * srcW + x1) * 4;
      const d = (y * w + x) * 4;
      out[d] = (src[a] + src[b] + src[c] + src[e]) * 0.25;
      out[d + 1] = (src[a + 1] + src[b + 1] + src[c + 1] + src[e + 1]) * 0.25;
      out[d + 2] = (src[a + 2] + src[b + 2] + src[c + 2] + src[e + 2]) * 0.25;
      out[d + 3] = (src[a + 3] + src[b + 3] + src[c + 3] + src[e + 3]) * 0.25;
    }
  }

  return { width: w, height: h, data: out };
}
