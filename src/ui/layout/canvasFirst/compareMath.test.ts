import { describe, expect, it } from 'vitest';

import type { SourceSpec } from '../../../core/document/types';
import { applyAffine } from '../../../core/source/transform';
import { clampSplit, originalTransform, splitFromPointer, stepSplit } from './compareMath';

function source(overrides: Partial<SourceSpec['framing']> = {}, crop?: SourceSpec['crop']): SourceSpec {
  return {
    kind: 'image',
    assetId: 'synthetic',
    crop,
    framing: {
      fit: 'contain',
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      rotation: 0,
      flipX: false,
      flipY: false,
      ...overrides,
    },
  };
}

describe('split handle maths', () => {
  it('clamps to 0..100 and falls back to the middle', () => {
    expect(clampSplit(-5)).toBe(0);
    expect(clampSplit(120)).toBe(100);
    expect(clampSplit(37)).toBe(37);
    expect(clampSplit(Number.NaN)).toBe(50);
  });

  it('reads the split from a pointer over the overlay', () => {
    expect(splitFromPointer(150, 100, 200)).toBe(25);
    expect(splitFromPointer(50, 100, 200)).toBe(0);
    expect(splitFromPointer(400, 100, 200)).toBe(100);
    expect(splitFromPointer(150, 100, 0)).toBe(50);
  });

  it('moves by 2 percent on the arrow keys only', () => {
    expect(stepSplit(50, 'ArrowLeft')).toBe(48);
    expect(stepSplit(50, 'ArrowRight')).toBe(52);
    expect(stepSplit(1, 'ArrowLeft')).toBe(0);
    expect(stepSplit(50, 'Enter')).toBeNull();
  });
});

describe('original transform', () => {
  it('maps the image corners onto the output at the given pixel density', () => {
    // 100 x 100 image, contain into a 100 x 100 canvas: image and output coincide.
    const m = originalTransform(source(), 100, 100, 100, 100, 2);
    expect(applyAffine(m, 0, 0)).toEqual([0, 0]);
    expect(applyAffine(m, 100, 100)).toEqual([200, 200]);
  });

  it('centres the crop rect in the framed output', () => {
    // Crop the right half (50 x 100 px, aspect 0.5): contain fits it to 50 x 100
    // output units, centred, so its top-left corner (50, 0) lands on (25, 0).
    const m = originalTransform(source({}, { x: 0.5, y: 0, w: 0.5, h: 1 }), 100, 100, 100, 100, 1);
    const [x, y] = applyAffine(m, 50, 0);
    expect(x).toBeCloseTo(25, 6);
    expect(y).toBeCloseTo(0, 6);
  });
});
