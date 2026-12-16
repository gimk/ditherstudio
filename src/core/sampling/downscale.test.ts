/**
 * The downscale the Adjust stage works on (`rework-plan.md` §4.2).
 *
 * A box average in linear light on premultiplied data: what is checked is that it
 * preserves a flat colour exactly, preserves the mean of a gradient, keeps the
 * `scale` field honest — the sampler maps output units through it, so a wrong
 * value here would shift the whole picture — and costs nothing when there is
 * nothing to downscale.
 */

import { describe, expect, it } from 'vitest';

import { createDefaultProject } from '../document/defaults';
import { buildGrid } from '../grid/buildGrid';
import { workingTransform } from '../pipeline';
import { sampleCells } from './sample';
import { downscaleWorkingImage, type WorkingImage } from './workingImage';

/** A premultiplied linear RGBA image of `width × height`, filled by a function. */
function image(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number, number],
  scale = 1,
): WorkingImage {
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixel(x, y);
      const o = (y * width + x) * 4;
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = a;
    }
  }
  return { width, height, scale, data };
}

function mean(img: WorkingImage): number {
  let sum = 0;
  for (let i = 0; i < img.data.length; i += 1) sum += img.data[i];
  return sum / (img.width * img.height);
}

describe('downscaleWorkingImage', () => {
  it('returns the same object when there is nothing to do', () => {
    const source = image(64, 32, () => [0.5, 0.5, 0.5, 1]);
    expect(downscaleWorkingImage(source, 64)).toBe(source);
    expect(downscaleWorkingImage(source, 4096)).toBe(source);
  });

  it('keeps a flat colour flat, alpha included', () => {
    const source = image(80, 40, () => [0.25, 0.5, 1, 0.5]);
    const copy = downscaleWorkingImage(source, 20);
    expect(copy.width).toBe(20);
    expect(copy.height).toBe(10);
    for (let i = 0; i < copy.data.length; i += 4) {
      expect(copy.data[i]).toBeCloseTo(0.25, 5);
      expect(copy.data[i + 1]).toBeCloseTo(0.5, 5);
      expect(copy.data[i + 2]).toBeCloseTo(1, 5);
      expect(copy.data[i + 3]).toBeCloseTo(0.5, 5);
    }
  });

  it('preserves the mean: it is an average, not a sample', () => {
    const source = image(64, 64, (x, y) => [x / 63, y / 63, 0.5, 1]);
    const copy = downscaleWorkingImage(source, 16);
    expect(mean(copy)).toBeCloseTo(mean(source), 4);
  });

  it('keeps the aspect and never produces an empty image', () => {
    const source = image(100, 10, () => [1, 1, 1, 1]);
    const copy = downscaleWorkingImage(source, 32);
    expect(copy.width).toBe(32);
    expect(copy.height).toBe(3);
  });

  it('reports the new scale, which the framing transform reads', () => {
    const source = image(200, 100, () => [1, 1, 1, 1], 0.5);
    const copy = downscaleWorkingImage(source, 100);
    expect(copy.width).toBe(100);
    // Half of the half: the copy stands for the same source pixels as the original.
    expect(copy.scale).toBeCloseTo(0.25, 6);
  });

  it('ignores a nonsensical target', () => {
    const source = image(8, 8, () => [1, 1, 1, 1]);
    expect(downscaleWorkingImage(source, Number.NaN)).toBe(source);
    expect(downscaleWorkingImage(source, 0)).toBe(source);
  });
});

/**
 * The point of the downscale (§4.2): a copy at eight pixels per cell must give the
 * sampler the same picture as the full working image, cell by cell. Anything more
 * than a rounding difference here would mean the Adjust stage changed the look when
 * it was only supposed to change the cost.
 */
describe('sampling a downscaled copy', () => {
  const W = 800;
  const H = 500;

  /** A smooth, photo-like source: linear gradients plus a soft disc. */
  function photo(): WorkingImage {
    return image(W, H, (x, y) => {
      const u = x / (W - 1);
      const v = y / (H - 1);
      const dx = u - 0.62;
      const dy = v - 0.42;
      const disc = Math.max(0, 1 - (dx * dx + dy * dy) / 0.05) * 0.5;
      return [0.05 + 0.7 * u + disc, 0.1 + 0.5 * v + disc, 0.2 + 0.3 * (1 - u) + disc, 1];
    });
  }

  it('gives the same cell colours as the full image', () => {
    const full = photo();
    const copy = downscaleWorkingImage(full, 256);

    const project = createDefaultProject();
    const gridSpec = project.grids[0];
    const grid = { ...gridSpec.grid, preset: 'square', columns: 32 } as typeof gridSpec.grid;
    const cells = buildGrid(grid, W, H);

    // A cell in the copy: 256 / 32 = 8 px, the resolution rule's floor.
    expect(copy.width / 32).toBeGreaterThanOrEqual(4);

    const scale = (img: WorkingImage) =>
      sampleCells(img, cells, workingTransform(img, project, W, H), gridSpec.sampling);

    const exact = scale(full);
    const cheap = scale(copy);

    let worst = 0;
    for (let i = 0; i < cells.count; i += 1) {
      if (!(exact.a[i] > 0.5)) continue;
      worst = Math.max(
        worst,
        Math.abs(exact.r[i] - cheap.r[i]),
        Math.abs(exact.g[i] - cheap.g[i]),
        Math.abs(exact.b[i] - cheap.b[i]),
      );
    }
    // Linear light. Measured 0.0007 on this source, which is far below one sRGB
    // step; 0.02 is the threshold at which a cell would start to look different.
    expect(worst).toBeLessThan(0.02);
  });
});
