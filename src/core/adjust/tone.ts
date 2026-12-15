/**
 * Tone operations on a single-channel Float32Array of width x height (0..1).
 * A negative value is the transparency sentinel and is always skipped.
 * Every function works in place.
 */

import { createToneCurveLUT } from './curves';

/** Brightness and contrast (slider values, -100..100). Runs before curve and levels. */
export function applyExposure(buf: Float32Array, width: number, height: number, contrast: number, brightness: number): void {
  const contrastFactor = Math.tan((((contrast || 0) + 100) * Math.PI) / 400);
  const brightnessOffset = (brightness || 0) / 100.0;
  if (contrastFactor === 1.0 && brightnessOffset === 0) return;
  const total = width * height;
  for (let i = 0; i < total; i++) {
    const v = buf[i];
    if (v < 0) continue;
    buf[i] = Math.max(0, Math.min(1, (v - 0.5) * contrastFactor + 0.5 + brightnessOffset));
  }
}

/** Applies a tone curve given by its control points. No-op under two points. */
export function applyCurve(buf: Float32Array, width: number, height: number, points?: [number, number][]): void {
  const lut = points && points.length >= 2 ? createToneCurveLUT(points) : null;
  if (!lut) return;
  const total = width * height;
  for (let i = 0; i < total; i++) {
    const v = buf[i];
    if (v < 0) continue;
    buf[i] = lut[Math.max(0, Math.min(255, Math.round(v * 255)))];
  }
}

/** 3-point levels. Black, midtone and white are 0..255. */
export function applyLevels(buf: Float32Array, width: number, height: number, black = 0, mid = 128, white = 255): void {
  const inBlack = Math.max(0, Math.min(0.95, black / 255.0));
  const inWhite = Math.max(inBlack + 0.05, Math.min(1.0, white / 255.0));
  const inMid = Math.max(inBlack + 0.005, Math.min(inWhite - 0.005, mid / 255.0));
  const midNorm = (inMid - inBlack) / (inWhite - inBlack);
  const levelsGamma = Math.log(0.5) / Math.log(Math.max(0.01, Math.min(0.99, midNorm)));
  const total = width * height;
  for (let i = 0; i < total; i++) {
    let val = buf[i];
    if (val < 0) continue;
    if (val <= inBlack) {
      val = 0;
    } else if (val >= inWhite) {
      val = 1;
    } else {
      val = Math.pow((val - inBlack) / (inWhite - inBlack), levelsGamma);
    }
    buf[i] = val;
  }
}

/** Shadow and highlight lift (slider values, -100..100). */
export function applyShadowsHighlights(buf: Float32Array, width: number, height: number, shadows: number, highlights: number): void {
  const shadowAdj = (shadows || 0) / 100.0;
  const highlightAdj = (highlights || 0) / 100.0;
  if (shadowAdj === 0 && highlightAdj === 0) return;
  const total = width * height;
  for (let i = 0; i < total; i++) {
    let val = buf[i];
    if (val < 0) continue;
    if (val < 0.5) {
      val = val + shadowAdj * (0.5 - val) * 0.5;
    } else {
      val = val + highlightAdj * (val - 0.5) * 0.5;
    }
    buf[i] = Math.max(0, Math.min(1, val));
  }
}

/** Midtone gamma (slider value, -100..100). */
export function applyMidtones(buf: Float32Array, width: number, height: number, midtones: number): void {
  const midtoneGamma = Math.pow(2.0, -(midtones || 0) / 50.0);
  if (midtoneGamma === 1.0) return;
  const total = width * height;
  for (let i = 0; i < total; i++) {
    if (buf[i] < 0) continue;
    buf[i] = Math.pow(buf[i], midtoneGamma);
  }
}

/** Random noise injection. `noise` is the slider value (0 = off). */
export function applyNoise(buf: Float32Array, width: number, height: number, noise: number): void {
  const noiseAmp = (noise || 0) / 200.0;
  if (!(noiseAmp > 0)) return;
  const total = width * height;
  for (let i = 0; i < total; i++) {
    if (buf[i] < 0) continue;
    buf[i] = Math.max(0, Math.min(1, buf[i] + (Math.random() - 0.5) * noiseAmp));
  }
}

/** Posterize to 2^bits levels. Active for 1..6 bits only. */
export function applyPosterize(buf: Float32Array, width: number, height: number, bits: number): void {
  if (!(bits > 0 && bits <= 6)) return;
  const steps = Math.pow(2, bits) - 1;
  const total = width * height;
  for (let i = 0; i < total; i++) {
    if (buf[i] < 0) continue;
    buf[i] = Math.round(buf[i] * steps) / steps;
  }
}

/** Inverts the tone. */
export function applyInvert(buf: Float32Array, width: number, height: number): void {
  const total = width * height;
  for (let i = 0; i < total; i++) {
    if (buf[i] < 0) continue;
    buf[i] = 1.0 - buf[i];
  }
}

/**
 * 256-bin histogram of the opaque cells, optionally seen through a curve.
 * Returns the number of opaque cells counted.
 */
export function computeHistogram(
  buf: Float32Array,
  width: number,
  height: number,
  histogram: Uint32Array,
  curvePoints?: [number, number][]
): number {
  const curveLut = curvePoints && curvePoints.length >= 2 ? createToneCurveLUT(curvePoints) : null;
  histogram.fill(0);
  let opaque = 0;
  const total = width * height;
  for (let i = 0; i < total; i++) {
    const raw = buf[i];
    if (raw < 0) continue;
    let v = raw;
    if (curveLut) v = curveLut[Math.max(0, Math.min(255, Math.round(v * 255)))];
    let bin = Math.round(v * 255);
    if (bin < 0) bin = 0;
    else if (bin > 255) bin = 255;
    histogram[bin]++;
    opaque++;
  }
  return opaque;
}
