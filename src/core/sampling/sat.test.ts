import { describe, expect, it } from 'vitest';

import { SummedAreaTable } from './sat';
import { makeWorkingImage, type WorkingImage } from './workingImage';

/** A working image from a function of the pixel position, linear premultiplied. */
function image(
  width: number,
  height: number,
  at: (x: number, y: number) => [number, number, number, number]
): WorkingImage {
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = at(x, y);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  return { width, height, scale: 1, data };
}

const out = new Float32Array(4);

describe('SummedAreaTable', () => {
  it('averages a uniform image to itself', () => {
    const sat = new SummedAreaTable(image(8, 8, () => [0.25, 0.5, 0.75, 1]));
    const covered = sat.rectMean(1, 1, 5, 6, out);
    expect(covered).toBe(1);
    expect(out[0]).toBeCloseTo(0.25, 6);
    expect(out[1]).toBeCloseTo(0.5, 6);
    expect(out[2]).toBeCloseTo(0.75, 6);
    expect(out[3]).toBeCloseTo(1, 6);
  });

  it('splits a hard edge exactly', () => {
    // 4-wide image, left two pixels black, right two white.
    const sat = new SummedAreaTable(image(4, 1, (x) => (x < 2 ? [0, 0, 0, 1] : [1, 1, 1, 1])));
    // The right two pixels.
    expect(sat.rectMean(2, 0, 4, 1, out)).toBe(1);
    expect(out[0]).toBeCloseTo(1, 6);
    // A rectangle straddling the seam, two pixels wide.
    sat.rectMean(1, 0, 3, 1, out);
    expect(out[0]).toBeCloseTo(0.5, 6);
  });

  it('handles fractional edges as areas, not as a nearest neighbour', () => {
    // One row: 0, 0, 1, 1. A rectangle from 1.5 to 2.5 covers half of pixel 1
    // (0) and half of pixel 2 (1) → 0.5.
    const sat = new SummedAreaTable(image(4, 1, (x) => (x < 2 ? [0, 0, 0, 1] : [1, 1, 1, 1])));
    sat.rectMean(1.5, 0, 2.5, 1, out);
    expect(out[0]).toBeCloseTo(0.5, 6);
    // A rectangle that is a quarter black and three quarters white.
    sat.rectMean(1.75, 0, 2.75, 1, out);
    expect(out[0]).toBeCloseTo(0.75, 6);
    // A sliver inside the black side stays black.
    sat.rectMean(1.5, 0, 1.75, 1, out);
    expect(out[0]).toBeCloseTo(0, 6);
  });

  it('reports coverage for a rectangle that hangs off the image', () => {
    const sat = new SummedAreaTable(image(4, 4, () => [1, 1, 1, 1]));
    // Half the rectangle is off the left edge.
    expect(sat.rectMean(-2, 0, 2, 4, out)).toBeCloseTo(0.5, 6);
    expect(out[0]).toBeCloseTo(1, 6);
    // Wholly outside.
    expect(sat.rectMean(-4, -4, -1, -1, out)).toBe(0);
    expect(out[0]).toBe(0);
    // Wholly inside but larger than the image.
    expect(sat.rectMean(0, 0, 8, 8, out)).toBeCloseTo(16 / 64, 6);
    expect(out[0]).toBeCloseTo(1, 6);
  });

  it('returns zero for an empty rectangle', () => {
    const sat = new SummedAreaTable(image(4, 4, () => [1, 1, 1, 1]));
    expect(sat.rectMean(2, 2, 2, 3, out)).toBe(0);
    expect(out[3]).toBe(0);
    expect(sat.rectMean(3, 2, 1, 3, out)).toBe(0);
  });

  it('is zeroed out for a rectangle that misses on one axis only', () => {
    const sat = new SummedAreaTable(image(4, 4, () => [0.5, 0.5, 0.5, 1]));
    expect(sat.rectMean(1, 6, 3, 8, out)).toBe(0);
    expect(out[0]).toBe(0);
  });

  it('agrees with a brute-force box average', () => {
    // A deterministic pseudo-random image, averaged over many rectangles by both
    // the table and a direct integration.
    const w = 32;
    const h = 24;
    const value = (x: number, y: number) => ((x * 7 + y * 13) % 17) / 17;
    const sat = new SummedAreaTable(
      image(w, h, (x, y) => [value(x, y), value(y, x), 0.5, 1])
    );

    const brute = (x0: number, y0: number, x1: number, y1: number, c: number) => {
      // Integrate pixel boxes overlapping the rectangle, by area.
      let sum = 0;
      let weight = 0;
      for (let y = Math.floor(y0); y < Math.ceil(y1); y += 1) {
        const wy = Math.min(y1, y + 1) - Math.max(y0, y);
        if (wy <= 0) continue;
        for (let x = Math.floor(x0); x < Math.ceil(x1); x += 1) {
          const wx = Math.min(x1, x + 1) - Math.max(x0, x);
          if (wx <= 0) continue;
          const v = c === 0 ? value(x, y) : c === 1 ? value(y, x) : 0.5;
          sum += v * wx * wy;
          weight += wx * wy;
        }
      }
      return weight > 0 ? sum / weight : 0;
    };

    for (const [x0, y0, x1, y1] of [
      [0, 0, 4, 4],
      [1.25, 2.5, 9.75, 7.5],
      [3, 3, 3.5, 20.25],
      [10.1, 0.9, 30.6, 23.9],
    ]) {
      const covered = sat.rectMean(x0, y0, x1, y1, out);
      expect(covered).toBeCloseTo(1, 6);
      expect(out[0]).toBeCloseTo(brute(x0, y0, x1, y1, 0), 5);
      expect(out[1]).toBeCloseTo(brute(x0, y0, x1, y1, 1), 5);
      expect(out[2]).toBeCloseTo(0.5, 6);
    }
  });

  it('builds from a real working image', () => {
    const rgba = new Uint8ClampedArray(16);
    for (let i = 0; i < 4; i += 1) {
      rgba[i * 4] = 255;
      rgba[i * 4 + 3] = 255;
    }
    const img = makeWorkingImage(rgba, 2, 2);
    const sat = new SummedAreaTable(img);
    sat.rectMean(0, 0, 2, 2, out);
    expect(out[0]).toBeCloseTo(1, 5);
    expect(out[3]).toBeCloseTo(1, 5);
  });
});
