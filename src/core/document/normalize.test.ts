import { describe, expect, it } from 'vitest';

import { createDefaultLayer, createDefaultProject } from './defaults';
import { MIGRATIONS, normalizeLevels, normalizeProject, normalizeProps } from './normalize';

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
      adjust: { brightness: 'bright', invert: 1, toneCurve: 'nope', levels: 3 },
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
        brightness: 0.5,
        contrast: 20,
        invert: true,
        blur: 2,
        sharpen: 40,
        denoise: 15,
        shadows: -10,
        highlights: 30,
        saturation: 12,
        toneCurve: [
          [0, 0],
          [0.5, 0.7],
        ],
        levels: { black: 10, mid: 140, white: 250 },
      },
    });

    expect(project.adjust).toEqual({
      brightness: 0.5,
      contrast: 20,
      invert: true,
      blur: 2,
      sharpen: 40,
      denoise: 15,
      shadows: -10,
      highlights: 30,
      saturation: 12,
      toneCurve: [
        [0, 0],
        [0.5, 0.7],
      ],
      levels: { black: 10, mid: 140, white: 250 },
    });
  });

  it('clamps every adjust range to its slider', () => {
    const project = normalizeProject({
      adjust: {
        brightness: 4000,
        contrast: -4000,
        shadows: -1e9,
        highlights: 1e9,
        saturation: 250,
        blur: 40,
        sharpen: -5,
        denoise: 1000,
      },
    });

    expect(project.adjust).toEqual({
      brightness: 100,
      contrast: -100,
      shadows: -100,
      highlights: 100,
      saturation: 100,
      blur: 10,
      sharpen: 0,
      denoise: 100,
    });
  });

  it('repairs levels ordering and keeps them on the 0-255 scale', () => {
    expect(normalizeLevels({ black: 200, mid: 900, white: 40 })).toEqual({
      black: 40,
      mid: 200,
      white: 200,
    });
    // No mid: the middle of the range, not the fixed 128.
    expect(normalizeLevels({ black: 100, white: 200 })).toEqual({ black: 100, mid: 150, white: 200 });
    expect(normalizeLevels(null)).toEqual({ black: 0, mid: 127.5, white: 255 });
    expect(normalizeLevels({ black: -20, mid: 'x', white: 999 })).toEqual({
      black: 0,
      mid: 127.5,
      white: 255,
    });
  });

  it('clamps tone curve points into the 0-1 box and sorts them', () => {
    const project = normalizeProject({
      adjust: {
        toneCurve: [
          [1.4, -0.2],
          [0.5, 0.6],
        ],
      },
    });
    expect(project.adjust.toneCurve).toEqual([
      [0.5, 0.6],
      [1, 0],
    ]);
  });

  it('drops adjust keys of the wrong type instead of defaulting them', () => {
    const project = normalizeProject({
      adjust: { blur: '2', sharpen: null, invert: 'yes', levels: [1, 2, 3], saturation: NaN },
    });
    expect(project.adjust).toEqual({});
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

  it('fills the image-set match options of an older file', () => {
    const project = normalizeProject({
      layers: [{ content: { type: 'images', setId: 'set-1', fit: 'fill', order: 'brightness', variety: 7 } }],
    });
    expect(project.layers[0].content).toEqual({
      type: 'images',
      setId: 'set-1',
      fit: 'fill',
      order: 'brightness',
      pick: 'match',
      variety: 1,
      matchDither: 0,
    });
  });

  it('normalizes every content type', () => {
    const cases = [
      { type: 'shape', shape: 'star' },
      { type: 'shapeSet', shapes: ['circle', 'square', 'nope'], order: 'manual' },
      { type: 'glyphs', chars: ' .#', font: { family: 'Inter', assetId: 'font-1' }, order: 'manual' },
      {
        type: 'images',
        setId: 'set-3',
        fit: 'fit',
        order: 'manual',
        pick: 'choice',
        variety: 0.5,
        matchDither: 0.25,
      },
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

describe('normalizeProps', () => {
  it('keeps the value a link restores, and drops a malformed one', () => {
    const expr = { op: 'channel', id: 'darkness' };
    const props = normalizeProps({
      size: { kind: 'link', expr, restore: 0.8 },
      color: { kind: 'link', expr: { op: 'channel', id: 'color' }, restore: { r: 1, g: 0, b: 0, a: 1 } },
      rotation: { kind: 'link', expr, restore: 'nope' },
    });
    expect(props.size).toEqual({ kind: 'link', expr, restore: 0.8 });
    expect(props.color).toEqual({
      kind: 'link',
      expr: { op: 'channel', id: 'color' },
      restore: { r: 1, g: 0, b: 0, a: 1 },
    });
    expect(props.rotation).toEqual({ kind: 'link', expr });
  });
});

describe('gridFrom normalization', () => {
  it('keeps gridFrom when valid and drops missing or self targets', () => {
    const valid = normalizeProject({
      layers: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B', gridFrom: 'a' },
      ],
    });
    expect(valid.layers[1].gridFrom).toBe('a');

    const missing = normalizeProject({
      layers: [{ id: 'a', gridFrom: 'nope' }],
    });
    expect(missing.layers[0].gridFrom).toBeUndefined();

    const self = normalizeProject({
      layers: [{ id: 'a', gridFrom: 'a' }],
    });
    expect(self.layers[0].gridFrom).toBeUndefined();
  });

  it('follows a chain to its root and breaks cycles on the layer that closes them', () => {
    const chain = normalizeProject({
      layers: [
        { id: 'a', gridFrom: 'b' },
        { id: 'b', gridFrom: 'c' },
        { id: 'c' },
      ],
    });
    expect(chain.layers[0].gridFrom).toBe('c');
    expect(chain.layers[1].gridFrom).toBe('c');
    expect(chain.layers[2].gridFrom).toBeUndefined();

    const cycle = normalizeProject({
      layers: [
        { id: 'a', gridFrom: 'b' },
        { id: 'b', gridFrom: 'c' },
        { id: 'c', gridFrom: 'b' },
      ],
    });
    expect(cycle.layers[2].gridFrom).toBeUndefined();
    expect(cycle.layers[0].gridFrom).toBe('c');
    expect(cycle.layers[1].gridFrom).toBe('c');
  });
});
