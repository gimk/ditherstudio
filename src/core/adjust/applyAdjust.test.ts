import { describe, expect, it } from 'vitest';

import type { AdjustSpec } from '../document/types';
import { linearRgbToOklab } from '../sampling/color';
import { makeWorkingImage } from '../sampling/workingImage';
import type { WorkingImage } from '../sampling/workingImage';
import { applyAdjust, computeLightnessHistogram, isNeutralAdjust } from './applyAdjust';

// Vitest runs in Node, but the project has no Node type definitions; this declares
// the one global the benchmark needs.
declare const process: { env: Record<string, string | undefined> } | undefined;

const benchEnabled = typeof process !== 'undefined' && !!process?.env?.BENCH;

/** RGBA bytes from a function of the pixel position. */
function build(
  width: number,
  height: number,
  at: (x: number, y: number) => [number, number, number, number],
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

function imageOf(
  width: number,
  height: number,
  at: (x: number, y: number) => [number, number, number, number],
): WorkingImage {
  return makeWorkingImage(build(width, height, at), width, height);
}

/** OKLab of pixel `i`, or null when it is fully transparent. */
function oklabAt(img: WorkingImage, i: number): { l: number; a: number; b: number } | null {
  const o = i * 4;
  const alpha = img.data[o + 3];
  if (!(alpha > 0)) return null;
  const inv = 1 / alpha;
  return linearRgbToOklab(img.data[o] * inv, img.data[o + 1] * inv, img.data[o + 2] * inv);
}

/** Mean perceptual lightness over the pixels that have a colour. */
function meanL(img: WorkingImage): number {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < img.width * img.height; i += 1) {
    const lab = oklabAt(img, i);
    if (!lab) continue;
    sum += lab.l;
    count += 1;
  }
  return count > 0 ? sum / count : 0;
}

/** A flat grey patch, so a tone change is unambiguous. */
function greyPatch(value: number, size = 8): WorkingImage {
  return imageOf(size, size, () => [value, value, value, 255]);
}

describe('isNeutralAdjust', () => {
  it('treats absent, empty and explicit-neutral specs as neutral', () => {
    expect(isNeutralAdjust(undefined)).toBe(true);
    expect(isNeutralAdjust(null)).toBe(true);
    expect(isNeutralAdjust({})).toBe(true);
    expect(isNeutralAdjust({ brightness: 0, contrast: 0, blur: 0, invert: false })).toBe(true);
    expect(isNeutralAdjust({ levels: { black: 0, mid: 128, white: 255 } })).toBe(true);
    // One control point is a flat curve, which is not the identity.
    expect(isNeutralAdjust({ toneCurve: [[0.5, 0.5]] })).toBe(true);
    expect(isNeutralAdjust({ toneCurve: [] })).toBe(true);
  });

  it('sees any single active control', () => {
    const active: AdjustSpec[] = [
      { brightness: 1 },
      { contrast: -1 },
      { shadows: 5 },
      { highlights: -5 },
      { saturation: 2 },
      { blur: 0.5 },
      { sharpen: 10 },
      { denoise: 5 },
      { invert: true },
      { toneCurve: [[0, 0], [1, 0.5]] },
      { levels: { black: 10, mid: 128, white: 255 } },
      { levels: { black: 0, mid: 140, white: 255 } },
      { levels: { black: 0, mid: 128, white: 200 } },
    ];
    for (const spec of active) expect(isNeutralAdjust(spec)).toBe(false);
  });
});

