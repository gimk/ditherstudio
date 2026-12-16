import { describe, expect, it } from 'vitest';

import { ALL_SHAPE_KINDS, type PropertyId, type ShapeKind } from '../document/types';
import {
  packStar,
  SHAPE_DEFAULTS,
  SHAPE_ID_OF,
  shapeParams,
  type NumberSource,
  type ParamReader,
} from './shapes';
import {
  SHAPE_CIRCLE,
  SHAPE_CROSS,
  SHAPE_DIAMOND,
  SHAPE_ELLIPSE,
  SHAPE_LINE,
  SHAPE_POLYGON,
  SHAPE_RING,
  SHAPE_ROUNDED_SQUARE,
  SHAPE_SQUARE,
  SHAPE_STAR,
  SHAPE_TRIANGLE,
} from './types';

/** A reader that gives every property its fallback, unless `set` names a value. */
function readerWith(set: Partial<Record<PropertyId, NumberSource>> = {}): ParamReader {
  return (id, fallback) => set[id] ?? { constant: fallback, field: null };
}

const constant = (value: number): NumberSource => ({ constant: value, field: null });

describe('shapeParams: ids', () => {
  it('maps every content kind to its shape id', () => {
    expect(SHAPE_ID_OF).toEqual({
      square: 0,
      roundedSquare: 7,
      circle: 1,
      ellipse: 8,
      ring: 2,
      line: 3,
      cross: 9,
      triangle: 10,
      diamond: 11,
      star: 12,
      polygon: 13,
    });
  });

  it('gives each kind its id through shapeParams', () => {
    for (const kind of ALL_SHAPE_KINDS) {
      const choice = shapeParams(kind, readerWith(), 1);
      expect(choice.id).toBe(SHAPE_ID_OF[kind]);
    }
  });

  it('draws a filled square for no content, or an unknown kind', () => {
    expect(shapeParams(null, readerWith(), 1).id).toBe(SHAPE_SQUARE);
    expect(shapeParams('nonsense' as ShapeKind, readerWith(), 1).id).toBe(SHAPE_SQUARE);
  });
});

describe('shapeParams: defaults', () => {
  it('has no parameter for the primitives that take none', () => {
    for (const kind of ['square', 'circle', 'ellipse', 'triangle', 'diamond'] as const) {
      const { param } = shapeParams(kind, readerWith(), 4);
      expect(param).toEqual({ constant: 0, field: null });
    }
  });

  it('reads the defaults of each parameter when nothing sets them', () => {
    expect(shapeParams('roundedSquare', readerWith(), 1).param.constant).toBeCloseTo(0.3, 6);
    expect(shapeParams('ring', readerWith(), 1).param.constant).toBeCloseTo(0.3, 6);
    expect(shapeParams('line', readerWith(), 1).param.constant).toBeCloseTo(0.2, 6);
    expect(shapeParams('cross', readerWith(), 1).param.constant).toBeCloseTo(0.3, 6);
    expect(shapeParams('polygon', readerWith(), 1).param.constant).toBe(6);
    // Star: 5 points and inner ratio 0.5, packed.
    expect(shapeParams('star', readerWith(), 1).param.constant).toBeCloseTo(5.5, 6);
    expect(SHAPE_DEFAULTS.points).toBe(5);
  });

  it('passes the ring and line thickness straight through, as before', () => {
    expect(shapeParams('ring', readerWith({ thickness: constant(0.5) }), 1).param.constant).toBe(0.5);
    expect(shapeParams('line', readerWith({ thickness: constant(0.7) }), 1).param.constant).toBe(0.7);
  });
});

describe('shapeParams: clamping', () => {
  it('clamps roundness and cross thickness to 0–1', () => {
    expect(shapeParams('roundedSquare', readerWith({ roundness: constant(2) }), 1).param.constant).toBe(1);
    expect(shapeParams('roundedSquare', readerWith({ roundness: constant(-1) }), 1).param.constant).toBe(0);
    expect(shapeParams('cross', readerWith({ thickness: constant(3) }), 1).param.constant).toBe(1);
  });

  it('rounds polygon sides and keeps them in 3–12', () => {
    const sides = (value: number) =>
      shapeParams('polygon', readerWith({ sides: constant(value) }), 1).param.constant;
    expect(sides(2)).toBe(3);
    expect(sides(4.4)).toBe(4);
    expect(sides(4.6)).toBe(5);
    expect(sides(40)).toBe(12);
    expect(sides(Number.NaN)).toBe(3);
  });

  it('clamps the star packing: points 3–12, inner ratio 0.05–0.95', () => {
    expect(packStar(2, 0.5)).toBeCloseTo(3.5, 6);
    expect(packStar(20, 0.5)).toBeCloseTo(12.5, 6);
    expect(packStar(5, 0)).toBeCloseTo(5.05, 6);
    expect(packStar(5, 1)).toBeCloseTo(5.95, 6);
    expect(packStar(Number.NaN, 0.5)).toBeCloseTo(3.5, 6);
  });
});

