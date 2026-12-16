import { describe, expect, it } from 'vitest';

import type { ChannelStore, ColorField } from '../channels/compute';
import type { Color, DerivedChannel, Expr, FunctionId } from '../document/types';
import type { CellBuffer } from '../grid/types';
import {
  asColors,
  asNumbers,
  brightnessOf,
  createEvalCache,
  dependencies,
  evaluate,
  exprKey,
  grayscaleOf,
  type FieldColor,
  type EvalContext,
} from './evaluate';

// Vitest runs in Node, but the project has no Node type definitions; this declares
// the one global the benchmark gate needs.
declare const process: { env: Record<string, string | undefined> } | undefined;

const benchEnabled = typeof process !== 'undefined' && !!process?.env?.BENCH;

const BLACK: Color = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: Color = { r: 1, g: 1, b: 1, a: 1 };

/** Float32 rounding, so a test can compare a typed array to plain numbers. */
const floats = (values: number[]): number[] => values.map((v) => Math.fround(v));

const num = (value: number): Expr => ({ op: 'num', value });
const channel = (id: 'brightness' | 'darkness' | 'color' | 'red'): Expr => ({ op: 'channel', id });

function fakeChannels(entries: Record<string, Float32Array | ColorField>): {
  channels: ChannelStore;
  gets: string[];
} {
  const gets: string[] = [];
  const store = {
    get(id: string) {
      gets.push(id);
      const value = entries[id];
      if (!value) throw new Error(`no channel ${id}`);
      return value;
    },
  };
  return { channels: store as unknown as ChannelStore, gets };
}

/**
 * A `CellBuffer` from a raster, for the hand-made grids: `count` cells in one
 * row unless `rows` says otherwise. The spatial steps read `row` / `col` /
 * `rasterCols` / `rasterRows`.
 */
function makeCells(cols: number, rows = 1): CellBuffer {
  const count = cols * rows;
  const cells: CellBuffer = {
    count,
    cx: new Float32Array(count),
    cy: new Float32Array(count),
    w: new Float32Array(count).fill(1),
    h: new Float32Array(count).fill(1),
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
      cells.row[i] = row;
      cells.col[i] = col;
      cells.rasterToCell[i] = i;
      cells.u[i] = cols > 1 ? col / (cols - 1) : 0;
      cells.v[i] = rows > 1 ? row / (rows - 1) : 0;
    }
  }
  return cells;
}

function context(
  entries: Record<string, Float32Array | ColorField>,
  count = 3,
  knobs: Record<string, number> = {},
  derived: DerivedChannel[] = [],
  cells: CellBuffer = makeCells(count),
): { ctx: EvalContext; gets: string[] } {
  const { channels, gets } = fakeChannels(entries);
  return { ctx: { channels, count, knobs, cells, derived }, gets };
}

const brightness = () => Float32Array.from([0, 0.25, 0.75]);
const red = () => Float32Array.from([0.2, 0.5, 0.9]);

function colorField(): ColorField {
  return {
    r: Float32Array.from([1, 0, 0]),
    g: Float32Array.from([0, 1, 0]),
    b: Float32Array.from([0, 0, 1]),
  };
}

