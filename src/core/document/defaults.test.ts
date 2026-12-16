import { describe, expect, it } from 'vitest';

import {
  createDefaultContent,
  createDefaultGrid,
  createDefaultProject,
  DEFAULT_GRID_COMMON,
  newId,
} from './defaults';
import { flattenGrids } from './flatten';
import { normalizeProject } from './normalize';
import { ALL_BLEND_MODES, ALL_CHANNEL_IDS, ALL_PROPERTY_IDS } from './types';

describe('default project', () => {
  it('matches the document types', () => {
    const project = createDefaultProject();

    expect(project.version).toBe(2);
    expect(project.source).toEqual({
      kind: 'image',
      assetId: '',
      framing: {
        fit: 'contain',
        scale: 1,
        offsetX: 0,
        offsetY: 0,
        rotation: 0,
        flipX: false,
        flipY: false,
      },
    });
    expect(project.adjust).toEqual({});
    expect(project.canvas).toEqual({ width: 1200, height: 800, background: { r: 0, g: 0, b: 0, a: 1 } });
    expect(project.knobs).toEqual([]);
    expect(project.channels).toEqual([]);
    expect(project.grids).toHaveLength(1);

    const [grid] = project.grids;
    expect(grid.id).toMatch(/^[a-z0-9]{8}$/);
    expect(grid.name).toBe('Grid 1');
    expect(grid.visible).toBe(true);
    expect(grid.grid).toEqual({ preset: 'square', columns: 80, ...DEFAULT_GRID_COMMON });
    expect(grid.sampling).toEqual({ mode: 'area' });
    expect(grid.contents).toHaveLength(1);

    const [content] = grid.contents;
    expect(content.id).toMatch(/^[a-z0-9]{8}$/);
    expect(content.name).toBe('Content 1');
    expect(content.visible).toBe(true);
    expect(content.opacity).toBe(1);
    expect(content.blend).toBe('normal');
    expect(content.innerBlend).toBe('normal');
    expect(content.content).toEqual({ type: 'shape', shape: 'square' });
    expect(content.props).toEqual({ color: { kind: 'link', expr: { op: 'channel', id: 'color' } } });
    expect(content.order).toEqual({ by: 'grid' });
  });

  it('has an id in the id tables and a known blend mode', () => {
    const [content] = createDefaultProject().grids[0].contents;
    expect(ALL_BLEND_MODES).toContain(content.blend);
    expect(ALL_BLEND_MODES).toContain(content.innerBlend);
    expect(ALL_CHANNEL_IDS).toContain('color');
    expect(ALL_PROPERTY_IDS).toContain('color');
  });

  it('survives normalizeProject unchanged', () => {
    const project = createDefaultProject();
    expect(normalizeProject(project)).toEqual(project);
  });

  it('flattens into one render layer', () => {
    const project = createDefaultProject();
    const flat = flattenGrids(project);
    expect(flat).toHaveLength(1);
    expect(flat[0].id).toBe(project.grids[0].contents[0].id);
    expect(flat[0].grid).toEqual(project.grids[0].grid);
    expect(flat[0].sampling).toEqual(project.grids[0].sampling);
  });

  it('makes a fresh, independent project per call', () => {
    const a = createDefaultProject();
    const b = createDefaultProject();
    expect(a.grids[0].id).not.toBe(b.grids[0].id);
    expect(a.grids[0].contents[0].id).not.toBe(b.grids[0].contents[0].id);
    expect(a.grids[0]).not.toBe(b.grids[0]);
  });

  it('accepts explicit grid and content ids', () => {
    expect(createDefaultGrid('grid-7').id).toBe('grid-7');
    expect(createDefaultContent('content-7').id).toBe('content-7');
  });

  it('generates short random ids', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]{8}$/);
  });
});
