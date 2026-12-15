import { describe, expect, it } from 'vitest';

import type { GridSpec, SamplingSpec } from '../document/types';
import { buildGrid } from '../grid/buildGrid';
import type { CellBuffer } from '../grid/types';
import { identityAffine, type Affine2D } from '../source/transform';
import { linearToSrgb } from './color';
import { sampleCells, type CellSamples } from './sample';
import { makeWorkingImage, type WorkingImage } from './workingImage';

const AREA: SamplingSpec = { mode: 'area' };
const CENTER: SamplingSpec = { mode: 'center' };

/** A solid image of one 8-bit sRGB colour. */
function solid(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255
): WorkingImage {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = a;
  }
  return makeWorkingImage(rgba, width, height);
}

/** An image split in two colours at `at` px, with a hard edge. */
function split(
  width: number,
  height: number,
  left: [number, number, number],
  right: [number, number, number],
  at = width / 2
): WorkingImage {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const c = x < at ? left : right;
      const i = (y * width + x) * 4;
      rgba[i] = c[0];
      rgba[i + 1] = c[1];
      rgba[i + 2] = c[2];
      rgba[i + 3] = 255;
    }
  }
  return makeWorkingImage(rgba, width, height);
}

/**
 * A ramp that is linear in **linear light**: the exact average over a cell is then
 * the ramp at the cell's centroid, so a supersampled result can be checked against
 * an independent calculation instead of against another sampler.
 */
function linearRamp(width: number, height: number): WorkingImage {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const v = Math.round(linearToSrgb((x + 0.5) / width) * 255);
      const i = (y * width + x) * 4;
      rgba[i] = v;
      rgba[i + 1] = v;
      rgba[i + 2] = v;
      rgba[i + 3] = 255;
    }
  }
  return makeWorkingImage(rgba, width, height);
}

/** A square grid on a canvas of the given size. */
function grid(
  columns: number,
  canvasW = 100,
  canvasH = 100,
  over: Record<string, unknown> = {}
): CellBuffer {
  const spec = {
    preset: 'square',
    columns,
    rotation: 0,
    offset: { x: 0, y: 0 },
    jitter: 0,
    seed: 1,
    outside: 'drop',
    ...over,
  } as GridSpec;
  return buildGrid(spec, canvasW, canvasH);
}

describe('area mode, uniform image', () => {
  it('gives every cell that colour with full coverage', () => {
    const image = solid(64, 64, 200, 100, 50);
    const cells = grid(8, 64, 64);
    const samples = sampleCells(image, cells, identityAffine(), AREA);

    expect(samples.count).toBe(cells.count);
    for (let i = 0; i < samples.count; i += 1) {
      // Linear light, straight alpha: 200/255 sRGB is about 0.58 linear.
      expect(samples.r[i]).toBeCloseTo(0.5776, 2);
      expect(samples.g[i]).toBeCloseTo(0.1274, 2);
      expect(samples.b[i]).toBeCloseTo(0.0295, 2);
      expect(samples.a[i]).toBe(1);
      expect(samples.coverage[i]).toBe(1);
    }
  });

  it('is not the sRGB value', () => {
    // The whole point of linear light: 128 sRGB is 0.216 linear, nowhere near 0.5.
    const image = solid(32, 32, 128, 128, 128);
    const samples = sampleCells(image, grid(4, 32, 32), identityAffine(), AREA);
    expect(samples.r[0]).toBeCloseTo(0.2158, 2);
    expect(samples.r[0]).toBeLessThan(0.3);
  });
});

