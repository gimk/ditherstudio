import { describe, expect, it } from 'vitest';

import { MipPyramid } from './mip';
import type { WorkingImage } from './workingImage';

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

describe('MipPyramid', () => {
  it('halves down to a single pixel', () => {
    const mips = new MipPyramid(image(8, 4, () => [1, 1, 1, 1]));
    expect(mips.levels.map((l) => `${l.width}x${l.height}`)).toEqual([
      '8x4',
      '4x2',
      '2x1',
      '1x1',
    ]);
    expect(mips.levelCount).toBe(4);
    expect(mips.sourceWidth).toBe(8);
    expect(mips.sourceHeight).toBe(4);
  });

  it('keeps a flat colour at every level', () => {
    const mips = new MipPyramid(image(8, 8, () => [0.2, 0.4, 0.6, 0.8]));
    for (let level = 0; level < mips.levelCount; level += 1) {
      mips.sampleBilinear(level, 4, 4, out);
      expect(out[0]).toBeCloseTo(0.2, 5);
      expect(out[1]).toBeCloseTo(0.4, 5);
      expect(out[2]).toBeCloseTo(0.6, 5);
      expect(out[3]).toBeCloseTo(0.8, 5);
    }
  });

  it('averages a checkerboard at level 1', () => {
    // 2×2 of black and white; the single level-1 pixel is the mean, 0.5.
    const mips = new MipPyramid(
      image(2, 2, (x, y) => ((x + y) % 2 === 0 ? [1, 1, 1, 1] : [0, 0, 0, 1]))
    );
    expect(mips.levels[1].data[0]).toBeCloseTo(0.5, 6);
  });

  it('bilinear-samples level 0 at pixel centres', () => {
    const mips = new MipPyramid(
      image(4, 4, (x) => [x / 4, 0, 0, 1])
    );
    // Pixel centre (1.5, 0.5) is exactly pixel 1, whose red is 1/4.
    mips.sampleBilinear(0, 1.5, 0.5, out);
    expect(out[0]).toBeCloseTo(0.25, 6);
    // Halfway between pixels 1 and 2.
    mips.sampleBilinear(0, 2, 0.5, out);
    expect(out[0]).toBeCloseTo(0.375, 6);
  });

  it('returns transparent outside the image', () => {
    const mips = new MipPyramid(image(4, 4, () => [1, 0.5, 0.25, 1]));
    for (const [x, y] of [
      [-0.5, 1],
      [1, -0.5],
      [4.5, 1],
      [1, 4.5],
      [NaN, 1],
    ]) {
      mips.sampleBilinear(0, x, y, out);
      expect([out[0], out[1], out[2], out[3]]).toEqual([0, 0, 0, 0]);
    }
  });

  it('extends the edge pixels rather than fading to black', () => {
    const mips = new MipPyramid(image(4, 4, () => [1, 1, 1, 1]));
    // Just inside the border: bilinear would reach outside, so the edge is held.
    mips.sampleBilinear(0, 0.01, 0.01, out);
    expect(out[0]).toBeCloseTo(1, 5);
    mips.sampleBilinear(0, 3.99, 3.99, out);
    expect(out[0]).toBeCloseTo(1, 5);
  });

  it('clamps a level index out of range', () => {
    const mips = new MipPyramid(image(8, 8, () => [0.5, 0.5, 0.5, 1]));
    mips.sampleBilinear(-3, 4, 4, out);
    expect(out[0]).toBeCloseTo(0.5, 5);
    mips.sampleBilinear(99, 4, 4, out);
    expect(out[0]).toBeCloseTo(0.5, 5);
  });

  it('samples the same place from a coarser level', () => {
    // Level 1's pixels are 2 level-0 pixels wide, so x = 4 lands in level-1 pixel
    // 1.5 — the same position, in a coarser grid.
    const mips = new MipPyramid(
      image(8, 8, (x) => (x < 4 ? [0, 0, 0, 1] : [1, 1, 1, 1]))
    );
    mips.sampleBilinear(1, 6, 4, out);
    expect(out[0]).toBeCloseTo(1, 5);
    mips.sampleBilinear(1, 2, 4, out);
    expect(out[0]).toBeCloseTo(0, 5);
  });

  it('handles a non-power-of-two image', () => {
    const mips = new MipPyramid(image(5, 3, () => [1, 1, 1, 1]));
    expect(mips.levels[0].width).toBe(5);
    expect(mips.levels[1].width).toBe(2);
    expect(mips.levels[1].height).toBe(1);
    for (let level = 0; level < mips.levelCount; level += 1) {
      mips.sampleBilinear(level, 2.5, 1.5, out);
      expect(out[0]).toBeCloseTo(1, 5);
    }
  });
});