describe('evaluate', () => {
  it('broadcasts numbers and constants', () => {
    const { ctx } = context({});
    const field = evaluate(num(0.5), ctx) as Float32Array;
    expect(Array.from(field)).toEqual(floats([0.5, 0.5, 0.5]));
  });

  it('broadcasts a colour constant', () => {
    const { ctx } = context({});
    const field = evaluate({ op: 'color', value: WHITE }, ctx) as FieldColor;
    expect(Array.from(field.r)).toEqual([1, 1, 1]);
    expect(Array.from(field.g)).toEqual([1, 1, 1]);
    expect(Array.from(field.b)).toEqual([1, 1, 1]);
  });

  it('reads a channel straight from the store', () => {
    const { ctx, gets } = context({ brightness: brightness() });
    const field = evaluate(channel('brightness'), ctx) as Float32Array;
    expect(Array.from(field)).toEqual([0, 0.25, 0.75]);
    expect(gets).toEqual(['brightness']);
  });

  it('reads a knob, and treats a missing one as 0', () => {
    const { ctx } = context({}, 3, { amount: 0.4 });
    expect(Array.from(evaluate({ op: 'knob', id: 'amount' }, ctx) as Float32Array)).toEqual(
      floats([0.4, 0.4, 0.4]),
    );
    expect(Array.from(evaluate({ op: 'knob', id: 'nope' }, ctx) as Float32Array)).toEqual([0, 0, 0]);
  });

  it('does arithmetic and comparisons', () => {
    const { ctx } = context({ brightness: brightness() });
    const sum = evaluate(
      { op: 'binary', operator: '+', a: channel('brightness'), b: num(0.5) },
      ctx,
    ) as Float32Array;
    expect(Array.from(sum)).toEqual(floats([0.5, 0.75, 1.25]));

    const divide = evaluate(
      { op: 'binary', operator: '/', a: channel('brightness'), b: num(0) },
      ctx,
    ) as Float32Array;
    // A zero divisor reads as 0, never as Infinity.
    expect(Array.from(divide)).toEqual([0, 0, 0]);

    const less = evaluate(
      { op: 'binary', operator: '<', a: channel('brightness'), b: num(0.5) },
      ctx,
    ) as Float32Array;
    expect(Array.from(less)).toEqual([1, 1, 0]);
  });

  it('combines with and / or as thresholds', () => {
    const { ctx } = context({ brightness: brightness() });
    const and = evaluate(
      {
        op: 'binary',
        operator: 'and',
        a: { op: 'binary', operator: '>', a: channel('brightness'), b: num(0.1) },
        b: { op: 'binary', operator: '<', a: channel('brightness'), b: num(0.9) },
      },
      ctx,
    ) as Float32Array;
    expect(Array.from(and)).toEqual([0, 1, 1]);
  });

  it('maps a range with clamping at both ends', () => {
    const { ctx } = context({ brightness: brightness() });
    const field = evaluate(
      {
        op: 'call',
        fn: 'map',
        args: [channel('brightness'), num(0.25), num(0.75), num(0), num(1.2)],
      },
      ctx,
    ) as Float32Array;
    // 0 clamps to the low end, 0.25 → 0, 0.75 → 1.2.
    expect(Array.from(field)).toEqual(floats([0, 0, 1.2]));
  });

  it('supports invert, clamp, mix, min, max, avg, abs and pow', () => {
    const { ctx } = context({ brightness: brightness() });
    const invert = evaluate({ op: 'call', fn: 'invert', args: [channel('brightness')] }, ctx);
    expect(Array.from(invert as Float32Array)).toEqual([1, 0.75, 0.25]);

    const clamp = evaluate(
      { op: 'call', fn: 'clamp', args: [channel('brightness'), num(0.3), num(0.7)] },
      ctx,
    );
    expect(Array.from(clamp as Float32Array)).toEqual(floats([0.3, 0.3, 0.7]));

    const mix = evaluate(
      { op: 'call', fn: 'mix', args: [num(0), num(1), channel('brightness')] },
      ctx,
    );
    expect(Array.from(mix as Float32Array)).toEqual(floats([0, 0.25, 0.75]));

    const min = evaluate(
      { op: 'call', fn: 'min', args: [channel('brightness'), num(0.4)] },
      ctx,
    );
    expect(Array.from(min as Float32Array)).toEqual(floats([0, 0.25, 0.4]));

    const max = evaluate(
      { op: 'call', fn: 'max', args: [channel('brightness'), num(0.4)] },
      ctx,
    );
    expect(Array.from(max as Float32Array)).toEqual(floats([0.4, 0.4, 0.75]));

    const avg = evaluate(
      { op: 'call', fn: 'avg', args: [num(0), num(0.5), channel('brightness')] },
      ctx,
    );
    // avg(0, 0.5, brightness) = (0.5 + brightness) / 3
    expect(Array.from(avg as Float32Array)).toEqual(floats([1 / 6, 0.25, (0.5 + 0.75) / 3]));

    const abs = evaluate(
      { op: 'call', fn: 'abs', args: [{ op: 'binary', operator: '-', a: num(0.2), b: num(0.5) }] },
      ctx,
    );
    expect(Array.from(abs as Float32Array)).toEqual(floats([0.3, 0.3, 0.3]));

    const pow = evaluate({ op: 'call', fn: 'pow', args: [num(0.5), num(2)] }, ctx);
    expect(Array.from(pow as Float32Array)).toEqual(floats([0.25, 0.25, 0.25]));
  });

  it('picks a branch with if', () => {
    const { ctx } = context({ brightness: brightness() });
    const field = evaluate(
      {
        op: 'if',
        cond: { op: 'binary', operator: '>', a: channel('brightness'), b: num(0.5) },
        then: num(1),
        else: num(0),
      },
      ctx,
    );
    expect(Array.from(field as Float32Array)).toEqual([0, 0, 1]);
  });

  it('interpolates a gradient, with any number of sorted stops', () => {
    const { ctx } = context({ brightness: brightness() });
    const two = evaluate(
      {
        op: 'call',
        fn: 'gradient',
        args: [channel('brightness')],
        params: { stops: [{ pos: 0, color: BLACK }, { pos: 1, color: WHITE }] },
      },
      ctx,
    ) as FieldColor;
    expect(Array.from(two.r)).toEqual(floats([0, 0.25, 0.75]));

    const three = evaluate(
      {
        op: 'call',
        fn: 'gradient',
        args: [channel('brightness')],
        params: {
          stops: [
            { pos: 1, color: WHITE },
            { pos: 0, color: BLACK },
            { pos: 0.5, color: { r: 1, g: 0, b: 0, a: 1 } },
          ],
        },
      },
      ctx,
    ) as FieldColor;
    // Sorted before use: 0 black, 0.5 red, 1 white.
    expect(two.r.length).toBe(3);
    expect(Array.from(three.g)).toEqual(floats([0, 0, 0.5]));
    expect(Array.from(three.r)).toEqual(floats([0, 0.5, 1]));
  });

  it('evaluates a multi-stop gradient at, between and beyond its stops', () => {
    const values = [0, 0.125, 0.25, 0.5, 0.75, 1];
    const { ctx } = context({ brightness: Float32Array.from(values) }, values.length);
    const green: Color = { r: 0, g: 1, b: 0, a: 1 };
    const red: Color = { r: 1, g: 0, b: 0, a: 1 };
    const stops = [
      { pos: 0, color: BLACK },
      { pos: 0.25, color: green },
      { pos: 0.5, color: red },
      { pos: 1, color: WHITE },
    ];
    const sorted = evaluate({ op: 'call', fn: 'gradient', args: [channel('brightness')], params: { stops } }, ctx) as FieldColor;
    expect(Array.from(sorted.r)).toEqual(floats([0, 0, 0, 1, 1, 1]));
    expect(Array.from(sorted.g)).toEqual(floats([0, 0.5, 1, 0, 0.5, 1]));
    expect(Array.from(sorted.b)).toEqual(floats([0, 0, 0, 0, 0.5, 1]));

    // The same stops in reverse order give the same field.
    const reversed = evaluate(
      { op: 'call', fn: 'gradient', args: [channel('brightness')], params: { stops: [...stops].reverse() } },
      ctx,
    ) as FieldColor;
    expect(Array.from(reversed.g)).toEqual(Array.from(sorted.g));
    expect(Array.from(reversed.r)).toEqual(Array.from(sorted.r));
  });

  it('evaluates a gradient with the maximum of 16 stops as the identity on grey', () => {
    const values = [0, 0.5, 1];
    const { ctx } = context({ brightness: Float32Array.from(values) }, values.length);
    const stops = Array.from({ length: 16 }, (_, i) => {
      const grey = i / 15;
      return { pos: grey, color: { r: grey, g: grey, b: grey, a: 1 } };
    });
    const field = evaluate({ op: 'call', fn: 'gradient', args: [channel('brightness')], params: { stops } }, ctx) as FieldColor;
    values.forEach((value, i) => {
      expect(field.r[i]).toBeCloseTo(value, 5);
      expect(field.g[i]).toBeCloseTo(value, 5);
      expect(field.b[i]).toBeCloseTo(value, 5);
    });
  });

  it('picks one colour per band of a palette, with no blending', () => {
    const red: Color = { r: 1, g: 0, b: 0, a: 1 };
    const green: Color = { r: 0, g: 1, b: 0, a: 1 };
    const blue: Color = { r: 0, g: 0, b: 1, a: 1 };
    const values = [0, 0.2, 0.5, 0.67, 1];
    const { ctx } = context({ brightness: Float32Array.from(values) }, values.length);
    const field = evaluate(
      { op: 'call', fn: 'palette', args: [channel('brightness')], params: { colors: [red, green, blue] } },
      ctx,
    ) as FieldColor;
    // Three bands: [0, 1/3) red, [1/3, 2/3) green, [2/3, 1] blue.
    expect(Array.from(field.r)).toEqual([1, 1, 0, 0, 0]);
    expect(Array.from(field.g)).toEqual([0, 0, 1, 0, 0]);
    expect(Array.from(field.b)).toEqual([0, 0, 0, 1, 1]);
  });

  it('steps exactly on the band edges, and first and last colours at 0 and 1', () => {
    const colors: Color[] = [
      { r: 0.1, g: 0.1, b: 0.1, a: 1 },
      { r: 0.4, g: 0.4, b: 0.4, a: 1 },
      { r: 0.7, g: 0.7, b: 0.7, a: 1 },
      { r: 1, g: 1, b: 1, a: 1 },
    ];
    const values = [0, 0.25, 0.5, 0.75, 1];
    const { ctx } = context({ brightness: Float32Array.from(values) }, values.length);
    const field = evaluate(
      { op: 'call', fn: 'palette', args: [channel('brightness')], params: { colors } },
      ctx,
    ) as FieldColor;
    // 0.25 starts band 1, 0.5 band 2, 0.75 band 3; 1 stays on the last colour.
    expect(Array.from(field.r)).toEqual(floats([0.1, 0.4, 0.7, 1, 1]));
  });

  it('clamps palette inputs outside 0–1, and gives the first and last colours at the ends', () => {
    const { ctx } = context({ brightness: Float32Array.from([-1, 0, 1, 2]) }, 4);
    const field = evaluate(
      { op: 'call', fn: 'palette', args: [channel('brightness')], params: { colors: [BLACK, WHITE] } },
      ctx,
    ) as FieldColor;
    expect(Array.from(field.r)).toEqual([0, 0, 1, 1]);
  });

  it('refuses a palette with fewer than two colours', () => {
    const { ctx } = context({ brightness: brightness() });
    expect(() =>
      evaluate({ op: 'call', fn: 'palette', args: [channel('brightness')], params: { colors: [WHITE] } }, ctx),
    ).toThrow('palette needs at least two colours');
  });

  it('converts a colour to a number with its lightness (§4.7)', () => {
    const { ctx } = context({});
    const field = evaluate(
      { op: 'call', fn: 'brightnessOf', args: [{ op: 'color', value: WHITE }] },
      ctx,
    ) as Float32Array;
    expect(field[0]).toBeCloseTo(1, 5);

    const black = evaluate(
      { op: 'call', fn: 'brightnessOf', args: [{ op: 'color', value: BLACK }] },
      ctx,
    ) as Float32Array;
    expect(black[0]).toBeCloseTo(0, 5);

    // A colour used where a number is needed converts on its own.
    const automatic = evaluate(
      {
        op: 'call',
        fn: 'map',
        args: [{ op: 'color', value: WHITE }, num(0), num(1), num(0), num(2)],
      },
      ctx,
    ) as Float32Array;
    expect(automatic[0]).toBeCloseTo(2, 5);
  });

  it('builds a colour from three numbers with rgb', () => {
    const { ctx } = context({ red: red() });
    const field = evaluate(
      { op: 'call', fn: 'rgb', args: [channel('red'), num(0.5), num(0)] },
      ctx,
    ) as FieldColor;
    expect(Array.from(field.r)).toEqual([0.2, 0.5, 0.9].map((v) => Math.fround(v)));
    expect(Array.from(field.g)).toEqual(floats([0.5, 0.5, 0.5]));
    expect(Array.from(field.b)).toEqual([0, 0, 0]);
  });

  it('passes a disabled step through', () => {
    const { ctx } = context({ brightness: brightness() });
    const field = evaluate(
      {
        op: 'call',
        fn: 'map',
        args: [channel('brightness'), num(0), num(1), num(0), num(10)],
        disabled: true,
      },
      ctx,
    ) as Float32Array;
    expect(Array.from(field)).toEqual([0, 0.25, 0.75]);
  });

  it('names what it cannot do yet', () => {
    const { ctx } = context({ brightness: brightness() });
    expect(() => evaluate({ op: 'call', fn: 'hueOf', args: [channel('color')] }, ctx)).toThrow(
      'function hueOf is not available yet',
    );
  });

  it('memoizes a repeated sub-expression within one cache', () => {
    const shared = { cache: createEvalCache() };
    const first = context({ brightness: brightness() });
    const expr: Expr = {
      op: 'binary',
      operator: '*',
      a: { op: 'call', fn: 'invert', args: [channel('brightness')] },
      b: { op: 'call', fn: 'invert', args: [channel('brightness')] },
    };
    const ctxA: EvalContext = { ...first.ctx, cache: shared.cache };
    evaluate(expr, ctxA);
    // One read for both branches: the cache answered the second one.
    expect(first.gets).toEqual(['brightness']);

    const second = context({ brightness: brightness() });
    evaluate(expr, { ...second.ctx, cache: shared.cache });
    // A second property with the same tree on a fresh store: still no reads.
    expect(second.gets).toEqual([]);

    const unshared = context({ brightness: brightness() });
    evaluate(expr, unshared.ctx);
    const sharedGets = context({ brightness: brightness() });
    evaluate(expr, sharedGets.ctx);
    expect(sharedGets.gets.length).toBe(1);
  });

  it('hashes structurally, so key order does not matter', () => {
    const a: Expr = { op: 'num', value: 1 };
    const b: Expr = { value: 1, op: 'num' } as Expr;
    expect(exprKey(a)).toBe(exprKey(b));
    expect(exprKey(a)).not.toBe(exprKey({ op: 'num', value: 2 }));
  });

  it('adapts between numbers and colours for callers', () => {
    const field: ColorField = colorField();
    const numbers = brightnessOf(field);
    expect(numbers.length).toBe(3);
    // Pure red is darker than pure green in OKLab.
    expect(numbers[1]).toBeGreaterThan(numbers[0]);

    const grays = grayscaleOf(Float32Array.from([0, 0.5]));
    expect(Array.from(grays.r)).toEqual([0, 0.5]);
    expect(Array.from(asColors(grays).g)).toEqual([0, 0.5]);
    expect(asNumbers(field)).toBeInstanceOf(Float32Array);
  });
});

