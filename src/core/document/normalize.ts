/**
 * Normalization: turn any input (old file, share link, hand-edited JSON, junk) into a
 * valid Project.
 *
 * Rule from rework-plan.md §7.1: plain JSON, versioned, every field optional with a
 * default. So:
 *  - deep-fill missing fields from the defaults,
 *  - drop unknown keys,
 *  - replace values of the wrong type with the default,
 *  - fall back to the default grid preset / content type for unknown ones,
 *  - give an empty layer list one default layer,
 *  - never throw. Non-object input gives the default project.
 */

import {
  ALL_BLEND_MODES,
  ALL_CHANNEL_IDS,
  ALL_FUNCTION_IDS,
  ALL_PROPERTY_IDS,
  ALL_SHAPE_KINDS,
} from './types';
import type {
  AdjustSpec,
  BlendMode,
  CanvasSpec,
  ChannelId,
  Color,
  ContentLayer,
  ContentSpec,
  ContentType,
  DerivedChannel,
  DrawOrder,
  Expr,
  FontRef,
  FunctionId,
  GridCommon,
  GridLayer,
  GridPreset,
  GridSpec,
  Knob,
  LevelsSpec,
  NormalizedRect,
  Project,
  PropValue,
  PropertyId,
  SamplingMode,
  SamplingSpec,
  ShapeKind,
  SourceSpec,
  Vec2,
} from './types';
import {
  createDefaultContent,
  createDefaultGrid,
  createDefaultProject,
  DEFAULT_COLUMNS,
  DEFAULT_GRID_COMMON,
  MAX_CONTENTS,
  newId,
} from './defaults';

/* -------------------------------------------------------------------------- */
/* Version and migrations                                                     */
/* -------------------------------------------------------------------------- */

export const CURRENT_VERSION = 2 as const;

/** Legacy v1 layer shape used only for `1 -> 2` migration. */
interface LegacyV1Layer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  blend: BlendMode;
  grid: GridSpec;
  gridFrom?: string;
  sampling: SamplingSpec;
  content: ContentSpec;
  props: Partial<Record<PropertyId, PropValue>>;
  order: DrawOrder;
  innerBlend: BlendMode;
}

function normalizeLegacyV1Layer(input: unknown): LegacyV1Layer | null {
  if (!isObj(input)) return null;
  const dGrid = createDefaultGrid();
  const dContent = createDefaultContent();
  const layer: LegacyV1Layer = {
    id: str(input.id, '') || newId(),
    name: str(input.name, 'Layer 1'),
    visible: bool(input.visible, dContent.visible),
    opacity: clamp01(num(input.opacity, dContent.opacity)),
    blend: blend(input.blend, dContent.blend),
    grid: normalizeGrid(input.grid),
    sampling: normalizeSampling(input.sampling),
    content: normalizeContent(input.content),
    props: input.props === undefined ? normalizeProps(dContent.props) : normalizeProps(input.props),
    order: normalizeOrder(input.order),
    innerBlend: blend(input.innerBlend, dContent.innerBlend),
  };
  if (typeof input.gridFrom === 'string' && input.gridFrom !== '') {
    layer.gridFrom = input.gridFrom;
  }
  void dGrid;
  return layer;
}

/**
 * Resolves `gridFrom` references across legacy v1 layers in place:
 * - drops `gridFrom` when the target does not exist or is the layer itself;
 * - follows chains to their root;
 * - breaks cycles by dropping `gridFrom` on the layer that closes the cycle.
 */
function normalizeLegacyGridFromLinks(layers: LegacyV1Layer[]): void {
  const byId = new Map<string, LegacyV1Layer>();
  for (const layer of layers) {
    if (!byId.has(layer.id)) byId.set(layer.id, layer);
  }

  for (const layer of layers) {
    if (!layer.gridFrom) continue;
    const visited = new Set<string>([layer.id]);
    let curr: LegacyV1Layer | undefined = layer;
    let root: LegacyV1Layer | undefined;

    while (curr?.gridFrom) {
      const target = byId.get(curr.gridFrom);
      if (!target) {
        if (curr === layer) delete layer.gridFrom;
        else root = curr;
        break;
      }
      if (visited.has(target.id)) {
        delete curr.gridFrom;
        root = curr === layer ? undefined : curr;
        break;
      }
      visited.add(target.id);
      curr = target;
      if (!curr.gridFrom) {
        root = curr;
        break;
      }
    }

    if (root && root.id !== layer.id) {
      layer.gridFrom = root.id;
    } else {
      delete layer.gridFrom;
    }
  }
}

