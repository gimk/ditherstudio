/**
 * Runtime grid structures (rework-plan.md §7.2).
 *
 * Structure of arrays: every per-cell value is a typed array of the same length,
 * so the sampler walks one contiguous run per field and the whole buffer can be
 * handed to a worker or a GPU as transferable memory. No objects per cell — at
 * 100k cells an array of objects is 100k allocations per re-sample.
 *
 * These are engine-internal and never persisted; the persisted form is
 * `GridSpec` in `src/core/document/types.ts`.
 */

/**
 * The shape of a cell footprint. Sampling reads the image through this, whatever
 * the preset was, so nothing downstream knows whether it is a square grid or a
 * hex one.
 *
 * - `rect` — every cell is a `w[i] × h[i]` rectangle rotated by `angle[i]`,
 *   centred on `(cx[i], cy[i])`. Universal and cheap for the summed-area-table
 *   path, which is exact for axis-aligned rectangles.
 * - `polygon` — one shared polygon in cell-local units: x,y pairs for a cell of
 *   `w = h = 1`, so scale by `w[i]`, `h[i]` and rotate by `angle[i]`. A hexagon
 *   is one polygon for the whole grid, not six numbers per cell.
 */
export type Footprint = { kind: 'rect' } | { kind: 'polygon'; local: Float32Array };

/** The cell list. All lengths are `count`. */
export interface CellBuffer {
  count: number;

  /** Centre, output units. */
  cx: Float32Array;
  cy: Float32Array;

  /** Nominal size. Content scale 1.0 means exactly this. */
  w: Float32Array;
  h: Float32Array;

  /** Cell rotation, radians. The grid rotation, plus per-cell for radial. */
  angle: Float32Array;

  /**
   * Centre as a fraction of the canvas, 0–1.
   *
   * Cheap to derive but read by the position channels (`x`, `y`) on every
   * frame, so it is computed once here rather than per link evaluation.
   */
  u: Float32Array;
  v: Float32Array;

  /** Logical raster address. See `rasterToCell`. */
  row: Int32Array;
  col: Int32Array;

  /** Size of the logical raster, after the drop. */
  rasterCols: number;
  rasterRows: number;

  /**
   * `row * rasterCols + col` → cell index, `-1` for an empty slot.
   *
   * This is what lets the existing dither code — written for a `cols × rows`
   * buffer — run unchanged on any preset, including the ragged ones.
   */
  rasterToCell: Int32Array;

  /** The shape sampling reads the image through. */
  footprint: Footprint;
}

/** A `CellBuffer` with no cells, for a grid that resolved to nothing. */
export function emptyCells(): CellBuffer {
  return {
    count: 0,
    cx: new Float32Array(0),
    cy: new Float32Array(0),
    w: new Float32Array(0),
    h: new Float32Array(0),
    angle: new Float32Array(0),
    u: new Float32Array(0),
    v: new Float32Array(0),
    row: new Int32Array(0),
    col: new Int32Array(0),
    rasterCols: 0,
    rasterRows: 0,
    rasterToCell: new Int32Array(0),
    footprint: { kind: 'rect' },
  };
}
