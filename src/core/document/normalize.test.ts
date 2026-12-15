import { describe, expect, it } from 'vitest';

import { createDefaultLayer, createDefaultProject } from './defaults';
import { MIGRATIONS, normalizeProject } from './normalize';

describe('normalizeProject', () => {
  it('gives the default project for non-objects', () => {
    for (const input of [undefined, null, 0, 1, 'project', true, [], [1, 2, 3]]) {
      const project = normalizeProject(input);
      expect(project.version).toBe(1);
      expect(project.layers).toHaveLength(1);
      expect(project.layers[0].grid).toMatchObject({ preset: 'square', columns: 80 });
      expect(project.canvas).toEqual(createDefaultProject().canvas);
    }
  });

  it('fills a partial document and drops unknown top-level keys', () => {
    const project = normalizeProject({
      version: 1,
      canvas: { width: 640 },
      somethingOld: 'ignore me',
      layers: [{ name: 'Ink' }],
    });

    expect(project).not.toHaveProperty('somethingOld');
    expect(project.canvas).toEqual({ width: 640, height: 800, background: { r: 0, g: 0, b: 0, a: 1 } });
    expect(project.source.kind).toBe('image');
    expect(project.source.assetId).toBe('');
    expect(project.adjust).toEqual({});
    expect(project.knobs).toEqual([]);
    expect(project.channels).toEqual([]);
    expect(project.layers).toHaveLength(1);
    expect(project.layers[0].name).toBe('Ink');
    expect(project.layers[0].grid).toEqual(createDefaultLayer().grid);
  });

  it('replaces wrong types with the defaults', () => {
    const project = normalizeProject({
      version: 'two',
      source: { kind: 7, assetId: 42, framing: { fit: 'squash', scale: 'big', flipX: 'yes' } },
      adjust: { exposure: 'bright', invert: 1, toneCurve: 'nope', levels: 3 },
      canvas: { width: 'wide', height: null, background: 'black' },
      knobs: 'four',
      channels: {},
      layers: 'one',
    });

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
  });

  it('keeps the valid parts of adjust, including levels and the tone curve', () => {
    const project = normalizeProject({
      adjust: {
        exposure: 0.5,
        invert: true,
        blur: 2,
        toneCurve: [
          [0, 0],
          [0.5, 0.7],
        ],
        levels: { inLow: 0.1, inHigh: 0.9 },
      },
    });

    expect(project.adjust).toEqual({
      exposure: 0.5,
      invert: true,
      blur: 2,
      toneCurve: [
        [0, 0],
        [0.5, 0.7],
      ],
      levels: { inLow: 0.1, inHigh: 0.9, gamma: 1, outLow: 0, outHigh: 1 },
    });
  });

  it('falls back to the default grid preset for an unknown one', () => {
    const project = normalizeProject({ layers: [{ grid: { preset: 'honeycomb', columns: 40 } }] });
    const defaults = createDefaultLayer().grid;
    expect(project.layers[0].grid.preset).toBe('square');
    expect(project.layers[0].grid).toEqual({ ...defaults, columns: 40 });
  });

  it('normalizes every grid preset', () => {
    const presets = [
      { preset: 'square', columns: 12 },
      { preset: 'diamond', columns: 12 },
      { preset: 'triangle', columns: 12 },
      { preset: 'rect', columns: 12, aspect: 0.6 },
      { preset: 'hex', columns: 12, orientation: 'flat' },
      { preset: 'brick', columns: 12, aspect: 2, shift: 0.25 },
      { preset: 'radial', rings: 4, sectors: 6, growSectors: true, center: { x: 0.2, y: 0.8 } },
      { preset: 'scatter', density: 0.3 },
    ];

    for (const grid of presets) {
      const project = normalizeProject({ layers: [{ grid }] });
      expect(project.layers[0].grid).toMatchObject(grid);
      expect(project.layers[0].grid.outside).toBe('drop');
      expect(project.layers[0].grid.seed).toBe(1);
    }
  });

  it('falls back to the default content type for an unknown one', () => {
    const project = normalizeProject({ layers: [{ content: { type: 'hologram', chars: 'ab' } }] });
    expect(project.layers[0].content).toEqual({ type: 'shape', shape: 'square' });
  });

  it('normalizes every content type', () => {
    const cases = [
      { type: 'shape', shape: 'star' },
      { type: 'shapeSet', shapes: ['circle', 'square', 'nope'], order: 'manual' },
      { type: 'glyphs', chars: ' .#', font: { family: 'Inter', assetId: 'font-1' }, order: 'manual' },
      { type: 'images', setId: 'set-3', fit: 'fit', order: 'manual' },
    ];

    for (const content of cases) {
      const project = normalizeProject({ layers: [{ content }] });
      expect(project.layers[0].content).toMatchObject(content.type === 'shapeSet' ? { ...content, shapes: ['circle', 'square'] } : content);
    }
  });

  it('keeps valid prop links and drops malformed ones', () => {
    const project = normalizeProject({
      layers: [
        {
          props: {
            size: { kind: 'const', value: 1.5 },
            visible: { kind: 'const', value: true },
            strokeColor: { kind: 'const', value: { r: 1, g: 0, b: 0 } },
            rotation: {
              kind: 'link',
              expr: {
                op: 'binary',
                operator: '*',
                a: { op: 'channel', id: 'brightness' },
                b: { op: 'num', value: 2 },
              },
            },
            opacity: { kind: 'link', expr: { op: 'call', fn: 'invert', args: [{ op: 'knob', id: 'k1' }] } },
            size2: { kind: 'const', value: 3 },
            choice: { kind: 'const', value: 'first' },
            width: { kind: 'nonsense', value: 1 },
            height: { kind: 'link', expr: { op: 'channel', id: 'brigtness' } },
          },
        },
      ],
    });

    expect(project.layers[0].props).toEqual({
      size: { kind: 'const', value: 1.5 },
      visible: { kind: 'const', value: true },
      strokeColor: { kind: 'const', value: { r: 1, g: 0, b: 0, a: 1 } },
      rotation: {
        kind: 'link',
        expr: {
          op: 'binary',
          operator: '*',
          a: { op: 'channel', id: 'brightness' },
          b: { op: 'num', value: 2 },
        },
      },
      opacity: { kind: 'link', expr: { op: 'call', fn: 'invert', args: [{ op: 'knob', id: 'k1' }] } },
    });
  });

  it('normalizes draw order and falls back to grid order', () => {
    expect(normalizeProject({ layers: [{ order: { by: 'reverse' } }] }).layers[0].order).toEqual({ by: 'reverse' });
    expect(normalizeProject({ layers: [{ order: { by: 'random' } }] }).layers[0].order).toEqual({ by: 'random', seed: 1 });
    expect(
      normalizeProject({ layers: [{ order: { by: 'value', expr: { op: 'channel', id: 'darkness' }, descending: false } }] })
        .layers[0].order,
    ).toEqual({ by: 'value', expr: { op: 'channel', id: 'darkness' }, descending: false });
    expect(normalizeProject({ layers: [{ order: { by: 'value' } }] }).layers[0].order).toEqual({ by: 'grid' });
    expect(normalizeProject({ layers: [{ order: 'newest' }] }).layers[0].order).toEqual({ by: 'grid' });
  });

  it('keeps valid knobs and derived channels, dropping the broken ones', () => {
    const project = normalizeProject({
      knobs: [{ id: 'k1', name: 'Ink', value: 0.5, min: 0, max: 2 }, 'nope', { name: 'no id' }],
      channels: [
        { id: 'c1', name: 'Ink mix', expr: { op: 'channel', id: 'darkness' } },
        { id: 'c2', name: 'Broken', expr: { op: 'call', fn: 'invert' } },
        null,
      ],
    });

    expect(project.knobs[0]).toEqual({ id: 'k1', name: 'Ink', value: 0.5, min: 0, max: 2 });
    expect(project.knobs).toHaveLength(2);
    expect(project.knobs[1].id).toMatch(/^[a-z0-9]{8}$/);
    expect(project.knobs[1].max).toBe(1);

    expect(project.channels).toHaveLength(1);
    expect(project.channels[0]).toEqual({ id: 'c1', name: 'Ink mix', expr: { op: 'channel', id: 'darkness' } });
  });

  it('gives one default layer for an empty layer list', () => {
    for (const layers of [[], 'x', null, [null, 3]]) {
      const project = normalizeProject({ layers });
      expect(project.layers).toHaveLength(1);
      expect(project.layers[0].grid.preset).toBe('square');
      expect(project.layers[0].name).toBe('Layer 1');
    }
  });

  it('keeps a crop only when it is valid', () => {
    const kept = normalizeProject({ source: { crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.5 } } });
    expect(kept.source.crop).toEqual({ x: 0.1, y: 0.2, w: 0.5, h: 0.5 });

    const dropped = normalizeProject({ source: { crop: 'all of it' } });
    expect(dropped.source).not.toHaveProperty('crop');
  });

  it('accepts a transparent canvas background', () => {
    expect(normalizeProject({ canvas: { background: 'transparent' } }).canvas.background).toBe('transparent');
  });

  it('loads a file from a newer version best effort', () => {
    const project = normalizeProject({ version: 99, canvas: { width: 100, height: 100 } });
    expect(project.version).toBe(1);
    expect(project.canvas.width).toBe(100);
  });

  it('ships no migrations yet and never throws', () => {
    expect(Object.keys(MIGRATIONS)).toEqual([]);
    const inputs: unknown[] = [
      {},
      { layers: [{}] },
      { layers: [{ props: null, grid: [], content: 0, order: 5, sampling: 'area' }] },
      { layers: [{ grid: { preset: 'radial', rings: -3, sectors: 'many', center: 4 } }] },
      { layers: [{ content: { type: 'glyphs', font: 'Inter', chars: 12 } }] },
      { source: { framing: null }, adjust: { toneCurve: [[0, 0], 'x', [1]] } },
      { knobs: [{ value: 'high' }], channels: [{ expr: { op: 'if', cond: { op: 'num', value: 1 } } }] },
    ];
    for (const input of inputs) {
      expect(() => normalizeProject(input)).not.toThrow();
      expect(normalizeProject(input).layers.length).toBeGreaterThan(0);
    }
  });
});
