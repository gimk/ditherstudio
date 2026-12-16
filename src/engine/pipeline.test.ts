/**
 * The bind stage's key, in the part that comes from the expressions
 * (`rework-plan.md` §5.2 step 5: dependency tracking).
 *
 * `Engine.update` needs an image and a canvas, so it cannot run in Node. What is
 * checked here is the piece that decides whether a channel edit reaches the
 * instances: `expressionKeyInputs`, the only part of the bind key that reads
 * `project.channels`. The rest of the key is document fields the layer already
 * carries.
 */

import { describe, expect, it } from 'vitest';

import type { DerivedChannel, Expr, Layer, PropValue } from '../core/document/types';
import { createDefaultContent, createDefaultGrid, createDefaultProject } from '../core/document/defaults';
import { flattenGrids } from '../core/document/flatten';
import { INSTANCE_FIELD, INSTANCE_STRIDE } from '../core/instances/types';
import { Engine, expressionKeyInputs, readKnobValues } from './pipeline';

/** The key's own serialisation: sorted keys, like the engine's `key()`. */
function serialized(value: unknown): string {
  return JSON.stringify(value, (_name, item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
    const record = item as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const name of Object.keys(record).sort()) sorted[name] = record[name];
    return sorted;
  });
}

const derived = (id: string, name: string, expr: Expr): DerivedChannel => ({ id, name, expr });

const brightnessTimes = (factor: number): Expr => ({
  op: 'binary',
  operator: '*',
  a: { op: 'channel', id: 'brightness' },
  b: { op: 'num', value: factor },
});

function layerWithColor(expr: Expr): Layer {
  const project = createDefaultProject();
  const color: PropValue = { kind: 'link', expr };
  const base = flattenGrids(project)[0];
  return { ...base, props: { ...base.props, color } };
}

describe('expressionKeyInputs', () => {
  const layer = layerWithColor({ op: 'derived', id: 'ink' });

  it('includes the body of a derived channel the property reads', () => {
    const before = expressionKeyInputs(layer, [derived('ink', 'Ink', brightnessTimes(0.5))]);
    const after = expressionKeyInputs(layer, [derived('ink', 'Ink', brightnessTimes(0.7))]);
    expect(serialized(before)).not.toBe(serialized(after));
  });

  it('ignores a derived channel nothing reads', () => {
    const channels = [derived('ink', 'Ink', brightnessTimes(0.5))];
    const before = expressionKeyInputs(layer, channels);
    // An unrelated channel, added or edited: the instances do not depend on it.
    const added = expressionKeyInputs(layer, [...channels, derived('other', 'Other', brightnessTimes(0.9))]);
    const edited = expressionKeyInputs(layer, [
      derived('ink', 'Ink', brightnessTimes(0.5)),
      derived('other', 'Other', { op: 'channel', id: 'darkness' }),
    ]);
    expect(serialized(added)).toBe(serialized(before));
    expect(serialized(edited)).toBe(serialized(before));
  });

  it('records the channels and knobs a property reads, and whether it is spatial', () => {
    const smoothLayer = layerWithColor({ op: 'call', fn: 'smooth', args: [{ op: 'channel', id: 'color' }] });
    const reads = expressionKeyInputs(smoothLayer, []) as {
      props: Record<string, { channels: string[]; spatial: boolean }>;
    };
    expect(reads.props.color.channels).toEqual(['color']);
    expect(reads.props.color.spatial).toBe(true);

    const plain = expressionKeyInputs(layerWithColor(brightnessTimes(1)), []) as {
      props: Record<string, { channels: string[]; spatial: boolean }>;
    };
    expect(plain.props.color.channels).toEqual(['brightness']);
    expect(plain.props.color.spatial).toBe(false);
  });

  it('names the knobs the properties read, wherever they are named', () => {
    const layer = layerWithColor({
      op: 'call',
      fn: 'contrast',
      args: [{ op: 'channel', id: 'brightness' }],
      params: { amount: { op: 'knob', id: 'punch' } },
    });
    const reads = expressionKeyInputs(layer, []) as { knobs: string[] };
    expect(reads.knobs).toEqual(['punch']);
  });

  it('has nothing to say about a constant property', () => {
    const project = createDefaultProject();
    const base = flattenGrids(project)[0];
    const constant: Layer = {
      ...base,
      props: { ...base.props, color: { kind: 'const', value: 1 } },
    };
    const reads = expressionKeyInputs(constant, [derived('ink', 'Ink', brightnessTimes(0.5))]) as {
      props: Record<string, unknown>;
      channels: Record<string, unknown>;
    };
    expect(reads.props.color).toBeUndefined();
    expect(Object.keys(reads.channels)).toEqual([]);
  });
});