function v1LayerToContent(layer: LegacyV1Layer): ContentLayer {
  return {
    id: layer.id,
    name: layer.name,
    visible: layer.visible,
    opacity: layer.opacity,
    blend: layer.blend,
    content: layer.content,
    props: layer.props,
    order: layer.order,
    innerBlend: layer.innerBlend,
  };
}

/**
 * Migrations, keyed by the version they migrate *from*.
 *
 * `1`: upgrades v1 flat `layers` (with optional `gridFrom`) into v2 `grids`,
 * where each grid holds one or more `contents`. Note: grouping `gridFrom`
 * layers into their root layer's grid can change the stack order of interleaved
 * old layers.
 */
export const MIGRATIONS: Record<number, (doc: Record<string, unknown>) => Record<string, unknown>> =
  {
    1: (doc) => {
      const rawLayers = Array.isArray(doc.layers) ? doc.layers : [];
      const legacyLayers: LegacyV1Layer[] = [];
      for (const raw of rawLayers) {
        const layer = normalizeLegacyV1Layer(raw);
        if (layer) legacyLayers.push(layer);
      }
      normalizeLegacyGridFromLinks(legacyLayers);

      const grids: GridLayer[] = [];
      const rootToGrid = new Map<string, GridLayer>();

      // Pass 1: every root layer (no `gridFrom`) starts a new grid.
      for (const layer of legacyLayers) {
        if (layer.gridFrom) continue;
        const grid: GridLayer = {
          id: newId(),
          name: `Grid ${grids.length + 1}`,
          visible: true,
          grid: layer.grid,
          sampling: layer.sampling,
          contents: [v1LayerToContent(layer)],
        };
        grids.push(grid);
        rootToGrid.set(layer.id, grid);
      }

      // Pass 2: layers with a valid `gridFrom` join their root layer's grid at the top.
      for (const layer of legacyLayers) {
        if (!layer.gridFrom) continue;
        const targetGrid = rootToGrid.get(layer.gridFrom);
        if (targetGrid) {
          targetGrid.contents.push(v1LayerToContent(layer));
        } else {
          const grid: GridLayer = {
            id: newId(),
            name: `Grid ${grids.length + 1}`,
            visible: true,
            grid: layer.grid,
            sampling: layer.sampling,
            contents: [v1LayerToContent(layer)],
          };
          grids.push(grid);
          rootToGrid.set(layer.id, grid);
        }
      }

      const next: Record<string, unknown> = { ...doc, version: 2, grids };
      delete next.layers;
      return next;
    },
  };

