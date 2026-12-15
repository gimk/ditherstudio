/**
 * A test pattern, used until the sampling stage exists (Phase 1).
 *
 * A grid of cells: hue runs across x, lightness across y, alternating circle and
 * square, and the size breathes smoothly so aliasing and antialiasing show up at
 * every zoom level.
 */

import {
  INSTANCE_FIELD,
  INSTANCE_STRIDE,
  SHAPE_CIRCLE,
  SHAPE_SQUARE,
  createInstanceBuffer,
  type InstanceBuffer,
} from '../core/instances/types';

/** HSL (h in turns, s and l in 0..1) to linear-ish sRGB components, 0..1. */
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 1) + 1) % 1;
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number): number => {
    const k = (n + hue * 12) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
  };
  return [channel(0), channel(8), channel(4)];
}

export interface DemoOptions {
  /** Fill share of the cell at the smallest size. */
  minFill?: number;
  /** Fill share of the cell at the largest size. */
  maxFill?: number;
}

/** cols × rows instances on a cellSize grid. Content size is cols*cellSize × rows*cellSize. */
export function makeDemoInstances(
  cols: number,
  rows: number,
  cellSize: number,
  options: DemoOptions = {}
): InstanceBuffer {
  const columns = Math.max(1, Math.floor(cols));
  const lines = Math.max(1, Math.floor(rows));
  const size = cellSize > 0 ? cellSize : 1;
  const minFill = options.minFill ?? 0.28;
  const maxFill = options.maxFill ?? 0.98;

  const buffer = createInstanceBuffer(columns * lines);
  const { data } = buffer;
  let count = 0;

  for (let row = 0; row < lines; row += 1) {
    const fy = row / Math.max(1, lines - 1);

    for (let col = 0; col < columns; col += 1) {
      const fx = col / Math.max(1, columns - 1);
      const base = count * INSTANCE_STRIDE;

      // Smooth size wave that drifts with the row, so neighbours differ.
      const wave = 0.5 + 0.5 * Math.sin(fx * 11 + fy * 7);
      const fill = minFill + (maxFill - minFill) * wave;
      const side = size * fill;

      const [r, g, b] = hslToRgb(fx, 0.72, 0.24 + 0.5 * fy);

      data[base + INSTANCE_FIELD.x] = (col + 0.5) * size;
      data[base + INSTANCE_FIELD.y] = (row + 0.5) * size;
      data[base + INSTANCE_FIELD.sx] = side;
      data[base + INSTANCE_FIELD.sy] = side;
      data[base + INSTANCE_FIELD.rot] = (fx + fy) * 0.35;
      data[base + INSTANCE_FIELD.r] = r;
      data[base + INSTANCE_FIELD.g] = g;
      data[base + INSTANCE_FIELD.b] = b;
      data[base + INSTANCE_FIELD.a] = 1;
      data[base + INSTANCE_FIELD.setIndex] = 0;
      data[base + INSTANCE_FIELD.strokeW] = 0;
      data[base + INSTANCE_FIELD.sr] = 0;
      data[base + INSTANCE_FIELD.sg] = 0;
      data[base + INSTANCE_FIELD.sb] = 0;
      data[base + INSTANCE_FIELD.p0] = (row + col) % 2 === 0 ? SHAPE_SQUARE : SHAPE_CIRCLE;
      data[base + INSTANCE_FIELD.p1] = 0;

      buffer.drawOrder[count] = count;
      count += 1;
    }
  }

  buffer.count = count;
  return buffer;
}

/** Content size of the pattern, in output units. */
export function demoContentSize(cols: number, rows: number, cellSize: number): {
  width: number;
  height: number;
} {
  return {
    width: Math.max(1, Math.floor(cols)) * cellSize,
    height: Math.max(1, Math.floor(rows)) * cellSize,
  };
}
