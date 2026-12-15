/**
 * Sampling: read the working image through each cell footprint
 * (`rework-plan.md` §4.4).
 *
 * One function, two paths, and the cell's shape decides which:
 *
 * - **Exact, via the summed-area table.** When the footprint is a rectangle and
 *   the transform maps it onto the image axes (cell angle plus framing rotation is
 *   a multiple of 90°), the cell really is an axis-aligned image rectangle, and
 *   the SAT gives its exact area average in constant time.
 * - **Supersampled, via the mip pyramid.** Everything else — rotated cells,
 *   hexagons, triangles, Voronoi cells — gets N stratified points inside the
 *   footprint, read from the mip level that matches the point spacing.
 *
 * Both average in **linear light** and store **straight** (un-premultiplied) alpha:
 * the image itself is premultiplied so that filtering transparent areas is correct,
 * but a cell's colour must not be darkened by its own transparency.
 *
 * Structure of arrays, no allocation per cell: the whole point is 100k cells inside
 * a frame budget.
 */

import type { SamplingSpec } from '../document/types';
import type { CellBuffer } from '../grid/types';
import { MAX_FOOTPRINT_VERTICES, writeFootprint } from '../grid/footprint';
import type { Affine2D } from '../source/transform';
import { applyAffineInto } from '../source/transform';
import { hash1 } from '../grid/hash';
import { MipPyramid } from './mip';
import { SummedAreaTable } from './sat';
import type { WorkingImage } from './workingImage';

/** What every cell sampled to. All lengths are `count`. */
export interface CellSamples {
  count: number;
  /** Linear light, 0–1, straight alpha. */
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
  /** Straight alpha, 0–1. */
  a: Float32Array;
  /** Fraction of the footprint that lies inside the image, 0–1. */
  coverage: Float32Array;
}

/** Enough points per cell to average a shape without banding; the cap keeps it fast. */
const MIN_SUPERSAMPLE_POINTS = 4;
const MAX_SUPERSAMPLE_POINTS = 64;

/** Below this, alpha is treated as transparent and the colour as undefined. */
const ALPHA_EPSILON = 1e-4;

/** Scratch for the footprint and its image-space twin: never allocated per cell. */
const OUTPUT_VERTS = new Float32Array(MAX_FOOTPRINT_VERTICES * 2);
const IMAGE_VERTS = new Float32Array(MAX_FOOTPRINT_VERTICES * 2);
const SAMPLE_RGBA = new Float32Array(4);
const MEAN_RGBA = new Float32Array(4);
const CORNER = new Float64Array(2);
const POINT = new Float64Array(2);

/** A `CellSamples` of `count` cells, zero-filled. */
export function createCellSamples(count: number): CellSamples {
  return {
    count,
    r: new Float32Array(count),
    g: new Float32Array(count),
    b: new Float32Array(count),
    a: new Float32Array(count),
    coverage: new Float32Array(count),
  };
}

/**
 * Sample every cell.
 *
 * `outputToImage` maps output units to working-image pixels — already scaled by
 * `WorkingImage.scale`, because the working copy is smaller than the source.
 *
 * Pass `out` to reuse buffers across re-samples; they are reused when the cell
 * count matches and reallocated otherwise, which is the same rule the rest of the
 * engine follows.
 */
export function sampleCells(
  image: WorkingImage,
  cells: CellBuffer,
  outputToImage: Affine2D,
  spec: SamplingSpec,
  out?: CellSamples
): CellSamples {
  const target =
    out && out.count === cells.count ? out : createCellSamples(cells.count);

  const mips = mipsOf(image);

  // `gaussian`, `min` and `max` arrive later (softness needs a real kernel, and
  // min/max need a per-cell pass over the footprint's pixels). Until then they
  // fall back to the area average, which is the honest default rather than a
  // silently different picture.
  if (spec.mode === 'center') {
    sampleCenters(image, mips, cells, outputToImage, target);
  } else {
    sampleAreas(image, mips, cells, outputToImage, target);
  }

  return target;
}

/** The mip pyramid for an image, built on first use and cached on it. */
function mipsOf(image: WorkingImage): MipPyramid {
  if (!image.mips) image.mips = new MipPyramid(image);
  return image.mips;
}

/** The summed-area table for an image, built on first use and cached on it. */
function satOf(image: WorkingImage): SummedAreaTable {
  if (!image.sat) image.sat = new SummedAreaTable(image);
  return image.sat;
}

/**
 * `center` mode: one bilinear read at the cell centre, level 0.
 *
 * Crisp and aliased on purpose — it is the "retro" mode. Coverage is 1 inside the
 * image and 0 outside, because a point is either in or out.
 */
