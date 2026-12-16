/**
 * Link inspection: the summaries, the heat map, and the engine path that
 * produces both (`inspectTypes.ts`, rework-plan.md §6).
 *
 * The unit cases pin the two rules that make a histogram mean anything — drawn
 * cells only, and out-of-range values in the end bins — and the integration case
 * runs a real frame through the engine, so "no re-sampling" is checked against
 * the actual stage caches rather than against a mock.
 */

import { describe, expect, it } from 'vitest';

import type { CellSamples } from '../core/sampling/sample';
import type { CellBuffer } from '../core/grid/types';
import type { Expr, Project } from '../core/document/types';
import { createDefaultProject } from '../core/document/defaults';
import type { FieldColor } from '../core/expr/evaluate';
import { INSTANCE_FIELD, INSTANCE_STRIDE, SHAPE_SQUARE } from '../core/instances/types';
import { INSPECT_BINS, type FieldSummary } from './inspectTypes';
import {
  buildOverlay,
  describeError,
  drawnCellIndices,
  summarizeField,
} from './inspect';
import { Engine } from './pipeline';

// Vitest runs in Node, but the project has no Node type definitions; this declares
// the one global the benchmark gate needs.
declare const process: { env: Record<string, string | undefined> } | undefined;

const benchEnabled = typeof process !== 'undefined' && !!process?.env?.BENCH;

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* -------------------------------------------------------------------------- */

/** A raster of `cols` cells, all with the same size and no rotation. */
function makeCells(cols: number, rows = 1): CellBuffer {
  const count = cols * rows;
  const cells: CellBuffer = {
    count,
    cx: new Float32Array(count),
    cy: new Float32Array(count),
    w: new Float32Array(count).fill(2),
    h: new Float32Array(count).fill(4),
    angle: new Float32Array(count),
    u: new Float32Array(count),
    v: new Float32Array(count),
    row: new Int32Array(count),
    col: new Int32Array(count),
    rasterCols: cols,
    rasterRows: rows,
    rasterToCell: new Int32Array(count),
    footprint: { kind: 'rect' },
  };
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const i = row * cols + col;
      cells.cx[i] = col * 2 + 1;
      cells.cy[i] = row * 4 + 2;
      cells.angle[i] = 0.5;
      cells.row[i] = row;
      cells.col[i] = col;
      cells.rasterToCell[i] = i;
    }
  }
  return cells;
}

/** Samples whose coverage and alpha decide which cells are drawn. */
function makeSamples(coverage: number[], alpha: number[]): CellSamples {
  const count = coverage.length;
  return {
    count,
    r: new Float32Array(count),
    g: new Float32Array(count),
    b: new Float32Array(count),
    a: Float32Array.from(alpha),
    coverage: Float32Array.from(coverage),
  };
}

/** A canvas big enough that the surround covers the cells in the tests. */
function project(width = 200, height = 100): Project {
  const base = createDefaultProject();
  return { ...base, canvas: { ...base.canvas, width, height } };
}

/* -------------------------------------------------------------------------- */
/* Summaries                                                                 */
/* -------------------------------------------------------------------------- */

describe('drawnCellIndices', () => {
  it('keeps the cells the picture draws', () => {
    const samples = makeSamples([1, 0, 1, 1], [1, 1, 1e-6, 0.5]);
    expect(Array.from(drawnCellIndices(samples))).toEqual([0, 3]);
  });
});