/* -------------------------------------------------------------------------- */
/* Spatial steps (§5.1, §5.2: barriers)                                       */
/* -------------------------------------------------------------------------- */

const call = (fn: FunctionId, args: Expr[], params?: Record<string, unknown>): Expr => ({
  op: 'call',
  fn,
  args,
  params,
});

/** A value is on the level set `{0, 1/(n−1), …, 1}`. */
function onLevelSet(value: number, levels: number): boolean {
  if (!Number.isFinite(value) || value < 0 || value > 1) return false;
  const scaled = value * (levels - 1);
  return Math.abs(scaled - Math.round(scaled)) < 1e-5;
}

describe('spatial steps', () => {
  it('posterizes into n levels with steps', () => {
    const { ctx } = context({ brightness: brightness() });
    const four = evaluate(call('steps', [channel('brightness')], { n: 4 }), ctx) as Float32Array;
    // 0 → 0, 0.25 → 1/3, 0.75 → 2/3.
    expect(Array.from(four)).toEqual(floats([0, 1 / 3, 2 / 3]));

    const two = evaluate(call('steps', [channel('brightness')], { n: 2 }), ctx) as Float32Array;
    expect(Array.from(two)).toEqual([0, 0, 1]);
  });

  it('dithers onto the level set on a small grid', () => {
    const cells = makeCells(4, 3);
    const values = new Float32Array(12);
    for (let i = 0; i < values.length; i += 1) values[i] = i / 11;
    const { ctx } = context({ brightness: values }, 12, {}, [], cells);

    for (const algorithm of ['none', 'floyd-steinberg', 'atkinson', 'bayer-4x4'] as const) {
      const field = evaluate(
        call('dither', [channel('brightness')], { algorithm, levels: 4 }),
        ctx,
      ) as Float32Array;
      expect(field.length).toBe(12);
      for (const value of field) expect(onLevelSet(value, 4)).toBe(true);
    }

    // The threshold algorithm is a plain quantization: the level set says which.
    const threshold = evaluate(
      call('dither', [channel('brightness')], { algorithm: 'none', levels: 2 }),
      ctx,
    ) as Float32Array;
    for (let i = 0; i < threshold.length; i += 1) {
      expect(threshold[i]).toBe(values[i] >= 0.5 ? 1 : 0);
    }
  });

  it('averages the neighbouring cells with smooth', () => {
    const row = makeCells(3, 1);
    const values = Float32Array.from([0, 0, 1]);
    const { ctx } = context({ brightness: values }, 3, {}, [], row);

    const field = evaluate(call('smooth', [channel('brightness')], { radius: 1 }), ctx) as Float32Array;
    // Cell 0 sees {0, 0}, cell 1 sees {0, 0, 1}, cell 2 sees {0, 1}.
    expect(field[0]).toBeCloseTo(0, 6);
    expect(field[1]).toBeCloseTo(1 / 3, 6);
    expect(field[2]).toBeCloseTo(0.5, 6);

    // Radius 0 is the identity.
    const identity = evaluate(call('smooth', [channel('brightness')], { radius: 0 }), ctx) as Float32Array;
    expect(Array.from(identity)).toEqual([0, 0, 1]);
  });

  it('falls back to sensible defaults for missing or invalid params', () => {
    const { ctx } = context({ brightness: brightness() });

    // steps: n defaults to 4.
    const stepsDefault = evaluate(call('steps', [channel('brightness')]), ctx) as Float32Array;
    const stepsFour = evaluate(call('steps', [channel('brightness')], { n: 4 }), ctx) as Float32Array;
    expect(Array.from(stepsDefault)).toEqual(Array.from(stepsFour));
    const stepsJunk = evaluate(call('steps', [channel('brightness')], { n: 'four' }), ctx) as Float32Array;
    expect(Array.from(stepsJunk)).toEqual(Array.from(stepsFour));

    // dither: floyd-steinberg at 4 levels.
    const ditherDefault = evaluate(call('dither', [channel('brightness')]), ctx) as Float32Array;
    const ditherSet = evaluate(
      call('dither', [channel('brightness')], { algorithm: 'floyd-steinberg', levels: 4 }),
      ctx,
    ) as Float32Array;
    expect(Array.from(ditherDefault)).toEqual(Array.from(ditherSet));
    const ditherJunk = evaluate(
      call('dither', [channel('brightness')], { algorithm: 'not-an-algorithm', levels: Number.NaN }),
      ctx,
    ) as Float32Array;
    expect(Array.from(ditherJunk)).toEqual(Array.from(ditherSet));

    // smooth: radius 1.
    const smoothDefault = evaluate(call('smooth', [channel('brightness')]), ctx) as Float32Array;
    const smoothOne = evaluate(call('smooth', [channel('brightness')], { radius: 1 }), ctx) as Float32Array;
    expect(Array.from(smoothDefault)).toEqual(Array.from(smoothOne));

    // A colour input is converted through its brightness, not rejected (§4.7).
    const fromColor = evaluate(
      call('steps', [{ op: 'color', value: WHITE }], { n: 2 }),
      ctx,
    ) as Float32Array;
    expect(Math.round(fromColor[0])).toBe(1);
  });

  it('reads a field whether the step comes before or after another', () => {
    // A spatial node inside a pointwise one: the barrier works at any depth.
    const { ctx } = context({ brightness: brightness() });
    const field = evaluate(
      call('invert', [call('steps', [channel('brightness')], { n: 2 })]),
      ctx,
    ) as Float32Array;
    expect(Array.from(field)).toEqual([1, 1, 0]);
  });
});