function sampleCenters(
  image: WorkingImage,
  mips: MipPyramid,
  cells: CellBuffer,
  m: Affine2D,
  out: CellSamples
): void {
  for (let i = 0; i < cells.count; i += 1) {
    applyAffineInto(m, cells.cx[i], cells.cy[i], CORNER);
    if (
      CORNER[0] < 0 ||
      CORNER[1] < 0 ||
      CORNER[0] >= image.width ||
      CORNER[1] >= image.height
    ) {
      out.r[i] = 0;
      out.g[i] = 0;
      out.b[i] = 0;
      out.a[i] = 0;
      out.coverage[i] = 0;
      continue;
    }

    mips.sampleBilinear(0, CORNER[0], CORNER[1], SAMPLE_RGBA);
    writeStraight(out, i, SAMPLE_RGBA[0], SAMPLE_RGBA[1], SAMPLE_RGBA[2], SAMPLE_RGBA[3]);
    out.coverage[i] = 1;
  }
}

/**
 * `area` mode: exact through the SAT where the cell is an axis-aligned image
 * rectangle, supersampled everywhere else.
 */
function sampleAreas(
  image: WorkingImage,
  mips: MipPyramid,
  cells: CellBuffer,
  m: Affine2D,
  out: CellSamples
): void {
  const isRect = cells.footprint.kind === 'rect';

  // The transform's own rotation, from its linear part: a = s·cos, b = s·sin for a
  // rotation and a (possibly negative) scale, so atan2 is stable even when a flip
  // has made both negative.
  const transformAngle = Math.atan2(m[1], m[0]);
  const transformSin = Math.sin(transformAngle);
  const transformCos = Math.cos(transformAngle);
  const seed = 0x5f1b3c;

  // The summed-area table is built on the first cell that needs it, and not at all
  // for a grid that is entirely rotated.
  let sat: SummedAreaTable | null = null;

  /*
   * Every cell of a plain grid shares one angle, so the trig is cached on the last
   * value seen: 100k cells of a square grid are 100k identical `Math.cos` calls
   * otherwise, and about 4 ms of the budget.
   */
  let cachedAngle = NaN;
  let cellCos = 1;
  let cellSin = 0;

  for (let i = 0; i < cells.count; i += 1) {
    const angle = cells.angle[i];
    if (angle !== cachedAngle) {
      cachedAngle = angle;
      cellCos = Math.cos(angle);
      cellSin = Math.sin(angle);
    }

    if (isRect) {
      // Axis-aligned means sin·cos ≈ 0 for the total rotation, i.e. a multiple of a
      // quarter turn with no shear in between. That is the whole condition the
      // summed-area table needs.
      const sin = transformSin * cellCos + transformCos * cellSin;
      const cos = transformCos * cellCos - transformSin * cellSin;
      if (Math.abs(sin * cos) <= 1e-6) {
        if (!sat) sat = satOf(image);
        sampleRectSat(sat, cells, m, i, cellCos, cellSin, out);
        continue;
      }
    }
    supersample(mips, cells, m, i, out, seed);
  }
}

/**
 * The exact path: the cell is an axis-aligned rectangle in image space, so its
 * four mapped corners give the image rectangle and the SAT gives the average.
 */
function sampleRectSat(
  sat: SummedAreaTable,
  cells: CellBuffer,
  m: Affine2D,
  i: number,
  cos: number,
  sin: number,
  out: CellSamples
): void {
  const cx = cells.cx[i];
  const cy = cells.cy[i];
  const hw = cells.w[i] * 0.5;
  const hh = cells.h[i] * 0.5;

  // Two opposite corners are enough once the total rotation is a quarter turn, but
  // all four cost two multiplies each and remove any doubt.
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < 4; k += 1) {
    const lx = k === 0 || k === 1 ? hw : -hw;
    const ly = k === 0 || k === 3 ? hh : -hh;
    const x = cx + cos * lx - sin * ly;
    const y = cy + sin * lx + cos * ly;
    const ix = m[0] * x + m[2] * y + m[4];
    const iy = m[1] * x + m[3] * y + m[5];
    if (ix < minX) minX = ix;
    if (ix > maxX) maxX = ix;
    if (iy < minY) minY = iy;
    if (iy > maxY) maxY = iy;
  }

  const covered = sat.rectMean(minX, minY, maxX, maxY, MEAN_RGBA);
  out.coverage[i] = covered;
  writeStraight(out, i, MEAN_RGBA[0], MEAN_RGBA[1], MEAN_RGBA[2], MEAN_RGBA[3]);
}

