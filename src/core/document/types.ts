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
  | {
      op: 'binary';
      operator: BinaryOperator;
      a: Expr;
      b: Expr;
      /** A disabled step passes `a` through unchanged, as a disabled call does. */
      disabled?: boolean;
    }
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

/**
 * Three-point levels, the way `applyLevels` and the levels widget already use
 * them: input points on the 0–255 scale, not 0–1.
 *
 * `mid` is where the input's midpoint is mapped, so mid < half of black–white
 * lightens and mid above it darkens. The engine clamps the ordering, so a
 * document that stores `black > white` still renders; the editor prevents it.
 */
export interface LevelsSpec {
  black: number; // 0–255
  mid: number; // 0–255
  white: number; // 0–255
}

/**
 * Image-level tone and filters, applied to the working image before sampling
 * (`rework-plan.md` §4.2). **Every field is optional and absent means neutral**,
 * so `adjust: {}` is the default and an old file keeps its look.
 *
 * Ranges are the ones the sliders and the tone maths use:
 *
 * - `brightness`, `contrast`, `shadows`, `highlights`, `saturation`: −100…100
 * - `blur`: 0–10, in working-image pixels at a 1024 px long edge (the radius is
 *   scaled with the image, so the look does not change with resolution)
 * - `sharpen`, `denoise`: 0–100
 * - `toneCurve`: control points in 0–1, both axes
 */
export interface AdjustSpec {
  brightness?: number;
  contrast?: number;
  /** Control points, `[x, y]` in 0–1. Under two points the curve is neutral. */
  toneCurve?: [number, number][];
  levels?: LevelsSpec;
  shadows?: number;
  highlights?: number;
  invert?: boolean;
  saturation?: number;
  blur?: number;
  sharpen?: number;
  denoise?: number;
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
      /** Asset id of the set's manifest (`src/assets/imageSets.ts`); '' = no set yet. */
      setId: string;
      fit: 'fill' | 'fit';
      order: 'brightness' | 'manual';
      /**
       * How a cell picks its image (§4.7):
       * - `match`: the image whose mean colour is nearest to the cell colour;
       * - `choice`: the `choice` property, 0–1 over the ordered set.
       */
      pick: 'match' | 'choice';
      /** `match` only, 0–1: penalty for the same image near itself. */
      variety: number;
      /** `match` only, 0–1: how much of the colour error diffuses to the neighbours. */
      matchDither: number;
    };

export type ContentType = ContentSpec['type'];

/* -------------------------------------------------------------------------- */
/* Bindings (§4.7)                                                            */
/* -------------------------------------------------------------------------- */

export type PropValue =
  | { kind: 'const'; value: number | Color | boolean }
  /**
   * `restore` is the fixed value the property had when it was linked, so
   * "Use a fixed value" brings it back instead of the content default.
   */
  | { kind: 'link'; expr: Expr; restore?: number | Color };

/* -------------------------------------------------------------------------- */
/* Draw order (§4.8)                                                          */
/* -------------------------------------------------------------------------- */

export type DrawOrder =
  | { by: 'grid' | 'reverse' }
  | { by: 'random'; seed: number }
  | { by: 'value'; expr: Expr; descending: boolean };

/* -------------------------------------------------------------------------- */
/* Grids, contents, flat render layer, and project                            */
/* -------------------------------------------------------------------------- */

export interface ContentLayer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  blend: BlendMode; // how it composites onto everything below it
  content: ContentSpec;
  props: Partial<Record<PropertyId, PropValue>>; // absent = content default
  order: DrawOrder;
  innerBlend: BlendMode; // how this content's own instances overlap
}

export interface GridLayer {
  id: string;
  name: string; // "Grid 1", "Grid 2"… by default
  visible: boolean; // hides all its contents
  grid: GridSpec;
  sampling: SamplingSpec;
  contents: ContentLayer[]; // bottom to top, at least 1
}

/** Flat render form produced by `flattenGrids(project)` for engine, renderer, exporters and inspect. */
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
  version: 2;
  source: SourceSpec;
  adjust: AdjustSpec;
  canvas: CanvasSpec;
  knobs: Knob[];
  channels: DerivedChannel[]; // user-named formulas, shared by all contents
  grids: GridLayer[]; // bottom to top, at least 1 grid with at least 1 content, max 8 contents total
}
