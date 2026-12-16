import { describe, expect, it } from 'vitest';

import { clippedBars } from './MiniHistogram';
import { sourceEnds } from './linkModel';

describe('clippedBars', () => {
  it('scales to the tallest bin when no bin stands far above the rest', () => {
    const { bars, clipped } = clippedBars([0, 1, 4]);
    expect(bars).toEqual([0, 0.5, 1]);
    expect(clipped.size).toBe(0);
  });

  it('cuts a lone spike, so the other bins keep a readable height', () => {
    const { bars, clipped } = clippedBars([100, 10, 5, 0]);
    expect([...clipped]).toEqual([0]);
    expect(bars[0]).toBe(1);
    // Top of the scale is 1.6 × the second tallest bin (16).
    expect(bars[1]).toBeCloseTo(Math.sqrt(10 / 16));
    expect(bars[3]).toBe(0);
  });

  it('gives zeros for an empty histogram', () => {
    expect(clippedBars([0, 0]).bars).toEqual([0, 0]);
  });
});

describe('sourceEnds', () => {
  it('names the ends of image channels in words', () => {
    expect(sourceEnds({ kind: 'channel', id: 'brightness' })).toEqual(['Dark', 'Light']);
    expect(sourceEnds({ kind: 'channel', id: 'darkness' })).toEqual(['Light', 'Dark']);
  });

  it('falls back to Low and High', () => {
    expect(sourceEnds({ kind: 'knob', id: 'k1' })).toEqual(['Low', 'High']);
    expect(sourceEnds({ kind: 'channel', id: 'random' })).toEqual(['Low', 'High']);
  });
});