/**
 * The general path: N stratified points inside the footprint, from the mip level
 * that matches their spacing.
 *
 * Points that fall outside the image are dropped from the average and counted
 * against coverage, so a cell half off the edge is half as opaque rather than
 * dark. The points come from an R2 low-discrepancy sequence offset per cell, which
 * is a stratification of the polygon's area in all but name, and costs one
 * multiply-add per point instead of a random number generator.
 */
function supersample(
  mips: MipPyramid,
  cells: CellBuffer,
  m: Affine2D,
  i: number,
  out: CellSamples,
  seed: number
): void {
  if (cells.footprint.kind === 'rect') {
    supersampleRect(mips, cells, m, i, out, seed);
    return;
  }

  const n = writeFootprint(cells, i, OUTPUT_VERTS);
  // Footprint in image pixels.
  for (let k = 0; k < n; k += 1) {
    const x = OUTPUT_VERTS[k * 2];
    const y = OUTPUT_VERTS[k * 2 + 1];
    IMAGE_VERTS[k * 2] = m[0] * x + m[2] * y + m[4];
    IMAGE_VERTS[k * 2 + 1] = m[1] * x + m[3] * y + m[5];
  }

  const area = Math.abs(polygonArea(IMAGE_VERTS, n));
  if (!(area > 0)) {
    out.r[i] = 0;
    out.g[i] = 0;
    out.b[i] = 0;
    out.a[i] = 0;
    out.coverage[i] = 0;
    return;
  }

  // Points grow with the cell's area in image pixels: one point per pixel, so a
  // small cell is cheap and a large one is not undersampled. The cap keeps the
  // worst case bounded, and the mip level then covers the remaining spacing.
  const points = Math.max(
    MIN_SUPERSAMPLE_POINTS,
    Math.min(MAX_SUPERSAMPLE_POINTS, Math.round(area))
  );
  const level = mipLevelFor(area, points);

  // Stratified over the fan triangles, by area.
  const jitterX = hash1(seed, i);
  const jitterY = hash1(seed + 1, i);

  let accR = 0;
  let accG = 0;
  let accB = 0;
  let accA = 0;
  let inside = 0;

  const w = mips.sourceWidth;
  const h = mips.sourceHeight;

  for (let k = 0; k < points; k += 1) {
    // R2 sequence: two irrationals, so consecutive points are far apart in the
    // unit square while the whole set is uniform.
    let u = jitterX + k * 0.7548776662466927;
    let v = jitterY + k * 0.5698402909980532;
    u -= Math.floor(u);
    v -= Math.floor(v);

    // Pick the fan triangle that owns this fraction of the area, then a point
    // inside it with the standard sqrt mapping (uniform over the triangle).
    pointInFan(IMAGE_VERTS, n, area, u, v, POINT);
    const x = POINT[0];
    const y = POINT[1];
    if (x < 0 || y < 0 || x >= w || y >= h) continue;

    mips.sampleBilinear(level, x, y, SAMPLE_RGBA);
    accR += SAMPLE_RGBA[0];
    accG += SAMPLE_RGBA[1];
    accB += SAMPLE_RGBA[2];
    accA += SAMPLE_RGBA[3];
    inside += 1;
  }

  if (inside === 0) {
    out.r[i] = 0;
    out.g[i] = 0;
    out.b[i] = 0;
    out.a[i] = 0;
    out.coverage[i] = 0;
    return;
  }

  const inv = 1 / inside;
  writeStraight(out, i, accR * inv, accG * inv, accB * inv, accA * inv);
  out.coverage[i] = inside / points;
}

/**
 * Supersampling a rotated rectangle.
 *
 * Its points need no fan triangulation: the rectangle is already a parameterised
 * box in cell-local units, so a stratified pair in `[-0.5, 0.5)²` is a stratified
 * point in the cell, and the cell's own rotation and the framing transform carry it
 * into the image. That is most of the cost of a rotated square grid, so it gets its
 * own path.
 */