describe('shapeParams: star packing', () => {
  it('packs the point count as the integer part and the inner ratio as the fraction', () => {
    const choice = shapeParams(
      'star',
      readerWith({ points: constant(7), innerRadius: constant(0.4) }),
      1,
    );
    expect(choice.id).toBe(SHAPE_STAR);
    expect(Math.floor(choice.param.constant)).toBe(7);
    expect(choice.param.constant - Math.floor(choice.param.constant)).toBeCloseTo(0.4, 6);
  });

  it('rounds a fractional point count before packing', () => {
    const choice = shapeParams('star', readerWith({ points: constant(4.7) }), 1);
    expect(Math.floor(choice.param.constant)).toBe(5);
  });

  it('builds one packed field per cell when either property is a field', () => {
    const points = Float32Array.from([3, 6, 12]);
    const inner = Float32Array.from([0.2, 0.5, 0.9]);
    const choice = shapeParams(
      'star',
      readerWith({ points: { constant: 0, field: points }, innerRadius: { constant: 0, field: inner } }),
      3,
    );
    expect(choice.param.field).not.toBeNull();
    const field = choice.param.field as Float32Array;
    expect(field.length).toBe(3);
    expect(Math.floor(field[0])).toBe(3);
    expect(field[0] - 3).toBeCloseTo(0.2, 5);
    expect(Math.floor(field[1])).toBe(6);
    expect(field[1] - 6).toBeCloseTo(0.5, 5);
    expect(Math.floor(field[2])).toBe(12);
    expect(field[2] - 12).toBeCloseTo(0.9, 5);
  });

  it('mixes a constant and a field: the constant is used for every cell', () => {
    const inner = Float32Array.from([0.1, 0.8]);
    const choice = shapeParams(
      'star',
      readerWith({ points: constant(8), innerRadius: { constant: 0, field: inner } }),
      2,
    );
    const field = choice.param.field as Float32Array;
    expect(Math.floor(field[0])).toBe(8);
    expect(Math.floor(field[1])).toBe(8);
    expect(field[0] - 8).toBeCloseTo(0.1, 5);
    expect(field[1] - 8).toBeCloseTo(0.8, 5);
  });
});

describe('shapeParams: fields', () => {
  it('maps a field per cell with the same clamping as a constant', () => {
    const roundness = Float32Array.from([-0.5, 0.25, 4]);
    const choice = shapeParams('roundedSquare', readerWith({ roundness: { constant: 0, field: roundness } }), 3);
    expect(choice.param.field).toEqual(Float32Array.from([0, 0.25, 1]));
  });

  it('keeps ids independent of the parameter source', () => {
    const choice = shapeParams('polygon', readerWith({ sides: { constant: 0, field: Float32Array.of(4, 9) } }), 2);
    expect(choice.id).toBe(SHAPE_POLYGON);
    expect(Array.from(choice.param.field as Float32Array)).toEqual([4, 9]);
  });
});

describe('shapeParams: ids of the new shapes', () => {
  it('uses the ids the shader reads', () => {
    expect(SHAPE_ROUNDED_SQUARE).toBe(7);
    expect(SHAPE_ELLIPSE).toBe(8);
    expect(SHAPE_CROSS).toBe(9);
    expect(SHAPE_TRIANGLE).toBe(10);
    expect(SHAPE_DIAMOND).toBe(11);
    expect(SHAPE_STAR).toBe(12);
    expect(SHAPE_POLYGON).toBe(13);
    expect(SHAPE_CIRCLE).toBe(1);
    expect(SHAPE_RING).toBe(2);
    expect(SHAPE_LINE).toBe(3);
  });
});
