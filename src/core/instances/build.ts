/**
 * Bindings stage: one instance per drawn cell (rework-plan.md §4.6, §4.7, §4.8).
 *
 * A layer's properties are constants or links (§4.7). Each one becomes either a
 * single number or a field of `count` numbers through `evaluate`, and this file
 * walks the cells once, writing the interleaved record the renderer reads. No
 * objects per cell: at 100k cells an array of objects is 100k allocations.
 *
 * Shapes are the analytic primitives of §4.6 that the Phase 1 shader has: square,
 * circle, ring and line. The rest of `ShapeKind` falls back to square until its
 * signed-distance function exists — a wrong shape is better than a blank canvas,
 * and the inspector already shows which shape is selected.
 */

import type { Color, Layer, Project, PropValue, PropertyId } from '../document/types';
import type { CellBuffer } from '../grid/types';
import type { CellSamples } from '../sampling/sample';
import type { ChannelStore, ColorField } from '../channels/compute';
import { brightnessOf, createEvalCache, evaluate, type EvalContext } from '../expr/evaluate';
import { imageOrder, type ImageContent, type ImageSetColors } from '../content/imageSet';
import { matchImages } from '../content/match';
import { linearRgbToOklab, makeOklab } from '../sampling/color';
import {
  createInstanceBuffer,
  INSTANCE_FIELD,
  INSTANCE_STRIDE,
  SHAPE_CIRCLE,
  SHAPE_GLYPH,
  SHAPE_IMAGE_FILL,
  SHAPE_IMAGE_FIT,
  SHAPE_LINE,
  SHAPE_RING,
  SHAPE_SQUARE,
  type InstanceBuffer,
} from './types';

/** Below this, a cell counts as transparent and is not drawn. */
const ALPHA_EPSILON = 1e-4;

const DEG_TO_RAD = Math.PI / 180;

const WHITE = { r: 1, g: 1, b: 1 };
const BLACK = { r: 0, g: 0, b: 0 };

/** Ring thickness when nothing drives it: a readable band, not a hairline. */
const DEFAULT_RING_THICKNESS = 0.3;
/** Line thickness when nothing drives it, as a fraction of the cell height. */
const DEFAULT_LINE_THICKNESS = 0.2;


export interface BuildInstancesOptions {
  /**
   * First record to write, so the engine can keep instance 0 for the canvas
   * background without copying the whole buffer afterwards. `count` on the
   * result includes it.
   */
  startIndex?: number;
  /**
   * The glyph atlas, in ink order: `order[rank]` is the atlas tile index of
   * rank `rank`, rank 0 being the least ink (§4.6, "auto ordering").
   *
   * `null` or absent means the atlas is not ready. A glyph layer then emits no
   * instances at all rather than guessing — an empty frame for a moment is
   * honest, a frame of wrong characters is not.
   */
  glyphOrder?: Int32Array | null;
  /**
   * One flag per atlas tile: 1 = the tile has no ink (§4.6).
   *
   * A cell whose chosen glyph is blank draws nothing, so skipping it saves the
   * fill rate of an invisible quad. Absent means "unknown, draw everything".
   */
  emptyTiles?: Uint8Array | null;
  /**
   * The colours of the image set (§4.6). `null` or absent means the set is not
   * analysed yet: an image layer then emits no instances, as a glyph layer
   * without its atlas does.
   */
  imageSet?: ImageSetColors | null;
}

/**
 * Glyph content: the atlas tiles to choose from, and the property that chooses.
 */
interface GlyphSet {
  order: Int32Array;
  emptyTiles: Uint8Array | null;
  choice: NumberSource;
  /** Number of tiles, i.e. the span `choice` maps over. */
  n: number;
}

/** A property read as one number per cell. */
type NumberSource = { constant: number; field: Float32Array | null };

/** A property read as one colour per cell. */
type ColorSource = { r: number; g: number; b: number; field: ColorField | null };

/**
 * Build the layer's instances.
 *
 * `out` is reused when it is large enough, which is the rule the rest of the
 * engine follows: buffers are reallocated only when the cell count changes.
 */