function supersampleRect(
  mips: MipPyramid,
  cells: CellBuffer,
  m: Affine2D,
  i: number,
  out: CellSamples,
  seed: number
): void {
  const w = cells.w[i];
  const h = cells.h[i];
  // The area of the mapped rectangle: the cell's area times the transform's
  // determinant.
  const area = Math.abs(w * h * (m[0] * m[3] - m[1] * m[2]));
  if (!(area > 0)) {
    out.r[i] = 0;
    out.g[i] = 0;
    out.b[i] = 0;
    out.a[i] = 0;
    out.coverage[i] = 0;
    return;
  }

  const points = Math.max(
    MIN_SUPERSAMPLE_POINTS,
    Math.min(MAX_SUPERSAMPLE_POINTS, Math.round(area))
  );
  const level = mipLevelFor(area, points);

  const cos = Math.cos(cells.angle[i]);
  const sin = Math.sin(cells.angle[i]);
  const cx = cells.cx[i];
  const cy = cells.cy[i];
  const jitterX = hash1(seed, i);
  const jitterY = hash1(seed + 1, i);

  const width = mips.sourceWidth;
  const height = mips.sourceHeight;

  let accR = 0;
  let accG = 0;
  let accB = 0;
  let accA = 0;
  let inside = 0;

  for (let k = 0; k < points; k += 1) {
    let u = jitterX + k * 0.7548776662466927;
    let v = jitterY + k * 0.5698402909980532;
    u -= Math.floor(u);
    v -= Math.floor(v);

    // Unit square → the cell's own box, rotated and placed, then into the image.
    const lx = (u - 0.5) * w;
    const ly = (v - 0.5) * h;
    const ox = cx + cos * lx - sin * ly;
    const oy = cy + sin * lx + cos * ly;
    const ix = m[0] * ox + m[2] * oy + m[4];
    const iy = m[1] * ox + m[3] * oy + m[5];
    if (ix < 0 || iy < 0 || ix >= width || iy >= height) continue;

    mips.sampleBilinear(level, ix, iy, SAMPLE_RGBA);
    accR += SAMPLE_RGBA[0];
    accG += SAMPLE_RGBA[1];
    accB += SAMPLE_RGBA[2];
    accA += SAMPLE_RGBA[3];
    inside += 1;
  }

  if (inside === 0) {
    out.r[i] = 0;
    out.g[i] = 0;
    out.b[i] = 0;
    out.a[i] = 0;
    out.coverage[i] = 0;
    return;
  }

  const inv = 1 / inside;
  writeStraight(out, i, accR * inv, accG * inv, accB * inv, accA * inv);
  out.coverage[i] = inside / points;
}

/**
 * The mip level whose pixels are as far apart as the points are.
 *
 * Reading a fainter level than the spacing would blur the cell; reading a sharper
 * one aliases. Rounding the log2 of the spacing lands on the level that matches.
 */
function mipLevelFor(area: number, points: number): number {
  const spacing = Math.sqrt(area / points);
  return spacing > 1 ? Math.round(Math.log2(spacing)) : 0;
}

/**
 * A point inside the polygon's fan triangulation, chosen by `u` (which share of the
 * area) and `v` (where in that triangle).
 *
 * Written into `out` rather than returned: at 64 points per cell and 100k cells,
 * an object per point is 6.4 million allocations per sample.
 */
function pointInFan(
  verts: Float32Array,
  n: number,
  totalArea: number,
  u: number,
  v: number,
  out: Float64Array
): void {
  const ax = verts[0];
  const ay = verts[1];
  let target = u * totalArea;

  for (let k = 1; k < n - 1; k += 1) {
    const bx = verts[k * 2];
    const by = verts[k * 2 + 1];
    const cx = verts[k * 2 + 2];
    const cy = verts[k * 2 + 3];
    const area = Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) * 0.5;

    if (target <= area || k === n - 2) {
      // Uniform over the triangle: sqrt on one barycentric coordinate, linear on
      // the other. Without the sqrt the points bunch at the first vertex.
      const s = Math.sqrt(v);
      const t = area > 0 ? Math.min(1, Math.max(0, target / area)) : 0;
      out[0] = ax + s * ((1 - t) * (bx - ax) + t * (cx - ax));
      out[1] = ay + s * ((1 - t) * (by - ay) + t * (cy - ay));
      return;
    }
    target -= area;
  }

  out[0] = ax;
  out[1] = ay;
}

/** Signed area of a polygon given as x,y pairs; sign follows the winding. */
function polygonArea(verts: Float32Array, n: number): number {
  let sum = 0;
  for (let a = 0, b = n - 1; a < n; b = a, a += 1) {
    sum += verts[b * 2] * verts[a * 2 + 1] - verts[a * 2] * verts[b * 2 + 1];
  }
  return sum * 0.5;
}

/**
 * Un-premultiply into the sample buffers.
 *
 * Premultiplied averages hold `colour · alpha`, so dividing by alpha recovers the
 * average colour of the opaque part. At zero alpha there is no colour to recover,
 * and the plan asks for 0 rather than a division by zero.
 */
function writeStraight(
  out: CellSamples,
  i: number,
  pr: number,
  pg: number,
  pb: number,
  pa: number
): void {
  if (!(pa > ALPHA_EPSILON)) {
    out.r[i] = 0;
    out.g[i] = 0;
    out.b[i] = 0;
    out.a[i] = 0;
    return;
  }
  const inv = 1 / pa;
  out.r[i] = pr * inv;
  out.g[i] = pg * inv;
  out.b[i] = pb * inv;
  out.a[i] = pa;
}
