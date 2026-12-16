import { describe, expect, it } from 'vitest';

import {
  centreSquare,
  contentRect,
  imageOrder,
  makeImageContent,
  padThumbnail,
  thumbnailFeatures,
} from './imageSet';

function solid(size: number, rgba: [number, number, number, number]): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i += 1) out.set(rgba, i * 4);
  return out;
}

describe('contentRect', () => {
  it('fits a wide image across the full width, centred', () => {
    expect(contentRect(2, 128)).toEqual({ x: 0, y: 32, w: 128, h: 64 });
  });

  it('fits a tall image across the full height, centred', () => {
    expect(contentRect(0.5, 128)).toEqual({ x: 32, y: 0, w: 64, h: 128 });
  });

  it('keeps at least one pixel for an extreme aspect, and treats junk as square', () => {
    expect(contentRect(1000, 128).h).toBe(1);
    expect(contentRect(Number.NaN, 128)).toEqual({ x: 0, y: 0, w: 128, h: 128 });
  });
});

describe('padThumbnail', () => {
  it('repeats the edge pixels into the empty band', () => {
    const size = 4;
    const rgba = new Uint8Array(size * size * 4);
    const rect = { x: 1, y: 1, w: 2, h: 2 };
    // Content: red at top-left, green top-right, blue bottom-left, white bottom-right.
    rgba.set([255, 0, 0, 255], (1 * size + 1) * 4);
    rgba.set([0, 255, 0, 255], (1 * size + 2) * 4);
    rgba.set([0, 0, 255, 255], (2 * size + 1) * 4);
    rgba.set([255, 255, 255, 255], (2 * size + 2) * 4);

    padThumbnail(rgba, size, rect);

    const px = (x: number, y: number) => Array.from(rgba.slice((y * size + x) * 4, (y * size + x) * 4 + 4));
    expect(px(0, 0)).toEqual([255, 0, 0, 255]);
    expect(px(3, 0)).toEqual([0, 255, 0, 255]);
    expect(px(0, 3)).toEqual([0, 0, 255, 255]);
    expect(px(3, 3)).toEqual([255, 255, 255, 255]);
    expect(px(1, 0)).toEqual([255, 0, 0, 255]);
  });
});

describe('thumbnailFeatures', () => {
  it('reads white as L = 1 and black as L = 0', () => {
    const rect = { x: 0, y: 0, w: 8, h: 8 };
    expect(thumbnailFeatures(solid(8, [255, 255, 255, 255]), 8, rect).fill.l).toBeCloseTo(1, 3);
    expect(thumbnailFeatures(solid(8, [0, 0, 0, 255]), 8, rect).fit.l).toBeCloseTo(0, 3);
  });

  it('averages in linear light, so half black, half white is lighter than sRGB 128', () => {
    const size = 8;
    const rgba = solid(size, [0, 0, 0, 255]);
    for (let y = 0; y < size; y += 1) for (let x = 0; x < size / 2; x += 1) rgba.set([255, 255, 255, 255], (y * size + x) * 4);
    const mixed = thumbnailFeatures(rgba, size, { x: 0, y: 0, w: size, h: size }).fit.l;
    const grey = thumbnailFeatures(solid(size, [128, 128, 128, 255]), size, { x: 0, y: 0, w: size, h: size }).fit.l;
    expect(mixed).toBeGreaterThan(grey);
  });

  it('measures fill on the centre square and fit on the whole image', () => {
    const size = 12;
    // A wide image: red band on the left third, blue on the rest.
    const rgba = solid(size, [0, 0, 255, 255]);
    for (let y = 0; y < size; y += 1) for (let x = 0; x < 4; x += 1) rgba.set([255, 0, 0, 255], (y * size + x) * 4);
    const rect = { x: 0, y: 3, w: 12, h: 6 };
    expect(centreSquare(rect)).toEqual({ x: 3, y: 3, w: 6, h: 6 });
    const features = thumbnailFeatures(rgba, size, rect);
    // OKLab a: red is positive, blue is slightly negative. Fill sees less red.
    expect(features.fit.a).toBeGreaterThan(features.fill.a);
  });

  it('ignores transparent pixels, and reads a blank image as grey', () => {
    const size = 4;
    const rgba = solid(size, [255, 0, 0, 0]);
    const features = thumbnailFeatures(rgba, size, { x: 0, y: 0, w: size, h: size });
    expect(Math.abs(features.fill.a)).toBeLessThan(1e-3);
    expect(features.fill.l).toBeGreaterThan(0.5);
  });
});

describe('imageOrder', () => {
  it('sorts dark → light, ties in import order', () => {
    const order = imageOrder(Float32Array.of(0.8, 0.2, 0.5, 0.2), 'brightness');
    expect(Array.from(order)).toEqual([1, 3, 2, 0]);
  });

  it('keeps the import order when manual', () => {
    expect(Array.from(imageOrder(Float32Array.of(0.8, 0.2), 'manual'))).toEqual([0, 1]);
  });
});

describe('makeImageContent', () => {
  it('matches by colour, fills the cell, and has some variety', () => {
    expect(makeImageContent('set')).toMatchObject({ type: 'images', setId: 'set', pick: 'match', fit: 'fill' });
    expect(makeImageContent().variety).toBeGreaterThan(0);
  });
});
