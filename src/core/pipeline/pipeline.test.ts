import { describe, expect, it } from 'vitest';

import type { Layer } from '../document/types';
import { createDefaultProject } from '../document/defaults';
import { flattenGrids } from '../document/flatten';
import { applyAffine, outputToImage } from '../source/transform';
import { makeWorkingImage } from '../sampling/workingImage';
import { runSampling, workingTransform } from './index';

/** A 4×2 image: left half red, right half blue. */
function tinyImage(): Uint8ClampedArray {
  const w = 4;
  const h = 2;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      const left = x < 2;
      rgba[i] = left ? 255 : 0;
      rgba[i + 1] = 0;
      rgba[i + 2] = left ? 0 : 255;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

describe('runSampling', () => {
  it('runs framing, grid, sampling and channels on a tiny image', () => {
    const project = createDefaultProject();
    project.canvas = { width: 4, height: 2, background: 'transparent' };
    project.grids[0] = {
      ...project.grids[0],
      grid: {
        preset: 'square',
        columns: 4,
        rotation: 0,
        offset: { x: 0, y: 0 },
        jitter: 0,
        seed: 42,
        outside: 'drop',
      },
      sampling: { mode: 'area' },
    };

    const working = makeWorkingImage(tinyImage(), 4, 2);
    const result = runSampling(working, 4, 2, project, flattenGrids(project)[0]);

    // 4 columns of 1 unit each, 2 rows.
    expect(result.cells.count).toBe(8);
    expect(result.cells.w[0]).toBeCloseTo(1, 6);
    expect(result.samples.count).toBe(8);

    // The left half of the canvas reads the red half of the image.
    const left = result.cells.rasterToCell[0];
    const right = result.cells.rasterToCell[3];
    expect(result.samples.r[left]).toBeCloseTo(1, 3);
    expect(result.samples.b[left]).toBeCloseTo(0, 3);
    expect(result.samples.r[right]).toBeCloseTo(0, 3);
    expect(result.samples.b[right]).toBeCloseTo(1, 3);
    expect(result.samples.coverage[left]).toBe(1);

    // Channels are lazy but wired up: the seed came from the layer.
    const random = result.channels.get('random') as Float32Array;
    expect(random.length).toBe(8);
    const x = result.channels.get('x') as Float32Array;
    expect(x[0]).toBeCloseTo(0.125, 5);
  });

  it('measures the transform in working pixels, not source pixels', () => {
    const project = createDefaultProject();
    project.canvas = { width: 100, height: 50, background: 'transparent' };

    // A working copy at half the source resolution.
    const working = { width: 50, height: 25, scale: 0.5, data: new Float32Array(50 * 25 * 4) };

    const toSource = outputToImage(project.source, 100, 50, 100, 50);
    const toWorking = workingTransform(working, project, 100, 50);
    // Every output point maps to half the source coordinate in the working copy.
    for (const [x, y] of [
      [0, 0],
      [37, 12],
      [100, 50],
    ]) {
      const source = applyAffine(toSource, x, y);
      const scaled = applyAffine(toWorking, x, y);
      expect(scaled[0]).toBeCloseTo(source[0] * 0.5, 6);
      expect(scaled[1]).toBeCloseTo(source[1] * 0.5, 6);
    }
  });

  it('samples the whole picture with a contain framing', () => {
    const project = createDefaultProject();
    // Canvas twice the image's aspect: contain leaves bars top and bottom.
    project.canvas = { width: 40, height: 40, background: 'transparent' };
    const layer: Layer = {
      ...flattenGrids(project)[0],
      grid: {
        preset: 'square',
        columns: 4,
        rotation: 0,
        offset: { x: 0, y: 0 },
        jitter: 0,
        seed: 1,
        outside: 'drop',
      },
    };
    const working = makeWorkingImage(tinyImage(), 4, 2);
    const result = runSampling(working, 4, 2, project, layer);

    // 4×2 image in a square canvas under contain: 40 wide, 20 tall, centred.
    let inside = 0;
    let outside = 0;
    for (let i = 0; i < result.samples.count; i += 1) {
      if (result.samples.coverage[i] > 0) inside += 1;
      else outside += 1;
    }
    expect(inside).toBeGreaterThan(0);
    expect(outside).toBeGreaterThan(0);
  });
});