export function buildInstances(
  project: Project,
  layer: Layer,
  cells: CellBuffer,
  samples: CellSamples,
  channels: ChannelStore,
  out?: InstanceBuffer,
  options: BuildInstancesOptions = {},
): InstanceBuffer {
  const start = Math.max(0, Math.floor(options.startIndex ?? 0));
  const count = cells.count;
  const capacity = start + count;

  let buffer = out;
  if (!buffer || buffer.data.length < capacity * INSTANCE_STRIDE) {
    buffer = createInstanceBuffer(capacity);
  } else if (buffer.drawOrder.length < capacity) {
    buffer.drawOrder = new Uint32Array(capacity);
  }
  buffer.count = start;

  if (count === 0 || !layer.visible) return buffer;

  const knobs: Record<string, number> = {};
  for (const knob of project.knobs) knobs[knob.id] = knob.value;

  // One cache for the whole layer: two properties that share a sub-expression
  // evaluate it once (§5.2), and a derived channel two properties read is
  // evaluated once as well (§4.5).
  const ctx: ReadContext = {
    channels,
    count,
    knobs,
    cells,
    derived: project.channels,
    cache: createEvalCache(),
  };

  const props = layer.props;
  const readNumber = (id: PropertyId, fallback: number): NumberSource =>
    numberSource(props[id], fallback, ctx);
  const readColor = (id: PropertyId, fallback: { r: number; g: number; b: number }): ColorSource =>
    colorSource(props[id], fallback, ctx);

  const size = readNumber('size', 1);
  const width = readNumber('width', 1);
  const height = readNumber('height', 1);
  const rotation = readNumber('rotation', 0);
  const opacity = readNumber('opacity', 1);
  const offsetX = readNumber('offsetX', 0);
  const offsetY = readNumber('offsetY', 0);
  const strokeWidth = readNumber('strokeWidth', 0);
  const color = readColor('color', WHITE);
  const strokeColor = readColor('strokeColor', BLACK);
  const visible = visibleSource(props.visible, ctx);

  const shape = shapeFor(layer, readNumber);
  const layerOpacity = Number.isFinite(layer.opacity) ? Math.max(0, layer.opacity) : 1;

  // A glyph layer with no atlas yet draws nothing: no instances, no error (§4.6).
  const isGlyphs = layer.content.type === 'glyphs';
  const glyphs: GlyphSet | null = isGlyphs
    ? glyphSet(readNumber('choice', 0), options.glyphOrder ?? null, options.emptyTiles ?? null)
    : null;
  if (isGlyphs && !glyphs) return buffer;

  // Coverage 0 is a cell that lies outside the framed source; alpha 0 is a
  // transparent pixel. Neither draws anything, and neither does a cell `visible`
  // turns off.
  const isDrawn = (i: number): boolean =>
    samples.coverage[i] > 0 &&
    samples.a[i] > ALPHA_EPSILON &&
    (visible.field ? visible.field[i] > 0.5 : visible.constant >= 0.5);

  // An image layer picks every cell's image first: matching is spatial (variety
  // and dither read the neighbours), so it cannot run inside the loop below.
  const content = layer.content;
  let images: Int32Array | null = null;
  let imageShape = SHAPE_IMAGE_FILL;
  let tint: NumberSource = { constant: 0, field: null };
  if (content.type === 'images') {
    const set = options.imageSet ?? null;
    if (!set || set.count <= 0 || content.setId === '') return buffer;
    images = pickImages(content, set, cells, samples, isDrawn, () => readNumber('choice', 0));
    imageShape = content.fit === 'fit' ? SHAPE_IMAGE_FIT : SHAPE_IMAGE_FILL;
    tint = readNumber('tintAmount', 0);
  }

  let drawn = start;
  for (let i = 0; i < count; i += 1) {
    if (!isDrawn(i)) continue;
    const sampleAlpha = samples.a[i];

    // Glyph choice: `choice` 0–1 maps over the ink ordering, 1.0 being the last
    // (darkest) tile. A blank tile is skipped outright: the shader would draw
    // nothing, so the quad would only cost fill rate.
    let setIndex = 0;
    let shapeId = shape.id;
    let shapeParam = shape.param.field ? shape.param.field[i] : shape.param.constant;
    if (glyphs) {
      const tile = glyphTile(glyphs, glyphs.choice.field ? glyphs.choice.field[i] : glyphs.choice.constant);
      if (tile < 0) continue;
      setIndex = tile;
      shapeId = SHAPE_GLYPH;
      shapeParam = 0;
    } else if (images) {
      const image = images[i];
      if (image < 0) continue;
      setIndex = image;
      shapeId = imageShape;
      shapeParam = tint.field ? tint.field[i] : tint.constant;
    }

    const base = drawn * INSTANCE_STRIDE;

    const cellAngle = cells.angle[i];
    const a = (rotation.field ? rotation.field[i] : rotation.constant) * DEG_TO_RAD;
    const cos = Math.cos(cellAngle);
    const sin = Math.sin(cellAngle);

    // Offset is in cell units and turns with the cell, so "push the dot up"
    // means the same thing on a rotated grid.
    const dx = (offsetX.field ? offsetX.field[i] : offsetX.constant) * cells.w[i];
    const dy = (offsetY.field ? offsetY.field[i] : offsetY.constant) * cells.h[i];

    const scale = size.field ? size.field[i] : size.constant;
    const sx = cells.w[i] * scale * (width.field ? width.field[i] : width.constant);
    const sy = cells.h[i] * scale * (height.field ? height.field[i] : height.constant);

    // Layer opacity has no composite pass yet (one layer, §8), so it folds into
    // the instance alpha, which looks the same and costs nothing.
    const alpha =
      (opacity.field ? opacity.field[i] : opacity.constant) * sampleAlpha * layerOpacity;

    buffer.data[base + INSTANCE_FIELD.x] = cells.cx[i] + dx * cos - dy * sin;
    buffer.data[base + INSTANCE_FIELD.y] = cells.cy[i] + dx * sin + dy * cos;
    buffer.data[base + INSTANCE_FIELD.sx] = sx;
    buffer.data[base + INSTANCE_FIELD.sy] = sy;
    buffer.data[base + INSTANCE_FIELD.rot] = cellAngle + a;
    buffer.data[base + INSTANCE_FIELD.r] = color.field ? color.field.r[i] : color.r;
    buffer.data[base + INSTANCE_FIELD.g] = color.field ? color.field.g[i] : color.g;
    buffer.data[base + INSTANCE_FIELD.b] = color.field ? color.field.b[i] : color.b;
    buffer.data[base + INSTANCE_FIELD.a] = alpha;
    buffer.data[base + INSTANCE_FIELD.setIndex] = setIndex;
    buffer.data[base + INSTANCE_FIELD.strokeW] = strokeWidth.field
      ? strokeWidth.field[i]
      : strokeWidth.constant;
    buffer.data[base + INSTANCE_FIELD.sr] = strokeColor.field ? strokeColor.field.r[i] : strokeColor.r;
    buffer.data[base + INSTANCE_FIELD.sg] = strokeColor.field ? strokeColor.field.g[i] : strokeColor.g;
    buffer.data[base + INSTANCE_FIELD.sb] = strokeColor.field ? strokeColor.field.b[i] : strokeColor.b;
    buffer.data[base + INSTANCE_FIELD.p0] = shapeId;
    buffer.data[base + INSTANCE_FIELD.p1] = shapeParam;

    buffer.drawOrder[drawn] = drawn;
    drawn += 1;
  }

  buffer.count = drawn;
  return buffer;
}

