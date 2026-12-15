/**
 * Grid presets → a cell list (rework-plan.md §4.3).
 *
 * Every preset fills the same `CellBuffer`, so sampling, channels, bindings and
 * the renderer never learn which preset produced the cells. Adding `brick` or
 * `radial` later is a new function here and nothing else.
 *
 * The plan's invariants this file keeps:
 *
 * - **Columns across, not pixels.** Cell size is `canvasW / columns`, so changing
 *   the output size keeps the same column count and the picture keeps its detail.
 * - **The logical raster always exists.** `row` / `col` and `rasterToCell` let the
 *   existing dither code run unchanged on hex and (later) radial grids.
 * - **A rotated grid still covers the canvas.** The cells are generated over the
 *   *rotated* canvas bounds, not the canvas rectangle, then the ones that fall
 *   outside are dropped.
 * - **Seeded, not random.** Jitter and every other "random" value is a hash of the
 *   cell's address and the seed, so the same document re-samples to the same grid.
 */

import type { GridCommon, GridSpec } from '../document/types';
import { hash2 } from './hash';
import {
  HEX_FLAT_LOCAL,
  HEX_POINTY_LOCAL,
  RECT_FOOTPRINT,
  footprintHalfExtents,
} from './footprint';
import type { CellBuffer, Footprint } from './types';

/** Everything a preset builder needs about the canvas and the common params. */
interface Frame {
  canvasW: number;
  canvasH: number;
  /** Grid rotation, radians, clockwise on screen (y down). */
  rad: number;
  cos: number;
  sin: number;
  common: GridCommon;
}

/**
 * Build the cell list for a grid spec on a canvas.
 *
 * `canvasW` / `canvasH` are output units. The result is exact-sized typed arrays,
 * and cells whose footprint is entirely outside the canvas are dropped when
 * `outside` is `'drop'` (kept otherwise, so the sampler can report `coverage` 0
 * and the instance stage can draw them as outline-only).
 */
export function buildGrid(spec: GridSpec, canvasW: number, canvasH: number): CellBuffer {
  const frame: Frame = {
    canvasW,
    canvasH,
    rad: ((spec.rotation || 0) * Math.PI) / 180,
    cos: Math.cos(((spec.rotation || 0) * Math.PI) / 180),
    sin: Math.sin(((spec.rotation || 0) * Math.PI) / 180),
    common: spec,
  };

  switch (spec.preset) {
    case 'square':
      return buildRects(frame, spec.columns, 1);
    case 'rect':
      return buildRects(frame, spec.columns, spec.aspect);
    case 'hex':
      return buildHexes(frame, spec.columns, spec.orientation);
    default:
      throw new Error(`grid preset ${spec.preset} is not implemented yet`);
  }
}

/** A cell this far off the canvas counts as off it. */
const EDGE_EPS = 1e-6;

/** Clamp a column count to something a canvas can hold. */
function columnCount(columns: number): number {
  const n = Math.round(Number.isFinite(columns) ? columns : 1);
  return Math.max(1, Math.min(4096, n));
}

/**
 * The extent of the canvas in the grid's own frame, with one extra cell of
 * margin on every side.
 *
 * The grid is generated in its own unrotated frame — that is the frame the cell
 * pattern lives in — so a rotated grid has to cover the *rotated* canvas, whose
 * bounds in that frame are bigger than the canvas. Generating to the unrotated
 * canvas and then rotating leaves the corners empty; this is the fix.
 */
