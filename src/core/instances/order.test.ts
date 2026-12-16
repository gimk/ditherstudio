import { describe, expect, it } from 'vitest';

import type { DrawOrder } from '../document/types';
import { drawPermutation, orderNeedsValues } from './order';

const GRID: DrawOrder = { by: 'grid' };
const REVERSE: DrawOrder = { by: 'reverse' };
const expr = { op: 'channel', id: 'brightness' } as const;

function isPermutation(perm: Uint32Array, n: number): boolean {
  if (perm.length !== n) return false;
  const seen = new Uint8Array(n);
  for (const index of perm) {
    if (index >= n || seen[index]) return false;
    seen[index] = 1;
  }
  return true;
}

describe('drawPermutation', () => {
  it('grid is the identity', () => {
    expect(Array.from(drawPermutation(5, GRID, null))).toEqual([0, 1, 2, 3, 4]);
  });

  it('reverse counts down', () => {
    expect(Array.from(drawPermutation(5, REVERSE, null))).toEqual([4, 3, 2, 1, 0]);
  });

  it('handles zero cells', () => {
    expect(drawPermutation(0, GRID, null).length).toBe(0);
    expect(drawPermutation(0, REVERSE, null).length).toBe(0);
  });

  it('random is a seeded permutation, the same for the same seed', () => {
    const a = drawPermutation(1000, { by: 'random', seed: 7 }, null);
    const b = drawPermutation(1000, { by: 'random', seed: 7 }, null);
    const c = drawPermutation(1000, { by: 'random', seed: 8 }, null);
    expect(isPermutation(a, 1000)).toBe(true);
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(Array.from(a)).not.toEqual(Array.from(c));
    expect(Array.from(a)).not.toEqual(Array.from(drawPermutation(1000, GRID, null)));
  });

  it('value sorts ascending, so the biggest is drawn last', () => {
    const values = Float32Array.of(0.5, 0.1, 0.9, 0.3);
    const perm = drawPermutation(4, { by: 'value', expr, descending: false }, values);
    expect(Array.from(perm)).toEqual([1, 3, 0, 2]);
  });

  it('value descending draws the smallest last', () => {
    const values = Float32Array.of(0.5, 0.1, 0.9, 0.3);
    const perm = drawPermutation(4, { by: 'value', expr, descending: true }, values);
    expect(Array.from(perm)).toEqual([2, 0, 3, 1]);
  });

  it('value sort is stable on ties', () => {
    const values = Float32Array.of(1, 0, 1, 0, 1);
    expect(Array.from(drawPermutation(5, { by: 'value', expr, descending: false }, values))).toEqual([
      1, 3, 0, 2, 4,
    ]);
    expect(Array.from(drawPermutation(5, { by: 'value', expr, descending: true }, values))).toEqual([
      0, 2, 4, 1, 3,
    ]);
  });

  it('value puts NaN at the bottom in both directions', () => {
    const values = Float32Array.of(0.5, Number.NaN, 0.2, Number.NaN);
    expect(Array.from(drawPermutation(4, { by: 'value', expr, descending: false }, values))).toEqual([
      1, 3, 2, 0,
    ]);
    expect(Array.from(drawPermutation(4, { by: 'value', expr, descending: true }, values))).toEqual([
      1, 3, 0, 2,
    ]);
  });

  it('value with no values falls back to the grid order', () => {
    expect(Array.from(drawPermutation(3, { by: 'value', expr, descending: false }, null))).toEqual([0, 1, 2]);
  });

  it('value with a constant field keeps grid order', () => {
    const values = new Float32Array(6).fill(0.4);
    expect(Array.from(drawPermutation(6, { by: 'value', expr, descending: true }, values))).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
  });

  it('reuses the output buffer when it is large enough', () => {
    const out = new Uint32Array(10);
    const perm = drawPermutation(4, REVERSE, null, out);
    expect(Array.from(perm)).toEqual([3, 2, 1, 0]);
    expect(perm.length).toBe(4);
  });

  it('sorts 100k values quickly', () => {
    const n = 100_000;
    const values = new Float32Array(n);
    let seed = 12345;
    for (let i = 0; i < n; i += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      values[i] = seed / 4294967296;
    }
    const start = performance.now();
    const perm = drawPermutation(n, { by: 'value', expr, descending: false }, values);
    const elapsed = performance.now() - start;
    expect(isPermutation(perm, n)).toBe(true);
    for (let i = 1; i < n; i += 1) {
      expect(values[perm[i - 1]]).toBeLessThanOrEqual(values[perm[i]] + 1 / 65535);
    }
    expect(elapsed).toBeLessThan(50);
  });
});

describe('orderNeedsValues', () => {
  it('is true only for value orders', () => {
    expect(orderNeedsValues(GRID)).toBe(false);
    expect(orderNeedsValues(REVERSE)).toBe(false);
    expect(orderNeedsValues({ by: 'random', seed: 1 })).toBe(false);
    expect(orderNeedsValues({ by: 'value', expr, descending: false })).toBe(true);
  });
});
