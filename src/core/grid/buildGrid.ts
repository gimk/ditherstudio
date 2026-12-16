/**
 * Grid presets → a cell list (rework-plan.md §4.3).
 *
 * Every preset fills the same `CellBuffer`, so sampling, channels, bindings and
 * the renderer never learn which preset produced the cells. Each preset is one
 * builder function here; nothing downstream changes when one is added.
 *
 * Presets, by how their cells are placed:
 *
 * - lattices (`square`, `rect`, `hex`, `brick`, `diamond`, `triangle`) tile the
 *   canvas in the grid's own frame and then rotate it as a whole;
 * - `radial` places rings × sectors in polar coordinates around a centre;
 * - `scatter` places Poisson-disk (blue-noise) points.
 *
 * All of them share `push` (rotation, outside test), `assemble` (the logical
 * raster and normalized channels) and `jitterOffset`.
 *
 * The plan's invariants this file keeps:
 *
 * - **Columns across, not pixels.** Cell size is `canvasW / columns`, so changing
 *   the output size keeps the same column count and the picture keeps its detail.
 * - **The logical raster always exists.** `row` / `col` and `rasterToCell` let the
 *   existing dither code run unchanged on every preset, the ragged ones included.
 * - **A rotated grid still covers the canvas.** The cells are generated over the
 *   *rotated* canvas bounds, not the canvas rectangle, then the ones that fall
 *   outside are dropped.
 * - **Seeded, not random.** Jitter, scatter and every other "random" value is a
 *   hash of the cell's address and the seed, so the same document re-samples to
 *   the same grid.
 */

import type { GridCommon, GridSpec } from '../document/types';
import { hash2 } from './hash';
import {
  DIAMOND_LOCAL,
  HEX_FLAT_LOCAL,
  HEX_POINTY_LOCAL,
  OCTAGON_LOCAL,
  RECT_FOOTPRINT,
  TRIANGLE_UP_LOCAL,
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
    case 'brick':
      return buildBricks(frame, spec.columns, spec.aspect, spec.shift);
    case 'diamond':
      return buildDiamonds(frame, spec.columns);
    case 'triangle':
      return buildTriangles(frame, spec.columns);
    case 'radial':
      return buildRadial(frame, spec.rings, spec.sectors, spec.growSectors, spec.center);
    case 'scatter':
      return buildScatter(frame, spec.density);
    default:
      throw new Error(`grid preset ${(spec as { preset: string }).preset} is not supported`);
  }
}

/** A cell this far off the canvas counts as off it. */
const EDGE_EPS = 1e-6;

/** Most points a scatter grid may hold. The sampler's cost grows with the cell count. */
const MAX_SCATTER_POINTS = 400_000;

/** Salt that keeps the scatter's random stream apart from the jitter hashes. */
const SCATTER_SALT = 0x5ca77e5;

/** Clamp a count to `[1, max]`. A non-finite value counts as 1. */
function clampCount(value: number, max: number): number {
  const n = Math.round(Number.isFinite(value) ? value : 1);
  return Math.max(1, Math.min(max, n));
}

/** Clamp a column count to something a canvas can hold. */
function columnCount(columns: number): number {
  return clampCount(columns, 4096);
}

/**
 * The four canvas corners in the grid's own frame: the frame the cell pattern
 * lives in, in the same "0..canvasW, 0..canvasH" coordinates as the cell centres.
 *
 * The grid rotates about the canvas centre, so the corners are taken back through
 * the inverse rotation. A pattern that covers these corners covers the rotated
 * canvas.
 */
function canvasCornersInGridFrame(frame: Frame): [number, number][] {
  const { canvasW, canvasH, cos, sin } = frame;
  const hw = canvasW / 2;
  const hh = canvasH / 2;
  const corners: [number, number][] = [];
  for (let k = 0; k < 4; k += 1) {
    const dx = k === 1 || k === 2 ? hw : -hw;
    const dy = k >= 2 ? hh : -hh;
    // Inverse of the grid rotation: a point in the grid frame.
    const lx = cos * dx + sin * dy;
    const ly = -sin * dx + cos * dy;
    corners.push([lx + canvasW / 2, ly + canvasH / 2]);
  }
  return corners;
}

