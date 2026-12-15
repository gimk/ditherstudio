/**
 * `dither`, `steps` and `smooth` as field operations (rework-plan.md §5.1, §5.2).
 *
 * The properties that matter and are checked here:
 *
 * - every result is on the level set `{0, 1/(n−1), …, 1}` and never NaN, for all
 *   44 algorithms, because these values reach a size or a colour link;
 * - the error-diffusion family keeps the field's mean, on a ragged raster too —
 *   a hole must not swallow tone the way a hole that is *dithered* would;
 * - `smooth` averages over present cells only, with exact answers on small
 *   hand-made rasters;
 * - it is fast enough to run on every link edit (the `BENCH=1` block).
 */

import { describe, expect, it } from 'vitest';

import type { GridSpec } from '../document/types';
import { buildGrid } from '../grid/buildGrid';
import type { CellBuffer } from '../grid/types';
import { DITHER_ALGORITHMS } from './ditherAlgorithms';
import { ditherField, smoothField, stepsField } from './fieldOps';
import type { DitherAlgorithm } from './types';

// Vitest runs in Node, but the project has no Node type definitions; this declares
// the one global the benchmark gate needs.
declare const process: { env: Record<string, string | undefined> } | undefined;

const benchEnabled = typeof process !== 'undefined' && !!process?.env?.BENCH;

const ALL_ALGORITHMS: DitherAlgorithm[] = DITHER_ALGORITHMS.map((algorithm) => algorithm.id);
const ERROR_DIFFUSION: DitherAlgorithm[] = DITHER_ALGORITHMS.filter(
  (algorithm) => algorithm.family === 'error-diffusion'
).map((algorithm) => algorithm.id);

/* ------------------------------------------------------------------------- */
/* Helpers                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * A `CellBuffer` straight from a raster, for the hand-made cases. The grid
 * builders are the real source of every other one.
 */
function makeCells(
  cols: number,
  rows: number,
  present: (col: number, row: number) => boolean = () => true
): CellBuffer {
  const colList: number[] = [];
  const rowList: number[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      if (!present(col, row)) continue;
      colList.push(col);
      rowList.push(row);
    }
  }
  const count = colList.length;
  const cells: CellBuffer = {
    count,
    cx: new Float32Array(count),
    cy: new Float32Array(count),
    w: new Float32Array(count),
    h: new Float32Array(count),
    angle: new Float32Array(count),
    u: new Float32Array(count),
    v: new Float32Array(count),
    row: new Int32Array(rowList),
    col: new Int32Array(colList),
    rasterCols: cols,
    rasterRows: rows,
    rasterToCell: new Int32Array(cols * rows).fill(-1),
    footprint: { kind: 'rect' },
  };
  for (let i = 0; i < count; i += 1) {
    cells.rasterToCell[cells.row[i] * cols + cells.col[i]] = i;
    cells.u[i] = cols > 1 ? cells.col[i] / (cols - 1) : 0;
    cells.v[i] = rows > 1 ? cells.row[i] / (rows - 1) : 0;
  }
  return cells;
}

/** Deterministic 0–1 hash of an index, so the "random" fields repeat. */
function hash01(i: number): number {
  const x = Math.sin(i * 12.9898 + 1.7) * 43758.5453;
  return x - Math.floor(x);
}

function isOnLevelSet(value: number, levels: number): boolean {
  if (!Number.isFinite(value) || value < 0 || value > 1) return false;
  const k = value * (levels - 1);
  return Math.abs(k - Math.round(k)) <= 1e-4;
}

function mean(field: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < field.length; i += 1) sum += field[i];
  return field.length === 0 ? 0 : sum / field.length;
}

/** A field following the cell's `u`, i.e. a smooth left-to-right gradient. */
function gradient(cells: CellBuffer): Float32Array {
  const values = new Float32Array(cells.count);
  for (let i = 0; i < cells.count; i += 1) values[i] = cells.u[i];
  return values;
}