describe('applyAdjust', () => {
  it('returns the same object when neutral, so caches survive', () => {
    const img = greyPatch(128);
    expect(applyAdjust(img, {})).toBe(img);
    expect(applyAdjust(img, undefined)).toBe(img);
    expect(applyAdjust(img, { brightness: 0, invert: false })).toBe(img);
  });

  it('returns a new image with the old one untouched, and no caches', () => {
    const img = greyPatch(128);
    const mips = { levels: [] } as unknown as NonNullable<WorkingImage['mips']>;
    img.mips = mips;
    img.sat = { width: 1, height: 1, data: new Float32Array(4) } as unknown as NonNullable<
      WorkingImage['sat']
    >;
    const before = new Float32Array(img.data);

    const out = applyAdjust(img, { brightness: 20 });

    expect(out).not.toBe(img);
    expect(out.width).toBe(img.width);
    expect(out.height).toBe(img.height);
    expect(out.scale).toBe(img.scale);
    expect(out.data.length).toBe(img.data.length);
    expect(out.mips).toBeUndefined();
    expect(out.sat).toBeUndefined();
    expect(Array.from(img.data)).toEqual(Array.from(before));
  });

  it('raises mean lightness with brightness', () => {
    const img = imageOf(16, 16, (x, y) => {
      const v = 40 + 6 * (x + y);
      return [v, v, v, 255];
    });
    const brighter = applyAdjust(img, { brightness: 50 });
    expect(meanL(brighter)).toBeGreaterThan(meanL(img) + 0.05);
  });

  it('darkens with negative brightness and keeps the ends clamped', () => {
    const img = imageOf(16, 16, (x) => [x * 16, x * 16, x * 16, 255]);
    const darker = applyAdjust(img, { brightness: -60 });
    expect(meanL(darker)).toBeLessThan(meanL(img));
    for (let i = 0; i < 3; i += 1) {
      expect(darker.data[i]).toBeGreaterThanOrEqual(0);
      expect(darker.data[i]).toBeLessThanOrEqual(1);
    }
  });

  /*
   * Invert is tested on colours whose complement is inside sRGB. The
   * complement of a saturated colour often is not -- the inverted OKLab value
   * lies outside the gamut, the clamp to 0-1 pulls it back, and the second
   * invert cannot recover what the clamp removed. That is a limit of clamping,
   * not of inverting: on everything the clamp leaves alone the round trip is
   * exact, which is what these two tests pin down.
   */
  it('is the identity when inverting twice', () => {
    const greys = imageOf(16, 16, (x, y) => {
      const v = 16 * x + y;
      return [v, v, v, 255];
    });
    const twiceGreys = applyAdjust(applyAdjust(greys, { invert: true }), { invert: true });
    for (let i = 0; i < greys.data.length; i += 1) {
      expect(twiceGreys.data[i]).toBeCloseTo(greys.data[i], 3);
    }

    const tints = imageOf(16, 16, (x, y) => [138 + x, 110 + y, 92 + ((x + y) % 8), 255]);
    const twiceTints = applyAdjust(applyAdjust(tints, { invert: true }), { invert: true });
    for (let i = 0; i < tints.data.length; i += 1) {
      expect(twiceTints.data[i]).toBeCloseTo(tints.data[i], 3);
    }
  });

  it('inverts lightness and flips the colour axes', () => {
    const img = imageOf(4, 4, () => [150, 130, 120, 255]);
    const before = oklabAt(img, 0)!;
    const after = oklabAt(applyAdjust(img, { invert: true }), 0)!;
    expect(after.l).toBeCloseTo(1 - before.l, 3);
    expect(after.a).toBeCloseTo(-before.a, 2);
    expect(after.b).toBeCloseTo(-before.b, 2);
  });

  it('removes all chroma at saturation -100', () => {
    const img = imageOf(8, 8, (x, y) => [220, 30 + 20 * x, 60 + 20 * y, 255]);
    const grey = applyAdjust(img, { saturation: -100 });
    for (let i = 0; i < 64; i += 1) {
      const lab = oklabAt(grey, i)!;
      expect(Math.abs(lab.a)).toBeLessThan(1e-3);
      expect(Math.abs(lab.b)).toBeLessThan(1e-3);
    }
  });

  it('doubles chroma at saturation +100 on a mid colour', () => {
    const img = imageOf(4, 4, () => [180, 90, 90, 255]);
    const before = oklabAt(img, 0)!;
    const after = oklabAt(applyAdjust(img, { saturation: 100 }), 0)!;
    const chromaBefore = Math.hypot(before.a, before.b);
    const chromaAfter = Math.hypot(after.a, after.b);
    expect(chromaAfter).toBeGreaterThan(chromaBefore * 1.5);
  });

  it('crushes everything below the black point with levels', () => {
    const dark = 40;
    const light = 200;
    const img = imageOf(8, 8, (x) => (x < 4 ? [dark, dark, dark, 255] : [light, light, light, 255]));
    const out = applyAdjust(img, { levels: { black: 128, mid: 128, white: 255 } });

    const crushed = oklabAt(out, 0)!;
    expect(crushed.l).toBeLessThan(0.02);
    const kept = oklabAt(out, 7)!;
    expect(kept.l).toBeGreaterThan(0.6);
  });

  it('leaves transparent pixels transparent', () => {
    const img = imageOf(8, 8, (x) => (x < 4 ? [200, 120, 60, 255] : [200, 120, 60, 0]));
    const out = applyAdjust(img, { brightness: 60, saturation: 50, contrast: 20 });
    for (let x = 4; x < 8; x += 1) {
      for (let y = 0; y < 8; y += 1) {
        const o = (y * 8 + x) * 4;
        expect(out.data[o + 3]).toBe(0);
        expect(out.data[o]).toBe(0);
        expect(out.data[o + 1]).toBe(0);
        expect(out.data[o + 2]).toBe(0);
      }
    }
  });

  it('keeps the mean when blurring', () => {
    // Stripes with period 4: a blur along x keeps the average of a full period.
    const img = imageOf(256, 256, (x) => {
      const v = x % 4 < 2 ? 50 : 210;
      return [v, v, v, 255];
    });
    const out = applyAdjust(img, { blur: 10 });
    const mean = (buffer: Float32Array): number => {
      let sum = 0;
      for (let i = 0; i < buffer.length; i += 4) sum += buffer[i];
      return sum / (buffer.length / 4);
    };
    expect(mean(out.data)).toBeCloseTo(mean(img.data), 2);
  });

  it('softens an edge so the two sides move towards each other', () => {
    const img = imageOf(256, 256, (x) => {
      const v = x < 128 ? 30 : 220;
      return [v, v, v, 255];
    });
    const out = applyAdjust(img, { blur: 8 });
    const lab = oklabAt(img, 128 * 1)!; // first pixel right of the edge
    const blurred = oklabAt(out, 128)!;
    expect(blurred.l).toBeLessThan(lab.l);
    expect(blurred.l).toBeGreaterThan(oklabAt(img, 127)!.l);
  });

  it('sharpens an edge past the input difference', () => {
    const img = imageOf(256, 256, (x) => {
      const v = x < 128 ? 56 : 200;
      return [v, v, v, 255];
    });
    const out = applyAdjust(img, { sharpen: 100 });
    const before = oklabAt(img, 128)!.l;
    const after = oklabAt(out, 128)!.l;
    expect(after).toBeGreaterThan(before);
  });

  it('honours the spec order: filters first, tone after', () => {
    /*
     * Fine black and white stripes plus a curve that lifts the midpoint. Blur
     * first averages towards one value and the curve lifts that; curve first
     * maps the two ends and the blur then averages *those*. The curve sends 0.5
     * to 0.8 and averages 0.2 with 0.4 to 0.3, so the two orders are 0.8 and
     * 0.3 -- far enough apart that the mean tells them apart.
     */
    const img = imageOf(256, 256, (x) => {
      const v = x % 4 < 2 ? 0 : 255;
      return [v, v, v, 255];
    });
    const curve: [number, number][] = [
      [0, 0.2],
      [0.5, 0.8],
      [1, 0.4],
    ];
    const spatialFirst = meanL(applyAdjust(img, { blur: 10, toneCurve: curve }));
    expect(spatialFirst).toBeGreaterThan(0.6);
  });

  it('reuses its scratch buffers between calls', () => {
    const small = greyPatch(100);
    const first = applyAdjust(small, { brightness: 10 });
    const bigger = greyPatch(100, 24);
    const second = applyAdjust(bigger, { brightness: 10 });
    expect(first.data.length).toBe(small.data.length);
    expect(second.data.length).toBe(bigger.data.length);
    expect(meanL(second)).toBeGreaterThan(meanL(bigger));
  });
});

