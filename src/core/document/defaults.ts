/**
 * Default values for the project document.
 *
 * The default layer is the "pixelate" recipe from rework-plan.md §0: a square grid
 * of filled squares whose colour is read from the sampled cell colour.
 */

import type {
  CanvasSpec,
  ContentLayer,
  FramingSpec,
  GridCommon,
  GridLayer,
  Project,
  PropValue,
  PropertyId,
  SourceSpec,
} from './types';

export const MAX_CONTENTS = 8;

export const DEFAULT_GRID_COMMON: GridCommon = {
  rotation: 0,
  offset: { x: 0, y: 0 },
  jitter: 0,
  seed: 1,
  outside: 'drop',
};

export const DEFAULT_COLUMNS = 80;

export const DEFAULT_FRAMING: FramingSpec = {
  fit: 'contain',
  scale: 1,
  offsetX: 0,
  offsetY: 0,
  rotation: 0,
  flipX: false,
  flipY: false,
};

export const DEFAULT_SOURCE: SourceSpec = {
  kind: 'image',
  assetId: '',
  framing: { ...DEFAULT_FRAMING },
};

export const DEFAULT_CANVAS: CanvasSpec = {
  width: 1200,
  height: 800,
  background: { r: 0, g: 0, b: 0, a: 1 },
};

/** A short random id: 8 chars, from crypto.randomUUID when available. */
export function newId(): string {
  const c: Crypto | undefined = typeof globalThis === 'undefined' ? undefined : globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID().replace(/-/g, '').slice(0, 8);
  return Math.random().toString(36).slice(2, 10);
}

/** The default layer's props: a colour link on the raw colour channel (pixelate). */
export function defaultProps(): Partial<Record<PropertyId, PropValue>> {
  return { color: { kind: 'link', expr: { op: 'channel', id: 'color' } } };
}

export function createDefaultContent(
  id: string = newId(),
  name: string = 'Content 1',
): ContentLayer {
  return {
    id,
    name,
    visible: true,
    opacity: 1,
    blend: 'normal',
    content: { type: 'shape', shape: 'square' },
    props: defaultProps(),
    order: { by: 'grid' },
    innerBlend: 'normal',
  };
}

export function createDefaultGrid(
  id: string = newId(),
  name: string = 'Grid 1',
): GridLayer {
  return {
    id,
    name,
    visible: true,
    grid: { preset: 'square', columns: DEFAULT_COLUMNS, ...DEFAULT_GRID_COMMON },
    sampling: { mode: 'area' },
    contents: [createDefaultContent()],
  };
}

export function createDefaultProject(): Project {
  return {
    version: 2,
    source: { ...DEFAULT_SOURCE, framing: { ...DEFAULT_FRAMING } },
    adjust: {},
    canvas: { ...DEFAULT_CANVAS, background: { r: 0, g: 0, b: 0, a: 1 } },
    knobs: [],
    channels: [],
    grids: [createDefaultGrid()],
  };
}