function expectAllFinite(field: Float32Array, label: string): void {
  for (let i = 0; i < field.length; i += 1) {
    if (!Number.isFinite(field[i])) throw new Error(`${label} wrote a non-finite value at ${i}`);
  }
}

/* ------------------------------------------------------------------------- */
/* dither                                                                    */
/* ------------------------------------------------------------------------- */

describe('ditherField', () => {
  it('turns a constant mid grey into roughly half ones at 2 levels', () => {
    const cells = makeCells(64, 64);
    const values = new Float32Array(cells.count).fill(0.5);

    for (const algorithm of ['floyd-steinberg', 'bayer-4x4'] as DitherAlgorithm[]) {
      const out = ditherField(values, cells, algorithm, 2);
      expect(out.length).toBe(cells.count);

      let ones = 0;
      for (let i = 0; i < out.length; i += 1) ones += out[i] > 0.5 ? 1 : 0;
      const share = ones / out.length;

      // A 50% tone must dither to a 50% share of ones, not to all or nothing.
      expect(share, `${algorithm} share of ones`).toBeGreaterThanOrEqual(0.45);
      expect(share, `${algorithm} share of ones`).toBeLessThanOrEqual(0.55);
    }
  });

  it('stays on the level set for every algorithm, on a full and a ragged raster', () => {
    const full = makeCells(24, 18);
    // A ragged raster: an empty slot wherever both coordinates are odd, plus the
    // whole first column, so the algorithms meet holes on an edge and inside.
    const ragged = makeCells(
      24,
      18,
      (col, row) => col > 0 && !((col & 1) === 1 && (row & 1) === 1)
    );
    expect(ragged.count).toBeLessThan(24 * 18);

    const fields: Array<[string, CellBuffer]> = [
      ['full', full],
      ['ragged', ragged],
    ];

    for (const [label, cells] of fields) {
      const values = new Float32Array(cells.count);
      for (let i = 0; i < cells.count; i += 1) values[i] = hash01(i);

      for (const levels of [2, 5]) {
        for (const algorithm of ALL_ALGORITHMS) {
          const out = ditherField(values, cells, algorithm, levels);
          const name = `${label} / ${algorithm} / ${levels} levels`;
          expect(out.length, name).toBe(cells.count);
          expectAllFinite(out, name);
          for (let i = 0; i < out.length; i += 1) {
            if (!isOnLevelSet(out[i], levels)) {
              throw new Error(`${name}: ${out[i]} at ${i} is not on the level set`);
            }
          }
        }
      }
    }
  });

  it('clamps input and levels instead of writing NaN', () => {
    const cells = makeCells(8, 8);
    const values = new Float32Array(cells.count);
    for (let i = 0; i < cells.count; i += 1) {
      values[i] = i % 4 === 0 ? NaN : i % 4 === 1 ? -3 : i % 4 === 2 ? 4 : 0.5;
    }

    for (const levels of [0, 1, 1.4, 5.6, 9999, NaN]) {
      const out = ditherField(values, cells, 'floyd-steinberg', levels);
      expectAllFinite(out, `levels ${levels}`);
      const effective = Math.min(256, Math.max(2, Math.round(Number.isFinite(levels) ? levels : 2)));
      for (let i = 0; i < out.length; i += 1) {
        expect(isOnLevelSet(out[i], effective), `levels ${levels} value ${out[i]}`).toBe(true);
      }
    }
  });

  it("treats 'none' as nearest-level quantization", () => {
    const values = new Float32Array([0, 0.1, 0.3, 0.5, 0.7, 0.9, 1]);
    const cells = makeCells(7, 1);
    const out = ditherField(values, cells, 'none', 2);
    expect(Array.from(out)).toEqual([0, 0, 0, 1, 1, 1, 1]);
  });

  it('returns the caller buffer when the length matches', () => {
    const cells = makeCells(4, 4);
    const values = new Float32Array(cells.count).fill(0.4);
    const out = new Float32Array(cells.count);
    expect(ditherField(values, cells, 'atkinson', 3, undefined, out)).toBe(out);
    expect(stepsField(values, 3, out)).toBe(out);
    expect(smoothField(values, cells, 1, out)).toBe(out);
  });

  it('handles an empty grid', () => {
    const cells = makeCells(0, 0);
    const out = ditherField(new Float32Array(0), cells, 'floyd-steinberg', 2);
    expect(out.length).toBe(0);
    expect(smoothField(new Float32Array(0), cells, 2).length).toBe(0);
    expect(stepsField(new Float32Array(0), 4).length).toBe(0);
  });

  describe('on grids that are not a plain square lattice', () => {
    const common = {
      rotation: 0,
      offset: { x: 0, y: 0 },
      jitter: 0,
      seed: 7,
      outside: 'drop' as const,
    };

    const grids: Array<[string, CellBuffer]> = [
      ['hex pointy', buildGrid({ preset: 'hex', columns: 24, orientation: 'pointy', ...common } as GridSpec, 480, 360)],
      ['hex flat', buildGrid({ preset: 'hex', columns: 24, orientation: 'flat', ...common } as GridSpec, 480, 360)],
      ['rotated square', buildGrid({ preset: 'square', columns: 24, ...common, rotation: 20 } as GridSpec, 480, 360)],
      ['rotated rect', buildGrid({ preset: 'rect', columns: 24, aspect: 0.6, ...common, rotation: -12 } as GridSpec, 480, 360)],
    ];

    it('has an empty slot in the hex raster, so the sentinel path is exercised', () => {
      const hex = grids[0][1];
      let holes = 0;
      for (let a = 0; a < hex.rasterToCell.length; a += 1) if (hex.rasterToCell[a] < 0) holes += 1;
      expect(holes).toBeGreaterThan(0);
    });

    for (const [name, cells] of grids) {
      it(`keeps the error-diffusion mean on ${name}`, () => {
        expect(cells.count).toBeGreaterThan(100);
        expect(cells.rasterToCell.length).toBeGreaterThanOrEqual(cells.count);

        const values = gradient(cells);
        const inputMean = mean(values);

        for (const algorithm of ERROR_DIFFUSION) {
          for (const levels of [2, 4]) {
            const out = ditherField(values, cells, algorithm, levels);
            const label = `${name} / ${algorithm} / ${levels}`;
            expect(out.length).toBe(cells.count);
            expectAllFinite(out, label);
            for (let i = 0; i < out.length; i += 1) {
              expect(isOnLevelSet(out[i], levels), `${label}: ${out[i]}`).toBe(true);
            }
            expect(Math.abs(mean(out) - inputMean), `${label} mean drift`).toBeLessThan(0.06);
          }
        }
      });
    }
  });
});

