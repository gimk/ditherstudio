/**
 * Link inspection: summaries and the heat map, computed on the engine's own
 * cells (rework-plan.md §6; contract in `inspectTypes.ts`).
 *
 * The chain editor asks about the *intermediate* expressions of a link — the
 * source alone, then the source plus step one, and so on — so it can draw a
 * small histogram under each card and show a value's distribution on the canvas
 * while the user hovers a card. Neither needs a new sample: the cells, the
 * samples and the channels of the current frame are exactly the ones the user
 * is looking at, so this file reads them and nothing else.
 *
 * Three rules:
 *
 * - **Drawn cells only.** A cell outside the framed source, or over a
 *   transparent pixel, draws nothing in the picture, so including it would put a
 *   spike at 0 into every histogram. The predicate is the instances stage's
 *   `coverage > 0 && alpha > 1e-4`.
 * - **One pass per field.** Min, max, mean and the histogram come out of a
 *   single walk over the drawn cells, which is what keeps an inspection of six
 *   expressions under a frame at 100k cells.
 * - **Colours are read through their lightness.** A colour field has no order,
 *   so a summary of one is the summary of its OKLab lightness — the same reading
 *   `evaluate` uses when a colour meets a number.
 */

import type { CellBuffer } from '../core/grid/types';
import type { CellSamples } from '../core/sampling/sample';
import {
  brightnessOf,
  type Field,
  type FieldColor,
  type NumberField,
} from '../core/expr/evaluate';
import { INSTANCE_FIELD, INSTANCE_STRIDE, SHAPE_SQUARE } from '../core/instances/types';
import type { Project } from '../core/document/types';
import { INSPECT_BINS, type FieldSummary } from './inspectTypes';

/** Below this, a cell counts as transparent and is not drawn, as in `build.ts`. */
const ALPHA_EPSILON = 1e-4;

/**
 * The heat map's surround: the dark grey of the canvas, so a preview reads as an
 * overlay on the document rather than as a different picture.
 */
const HEAT_SURROUND = 0.12;

/**
 * The overlay's own scratch, grown on demand and never freed.
 *
 * An overlay is a full instance buffer — 6.4 MB at 100k cells — so allocating one
 * per hover would spend more time in the allocator than in the evaluation. The
 * buffer is reused, and only the fields the overlay writes are ever written: the
 * rest (stroke, set index, spare parameter) stay zero for its whole life. The
 * worker copies the visible part before it posts, so nothing aliases it.
 */
let scratch = new Float32Array(0);

function overlayScratch(floats: number): Float32Array {
  if (scratch.length < floats) scratch = new Float32Array(floats);
  return scratch;
}

/** One grey square per drawn cell: what the overlay frame carries. */
export interface OverlayFrame {
  /** Interleaved instance records, `count * INSTANCE_STRIDE` floats. */
  data: Float32Array;
  count: number;
}

/**
 * Indices of the cells the picture draws, in raster order.
 *
 * Returned as `Int32Array` so a caller can walk it without boxing, and reused
 * across the expressions of one request: the predicate does not depend on which
 * expression is being summarised.
 */
export function drawnCellIndices(samples: CellSamples): Int32Array {
  const count = samples.count;
  const out = new Int32Array(count);
  let drawn = 0;
  for (let i = 0; i < count; i += 1) {
    if (!(samples.coverage[i] > 0)) continue;
    if (!(samples.a[i] > ALPHA_EPSILON)) continue;
    out[drawn] = i;
    drawn += 1;
  }
  return drawn === count ? out : out.subarray(0, drawn);
}

/** True for a colour field. A number field is a `Float32Array`. */
function isColorField(field: Field): field is FieldColor {
  return !(field instanceof Float32Array);
}

/**
 * The summary of one evaluated field over the drawn cells.
 *
 * `INSPECT_BINS` bins over 0–1, with anything outside counted in the first or
 * last bin: a link that maps to 0.2–1.5 must still show its shape, and dropping
 * the outer values would hide exactly the step that pushed them there.
 *
 * An empty picture (no drawn cells) is all zeros, which the UI can show as an
 * empty histogram instead of a division by zero.
 */
export function summarizeField(field: Field, drawn: Int32Array): FieldSummary {
  const numbers: NumberField = isColorField(field) ? brightnessOf(field) : field;
  // Imported constants are read from the module object, which is a property load
  // per iteration in a transformed build: copied into locals, the loop below is
  // four times faster on 100k cells.
  const bins = INSPECT_BINS;
  const histogram = new Uint32Array(bins);
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let counted = 0;

  for (let d = 0; d < drawn.length; d += 1) {
    const value = numbers[drawn[d]];
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
    sum += value;
    counted += 1;

    const raw = Math.floor(value * bins);
    const bin = raw < 0 ? 0 : raw >= bins ? bins - 1 : raw;
    histogram[bin] += 1;
  }

  return {
    kind: isColorField(field) ? 'color' : 'number',
    min: counted > 0 ? min : 0,
    max: counted > 0 ? max : 0,
    mean: counted > 0 ? sum / counted : 0,
    histogram,
  };
}

