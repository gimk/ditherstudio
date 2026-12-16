/**
 * The adjust copy size of a preview frame (`previewAdjustEdge`).
 *
 * A preview halves the copy until Adjust fits in its budget, never below the
 * preview floor, and keeps the full size when there is no estimate yet.
 */

import { describe, expect, it } from 'vitest';

import { PREVIEW_ADJUST_BUDGET_MS, PREVIEW_MIN_ADJUST_EDGE, previewAdjustEdge } from './pipeline';

/** Milliseconds per pixel that make a `edge`² copy cost `ms`. */
const rate = (ms: number, edge: number): number => ms / (edge * edge);

describe('previewAdjustEdge', () => {
  it('keeps the full edge before the first measure', () => {
    expect(previewAdjustEdge(1024, 1600, 1600, 0)).toBe(1024);
  });

  it('keeps the full edge when Adjust is already within budget', () => {
    expect(previewAdjustEdge(1024, 1024, 1024, rate(PREVIEW_ADJUST_BUDGET_MS / 2, 1024))).toBe(1024);
  });

  it('halves the edge until the estimate is within budget', () => {
    // 80 ms at 1024 px: 20 ms at 512 px.
    expect(previewAdjustEdge(1024, 1024, 1024, rate(80, 1024))).toBe(512);
  });

  it('stops at the preview floor, however slow Adjust is', () => {
    expect(previewAdjustEdge(2048, 2048, 2048, rate(5000, 2048))).toBe(PREVIEW_MIN_ADJUST_EDGE);
  });

  it('never goes above a full edge that is already below the floor', () => {
    expect(previewAdjustEdge(128, 128, 128, rate(500, 128))).toBe(128);
  });

  it('counts the short side of a wide image', () => {
    // 1024 × 256 at 0.1 µs/px costs 26 ms at full size: one halving.
    const msPerPixel = 0.0001;
    expect(previewAdjustEdge(1024, 1024, 256, msPerPixel)).toBe(512);
  });
});