/* ------------------------------------------------------------------------- */
/* steps                                                                     */
/* ------------------------------------------------------------------------- */

describe('stepsField', () => {
  it('rounds to the nearest of n levels', () => {
    const values = new Float32Array([0, 0.1, 0.24, 0.26, 0.5, 0.75, 0.9, 1]);
    expect(Array.from(stepsField(values, 2))).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
    expect(Array.from(stepsField(values, 5))).toEqual([0, 0, 0.25, 0.25, 0.5, 0.75, 1, 1]);
    expect(Array.from(stepsField(values, 9))).toEqual([
      0, 0.125, 0.25, 0.25, 0.5, 0.75, 0.875, 1,
    ]);
  });

  it('clamps the value range and the level count', () => {
    const values = new Float32Array([-2, 0, 0.5, 1, 9, NaN]);
    expect(Array.from(stepsField(values, 2))).toEqual([0, 0, 1, 1, 1, 0]);
    // Below 2 levels the step is 1 level (0 / 1); above 256 it stops at 256.
    expect(Array.from(stepsField(values, -5))).toEqual(Array.from(stepsField(values, 2)));
    expect(Array.from(stepsField(values, 100000))).toEqual(Array.from(stepsField(values, 256)));
  });

  it('preserves length and never writes NaN', () => {
    const values = new Float32Array(37);
    for (let i = 0; i < values.length; i += 1) values[i] = hash01(i);
    const out = stepsField(values, 7);
    expect(out.length).toBe(37);
    expectAllFinite(out, 'steps');
    for (let i = 0; i < out.length; i += 1) expect(isOnLevelSet(out[i], 7)).toBe(true);
  });
});

