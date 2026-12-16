/**
 * Instance buffer: one record per drawn cell, interleaved as floats.
 *
 * See rework-plan.md §7.2. The layout is fixed and shared by the CPU writers
 * (bindings stage) and the GPU reader (renderer), so the attribute pointers in
 * the shader are derived from these offsets instead of being hand-written.
 *
 * Units:
 * - x, y        center of the instance, output units (y grows downward).
 * - sx, sy      full width and height, output units.
 * - rot         rotation in radians, clockwise on screen (y down).
 * - r, g, b, a  straight (non-premultiplied) color, 0..1.
 * - setIndex    glyph atlas tile, or image-set layer; unused by plain shapes.
 * - strokeW     stroke width in output units; 0 = filled.
 * - sr, sg, sb  stroke color, straight, 0..1.
 * - p0, p1      shape id and one spare parameter (see SHAPE_*).
 */

/** Floats per instance. */
export const INSTANCE_STRIDE = 16;

/** Float slot of each field inside one instance record. */
export const INSTANCE_FIELD = {
  x: 0,
  y: 1,
  sx: 2,
  sy: 3,
  rot: 4,
  r: 5,
  g: 6,
  b: 7,
  a: 8,
  setIndex: 9,
  strokeW: 10,
  sr: 11,
  sg: 12,
  sb: 13,
  p0: 14,
  p1: 15,
} as const;

/** Byte offset of each field, for `vertexAttribPointer`. */
export const INSTANCE_BYTE_OFFSET = {
  x: INSTANCE_FIELD.x * 4,
  y: INSTANCE_FIELD.y * 4,
  sx: INSTANCE_FIELD.sx * 4,
  sy: INSTANCE_FIELD.sy * 4,
  rot: INSTANCE_FIELD.rot * 4,
  r: INSTANCE_FIELD.r * 4,
  g: INSTANCE_FIELD.g * 4,
  b: INSTANCE_FIELD.b * 4,
  a: INSTANCE_FIELD.a * 4,
  setIndex: INSTANCE_FIELD.setIndex * 4,
  strokeW: INSTANCE_FIELD.strokeW * 4,
  sr: INSTANCE_FIELD.sr * 4,
  sg: INSTANCE_FIELD.sg * 4,
  sb: INSTANCE_FIELD.sb * 4,
  p0: INSTANCE_FIELD.p0 * 4,
  p1: INSTANCE_FIELD.p1 * 4,
} as const;

/** Size of one instance record in bytes. */
export const INSTANCE_BYTE_STRIDE = INSTANCE_STRIDE * 4;

/**
 * Shape ids carried in `p0`, and the meaning of `p1` for each.
 *
 * | id | shape  | `p1`                                        |
 * |----|--------|---------------------------------------------|
 * | 0  | square | unused                                      |
 * | 1  | circle | unused                                      |
 * | 2  | ring   | thickness, a fraction of the outer radius    |
 * | 3  | line   | thickness, a fraction of `sy`                |
 * | 4  | glyph  | unused; the atlas tile is `setIndex`         |
 * | 5  | image, fill | tint amount 0–1; the layer is `setIndex` |
 * | 6  | image, fit  | tint amount 0–1; the layer is `setIndex` |
 * | 7  | rounded square | roundness 0–1: corner radius as a fraction of half the short side |
 * | 8  | ellipse | unused: a circle stretched to the box   |
 * | 9  | cross  | arm thickness 0–1, a fraction of the half short side |
 * | 10 | triangle | unused: isosceles, apex up, fills the box |
 * | 11 | diamond | unused: rhombus through the edge midpoints |
 * | 12 | star   | integer part: points 3–12; fraction: inner radius ratio 0.05–0.95 |
 * | 13 | polygon | sides 3–12: regular polygon inscribed in the box |
 *
 * `fill` crops the image to the cell; `fit` shows all of it inside the cell.
 * The mapping from a content shape to these ids and parameters is in `shapes.ts`.
 */
export const SHAPE_SQUARE = 0;
export const SHAPE_CIRCLE = 1;
export const SHAPE_RING = 2;
export const SHAPE_LINE = 3;
export const SHAPE_GLYPH = 4;
export const SHAPE_IMAGE_FILL = 5;
export const SHAPE_IMAGE_FIT = 6;
export const SHAPE_ROUNDED_SQUARE = 7;
export const SHAPE_ELLIPSE = 8;
export const SHAPE_CROSS = 9;
export const SHAPE_TRIANGLE = 10;
export const SHAPE_DIAMOND = 11;
export const SHAPE_STAR = 12;
export const SHAPE_POLYGON = 13;

export type ShapeId =
  | typeof SHAPE_SQUARE
  | typeof SHAPE_CIRCLE
  | typeof SHAPE_RING
  | typeof SHAPE_LINE
  | typeof SHAPE_ROUNDED_SQUARE
  | typeof SHAPE_ELLIPSE
  | typeof SHAPE_CROSS
  | typeof SHAPE_TRIANGLE
  | typeof SHAPE_DIAMOND
  | typeof SHAPE_STAR
  | typeof SHAPE_POLYGON;

export interface InstanceBuffer {
  /** Number of valid instances. */
  count: number;
  /** Interleaved instance records, `count * INSTANCE_STRIDE` floats in use. */
  data: Float32Array;
  /** Optional back-to-front order; ignored by the renderer for now. */
  drawOrder: Uint32Array;
}

/** Allocates an empty buffer with room for `capacity` instances. */
export function createInstanceBuffer(capacity: number): InstanceBuffer {
  const count = Math.max(0, Math.floor(capacity));
  return {
    count: 0,
    data: new Float32Array(count * INSTANCE_STRIDE),
    drawOrder: new Uint32Array(count),
  };
}

/** Floats `count` instances need. */
export function instanceFloatCount(count: number): number {
  return count * INSTANCE_STRIDE;
}

/** Clamps `count` to the floats actually present in `data`. */
export function clampInstanceCount(buffer: InstanceBuffer): number {
  const available = Math.floor(buffer.data.length / INSTANCE_STRIDE);
  if (!Number.isFinite(buffer.count)) return 0;
  return Math.max(0, Math.min(Math.floor(buffer.count), available));
}
