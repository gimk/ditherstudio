/**
 * Footprint geometry: the shapes sampling reads the image through, and the
 * helper that turns one cell into output-space vertices.
 *
 * Kept apart from `types.ts` so the type file stays a type file, and apart from
 * `buildGrid.ts` so the sampler does not have to import the grid builder to know
 * what a cell looks like.
 */

import type { CellBuffer, Footprint } from './types';

/** Most vertices a footprint can have. A hexagon uses 6. */
export const MAX_FOOTPRINT_VERTICES = 16;

/** A cell that is a rectangle: no per-cell vertex data at all. */
export const RECT_FOOTPRINT: Footprint = { kind: 'rect' };

/**
 * A pointy-top hexagon in cell-local units, as x,y pairs.
 *
 * Local units are "a cell of `w = h = 1`": the sampler scales by `w[i]` / `h[i]`
 * and rotates by `angle[i]`. The six vertices land exactly on the half-unit box,
 * so the cell's bounding box really is `w × h` — which is what `buildGrid`
 * reports and what the "outside the canvas" test reads.
 *
 * Pointy-top means a vertex points up the screen (which is −y, and irrelevant
 * because the hexagon is symmetric either way).
 */
export const HEX_POINTY_LOCAL = new Float32Array([
  0, 0.5, 0.5, 0.25, 0.5, -0.25, 0, -0.5, -0.5, -0.25, -0.5, 0.25,
]);

/** A flat-top hexagon in cell-local units. The pointy one turned a quarter. */
export const HEX_FLAT_LOCAL = new Float32Array([
  0.5, 0, 0.25, 0.5, -0.25, 0.5, -0.5, 0, -0.25, -0.5, 0.25, -0.5,
]);

/**
 * A diamond: a square turned 45°, its vertices on the midpoints of the unit box's
 * edges. Its bounding box is the unit box, so `w = h` is the diamond's span.
 */
export const DIAMOND_LOCAL = new Float32Array([0, 0.5, 0.5, 0, 0, -0.5, -0.5, 0]);

/**
 * An up-pointing triangle: apex at the top of the unit box (y = −0.5, since y runs
 * down the screen), base along the bottom edge. A down-pointing triangle is this
 * same polygon with the cell's angle turned by π, which keeps the bounding box.
 */
export const TRIANGLE_UP_LOCAL = new Float32Array([0, -0.5, 0.5, 0.5, -0.5, 0.5]);

/**
 * A regular octagon with circumradius 0.5, so its bounding box is the unit box.
 * Vertices at multiples of π/4, starting on the +x axis.
 */
export const OCTAGON_LOCAL: Float32Array = (() => {
  const out = new Float32Array(16);
  for (let k = 0; k < 8; k += 1) {
    out[k * 2] = 0.5 * Math.cos((k * Math.PI) / 4);
    out[k * 2 + 1] = 0.5 * Math.sin((k * Math.PI) / 4);
  }
  return out;
})();

/**
 * Write cell `i`'s footprint as output-space vertices into `out` — x,y pairs, in
 * order around the shape (which for a hexagon is the polygon's own order).
 *
 * Returns the number of vertices written: 4 for a rectangle, one per polygon
 * vertex otherwise. `out` must hold at least `2 * MAX_FOOTPRINT_VERTICES` numbers
 * so the caller can allocate it once and reuse it for every cell.
 */
export function writeFootprint(cells: CellBuffer, i: number, out: Float32Array): number {
  const cx = cells.cx[i];
  const cy = cells.cy[i];
  const hw = cells.w[i] * 0.5;
  const hh = cells.h[i] * 0.5;
  const cos = Math.cos(cells.angle[i]);
  const sin = Math.sin(cells.angle[i]);

  const footprint = cells.footprint;
  if (footprint.kind === 'rect') {
    // Four half-extent corners in cell-local units, rotated and placed. Written
    // out rather than looped over a local array: this runs 100k times per
    // sample, and four allocations per cell is four allocations too many.
    out[0] = cx + cos * hw - sin * hh;
    out[1] = cy + sin * hw + cos * hh;

    out[2] = cx + cos * hw - sin * -hh;
    out[3] = cy + sin * hw + cos * -hh;

    out[4] = cx + cos * -hw - sin * -hh;
    out[5] = cy + sin * -hw + cos * -hh;

    out[6] = cx + cos * -hw - sin * hh;
    out[7] = cy + sin * -hw + cos * hh;
    return 4;
  }

  const local = footprint.local;
  const n = Math.min(MAX_FOOTPRINT_VERTICES, local.length >> 1);
  for (let k = 0; k < n; k += 1) {
    // Local units are a unit cell, so scaling by w and h is the whole mapping.
    const x = local[k * 2] * cells.w[i];
    const y = local[k * 2 + 1] * cells.h[i];
    out[k * 2] = cx + cos * x - sin * y;
    out[k * 2 + 1] = cy + sin * x + cos * y;
  }
  return n;
}

/**
 * Half-extents of the box that contains every footprint shape the same way, so
 * the "entirely outside the canvas" test is one formula for all presets: a
 * rotated `w × h` box has half-extents
 * `(|cos|·w + |sin|·h) / 2` and `(|sin|·w + |cos|·h) / 2`.
 *
 * A box that misses the canvas proves the footprint inside it misses the canvas
 * too; the test may keep a cell that is really outside, never drop one that
 * touches.
 */
export function footprintHalfExtents(
  w: number,
  h: number,
  angle: number
): { ex: number; ey: number } {
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  return { ex: (cos * w + sin * h) * 0.5, ey: (sin * w + cos * h) * 0.5 };
}
