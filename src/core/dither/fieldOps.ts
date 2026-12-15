/**
 * Spatial field operations: `dither`, `steps` and `smooth` over all cells at
 * once (rework-plan.md §5.1, §5.2).
 *
 * Expressions are evaluated as fields — one `Float32Array` of length
 * `cells.count` per node — so the two steps that need neighbours can exist at
 * all. They cannot run per cell, which is why §5.2 makes them barriers: their
 * input is computed as a full field, the spatial op runs, and the result feeds
 * the points after it.
 *
 * **The logical raster carries this across every grid.** `dither` is the 44
 * existing algorithms, which were written for a `cols × rows` luminance buffer
 * and nothing else; `cell.row` / `cell.col` scatter a per-cell field into that
 * buffer and gather it back. Hex, brick, radial, rotated square: the algorithms
 * never learn which one produced the cells (§4.3).
 *
 * **Empty slots.** A ragged raster (a radial grid with growing sectors, a
 * rotated square's corners) has slots that no cell addresses. Those are filled
 * with the `-1` transparent sentinel the dither code already understands, and
 * every algorithm family honours it — see the note on `EMPTY_SLOT` below.
 *
 * Everything here allocates nothing per call once warmed up: these run on every
 * link edit, so the raster and summed-area scratches are module level and grown
 * on demand, never resized per frame.
 */

import type { CellBuffer } from '../grid/types';
import { applyDitherAlgorithm } from './ditherAlgorithms';
import type { DitherAlgorithm, DitherParams } from './types';

/**
 * The transparency sentinel `applyDitherAlgorithm` already skips.
 *
 * Every branch of it treats a negative value as "not part of the image":
 *
 * - error-diffusion kernels test `oldVal < -0.5` before quantizing and
 *   `dest[nidx] >= -0.5` before paying error into a neighbour, so a hole is
 *   neither dithered nor used as an error sink that would silently swallow tone;
 * - the space-filling curve diffusion and the palette/threshold paths test
 *   `v < 0`;
 * - the tiling-mask paths (ordered matrices, halftone screens, blue-noise
 *   textures) test `v < 0` and leave the slot alone;
 * - `rutt-etra` reads `src` and writes `-1` back for a negative source.
 *
 * So a raster pre-filled with `-1` and only the addressed slots written comes
 * out with its holes intact, and gathering through `row` / `col` never reads
 * one. Verified for all 44 ids by the level-set test.
 */
const EMPTY_SLOT = -1;

/** `levels` / `n` are clamped to this, so a slider cannot collapse the band. */
const MIN_LEVELS = 2;
const MAX_LEVELS = 256;

/** `smooth` radius, in cells. */
const MAX_RADIUS = 10;

/* ------------------------------------------------------------------------- */
/* Scratch                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * Doubling growth rather than an exact fit: a resolution change would otherwise
 * reallocate on every call, and a stale larger buffer costs nothing.
 */
function growFloat(current: Float32Array, needed: number): Float32Array {
  if (current.length >= needed) return current;
  let size = Math.max(1024, current.length);
  while (size < needed) size *= 2;
  return new Float32Array(size);
}

function growDouble(current: Float64Array, needed: number): Float64Array {
  if (current.length >= needed) return current;
  let size = Math.max(1024, current.length);
  while (size < needed) size *= 2;
  return new Float64Array(size);
}

function growInt32(current: Int32Array, needed: number): Int32Array {
  if (current.length >= needed) return current;
  let size = Math.max(1024, current.length);
  while (size < needed) size *= 2;
  return new Int32Array(size);
}

/** The dithered raster, grown on demand and reused by every call. */
let rasterSrc = new Float32Array(0);
/** The algorithm's output raster (the algorithms write into a separate buffer). */
let rasterDst = new Float32Array(0);
/** Present cell + value, per raster slot, for `smoothField`. `NaN` = empty. */
let smoothValues = new Float32Array(0);
/** Summed-area table of `smoothValues`. */
let smoothSums = new Float64Array(0);
/** Summed-area table of "is this slot a cell". */
let smoothCounts = new Int32Array(0);

/**
 * Both dither rasters at least `total` long, `rasterDst` never shorter than
 * `rasterSrc`.
 *
 * `applyDitherAlgorithm` starts with `dest.set(src)`, which copies
 * `src.length` elements rather than `cols * rows`, so a destination shorter
 * than the (over-allocated) source would throw. Growing both from the same
 * request keeps them equal in practice; this is the belt to that braces.
 */
function prepareRasters(total: number): void {
  rasterSrc = growFloat(rasterSrc, total);
  rasterDst = growFloat(rasterDst, total);
  if (rasterDst.length < rasterSrc.length) rasterDst = growFloat(rasterDst, rasterSrc.length);
}

