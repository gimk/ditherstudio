/**
 * The project document: the plain-JSON, versioned, undoable state of the app.
 *
 * Shape follows rework-plan.md §7.1 (project document) plus §4.5 (channel ids),
 * §4.6 (property ids and shapes) and §5.1 (function ids). Every field is optional
 * with a default on load — see normalize.ts — so old or partial files keep loading.
 */

/* -------------------------------------------------------------------------- */
/* Supporting value types                                                     */
/* -------------------------------------------------------------------------- */

export type Vec2 = { x: number; y: number };

/** sRGB, each component 0–1. */
export type Color = { r: number; g: number; b: number; a: number };

/** Fraction of the source image, 0–1 on both axes. */
export type NormalizedRect = { x: number; y: number; w: number; h: number };

export const ALL_BLEND_MODES = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'add',
  'difference',
] as const;

export type BlendMode = (typeof ALL_BLEND_MODES)[number];

export const ALL_SHAPE_KINDS = [
  'square',
  'roundedSquare',
  'circle',
  'ellipse',
  'ring',
  'line',
  'cross',
  'triangle',
  'diamond',
  'star',
  'polygon',
] as const;

export type ShapeKind = (typeof ALL_SHAPE_KINDS)[number];

export type FontRef = { family: string; assetId?: string };

/* -------------------------------------------------------------------------- */
/* Channel ids (§4.5)                                                         */
/* -------------------------------------------------------------------------- */

export const ALL_CHANNEL_IDS = [
  // Color
  'color',
  'red',
  'green',
  'blue',
  'alpha',
  // Perceptual (OKLab / OKLCH)
  'brightness',
  'darkness',
  'hue',
  'saturation',
  'chroma',
  // Ink
  'cyan',
  'magenta',
  'yellow',
  'black',
  // Structure
  'detail',
  'edge',
  'edgeAngle',
  // Position
  'x',
  'y',
  'row',
  'col',
  'index',
  'distanceToCenter',
  'angleToCenter',
  // Random
  'random',
  'noise',
  // Coverage
  'coverage',
] as const;

export type ChannelId = (typeof ALL_CHANNEL_IDS)[number];

/* -------------------------------------------------------------------------- */
/* Property ids (§4.6)                                                        */
/* -------------------------------------------------------------------------- */

export const ALL_PROPERTY_IDS = [
  'visible',
  'choice',
  'size',
  'width',
  'height',
  'rotation',
  'offsetX',
  'offsetY',
  'color',
  'tintAmount',
  'opacity',
  'strokeWidth',
  'strokeColor',
  'order',
  // Shape-specific
  'roundness',
  'thickness',
  'points',
  'innerRadius',
  'sides',
] as const;

export type PropertyId = (typeof ALL_PROPERTY_IDS)[number];

/* -------------------------------------------------------------------------- */
/* Function ids (§5.1)                                                        */
/* -------------------------------------------------------------------------- */

export const ALL_FUNCTION_IDS = [
  'invert',
  'map',
  'curve',
  'steps',
  'dither',
  'smooth',
  'contrast',
  'gamma',
  'mix',
  'min',
  'max',
  'avg',
  'clamp',
  'abs',
  'pow',
  'sin',
  'cos',
  'random',
  'noise',
  'gradient',
  'palette',
  'rgb',
  'hsl',
  'brightnessOf',
  'hueOf',
  'saturationOf',
] as const;

export type FunctionId = (typeof ALL_FUNCTION_IDS)[number];

/* -------------------------------------------------------------------------- */
/* Expressions                                                                */
/* -------------------------------------------------------------------------- */

export type BinaryOperator = '+' | '-' | '*' | '/' | '<' | '>' | 'and' | 'or';

/** The persisted form of every formula (link, derived channel, condition). */
export type Expr =
  | { op: 'num'; value: number }
  | { op: 'color'; value: Color }
  | { op: 'channel'; id: ChannelId }
  | { op: 'derived'; id: string }
  | { op: 'knob'; id: string }
  | {
      op: 'call';
      fn: FunctionId;
      args: Expr[];
      params?: Record<string, unknown>;
      /** Disabled steps pass their first argument through unchanged. */
      disabled?: boolean;
    }
  | { op: 'binary'; operator: BinaryOperator; a: Expr; b: Expr }
  | { op: 'if'; cond: Expr; then: Expr; else: Expr };

/* -------------------------------------------------------------------------- */
/* Source                                                                     */
/* -------------------------------------------------------------------------- */

export type FramingFit = 'contain' | 'cover' | 'stretch';

export interface FramingSpec {
  fit: FramingFit;
  scale: number;
  offsetX: number;
  offsetY: number;
  rotation: number;
  flipX: boolean;
  flipY: boolean;
}