/* ------------------------------------------------------------------------- */
/* smooth                                                                    */
/* ------------------------------------------------------------------------- */

describe('smoothField', () => {
  it('averages a single row over its neighbours, clipped at the ends', () => {
    const cells = makeCells(5, 1);
    const values = new Float32Array([0, 0.25, 0.5, 0.75, 1]);

    const radius1 = smoothField(values, cells, 1);
    expect(radius1[0]).toBeCloseTo(0.125, 6); // (0 + 0.25) / 2
    expect(radius1[1]).toBeCloseTo(0.25, 6); // (0 + 0.25 + 0.5) / 3
    expect(radius1[2]).toBeCloseTo(0.5, 6); // (0.25 + 0.5 + 0.75) / 3
    expect(radius1[3]).toBeCloseTo(0.75, 6); // (0.5 + 0.75 + 1) / 3
    expect(radius1[4]).toBeCloseTo(0.875, 6); // (0.75 + 1) / 2

    // Radius 2 still leaves the ends short of the whole row.
    const radius2 = smoothField(values, cells, 2);
    expect(radius2[0]).toBeCloseTo(0.25, 6); // (0 + 0.25 + 0.5) / 3
    expect(radius2[1]).toBeCloseTo(0.375, 6); // four cells
    expect(radius2[2]).toBeCloseTo(0.5, 6); // all five
    expect(radius2[3]).toBeCloseTo(0.625, 6);
    expect(radius2[4]).toBeCloseTo(0.75, 6); // (0.5 + 0.75 + 1) / 3

    // Radius 4 reaches the whole row from every cell.
    const radius4 = smoothField(values, cells, 4);
    for (let i = 0; i < 5; i += 1) expect(radius4[i]).toBeCloseTo(0.5, 6);
  });

  it('averages a 3 x 3 square window', () => {
    const cells = makeCells(3, 3);
    // 0..8, centre 4.
    const values = new Float32Array(9);
    for (let i = 0; i < 9; i += 1) values[i] = i / 8;

    const out = smoothField(values, cells, 1);
    // Corner (0, 0): four cells — 0, 1/8, 3/8, 4/8.
    expect(out[0]).toBeCloseTo((0 + 0.125 + 0.375 + 0.5) / 4, 6);
    // Centre (1, 1): all nine, so the field's own mean.
    expect(out[4]).toBeCloseTo(0.5, 6);
    // Top edge midpoint (1, 0): six cells — 0, 1/8, 2/8, 3/8, 4/8, 5/8.
    expect(out[1]).toBeCloseTo((0 + 0.125 + 0.25 + 0.375 + 0.5 + 0.625) / 6, 6);
  });

  it('ignores empty slots instead of averaging them in as zero', () => {
    // One row, a hole in the middle: the neighbours see only themselves.
    const gapped = makeCells(3, 1, (col) => col !== 1);
    const gappedValues = new Float32Array([0.2, 0.8]);
    const gappedOut = smoothField(gappedValues, gapped, 1);
    expect(gappedOut[0]).toBeCloseTo(0.2, 6);
    expect(gappedOut[1]).toBeCloseTo(0.8, 6);

    // A hole in the centre of a 2 x 2 corner window: three cells, not four.
    const holed = makeCells(3, 3, (col, row) => !(col === 1 && row === 1));
    const values = new Float32Array(8);
    const byAddress: Record<string, number> = {
      '0,0': 0.3,
      '1,0': 0.6,
      '0,1': 0.9,
    };
    for (let i = 0; i < holed.count; i += 1) {
      const key = `${holed.col[i]},${holed.row[i]}`;
      values[i] = byAddress[key] ?? 0.6;
    }
    const out = smoothField(values, holed, 1);
    // Cell (0, 0) sees (1, 0), (0, 1) and nothing at (1, 1).
    const corner = holed.rasterToCell[0];
    expect(out[corner]).toBeCloseTo((0.3 + 0.6 + 0.9) / 3, 6);
  });

  it('returns a copy at radius 0, and clamps the radius', () => {
    const cells = makeCells(4, 4);
    const values = new Float32Array(cells.count);
    for (let i = 0; i < cells.count; i += 1) values[i] = hash01(i);

    const copy = smoothField(values, cells, 0);
    expect(Array.from(copy)).toEqual(Array.from(values));
    expect(copy).not.toBe(values);

    // Radius is in whole cells and none of these blow up or differ from 10.
    expect(Array.from(smoothField(values, cells, 9.4))).toEqual(
      Array.from(smoothField(values, cells, 9))
    );
    expect(Array.from(smoothField(values, cells, -3))).toEqual(Array.from(values));
    expect(Array.from(smoothField(values, cells, 1000))).toEqual(
      Array.from(smoothField(values, cells, 10))
    );
  });

  it('does not let a NaN cell poison its neighbours', () => {
    const cells = makeCells(3, 1);
    const values = new Float32Array([0.4, NaN, 0.6]);
    const out = smoothField(values, cells, 1);
    expect(out[0]).toBeCloseTo(0.4, 6);
    expect(out[1]).toBeCloseTo(0.5, 6); // the two real neighbours
    expect(out[2]).toBeCloseTo(0.6, 6);
  });

  it('is a real average on a hex grid: the mean does not move', () => {
    const cells = buildGrid(
      {
        preset: 'hex',
        columns: 20,
        orientation: 'pointy',
        rotation: 0,
        offset: { x: 0, y: 0 },
        jitter: 0,
        seed: 3,
        outside: 'drop',
      } as GridSpec,
      400,
      300
    );
    const values = gradient(cells);
    const before = mean(values);
    const out = smoothField(values, cells, 2);
    expect(mean(out)).toBeCloseTo(before, 1);
    expectAllFinite(out, 'smooth hex');
  });
});