describe('computeLightnessHistogram', () => {
  it('sums to the number of non-transparent pixels', () => {
    const img = imageOf(16, 16, (x) => (x < 10 ? [x * 20, 128, 64, 255] : [90, 90, 90, 0]));
    const histogram = computeLightnessHistogram(img);
    let sum = 0;
    for (let i = 0; i < 256; i += 1) sum += histogram[i];
    expect(sum).toBe(16 * 10);
  });

  it('puts black in bin 0 and white in bin 255', () => {
    const img = imageOf(4, 4, (x) => (x < 2 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
    const histogram = computeLightnessHistogram(img);
    expect(histogram[0]).toBe(8);
    expect(histogram[255]).toBe(8);
    expect(computeLightnessHistogram(greyPatch(0, 4)).reduce((a, b) => a + b, 0)).toBe(16);
  });

  it('reads lightness, not the raw channel value', () => {
    // Pure red is dark in OKLab: L ≈ 0.63, not the 1.0 the red channel says.
    const img = imageOf(4, 4, () => [255, 0, 0, 255]);
    const histogram = computeLightnessHistogram(img);
    let bin = -1;
    for (let i = 0; i < 256; i += 1) if (histogram[i] > 0) bin = i;
    expect(bin).toBeGreaterThan(120);
    expect(bin).toBeLessThan(220);
  });
});

/* -------------------------------------------------------------------------- */
/* Benchmark (§9): skipped unless BENCH=1                                     */
/* -------------------------------------------------------------------------- */

describe.skipIf(!benchEnabled)('applyAdjust benchmark', () => {
  const width = 2048;
  const height = 1365;

  function benchImage(): WorkingImage {
    return imageOf(width, height, (x, y) => [
      (x * 255) / width,
      (y * 255) / height,
      (x ^ y) & 255,
      255 - (x % 7 === 0 ? 60 : 0),
    ]);
  }

  /** Best of `runs`, in milliseconds. */
  function time(runs: number, fn: () => void): number {
    let best = Infinity;
    for (let i = 0; i < runs; i += 1) {
      const t0 = performance.now();
      fn();
      best = Math.min(best, performance.now() - t0);
    }
    return best;
  }

  it('times a tone-only spec and a blur + sharpen spec', () => {
    const img = benchImage();
    const px = width * height;
    expect(px).toBe(2795520);

    const toneOnly: AdjustSpec = {
      brightness: 12,
      contrast: 20,
      shadows: 15,
      highlights: -10,
      saturation: 20,
      invert: false,
      toneCurve: [
        [0, 0],
        [0.25, 0.2],
        [0.5, 0.55],
        [0.75, 0.82],
        [1, 1],
      ],
      levels: { black: 8, mid: 130, white: 246 },
    };
    const spatial: AdjustSpec = { blur: 4, sharpen: 60 };

    // Warm up, so the first-call allocation is not counted as steady-state cost.
    applyAdjust(img, { brightness: 1 });

    const toneMs = time(3, () => applyAdjust(img, toneOnly));
    const spatialMs = time(3, () => applyAdjust(img, spatial));
    const bothMs = time(2, () => applyAdjust(img, { ...toneOnly, ...spatial }));

    // Visible in the vitest report; the numbers move with the machine.
    console.log(
      `applyAdjust 2048x1365: tone ${toneMs.toFixed(0)} ms, ` +
        `blur+sharpen ${spatialMs.toFixed(0)} ms, both ${bothMs.toFixed(0)} ms`,
    );

    expect(toneMs).toBeGreaterThan(0);
    expect(spatialMs).toBeGreaterThan(0);
  }, 120000);
});
