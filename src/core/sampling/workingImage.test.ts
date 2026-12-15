import { describe, expect, it } from 'vitest';

import { srgbToLinear } from './color';
import { makeWorkingImage } from './workingImage';

/** Build an RGBA buffer from a function of the pixel position. */
function build(
  width: number,
  height: number,
  at: (x: number, y: number) => [number, number, number, number]
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = at(x, y);
      const i = (y * width + x) * 4;
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = a;
    }
  }
  return rgba;
}

describe('makeWorkingImage', () => {
  it('linearizes and keeps the size when it fits', () => {
    const rgba = build(4, 4, () => [128, 64, 255, 255]);
    const image = makeWorkingImage(rgba, 4, 4);

    expect(image.width).toBe(4);
    expect(image.height).toBe(4);
    expect(image.scale).toBe(1);
    expect(image.data.length).toBe(4 * 4 * 4);
    expect(image.data[0]).toBeCloseTo(srgbToLinear(128 / 255), 5);
    expect(image.data[1]).toBeCloseTo(srgbToLinear(64 / 255), 5);
    expect(image.data[2]).toBeCloseTo(srgbToLinear(1), 5);
    expect(image.data[3]).toBe(1);
  });

  it('premultiplies by alpha', () => {
    const rgba = build(2, 1, () => [255, 255, 255, 128]);
    const image = makeWorkingImage(rgba, 2, 1);
    const a = 128 / 255;
    expect(image.data[0]).toBeCloseTo(a, 5);
    expect(image.data[1]).toBeCloseTo(a, 5);
    expect(image.data[2]).toBeCloseTo(a, 5);
    expect(image.data[3]).toBeCloseTo(a, 5);
  });

  it('makes a transparent pixel carry no colour', () => {
    const rgba = build(1, 1, () => [255, 0, 0, 0]);
    const image = makeWorkingImage(rgba, 1, 1);
    expect(image.data[0]).toBe(0);
    expect(image.data[3]).toBe(0);
  });

  it('downscales to the maximum edge and reports the scale', () => {
    const rgba = build(200, 100, () => [10, 20, 30, 255]);
    const image = makeWorkingImage(rgba, 200, 100, 100);
    expect(image.width).toBe(100);
    expect(image.height).toBe(50);
    expect(image.scale).toBeCloseTo(0.5, 6);
    expect(image.data.length).toBe(100 * 50 * 4);
    // A flat image survives the downscale exactly.
    expect(image.data[0]).toBeCloseTo(srgbToLinear(10 / 255), 4);
  });

  it('averages in linear light when downscaling', () => {
    // 2×2 of black and white: the average is 0.5 linear, not 128/255 = 0.216.
    const rgba = build(2, 2, (x, y) => {
      const on = (x + y) % 2 === 0;
      return on ? [255, 255, 255, 255] : [0, 0, 0, 255];
    });
    const image = makeWorkingImage(rgba, 2, 2, 1);
    expect(image.width).toBe(1);
    expect(image.height).toBe(1);
    expect(image.data[0]).toBeCloseTo(0.5, 4);
    expect(image.data[3]).toBeCloseTo(1, 4);
  });

  it('weights partial coverage at the edges of a downscale', () => {
    // 3 px wide down to 2: the middle target column covers 1.5 source pixels,
    // half of pixel 1 and half of pixel 2.
    const rgba = new Uint8ClampedArray(3 * 1 * 4);
    const set = (x: number, v: number) => {
      const i = x * 4;
      rgba[i] = v;
      rgba[i + 1] = v;
      rgba[i + 2] = v;
      rgba[i + 3] = 255;
    };
    set(0, 0);
    set(1, 0);
    set(2, 255);
    const image = makeWorkingImage(rgba, 3, 1, 2);
    expect(image.width).toBe(2);
    // Target 0 covers source [0, 1.5): both black, so black.
    expect(image.data[0]).toBeCloseTo(0, 4);
    // Target 1 covers source [1.5, 3): half of black and all of white, so the
    // linear average is 1 / 1.5, not 0.5.
    expect(image.data[4]).toBeCloseTo(1 / 1.5, 4);
  });

  it('keeps alpha correct through a downscale', () => {
    // Half the pixels are transparent, so a 2×1 downscale is half transparent.
    const rgba = build(2, 1, (x) => [255, 255, 255, x === 0 ? 255 : 0]);
    const image = makeWorkingImage(rgba, 2, 1, 1);
    expect(image.data[3]).toBeCloseTo(0.5, 4);
    // The colour is premultiplied, so the average is white times half alpha.
    expect(image.data[0]).toBeCloseTo(0.5, 4);
  });

  it('rejects a buffer that is too small', () => {
    expect(() => makeWorkingImage(new Uint8ClampedArray(4), 4, 4)).toThrow(/expected/);
  });

  it('clamps a nonsense maximum edge to the default', () => {
    const rgba = build(8, 8, () => [0, 0, 0, 255]);
    const image = makeWorkingImage(rgba, 8, 8, 0);
    expect(image.width).toBe(8);
  });
});
