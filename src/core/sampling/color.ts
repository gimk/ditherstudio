/**
 * Colour maths for sampling and channels: sRGB transfer functions and OKLab.
 *
 * Two rules from the plan drive this file:
 *
 * - **Average in linear light.** `rework-plan.md` §4.4: averaging sRGB values
 *   directly makes pixelated edges too dark, because sRGB is not proportional to
 *   light. Everything the sampler stores is linear.
 * - **Perceptual channels come from OKLab.** §4.5: `brightness`, `hue`,
 *   `saturation` and `chroma` use OKLab/OKLCH because it matches how people see,
 *   unlike HSL on sRGB numbers.
 *
 * Lookup tables exist because these run 100k times per sample: `Math.pow` in the
 * transfer function is the single most expensive thing in the channel stage.
 */

/** CIE standard threshold for the sRGB transfer function, in encoded units. */
const SRGB_THRESHOLD = 0.0031308;

/** The same threshold, in linear units. */
const LINEAR_THRESHOLD = 0.04045;

/**
 * sRGB-encoded 0–1 → linear light 0–1, exactly as the standard defines it.
 *
 * Values outside 0–1 are clamped: a NaN or an out-of-range number reaching here
 * would travel into every cell of the grid.
 */
export function srgbToLinear(c: number): number {
  // `!(v > 0)` rather than `v <= 0`: a NaN fails both comparisons, and a NaN
  // here would spread to every cell that touches this pixel.
  if (!(c > 0)) return 0;
  const v = c >= 1 ? 1 : c;
  return v <= LINEAR_THRESHOLD ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/** Linear light 0–1 → sRGB-encoded 0–1. The inverse of `srgbToLinear`. */
export function linearToSrgb(l: number): number {
  if (!(l > 0)) return 0;
  // Exact at 1: the formula lands on 0.9999999999999999 there, and a white pixel
  // that reads 0.9999 is a rounding artefact every later stage has to tolerate.
  if (l >= 1) return 1;
  return l <= SRGB_THRESHOLD ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055;
}

/** Every 8-bit sRGB code, as linear light. Indexed by the byte itself. */
export const SRGB8_TO_LINEAR: Float32Array = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) lut[i] = srgbToLinear(i / 255);
  return lut;
})();

/** Resolution of the linear → sRGB table. */
const INVERSE_LUT_SIZE = 4096;

/**
 * Linear light → sRGB-encoded, from a 4096-entry table with linear
 * interpolation between entries.
 *
 * Interpolated rather than rounded: the curve is steep near black, so a plain
 * nearest-index lookup bands the shadows visibly at this table size.
 * Interpolating brings the error below 1e-4 over the whole range, which is
 * under one 8-bit code — invisible, and 20× faster than `Math.pow`.
 */
export const LINEAR_TO_SRGB_LUT: Float32Array = (() => {
  const lut = new Float32Array(INVERSE_LUT_SIZE + 1);
  for (let i = 0; i <= INVERSE_LUT_SIZE; i += 1) {
    lut[i] = linearToSrgb(i / INVERSE_LUT_SIZE);
  }
  return lut;
})();

/** Linear light → sRGB-encoded, via the table. Same result as `linearToSrgb` to 1e-4. */
export function linearToSrgbLut(l: number): number {
  if (!(l > 0)) return 0;
  if (l >= 1) return 1;
  const x = l * INVERSE_LUT_SIZE;
  const i = x | 0;
  const t = x - i;
  const a = LINEAR_TO_SRGB_LUT[i];
  return a + (LINEAR_TO_SRGB_LUT[i + 1] - a) * t;
}

/** OKLab: perceptual lightness and two colour axes. */
export interface Oklab {
  /** Lightness, 0 for black, 1 for white. */
  l: number;
  /** Green–red axis. */
  a: number;
  /** Blue–yellow axis. */
  b: number;
}

/** OKLCH: the same colour in polar form. */
export interface Oklch {
  /** Lightness, as in OKLab. */
  l: number;
  /** Chroma: distance from the neutral axis. 0 is grey. */
  c: number;
  /** Hue in degrees, 0–360. */
  h: number;
}

/** A reusable OKLab value, so hot loops do not allocate one per cell. */
export function makeOklab(): Oklab {
  return { l: 0, a: 0, b: 0 };
}

/** A reusable OKLCH value, for the same reason. */
export function makeOklch(): Oklch {
  return { l: 0, c: 0, h: 0 };
}

/**
 * Linear-light RGB → OKLab (Björn Ottosson's matrices).
 *
 * Pass `out` to reuse an object; the default allocates one, which is fine for a
 * test or a single UI colour and wrong for 100k cells.
 */
export function linearRgbToOklab(r: number, g: number, b: number, out?: Oklab): Oklab {
  const target = out ?? makeOklab();

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  // Cube roots, through Math.cbrt so negatives do the right thing.
  const l3 = Math.cbrt(l);
  const m3 = Math.cbrt(m);
  const s3 = Math.cbrt(s);

  target.l = 0.2104542553 * l3 + 0.793617785 * m3 - 0.0040720468 * s3;
  target.a = 1.9779984951 * l3 - 2.428592205 * m3 + 0.4505937099 * s3;
  target.b = 0.0259040371 * l3 + 0.7827717662 * m3 - 0.808675766 * s3;
  return target;
}

/** OKLab → linear-light RGB. Not clamped: out-of-gamut colours come back out of range. */
export function oklabToLinearRgb(lab: Oklab, out?: { r: number; g: number; b: number }): {
  r: number;
  g: number;
  b: number;
} {
  const target = out ?? { r: 0, g: 0, b: 0 };
  const l3 = lab.l + 0.3963377774 * lab.a + 0.2158037573 * lab.b;
  const m3 = lab.l - 0.1055613458 * lab.a - 0.0638541728 * lab.b;
  const s3 = lab.l - 0.0894841775 * lab.a - 1.291485548 * lab.b;

  const l = l3 * l3 * l3;
  const m = m3 * m3 * m3;
  const s = s3 * s3 * s3;

  target.r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  target.g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  target.b = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return target;
}

/** OKLab → OKLCH, with the hue in degrees normalized to 0–360. */
export function oklabToOklch(lab: Oklab, out?: Oklch): Oklch {
  const target = out ?? makeOklch();
  target.l = lab.l;
  target.c = Math.sqrt(lab.a * lab.a + lab.b * lab.b);
  const deg = (Math.atan2(lab.b, lab.a) * 180) / Math.PI;
  target.h = deg < 0 ? deg + 360 : deg;
  return target;
}