function gridBound(
  frame: Frame,
  cellW: number,
  cellH: number
): { minX: number; maxX: number; minY: number; maxY: number } {
  const { canvasW, canvasH, cos, sin } = frame;
  const hw = canvasW / 2;
  const hh = canvasH / 2;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  // The four canvas corners, taken into the grid frame and back into the
  // "0..canvasW, 0..canvasH" coordinates the pattern is anchored in.
  for (let k = 0; k < 4; k += 1) {
    const dx = k === 1 || k === 2 ? hw : -hw;
    const dy = k >= 2 ? hh : -hh;
    // Inverse of the grid rotation: a point in the grid frame.
    const lx = cos * dx + sin * dy;
    const ly = -sin * dx + cos * dy;
    const px = lx + canvasW / 2;
    const py = ly + canvasH / 2;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  return {
    minX: minX - 2 * cellW,
    maxX: maxX + 2 * cellW,
    minY: minY - 2 * cellH,
    maxY: maxY + 2 * cellH,
  };
}

/** Scratch containers, filled per cell and only once per build. */
interface Sink {
  capacity: number;
  count: number;
  cx: Float32Array;
  cy: Float32Array;
  w: Float32Array;
  h: Float32Array;
  angle: Float32Array;
  i: Int32Array;
  j: Int32Array;
}

function makeSink(capacity: number): Sink {
  return {
    capacity,
    count: 0,
    cx: new Float32Array(capacity),
    cy: new Float32Array(capacity),
    w: new Float32Array(capacity),
    h: new Float32Array(capacity),
    angle: new Float32Array(capacity),
    i: new Int32Array(capacity),
    j: new Int32Array(capacity),
  };
}

/**
 * Take a generated cell into the sink, unless its footprint is entirely outside
 * the canvas and the grid drops those.
 */
function push(
  sink: Sink,
  frame: Frame,
  cellW: number,
  cellH: number,
  halfExtents: { ex: number; ey: number },
  px: number,
  py: number,
  i: number,
  j: number
): void {
  const { canvasW, canvasH, cos, sin, rad, common } = frame;

  // Grid-frame position, relative to the canvas centre.
  const lx = px - canvasW / 2;
  const ly = py - canvasH / 2;

  // Into output units: the grid rotated clockwise about the canvas centre.
  const cx = canvasW / 2 + cos * lx - sin * ly;
  const cy = canvasH / 2 + sin * lx + cos * ly;

  if (common.outside === 'drop') {
    // Constant for the whole build: the grid's own rotation does not vary per cell.
    const { ex, ey } = halfExtents;
    // EPS keeps a cell that merely touches an edge out of the list: it would
    // have zero area on the canvas and sample nothing, so a `coverage` of 0 and
    // an invisible instance is the honest result, but it costs a cell.
    if (
      cx + ex <= EDGE_EPS ||
      cx - ex >= canvasW - EDGE_EPS ||
      cy + ey <= EDGE_EPS ||
      cy - ey >= canvasH - EDGE_EPS
    ) {
      return;
    }
  }

  const n = sink.count;
  sink.cx[n] = cx;
  sink.cy[n] = cy;
  sink.w[n] = cellW;
  sink.h[n] = cellH;
  sink.angle[n] = rad;
  sink.i[n] = i;
  sink.j[n] = j;
  sink.count = n + 1;
}

/**
 * Assemble the final buffer: exact-size arrays, the logical raster, and the
 * normalized position channels.
 */
function assemble(sink: Sink, frame: Frame, footprint: Footprint): CellBuffer {
  const count = sink.count;
  const cells: CellBuffer = {
    count,
    cx: sink.cx.slice(0, count),
    cy: sink.cy.slice(0, count),
    w: sink.w.slice(0, count),
    h: sink.h.slice(0, count),
    angle: sink.angle.slice(0, count),
    u: new Float32Array(count),
    v: new Float32Array(count),
    row: new Int32Array(count),
    col: new Int32Array(count),
    rasterCols: 0,
    rasterRows: 0,
    rasterToCell: new Int32Array(0),
    footprint,
  };

  const { canvasW, canvasH } = frame;
  if (count === 0) return cells;

  // The logical raster is shifted so its minimum is 0: a rotated grid generates
  // addresses far outside the canvas, and the addresses downstream are used as
  // array indices.
  let minI = Infinity;
  let maxI = -Infinity;
  let minJ = Infinity;
  let maxJ = -Infinity;
  for (let n = 0; n < count; n += 1) {
    const i = sink.i[n];
    const j = sink.j[n];
    if (i < minI) minI = i;
    if (i > maxI) maxI = i;
    if (j < minJ) minJ = j;
    if (j > maxJ) maxJ = j;
  }
  const rasterCols = maxI - minI + 1;
  const rasterRows = maxJ - minJ + 1;
  const rasterToCell = new Int32Array(rasterCols * rasterRows).fill(-1);

  for (let n = 0; n < count; n += 1) {
    const col = sink.i[n] - minI;
    const row = sink.j[n] - minJ;
    cells.col[n] = col;
    cells.row[n] = row;
    rasterToCell[row * rasterCols + col] = n;
    cells.u[n] = cells.cx[n] / canvasW;
    cells.v[n] = cells.cy[n] / canvasH;
  }

  cells.rasterCols = rasterCols;
  cells.rasterRows = rasterRows;
  cells.rasterToCell = rasterToCell;
  return cells;
}

/**
 * A seeded displacement of up to `jitter × half a cell`, from the cell address.
 *
 * `seed + 1` and `seed + 2` rather than three values from one hash so x and y do
 * not correlate; the address is the unshifted generation index, so jitter does
 * not move when the drop does.
 */
/** Scratch for `jitterOffset`, so a 100k-cell build allocates nothing per cell. */
const JITTER: Float64Array = new Float64Array(2);

function jitterOffset(
  common: GridCommon,
  i: number,
  j: number,
  cellW: number,
  cellH: number
): Float64Array {
  const jitter = Math.min(1, Math.max(0, common.jitter || 0));
  if (jitter === 0) {
    JITTER[0] = 0;
    JITTER[1] = 0;
    return JITTER;
  }
  const seed = common.seed | 0;
  JITTER[0] = (hash2(seed, i, j) * 2 - 1) * jitter * cellW * 0.5;
  JITTER[1] = (hash2(seed + 7919, i, j) * 2 - 1) * jitter * cellH * 0.5;
  return JITTER;
}

/**
 * `square` and `rect`: a regular lattice of rectangles.
 *
 * `aspect` is width / height of one cell, so the monospace preset's ≈ 0.6 makes
 * cells taller than they are wide — the shape a character cell already has.
 */
function buildRects(frame: Frame, columns: number, aspect: number): CellBuffer {
  const cols = columnCount(columns);
  const cellW = frame.canvasW / cols;
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const cellH = cellW / safeAspect;

  const bounds = gridBound(frame, cellW, cellH);
  const i0 = Math.floor(bounds.minX / cellW);
  const i1 = Math.ceil(bounds.maxX / cellW);
  const j0 = Math.floor(bounds.minY / cellH);
  const j1 = Math.ceil(bounds.maxY / cellH);

  const sink = makeSink(Math.max(0, (i1 - i0) * (j1 - j0)));
  const offX = (frame.common.offset?.x ?? 0) * cellW;
  const offY = (frame.common.offset?.y ?? 0) * cellH;
  const halfExtents = footprintHalfExtents(cellW, cellH, frame.rad);

  for (let j = j0; j < j1; j += 1) {
    for (let i = i0; i < i1; i += 1) {
      const jitter = jitterOffset(frame.common, i, j, cellW, cellH);
      const px = i * cellW + cellW / 2 + offX + jitter[0];
      const py = j * cellH + cellH / 2 + offY + jitter[1];
      push(sink, frame, cellW, cellH, halfExtents, px, py, i, j);
    }
  }

  return assemble(sink, frame, RECT_FOOTPRINT);
}

/**
 * `hex`: a honeycomb of hexagons, pointy-top or flat-top.
 *
 * `columns` hexes across the canvas width, and `w` / `h` are the hexagon's
 * bounding box (so `w = canvasW / columns`, as for every other preset).
 * Neighbour spacing then follows from the shape:
 *
 * - pointy-top: `w = √3·R`, `h = 2R`, columns `w` apart, rows `¾h` apart, odd rows
 *   shifted `½w`;
 * - flat-top: `w = 2R`, `h = √3·R`, columns `¾w` apart, rows `h` apart, odd
 *   columns shifted `½h`.
 *
 * Either way centre-to-centre distance is the same both ways, which is what makes
 * it a honeycomb rather than a staggered rectangle grid.
 */
function buildHexes(frame: Frame, columns: number, orientation: 'pointy' | 'flat'): CellBuffer {
  const cols = columnCount(columns);
  const cellW = frame.canvasW / cols;
  const flat = orientation === 'flat';
  const cellH = flat ? (cellW * Math.sqrt(3)) / 2 : (cellW * 2) / Math.sqrt(3);

  const stepX = flat ? cellW * 0.75 : cellW;
  const stepY = flat ? cellH : cellH * 0.75;

  const bounds = gridBound(frame, cellW, cellH);
  // One extra column / row: the stagger pushes the last one past the bound.
  const i0 = Math.floor(bounds.minX / stepX) - 1;
  const i1 = Math.ceil(bounds.maxX / stepX) + 1;
  const j0 = Math.floor(bounds.minY / stepY) - 1;
  const j1 = Math.ceil(bounds.maxY / stepY) + 1;

  const sink = makeSink(Math.max(0, (i1 - i0) * (j1 - j0)));
  const offX = (frame.common.offset?.x ?? 0) * cellW;
  const offY = (frame.common.offset?.y ?? 0) * cellH;
  const halfExtents = footprintHalfExtents(cellW, cellH, frame.rad);

  for (let j = j0; j < j1; j += 1) {
    for (let i = i0; i < i1; i += 1) {
      const jitter = jitterOffset(frame.common, i, j, cellW, cellH);
      const px =
        i * stepX + cellW / 2 + (flat ? 0 : j & 1 ? stepX / 2 : 0) + offX + jitter[0];
      const py =
        j * stepY + cellH / 2 + (flat ? (i & 1 ? stepY / 2 : 0) : 0) + offY + jitter[1];
      push(sink, frame, cellW, cellH, halfExtents, px, py, i, j);
    }
  }

  return assemble(sink, frame, {
    kind: 'polygon',
    local: flat ? HEX_FLAT_LOCAL : HEX_POINTY_LOCAL,
  });
}