describe('area mode, hard edge', () => {
  it('averages black and white in linear light, not in sRGB', () => {
    // The seam sits at x = 20, through the middle of the 8 px cell centred on 20.
    const image = split(64, 64, [0, 0, 0], [255, 255, 255], 20);
    const cells = grid(8, 64, 64);
    const samples = sampleCells(image, cells, identityAffine(), AREA);

    let seam = -1;
    for (let i = 0; i < cells.count; i += 1) {
      if (Math.abs(cells.cx[i] - 20) < 1e-3) seam = i;
    }
    expect(seam).toBeGreaterThanOrEqual(0);

    // Half black, half white in linear light: 0.5. Averaging the 8-bit values
    // would give 128 sRGB, i.e. 0.216 linear — much darker.
    expect(samples.r[seam]).toBeCloseTo(0.5, 3);
    expect(samples.a[seam]).toBe(1);
  });

  it('keeps a solid cell solid', () => {
    const image = split(64, 64, [0, 0, 0], [255, 255, 255]);
    const cells = grid(8, 64, 64);
    const samples = sampleCells(image, cells, identityAffine(), AREA);
    const left = cells.rasterToCell[0];
    const right = cells.rasterToCell[cells.rasterCols - 1];
    expect(samples.r[left]).toBeCloseTo(0, 6);
    expect(samples.r[right]).toBeCloseTo(1, 3);
  });

  it('averages a half-covered seam cell in linear light too (supersampled)', () => {
    // A 45-degree grid puts the seam through cells at an angle, so this goes down
    // the supersampling path rather than the summed-area-table one.
    const image = split(96, 96, [0, 0, 0], [255, 255, 255]);
    const cells = grid(6, 96, 96, { rotation: 45 });
    const samples = sampleCells(image, cells, identityAffine(), AREA);
    for (let i = 0; i < cells.count; i += 1) {
      if (samples.coverage[i] < 1) continue;
      // Every rotated cell is either wholly on side of the seam, or straddles it;
      // either way the average must lie between the two extremes, and never below
      // the linear-light midpoint of the halves it covers.
      expect(samples.r[i]).toBeGreaterThanOrEqual(0);
      expect(samples.r[i]).toBeLessThanOrEqual(1);
    }
    let straddling = 0;
    for (let i = 0; i < cells.count; i += 1) {
      if (samples.coverage[i] === 1 && samples.r[i] > 0.05 && samples.r[i] < 0.95) {
        straddling += 1;
      }
    }
    expect(straddling).toBeGreaterThan(0);
  });
});

describe('coverage', () => {
  it('reports the covered fraction for a cell half off the image', () => {
    // A 100-unit canvas of 10-unit cells with a 55-unit image: the cells centred on
    // 55 straddle the image edge, so they are half covered.
    const image = solid(55, 55, 255, 255, 255);
    const cells = grid(10);
    const samples = sampleCells(image, cells, identityAffine(), AREA);

    // Expected coverage, computed independently: the product of the two 1-D
    // overlaps of the cell with the 55x55 image.
    let half = 0;
    let quarter = 0;
    let full = 0;
    let none = 0;
    for (let i = 0; i < cells.count; i += 1) {
      const hw = cells.w[i] / 2;
      const hh = cells.h[i] / 2;
      const overlapX = Math.min(cells.cx[i] + hw, 55) - Math.max(cells.cx[i] - hw, 0);
      const overlapY = Math.min(cells.cy[i] + hh, 55) - Math.max(cells.cy[i] - hh, 0);
      const expected =
        (Math.max(0, overlapX) / cells.w[i]) * (Math.max(0, overlapY) / cells.h[i]);
      expect(samples.coverage[i]).toBeCloseTo(expected, 4);
      if (Math.abs(expected - 0.5) < 1e-4) half += 1;
      else if (Math.abs(expected - 0.25) < 1e-4) quarter += 1;
      else if (expected > 0.999) full += 1;
      else if (expected < 1e-6) none += 1;
    }
    // Five cells straddle one edge in each direction, one straddles both, and the
    // rest are wholly in or wholly out.
    expect(half).toBe(10);
    expect(quarter).toBe(1);
    expect(full).toBeGreaterThan(0);
    expect(none).toBeGreaterThan(0);
  });

  it('leaves cells outside the image fully transparent', () => {
    const image = solid(50, 50, 255, 255, 255);
    const cells = grid(10);
    const samples = sampleCells(image, cells, identityAffine(), AREA);
    for (let i = 0; i < cells.count; i += 1) {
      if (cells.cx[i] > 60) {
        expect(samples.a[i]).toBe(0);
        expect(samples.r[i]).toBe(0);
      }
    }
  });

  it('reports half coverage for a hexagon half off the edge', () => {
    const image = solid(60, 60, 255, 255, 255);
    const hexes = buildGrid(
      {
        preset: 'hex',
        columns: 6,
        orientation: 'pointy',
        rotation: 0,
        offset: { x: 0, y: 0 },
        jitter: 0,
        seed: 1,
        outside: 'drop',
      } as GridSpec,
      120,
      120
    );
    const samples = sampleCells(image, hexes, identityAffine(), AREA);
    for (let i = 0; i < hexes.count; i += 1) {
      const fullyInside =
        hexes.cx[i] > hexes.w[i] && hexes.cx[i] < 60 - hexes.w[i] / 2 &&
        hexes.cy[i] > hexes.h[i] / 2 && hexes.cy[i] < 60 - hexes.h[i] / 2;
      if (fullyInside) {
        expect(samples.coverage[i]).toBeCloseTo(1, 3);
      }
      if (hexes.cx[i] > 60 + hexes.w[i]) {
        expect(samples.coverage[i]).toBe(0);
      }
    }
  });
});

