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
import { createDefaultProject } from '../core/document/defaults';
import { expressionKeyInputs, readKnobValues } from './pipeline';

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
  return { ...project.layers[0], props: { ...project.layers[0].props, color } };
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
    const constant: Layer = {
      ...project.layers[0],
      props: { ...project.layers[0].props, color: { kind: 'const', value: 1 } },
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
