import { describe, expect, it } from 'vitest';

import {
  LINEAR_TO_SRGB_LUT,
  SRGB8_TO_LINEAR,
  linearRgbToOklab,
  linearToSrgb,
  linearToSrgbLut,
  makeOklab,
  makeOklch,
  oklabToLinearRgb,
  oklabToOklch,
  srgbToLinear,
} from './color';

describe('sRGB transfer function', () => {
  it('round trips', () => {
    for (const v of [0, 0.001, 0.02, 0.1, 0.5, 0.75, 0.99, 1]) {
      expect(linearToSrgb(srgbToLinear(v))).toBeCloseTo(v, 9);
    }
  });

  it('matches the standard values', () => {
    // 0.5 sRGB is 0.2140 in linear light — the reason averaging in sRGB is wrong.
    expect(srgbToLinear(0.5)).toBeCloseTo(0.21404114, 6);
    expect(srgbToLinear(0)).toBe(0);
    expect(srgbToLinear(1)).toBe(1);
    expect(linearToSrgb(0.21404114)).toBeCloseTo(0.5, 6);
    // The linear segment below the knee.
    expect(srgbToLinear(0.02)).toBeCloseTo(0.02 / 12.92, 9);
    expect(linearToSrgb(0.002)).toBeCloseTo(0.002 * 12.92, 9);
  });

  it('clamps out of range input', () => {
    expect(srgbToLinear(-1)).toBe(0);
    expect(srgbToLinear(2)).toBe(1);
    expect(srgbToLinear(NaN)).toBe(0);
    expect(linearToSrgb(-1)).toBe(0);
    expect(linearToSrgb(2)).toBe(1);
  });

  it('agrees with its lookup tables', () => {
    for (let i = 0; i < 256; i += 1) {
      expect(SRGB8_TO_LINEAR[i]).toBeCloseTo(srgbToLinear(i / 255), 6);
    }
    expect(LINEAR_TO_SRGB_LUT).toHaveLength(4097);
    for (let i = 0; i <= 1000; i += 1) {
      const v = i / 1000;
      expect(linearToSrgbLut(v)).toBeCloseTo(linearToSrgb(v), 4);
    }
    // Flat outside the unit range, like the scalar.
    expect(linearToSrgbLut(-0.5)).toBe(0);
    expect(linearToSrgbLut(1.5)).toBe(1);
  });
});

describe('OKLab', () => {
  it('puts white at L = 1 and black at L = 0', () => {
    expect(linearRgbToOklab(1, 1, 1).l).toBeCloseTo(1, 5);
    expect(linearRgbToOklab(0, 0, 0).l).toBeCloseTo(0, 9);
  });

  it('puts mid grey near L = 0.598', () => {
    // sRGB 0.5 encoded is 0.2140 linear; OKLab L of that grey is about 0.598.
    const l = linearRgbToOklab(srgbToLinear(0.5), srgbToLinear(0.5), srgbToLinear(0.5)).l;
    expect(l).toBeCloseTo(0.598, 2);
    expect(l).toBeGreaterThan(0.5);
  });

  it('keeps greys neutral', () => {
    const lab = linearRgbToOklab(0.3, 0.3, 0.3);
    // Neutral to within the published matrix's precision.
    expect(lab.a).toBeCloseTo(0, 6);
    expect(lab.b).toBeCloseTo(0, 6);
  });

  it('round trips through linear RGB', () => {
    for (const [r, g, b] of [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [0.2, 0.5, 0.9],
      [0.02, 0.03, 0.04],
    ]) {
      const back = oklabToLinearRgb(linearRgbToOklab(r, g, b));
      expect(back.r).toBeCloseTo(r, 5);
      expect(back.g).toBeCloseTo(g, 5);
      expect(back.b).toBeCloseTo(b, 5);
    }
  });

  it('reuses an out object instead of allocating', () => {
    const out = makeOklab();
    expect(linearRgbToOklab(1, 0, 0, out)).toBe(out);
    expect(out.l).toBeGreaterThan(0);
  });
});

describe('OKLCH', () => {
  it('reports chroma and hue', () => {
    const grey = oklabToOklch(linearRgbToOklab(0.5, 0.5, 0.5));
    expect(grey.c).toBeCloseTo(0, 6);

    // A saturated red is roughly 30 degrees in OKLCH.
    const red = linearRgbToOklab(1, 0, 0);
    const lch = oklabToOklch(red);
    expect(lch.c).toBeGreaterThan(0.2);
    expect(lch.h).toBeGreaterThan(20);
    expect(lch.h).toBeLessThan(45);
    expect(lch.l).toBeCloseTo(red.l, 9);
  });

  it('keeps the hue in 0–360', () => {
    for (const [r, g, b] of [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [0.1, 0.9, 0.2],
      [0.9, 0.2, 0.1],
    ]) {
      const lch = oklabToOklch(linearRgbToOklab(r, g, b));
      expect(lch.h).toBeGreaterThanOrEqual(0);
      expect(lch.h).toBeLessThan(360);
    }
  });

  it('writes into an out object', () => {
    const out = makeOklch();
    expect(oklabToOklch(linearRgbToOklab(1, 0, 0), out)).toBe(out);
  });
});