/* ------------------------------------------------------------------------- */
/* Benchmark                                                                 */
/* ------------------------------------------------------------------------- */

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
  it('times the spatial ops', () => {
    const cells = makeCells(400, 250);
    expect(cells.count).toBe(100000);

    const values = new Float32Array(cells.count);
    for (let i = 0; i < cells.count; i += 1) values[i] = cells.u[i] * 0.7 + hash01(i) * 0.3;
    const out = new Float32Array(cells.count);

    // Warm up: grow the scratches and let the JIT compile the loops.
    ditherField(values, cells, 'floyd-steinberg', 4, undefined, out);
    ditherField(values, cells, 'bayer-8x8', 4, undefined, out);
    ditherField(values, cells, 'atkinson', 4, undefined, out);
    smoothField(values, cells, 3, out);

    const timings: Array<[string, number]> = [
      ['dither floyd-steinberg', timeMs(5, () => ditherField(values, cells, 'floyd-steinberg', 4, undefined, out))],
      ['dither bayer-8x8', timeMs(5, () => ditherField(values, cells, 'bayer-8x8', 4, undefined, out))],
      ['dither atkinson', timeMs(5, () => ditherField(values, cells, 'atkinson', 4, undefined, out))],
      ['smooth radius 3', timeMs(5, () => smoothField(values, cells, 3, out))],
      ['smooth radius 10', timeMs(5, () => smoothField(values, cells, 10, out))],
      ['steps 4 levels', timeMs(5, () => stepsField(values, 4, out))],
    ];

    for (const [label, ms] of timings) {
      console.log(`${label.padEnd(24)} ${ms.toFixed(2)} ms (100k cells)`);
    }

    // A budget, not a measurement: nothing here may take a frame's worth of time
    // on a link drag. Generous, because a shared CI box is not a laptop.
    for (const [label, ms] of timings) expect(ms, label).toBeLessThan(400);
  });
});