/**
 * The overlay frame for one field: a grey square per drawn cell.
 *
 * Each square is the cell itself — its centre, its size, its angle — so the
 * preview lines up with the picture underneath and shows, for example, that a
 * brick grid really is offset. Grey is `(value − min) / (max − min)` of the
 * field over the same drawn cells, so the preview uses the full range whatever
 * the link's output range is; a flat field reads as black, because there is
 * nothing to distinguish.
 *
 * Instance 0 is the canvas background in dark grey, or the same record for the
 * whole canvas when the document's own background is transparent: the block must
 * be drawn here, because the overlay replaces the frame rather than sitting on
 * top of it, and without it the cells would float in the app's surround.
 */
export function buildOverlay(
  project: Project,
  cells: CellBuffer,
  field: Field,
  drawn: Int32Array,
  summary: FieldSummary,
): OverlayFrame {
  const numbers = isColorField(field) ? brightnessOf(field) : field;
  const span = summary.max - summary.min;
  const count = 1 + drawn.length;
  // Locals for the hot loop's constants: see the note in `summarizeField`.
  const stride = INSTANCE_STRIDE;
  const slot = INSTANCE_FIELD;
  const square = SHAPE_SQUARE;
  const data = overlayScratch(count * stride).subarray(0, count * stride);
  const canvasW = Math.max(1, project.canvas.width);
  const canvasH = Math.max(1, project.canvas.height);

  writeSurround(data, 0, canvasW, canvasH);

  const cx = cells.cx;
  const cy = cells.cy;
  const cw = cells.w;
  const ch = cells.h;
  const angles = cells.angle;
  let base = stride;

  for (let d = 0; d < drawn.length; d += 1) {
    const i = drawn[d];
    const value = numbers[i];
    const grey = span > 0 ? (value - summary.min) / span : 0;
    const level = grey < 0 ? 0 : grey > 1 ? 1 : grey;

    data[base + slot.x] = cx[i];
    data[base + slot.y] = cy[i];
    data[base + slot.sx] = cw[i];
    data[base + slot.sy] = ch[i];
    data[base + slot.rot] = angles[i];
    data[base + slot.r] = level;
    data[base + slot.g] = level;
    data[base + slot.b] = level;
    data[base + slot.a] = 1;
    data[base + slot.p0] = square;
    base += stride;
  }

  return { data, count };
}

/** The dark grey block behind the cells, as instance `index`. */
function writeSurround(data: Float32Array, index: number, canvasW: number, canvasH: number): void {
  const base = index * INSTANCE_STRIDE;
  data[base + INSTANCE_FIELD.x] = canvasW / 2;
  data[base + INSTANCE_FIELD.y] = canvasH / 2;
  data[base + INSTANCE_FIELD.sx] = canvasW;
  data[base + INSTANCE_FIELD.sy] = canvasH;
  data[base + INSTANCE_FIELD.rot] = 0;
  data[base + INSTANCE_FIELD.r] = HEAT_SURROUND;
  data[base + INSTANCE_FIELD.g] = HEAT_SURROUND;
  data[base + INSTANCE_FIELD.b] = HEAT_SURROUND;
  data[base + INSTANCE_FIELD.a] = 1;
  data[base + INSTANCE_FIELD.p0] = SHAPE_SQUARE;
}

/**
 * A message for the UI: the plan's plain language, from the evaluator's own
 * wording (§5.3).
 *
 * The evaluator throws short, exact messages (`function palette is not available
 * yet`, `unknown channel ink`), because a chain editor wants to say what the
 * step cannot do and where. This turns them into sentences a user can act on
 * and leaves anything unrecognised as it is, rather than hiding an error behind
 * a generic one.
 */
export function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const missing = /^function (\w+) is not available yet$/.exec(message);
  if (missing) return `This step is not built yet (${missing[1]}).`;
  const unknownChannel = /^unknown channel (.+)$/.exec(message);
  if (unknownChannel) return `There is no channel called ${unknownChannel[1]} any more.`;
  const unknownKnob = /^unknown knob (.+)$/.exec(message);
  if (unknownKnob) return `There is no knob called ${unknownKnob[1]} any more.`;
  const cycle = /^channel "(.+)" refers to itself$/.exec(message);
  if (cycle) return `The channel ${cycle[1]} uses itself.`;
  if (/^gradient needs at least two stops$/.test(message)) {
    return 'A gradient needs at least two stops.';
  }
  return message;
}
