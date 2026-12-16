import { describe, expect, it } from 'vitest';

import { createDefaultLayer, createDefaultProject, DEFAULT_GRID_COMMON } from '../../core/document/defaults';
import type { Layer, Project } from '../../core/document/types';
import { layerSummary } from './layerSummary';

/** A project that holds exactly the given layers, bottom to top. */
function projectWith(...layers: Layer[]): Project {
  return { ...createDefaultProject(), layers };
}

/** The default layer with a few fields replaced. */
function layer(patch: Partial<Layer> & { id: string }): Layer {
  return { ...createDefaultLayer(patch.id), ...patch };
}

describe('layerSummary', () => {
  it('names the shape, the grid with its count and a linked size', () => {
    const target = layer({
      id: 'a',
      content: { type: 'shape', shape: 'circle' },
      props: { size: { kind: 'link', expr: { op: 'channel', id: 'cyan' } } },
    });

    expect(layerSummary(target, projectWith(target))).toBe('Circle · Square 80 · size ← cyan');
  });

  it('says Glyphs for a glyph set, with the preset count, and skips other links', () => {
    const target = layer({
      id: 'a',
      content: { type: 'glyphs', chars: ' .:-=+*#%@', font: { family: 'JuliaMono' }, order: 'coverage' },
      grid: { preset: 'hex', columns: 60, orientation: 'pointy', ...DEFAULT_GRID_COMMON },
      // A number link is not a plain channel: the summary says nothing about it.
      props: { size: { kind: 'link', expr: { op: 'num', value: 0.5 } } },
    });

    expect(layerSummary(target, projectWith(target))).toBe('Glyphs · Hex 60');
  });

  it('shares the grid of another layer by name', () => {
    const base = layer({ id: 'base', name: 'Inks' });
    const sharing = layer({
      id: 'top',
      name: 'Dots',
      content: { type: 'shape', shape: 'diamond' },
      gridFrom: 'base',
      props: {},
    });

    expect(layerSummary(sharing, projectWith(base, sharing))).toBe('Diamond · grid of Inks');
  });

  it('falls back to its own grid when the shared layer is gone', () => {
    const orphan = layer({
      id: 'top',
      content: { type: 'shape', shape: 'roundedSquare' },
      gridFrom: 'deleted',
      props: {},
    });

    expect(layerSummary(orphan, projectWith(orphan))).toBe('Rounded square · Square 80');
  });

  it('says Radial with no count, and Shapes for a shape set', () => {
    const target = layer({
      id: 'radial',
      content: { type: 'shapeSet', shapes: ['circle', 'star'], order: 'manual' },
      grid: {
        preset: 'radial',
        rings: 8,
        sectors: 16,
        growSectors: false,
        center: { x: 0.5, y: 0.5 },
        ...DEFAULT_GRID_COMMON,
      },
      props: {},
    });

    expect(layerSummary(target, projectWith(target))).toBe('Shapes · Radial');
  });

  it('says Scatter with no count', () => {
    const target = layer({
      id: 'scatter',
      grid: { preset: 'scatter', density: 0.5, ...DEFAULT_GRID_COMMON },
    });

    expect(layerSummary(target, projectWith(target))).toBe('Square · Scatter');
  });

  it('says Images for an image set', () => {
    const target = layer({
      id: 'images',
      content: {
        type: 'images',
        setId: 'set-1',
        fit: 'fill',
        order: 'brightness',
        pick: 'match',
        variety: 0,
        matchDither: 0.5,
      },
      props: {},
    });

    expect(layerSummary(target, projectWith(target))).toBe('Images · Square 80');
  });
});
