import { describe, expect, it } from 'vitest';

import type { FramingSpec, SourceSpec } from '../document/types';
import {
  applyAffine,
  applyAffineInto,
  cropRectInImage,
  framedSizeInOutput,
  identityAffine,
  imageQuadInOutput,
  imageToOutput,
  invertAffine,
  multiplyAffine,
  outputToImage,
  resolveCrop,
  type Affine2D,
} from './transform';

const FRAMING: FramingSpec = {
  fit: 'contain',
  scale: 1,
  offsetX: 0,
  offsetY: 0,
  rotation: 0,
  flipX: false,
  flipY: false,
};

function source(over: Partial<FramingSpec> = {}, crop?: SourceSpec['crop']): SourceSpec {
  return { kind: 'image', assetId: 'a', crop, framing: { ...FRAMING, ...over } };
}

/** Compare a matrix against an expectation, entry by entry. */
function expectAffine(actual: Affine2D, expected: number[], digits = 6): void {
  expect(actual).toHaveLength(6);
  for (let i = 0; i < 6; i += 1) {
    expect(actual[i]).toBeCloseTo(expected[i], digits);
  }
}

describe('affine algebra', () => {
  it('inverts a rotate + scale + translate matrix', () => {
    const rad = 0.7;
    const m: Affine2D = [2 * Math.cos(rad), 2 * Math.sin(rad), -3 * Math.sin(rad), 3 * Math.cos(rad), 11, -4];
    const inv = invertAffine(m);
    expectAffine(multiplyAffine(m, inv), [1, 0, 0, 1, 0, 0]);

    const [x, y] = applyAffine(m, 5, -7);
    const [bx, by] = applyAffine(inv, x, y);
    expect(bx).toBeCloseTo(5, 9);
    expect(by).toBeCloseTo(-7, 9);
  });

  it('throws on a singular matrix', () => {
    expect(() => invertAffine([1, 0, 2, 0, 0, 0])).toThrow();
  });

  it('composes in application order', () => {
    const translate: Affine2D = [1, 0, 0, 1, 10, 0];
    const rad = Math.PI / 2;
    const rotate: Affine2D = [Math.cos(rad), Math.sin(rad), -Math.sin(rad), Math.cos(rad), 0, 0];

    const translateThenRotate = multiplyAffine(translate, rotate);
    const [tx, ty] = applyAffine(translateThenRotate, 1, 0);
    const [rx, ry] = applyAffine(rotate, ...applyAffine(translate, 1, 0));
    expect(tx).toBeCloseTo(rx, 9);
    expect(ty).toBeCloseTo(ry, 9);
    // (11, 0) rotated a quarter turn clockwise lands on (0, 11).
    expect(tx).toBeCloseTo(0, 9);
    expect(ty).toBeCloseTo(11, 9);
  });

  it('has an allocation-free apply variant that agrees', () => {
    const m: Affine2D = [1.5, 0.25, -0.75, 2, 3, -9];
    const out = new Float32Array(2);
    applyAffineInto(m, 4, 6, out);
    expect([out[0], out[1]]).toEqual(applyAffine(m, 4, 6));
    const list: number[] = [0, 0];
    applyAffineInto(m, 4, 6, list);
    expect(list).toEqual(applyAffine(m, 4, 6));
  });

  it('identity is identity', () => {
    const [x, y] = applyAffine(identityAffine(), 3, 4);
    expect([x, y]).toEqual([3, 4]);
  });
});