describe('summarizeField', () => {
  const samples = makeSamples([1, 1, 0, 1], [1, 1, 1, 1]);
  const drawn = drawnCellIndices(samples);

  it('summarizes only the drawn cells', () => {
    // The third cell is outside the source: its 0.9 must not enter min/max/mean.
    const field = Float32Array.from([0.2, 0.6, 0.9, 1]);
    const summary = summarizeField(field, drawn);
    expect(summary.kind).toBe('number');
    expect(summary.min).toBeCloseTo(0.2, 5);
    expect(summary.max).toBeCloseTo(1, 5);
    expect(summary.mean).toBeCloseTo((0.2 + 0.6 + 1) / 3, 5);
    const total = summary.histogram.reduce((sum, value) => sum + value, 0);
    expect(total).toBe(3);
  });

  it('counts values outside 0–1 in the end bins', () => {
    const summary = summarizeField(Float32Array.from([-2, 3, 0.5]), drawn.subarray(0, 2));
    expect(summary.min).toBe(-2);
    expect(summary.max).toBe(3);
    expect(summary.histogram[0]).toBe(1);
    expect(summary.histogram[INSPECT_BINS - 1]).toBe(1);
  });

  it('reads a colour through its lightness', () => {
    const color: FieldColor = {
      r: Float32Array.from([1, 0, 0]),
      g: Float32Array.from([0, 1, 0]),
      b: Float32Array.from([0, 0, 1]),
    };
    const summary = summarizeField(color, drawn.subarray(0, 2));
    expect(summary.kind).toBe('color');
    // Pure green is the lightest of the three in OKLab, pure red the darkest.
    expect(summary.max).toBeGreaterThan(summary.min);
    expect(summary.mean).toBeGreaterThan(summary.min);
  });

  it('shows an empty picture as zeros, not as a division by zero', () => {
    const summary = summarizeField(Float32Array.from([0.5]), new Int32Array(0));
    expect(summary).toMatchObject({ min: 0, max: 0, mean: 0 });
    expect(summary.histogram.every((value) => value === 0)).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Heat map                                                                  */
/* -------------------------------------------------------------------------- */

describe('buildOverlay', () => {
  const cells = makeCells(3);
  const samples = makeSamples([1, 1, 0], [1, 1, 1]);
  const drawn = drawnCellIndices(samples);
  const field = Float32Array.from([0, 0.5, 0.9]);
  const summary = summarizeField(field, drawn);

  it('writes the canvas surround at index 0, in dark grey', () => {
    const overlay = buildOverlay(project(200, 100), cells, field, drawn, summary);
    expect(overlay.count).toBe(1 + drawn.length);
    expect(overlay.data.length).toBe(overlay.count * INSTANCE_STRIDE);

    const base = 0;
    const read = (field_: number) => overlay.data[base + field_];
    expect(read(INSTANCE_FIELD.x)).toBe(100);
    expect(read(INSTANCE_FIELD.y)).toBe(50);
    expect(read(INSTANCE_FIELD.sx)).toBe(200);
    expect(read(INSTANCE_FIELD.sy)).toBe(100);
    expect(read(INSTANCE_FIELD.r)).toBeCloseTo(0.12, 5);
    expect(read(INSTANCE_FIELD.a)).toBe(1);
    expect(read(INSTANCE_FIELD.p0)).toBe(SHAPE_SQUARE);
  });

  it('draws one square per drawn cell, at the cell’s place and angle', () => {
    const overlay = buildOverlay(project(200, 100), cells, field, drawn, summary);
    // Instance 0 is the surround, so the nth drawn cell lands at instance n + 1.
    const drawnIndex = drawn[1];
    const second = 2 * INSTANCE_STRIDE;
    expect(overlay.data[second + INSTANCE_FIELD.x]).toBeCloseTo(cells.cx[drawnIndex], 6);
    expect(overlay.data[second + INSTANCE_FIELD.y]).toBeCloseTo(cells.cy[drawnIndex], 6);
    expect(overlay.data[second + INSTANCE_FIELD.sx]).toBeCloseTo(cells.w[drawnIndex], 6);
    expect(overlay.data[second + INSTANCE_FIELD.sy]).toBeCloseTo(cells.h[drawnIndex], 6);
    expect(overlay.data[second + INSTANCE_FIELD.rot]).toBeCloseTo(cells.angle[drawnIndex], 6);
    expect(overlay.data[second + INSTANCE_FIELD.p0]).toBe(SHAPE_SQUARE);
    expect(overlay.data[second + INSTANCE_FIELD.a]).toBe(1);
  });

  it('maps the field over its own range, so the preview uses the full grey ramp', () => {
    const overlay = buildOverlay(project(200, 100), cells, field, drawn, summary);
    const grey = (index: number) => overlay.data[index * INSTANCE_STRIDE + INSTANCE_FIELD.r];
    expect(grey(1)).toBeCloseTo(0, 6);
    expect(grey(2)).toBeCloseTo(1, 6);
  });

  it('reads a flat field as black', () => {
    const flat = Float32Array.from([0.4, 0.4, 0.4]);
    const overlay = buildOverlay(project(200, 100), cells, flat, drawn, summarizeField(flat, drawn));
    expect(overlay.data[INSTANCE_STRIDE + INSTANCE_FIELD.r]).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* Plain-language errors (§5.3)                                              */
/* -------------------------------------------------------------------------- */

describe('describeError', () => {
  it('turns the evaluator’s wording into a sentence', () => {
    expect(describeError(new Error('function palette is not available yet'))).toBe(
      'This step is not built yet (palette).',
    );
    expect(describeError(new Error('unknown channel ink'))).toBe(
      'There is no channel called ink any more.',
    );
    expect(describeError(new Error('unknown knob gain'))).toBe(
      'There is no knob called gain any more.',
    );
    expect(describeError(new Error('channel "Ink" refers to itself'))).toBe(
      'The channel Ink uses itself.',
    );
    expect(describeError(new Error('gradient needs at least two stops'))).toBe(
      'A gradient needs at least two stops.',
    );
  });

  it('leaves an unrecognised message alone, rather than hiding it', () => {
    expect(describeError(new Error('something else entirely'))).toBe('something else entirely');
    expect(describeError('a string')).toBe('a string');
  });
});

/* -------------------------------------------------------------------------- */
/* The engine path                                                           */
/* -------------------------------------------------------------------------- */

/** A grey gradient source, 64 × 64, RGBA bytes. */
function greyImage(size = 64): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const value = Math.round((255 * x) / Math.max(1, size - 1));
      const i = (y * size + x) * 4;
      rgba[i] = value;
      rgba[i + 1] = value;
      rgba[i + 2] = value;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

/** A project that draws `columns` square cells with a link of `expr` on size. */
function linked(cols: number, expr: Expr, knobs: Project['knobs'] = []): Project {
  const base = createDefaultProject();
  const gridLayer = base.grids[0];
  const grid = gridLayer.grid.preset === 'square' ? { ...gridLayer.grid, columns: cols } : gridLayer.grid;
  return {
    ...base,
    knobs,
    grids: [
      {
        ...gridLayer,
        grid,
        contents: [{ ...gridLayer.contents[0], props: { size: { kind: 'link', expr } } }],
      },
    ],
  };
}

async function runEngine(target: Project): Promise<{ engine: Engine; cellCount: number }> {
  const engine = new Engine();
  engine.setImage({ assetId: 'test', width: 64, height: 64, rgba: greyImage() });
  const frame = await engine.update(target);
  expect(frame).not.toBeNull();
  return { engine, cellCount: frame?.cellCount ?? 0 };
}

const num = (value: number): Expr => ({ op: 'num', value });

describe('Engine.inspect', () => {
  it('answers "No image yet" before any frame exists', () => {
    const engine = new Engine();
    const answer = engine.inspect({
      requestId: 1,
      layerIndex: 0,
      exprs: [num(0.5)],
      heatmapIndex: 0,
    });
    expect(answer.result.errors).toEqual(['No image yet']);
    expect(answer.result.summaries).toEqual([null]);
    expect(answer.overlay).toBeNull();
  });

  it('summarises the prefixes of a link without re-sampling', async () => {
    const { engine, cellCount } = await runEngine(linked(16, { op: 'channel', id: 'brightness' }));
    const before = { ...engine.timings };

    const prefixes: Expr[] = [
      { op: 'channel', id: 'brightness' },
      {
        op: 'call',
        fn: 'dither',
        args: [{ op: 'channel', id: 'brightness' }],
        params: { algorithm: 'atkinson', levels: 4 },
      },
      { op: 'channel', id: 'darkness' },
    ];
    const answer = engine.inspect({ requestId: 7, layerIndex: 0, exprs: prefixes, heatmapIndex: 1 });

    expect(answer.result.requestId).toBe(7);
    expect(answer.result.errors).toEqual([null, null, null]);
    const first = answer.result.summaries[0] as FieldSummary;
    expect(first.kind).toBe('number');
    expect(first.min).toBeGreaterThanOrEqual(0);
    expect(first.max).toBeLessThanOrEqual(1);
    const drawn = first.histogram.reduce((sum, value) => sum + value, 0);
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThanOrEqual(cellCount);

    // A dithered field sits on its level set, so it has fewer distinct values
    // than the raw channel and its range is narrower.
    const dithered = answer.result.summaries[1] as FieldSummary;
    expect(dithered.kind).toBe('number');
    expect(dithered.max).toBeLessThanOrEqual(1);

    // No stage ran: an inspection costs the evaluation, nothing else.
    expect(engine.timings).toEqual(before);

    // The overlay has the surround plus every drawn cell.
    expect(answer.overlay).not.toBeNull();
    expect(answer.overlay?.count).toBe(1 + drawn);
  });

  it('reports a failing expression as a sentence, and the rest still answer', async () => {
    const { engine } = await runEngine(linked(8, { op: 'channel', id: 'brightness' }));
    const answer = engine.inspect({
      requestId: 2,
      layerIndex: 0,
      exprs: [{ op: 'call', fn: 'hueOf', args: [{ op: 'channel', id: 'color' }] }, num(0.25)],
      heatmapIndex: 0,
    });
    expect(answer.result.errors[0]).toBe('This step is not built yet (hueOf).');
    expect(answer.result.summaries[0]).toBeNull();
    expect(answer.result.errors[1]).toBeNull();
    expect(answer.result.summaries[1]?.min).toBeCloseTo(0.25, 6);
    // The heat-map expression failed, so there is no overlay to draw.
    expect(answer.overlay).toBeNull();
  });

  it('refuses another layer rather than answering with the wrong cells', async () => {
    const { engine } = await runEngine(linked(8, num(1)));
    const answer = engine.inspect({ requestId: 3, layerIndex: 1, exprs: [num(1)], heatmapIndex: null });
    expect(answer.result.errors).toEqual(['Layer 2 is not drawn yet.']);
    expect(answer.overlay).toBeNull();
  });

  it('reads a knob a link names in a parameter', async () => {
    const { engine } = await runEngine(
      linked(
        8,
        {
          op: 'call',
          fn: 'contrast',
          args: [{ op: 'channel', id: 'brightness' }],
          params: { amount: { op: 'knob', id: 'punch' } },
        },
        [{ id: 'punch', name: 'Punch', value: 1, min: 0, max: 1 }],
      ),
    );
    const flat = engine.inspect({
      requestId: 4,
      layerIndex: 0,
      exprs: [{ op: 'call', fn: 'contrast', args: [{ op: 'channel', id: 'brightness' }], params: { amount: { op: 'knob', id: 'punch' } } }],
      heatmapIndex: null,
    });
    expect(flat.result.errors).toEqual([null]);
    expect(flat.result.summaries[0]?.mean).toBeGreaterThan(0.4);
  });
});

/* -------------------------------------------------------------------------- */
/* Benchmark (§6: "Hovering a card previews its output on the canvas")        */
/* -------------------------------------------------------------------------- */

describe.skipIf(!benchEnabled)('inspection budget at 100k cells', () => {
  it('answers six expressions well inside a frame', async () => {
    const cols = 400;
    const project100k: Project = linked(cols, { op: 'channel', id: 'brightness' });
    const pixels = bigImage(512, 320);
    const engine = new Engine();
    engine.setImage({ assetId: 'bench', width: 512, height: 320, rgba: pixels });
    const started = performance.now();
    const frame = await engine.update(project100k);
    const frameMs = performance.now() - started;
    expect(frame?.cellCount).toBeGreaterThan(100000 - cols);

    // A realistic chain: brightness, inverted, times a knob, curve, contrast,
    // then the output range. Six expressions, no spatial step.
    const source: Expr = { op: 'channel', id: 'brightness' };
    const inverted: Expr = { op: 'call', fn: 'invert', args: [source] };
    const scaled: Expr = { op: 'binary', operator: '*', a: inverted, b: { op: 'knob', id: 'gain' } };
    const curved: Expr = { op: 'call', fn: 'curve', args: [scaled], params: { points: [[0, 0], [0.5, 0.6], [1, 1]] } };
    const contrasted: Expr = { op: 'call', fn: 'contrast', args: [curved], params: { amount: 0.4 } };
    const mapped: Expr = { op: 'call', fn: 'map', args: [contrasted, num(0), num(1), num(0), num(1.42)] };
    const exprs = [source, inverted, scaled, curved, contrasted, mapped];

    const target: Project = {
      ...project100k,
      knobs: [{ id: 'gain', name: 'Gain', value: 0.8, min: 0, max: 1 }],
    };
    const warm = new Engine();
    warm.setImage({ assetId: 'bench', width: 512, height: 320, rgba: pixels });
    await warm.update(target);

    const runs = 20;
    const start = performance.now();
    for (let i = 0; i < runs; i += 1) {
      warm.inspect({ requestId: i, layerIndex: 0, exprs, heatmapIndex: 1 });
    }
    const perInspect = (performance.now() - start) / runs;

    // eslint-disable-next-line no-console
    console.log(
      `inspect, 6 expressions, 100k cells: ${perInspect.toFixed(2)} ms ` +
        `(frame was ${frameMs.toFixed(0)} ms)`,
    );
    expect(perInspect).toBeLessThan(30);
  });
});

/** A larger gradient source: `w × h`, RGBA bytes. */
function bigImage(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const value = Math.round((255 * x) / Math.max(1, w - 1));
      const i = (y * w + x) * 4;
      rgba[i] = value;
      rgba[i + 1] = value;
      rgba[i + 2] = (value * 3) % 255;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}
