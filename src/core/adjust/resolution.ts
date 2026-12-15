/**
 * The resolution the Adjust stage runs at (`rework-plan.md` §4.2, §9).
 *
 * `applyAdjust` costs about 350 ms on a 2048 px image for the tone chain and about
 * 1.3 s with a blur and a sharpen, in the worker. That is fine once per source
 * image and ruinous once per slider step, so the stage runs on a **downscaled copy
 * matched to the grid**: the picture reaches the cells at a resolution no cell can
 * resolve, and a tone curve on a quarter of the pixels costs a quarter as much.
 *
 * The rule, from the plan: the copy's long edge is `8 × cells across the canvas
 * long edge`, scaled into image pixels, quantised to a power of two, and clamped
 * to 512–2048.
 *
 * - **8 px per cell** is twice the 4 px a cell must have before a lower-resolution
 *   copy starts to show (below that the sampler is reading mip levels of the copy,
 *   and the averages stop being exact).
 * - **Scaled into image pixels** because the copy is measured in image pixels while
 *   the cells are measured in output units: a 1600 px image drawn over a 800 px
 *   canvas has twice as many image pixels per cell as the canvas suggests.
 * - **Power of two** so the cache holds three or four copies instead of one per
 *   column count.
 */

/** Pixels wanted per cell in the adjust copy. Twice the 4 px visibility floor. */
export const PIXELS_PER_CELL = 8;

/** Smallest adjust copy, on the long edge. Below this a blur is meaningless. */
export const MIN_ADJUST_EDGE = 512;

/** Largest adjust copy, on the long edge. The working copy is never larger. */
export const MAX_ADJUST_EDGE = 2048;

export interface AdjustResolutionInput {
  /** Cells in the grid. Larger grids earn a larger copy. */
  cellCount: number;
  /** Canvas size, in output units. Cells are measured against it. */
  canvasW: number;
  canvasH: number;
  /** Long edge of the working image, in working pixels. */
  imageEdge: number;
}

/** The next power of two at or above `value`, or `value` itself when tiny. */
export function nextPowerOfTwo(value: number): number {
  const positive = value > 1 ? value : 1;
  return Math.pow(2, Math.ceil(Math.log2(positive)));
}

/**
 * Long edge of the adjust copy, in working-image pixels.
 *
 * The cell size comes from the cell count and the canvas **area**, not from the
 * grid's preset: a hexagon and a square of the same area are the same question
 * asked of the image, and it keeps this function free of the grid types.
 */
export function adjustResolutionEdge(input: AdjustResolutionInput): number {
  const canvasW = Math.max(1, input.canvasW);
  const canvasH = Math.max(1, input.canvasH);
  const canvasEdge = Math.max(canvasW, canvasH);
  const imageEdge = Math.max(1, input.imageEdge);
  const cells = Math.max(1, input.cellCount);

  const cellArea = (canvasW * canvasH) / cells;
  const cellEdge = Math.sqrt(cellArea) > 1e-6 ? Math.sqrt(cellArea) : 1;
  const cellsAcross = canvasEdge / cellEdge;

  const wanted = PIXELS_PER_CELL * cellsAcross * (imageEdge / canvasEdge);
  const clamped = Math.min(MAX_ADJUST_EDGE, Math.max(MIN_ADJUST_EDGE, wanted));
  return Math.min(MAX_ADJUST_EDGE, Math.max(MIN_ADJUST_EDGE, nextPowerOfTwo(clamped)));
}
