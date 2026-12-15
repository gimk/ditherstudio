/**
 * The resolution rule for the Adjust stage (`rework-plan.md` §4.2).
 *
 * The point of the function is the cost: `applyAdjust` on a 2048 px image is about
 * 350 ms of tone maths, and a slider drag cannot pay that per step. What is checked
 * here is the shape of the answer — a copy with pixels to spare for the cells it
 * feeds, quantised so the cache stays small, and clamped so it is never uselessly
 * small or larger than the working image.
 */

import { describe, expect, it } from 'vitest';

import {
  adjustResolutionEdge,
  MAX_ADJUST_EDGE,
  MIN_ADJUST_EDGE,
  nextPowerOfTwo,
  PIXELS_PER_CELL,
} from './resolution';

/** A 1600 × 1000 photo on a canvas of the same aspect, as the milestone uses. */
const PHOTO = { canvasW: 1600, canvasH: 1000, imageEdge: 1600 };

/** Cells in a `columns`-wide grid over the photo's canvas, rect or square. */
function cellsFor(columns: number, aspect = 1): number {
  return columns * Math.round((PHOTO.canvasH / (PHOTO.canvasW / columns)) * aspect);
}

describe('nextPowerOfTwo', () => {
  it('rounds up, and leaves a power of two alone', () => {
    expect(nextPowerOfTwo(640)).toBe(1024);
    expect(nextPowerOfTwo(1024)).toBe(1024);
    expect(nextPowerOfTwo(1025)).toBe(2048);
  });

  it('is safe below 1', () => {
    expect(nextPowerOfTwo(0)).toBe(1);
    expect(nextPowerOfTwo(-5)).toBe(1);
  });
});

describe('adjustResolutionEdge', () => {
  it('gives a 1200-column grid the largest copy', () => {
    expect(adjustResolutionEdge({ ...PHOTO, cellCount: cellsFor(1200) })).toBe(MAX_ADJUST_EDGE);
  });

  it('never goes below the floor, however few cells there are', () => {
    expect(adjustResolutionEdge({ ...PHOTO, cellCount: 4 })).toBe(MIN_ADJUST_EDGE);
  });

  it('scales with the column count', () => {
    const small = adjustResolutionEdge({ ...PHOTO, cellCount: cellsFor(60) });
    const large = adjustResolutionEdge({ ...PHOTO, cellCount: cellsFor(300) });
    expect(small).toBeLessThan(large);
  });

  it('asks for about eight pixels per cell, which is twice the visible floor', () => {
    // 300 columns over 1600 px: a cell is 5.33 px of canvas, so 8 px per cell is
    // 2560 px; the clamp holds it at 2048 and a cell still gets 6.8 px.
    const edge = adjustResolutionEdge({ ...PHOTO, cellCount: cellsFor(300) });
    const cellCanvasPx = PHOTO.canvasW / 300;
    expect(edge / cellCanvasPx).toBeGreaterThan(4);
    expect(edge).toBeLessThanOrEqual(MAX_ADJUST_EDGE);
    expect(PIXELS_PER_CELL).toBe(8);
  });

  it('measures in image pixels, so a large image earns a larger copy', () => {
    const cells = cellsFor(80);
    const sameSize = adjustResolutionEdge({ ...PHOTO, imageEdge: 1600, cellCount: cells });
    const double = adjustResolutionEdge({ ...PHOTO, imageEdge: 3200, cellCount: cells });
    expect(double).toBeGreaterThan(sameSize);
  });

  it('is stable: the same inputs give the same size, so a copy is reused', () => {
    const input = { ...PHOTO, cellCount: cellsFor(80) };
    expect(adjustResolutionEdge(input)).toBe(adjustResolutionEdge({ ...input }));
  });
});
