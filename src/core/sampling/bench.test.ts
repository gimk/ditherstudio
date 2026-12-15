/**
 * The 100k-cell sampling benchmark from `rework-plan.md` §9.
 *
 * Skipped unless `BENCH=1` is set, because it is a measurement, not a check: it
 * takes about a second and the numbers move with the machine. Run it with
 *
 * ```
 * BENCH=1 npx vitest run src/core/sampling/bench.test.ts
 * ```
 *
 * The two paths the plan budgets for are timed separately — the summed-area-table
 * path, which is exact and O(1) per cell, and the supersampled path, which is what
 * a rotated or hex grid costs.
 */

import { describe, expect, it } from 'vitest';

import { ChannelStore } from '../channels/compute';
import type { GridSpec } from '../document/types';
import { buildGrid } from '../grid/buildGrid';
import { identityAffine } from '../source/transform';
import { sampleCells } from './sample';
import { makeWorkingImage } from './workingImage';

// Vitest runs in Node, but the project has no Node type definitions; this declares
// the one global the benchmark needs.
declare const process: { env: Record<string, string | undefined> } | undefined;

const benchEnabled = typeof process !== 'undefined' && !!process?.env?.BENCH;

/** A 2048 × 1365 image with a smooth-ish pattern, so nothing is trivially uniform. */
function benchImage(): Uint8ClampedArray {
  const w = 2048;
  const h = 1365;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      rgba[i] = (x * 255) / w;
      rgba[i + 1] = (y * 255) / h;
      rgba[i + 2] = (x ^ y) & 255;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

function grid(columns: number, rotation: number): GridSpec {
  return {
    preset: 'square',
    columns,
    rotation,
    offset: { x: 0, y: 0 },
    jitter: 0,
    seed: 3,
    outside: 'drop',
  } as GridSpec;
}

/** Time `runs` passes and return the best, in milliseconds. */
function timeMs(runs: number, work: () => void): number {
  let best = Infinity;
  for (let i = 0; i < runs; i += 1) {
    const started = performance.now();
    work();
    const elapsed = performance.now() - started;
    if (elapsed < best) best = elapsed;
  }
  return best;
}

describe.skipIf(!benchEnabled)('100k cells', () => {
  it('times both sampling paths', () => {
    const image = makeWorkingImage(benchImage(), 2048, 1365);
    // 317 columns on a 1000-unit canvas: 317 x 317 = 100k cells.
    const axisCells = buildGrid(grid(317, 0), 1000, 1000);
    const rotatedCells = buildGrid(grid(317, 30), 1000, 1000);
    expect(axisCells.count).toBeGreaterThan(95000);
    expect(rotatedCells.count).toBeGreaterThan(95000);

    // Warm up: builds the summed-area table and the mip pyramid and lets the JIT
    // compile the loops, all of which would otherwise be charged to the first run.
    sampleCells(image, axisCells, identityAffine(), { mode: 'area' });
    sampleCells(image, rotatedCells, identityAffine(), { mode: 'area' });

    const satMs = timeMs(5, () => {
      sampleCells(image, axisCells, identityAffine(), { mode: 'area' });
    });
    const supersampleMs = timeMs(5, () => {
      sampleCells(image, rotatedCells, identityAffine(), { mode: 'area' });
    });
    const centerMs = timeMs(5, () => {
      sampleCells(image, axisCells, identityAffine(), { mode: 'center' });
    });

    const satBuildMs = timeMs(3, () => {
      const fresh = { ...image, sat: undefined };
      sampleCells(fresh, axisCells, identityAffine(), { mode: 'area' });
    });

    console.log(
      `sampling ${axisCells.count} cells: ` +
        `SAT ${satMs.toFixed(1)} ms, ` +
        `supersample ${supersampleMs.toFixed(1)} ms, ` +
        `center ${centerMs.toFixed(1)} ms, ` +
        `SAT path including table build ${satBuildMs.toFixed(1)} ms`
    );

    // The other two stages a grid change re-runs, so the whole stage budget is
    // visible in one place.
    const gridMs = timeMs(5, () => {
      buildGrid(grid(317, 0), 1000, 1000);
    });
    const cells = axisCells;
    const samples = sampleCells(image, cells, identityAffine(), { mode: 'area' });
    const channelTime = (id: 'color' | 'brightness' | 'random' | 'x'): number =>
      timeMs(5, () => {
        const store = new ChannelStore(cells, samples, { canvasW: 1000, canvasH: 1000, seed: 3 });
        store.get(id);
      });

    console.log(
      `grid build ${gridMs.toFixed(1)} ms, ` +
        `channels: color ${channelTime('color').toFixed(1)} ms, ` +
        `brightness ${channelTime('brightness').toFixed(1)} ms, ` +
        `random ${channelTime('random').toFixed(1)} ms, ` +
        `x ${channelTime('x').toFixed(1)} ms`
    );

    // Not a correctness check, but a runaway regression should fail loudly.
    expect(satMs).toBeLessThan(500);
    expect(supersampleMs).toBeLessThan(3000);
  });
});
