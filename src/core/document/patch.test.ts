import { describe, expect, it } from 'vitest';

import { applyPatches, diff, invert } from './patch';
import type { Patch } from './patch';

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

function snapshot(value: unknown): string {
  return JSON.stringify(value);
}

/** Every case is a (before, after) pair of plain-JSON documents. */
type Case = { name: string; a: unknown; b: unknown };

const doc = () => ({
  version: 1,
  canvas: { width: 800, height: 600, background: { r: 0, g: 0, b: 0, a: 1 } },
  layers: [
    { id: 'l1', name: 'Layer 1', opacity: 1, props: { size: { kind: 'const', value: 1 } } },
    { id: 'l2', name: 'Layer 2', opacity: 0.5, props: {} },
  ],
});

const cases: Case[] = [
  {
    name: 'change a nested value',
    a: doc(),
    b: { ...doc(), canvas: { ...doc().canvas, width: 1920 } },
  },
  {
    name: 'change a deeply nested value',
    a: doc(),
    b: {
      ...doc(),
      layers: [
        { ...doc().layers[0], props: { size: { kind: 'const', value: 3.5 } } },
        doc().layers[1],
      ],
    },
  },
  {
    name: 'add a key',
    a: doc(),
    b: { ...doc(), canvas: { ...doc().canvas, dpi: 300 } },
  },
  {
    name: 'remove a key',
    a: doc(),
    b: (() => {
      const d = doc();
      const { background: _background, ...canvas } = d.canvas;
      void _background;
      return { ...d, canvas };
    })(),
  },
  {
    name: 'change an array item without changing the length',
    a: { list: [1, 2, 3], tag: 'x' },
    b: { list: [1, 40, 3], tag: 'x' },
  },
  {
    name: 'grow an array',
    a: { list: [1, 2, 3], tag: 'x' },
    b: { list: [1, 2, 3, 4], tag: 'x' },
  },
  {
    name: 'shrink an array',
    a: { list: [1, 2, 3], tag: 'x' },
    b: { list: [1, 2], tag: 'x' },
  },
  {
    name: 'replace an array with a shorter one of other items',
    a: { list: ['a', 'b', 'c'] },
    b: { list: ['z'] },
  },
  {
    name: 'add a layer',
    a: doc(),
    b: { ...doc(), layers: [...doc().layers, { id: 'l3', name: 'Layer 3', opacity: 1, props: {} }] },
  },
  {
    name: 'remove a layer',
    a: doc(),
    b: { ...doc(), layers: [doc().layers[0]] },
  },
  {
    name: 'reorder layers',
    a: doc(),
    b: { ...doc(), layers: [doc().layers[1], doc().layers[0]] },
  },
  {
    name: 'switch a value from number to string',
    a: { mode: 'area' },
    b: { mode: 'center' },
  },
  {
    name: 'switch a value from object to number',
    a: { spec: { mode: 'area' } },
    b: { spec: 3 },
  },
  {
    name: 'switch a value from array to object',
    a: { spec: [1, 2] },
    b: { spec: { a: 1 } },
  },
  {
    name: 'several edits at once',
    a: doc(),
    b: {
      version: 2,
      canvas: { width: 1920, height: 600, background: { r: 1, g: 1, b: 1, a: 1 } },
      layers: [{ id: 'l1', name: 'Ink', opacity: 1, props: {} }],
    },
  },
  {
    name: 'no change',
    a: doc(),
    b: doc(),
  },
  {
    name: 'empty objects',
    a: {},
    b: {},
  },
];

/* -------------------------------------------------------------------------- */
/* Tests                                                                      */
/* -------------------------------------------------------------------------- */

describe('diff / applyPatches / invert', () => {
  for (const { name, a, b } of cases) {
    it(name, () => {
      deepFreeze(a);
      deepFreeze(b);
      const beforeA = snapshot(a);
      const beforeB = snapshot(b);

      const patches = diff(a, b);
      const forward = applyPatches(a, patches);
      expect(forward).toEqual(b);

      const inverse = invert(a, patches);
      const back = applyPatches(b, inverse);
      expect(back).toEqual(a);

      // No mutation of either input.
      expect(snapshot(a)).toBe(beforeA);
      expect(snapshot(b)).toBe(beforeB);
    });
  }

  it('emits no patch for identical values', () => {
    expect(diff(doc(), doc())).toEqual([]);
  });

  it('emits one patch for an array length change', () => {
    const patches = diff({ list: [1, 2, 3] }, { list: [1, 2] });
    expect(patches).toHaveLength(1);
    expect(patches[0].op).toBe('replace');
    expect(patches[0].path).toEqual(['list']);
  });

  it('names object keys and array indices in the path', () => {
    const patches = diff({ list: [{ x: 1 }] }, { list: [{ x: 2 }] });
    expect(patches).toEqual([{ op: 'replace', path: ['list', 0, 'x'], value: 2 }]);
  });

  it('adds and removes object keys', () => {
    const add = diff({}, { a: 1 });
    expect(add).toEqual([{ op: 'add', path: ['a'], value: 1 }]);
    expect(applyPatches({}, add)).toEqual({ a: 1 });

    const remove = diff({ a: 1, b: 2 }, { a: 1 });
    expect(remove).toEqual([{ op: 'remove', path: ['b'] }]);
    expect(applyPatches({ a: 1, b: 2 }, remove)).toEqual({ a: 1 });
  });

  it('shares unchanged subtrees', () => {
    const a = doc();
    const b = { ...a, canvas: { ...a.canvas, width: 1920 } };
    const next = applyPatches(a, diff(a, b));
    expect(next).not.toBe(a);
    expect(next.layers).toBe(a.layers);
  });

  it('applies patches in order', () => {
    const patches: Patch[] = [
      { op: 'add', path: ['count'], value: 1 },
      { op: 'replace', path: ['count'], value: 2 },
      { op: 'add', path: ['items', 0], value: 'a' },
      { op: 'add', path: ['items', 1], value: 'b' },
      { op: 'remove', path: ['items', 0] },
    ];
    expect(applyPatches({}, patches)).toEqual({ count: 2, items: ['b'] });
  });

  it('inverts a sequence of edits that depend on each other', () => {
    const a = { list: [1, 2, 3] };
    const patches: Patch[] = [
      { op: 'replace', path: ['list'], value: [1, 2, 3, 4] },
      { op: 'remove', path: ['list', 0] },
    ];
    const b = applyPatches(a, patches);
    expect(b).toEqual({ list: [2, 3, 4] });
    expect(applyPatches(b, invert(a, patches))).toEqual(a);
  });

  it('does not mutate when a patch touches a missing branch', () => {
    const a = deepFreeze({ keep: { x: 1 } });
    const next = applyPatches(a, [{ op: 'replace', path: ['missing', 'deep'], value: 5 }]);
    expect(a).toEqual({ keep: { x: 1 } });
    expect(next).toEqual({ keep: { x: 1 }, missing: { deep: 5 } });
  });

  it('round-trips a project-shaped edit through icon-level changes', () => {
    const a = deepFreeze({
      layers: [{ id: 'l1', props: { color: { kind: 'link', expr: { op: 'channel', id: 'color' } } } }],
    });
    const b = deepFreeze({
      layers: [{ id: 'l1', props: { color: { kind: 'link', expr: { op: 'channel', id: 'brightness' } } } }],
    });
    const patches = diff(a, b);
    expect(applyPatches(a, patches)).toEqual(b);
    expect(applyPatches(b, invert(a, patches))).toEqual(a);
  });
});
