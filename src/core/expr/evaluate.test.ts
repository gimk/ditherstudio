import { describe, expect, it } from 'vitest';

import type { ChannelStore, ColorField } from '../channels/compute';
import type { Color, Expr } from '../document/types';
import {
  asColors,
  asNumbers,
  brightnessOf,
  createEvalCache,
  evaluate,
  exprKey,
  grayscaleOf,
  type FieldColor,
  type EvalContext,
} from './evaluate';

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

function context(
  entries: Record<string, Float32Array | ColorField>,
  count = 3,
  knobs: Record<string, number> = {},
): { ctx: EvalContext; gets: string[] } {
  const { channels, gets } = fakeChannels(entries);
  return { ctx: { channels, count, knobs }, gets };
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
    expect(() => evaluate({ op: 'call', fn: 'steps', args: [channel('brightness')] }, ctx)).toThrow(
      'function steps is not available yet',
    );
    expect(() => evaluate({ op: 'derived', id: 'ink' }, ctx)).toThrow(
      'derived channel ink is not available yet',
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
