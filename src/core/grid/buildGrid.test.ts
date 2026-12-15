import { describe, expect, it } from 'vitest';

import type { GridSpec } from '../document/types';
import { buildGrid } from './buildGrid';
import { HEX_FLAT_LOCAL, HEX_POINTY_LOCAL, MAX_FOOTPRINT_VERTICES, writeFootprint } from './footprint';
import type { CellBuffer } from './types';

const COMMON = { rotation: 0, offset: { x: 0, y: 0 }, jitter: 0, seed: 7, outside: 'drop' as const };

function square(columns: number, over: Partial<GridSpec> = {}): GridSpec {
  return { preset: 'square', columns, ...COMMON, ...over } as GridSpec;
}

/** Point in a cell's footprint, in output units. */
function contains(cells: CellBuffer, index: number, x: number, y: number): boolean {
  const scratch = new Float32Array(MAX_FOOTPRINT_VERTICES * 2);
  const n = writeFootprint(cells, index, scratch);
  let inside = false;
  for (let a = 0, b = n - 1; a < n; b = a, a += 1) {
    const ax = scratch[a * 2];
    const ay = scratch[a * 2 + 1];
    const bx = scratch[b * 2];
    const by = scratch[b * 2 + 1];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

function anyContains(cells: CellBuffer, x: number, y: number): boolean {
  for (let i = 0; i < cells.count; i += 1) {
    if (contains(cells, i, x, y)) return true;
  }
  return false;
}

/**
 * A cell centre exactly on a cell boundary belongs to no cell by an even-odd
 * test, so coverage is checked a little inside each corner and at the centre.
 */
function expectCornersCovered(cells: CellBuffer, w: number, h: number): void {
  // Odd offsets on purpose: a point that lands exactly on a cell edge belongs to
  // no cell by an even-odd test, which would test the helper rather than the grid.
  const points: [number, number][] = [
    [1.13, 0.87],
    [w - 0.87, 1.13],
    [w - 1.13, h - 0.87],
    [0.87, h - 1.13],
    [w * 0.5 + 0.37, h * 0.5 + 0.53],
    [w * 0.5 + 0.53, 1.37],
    [w * 0.5 + 0.37, h - 1.37],
    [1.37, h * 0.5 + 0.37],
    [w - 1.37, h * 0.5 + 0.53],
  ];
  for (const [x, y] of points) {
    expect(anyContains(cells, x, y), `point ${x},${y} is not covered`).toBe(true);
  }
}

/** The index of the cell at a logical address, or -1. */
function cellAt(cells: CellBuffer, row: number, col: number): number {
  if (row < 0 || col < 0 || row >= cells.rasterRows || col >= cells.rasterCols) return -1;
  return cells.rasterToCell[row * cells.rasterCols + col];
}

/** The lowest filled column in a row, and its index. */
function firstInRow(cells: CellBuffer, row: number): { index: number; col: number } {
  for (let col = 0; col < cells.rasterCols; col += 1) {
    const index = cellAt(cells, row, col);
    if (index >= 0) return { index, col };
  }
  return { index: -1, col: -1 };
}

/** Every filled cell in a row, in order. */
function rowCells(cells: CellBuffer, row: number): number[] {
  const out: number[] = [];
  for (let col = 0; col < cells.rasterCols; col += 1) {
    const index = cellAt(cells, row, col);
    if (index >= 0) out.push(index);
  }
  return out;
}

/** The closest centre-to-centre distance in the grid, over cells `ahead` apart. */
function minSpacing(cells: CellBuffer, a: number): number {
  let min = Infinity;
  for (let i = 0; i < cells.count; i += 1) {
    for (let j = i + 1; j < Math.min(cells.count, i + a * 3); j += 1) {
      const d = Math.hypot(cells.cx[j] - cells.cx[i], cells.cy[j] - cells.cy[i]);
      if (d < min) min = d;
    }
  }
  return min;
}

describe('square grid', () => {
  it('counts cells and places centres', () => {
    const cells = buildGrid(square(10), 100, 50);

    expect(cells.count).toBe(50);
    expect(cells.rasterCols).toBe(10);
    expect(cells.rasterRows).toBe(5);
    expect(cells.footprint.kind).toBe('rect');

    const xs = Array.from(cells.cx.slice(0, 10));
    expect(xs).toEqual([5, 15, 25, 35, 45, 55, 65, 75, 85, 95]);
    const ys = Array.from({ length: 5 }, (_, r) => cells.cy[r * 10]);
    expect(ys).toEqual([5, 15, 25, 35, 45]);

    expect(Array.from(cells.w.slice(0, 1))).toEqual([10]);
    expect(Array.from(cells.h.slice(0, 1))).toEqual([10]);
    expect(cells.angle[0]).toBe(0);
  });

  it('normalizes the position channels', () => {
    const cells = buildGrid(square(4), 80, 40);
    for (let i = 0; i < cells.count; i += 1) {
      expect(cells.u[i]).toBeCloseTo(cells.cx[i] / 80, 6);
      expect(cells.v[i]).toBeCloseTo(cells.cy[i] / 40, 6);
      expect(cells.u[i]).toBeGreaterThan(0);
      expect(cells.u[i]).toBeLessThan(1);
    }
  });

  it('gives a raster address that inverts to the cell index', () => {
    const cells = buildGrid(square(7), 70, 30);
    let filled = 0;
    for (let index = 0; index < cells.count; index += 1) {
      const at = cells.row[index] * cells.rasterCols + cells.col[index];
      expect(cells.rasterToCell[at]).toBe(index);
      filled += 1;
    }
    // Every slot on a full grid belongs to exactly one cell.
    const occupied = cells.rasterToCell.filter((v) => v >= 0).length;
    expect(occupied).toBe(filled);
    expect(occupied).toBe(cells.count);
  });

  it('applies the offset as a fraction of a cell', () => {
    // Compared cell for cell, so nothing depends on which edge cells survive.
    const plain = buildGrid(square(10, { outside: 'transparent' }), 100, 50);
    const moved = buildGrid(
      square(10, { offset: { x: 0.5, y: 0.25 }, outside: 'transparent' }),
      100,
      50
    );
    expect(moved.count).toBe(plain.count);
    for (let i = 0; i < plain.count; i += 1) {
      expect(moved.cx[i] - plain.cx[i]).toBeCloseTo(5, 5);
      expect(moved.cy[i] - plain.cy[i]).toBeCloseTo(2.5, 5);
    }
  });
});

describe('rect grid', () => {
  it('makes cells taller for a smaller aspect', () => {
    const cells = buildGrid(
      { preset: 'rect', columns: 10, aspect: 0.6, ...COMMON } as GridSpec,
      100,
      100
    );
    expect(cells.w[0]).toBeCloseTo(10, 6);
    expect(cells.h[0]).toBeCloseTo(10 / 0.6, 4);
    // 100 / 16.67 is 6 rows.
    expect(cells.rasterRows).toBe(6);
  });

  it('makes cells wider for a larger aspect', () => {
    const cells = buildGrid(
      { preset: 'rect', columns: 10, aspect: 2, ...COMMON } as GridSpec,
      100,
      100
    );
    expect(cells.h[0]).toBeCloseTo(5, 6);
    expect(cells.rasterRows).toBe(20);
  });
});

describe('hex grid', () => {
  it('reports the bounding box as w and h (pointy)', () => {
    const cells = buildGrid(
      { preset: 'hex', columns: 10, orientation: 'pointy', ...COMMON } as GridSpec,
      100,
      100
    );
    expect(cells.footprint.kind).toBe('polygon');
    expect(cells.footprint.kind === 'polygon' && cells.footprint.local).toBe(HEX_POINTY_LOCAL);
    expect(cells.w[0]).toBeCloseTo(10, 6);
    expect(cells.h[0]).toBeCloseTo(20 / Math.sqrt(3), 6);
  });

  it('packs pointy hexagons one width apart', () => {
    const cells = buildGrid(
      { preset: 'hex', columns: 10, orientation: 'pointy', ...COMMON } as GridSpec,
      200,
      200
    );
    const hexW = cells.w[0];

    // Neighbours within a row are exactly one width apart.
    const row = rowCells(cells, Math.floor(cells.rasterRows / 2));
    for (let k = 1; k < row.length; k += 1) {
      expect(cells.cx[row[k]] - cells.cx[row[k - 1]]).toBeCloseTo(hexW, 5);
      expect(cells.cy[row[k]] - cells.cy[row[k - 1]]).toBeCloseTo(0, 5);
    }

    // Nothing is closer than one width: that is what makes it a honeycomb.
    expect(minSpacing(cells, 24)).toBeCloseTo(hexW, 4);
  });

  it('staggers alternating rows by half a width (pointy)', () => {
    const cells = buildGrid(
      { preset: 'hex', columns: 10, orientation: 'pointy', ...COMMON } as GridSpec,
      200,
      200
    );
    const hexW = cells.w[0];
    const even = firstInRow(cells, 0);
    const odd = firstInRow(cells, 1);
    // The two phases differ by half a width, modulo the row width.
    const phase = (((cells.cx[odd.index] - cells.cx[even.index]) % hexW) + hexW) % hexW;
    expect(Math.min(phase, hexW - phase)).toBeCloseTo(hexW / 2, 5);
  });

  it('packs flat hexagons three quarters of a width apart', () => {
    const cells = buildGrid(
      { preset: 'hex', columns: 10, orientation: 'flat', ...COMMON } as GridSpec,
      200,
      200
    );
    expect(cells.footprint.kind === 'polygon' && cells.footprint.local).toBe(HEX_FLAT_LOCAL);
    const hexW = cells.w[0];
    const hexH = cells.h[0];
    expect(hexH).toBeCloseTo((hexW * Math.sqrt(3)) / 2, 5);

    const row = rowCells(cells, Math.floor(cells.rasterRows / 2));
    // 3/4 of a bounding box across, and alternate cells drop half a box.
    for (let k = 1; k < row.length; k += 1) {
      expect(cells.cx[row[k]] - cells.cx[row[k - 1]]).toBeCloseTo(hexW * 0.75, 5);
    }
    const ys = new Set(row.map((i) => Math.round((cells.cy[i] / hexH) * 1000)));
    expect(ys.size).toBe(2);

    // A flat honeycomb's neighbour distance is the bounding box height (√3·R),
    // not its width: the hexagons sit in columns, touching along flat edges.
    expect(minSpacing(cells, 24)).toBeCloseTo(hexH, 4);
  });

  it('covers the whole canvas (pointy)', () => {
    const cells = buildGrid(
      { preset: 'hex', columns: 8, orientation: 'pointy', ...COMMON } as GridSpec,
      120,
      90
    );
    expectCornersCovered(cells, 120, 90);
  });

  it('covers the whole canvas (flat)', () => {
    const cells = buildGrid(
      { preset: 'hex', columns: 8, orientation: 'flat', ...COMMON } as GridSpec,
      120,
      90
    );
    expectCornersCovered(cells, 120, 90);
  });
});

describe('rotation', () => {
  it('still covers the four canvas corners at 45 degrees', () => {
    const cells = buildGrid(square(12, { rotation: 45 }), 120, 80);
    expect(cells.angle[0]).toBeCloseTo(Math.PI / 4, 6);
    expectCornersCovered(cells, 120, 80);
  });

  it('still covers the corners at an awkward angle', () => {
    const cells = buildGrid(square(9, { rotation: 17 }), 150, 100);
    expectCornersCovered(cells, 150, 100);
  });

  it('rotates centres about the canvas centre', () => {
    const plain = buildGrid(square(10), 100, 100);
    const turned = buildGrid(square(10, { rotation: 90 }), 100, 100);
    // A quarter turn maps (x, y) to (W - y + 0, x) relative to the centre.
    for (let i = 0; i < Math.min(plain.count, turned.count); i += 1) {
      const x = plain.cx[i];
      const y = plain.cy[i];
      const rx = 100 - y;
      const ry = x;
      const match = Array.from({ length: turned.count }, (_, k) => k).some(
        (k) => Math.abs(turned.cx[k] - rx) < 1e-3 && Math.abs(turned.cy[k] - ry) < 1e-3
      );
      expect(match, `no counterpart for ${x},${y}`).toBe(true);
    }
  });

  it('keeps the raster address in the grid frame, shifted to zero', () => {
    const cells = buildGrid(square(6, { rotation: 33 }), 100, 100);
    let minRow = Infinity;
    let minCol = Infinity;
    for (let i = 0; i < cells.count; i += 1) {
      minRow = Math.min(minRow, cells.row[i]);
      minCol = Math.min(minCol, cells.col[i]);
      expect(cells.row[i]).toBeGreaterThanOrEqual(0);
      expect(cells.col[i]).toBeGreaterThanOrEqual(0);
      expect(cells.row[i]).toBeLessThan(cells.rasterRows);
      expect(cells.col[i]).toBeLessThan(cells.rasterCols);
    }
    expect(minRow).toBe(0);
    expect(minCol).toBe(0);
  });
});

describe('jitter', () => {
  it('is deterministic for a seed', () => {
    const a = buildGrid(square(10, { jitter: 0.5, seed: 3 }), 100, 100);
    const b = buildGrid(square(10, { jitter: 0.5, seed: 3 }), 100, 100);
    expect(Array.from(a.cx)).toEqual(Array.from(b.cx));
    expect(Array.from(a.cy)).toEqual(Array.from(b.cy));
  });

  it('changes with the seed', () => {
    const a = buildGrid(square(10, { jitter: 0.5, seed: 3 }), 100, 100);
    const b = buildGrid(square(10, { jitter: 0.5, seed: 4 }), 100, 100);
    expect(Array.from(a.cx)).not.toEqual(Array.from(b.cx));
  });

  it('stays inside half a cell', () => {
    // No drops, so cell i means the same cell in both grids.
    const plain = buildGrid(square(10, { outside: 'transparent' }), 100, 100);
    const jittered = buildGrid(square(10, { jitter: 1, outside: 'transparent' }), 100, 100);
    const cellW = plain.w[0];
    for (let i = 0; i < Math.min(plain.count, jittered.count); i += 1) {
      // Same generation order, so the same address: compare displacement.
      expect(Math.abs(jittered.cx[i] - plain.cx[i])).toBeLessThanOrEqual(cellW / 2 + 1e-4);
      expect(Math.abs(jittered.cy[i] - plain.cy[i])).toBeLessThanOrEqual(cellW / 2 + 1e-4);
    }
  });

  it('leaves a zero-jitter grid untouched', () => {
    const cells = buildGrid(square(10, { jitter: 0 }), 100, 50);
    expect(cells.cx[0]).toBe(5);
    expect(cells.cy[0]).toBe(5);
  });
});

describe('outside', () => {
  it('keeps cells outside when asked to', () => {
    const drop = buildGrid(square(10), 100, 50);
    const keep = buildGrid(square(10, { outside: 'transparent' }), 100, 50);
    expect(keep.count).toBeGreaterThan(drop.count);
  });

  it('drops nothing on a canvas that is a whole number of cells', () => {
    const cells = buildGrid(square(10), 100, 50);
    // Every kept cell has some part on the canvas.
    for (let i = 0; i < cells.count; i += 1) {
      expect(cells.cx[i] + cells.w[i] / 2).toBeGreaterThan(0);
      expect(cells.cx[i] - cells.w[i] / 2).toBeLessThan(100);
      expect(cells.cy[i] + cells.h[i] / 2).toBeGreaterThan(0);
      expect(cells.cy[i] - cells.h[i] / 2).toBeLessThan(50);
    }
  });
});

describe('unsupported presets', () => {
  it('throws a named error', () => {
    const spec = { preset: 'brick', columns: 10, aspect: 1, shift: 0.5, ...COMMON } as GridSpec;
    expect(() => buildGrid(spec, 100, 100)).toThrow('grid preset brick is not implemented yet');
  });
});

describe('degenerate input', () => {
  it('survives a zero canvas', () => {
    const cells = buildGrid(square(10), 0, 0);
    expect(cells.count).toBe(0);
    expect(cells.rasterToCell.length).toBe(0);
  });

  it('treats a fractional column count as an integer', () => {
    const cells = buildGrid(square(9.6), 96, 96);
    // 9.6 rounds to 10 columns, so cells are 9.6 wide rather than 9.6 columns.
    expect(cells.w[0]).toBeCloseTo(9.6, 4);
    expect(cells.rasterCols).toBe(10);
  });
});