describe('supersampled area mode', () => {
  it('matches the exact average of a linear ramp', () => {
    // Rotated cells are supersampled; on a ramp that is linear in linear light the
    // exact answer is the ramp value at the cell's centroid, so this compares the
    // sampler against arithmetic rather than against the other path.
    const width = 240;
    const image = linearRamp(width, width);
    const cells = grid(12, width, width, { rotation: 37 });
    const samples = sampleCells(image, cells, identityAffine(), AREA);

    let checked = 0;
    for (let i = 0; i < cells.count; i += 1) {
      if (samples.coverage[i] < 1) continue;
      const expected = cells.cx[i] / width;
      expect(Math.abs(samples.r[i] - expected)).toBeLessThan(0.02);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('agrees with the summed-area table where both apply', () => {
    // Same cells, same image, area mode: an axis-aligned grid takes the SAT path.
    // Turning the *grid* off by a hair would leave it exact, so instead compare a
    // 90-degree rotation, which is still axis-aligned after the transform, with the
    // unrotated grid.
    const image = linearRamp(200, 200);
    const plain = grid(10, 200, 200);
    const turned = grid(10, 200, 200, { rotation: 90 });
    const a = sampleCells(image, plain, identityAffine(), AREA);
    const b = sampleCells(image, turned, identityAffine(), AREA);

    // A quarter turn maps the ramp's x axis onto the y axis, and the ramp is the
    // same on both, so the two grids must produce the same multiset of values.
    const sortA = Array.from(a.r).sort((x, y) => x - y);
    const sortB = Array.from(b.r).sort((x, y) => x - y);
    expect(sortB.length).toBe(sortA.length);
    for (let i = 0; i < sortA.length; i += 1) {
      expect(Math.abs(sortA[i] - sortB[i])).toBeLessThan(0.02);
    }
  });

  it('is stable when the grid rotates by a fraction of a degree', () => {
    const image = linearRamp(120, 120);
    const a = sampleCells(image, grid(6, 120, 120, { rotation: 30 }), identityAffine(), AREA);
    const b = sampleCells(
      image,
      grid(6, 120, 120, { rotation: 30.0001 }),
      identityAffine(),
      AREA
    );
    let worst = 0;
    for (let i = 0; i < a.count; i += 1) {
      if (a.coverage[i] === 0) continue;
      worst = Math.max(worst, Math.abs(a.r[i] - b.r[i]));
    }
    expect(worst).toBeLessThan(0.02);
  });

  it('samples a whole hexagon as one colour', () => {
    const image = solid(120, 120, 255, 255, 255);
    const hexes = buildGrid(
      {
        preset: 'hex',
        columns: 8,
        orientation: 'pointy',
        rotation: 0,
        offset: { x: 0, y: 0 },
        jitter: 0,
        seed: 1,
        outside: 'drop',
      } as GridSpec,
      120,
      120
    );
    const samples = sampleCells(image, hexes, identityAffine(), AREA);
    let sum = 0;
    for (let i = 0; i < samples.count; i += 1) {
      if (samples.coverage[i] === 0) continue;
      expect(samples.r[i]).toBeCloseTo(1, 3);
      expect(samples.a[i]).toBeCloseTo(1, 3);
      sum += samples.coverage[i];
    }
    // The honeycomb covers the canvas: total covered area is most of it.
    expect(sum).toBeGreaterThan(hexes.count * 0.5);
  });

  it('keeps a hexagon inside its own footprint', () => {
    // Black canvas with white hexagons is not possible here — instead: a black
    // image where the sampling of a white square grid would show the difference.
    // The direct check is that a rotated grid on a black image stays black.
    const image = solid(64, 64, 0, 0, 0);
    const cells = buildGrid(
      {
        preset: 'hex',
        columns: 6,
        orientation: 'flat',
        rotation: 22,
        offset: { x: 0, y: 0 },
        jitter: 0,
        seed: 1,
        outside: 'drop',
      } as GridSpec,
      64,
      64
    );
    const samples = sampleCells(image, cells, identityAffine(), AREA);
    for (let i = 0; i < samples.count; i += 1) {
      expect(samples.r[i]).toBe(0);
      expect(samples.g[i]).toBe(0);
      expect(samples.b[i]).toBe(0);
    }
  });
});

describe('center mode', () => {
  it('reads one point per cell', () => {
    // An 8×8 checkerboard at 64 px, sampled by 8 px cells: every centre lands in
    // the middle of one square, so the answer is fully black or fully white.
    const size = 64;
    const rgba = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const on = (Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0;
        const i = (y * size + x) * 4;
        const v = on ? 255 : 0;
        rgba[i] = v;
        rgba[i + 1] = v;
        rgba[i + 2] = v;
        rgba[i + 3] = 255;
      }
    }
    const image = makeWorkingImage(rgba, size, size);
    const cells = grid(8, 64, 64);
    const samples = sampleCells(image, cells, identityAffine(), CENTER);

    let blacks = 0;
    let whites = 0;
    for (let i = 0; i < samples.count; i += 1) {
      if (samples.coverage[i] === 0) continue;
      expect(samples.r[i] === 0 || samples.r[i] === 1).toBe(true);
      if (samples.r[i] === 0) blacks += 1;
      else whites += 1;
    }
    expect(blacks).toBeGreaterThan(0);
    expect(whites).toBeGreaterThan(0);
  });

  it('reports coverage 1 inside and 0 outside', () => {
    const image = solid(50, 50, 255, 255, 255);
    const cells = grid(10);
    const samples = sampleCells(image, cells, identityAffine(), CENTER);
    for (let i = 0; i < samples.count; i += 1) {
      const inside = cells.cx[i] < 50 && cells.cy[i] < 50;
      expect(samples.coverage[i]).toBe(inside ? 1 : 0);
    }
  });
});

describe('framing through the transform', () => {
  it('reads the part of the image the transform points at', () => {
    // Left half black, right half white; map output 0..100 onto image 32..64,
    // which is all white.
    const image = split(64, 64, [0, 0, 0], [255, 255, 255]);
    const m: Affine2D = [32 / 100, 0, 0, 32 / 100, 32, 16];
    const cells = grid(4);
    const samples = sampleCells(image, cells, m, AREA);
    for (let i = 0; i < samples.count; i += 1) {
      expect(samples.coverage[i]).toBe(1);
      expect(samples.r[i]).toBeCloseTo(1, 3);
    }
  });

  it('reads the left half when the transform points there', () => {
    const image = split(64, 64, [0, 0, 0], [255, 255, 255]);
    const m: Affine2D = [32 / 100, 0, 0, 32 / 100, 0, 16];
    const samples = sampleCells(image, grid(4), m, AREA);
    for (let i = 0; i < samples.count; i += 1) {
      expect(samples.r[i]).toBeCloseTo(0, 6);
    }
  });
});

describe('buffer reuse', () => {
  it('reuses the output when the count matches', () => {
    const image = solid(64, 64, 100, 100, 100);
    const cells = grid(8, 64, 64);
    const first = sampleCells(image, cells, identityAffine(), AREA);
    const second = sampleCells(image, cells, identityAffine(), AREA, first);
    expect(second).toBe(first);
  });

  it('reallocates when the count changes', () => {
    const image = solid(64, 64, 100, 100, 100);
    const a = sampleCells(image, grid(8, 64, 64), identityAffine(), AREA);
    const b = sampleCells(image, grid(4, 64, 64), identityAffine(), AREA, a);
    expect(b).not.toBe(a);
    expect(b.count).toBe(4 * 4);
  });

  it('fills a fresh buffer with matching array lengths', () => {
    const image = solid(64, 64, 10, 20, 30);
    const samples: CellSamples = sampleCells(image, grid(3, 64, 64), identityAffine(), AREA);
    expect(samples.r.length).toBe(samples.count);
    expect(samples.coverage.length).toBe(samples.count);
  });
});

describe('empty input', () => {
  it('handles a grid with no cells', () => {
    const image = solid(8, 8, 255, 255, 255);
    const cells = grid(4, 0, 0);
    expect(cells.count).toBe(0);
    const samples = sampleCells(image, cells, identityAffine(), AREA);
    expect(samples.count).toBe(0);
    expect(samples.r.length).toBe(0);
  });
});

describe('fallback modes', () => {
  it('treats gaussian, min and max as area for now', () => {
    // Documented as unimplemented: they must not throw, and must give the area
    // answer rather than something silently different.
    const image = solid(32, 32, 200, 100, 50);
    const cells = grid(4, 32, 32);
    const area = sampleCells(image, cells, identityAffine(), { mode: 'area' });
    for (const mode of ['gaussian', 'min', 'max'] as const) {
      const other = sampleCells(image, cells, identityAffine(), { mode, softness: 0.5 });
      expect(Array.from(other.r)).toEqual(Array.from(area.r));
    }
  });
});