/* -------------------------------------------------------------------------- */
/* Derived channels (§4.5)                                                   */
/* -------------------------------------------------------------------------- */

const derivedChannel = (id: string, name: string, expr: Expr): DerivedChannel => ({ id, name, expr });

describe('derived channels', () => {
  it('evaluates a chain a → b → brightness', () => {
    const derived = [
      derivedChannel('a', 'Half light', {
        op: 'binary',
        operator: '*',
        a: channel('brightness'),
        b: num(0.5),
      }),
      derivedChannel('b', 'Lifted half light', {
        op: 'binary',
        operator: '+',
        a: { op: 'derived', id: 'a' },
        b: num(0.25),
      }),
    ];
    const { ctx } = context({ brightness: brightness() }, 3, {}, derived);
    const field = evaluate({ op: 'derived', id: 'b' }, ctx) as Float32Array;
    expect(Array.from(field)).toEqual(floats([0.25, 0.375, 0.625]));
  });

  it('reports a channel that refers to itself', () => {
    const direct = [derivedChannel('c', 'Loop', { op: 'derived', id: 'c' })];
    const { ctx } = context({ brightness: brightness() }, 3, {}, direct);
    expect(() => evaluate({ op: 'derived', id: 'c' }, ctx)).toThrow('channel "Loop" refers to itself');

    // A longer cycle reports the channel that was re-entered.
    const cycle = [
      derivedChannel('a', 'A', { op: 'derived', id: 'b' }),
      derivedChannel('b', 'B', { op: 'derived', id: 'a' }),
    ];
    const second = context({ brightness: brightness() }, 3, {}, cycle);
    expect(() => evaluate({ op: 'derived', id: 'a' }, second.ctx)).toThrow(
      'channel "A" refers to itself',
    );
  });

  it('reports an unknown channel id', () => {
    const { ctx } = context({ brightness: brightness() });
    expect(() => evaluate({ op: 'derived', id: 'nope' }, ctx)).toThrow('unknown channel nope');
  });

  it('memoizes a shared channel, so the store is read once', () => {
    const derived = [derivedChannel('shared', 'Shared', channel('brightness'))];
    const expr: Expr = {
      op: 'binary',
      operator: '*',
      a: { op: 'derived', id: 'shared' },
      b: { op: 'derived', id: 'shared' },
    };
    const first = context({ brightness: brightness() }, 3, {}, derived);
    const cache = createEvalCache();
    evaluate(expr, { ...first.ctx, cache });
    expect(first.gets).toEqual(['brightness']);

    // A second property on the same frame reads nothing at all.
    const second = context({ brightness: brightness() }, 3, {}, derived);
    evaluate(expr, { ...second.ctx, cache });
    expect(second.gets).toEqual([]);

    // A different body for the same id is a different cache entry: the hash is
    // part of the key, so an edit can never serve the old value.
    const edited = [derivedChannel('shared', 'Shared', { op: 'call', fn: 'invert', args: [channel('brightness')] })];
    const third = context({ brightness: brightness() }, 3, {}, edited);
    const inverted = evaluate({ op: 'derived', id: 'shared' }, { ...third.ctx, cache }) as Float32Array;
    expect(Array.from(inverted)).toEqual([1, 0.75, 0.25]);
  });
});

