import { describe, expect, it } from 'vitest';

import { createDefaultLayer, createDefaultProject, DEFAULT_GRID_COMMON, newId } from './defaults';
import { normalizeProject } from './normalize';
import { ALL_BLEND_MODES, ALL_CHANNEL_IDS, ALL_PROPERTY_IDS } from './types';

describe('default project', () => {
  it('matches the document types', () => {
    const project = createDefaultProject();

    expect(project.version).toBe(1);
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
    expect(project.layers).toHaveLength(1);

    const [layer] = project.layers;
    expect(layer.id).toMatch(/^[a-z0-9]{8}$/);
    expect(layer.name).toBe('Layer 1');
    expect(layer.visible).toBe(true);
    expect(layer.opacity).toBe(1);
    expect(layer.blend).toBe('normal');
    expect(layer.innerBlend).toBe('normal');
    expect(layer.grid).toEqual({ preset: 'square', columns: 80, ...DEFAULT_GRID_COMMON });
    expect(layer.sampling).toEqual({ mode: 'area' });
    expect(layer.content).toEqual({ type: 'shape', shape: 'square' });
    expect(layer.props).toEqual({ color: { kind: 'link', expr: { op: 'channel', id: 'color' } } });
    expect(layer.order).toEqual({ by: 'grid' });
  });

  it('has an id in the id tables and a known blend mode', () => {
    const [layer] = createDefaultProject().layers;
    expect(ALL_BLEND_MODES).toContain(layer.blend);
    expect(ALL_BLEND_MODES).toContain(layer.innerBlend);
    expect(ALL_CHANNEL_IDS).toContain('color');
    expect(ALL_PROPERTY_IDS).toContain('color');
  });

  it('survives normalizeProject unchanged', () => {
    const project = createDefaultProject();
    expect(normalizeProject(project)).toEqual(project);
  });

  it('makes a fresh, independent project per call', () => {
    const a = createDefaultProject();
    const b = createDefaultProject();
    expect(a.layers[0].id).not.toBe(b.layers[0].id);
    expect(a.layers[0]).not.toBe(b.layers[0]);
  });

  it('accepts an explicit layer id', () => {
    expect(createDefaultLayer('layer-7').id).toBe('layer-7');
  });

  it('generates short random ids', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]{8}$/);
  });
});
