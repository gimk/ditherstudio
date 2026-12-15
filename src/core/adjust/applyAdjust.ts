/**
 * The Adjust stage (`rework-plan.md` §3, §4.2): image-level tone and filters,
 * applied to the working image **before** sampling.
 *
 * Why here and not on the cells: in the old pipeline these ran on the grid
 * buffer, which only worked because the grid was always a rectangle. A hex,
 * radial or scattered grid has no single buffer to run them on, so they run on
 * the image, where they keep the same meaning whatever the preset.
 *
 * Two halves, in this order:
 *
 * 1. **Spatial** — denoise, blur, sharpen. Per channel on the premultiplied
 *    linear RGBA, because that is the only form in which averaging is
 *    physically meaningful: premultiplied alpha means a transparent pixel
 *    carries no colour, so a blur cannot drag black in from outside the picture.
 *    First, because they read neighbours, and a tone curve followed by a blur is
 *    not the same image as a blur followed by the same curve.
 * 2. **Tone** — brightness/contrast, curve, levels, shadows/highlights, invert,
 *    saturation. On **perceptual lightness**: each pixel goes to OKLab, the
 *    single-channel maths from `tone.ts` runs on L, and the colour axes are
 *    carried through proportionally. Running tone maths on linear RGB instead
 *    would make a "+20 contrast" move the channels at different rates and drift
 *    the hue; OKLab's L is the axis people read as brightness.
 *
 * The function returns a **new** `WorkingImage` whenever anything is active.
 * That is the cache contract: the sampler hangs mips and a summed-area table on
 * the image object, and reusing the object would serve tables built from the
 * old pixels. Neutral returns the very same object, so "no adjust" costs nothing
 * and every stage below can still compare by identity.
 */

import type { AdjustSpec, LevelsSpec } from '../document/types';
import { linearRgbToOklab, makeOklab, oklabToLinearRgb } from '../sampling/color';
import type { WorkingImage } from '../sampling/workingImage';
import { denoise } from './filters';
import {
  applyCurve,
  applyExposure,
  applyInvert,
  applyLevels,
  applyShadowsHighlights,
} from './tone';

/**
 * Long edge the `blur` range is quoted at. A blur radius is meaningless in
 * pixels without the size it belongs to: radius 4 on a 1024 px working copy is
 * four tenths of a cell on a 100-column grid, and one tenth of a cell on a
 * 1000-column grid. So the radius is scaled by the image's own long edge, and
 * the same document looks the same at any resolution.
 */
export const BLUR_REFERENCE_EDGE = 1024;

/** Sharpen's unsharp radius, quoted at `BLUR_REFERENCE_EDGE` like blur. */
const SHARPEN_RADIUS_AT_REFERENCE = 1;

/** Default levels: the whole 0–255 range, no gamma. */
const NEUTRAL_LEVELS: LevelsSpec = { black: 0, mid: 128, white: 255 };

/* -------------------------------------------------------------------------- */
/* Neutrality                                                                 */
/* -------------------------------------------------------------------------- */

function nonZero(value: number | undefined): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value !== 0;
}

function levelsOf(spec: AdjustSpec): LevelsSpec | null {
  const levels = spec.levels;
  if (!levels) return null;
  return {
    black: typeof levels.black === 'number' ? levels.black : NEUTRAL_LEVELS.black,
    mid: typeof levels.mid === 'number' ? levels.mid : NEUTRAL_LEVELS.mid,
    white: typeof levels.white === 'number' ? levels.white : NEUTRAL_LEVELS.white,
  };
}

/** Levels that change nothing: the full range through the middle. */
export function isNeutralLevels(levels: LevelsSpec | undefined | null): boolean {
  if (!levels) return true;
  const { black, mid, white } = levels;
  return (
    (black ?? NEUTRAL_LEVELS.black) === NEUTRAL_LEVELS.black &&
    (mid ?? NEUTRAL_LEVELS.mid) === NEUTRAL_LEVELS.mid &&
    (white ?? NEUTRAL_LEVELS.white) === NEUTRAL_LEVELS.white
  );
}

/**
 * True when the spec changes nothing, so `applyAdjust` can hand back the input.
 *
 * A tone curve under two points is neutral because that is what `applyCurve`
 * does with it; declaring it active here would copy a 4096 px image and throw
 * the caches away for no change at all.
 */