/* -------------------------------------------------------------------------- */
/* Level-set steps and knobs (§5.1, §5.2, §6 "Knobs")                        */
/* -------------------------------------------------------------------------- */

/** A field read through the `red` channel, so the tests read left to right. */
const rChannel: Expr = { op: 'channel', id: 'red' };

function evaluated(expr: Expr, values: number[], knobs: Record<string, number> = {}): number[] {
  const { ctx } = context({ red: Float32Array.from(values) }, values.length, knobs);
  return Array.from(evaluate(expr, ctx) as Float32Array);
}

describe('curve', () => {
  it('runs the monotone spline through a LUT', () => {
    // A straight line from (0,0) to (1,0.5): halves every value.
    const field = evaluated(call('curve', [rChannel], { points: [[0, 0], [1, 0.5]] }), [0, 0.5, 1]);
    expect(field[0]).toBeCloseTo(0, 4);
    expect(field[1]).toBeCloseTo(0.25, 3);
    expect(field[2]).toBeCloseTo(0.5, 3);
  });

  it('is the identity without two points, and clamps outside 0–1', () => {
    expect(evaluated(call('curve', [rChannel], { points: [] }), [0.1, 0.6])).toEqual(
      floats([0.1, 0.6]),
    );
    // A value past 1 reads the end of the curve, not a wrap-around.
    const lifted = evaluated(call('curve', [rChannel], { points: [[0, 0.2], [1, 0.4]] }), [-1, 2]);
    expect(lifted[0]).toBeCloseTo(0.2, 3);
    expect(lifted[1]).toBeCloseTo(0.4, 3);
  });
});

