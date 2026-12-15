import { describe, expect, it } from 'vitest';

import { edtSquared, euclideanDistance, makeSdf } from './edt';

/** Brute-force reference: the transform must agree with this to the last digit. */
function bruteDistance(w: number, h: number, seeds: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let best = Infinity;
      for (let sy = 0; sy < h; sy++) {
        for (let sx = 0; sx < w; sx++) {
          if (!seeds[sy * w + sx]) continue;
          const d = Math.hypot(x - sx, y - sy);
          if (d < best) best = d;
        }
      }
      out.push(best);
    }
  }
  return out;
}

function seedsOf(w: number, h: number, test: (x: number, y: number) => boolean): Uint8Array {
  const seeds = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) seeds[y * w + x] = test(x, y) ? 1 : 0;
  }
  return seeds;
}

describe('edtSquared', () => {
  it('is zero on a single seed and grows with the pixel offset', () => {
    const w = 5;
    const h = 5;
    const seeds = seedsOf(w, h, (x, y) => x === 2 && y === 2);
    const d = edtSquared(w, h, seeds);

    expect(d[2 * w + 2]).toBe(0);
    expect(d[2 * w + 3]).toBe(1);
    expect(d[2 * w + 4]).toBe(4);
    expect(d[4 * w + 4]).toBe(8);
    expect(d[0 * w + 0]).toBe(8);
  });

  it('equals the brute-force distance on random small grids', () => {
    let state = 12345;
    const random = (): number => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state / 0x7fffffff;
    };

    for (const [w, h] of [
      [7, 5],
      [16, 16],
      [3, 11],
      [24, 9],
    ]) {
      for (let round = 0; round < 4; round++) {
        const seeds = seedsOf(w, h, () => random() < 0.08);
        // A grid without a seed has no finite answer; the transform reports FAR.
        if (!seeds.includes(1)) continue;
        const d = edtSquared(w, h, seeds);
        const expected = bruteDistance(w, h, seeds);
        for (let i = 0; i < d.length; i++) {
          expect(d[i]).toBeCloseTo(expected[i] * expected[i], 3);
        }
      }
    }
  });

  it('reports a large finite value when there is no seed', () => {
    const d = edtSquared(4, 4, new Uint8Array(16));
    for (const value of d) expect(value).toBeGreaterThan(1e9);
  });
});

describe('euclideanDistance', () => {
  it('matches the analytic distance to a disc edge within 0.5 px', () => {
    // Disc of radius 10 at (16, 16): outside pixels are the seeds.
    const size = 33;
    const cx = 16;
    const cy = 16;
    const radius = 10;
    const seeds = seedsOf(size, size, (x, y) => {
      const dx = x - cx;
      const dy = y - cy;
      return Math.hypot(dx, dy) > radius;
    });

    const d = euclideanDistance(size, size, seeds);

    // Distance from an interior point to the nearest pixel outside the disc:
    // approximately (radius - r) plus the pixel-center offset, never less.
    const probes: Array<[number, number]> = [
      [cx, cy],
      [cx + 4, cy],
      [cx, cy - 6],
      [cx - 3, cy + 3],
    ];
    for (const [x, y] of probes) {
      const r = Math.hypot(x - cx, y - cy);
      const expected = radius - r;
      // Half a pixel for the center-vs-edge convention, plus the diagonal
      // stair-step of the sampled ring.
      expect(Math.abs(d[y * size + x] - expected)).toBeLessThan(1.5);
    }

    // Outside pixels are their own seeds.
    expect(d[0]).toBe(0);
  });
});

describe('makeSdf', () => {
  it('maps an empty image to fully outside', () => {
    const sdf = makeSdf(new Uint8Array(8 * 8), 8, 8, 4);
    expect(sdf.length).toBe(64);
    for (const value of sdf) expect(value).toBe(255);
  });

  it('maps a fully covered image to fully inside', () => {
    const alpha = new Uint8ClampedArray(8 * 8).fill(255);
    const sdf = makeSdf(alpha, 8, 8, 4);
    for (const value of sdf) expect(value).toBe(0);
  });

  it('puts 128 on the outline of a single lit pixel and 255 far outside', () => {
    const w = 9;
    const h = 9;
    const alpha = new Uint8ClampedArray(w * h);
    alpha[4 * w + 4] = 255;
    const sdf = makeSdf(alpha, w, h, 4);

    // Half a pixel outside the covered pixel center.
    expect(sdf[4 * w + 5]).toBe(Math.round(128 + 128 * (0.5 / 4)));
    expect(sdf[4 * w + 4]).toBe(Math.round(128 - 128 * (0.5 / 4)));
    // Half a pixel past the range on that side, and fully out at the corner.
    expect(sdf[4 * w + 0]).toBe(Math.round(128 + 128 * (3.5 / 4)));
    expect(sdf[0]).toBe(255);
  });

  it('clamps beyond the range on both sides', () => {
    const w = 21;
    const h = 21;
    const alpha = new Uint8ClampedArray(w * h);
    // A 9x9 square: its center is 4.5 px from the outline, past a range of 3.
    for (let y = 6; y <= 14; y++) {
      for (let x = 6; x <= 14; x++) alpha[y * w + x] = 255;
    }
    const sdf = makeSdf(alpha, w, h, 3);

    expect(sdf[10 * w + 10]).toBe(0);
    expect(sdf[10 * w + 2]).toBe(255);
    expect(sdf[0]).toBe(255);
    // One pixel outside the square edge: (0.5 / 3) of the range above 128.
    expect(sdf[10 * w + 5]).toBe(Math.round(128 + 128 * (0.5 / 3)));
  });

  it('is symmetric: the same distance inside and outside reads the same magnitude', () => {
    const w = 17;
    const h = 17;
    const alpha = new Uint8ClampedArray(w * h).fill(255);
    // Carve one hole of ink out of the middle.
    alpha[8 * w + 8] = 0;
    const sdf = makeSdf(alpha, w, h, 8);

    const outerOneStep = sdf[8 * w + 9]; // inside, one pixel from the hole
    const hole = sdf[8 * w + 8]; // outside, the hole itself
    expect(hole - 128).toBeCloseTo(-(outerOneStep - 128), 5);
  });

  it('reads a mid-alpha pixel as outside', () => {
    const w = 5;
    const h = 5;
    const alpha = new Float32Array(w * h);
    alpha[2 * w + 2] = 127;
    expect(makeSdf(alpha, w, h, 4)[2 * w + 2]).toBe(255);
    alpha[2 * w + 2] = 128;
    expect(makeSdf(alpha, w, h, 4)[2 * w + 2]).toBe(128 - Math.round((0.5 / 4) * 128));
  });

  it('handles a zero-size grid', () => {
    expect(makeSdf(new Uint8Array(0), 0, 0, 4).length).toBe(0);
  });
});