/* ------------------------------------------------------------------------- */
/* Shared helpers                                                            */
/* ------------------------------------------------------------------------- */

/** `out` when it is the right size, a fresh field otherwise. */
function resolveOut(out: Float32Array | undefined, count: number): Float32Array {
  if (out && out.length === count) return out;
  return new Float32Array(count);
}

/**
 * A field value as the algorithms and the level set expect it: finite and 0–1.
 *
 * NaN is the one value that must never reach a level set — `Math.round(NaN)`
 * is NaN, and one NaN in a size or colour link blanks that cell for good. An
 * input of NaN reads as 0 here.
 */
function sanitize(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value >= 1 ? 1 : value;
}

/** `levels` as a whole number in [2, 256]. */
function levelCount(levels: number): number {
  const n = Math.round(Number.isFinite(levels) ? levels : MIN_LEVELS);
  return n < MIN_LEVELS ? MIN_LEVELS : n > MAX_LEVELS ? MAX_LEVELS : n;
}

/* ------------------------------------------------------------------------- */
/* Dither                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * Dither a per-cell field into `levels` evenly spaced levels, on the grid's
 * logical raster.
 *
 * `values` is one 0–1 value per cell (`cells.count` long); values outside that
 * range are clamped first, so a link that overshoots cannot push an algorithm
 * outside the quantizer's assumptions. The result is always on the level set
 * `{0, 1/(levels−1), …, 1}` and never NaN.
 *
 * `'none'` is a plain nearest-level quantization, which is what
 * `applyDitherAlgorithm` does for it — the ordered threshold with no dithering.
 *
 * Pass `out` to reuse a buffer; it is returned, or a fresh field when it is the
 * wrong length.
 */
export function ditherField(
  values: Float32Array,
  cells: CellBuffer,
  algorithm: DitherAlgorithm,
  levels: number,
  params?: DitherParams,
  out?: Float32Array
): Float32Array {
  const count = cells.count;
  const dest = resolveOut(out, count);
  if (count === 0) return dest;

  const lc = levelCount(levels);
  const steps = lc - 1;
  const cols = cells.rasterCols;
  const rows = cells.rasterRows;
  const total = cols * rows;

  // A grid that resolves to cells but no raster (a caller-built CellBuffer)
  // still has to answer honestly: quantize without neighbours.
  if (cols < 1 || rows < 1) {
    for (let i = 0; i < count; i++) dest[i] = Math.round(sanitize(values[i]) * steps) / steps;
    return dest;
  }

  prepareRasters(total);
  const src = rasterSrc;
  const rasterDest = rasterDst;

  // Sentinel first: a slot no cell addresses is transparent, not black.
  src.fill(EMPTY_SLOT, 0, total);

  const rowIndex = cells.row;
  const colIndex = cells.col;
  const limit = Math.min(count, Math.min(rowIndex.length, colIndex.length));
  for (let i = 0; i < limit; i++) {
    const y = rowIndex[i];
    const x = colIndex[i];
    if (y < 0 || y >= rows || x < 0 || x >= cols) continue;
    src[y * cols + x] = sanitize(values[i]);
  }

  applyDitherAlgorithm(src, rasterDest, cols, rows, algorithm, lc, params);

  /*
   * Gather, snapping to the level set on the way out.
   *
   * The algorithms already end on `Math.round(v * steps) / steps`, which is the
   * same expression, so this is normally a no-op; it is here because a gather
   * is the one place a stray value (a future algorithm, a rounded Float32
   * storage of a double) would reach a property unbounded.
   */
  for (let i = 0; i < limit; i++) {
    const y = rowIndex[i];
    const x = colIndex[i];
    if (y < 0 || y >= rows || x < 0 || x >= cols) {
      dest[i] = 0;
      continue;
    }
    const raw = rasterDest[y * cols + x];
    // `!(raw > 0)` also catches NaN and the sentinel.
    const v = raw > 0 ? (raw < 1 ? raw : 1) : 0;
    dest[i] = Math.round(v * steps) / steps;
  }
  for (let i = limit; i < count; i++) dest[i] = 0;

  return dest;
}

/* ------------------------------------------------------------------------- */
/* Steps                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * Posterize a field into `n` evenly spaced levels — the non-spatial `steps`.
 *
 * Pointwise: no raster, no neighbours, so it works on any grid and any length.
 * `n` is clamped to [2, 256] and each value is clamped to 0–1 and rounded to
 * the nearest of the `n` levels.
 */