describe('contrast', () => {
  it('is the identity at 0', () => {
    expect(evaluated(call('contrast', [rChannel], { amount: 0 }), [0.1, 0.5, 0.9])).toEqual(
      floats([0.1, 0.5, 0.9]),
    );
  });

  it('steepens the middle with a positive amount, and keeps 0 and 1 put', () => {
    const field = evaluated(call('contrast', [rChannel], { amount: 1 }), [0, 0.25, 0.75, 1]);
    expect(field[0]).toBeCloseTo(0, 5);
    // smoothstep(0.25) = 0.15625, smoothstep(0.75) = 0.84375
    expect(field[1]).toBeCloseTo(0.15625, 4);
    expect(field[2]).toBeCloseTo(0.84375, 4);
    expect(field[3]).toBeCloseTo(1, 5);
  });

  it('flattens the middle with a negative amount, and stays inside 0–1', () => {
    const field = evaluated(call('contrast', [rChannel], { amount: -1 }), [0, 0.25, 0.75, 1]);
    // The inverse of smoothstep: 0.25 → 0.3264, 0.75 → 0.6736.
    expect(field[1]).toBeCloseTo(0.3264, 3);
    expect(field[2]).toBeCloseTo(0.6736, 3);
    expect(field[0]).toBeCloseTo(0, 5);
    // Out-of-range input clamps, so no link can send a vertex past the canvas.
    expect(evaluated(call('contrast', [rChannel], { amount: 0.5 }), [-3, 4])).toEqual([0, 1]);
  });
});