export function isNeutralAdjust(spec: AdjustSpec | undefined | null): boolean {
  if (!spec) return true;
  if (
    nonZero(spec.brightness) ||
    nonZero(spec.contrast) ||
    nonZero(spec.shadows) ||
    nonZero(spec.highlights) ||
    nonZero(spec.saturation) ||
    nonZero(spec.blur) ||
    nonZero(spec.sharpen) ||
    nonZero(spec.denoise)
  ) {
    return false;
  }
  if (spec.invert === true) return false;
  if (spec.toneCurve && spec.toneCurve.length >= 2) return false;
  return isNeutralLevels(spec.levels);
}

function hasSpatialOps(spec: AdjustSpec): boolean {
  return nonZero(spec.denoise) || nonZero(spec.blur) || nonZero(spec.sharpen);
}

function hasToneOps(spec: AdjustSpec): boolean {
  return !isNeutralAdjust({
    ...spec,
    blur: 0,
    sharpen: 0,
    denoise: 0,
  });
}

/* -------------------------------------------------------------------------- */
/* Scratch buffers                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Four pixel planes, reused between calls (`rework-plan.md` §7.2: buffers are
 * reallocated only when the size changes).
 *
 * They are not shared by phase — the spatial pass finishes before the tone pass
 * starts — so the same four serve both:
 *
 * | plane | spatial                             | tone                     |
 * |-------|-------------------------------------|--------------------------|
 * | `a`   | row temp for the box passes         | L before the tone chain   |
 * | `b`   | narrow kernel / blurred copy        | a (green–red)             |
 * | `c`   | wide kernel                         | b (blue–yellow)           |
 * | `d`   | the channel being filtered          | L after the tone chain    |
 */
interface Scratch {
  px: number;
  a: Float32Array;
  b: Float32Array;
  c: Float32Array;
  d: Float32Array;
}

let scratch: Scratch | null = null;

function ensureScratch(px: number): Scratch {
  if (scratch && scratch.px >= px) return scratch;
  scratch = {
    px,
    a: new Float32Array(px),
    b: new Float32Array(px),
    c: new Float32Array(px),
    d: new Float32Array(px),
  };
  return scratch;
}

/* -------------------------------------------------------------------------- */
/* Box blur on one plane                                                      */
/* -------------------------------------------------------------------------- */

function clampIndex(value: number, size: number): number {
  return value < 0 ? 0 : value >= size ? size - 1 : value;
}

/**
 * Horizontal box pass, `src` → `dst`, radius `r >= 1`, edges replicated.
 *
 * A running sum rather than the per-pixel window `applyFastBoxBlur` uses: the
 * radius here runs to 20 px on a 2048 copy, and 41 taps per pixel per pass over
 * four channels is the difference between a dial and a stall. Cost is O(1) per
 * pixel whatever the radius.
 */
function boxPassH(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < h; y += 1) {
    const base = y * w;
    let sum = 0;
    for (let k = -r; k <= r; k += 1) sum += src[base + clampIndex(k, w)];
    for (let x = 0; x < w; x += 1) {
      dst[base + x] = sum * inv;
      sum += src[base + clampIndex(x + r + 1, w)] - src[base + clampIndex(x - r, w)];
    }
  }
}

/** Vertical box pass, same rules. */
function boxPassV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const inv = 1 / (2 * r + 1);
  for (let x = 0; x < w; x += 1) {
    let sum = 0;
    for (let k = -r; k <= r; k += 1) sum += src[clampIndex(k, h) * w + x];
    for (let y = 0; y < h; y += 1) {
      dst[y * w + x] = sum * inv;
      sum += src[clampIndex(y + r + 1, h) * w + x] - src[clampIndex(y - r, h) * w + x];
    }
  }
}

/** Separable box blur at an integer radius. `src` and `dst` must differ. */
function boxBlurPlane(
  src: Float32Array,
  dst: Float32Array,
  w: number,
  h: number,
  radius: number,
  row: Float32Array,
): void {
  boxPassH(src, row, w, h, radius);
  boxPassV(row, dst, w, h, radius);
}

/**
 * Box blur at a fractional radius, in place.
 *
 * A box kernel only exists at whole radii, so anything between two of them is a
 * linear crossfade between the neighbouring kernels — and below radius 1,
 * between the source and the narrowest kernel. Without this the bottom of the
 * blur range is an on/off switch: the smallest non-zero setting jumps straight
 * to a full one-pixel average.
 */
function blurPlane(plane: Float32Array, w: number, h: number, radius: number, s: Scratch): void {
  if (!(radius > 0)) return;
  const lower = Math.floor(radius);
  const frac = radius - lower;
  const row = s.a;
  const wide = s.c;

  if (lower === 0 && frac <= 1e-4) return;

  boxBlurPlane(plane, wide, w, h, Math.max(1, lower + 1), row);
  if (lower === 0) {
    for (let i = 0, total = w * h; i < total; i += 1) {
      plane[i] += (wide[i] - plane[i]) * frac;
    }
    return;
  }

  const narrow = s.b;
  boxBlurPlane(plane, narrow, w, h, lower, row);
  if (frac <= 1e-4) {
    plane.set(narrow);
    return;
  }
  for (let i = 0, total = w * h; i < total; i += 1) {
    plane[i] = narrow[i] + (wide[i] - narrow[i]) * frac;
  }
}