/** Run every migration from the file's version up to CURRENT_VERSION, best effort. */
function applyMigrations(doc: Record<string, unknown>): Record<string, unknown> {
  const raw = doc.version;
  let from: number;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    from = raw;
  } else if ('layers' in doc && !('grids' in doc)) {
    // Unversioned v1-shaped partial document.
    from = 1;
  } else {
    from = CURRENT_VERSION;
  }
  let out = doc;
  for (let v = from; v < CURRENT_VERSION; v += 1) {
    const migrate = MIGRATIONS[v];
    if (!migrate) continue;
    try {
      out = migrate(out);
    } catch {
      // A broken migration must not stop the file from loading.
      return doc;
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Primitive readers                                                          */
/* -------------------------------------------------------------------------- */

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(v: unknown, def: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : def;
}

function str(v: unknown, def: string): string {
  return typeof v === 'string' ? v : def;
}

function bool(v: unknown, def: boolean): boolean {
  return typeof v === 'boolean' ? v : def;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], def: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : def;
}

function isShapeKind(v: unknown): v is ShapeKind {
  return typeof v === 'string' && (ALL_SHAPE_KINDS as readonly string[]).includes(v);
}

function isChannelId(v: unknown): v is ChannelId {
  return typeof v === 'string' && (ALL_CHANNEL_IDS as readonly string[]).includes(v);
}

function isFunctionId(v: unknown): v is FunctionId {
  return typeof v === 'string' && (ALL_FUNCTION_IDS as readonly string[]).includes(v);
}

function isPropertyId(v: unknown): v is PropertyId {
  return typeof v === 'string' && (ALL_PROPERTY_IDS as readonly string[]).includes(v);
}

function isBlendMode(v: unknown): v is BlendMode {
  return typeof v === 'string' && (ALL_BLEND_MODES as readonly string[]).includes(v);
}

function blend(v: unknown, def: BlendMode): BlendMode {
  return isBlendMode(v) ? v : def;
}

function vec2(v: unknown, def: Vec2): Vec2 {
  const o = isObj(v) ? v : {};
  return { x: num(o.x, def.x), y: num(o.y, def.y) };
}

/** A colour; a value that is not an object with numeric r/g/b/a keeps the default. */
function color(v: unknown, def: Color): Color {
  if (!isObj(v)) return { ...def };
  return {
    r: num(v.r, def.r),
    g: num(v.g, def.g),
    b: num(v.b, def.b),
    a: num(v.a, def.a),
  };
}

const WHITE: Color = { r: 1, g: 1, b: 1, a: 1 };

/* -------------------------------------------------------------------------- */
/* Grid                                                                      */
/* -------------------------------------------------------------------------- */

const GRID_PRESETS = [
  'square',
  'rect',
  'hex',
  'brick',
  'diamond',
  'triangle',
  'radial',
  'scatter',
] as const;

const OUTSIDE_MODES = ['drop', 'transparent'] as const;
const HEX_ORIENTATIONS = ['pointy', 'flat'] as const;

export const DEFAULT_GRID_PRESET: GridPreset = 'square';

function gridCommon(o: Obj): GridCommon {
  const d = DEFAULT_GRID_COMMON;
  return {
    rotation: num(o.rotation, d.rotation),
    offset: vec2(o.offset, d.offset),
    jitter: num(o.jitter, d.jitter),
    seed: num(o.seed, d.seed),
    outside: oneOf(o.outside, OUTSIDE_MODES, d.outside),
  };
}

function columns(v: unknown): number {
  const n = num(v, DEFAULT_COLUMNS);
  return n >= 1 ? Math.round(n) : DEFAULT_COLUMNS;
}

/**
 * An unknown or missing preset falls back to the default preset ('square'); the other
 * parameters are still read, so a file with a typo in its preset keeps its column count.
 */
export function normalizeGrid(input: unknown): GridSpec {
  const o = isObj(input) ? input : {};
  const preset = oneOf(o.preset, GRID_PRESETS, DEFAULT_GRID_PRESET);
  const common = gridCommon(o);
  switch (preset) {
    case 'square':
    case 'diamond':
      return { preset, columns: columns(o.columns), ...common };
    case 'triangle':
      return { preset, columns: columns(o.columns), ...common };
    case 'rect':
      return { preset, columns: columns(o.columns), aspect: num(o.aspect, 1), ...common };
    case 'hex':
      return {
        preset,
        columns: columns(o.columns),
        orientation: oneOf(o.orientation, HEX_ORIENTATIONS, 'pointy'),
        ...common,
      };
    case 'brick':
      return {
        preset,
        columns: columns(o.columns),
        aspect: num(o.aspect, 1),
        shift: num(o.shift, 0.5),
        ...common,
      };
    case 'radial':
      return {
        preset,
        rings: Math.max(1, Math.round(num(o.rings, 8))),
        sectors: Math.max(1, Math.round(num(o.sectors, 16))),
        growSectors: bool(o.growSectors, false),
        center: vec2(o.center, { x: 0.5, y: 0.5 }),
        ...common,
      };
    case 'scatter':
      return { preset, density: num(o.density, 0.5), ...common };
  }
}

/* -------------------------------------------------------------------------- */
/* Sampling                                                                  */
/* -------------------------------------------------------------------------- */

const SAMPLING_MODES = ['area', 'center', 'gaussian', 'min', 'max'] as const;

export function normalizeSampling(input: unknown): SamplingSpec {
  const o = isObj(input) ? input : {};
  const spec: SamplingSpec = { mode: oneOf<SamplingMode>(o.mode, SAMPLING_MODES, 'area') };
  if (typeof o.softness === 'number' && Number.isFinite(o.softness)) spec.softness = o.softness;
  return spec;
}

/* -------------------------------------------------------------------------- */
/* Content                                                                   */
/* -------------------------------------------------------------------------- */

const CONTENT_TYPES = ['shape', 'shapeSet', 'glyphs', 'images'] as const;
const ABC_ORDERS = ['coverage', 'manual'] as const;
const IMAGE_ORDERS = ['brightness', 'manual'] as const;
const IMAGE_FITS = ['fill', 'fit'] as const;
const IMAGE_PICKS = ['match', 'choice'] as const;
/** Some variety by default: a mosaic of one tile repeated over a sky reads as a bug. */
export const DEFAULT_IMAGE_VARIETY = 0.3;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Default glyph set for a new `glyphs` content, dark to light. */
export const DEFAULT_GLYPH_CHARS = ' .:-=+*#%@';

function normalizeFont(input: unknown): FontRef {
  const o = isObj(input) ? input : {};
  const family = str(o.family, 'monospace');
  return typeof o.assetId === 'string' ? { family, assetId: o.assetId } : { family };
}

/** An unknown or missing content type falls back to the default one (a filled square). */
export function normalizeContent(input: unknown): ContentSpec {
  const o = isObj(input) ? input : {};
  const type: ContentType = oneOf(o.type, CONTENT_TYPES, 'shape');
  switch (type) {
    case 'shape':
      return { type, shape: oneOf<ShapeKind>(o.shape, ALL_SHAPE_KINDS, 'square') };
    case 'shapeSet': {
      const shapes = Array.isArray(o.shapes) ? o.shapes.filter(isShapeKind) : [];
      return {
        type,
        shapes: shapes.length > 0 ? shapes : ['square'],
        order: oneOf(o.order, ABC_ORDERS, 'coverage'),
      };
    }
    case 'glyphs':
      return {
        type,
        chars: str(o.chars, DEFAULT_GLYPH_CHARS),
        font: normalizeFont(o.font),
        order: oneOf(o.order, ABC_ORDERS, 'coverage'),
      };
    case 'images':
      return {
        type,
        setId: str(o.setId, ''),
        fit: oneOf(o.fit, IMAGE_FITS, 'fill'),
        order: oneOf(o.order, IMAGE_ORDERS, 'brightness'),
        pick: oneOf(o.pick, IMAGE_PICKS, 'match'),
        variety: clamp01(num(o.variety, DEFAULT_IMAGE_VARIETY)),
        matchDither: clamp01(num(o.matchDither, 0)),
      };
  }
}

/* -------------------------------------------------------------------------- */
/* Expressions                                                               */
/* -------------------------------------------------------------------------- */

const BINARY_OPERATORS = ['+', '-', '*', '/', '<', '>', 'and', 'or'] as const;

/** Returns null when the node cannot be salvaged (the caller then drops the binding). */
export function normalizeExpr(input: unknown): Expr | null {
  if (!isObj(input)) return null;
  switch (input.op) {
    case 'num':
      return typeof input.value === 'number' && Number.isFinite(input.value)
        ? { op: 'num', value: input.value }
        : null;
    case 'color':
      return isObj(input.value) ? { op: 'color', value: color(input.value, WHITE) } : null;
    case 'channel':
      return isChannelId(input.id) ? { op: 'channel', id: input.id } : null;
    case 'derived':
      return typeof input.id === 'string' ? { op: 'derived', id: input.id } : null;
    case 'knob':
      return typeof input.id === 'string' ? { op: 'knob', id: input.id } : null;
    case 'call': {
      if (!isFunctionId(input.fn) || !Array.isArray(input.args)) return null;
      const args: Expr[] = [];
      for (const raw of input.args) {
        const arg = normalizeExpr(raw);
        if (!arg) return null;
        args.push(arg);
      }
      const out: Expr = { op: 'call', fn: input.fn, args };
      if (isObj(input.params)) out.params = { ...input.params };
      if (typeof input.disabled === 'boolean') out.disabled = input.disabled;
      return out;
    }
    case 'binary': {
      if (typeof input.operator !== 'string') return null;
      if (!(BINARY_OPERATORS as readonly string[]).includes(input.operator)) return null;
      const a = normalizeExpr(input.a);
      const b = normalizeExpr(input.b);
      if (!a || !b) return null;
      const out: Expr = {
        op: 'binary',
        operator: input.operator as (typeof BINARY_OPERATORS)[number],
        a,
        b,
      };
      if (typeof input.disabled === 'boolean') out.disabled = input.disabled;
      return out;
    }
    case 'if': {
      const cond = normalizeExpr(input.cond);
      const then = normalizeExpr(input.then);
      const otherwise = normalizeExpr(input.else);
      if (!cond || !then || !otherwise) return null;
      return { op: 'if', cond, then, else: otherwise };
    }
    default:
      return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Props and draw order                                                      */
/* -------------------------------------------------------------------------- */

function normalizePropValue(input: unknown): PropValue | null {
  if (!isObj(input)) return null;
  if (input.kind === 'const') {
    const v = input.value;
    if (typeof v === 'number' && Number.isFinite(v)) return { kind: 'const', value: v };
    if (typeof v === 'boolean') return { kind: 'const', value: v };
    if (isObj(v)) return { kind: 'const', value: color(v, WHITE) };
    return null;
  }
  if (input.kind === 'link') {
    const expr = normalizeExpr(input.expr);
    if (!expr) return null;
    const r = input.restore;
    if (typeof r === 'number' && Number.isFinite(r)) return { kind: 'link', expr, restore: r };
    if (isObj(r)) return { kind: 'link', expr, restore: color(r, WHITE) };
    return { kind: 'link', expr };
  }
  return null;
}

/**
 * Only the known property ids survive; a malformed binding is dropped, which means
 * "use the content default" (§4.6). Nothing is filled in for absent properties.
 */
export function normalizeProps(input: unknown): Partial<Record<PropertyId, PropValue>> {
  const out: Partial<Record<PropertyId, PropValue>> = {};
  if (!isObj(input)) return out;
  for (const key of Object.keys(input)) {
    if (!isPropertyId(key)) continue;
    const value = normalizePropValue(input[key]);
    if (value) out[key] = value;
  }
  return out;
}

const DRAW_ORDERS = ['grid', 'reverse', 'random', 'value'] as const;

export function normalizeOrder(input: unknown): DrawOrder {
  const o = isObj(input) ? input : {};
  const by = oneOf(o.by, DRAW_ORDERS, 'grid');
  if (by === 'random') return { by, seed: num(o.seed, DEFAULT_GRID_COMMON.seed) };
  if (by === 'value') {
    const expr = normalizeExpr(o.expr);
    if (!expr) return { by: 'grid' };
    return { by, expr, descending: bool(o.descending, true) };
  }
  return { by };
}

/* -------------------------------------------------------------------------- */
/* Source, adjust, canvas, knobs, channels, layers                            */
/* -------------------------------------------------------------------------- */

const FRAMING_FITS = ['contain', 'cover', 'stretch'] as const;

function normalizeRect(input: unknown): NormalizedRect | null {
  if (!isObj(input)) return null;
  const out: NormalizedRect = {
    x: num(input.x, 0),
    y: num(input.y, 0),
    w: num(input.w, 1),
    h: num(input.h, 1),
  };
  return out;
}

export function normalizeSource(input: unknown): SourceSpec {
  const d = createDefaultProject().source;
  const o = isObj(input) ? input : {};
  const f = isObj(o.framing) ? o.framing : {};
  const source: SourceSpec = {
    kind: 'image',
    assetId: str(o.assetId, d.assetId),
    framing: {
      fit: oneOf(f.fit, FRAMING_FITS, d.framing.fit),
      scale: num(f.scale, d.framing.scale),
      offsetX: num(f.offsetX, d.framing.offsetX),
      offsetY: num(f.offsetY, d.framing.offsetY),
      rotation: num(f.rotation, d.framing.rotation),
      flipX: bool(f.flipX, d.framing.flipX),
      flipY: bool(f.flipY, d.framing.flipY),
    },
  };
  const crop = normalizeRect(o.crop);
  if (crop) source.crop = crop;
  return source;
}

/**
 * Every adjustable number with the range its slider covers (`AdjustSpec`).
 *
 * Clamping here rather than at render time is what keeps `adjust` a value that
 * is either absent or usable: a hand-edited file with `brightness: 4000` becomes
 * 100, not a slider pinned past its end while the document disagrees with it.
 */
type AdjustNumberKey =
  | 'brightness'
  | 'contrast'
  | 'shadows'
  | 'highlights'
  | 'saturation'
  | 'blur'
  | 'sharpen'
  | 'denoise';

const ADJUST_RANGES: ReadonlyArray<readonly [AdjustNumberKey, number, number]> = [
  ['brightness', -100, 100],
  ['contrast', -100, 100],
  ['shadows', -100, 100],
  ['highlights', -100, 100],
  ['saturation', -100, 100],
  ['blur', 0, 10],
  ['sharpen', 0, 100],
  ['denoise', 0, 100],
];

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function isPoint(v: unknown): v is [number, number] {
  return (
    Array.isArray(v) &&
    v.length === 2 &&
    typeof v[0] === 'number' &&
    Number.isFinite(v[0]) &&
    typeof v[1] === 'number' &&
    Number.isFinite(v[1])
  );
}

/**
 * Levels as `applyLevels` and the levels widget read them: three 0–255 points.
 *
 * The ordering is repaired rather than rejected — black swaps with white when
 * they cross, and mid is pushed between them — because the tone maths would
 * otherwise silently invert the image on a file that was only mistyped. A
 * missing mid defaults to the midpoint of the other two, not to 128: on a
 * stretched range 128 is not the middle, and the gamma would jump.
 */
export function normalizeLevels(input: unknown): LevelsSpec {
  const o = isObj(input) ? input : {};
  let black = clamp(num(o.black, 0), 0, 255);
  let white = clamp(num(o.white, 255), 0, 255);
  if (black > white) {
    const swap = black;
    black = white;
    white = swap;
  }
  const mid = clamp(num(o.mid, (black + white) / 2), black, white);
  return { black, mid, white };
}

export function normalizeAdjust(input: unknown): AdjustSpec {
  const o = isObj(input) ? input : {};
  const out: AdjustSpec = {};
  for (const [key, min, max] of ADJUST_RANGES) {
    const v = o[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = clamp(v, min, max);
  }
  if (typeof o.invert === 'boolean') out.invert = o.invert;
  if (Array.isArray(o.toneCurve)) {
    // Clamped to the 0–1 box the curve editor draws in, sorted so the spline
    // reads the points in the order it expects. A single control point is kept:
    // it means "flat", which is a legitimate curve, and dropping it would make
    // the section snap back to neutral on reload.
    const points = o.toneCurve
      .filter(isPoint)
      .map((p): [number, number] => [clamp(p[0], 0, 1), clamp(p[1], 0, 1)])
      .sort((a, b) => a[0] - b[0]);
    if (points.length > 0) out.toneCurve = points;
  }
  if (isObj(o.levels)) out.levels = normalizeLevels(o.levels);
  return out;
}

export function normalizeCanvas(input: unknown): CanvasSpec {
  const d = createDefaultProject().canvas;
  const defBackground: Color = typeof d.background === 'string' ? WHITE : d.background;
  const o = isObj(input) ? input : {};
  const background: Color | 'transparent' =
    o.background === 'transparent' ? 'transparent' : color(o.background, defBackground);
  return {
    width: num(o.width, d.width),
    height: num(o.height, d.height),
    background,
  };
}

export function normalizeKnobs(input: unknown): Knob[] {
  if (!Array.isArray(input)) return [];
  const out: Knob[] = [];
  for (const raw of input) {
    if (!isObj(raw)) continue;
    const id = str(raw.id, '') || newId();
    out.push({
      id,
      name: str(raw.name, id),
      value: num(raw.value, 0),
      min: num(raw.min, 0),
      max: num(raw.max, 1),
    });
  }
  return out;
}

export function normalizeChannels(input: unknown): DerivedChannel[] {
  if (!Array.isArray(input)) return [];
  const out: DerivedChannel[] = [];
  for (const raw of input) {
    if (!isObj(raw)) continue;
    const expr = normalizeExpr(raw.expr);
    if (!expr) continue;
    const id = str(raw.id, '') || newId();
    out.push({ id, name: str(raw.name, id), expr });
  }
  return out;
}

export function normalizeContentLayer(input: unknown): ContentLayer | null {
  if (!isObj(input)) return null;
  const d = createDefaultContent();
  return {
    id: str(input.id, '') || newId(),
    name: str(input.name, d.name),
    visible: bool(input.visible, d.visible),
    opacity: clamp01(num(input.opacity, d.opacity)),
    blend: blend(input.blend, d.blend),
    content: normalizeContent(input.content),
    props: input.props === undefined ? normalizeProps(d.props) : normalizeProps(input.props),
    order: normalizeOrder(input.order),
    innerBlend: blend(input.innerBlend, d.innerBlend),
  };
}

export function normalizeGridLayer(input: unknown, fallbackIndex: number = 1): GridLayer | null {
  if (!isObj(input)) return null;
  const d = createDefaultGrid();
  const rawContents = Array.isArray(input.contents) ? input.contents : [];
  const contents: ContentLayer[] = [];
  for (const raw of rawContents) {
    const c = normalizeContentLayer(raw);
    if (c) contents.push(c);
  }
  return {
    id: str(input.id, '') || newId(),
    name: str(input.name, `Grid ${fallbackIndex}`),
    visible: bool(input.visible, d.visible),
    grid: normalizeGrid(input.grid),
    sampling: normalizeSampling(input.sampling),
    contents: contents.length > 0 ? contents : [createDefaultContent()],
  };
}

export function normalizeGrids(input: unknown): GridLayer[] {
  const out: GridLayer[] = [];
  if (Array.isArray(input)) {
    for (const raw of input) {
      const grid = normalizeGridLayer(raw, out.length + 1);
      if (grid) out.push(grid);
    }
  }
  if (out.length === 0) return [createDefaultGrid()];

  // Enforce the MAX_CONTENTS limit across the whole project.
  let remaining = MAX_CONTENTS;
  const capped: GridLayer[] = [];
  for (const grid of out) {
    if (remaining <= 0) break;
    if (grid.contents.length <= remaining) {
      capped.push(grid);
      remaining -= grid.contents.length;
    } else {
      capped.push({ ...grid, contents: grid.contents.slice(0, remaining) });
      remaining = 0;
    }
  }
  return capped.length > 0 ? capped : [createDefaultGrid()];
}

/* -------------------------------------------------------------------------- */
/* Project                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Turn anything into a valid Project. Never throws; a non-object gives the default
 * project. Unknown top-level keys are dropped, and `version` is always the current one
 * (a file from a newer version is still loaded best effort).
 */
export function normalizeProject(input: unknown): Project {
  if (!isObj(input)) return createDefaultProject();
  const doc = applyMigrations(input);
  return {
    version: CURRENT_VERSION,
    source: normalizeSource(doc.source),
    adjust: normalizeAdjust(doc.adjust),
    canvas: normalizeCanvas(doc.canvas),
    knobs: normalizeKnobs(doc.knobs),
    channels: normalizeChannels(doc.channels),
    grids: normalizeGrids(doc.grids),
  };
}