export function stepsField(values: Float32Array, n: number, out?: Float32Array): Float32Array {
  const count = values.length;
  const dest = resolveOut(out, count);
  const steps = levelCount(n) - 1;
  for (let i = 0; i < count; i++) dest[i] = Math.round(sanitize(values[i]) * steps) / steps;
  return dest;
}

/* ------------------------------------------------------------------------- */
/* Smooth                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * Average a field over the cells within `radius` of each cell, in the logical
 * raster; empty slots do not contribute and do not count.
 *
 * Radius is in cells, clamped to 0–10 and rounded. `0` returns a copy.
 *
 * Cost is independent of the radius: two summed-area tables (present values,
 * present count) are built once over the raster and every window is then four
 * reads. The naive version is `(2r+1)²` reads per cell — 441 at radius 10.
 *
 * The window is square in `(col, row)` space, so on a hex grid it covers the
 * cells the raster says are neighbours, which is what error diffusion uses too.
 * A NaN input does not poison its neighbours: it is treated as an empty slot.
 */
export function smoothField(
  values: Float32Array,
  cells: CellBuffer,
  radius: number,
  out?: Float32Array
): Float32Array {
  const count = cells.count;
  const dest = resolveOut(out, count);
  if (count === 0) return dest;

  const safeRadius = Number.isFinite(radius) ? radius : 0;
  const r = Math.round(safeRadius < 0 ? 0 : safeRadius > MAX_RADIUS ? MAX_RADIUS : safeRadius);

  const rowIndex = cells.row;
  const colIndex = cells.col;
  const limit = Math.min(count, Math.min(rowIndex.length, colIndex.length));
  const cols = cells.rasterCols;
  const rows = cells.rasterRows;

  if (r === 0 || cols < 1 || rows < 1) {
    for (let i = 0; i < count; i++) {
      const v = values[i];
      dest[i] = Number.isFinite(v) ? v : 0;
    }
    return dest;
  }

  const total = cols * rows;
  const stride = cols + 1;
  const tableSize = (rows + 1) * stride;

  smoothValues = growFloat(smoothValues, total);
  smoothSums = growDouble(smoothSums, tableSize);
  smoothCounts = growInt32(smoothCounts, tableSize);

  const slotValues = smoothValues;
  const sums = smoothSums;
  const counts = smoothCounts;

  // NaN marks "no cell here", and the algorithms above use -1 for the same
  // thing; a slack buffer may hold stale values, so clear only what is read.
  slotValues.fill(NaN, 0, total);
  for (let i = 0; i < limit; i++) {
    const y = rowIndex[i];
    const x = colIndex[i];
    if (y < 0 || y >= rows || x < 0 || x >= cols) continue;
    const v = values[i];
    if (Number.isFinite(v)) slotValues[y * cols + x] = v;
  }

  // First row and first column of both tables are zero by definition.
  for (let x = 0; x < stride; x++) {
    sums[x] = 0;
    counts[x] = 0;
  }
  for (let y = 1; y <= rows; y++) {
    const base = y * stride;
    sums[base] = 0;
    counts[base] = 0;
  }

  for (let y = 0; y < rows; y++) {
    const rowBase = y * cols;
    const prevBase = y * stride;
    const curBase = prevBase + stride;
    let runSum = 0;
    let runCount = 0;
    for (let x = 0; x < cols; x++) {
      const value = slotValues[rowBase + x];
      if (value === value) {
        runSum += value;
        runCount += 1;
      }
      const col = x + 1;
      sums[curBase + col] = sums[prevBase + col] + runSum;
      counts[curBase + col] = counts[prevBase + col] + runCount;
    }
  }

  for (let i = 0; i < count; i++) {
    const y = rowIndex[i];
    const x = colIndex[i];
    if (y < 0 || y >= rows || x < 0 || x >= cols) {
      const v = values[i];
      dest[i] = Number.isFinite(v) ? v : 0;
      continue;
    }
    const y0 = y - r < 0 ? 0 : y - r;
    const y1 = y + r >= rows ? rows - 1 : y + r;
    const x0 = x - r < 0 ? 0 : x - r;
    const x1 = x + r >= cols ? cols - 1 : x + r;

    // Summed-area query: four corners of the window.
    const topLeft = y0 * stride + x0;
    const topRight = y0 * stride + (x1 + 1);
    const bottomLeft = (y1 + 1) * stride + x0;
    const bottomRight = (y1 + 1) * stride + (x1 + 1);

    const n = counts[bottomRight] - counts[topRight] - counts[bottomLeft] + counts[topLeft];
    dest[i] =
      n > 0
        ? (sums[bottomRight] - sums[topRight] - sums[bottomLeft] + sums[topLeft]) / n
        : 0;
  }

  return dest;
}