/**
 * Write the canvas background as one instance record (§4.8).
 *
 * The renderer's clear color is the app's surround, so the document background
 * has to be drawn: a single square over the whole canvas, as instance 0. Returns
 * false when the background is transparent and nothing should be written.
 */
export function writeBackground(project: Project, data: Float32Array, index = 0): boolean {
  const background = project.canvas.background;
  if (background === 'transparent') return false;

  const base = index * INSTANCE_STRIDE;
  if (base + INSTANCE_STRIDE > data.length) return false;

  data[base + INSTANCE_FIELD.x] = project.canvas.width / 2;
  data[base + INSTANCE_FIELD.y] = project.canvas.height / 2;
  data[base + INSTANCE_FIELD.sx] = project.canvas.width;
  data[base + INSTANCE_FIELD.sy] = project.canvas.height;
  data[base + INSTANCE_FIELD.rot] = 0;
  data[base + INSTANCE_FIELD.r] = background.r;
  data[base + INSTANCE_FIELD.g] = background.g;
  data[base + INSTANCE_FIELD.b] = background.b;
  data[base + INSTANCE_FIELD.a] = background.a === undefined ? 1 : background.a;
  data[base + INSTANCE_FIELD.setIndex] = 0;
  data[base + INSTANCE_FIELD.strokeW] = 0;
  data[base + INSTANCE_FIELD.sr] = 0;
  data[base + INSTANCE_FIELD.sg] = 0;
  data[base + INSTANCE_FIELD.sb] = 0;
  data[base + INSTANCE_FIELD.p0] = SHAPE_SQUARE;
  data[base + INSTANCE_FIELD.p1] = 0;
  return true;
}

