import { describe, expect, it } from 'vitest';

import { orderGlyphs } from './ordering';

describe('orderGlyphs', () => {
  const glyphs = ['@', ' ', 'o', '#'];
  const coverage = [0.4, 0, 0.15, 0.6];

  it('sorts least ink first, as indexes into the given glyphs', () => {
    const { order } = orderGlyphs(glyphs, coverage, 'coverage');
    expect(order).toEqual([1, 2, 0, 3]);
    expect(order.map((index) => glyphs[index])).toEqual([' ', 'o', '@', '#']);
  });

  it('normalizes the coverage to 0–1 in the new order', () => {
    const { order, normalized } = orderGlyphs(glyphs, coverage, 'coverage');
    expect(normalized).toHaveLength(glyphs.length);
    expect(normalized[0]).toBeCloseTo(0, 10);
    expect(normalized[normalized.length - 1]).toBeCloseTo(1, 10);
    for (let i = 0; i < order.length; i++) {
      expect(normalized[i]).toBeCloseTo((coverage[order[i]] - 0) / 0.6, 10);
    }
  });

  it('is monotonic', () => {
    const { order, normalized } = orderGlyphs(glyphs, coverage, 'coverage');
    for (let i = 1; i < order.length; i++) {
      expect(coverage[order[i]]).toBeGreaterThanOrEqual(coverage[order[i - 1]]);
      expect(normalized[i]).toBeGreaterThanOrEqual(normalized[i - 1]);
    }
  });

  it('keeps the user order for ties', () => {
    const tied = ['c', 'a', 'b'];
    const flat = [0.5, 0.5, 0.2];
    expect(orderGlyphs(tied, flat, 'coverage').order).toEqual([2, 0, 1]);
  });

  it('keeps the given order in manual mode but still normalizes', () => {
    const { order, normalized } = orderGlyphs(glyphs, coverage, 'manual');
    expect(order).toEqual([0, 1, 2, 3]);
    expect(normalized[1]).toBeCloseTo(0, 10);
    expect(normalized[3]).toBeCloseTo(1, 10);
    expect(normalized[0]).toBeCloseTo(0.4 / 0.6, 10);
  });

  it('maps a single glyph to 0', () => {
    expect(orderGlyphs(['#'], [0.7], 'coverage')).toEqual({ order: [0], normalized: [0] });
    expect(orderGlyphs(['#'], [0.7], 'manual')).toEqual({ order: [0], normalized: [0] });
  });

  it('maps a set with no spread to all zeros', () => {
    const { order, normalized } = orderGlyphs([' ', ' '], [0, 0], 'coverage');
    expect(order).toEqual([0, 1]);
    expect(normalized).toEqual([0, 0]);
  });

  it('handles an empty set', () => {
    expect(orderGlyphs([], [], 'coverage')).toEqual({ order: [], normalized: [] });
  });

  it('treats a missing or non-finite coverage as no ink', () => {
    const partial = ['a', 'b', 'c'];
    const sparse = [Number.NaN, 0.5, 0.25];
    const { order, normalized } = orderGlyphs(partial, sparse, 'coverage');
    expect(order).toEqual([0, 2, 1]);
    expect(normalized).toEqual([0, 0.5, 1]);
  });

  it('does not mutate the glyphs or the coverage arrays', () => {
    const chars = [...glyphs];
    const values = [...coverage];
    orderGlyphs(chars, values, 'coverage');
    expect(chars).toEqual(glyphs);
    expect(values).toEqual(coverage);
  });
});