describe('readKnobValues', () => {
  const project = {
    ...createDefaultProject(),
    knobs: [
      { id: 'punch', name: 'Punch', value: 0.6, min: 0, max: 1 },
      { id: 'unused', name: 'Unused', value: 0.2, min: 0, max: 1 },
    ],
  };

  it('carries the value of every knob the expressions read', () => {
    expect(readKnobValues(project, { knobs: ['punch'] })).toEqual({ punch: 0.6 });
  });

  it('leaves out a knob nothing reads, so a drag on it cannot rebuild a frame', () => {
    // The engine's bind key holds this object: a knob here is a rebuild, and one
    // that is not is a drag that costs nothing.
    const before = readKnobValues(project, { knobs: ['punch'] });
    const dragged = {
      ...project,
      knobs: [
        { id: 'punch', name: 'Punch', value: 0.6, min: 0, max: 1 },
        { id: 'unused', name: 'Unused', value: 0.9, min: 0, max: 1 },
      ],
    };
    expect(readKnobValues(dragged, { knobs: ['punch'] })).toEqual(before);
    // The knob the link does read changes the key, which is the point.
    const used = {
      ...project,
      knobs: [{ id: 'punch', name: 'Punch', value: 0.7, min: 0, max: 1 }],
    };
    expect(readKnobValues(used, { knobs: ['punch'] })).not.toEqual(before);
  });

  it('stays silent about a knob the document does not define', () => {
    expect(readKnobValues(project, { knobs: ['gone'] })).toEqual({});
    expect(readKnobValues(project, {})).toEqual({});
  });
});

describe('multi-layer Engine', () => {
  function engineWith4x4(): Engine {
    const engine = new Engine();
    const rgba = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 200;
      rgba[i + 1] = 100;
      rgba[i + 2] = 50;
      rgba[i + 3] = 255;
    }
    engine.setImage({ assetId: 'img', width: 4, height: 4, rgba });
    return engine;
  }

  it('computes two visible grids, skips hidden grids, and caches grid 1 when grid 2 changes', async () => {
    const engine = engineWith4x4();
    const base = createDefaultProject();
    const g1 = {
      ...base.grids[0],
      contents: [{ ...base.grids[0].contents[0], id: 'c1' }],
      grid: { ...base.grids[0].grid, columns: 8 },
    };
    const g2 = {
      ...createDefaultGrid('g2', 'Grid 2'),
      grid: { ...base.grids[0].grid, columns: 10 },
      contents: [createDefaultContent('c2', 'Content 2')],
    };
    const two = { ...base, grids: [g1, g2] };

    const f1 = await engine.update(two);
    expect(f1).not.toBeNull();
    expect(f1!.layers).toHaveLength(2);
    expect(f1!.layers[0].id).toBe('c1');
    expect(f1!.layers[1].id).toBe('c2');

    // Snapshot content 1 instances and edit content 2 only
    const l1DataBefore = f1!.layers[0].instances.slice(0, f1!.layers[0].count * INSTANCE_STRIDE);
    const l2Changed = {
      ...two,
      grids: [
        g1,
        {
          ...g2,
          contents: [
            { ...g2.contents[0], props: { ...g2.contents[0].props, size: { kind: 'const' as const, value: 0.5 } } },
          ],
        },
      ],
    };
    const f2 = await engine.update(l2Changed);
    expect(f2).not.toBeNull();
    expect(f2!.timings.grid).toBe(0);
    expect(f2!.timings.sample).toBe(0);
    expect(f2!.layers[0].instances.slice(0, f2!.layers[0].count * INSTANCE_STRIDE)).toEqual(l1DataBefore);

    // Hide grid 1 -> only content 2 in frame
    const hidden = { ...two, grids: [{ ...g1, visible: false }, g2] };
    const f3 = await engine.update(hidden);
    expect(f3!.layers).toHaveLength(1);
    expect(f3!.layers[0].id).toBe('c2');
  });

  it('gives two contents in the same grid the exact same cell centres', async () => {
    const engine = engineWith4x4();
    const base = createDefaultProject();
    const g1 = {
      ...base.grids[0],
      grid: { ...base.grids[0].grid, columns: 6, rotation: 15 },
      contents: [
        { ...base.grids[0].contents[0], id: 'c1' },
        createDefaultContent('c2', 'Content 2'),
      ],
    };
    const frame = await engine.update({ ...base, grids: [g1] });
    expect(frame!.layers).toHaveLength(2);
    expect(frame!.layers[1].count).toBe(frame!.layers[0].count);
    for (let i = 0; i < frame!.layers[0].count; i += 1) {
      const o = i * INSTANCE_STRIDE;
      expect(frame!.layers[1].instances[o + INSTANCE_FIELD.x]).toBeCloseTo(
        frame!.layers[0].instances[o + INSTANCE_FIELD.x],
      );
      expect(frame!.layers[1].instances[o + INSTANCE_FIELD.y]).toBeCloseTo(
        frame!.layers[0].instances[o + INSTANCE_FIELD.y],
      );
    }
  });
});