describe('gamma', () => {
  it('is the identity at 1', () => {
    expect(evaluated(call('gamma', [rChannel], { g: 1 }), [0.1, 0.5, 0.9])).toEqual(
      floats([0.1, 0.5, 0.9]),
    );
  });

  it('applies x^(1/g), so 2 is the square root', () => {
    const field = evaluated(call('gamma', [rChannel], { g: 2 }), [0, 0.25, 1]);
    expect(field[0]).toBeCloseTo(0, 6);
    expect(field[1]).toBeCloseTo(0.5, 5);
    expect(field[2]).toBeCloseTo(1, 5);
    // Above 1 darkens: 0.25^2.
    expect(evaluated(call('gamma', [rChannel], { g: 0.5 }), [0.25])[0]).toBeCloseTo(0.0625, 5);
  });

  it('reads a negative input as 0 rather than producing NaN', () => {
    expect(evaluated(call('gamma', [rChannel], { g: 2.2 }), [-0.5])[0]).toBe(0);
  });
});

describe('step parameters as knobs', () => {
  it('reads a knob in params, the same way a knob argument works', () => {
    const byParam = evaluated(call('contrast', [rChannel], { amount: { op: 'knob', id: 'punch' } }), [0.25], {
      punch: 1,
    });
    expect(byParam[0]).toBeCloseTo(0.15625, 4);
    expect(
      evaluated(call('contrast', [rChannel], { amount: { op: 'knob', id: 'punch' } }), [0.25], { punch: 0 })[0],
    ).toBeCloseTo(0.25, 5);
  });

  it('reaches steps, gamma, dither levels, smooth radius and the dither tuning fields', () => {
    // Two levels is a threshold at 0.5; the knob supplies the 2.
    const steps = evaluated(call('steps', [rChannel], { n: { op: 'knob', id: 'n' } }), [0.4, 0.7], { n: 2 });
    expect(steps).toEqual([0, 1]);
    const gamma = evaluated(call('gamma', [rChannel], { g: { op: 'knob', id: 'g' } }), [0.25], { g: 2 });
    expect(gamma[0]).toBeCloseTo(0.5, 5);

    // A spatial step with its parameter from a knob still runs over the raster.
    const { ctx } = context({ red: Float32Array.from([0.2, 0.6]) }, 2, { radius: 1 });
    const smoothed = evaluate(call('smooth', [rChannel], { radius: { op: 'knob', id: 'radius' } }), ctx);
    expect(Array.from(smoothed as Float32Array)).toEqual(floats([0.4, 0.4]));
  });

  it('throws a named error for a knob the document does not have', () => {
    expect(() =>
      evaluated(call('contrast', [rChannel], { amount: { op: 'knob', id: 'gone' } }), [0.5]),
    ).toThrow('unknown knob gone');
  });
});

describe('disabled nodes', () => {
  it('passes the first operand through a disabled binary node', () => {
    const expr = {
      op: 'binary',
      operator: '*',
      a: rChannel,
      b: num(4),
      disabled: true,
    } as Expr;
    expect(evaluated(expr, [0.25, 0.5])).toEqual(floats([0.25, 0.5]));

    // Enabled, the same node multiplies.
    const enabled = { ...(expr as { op: 'binary'; operator: '*'; a: Expr; b: Expr }), disabled: false } as Expr;
    expect(evaluated(enabled, [0.25])).toEqual(floats([1]));
  });

  it('passes the first argument through a disabled call node', () => {
    const expr = { ...(call('invert', [rChannel]) as { op: 'call' }), disabled: true } as Expr;
    expect(evaluated(expr, [0.25])).toEqual(floats([0.25]));
  });
});

/* -------------------------------------------------------------------------- */
/* Dependency tracking (§5.2 step 5)                                         */
/* -------------------------------------------------------------------------- */