/* -------------------------------------------------------------------------- */
/* Spatial pass                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Denoise, blur and sharpen, per channel on premultiplied linear RGBA, in place.
 *
 * Sharpen runs last and only on the RGB channels: its kernel overshoots, and an
 * overshooting alpha channel is a halo around the silhouette. RGB is clamped to
 * `[0, alpha]` afterwards, which is the rule premultiplied data has to obey —
 * any colour brighter than its own alpha is not a colour that exists.
 */
function spatialPass(
  data: Float32Array,
  w: number,
  h: number,
  spec: AdjustSpec,
  s: Scratch,
): void {
  const px = w * h;
  const longEdge = Math.max(w, h);
  const blurRadius = nonZero(spec.blur) ? (spec.blur as number) * (longEdge / BLUR_REFERENCE_EDGE) : 0;
  const sharpenAmount = nonZero(spec.sharpen) ? (spec.sharpen as number) / 100 : 0;
  const sharpenRadius = Math.max(
    1,
    Math.round(SHARPEN_RADIUS_AT_REFERENCE * (longEdge / BLUR_REFERENCE_EDGE)),
  );
  const denoiseStrength = spec.denoise ?? 0;
  const channel = s.d;
  const doDenoise = denoiseStrength > 0;
  const doBlur = blurRadius > 0;
  const doSharpen = sharpenAmount > 0;

  for (let c = 0; c < 4; c += 1) {
    // Alpha is blurred with the colour channels — a resampling kernel has to
    // treat a pixel as one unit — but it is never denoised or sharpened: those
    // two are colour work, and an overshooting alpha is a halo.
    const isAlpha = c === 3;
    if (isAlpha && !doBlur) continue;

    for (let i = 0; i < px; i += 1) channel[i] = data[i * 4 + c];

    if (doDenoise && !isAlpha) denoise(channel, w, h, denoiseStrength);
    if (doBlur) blurPlane(channel, w, h, blurRadius, s);

    if (doSharpen && !isAlpha) {
      const blurred = s.b;
      boxBlurPlane(channel, blurred, w, h, sharpenRadius, s.a);
      for (let i = 0; i < px; i += 1) {
        const value = channel[i] + sharpenAmount * (channel[i] - blurred[i]);
        channel[i] = value < 0 ? 0 : value > 1 ? 1 : value;
      }
    }

    for (let i = 0; i < px; i += 1) data[i * 4 + c] = channel[i];
  }

  // Premultiplied validity: alpha in 0–1, and no channel brighter than its own
  // alpha. Both filters and unsharp overshoot, so this is not theoretical.
  for (let i = 0; i < px; i += 1) {
    const o = i * 4;
    const a = data[o + 3];
    const alpha = a < 0 ? 0 : a > 1 ? 1 : a;
    data[o + 3] = alpha;
    for (let c = 0; c < 3; c += 1) {
      const v = data[o + c];
      data[o + c] = v < 0 ? 0 : v > alpha ? alpha : v;
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Tone pass                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * The tone chain, on perceptual lightness.
 *
 * Every pixel is un-premultiplied, taken to OKLab, and its L handed to the
 * single-channel functions in `tone.ts` — they work on a flat plane of 0–1
 * values and skip negatives, so a `-1` marks "transparent, leave alone" exactly
 * as the old grid buffer did.
 *
 * Colour axes (`a`, `b`) are then scaled by `L_new / L_old`, clamped to 4. A
 * curve that darkens the shadows would otherwise leave the chroma of a deep red
 * untouched in absolute terms, which reads as a neon glow in the dark; carrying
 * it with the lightness keeps the colour the same colour, darker. Invert is the
 * exception: it must flip the colour too (`a`, `b` negated), or an inverted blue
 * sky comes back as an orange sky that still thinks it is blue.
 */
function tonePass(data: Float32Array, w: number, h: number, spec: AdjustSpec, s: Scratch): void {
  const px = w * h;
  const luma = s.a;
  const chromaA = s.b;
  const chromaB = s.c;
  const tone = s.d;
  const lab = makeOklab();

  for (let i = 0; i < px; i += 1) {
    const o = i * 4;
    const alpha = data[o + 3];
    if (!(alpha > 0)) {
      luma[i] = -1;
      chromaA[i] = 0;
      chromaB[i] = 0;
      tone[i] = -1;
      continue;
    }
    const inv = 1 / alpha;
    linearRgbToOklab(data[o] * inv, data[o + 1] * inv, data[o + 2] * inv, lab);
    const l = lab.l < 0 ? 0 : lab.l > 1 ? 1 : lab.l;
    luma[i] = l;
    tone[i] = l;
    chromaA[i] = lab.a;
    chromaB[i] = lab.b;
  }

  const brightness = spec.brightness ?? 0;
  const contrast = spec.contrast ?? 0;
  const shadows = spec.shadows ?? 0;
  const highlights = spec.highlights ?? 0;
  const levels = levelsOf(spec);

  if (brightness !== 0 || contrast !== 0) applyExposure(tone, w, h, contrast, brightness);
  if (spec.toneCurve && spec.toneCurve.length >= 2) applyCurve(tone, w, h, spec.toneCurve);
  if (levels && !isNeutralLevels(levels)) applyLevels(tone, w, h, levels.black, levels.mid, levels.white);
  if (shadows !== 0 || highlights !== 0) applyShadowsHighlights(tone, w, h, shadows, highlights);
  const invert = spec.invert === true;
  if (invert) applyInvert(tone, w, h);

  const saturation = spec.saturation ?? 0;
  const chromaScale = 1 + saturation / 100;
  const rgb = { r: 0, g: 0, b: 0 };

  for (let i = 0; i < px; i += 1) {
    if (tone[i] < 0) continue;
    const o = i * 4;
    const alpha = data[o + 3];
    let a = chromaA[i];
    let b = chromaB[i];

    if (invert) {
      a = -a;
      b = -b;
    } else {
      const before = luma[i];
      const ratio = before > 1e-4 ? tone[i] / before : 0;
      const k = ratio > 4 ? 4 : ratio;
      a *= k;
      b *= k;
    }
    if (chromaScale !== 1) {
      a *= chromaScale;
      b *= chromaScale;
    }

    lab.l = tone[i];
    lab.a = a;
    lab.b = b;
    oklabToLinearRgb(lab, rgb);
    data[o] = (rgb.r < 0 ? 0 : rgb.r > 1 ? 1 : rgb.r) * alpha;
    data[o + 1] = (rgb.g < 0 ? 0 : rgb.g > 1 ? 1 : rgb.g) * alpha;
    data[o + 2] = (rgb.b < 0 ? 0 : rgb.b > 1 ? 1 : rgb.b) * alpha;
  }
}

/* -------------------------------------------------------------------------- */
/* The stage                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Apply the spec to the working image.
 *
 * Neutral in, **the same object** out. Otherwise a new image with the same
 * width, height and scale, fresh data, and no caches — so a sampler that still
 * holds the old image cannot read a mip pyramid built from the old pixels.
 */
export function applyAdjust(img: WorkingImage, spec: AdjustSpec | undefined | null): WorkingImage {
  if (!spec || isNeutralAdjust(spec)) return img;
  const adjusted = spec;
  const { width, height } = img;
  const data = new Float32Array(img.data);
  const s = ensureScratch(width * height);

  if (hasSpatialOps(adjusted)) spatialPass(data, width, height, adjusted, s);
  if (hasToneOps(adjusted)) tonePass(data, width, height, adjusted, s);

  return { width, height, scale: img.scale, data };
}

/**
 * 256-bin histogram of perceptual lightness, for the levels widget and auto
 * levels (§4.2).
 *
 * Fully transparent pixels are skipped: they have no lightness to report, and
 * counting them would pile a phantom spike into bin 0 — which is exactly where
 * auto levels looks for the black point.
 *
 * Each opaque pixel counts once, whatever its alpha, so the bins add up to the
 * number of pixels that have a colour; that sum is the `opaqueCount` auto levels
 * wants and the "N px" readout next to the widget.
 */
export function computeLightnessHistogram(img: WorkingImage): Uint32Array {
  const histogram = new Uint32Array(256);
  const { data, width, height } = img;
  const px = width * height;
  const lab = makeOklab();

  for (let i = 0; i < px; i += 1) {
    const o = i * 4;
    const alpha = data[o + 3];
    if (!(alpha > 0)) continue;
    const inv = 1 / alpha;
    linearRgbToOklab(data[o] * inv, data[o + 1] * inv, data[o + 2] * inv, lab);
    let bin = Math.round(lab.l * 255);
    if (!(bin > 0)) bin = 0;
    else if (bin > 255) bin = 255;
    histogram[bin] += 1;
  }

  return histogram;
}