export interface SourceSpec {
  kind: 'image'; // 'video' later
  assetId: string; // key into the local asset store (IndexedDB)
  crop?: NormalizedRect; // absent = full frame
  framing: FramingSpec;
}

/* -------------------------------------------------------------------------- */
/* Adjust (§4.2)                                                              */
/* -------------------------------------------------------------------------- */

export interface LevelsSpec {
  inLow: number;
  inHigh: number;
  gamma: number;
  outLow: number;
  outHigh: number;
}

/** Image-level tone and filters, applied before sampling. All fields optional. */
export interface AdjustSpec {
  exposure?: number;
  contrast?: number;
  gamma?: number;
  invert?: boolean;
  blur?: number;
  sharpen?: number;
  denoise?: number;
  saturation?: number;
  toneCurve?: [number, number][];
  levels?: LevelsSpec;
}

/* -------------------------------------------------------------------------- */
/* Canvas                                                                     */
/* -------------------------------------------------------------------------- */

export interface CanvasSpec {
  width: number; // output units
  height: number;
  background: Color | 'transparent';
}

/* -------------------------------------------------------------------------- */
/* Grid (§4.3)                                                                */
/* -------------------------------------------------------------------------- */

export interface GridCommon {
  rotation: number; // degrees
  offset: Vec2; // fraction of a cell
  jitter: number; // 0–1
  seed: number;
  outside: 'drop' | 'transparent';
}

export type GridPreset =
  | 'square'
  | 'rect'
  | 'hex'
  | 'brick'
  | 'diamond'
  | 'triangle'
  | 'radial'
  | 'scatter';

export type GridSpec =
  | ({ preset: 'square' | 'diamond'; columns: number } & GridCommon)
  | ({ preset: 'rect'; columns: number; aspect: number } & GridCommon)
  | ({
      preset: 'hex';
      columns: number;
      orientation: 'pointy' | 'flat';
    } & GridCommon)
  | ({ preset: 'brick'; columns: number; aspect: number; shift: number } & GridCommon)
  | ({ preset: 'triangle'; columns: number } & GridCommon)
  | ({
      preset: 'radial';
      rings: number;
      sectors: number;
      growSectors: boolean;
      center: Vec2;
    } & GridCommon)
  | ({ preset: 'scatter'; density: number } & GridCommon);

/* -------------------------------------------------------------------------- */
/* Sampling (§4.4)                                                            */
/* -------------------------------------------------------------------------- */

export type SamplingMode = 'area' | 'center' | 'gaussian' | 'min' | 'max';

export interface SamplingSpec {
  mode: SamplingMode;
  softness?: number; // gaussian only
}

/* -------------------------------------------------------------------------- */
/* Content (§4.6)                                                             */
/* -------------------------------------------------------------------------- */

export type ContentSpec =
  | { type: 'shape'; shape: ShapeKind }
  | { type: 'shapeSet'; shapes: ShapeKind[]; order: 'coverage' | 'manual' }
  | { type: 'glyphs'; chars: string; font: FontRef; order: 'coverage' | 'manual' }
  | {
      type: 'images';
      setId: string;
      fit: 'fill' | 'fit';
      order: 'brightness' | 'manual';
    };

export type ContentType = ContentSpec['type'];

/* -------------------------------------------------------------------------- */
/* Bindings (§4.7)                                                            */
/* -------------------------------------------------------------------------- */

export type PropValue =
  | { kind: 'const'; value: number | Color | boolean }
  | { kind: 'link'; expr: Expr };

/* -------------------------------------------------------------------------- */
/* Draw order (§4.8)                                                          */
/* -------------------------------------------------------------------------- */

export type DrawOrder =
  | { by: 'grid' | 'reverse' }
  | { by: 'random'; seed: number }
  | { by: 'value'; expr: Expr; descending: boolean };

/* -------------------------------------------------------------------------- */
/* Layer and project                                                          */
/* -------------------------------------------------------------------------- */

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  blend: BlendMode; // how this layer composites onto those below
  grid: GridSpec;
  sampling: SamplingSpec;
  content: ContentSpec;
  props: Partial<Record<PropertyId, PropValue>>; // absent = content default
  order: DrawOrder;
  innerBlend: BlendMode; // how this layer's own instances overlap
}

export interface DerivedChannel {
  id: string;
  name: string;
  expr: Expr;
}

export interface Knob {
  id: string;
  name: string;
  value: number;
  min: number;
  max: number;
}

export interface Project {
  version: 1;
  source: SourceSpec;
  adjust: AdjustSpec;
  canvas: CanvasSpec;
  knobs: Knob[];
  channels: DerivedChannel[]; // user-named formulas, shared by all layers
  layers: Layer[]; // v1 UI: exactly one
}