describe('dependencies', () => {
  const channels = [
    derivedChannel('a', 'Ink', {
      op: 'binary',
      operator: '*',
      a: channel('brightness'),
      b: { op: 'knob', id: 'amount' },
    }),
    derivedChannel('b', 'Lifted ink', {
      op: 'binary',
      operator: '+',
      a: { op: 'derived', id: 'a' },
      b: num(0.1),
    }),
  ];

  it('collects channels, derived channels and knobs through a chain', () => {
    const reads = dependencies({ op: 'derived', id: 'b' }, channels);
    expect([...reads.channels]).toEqual(['brightness']);
    expect([...reads.derived]).toEqual(['b', 'a']);
    expect([...reads.knobs]).toEqual(['amount']);
    expect(reads.spatial).toBe(false);
  });

  it('marks dither and smooth as spatial, and steps as not', () => {
    expect(dependencies(call('dither', [channel('brightness')]), channels).spatial).toBe(true);
    expect(dependencies(call('smooth', [channel('brightness')]), channels).spatial).toBe(true);
    expect(dependencies(call('steps', [channel('brightness')], { n: 4 }), channels).spatial).toBe(false);
    // A disabled step passes its input through, so it is not a barrier.
    expect(
      dependencies({ ...call('dither', [channel('brightness')]), disabled: true } as Expr, channels).spatial,
    ).toBe(false);
  });

  it('reads nothing from a constant, and stops at a cycle', () => {
    const none = dependencies(num(0.5), channels);
    expect(none.channels.size).toBe(0);
    expect(none.derived.size).toBe(0);
    expect(none.knobs.size).toBe(0);

    const cyclic = [derivedChannel('c', 'C', { op: 'derived', id: 'd' }), derivedChannel('d', 'D', { op: 'derived', id: 'c' })];
    const reads = dependencies({ op: 'derived', id: 'c' }, cyclic);
    expect([...reads.derived]).toEqual(['c', 'd']);
  });

  it('collects a knob named in a step parameter', () => {
    const reads = dependencies(
      call('contrast', [channel('brightness')], { amount: { op: 'knob', id: 'punch' } }),
      channels,
    );
    expect([...reads.knobs]).toEqual(['punch']);
    // Nested, as a dither's tuning fields are.
    const nested = dependencies(
      call('dither', [channel('brightness')], {
        levels: 4,
        algorithm: 'atkinson',
        intensity: { op: 'knob', id: 'gain' },
      }),
      channels,
    );
    expect([...nested.knobs]).toEqual(['gain']);
    expect(nested.spatial).toBe(true);
  });

  it('ignores the second operand of a disabled binary node', () => {
    const expr = {
      op: 'binary',
      operator: '*',
      a: channel('brightness'),
      b: { op: 'knob', id: 'amount' },
      disabled: true,
    } as Expr;
    const reads = dependencies(expr, channels);
    expect([...reads.channels]).toEqual(['brightness']);
    expect([...reads.knobs]).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* 100k-cell benchmark (§5.2: "one loop over 100k cells with ~10 ops < 1 ms")  */
/* -------------------------------------------------------------------------- */

/** Milliseconds per call, over `runs` calls after one warm-up. */
function timeMs(runs: number, fn: () => void): number {
  fn();
  const start = performance.now();
  for (let i = 0; i < runs; i += 1) fn();
  return (performance.now() - start) / runs;
}

describe.skipIf(!benchEnabled)('100k cells', () => {
  it('times dither + map, and a derived chain of three', () => {
    const cells = makeCells(400, 250);
    expect(cells.count).toBe(100000);

    const light = new Float32Array(cells.count);
    for (let i = 0; i < cells.count; i += 1) {
      light[i] = cells.u[i] * 0.6 + cells.v[i] * 0.4;
    }

    // dither(brightness, floyd-steinberg, 4) then map(…, 0, 1, 0, 1.2): the
    // shape a "size ← dithered brightness" link takes.
    const ditherAndMap: Expr = {
      op: 'call',
      fn: 'map',
      args: [
        {
          op: 'call',
          fn: 'dither',
          args: [{ op: 'channel', id: 'brightness' }],
          params: { algorithm: 'floyd-steinberg', levels: 4 },
        },
        num(0),
        num(1),
        num(0),
        num(1.2),
      ],
    };

    const chain: DerivedChannel[] = [
      derivedChannel('a', 'A', { op: 'binary', operator: '*', a: channel('brightness'), b: num(0.5) }),
      derivedChannel('b', 'B', { op: 'binary', operator: '+', a: { op: 'derived', id: 'a' }, b: num(0.25) }),
      derivedChannel('c', 'C', { op: 'call', fn: 'invert', args: [{ op: 'derived', id: 'b' }] }),
    ];

    const spatial = context({ brightness: light }, cells.count, {}, [], cells);
    const chained = context({ brightness: light }, cells.count, {}, chain, cells);
    const derivedExpr: Expr = { op: 'derived', id: 'c' };

    const timings: Array<[string, number]> = [
      ['dither + map', timeMs(5, () => evaluate(ditherAndMap, spatial.ctx))],
      ['derived chain of 3', timeMs(5, () => evaluate(derivedExpr, chained.ctx))],
      ['steps + map', timeMs(5, () => evaluate(
        { op: 'call', fn: 'map', args: [{ op: 'call', fn: 'steps', args: [channel('brightness')], params: { n: 4 } }, num(0), num(1), num(0), num(1.2)] },
        spatial.ctx,
      ))],
    ];

    for (const [label, ms] of timings) {
      console.log(`${label.padEnd(24)} ${ms.toFixed(2)} ms (100k cells)`);
    }

    // A budget, not a measurement: none of these may cost a frame's worth of
    // time on a link drag. Generous, because a shared machine is not a laptop.
    for (const [label, ms] of timings) expect(ms, label).toBeLessThan(400);
  });
});
