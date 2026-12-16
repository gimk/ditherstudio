/**
 * Pure maths of the before/after compare: where the split handle sits, and how
 * the original image is drawn over the output. No DOM, so it is testable in node.
 *
 * The framing itself is not written here. The original is placed with
 * `imageToOutput`, the same affine the sampler inverts, so the original and the
 * output register by construction.
 */

import type { SourceSpec } from '../../../core/document/types';
import { cropRectInImage, imageToOutput, multiplyAffine, type Affine2D } from '../../../core/source/transform';

/** Arrow keys move the handle by this many percent of the width. */
export const SPLIT_STEP = 2;

/** The handle starts in the middle. */
export const SPLIT_DEFAULT = 50;

/** Clamp a split to 0..100 percent. A non-finite value falls back to the middle. */
export function clampSplit(value: number): number {
  if (!Number.isFinite(value)) return SPLIT_DEFAULT;
  return Math.min(100, Math.max(0, value));
}

/** The split under a pointer, given the overlay's left edge and width in CSS pixels. */
export function splitFromPointer(clientX: number, left: number, width: number): number {
  if (!(width > 0)) return SPLIT_DEFAULT;
  return clampSplit(((clientX - left) / width) * 100);
}

/** The split after an arrow key, or null when the key does nothing here. */
export function stepSplit(value: number, key: string): number | null {
  if (key === 'ArrowLeft') return clampSplit(value - SPLIT_STEP);
  if (key === 'ArrowRight') return clampSplit(value + SPLIT_STEP);
  return null;
}

/**
 * Source image pixels to backing-store pixels of the compare canvas.
 *
 * `pixelsPerUnit` is device pixels per output unit: the content's CSS width over
 * the canvas width, times the device pixel ratio.
 */
export function originalTransform(
  source: SourceSpec,
  imageW: number,
  imageH: number,
  canvasW: number,
  canvasH: number,
  pixelsPerUnit: number,
): Affine2D {
  const toOutput = imageToOutput(source, imageW, imageH, canvasW, canvasH);
  const k = pixelsPerUnit;
  return multiplyAffine(toOutput, [k, 0, 0, k, 0, 0]);
}

/**
 * The part of the image that is drawn: the crop rect, in image pixels. The same
 * rect serves as source and destination, because the transform does the placing.
 */
export function originalSourceRect(source: SourceSpec, imageW: number, imageH: number): {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
} {
  return cropRectInImage(source, imageW, imageH);
}