describe('crop resolution', () => {
  it('resolves absent to the full frame', () => {
    expect(resolveCrop()).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(resolveCrop(null)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it('clamps a crop inside the image', () => {
    const c = resolveCrop({ x: 0.8, y: -0.5, w: 0.9, h: 2 });
    expect(c.w).toBeCloseTo(0.9, 9);
    expect(c.h).toBe(1);
    expect(c.x).toBeCloseTo(0.1, 9);
    expect(c.y).toBe(0);
  });

  it('gives the crop rect in image pixels', () => {
    const rect = cropRectInImage(source({}, { x: 0.25, y: 0, w: 0.5, h: 1 }), 200, 100);
    expect(rect).toEqual({ sx: 50, sy: 0, sw: 100, sh: 100 });
  });
});

describe('outputToImage framing', () => {
  it('is the identity when the image fits the canvas exactly', () => {
    const m = outputToImage(source(), 100, 100, 100, 100);
    expectAffine(m, [1, 0, 0, 1, 0, 0]);
    expectAffine(imageToOutput(source(), 100, 100, 100, 100), [1, 0, 0, 1, 0, 0]);
  });

  it('stretches a wider image into a square canvas under contain', () => {
    // 200×100 into 100×100: 0.5 scale, letterboxed vertically.
    expect(framedSizeInOutput(source(), 200, 100, 100, 100)).toEqual({ w: 100, h: 50 });
    // The image centre maps to the canvas centre; the image top is 25 up.
    const m = outputToImage(source(), 200, 100, 100, 100);
    expect(applyAffine(m, 50, 50)).toEqual([100, 50]);
    const topLeft = applyAffine(m, 0, 25);
    expect(topLeft[0]).toBeCloseTo(0, 9);
    expect(topLeft[1]).toBeCloseTo(0, 9);
  });

  it('covers with the larger scale', () => {
    // 200×100 into 100×100 under cover: 1.0, so 200 wide — overflows sideways.
    expect(framedSizeInOutput(source({ fit: 'cover' }), 200, 100, 100, 100)).toEqual({
      w: 200,
      h: 100,
    });
    const m = outputToImage(source({ fit: 'cover' }), 200, 100, 100, 100);
    // Output x=0 is 50 image px left of the image centre.
    const [ix] = applyAffine(m, 0, 50);
    expect(ix).toBeCloseTo(50, 9);
  });

  it('stretches to fill regardless of aspect', () => {
    expect(framedSizeInOutput(source({ fit: 'stretch' }), 200, 100, 100, 100)).toEqual({
      w: 100,
      h: 100,
    });
    const m = outputToImage(source({ fit: 'stretch' }), 200, 100, 100, 100);
    // Each axis keeps its own factor: one output unit is 2 image px across and
    // 1 image px down.
    expect(m[0]).toBeCloseTo(2, 9);
    expect(m[3]).toBeCloseTo(1, 9);
  });

  it('scales around the canvas centre', () => {
    const m = outputToImage(source({ scale: 2 }), 100, 100, 100, 100);
    // Centre stays put; the corner moves twice as far from it.
    expect(applyAffine(m, 50, 50)).toEqual([50, 50]);
    const [x, y] = applyAffine(m, 0, 0);
    expect(x).toBeCloseTo(25, 9);
    expect(y).toBeCloseTo(25, 9);
  });

  it('maps only the cropped part', () => {
    // Crop the right half: output 0..100 maps to image 100..200.
    const m = outputToImage(source({}, { x: 0.5, y: 0, w: 0.5, h: 1 }), 200, 100, 100, 100);
    const [ax, ay] = applyAffine(m, 0, 0);
    expect(ax).toBeCloseTo(100, 9);
    expect(ay).toBeCloseTo(0, 9);
    const [bx] = applyAffine(m, 100, 0);
    expect(bx).toBeCloseTo(200, 9);
  });

  it('rotates 90 degrees clockwise on screen', () => {
    const m = outputToImage(source({ rotation: 90 }), 100, 100, 100, 100);
    // A quarter turn clockwise puts the image's top-left corner at the canvas
    // top-right, so output (100, 0) reads image (0, 0).
    const [x, y] = applyAffine(m, 100, 0);
    expect(x).toBeCloseTo(0, 6);
    expect(y).toBeCloseTo(0, 6);
    // The image's bottom-left corner follows it to the canvas top-left, so
    // output (100, 100) reads image (100, 0).
    const [bx, by] = applyAffine(m, 100, 100);
    expect(bx).toBeCloseTo(100, 6);
    expect(by).toBeCloseTo(0, 6);
    // The centre is fixed by the rotation.
    const [cx, cy] = applyAffine(m, 50, 50);
    expect(cx).toBeCloseTo(50, 6);
    expect(cy).toBeCloseTo(50, 6);
  });

  it('mirrors inside the rect when flipped', () => {
    const m = outputToImage(source({ flipX: true }), 100, 100, 100, 100);
    const [x] = applyAffine(m, 0, 50);
    expect(x).toBeCloseTo(100, 9);
    const [y0] = applyAffine(m, 50, 50);
    expect(y0).toBeCloseTo(50, 9);

    const flippedY = outputToImage(source({ flipY: true }), 100, 100, 100, 100);
    const [, y] = applyAffine(flippedY, 50, 0);
    expect(y).toBeCloseTo(100, 9);
  });

  it('offsets by a fraction of the canvas', () => {
    const m = outputToImage(source({ offsetX: 0.25, offsetY: -0.1 }), 100, 100, 100, 100);
    // The image moved right by a quarter of the canvas: output 25 is image 0.
    const [x] = applyAffine(m, 25, 0);
    expect(x).toBeCloseTo(0, 9);
    const [, y] = applyAffine(m, 0, -10);
    expect(y).toBeCloseTo(0, 9);
  });

  it('round trips through its own inverse', () => {
    const s = source({ rotation: 37, flipX: true, offsetX: 0.1, scale: 1.3, fit: 'cover' }, {
      x: 0.1,
      y: 0.2,
      w: 0.6,
      h: 0.5,
    });
    const direct = imageToOutput(s, 640, 480, 500, 700);
    const inverse = outputToImage(s, 640, 480, 500, 700);
    for (const [x, y] of [
      [0, 0],
      [640, 0],
      [640, 480],
      [0, 480],
      [123, 456],
    ]) {
      const [ox, oy] = applyAffine(direct, x, y);
      const [bx, by] = applyAffine(inverse, ox, oy);
      expect(bx).toBeCloseTo(x, 6);
      expect(by).toBeCloseTo(y, 6);
    }
  });

  it('stays finite for a degenerate framing', () => {
    const m = outputToImage(source({ scale: 0 }), 100, 100, 100, 100);
    expect(m.every((n) => Number.isFinite(n))).toBe(true);
  });
});

describe('imageQuadInOutput', () => {
  it('traces the cropped image rect in output units', () => {
    const quad = imageQuadInOutput(source({}, { x: 0.5, y: 0, w: 0.5, h: 1 }), 200, 100, 100, 100);
    // Crop of 100×100 px into 100×100: output corners are the canvas corners.
    expect(Array.from(quad)).toEqual([0, 0, 100, 0, 100, 100, 0, 100]);
  });

  it('follows a rotation', () => {
    const quad = imageQuadInOutput(source({ rotation: 90 }), 100, 100, 100, 100);
    // Top-left of the image sits at the canvas top-right after a quarter turn;
    // bottom-left of the image lands on the canvas top-left.
    expect(quad[0]).toBeCloseTo(100, 6);
    expect(quad[1]).toBeCloseTo(0, 6);
    expect(quad[6]).toBeCloseTo(0, 6);
    expect(quad[7]).toBeCloseTo(0, 6);
  });
});