/**
 * The extent of the canvas in the grid's own frame, with two cells of margin on
 * every side.
 *
 * The grid is generated in its own unrotated frame, so a rotated grid has to cover
 * the *rotated* canvas, whose bounds in that frame are bigger than the canvas.
 * Generating to the unrotated canvas and then rotating leaves the corners empty;
 * this is the fix.
 */
function gridBound(
  frame: Frame,
  cellW: number,
  cellH: number
): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [px, py] of canvasCornersInGridFrame(frame)) {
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
 *
 * `(px, py)` is the cell centre in the grid's own frame. `halfExtents` is the
 * footprint's box half-size for this cell's final angle; it is the same for every
 * cell of a lattice, but a radial cell has its own angle. `extraAngle` is added to
 * the grid rotation: π for a down-pointing triangle, the sector angle for a radial
 * cell.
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
  j: number,
  extraAngle = 0
): void {
  const { canvasW, canvasH, cos, sin, rad, common } = frame;

  // Grid-frame position, relative to the canvas centre.
  const lx = px - canvasW / 2;
  const ly = py - canvasH / 2;

  // Into output units: the grid rotated clockwise about the canvas centre.
  const cx = canvasW / 2 + cos * lx - sin * ly;
  const cy = canvasH / 2 + sin * lx + cos * ly;

  if (common.outside === 'drop') {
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
  sink.angle[n] = rad + extraAngle;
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
 *
 * The result is in the cell's own axes, so a caller that rotates the cell (radial)
 * turns the offset with it.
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

/**
 * `brick`: rows of rectangles, every odd row shifted by `shift` cells.
 *
 * The lattice is `rect`'s: `columns` across, `aspect` = width / height. Each odd
 * row starts `shift × cellW` further right, so the vertical joints do not line up.
 * `shift` 0.5 is the running bond of a brick wall; 0 is a plain `rect` grid.
 *
 * "Odd" is the parity of the generation row, so the pattern does not depend on
 * where the canvas starts.
 */
function buildBricks(frame: Frame, columns: number, aspect: number, shift: number): CellBuffer {
  const cols = columnCount(columns);
  const cellW = frame.canvasW / cols;
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const cellH = cellW / safeAspect;
  const safeShift = Number.isFinite(shift) ? Math.min(1, Math.max(0, shift)) : 0.5;

  const bounds = gridBound(frame, cellW, cellH);
  // One extra column each side: a shifted row reaches past the bound.
  const i0 = Math.floor(bounds.minX / cellW) - 1;
  const i1 = Math.ceil(bounds.maxX / cellW) + 1;
  const j0 = Math.floor(bounds.minY / cellH);
  const j1 = Math.ceil(bounds.maxY / cellH);

  const sink = makeSink(Math.max(0, (i1 - i0) * (j1 - j0)));
  const offX = (frame.common.offset?.x ?? 0) * cellW;
  const offY = (frame.common.offset?.y ?? 0) * cellH;
  const halfExtents = footprintHalfExtents(cellW, cellH, frame.rad);

  for (let j = j0; j < j1; j += 1) {
    const rowShift = j & 1 ? safeShift * cellW : 0;
    for (let i = i0; i < i1; i += 1) {
      const jitter = jitterOffset(frame.common, i, j, cellW, cellH);
      const px = i * cellW + cellW / 2 + rowShift + offX + jitter[0];
      const py = j * cellH + cellH / 2 + offY + jitter[1];
      push(sink, frame, cellW, cellH, halfExtents, px, py, i, j);
    }
  }

  return assemble(sink, frame, RECT_FOOTPRINT);
}

/**
 * `diamond`: a square lattice turned 45 degrees.
 *
 * `columns` diamonds across the canvas width. Each diamond's bounding box is
 * `s × s`, with `s = canvasW / columns`, and its vertices sit on the box's edge
 * midpoints. The centres form a staggered lattice: rows `s/2` apart, and within a
 * row a centre every `s`, with odd rows shifted `s/2`. That makes a diagonal
 * neighbour at `(±s/2, ±s/2)`, which is the square lattice turned 45°.
 */
function buildDiamonds(frame: Frame, columns: number): CellBuffer {
  const cols = columnCount(columns);
  const s = frame.canvasW / cols;
  const stepY = s / 2;

  const bounds = gridBound(frame, s, s);
  const i0 = Math.floor(bounds.minX / s) - 1;
  const i1 = Math.ceil(bounds.maxX / s) + 1;
  const j0 = Math.floor(bounds.minY / stepY) - 1;
  const j1 = Math.ceil(bounds.maxY / stepY) + 1;

  const sink = makeSink(Math.max(0, (i1 - i0) * (j1 - j0)));
  const offX = (frame.common.offset?.x ?? 0) * s;
  const offY = (frame.common.offset?.y ?? 0) * s;
  const halfExtents = footprintHalfExtents(s, s, frame.rad);

  for (let j = j0; j < j1; j += 1) {
    const rowShift = j & 1 ? s / 2 : 0;
    for (let i = i0; i < i1; i += 1) {
      const jitter = jitterOffset(frame.common, i, j, s, s);
      const px = i * s + rowShift + offX + jitter[0];
      const py = j * stepY + offY + jitter[1];
      push(sink, frame, s, s, halfExtents, px, py, i, j);
    }
  }

  return assemble(sink, frame, { kind: 'polygon', local: DIAMOND_LOCAL });
}

/**
 * `triangle`: alternating up and down equilateral triangles, in rows.
 *
 * `columns` sets the horizontal step between neighbouring triangles,
 * `cellW = canvasW / columns`. A triangle's base is `2·cellW` and its height
 * `√3·cellW`, which is exactly the size that tiles a strip with no gaps. Rows are
 * `√3·cellW` apart.
 *
 * In row `j`, triangle `k` is centred at `x = (k + 1)·cellW`, and points up when
 * `k + j` is even. A down triangle is the same polygon turned by π, so its
 * bounding box is the same cell and `footprintHalfExtents` is unchanged.
 *
 * The cell's `w` and `h` are the triangle's bounding box: `2·cellW` and `√3·cellW`.
 */
function buildTriangles(frame: Frame, columns: number): CellBuffer {
  const cols = columnCount(columns);
  const cellW = frame.canvasW / cols;
  const w = 2 * cellW;
  const h = Math.sqrt(3) * cellW;

  const bounds = gridBound(frame, w, h);
  const k0 = Math.floor(bounds.minX / cellW) - 2;
  const k1 = Math.ceil(bounds.maxX / cellW) + 2;
  const j0 = Math.floor(bounds.minY / h) - 1;
  const j1 = Math.ceil(bounds.maxY / h) + 1;

  const sink = makeSink(Math.max(0, (k1 - k0) * (j1 - j0)));
  const offX = (frame.common.offset?.x ?? 0) * cellW;
  const offY = (frame.common.offset?.y ?? 0) * h;
  const halfExtents = footprintHalfExtents(w, h, frame.rad);

  for (let j = j0; j < j1; j += 1) {
    for (let k = k0; k < k1; k += 1) {
      const up = ((k + j) & 1) === 0;
      // Jitter is half a step across and half a row down, as for the lattices.
      const jitter = jitterOffset(frame.common, k, j, cellW, h);
      const px = (k + 1) * cellW + offX + jitter[0];
      const py = j * h + h / 2 + offY + jitter[1];
      push(sink, frame, w, h, halfExtents, px, py, k, j, up ? 0 : Math.PI);
    }
  }

  return assemble(sink, frame, { kind: 'polygon', local: TRIANGLE_UP_LOCAL });
}

/**
 * `radial`: concentric rings cut into sectors around a centre.
 *
 * Geometry, with `dr = R / rings`:
 *
 * - **Centre.** `center` is a 0–1 fraction of the canvas, in the grid's frame, so
 *   the grid rotation turns the whole pattern about the canvas centre.
 * - **Reach.** `R` is the distance from the centre to the farthest canvas corner
 *   (in the grid frame), so the rings cover the rotated canvas. Ring `r` spans
 *   radii `[r·dr, (r+1)·dr]`.
 * - **Sectors.** Without `growSectors` every ring has `sectors` sectors. With it,
 *   ring `r` has `n_r = max(1, round(sectors · (r + ½) / (rings − ½)))`. The
 *   outermost ring then has `sectors` and inner rings proportionally fewer, so
 *   the arc length of a cell stays about `2πR / sectors` in every ring.
 * - **Cell (r, s).** Centred at radius `(r + ½)·dr` and angle
 *   `θ = (s + ½)·2π / n_r`. Its `w` is the radial depth `dr` and its `h` the arc
 *   length at mid-radius, `2π(r + ½)·dr / n_r`. Its angle is the grid rotation plus
 *   `θ`, so the local x axis points outward.
 * - **Central disc.** Ring 0 with one sector is the whole inner disc: `w = h = 2dr`,
 *   centred on `center`.
 * - **Footprint.** A rectangle, so the annular sector is approximated by a
 *   `dr × arc` box. The box has the sector's area at mid-radius, so neighbours meet
 *   without gaps, but its edges are straight where the sector's are wedge-shaped.
 *
 * The logical raster is `row` = ring and `col` = sector; outer rings are longer,
 * so the raster is ragged and the missing slots are `-1`.
 *
 * Jitter is in each cell's own axes: half a cell radially and half an arc length
 * around, turned with the cell.
 */
function buildRadial(
  frame: Frame,
  ringsIn: number,
  sectorsIn: number,
  growSectors: boolean,
  center: { x: number; y: number } | undefined
): CellBuffer {
  const rings = clampCount(ringsIn, 1000);
  const sectors = clampCount(sectorsIn, 2000);
  const ccx = (center?.x ?? 0.5) * frame.canvasW;
  const ccy = (center?.y ?? 0.5) * frame.canvasH;

  let reach = 0;
  for (const [x, y] of canvasCornersInGridFrame(frame)) {
    reach = Math.max(reach, Math.hypot(x - ccx, y - ccy));
  }
  const footprint: Footprint = RECT_FOOTPRINT;
  if (!(reach > 0) || !Number.isFinite(reach)) return assemble(makeSink(0), frame, footprint);

  const dr = reach / rings;
  // The grid offset is in cells, and a radial cell is one ring deep.
  const offX = (frame.common.offset?.x ?? 0) * dr;
  const offY = (frame.common.offset?.y ?? 0) * dr;

  const counts = new Int32Array(rings);
  let total = 0;
  for (let r = 0; r < rings; r += 1) {
    counts[r] = growSectors
      ? Math.max(1, Math.round((sectors * (r + 0.5)) / (rings - 0.5)))
      : sectors;
    total += counts[r];
  }

  const sink = makeSink(total);
  for (let r = 0; r < rings; r += 1) {
    const n = counts[r];
    for (let s = 0; s < n; s += 1) {
      // The one-sector inner ring is the disc, not an arc.
      const disc = r === 0 && n === 1;
      const theta = disc ? 0 : ((s + 0.5) * 2 * Math.PI) / n;
      const radius = disc ? 0 : (r + 0.5) * dr;
      const cellW = disc ? 2 * dr : dr;
      const cellH = disc ? 2 * dr : (2 * Math.PI * (r + 0.5) * dr) / n;

      const jitter = jitterOffset(frame.common, s, r, cellW, cellH);
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      // Jitter is in the cell's own axes, so it turns with the sector.
      const jx = jitter[0];
      const jy = jitter[1];
      const px = ccx + offX + radius * cosT + jx * cosT - jy * sinT;
      const py = ccy + offY + radius * sinT + jx * sinT + jy * cosT;

      const halfExtents = footprintHalfExtents(cellW, cellH, frame.rad + theta);
      push(sink, frame, cellW, cellH, halfExtents, px, py, s, r, theta);
    }
  }

  return assemble(sink, frame, footprint);
}

/**
 * `scatter`: blue-noise points (Bridson's Poisson-disk sampling), each cell a
 * regular octagon.
 *
 * `density` 0–1 sets the minimum distance `d` between points:
 * `d = canvasW / lerp(10, 200, density)`. Density 0 puts about ten points across
 * the canvas, density 1 about two hundred, and no two points are closer than `d`.
 *
 * Points are generated over the rotated bounds (`gridBound`), so a rotated grid
 * still covers the canvas. Every cell is `d × d`, with the octagon footprint.
 *
 * The logical raster sorts the points into horizontal bands of height `d` (by
 * grid-frame y), then by x inside each band. `row` is the band and `col` the index
 * inside it. The bands are only a logical address, not a lattice.
 *
 * Seeded: each candidate is `hash2(seed, draw, SCATTER_SALT)` for a running draw
 * counter, so the same seed gives the same points. At most `MAX_SCATTER_POINTS`.
 */
function buildScatter(frame: Frame, density: number): CellBuffer {
  const t = Number.isFinite(density) ? Math.min(1, Math.max(0, density)) : 0.5;
  const d = frame.canvasW / (10 + 190 * t);
  const footprint: Footprint = { kind: 'polygon', local: OCTAGON_LOCAL };
  if (!(d > 0) || !Number.isFinite(d)) return assemble(makeSink(0), frame, footprint);

  const { minX, maxX, minY, maxY } = gridBound(frame, d, d);
  const width = maxX - minX;
  const height = maxY - minY;

  // Background grid for the neighbour test: a cell of d/√2 holds at most one
  // point, so any point closer than d is within two cells of this one.
  const cs = d / Math.SQRT2;
  const gw = Math.ceil(width / cs) + 1;
  const gh = Math.ceil(height / cs) + 1;
  const owner = new Int32Array(gw * gh).fill(-1);

  const xs: number[] = [];
  const ys: number[] = [];
  const active: number[] = [];
  const seed = frame.common.seed | 0;
  let draw = 0;
  const random = (): number => hash2(seed, draw++, SCATTER_SALT);

  const cellX = (x: number): number => Math.floor((x - minX) / cs);
  const cellY = (y: number): number => Math.floor((y - minY) / cs);

  const isClear = (x: number, y: number): boolean => {
    const gx = cellX(x);
    const gy = cellY(y);
    for (let yy = Math.max(0, gy - 2); yy <= Math.min(gh - 1, gy + 2); yy += 1) {
      for (let xx = Math.max(0, gx - 2); xx <= Math.min(gw - 1, gx + 2); xx += 1) {
        const other = owner[yy * gw + xx];
        if (other >= 0) {
          const dx = xs[other] - x;
          const dy = ys[other] - y;
          if (dx * dx + dy * dy < d * d) return false;
        }
      }
    }
    return true;
  };

  const add = (x: number, y: number): void => {
    const index = xs.length;
    xs.push(x);
    ys.push(y);
    active.push(index);
    owner[cellY(y) * gw + cellX(x)] = index;
  };

  add(minX + random() * width, minY + random() * height);
  while (active.length > 0 && xs.length < MAX_SCATTER_POINTS) {
    // Bridson: grow from a random active point, trying 30 candidates in the
    // annulus [d, 2d]; a point with none left is retired.
    const slot = Math.floor(random() * active.length);
    const from = active[slot];
    let placed = false;
    for (let attempt = 0; attempt < 30 && !placed; attempt += 1) {
      const angle = random() * 2 * Math.PI;
      const radius = d * (1 + random());
      const x = xs[from] + Math.cos(angle) * radius;
      const y = ys[from] + Math.sin(angle) * radius;
      if (x < minX || x >= maxX || y < minY || y >= maxY) continue;
      if (!isClear(x, y)) continue;
      add(x, y);
      placed = true;
    }
    if (!placed) {
      active[slot] = active[active.length - 1];
      active.pop();
    }
  }

  const n = xs.length;
  const band = new Int32Array(n);
  for (let k = 0; k < n; k += 1) band[k] = Math.floor((ys[k] - minY) / d);
  const order = Array.from({ length: n }, (_, k) => k).sort(
    (a, b) => band[a] - band[b] || xs[a] - xs[b]
  );

  const sink = makeSink(n);
  const offX = (frame.common.offset?.x ?? 0) * d;
  const offY = (frame.common.offset?.y ?? 0) * d;
  const halfExtents = footprintHalfExtents(d, d, frame.rad);

  let row = -1;
  let col = 0;
  for (const k of order) {
    if (band[k] !== row) {
      row = band[k];
      col = 0;
    }
    const jitter = jitterOffset(frame.common, col, row, d, d);
    const px = xs[k] + offX + jitter[0];
    const py = ys[k] + offY + jitter[1];
    push(sink, frame, d, d, halfExtents, px, py, col, row);
    col += 1;
  }

  return assemble(sink, frame, footprint);
}
