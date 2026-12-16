import { describe, expect, it } from 'vitest';

import { BRUTE_FORCE_MAX, matchImages, type LabField, type MatchSet } from './match';

/** A `cols × rows` raster where cell index = row * cols + col. */
function raster(cols: number, rows: number) {
  const count = cols * rows;
  const rasterToCell = new Int32Array(count);
  for (let i = 0; i < count; i += 1) rasterToCell[i] = i;
  return { count, rasterCols: cols, rasterRows: rows, rasterToCell };
}

function field(count: number, l: number, a = 0, b = 0): LabField {
  return { l: new Float32Array(count).fill(l), a: new Float32Array(count).fill(a), b: new Float32Array(count).fill(b) };
}

function set(colors: [number, number, number][]): MatchSet {
  const lab = new Float32Array(colors.length * 3);
  colors.forEach((c, i) => lab.set(c, i * 3));
  return { count: colors.length, lab };
}

const allActive = (count: number) => new Uint8Array(count).fill(1);
const off = { variety: 0, dither: 0 };

describe('matchImages', () => {
  it('picks the nearest mean colour', () => {
    const cells = raster(3, 1);
    const target: LabField = {
      l: Float32Array.of(0.1, 0.5, 0.9),
      a: new Float32Array(3),
      b: new Float32Array(3),
    };
    const chosen = matchImages(cells, target, allActive(3), set([[0.9, 0, 0], [0.1, 0, 0], [0.5, 0, 0]]), off);
    expect(Array.from(chosen)).toEqual([1, 2, 0]);
  });

  it('skips inactive cells and answers -1 for an empty set', () => {
    const cells = raster(2, 1);
    const active = Uint8Array.of(1, 0);
    expect(Array.from(matchImages(cells, field(2, 0.5), active, set([[0.5, 0, 0]]), off))).toEqual([0, -1]);
    expect(Array.from(matchImages(cells, field(2, 0.5), allActive(2), set([]), off))).toEqual([-1, -1]);
  });

  it('spreads close images over a flat area with variety', () => {
    const cells = raster(8, 8);
    const images = set([[0.5, 0, 0], [0.51, 0, 0], [0.49, 0, 0], [0.5, 0.01, 0]]);
    const without = matchImages(cells, field(64, 0.5), allActive(64), images, off);
    expect(new Set(without).size).toBe(1);

    const withVariety = matchImages(cells, field(64, 0.5), allActive(64), images, { variety: 1, dither: 0 });
    expect(new Set(withVariety).size).toBe(4);
  });

  it('keeps the average colour of an area with dither', () => {
    // Target grey 0.5 with only black and white: nearest alone picks one for all.
    const cells = raster(16, 16);
    const images = set([[0, 0, 0], [1, 0, 0]]);
    const target = field(256, 0.45);
    const plain = matchImages(cells, target, allActive(256), images, off);
    expect(new Set(plain).size).toBe(1);

    const dithered = matchImages(cells, target, allActive(256), images, { variety: 0, dither: 1 });
    const whites = Array.from(dithered).filter((image) => image === 1).length;
    expect(whites / 256).toBeGreaterThan(0.38);
    expect(whites / 256).toBeLessThan(0.52);
  });

  it('agrees with brute force on a large set, through the candidate bins', () => {
    const count = BRUTE_FORCE_MAX * 4;
    const colors: [number, number, number][] = [];
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let i = 0; i < count; i += 1) colors.push([random(), (random() - 0.5) * 0.6, (random() - 0.5) * 0.6]);
    const images = set(colors);

    const cells = raster(20, 20);
    const target: LabField = { l: new Float32Array(400), a: new Float32Array(400), b: new Float32Array(400) };
    for (let i = 0; i < 400; i += 1) {
      target.l[i] = random();
      target.a[i] = (random() - 0.5) * 0.6;
      target.b[i] = (random() - 0.5) * 0.6;
    }

    const chosen = matchImages(cells, target, allActive(400), images, off);
    let exact = 0;
    for (let i = 0; i < 400; i += 1) {
      let best = -1;
      let bestD = Infinity;
      for (let image = 0; image < count; image += 1) {
        const d =
          (colors[image][0] - target.l[i]) ** 2 +
          (colors[image][1] - target.a[i]) ** 2 +
          (colors[image][2] - target.b[i]) ** 2;
        if (d < bestD) {
          bestD = d;
          best = image;
        }
      }
      if (chosen[i] === best) exact += 1;
    }
    // The bins are an approximation; nearly every cell must still get the true nearest.
    expect(exact / 400).toBeGreaterThan(0.95);
  });
});