/** How many instance records `writeBackground` needs: 0 or 1. */
export function backgroundInstanceCount(project: Project): number {
  return project.canvas.background === 'transparent' ? 0 : 1;
}

/* -------------------------------------------------------------------------- */
/* Property readers                                                          */
/* -------------------------------------------------------------------------- */

/** Exactly what `evaluate` needs from this file; see `EvalContext`. */
type ReadContext = EvalContext;

/** The value of a constant property as a number, whatever its stored type. */
function constantNumber(value: number | Color | boolean): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  // A colour constant read as a number: its lightness (§4.7).
  return brightnessOf({
    r: Float32Array.of(value.r),
    g: Float32Array.of(value.g),
    b: Float32Array.of(value.b),
  })[0];
}

function constantColor(value: number | Color | boolean): { r: number; g: number; b: number } {
  if (typeof value === 'number') return { r: value, g: value, b: value };
  if (typeof value === 'boolean') {
    const v = value ? 1 : 0;
    return { r: v, g: v, b: v };
  }
  return { r: value.r, g: value.g, b: value.b };
}

/** A colour field carries three arrays; a number field is one. */
function isColorField(field: Float32Array | ColorField): field is ColorField {
  return !(field instanceof Float32Array);
}

function numberSource(value: PropValue | undefined, fallback: number, ctx: ReadContext): NumberSource {
  if (!value) return { constant: fallback, field: null };
  // A constant is kept as a scalar: no array to allocate and no indexing in the loop.
  if (value.kind === 'const') return { constant: constantNumber(value.value), field: null };

  const field = evaluate(value.expr, ctx);
  if (isColorField(field)) {
    // A colour read where a number is needed goes through its lightness (§4.7).
    return { constant: 0, field: brightnessOf(field) };
  }
  return { constant: 0, field };
}

function colorSource(
  value: PropValue | undefined,
  fallback: { r: number; g: number; b: number },
  ctx: ReadContext,
): ColorSource {
  if (!value) return { ...fallback, field: null };
  if (value.kind === 'const') {
    const color = constantColor(value.value);
    return { r: color.r, g: color.g, b: color.b, field: null };
  }

  const field = evaluate(value.expr, ctx);
  if (isColorField(field)) return { r: 0, g: 0, b: 0, field };
  // A number read where a colour is needed: black → white, i.e. grayscale (§4.7).
  return { r: 0, g: 0, b: 0, field: { r: field, g: field, b: field } };
}

/** A `visible` property: a boolean, or a number drawn when it is above 0.5. */
function visibleSource(value: PropValue | undefined, ctx: ReadContext): NumberSource {
  if (!value) return { constant: 1, field: null };
  if (value.kind === 'const') return { constant: constantNumber(value.value), field: null };

  const field = evaluate(value.expr, ctx);
  if (isColorField(field)) return { constant: 0, field: brightnessOf(field) };
  return { constant: 0, field };
}

/* -------------------------------------------------------------------------- */
/* Glyphs                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The atlas ordering, or null when it is not ready yet (§4.6).
 *
 * An empty order counts as not ready: nothing to choose from, so nothing to draw.
 */
function glyphSet(
  choice: NumberSource,
  order: Int32Array | null,
  emptyTiles: Uint8Array | null,
): GlyphSet | null {
  if (!order || order.length === 0) return null;
  return { order, emptyTiles: emptyTiles && emptyTiles.length > 0 ? emptyTiles : null, choice, n: order.length };
}

