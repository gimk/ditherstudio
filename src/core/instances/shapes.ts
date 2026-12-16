/**
 * Shape content to instance parameters (rework-plan.md §4.6).
 *
 * Each content shape becomes a shape id (`p0`) and one spare parameter (`p1`).
 * This file owns that mapping, so the bindings stage (`build.ts`) only asks for
 * the id and the parameter, and the tests can check the packing without a GPU.
 *
 * A parameter is a constant or a field of one number per cell, the same as every
 * other property (`NumberSource`). Star is the only shape that packs two
 * properties into one number, so it is the only one that builds a field of its
 * own from two sources.
 */

import type { PropertyId, ShapeKind } from '../document/types';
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

/** A property read as one number per cell: a constant, or a field of `count`. */
export interface NumberSource {
  constant: number;
  field: Float32Array | null;
}

/** Reads a number property, with its fallback when the layer does not set it. */
export type ParamReader = (id: PropertyId, fallback: number) => NumberSource;

/** The shape id and the spare parameter an instance carries. */
export interface ShapeChoice {
  id: number;
  param: NumberSource;
}

/** Defaults when nothing drives a shape parameter. */
export const SHAPE_DEFAULTS = {
  roundness: 0.3,
  ringThickness: 0.3,
  lineThickness: 0.2,
  crossThickness: 0.3,
  points: 5,
  innerRadius: 0.5,
  sides: 6,
} as const;

/** Ranges the packed parameters are clamped to. */
export const SHAPE_RANGES = {
  points: { min: 3, max: 12 },
  innerRadius: { min: 0.05, max: 0.95 },
  sides: { min: 3, max: 12 },
} as const;

const NO_PARAM: NumberSource = { constant: 0, field: null };

/** Shape id of each content shape kind. */
export const SHAPE_ID_OF: Record<ShapeKind, number> = {
  square: SHAPE_SQUARE,
  roundedSquare: SHAPE_ROUNDED_SQUARE,
  circle: SHAPE_CIRCLE,
  ellipse: SHAPE_ELLIPSE,
  ring: SHAPE_RING,
  line: SHAPE_LINE,
  cross: SHAPE_CROSS,
  triangle: SHAPE_TRIANGLE,
  diamond: SHAPE_DIAMOND,
  star: SHAPE_STAR,
  polygon: SHAPE_POLYGON,
};

/** `value` clamped to [min, max]; a value that is not a number counts as `min`. */
export function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * The star's packed parameter: the point count (rounded, 3–12) as the integer
 * part, and the inner radius ratio (0.05–0.95) as the fraction. The fraction never
 * reaches 0 or 1, so the integer part is always recoverable with `floor`.
 */
export function packStar(points: number, innerRadius: number): number {
  const n = Math.round(clampRange(points, SHAPE_RANGES.points.min, SHAPE_RANGES.points.max));
  const ratio = clampRange(innerRadius, SHAPE_RANGES.innerRadius.min, SHAPE_RANGES.innerRadius.max);
  return n + ratio;
}

/** A source with `fn` applied to every value: a constant maps once, a field per cell. */
function mapSource(source: NumberSource, count: number, fn: (value: number) => number): NumberSource {
  if (!source.field) return { constant: fn(source.constant), field: null };
  const field = new Float32Array(count);
  for (let i = 0; i < count; i += 1) field[i] = fn(source.field[i]);
  return { constant: 0, field };
}

/**
 * The shape id and parameter for a content shape kind.
 *
 * - square, circle, ellipse, triangle, diamond: no parameter.
 * - roundedSquare: `roundness`, 0–1.
 * - ring: `thickness` (band width, fraction of the radius); line: `thickness`
 *   (fraction of the cell height). Both are clamped in the shader, as before.
 * - cross: `thickness`, 0–1 (arm width, fraction of the half short side).
 * - star: `points` and `innerRadius` packed by `packStar`.
 * - polygon: `sides`, rounded to 3–12.
 *
 * `count` is the number of cells, needed only when a parameter is a field.
 * Unknown kinds draw a filled square, as the shader does for unknown ids.
 */
export function shapeParams(kind: ShapeKind | null, read: ParamReader, count: number): ShapeChoice {
  switch (kind) {
    case 'circle':
      return { id: SHAPE_CIRCLE, param: NO_PARAM };
    case 'ellipse':
      return { id: SHAPE_ELLIPSE, param: NO_PARAM };
    case 'triangle':
      return { id: SHAPE_TRIANGLE, param: NO_PARAM };
    case 'diamond':
      return { id: SHAPE_DIAMOND, param: NO_PARAM };
    case 'ring':
      return { id: SHAPE_RING, param: read('thickness', SHAPE_DEFAULTS.ringThickness) };
    case 'line':
      return { id: SHAPE_LINE, param: read('thickness', SHAPE_DEFAULTS.lineThickness) };
    case 'roundedSquare':
      return {
        id: SHAPE_ROUNDED_SQUARE,
        param: mapSource(read('roundness', SHAPE_DEFAULTS.roundness), count, (v) => clampRange(v, 0, 1)),
      };
    case 'cross':
      return {
        id: SHAPE_CROSS,
        param: mapSource(read('thickness', SHAPE_DEFAULTS.crossThickness), count, (v) => clampRange(v, 0, 1)),
      };
    case 'polygon':
      return {
        id: SHAPE_POLYGON,
        param: mapSource(read('sides', SHAPE_DEFAULTS.sides), count, (v) =>
          Math.round(clampRange(v, SHAPE_RANGES.sides.min, SHAPE_RANGES.sides.max)),
        ),
      };
    case 'star':
      return { id: SHAPE_STAR, param: starParam(read, count) };
    case 'square':
    case null:
    default:
      return { id: SHAPE_SQUARE, param: NO_PARAM };
  }
}

/** The star's points and inner radius as one packed source. */
function starParam(read: ParamReader, count: number): NumberSource {
  const points = read('points', SHAPE_DEFAULTS.points);
  const inner = read('innerRadius', SHAPE_DEFAULTS.innerRadius);
  if (!points.field && !inner.field) {
    return { constant: packStar(points.constant, inner.constant), field: null };
  }
  const field = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    field[i] = packStar(
      points.field ? points.field[i] : points.constant,
      inner.field ? inner.field[i] : inner.constant,
    );
  }
  return { constant: 0, field };
}