/**
 * The atlas tile for one cell, or -1 when the cell draws nothing.
 *
 * `choice` 0–1 maps over the ordering: 0 is the least-ink tile, 1.0 the last
 * one, and anything outside 0–1 clamps to an end. A tile flagged blank in
 * `emptyTiles` is -1, because there is nothing to draw.
 */
function glyphTile(glyphs: GlyphSet, choice: number): number {
  const value = Number.isFinite(choice) ? choice : 0;
  const raw = Math.floor(value * glyphs.n);
  const rank = raw < 0 ? 0 : raw > glyphs.n - 1 ? glyphs.n - 1 : raw;
  const tile = glyphs.order[rank];
  if (tile < 0) return -1;
  const empty = glyphs.emptyTiles;
  if (empty && tile < empty.length && empty[tile] === 1) return -1;
  return tile;
}

/* -------------------------------------------------------------------------- */
/* Images                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The image of every cell, -1 where the cell draws nothing (§4.6, §4.7).
 *
 * - `match`: the nearest mean colour to the cell colour, with variety and
 *   dither (`matchImages`). The colours compared are the ones the cell shows:
 *   the centre square for `fill`, the whole image for `fit`.
 * - `choice`: the `choice` property, 0–1 over the set ordered by brightness or
 *   as imported, the same rule as a glyph set.
 */
function pickImages(
  content: ImageContent,
  set: ImageSetColors,
  cells: CellBuffer,
  samples: CellSamples,
  isDrawn: (i: number) => boolean,
  readChoice: () => NumberSource,
): Int32Array {
  const count = cells.count;
  const lab = content.fit === 'fit' ? set.labFit : set.labFill;
  const n = Math.min(set.count, Math.floor(lab.length / 3));

  if (content.pick === 'match') {
    const active = new Uint8Array(count);
    const target = { l: new Float32Array(count), a: new Float32Array(count), b: new Float32Array(count) };
    const scratch = makeOklab();
    for (let i = 0; i < count; i += 1) {
      if (!isDrawn(i)) continue;
      active[i] = 1;
      linearRgbToOklab(samples.r[i], samples.g[i], samples.b[i], scratch);
      target.l[i] = scratch.l;
      target.a[i] = scratch.a;
      target.b[i] = scratch.b;
    }
    return matchImages(cells, target, active, { count: n, lab }, {
      variety: content.variety,
      dither: content.matchDither,
    });
  }

  const lightness = new Float32Array(n);
  for (let image = 0; image < n; image += 1) lightness[image] = lab[image * 3];
  const order = imageOrder(lightness, content.order);
  const choice = readChoice();
  const chosen = new Int32Array(count).fill(-1);
  for (let i = 0; i < count; i += 1) {
    if (!isDrawn(i)) continue;
    const value = choice.field ? choice.field[i] : choice.constant;
    const raw = Math.floor((Number.isFinite(value) ? value : 0) * n);
    chosen[i] = order[raw < 0 ? 0 : raw > n - 1 ? n - 1 : raw];
  }
  return chosen;
}

/* -------------------------------------------------------------------------- */
/* Shapes                                                                    */
/* -------------------------------------------------------------------------- */

interface ShapeChoice {
  id: number;
  param: NumberSource;
}

function shapeFor(layer: Layer, readNumber: (id: PropertyId, fallback: number) => NumberSource): ShapeChoice {
  const content = layer.content;
  const kind = content.type === 'shape' ? content.shape : null;

  switch (kind) {
    case 'circle':
      return { id: SHAPE_CIRCLE, param: { constant: 0, field: null } };
    case 'ring':
      return { id: SHAPE_RING, param: readNumber('thickness', DEFAULT_RING_THICKNESS) };
    case 'line':
      return { id: SHAPE_LINE, param: readNumber('thickness', DEFAULT_LINE_THICKNESS) };
    case 'square':
      return { id: SHAPE_SQUARE, param: { constant: 0, field: null } };
    default:
      // roundedSquare, ellipse, cross, triangle, diamond, star, polygon, and the
      // content types that are not built yet: a filled square for now.
      return { id: SHAPE_SQUARE, param: { constant: 0, field: null } };
  }
}
