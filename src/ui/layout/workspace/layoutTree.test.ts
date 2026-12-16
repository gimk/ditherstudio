import { describe, expect, it } from 'vitest';

import {
  DEFAULT_LAYOUT,
  LAYOUT_STORAGE_KEY,
  closePane,
  countKind,
  findLeaf,
  listLeaves,
  normalizeLayout,
  readStoredLayout,
  setPaneKind,
  setRatio,
  splitPane,
  writeStoredLayout,
  type LayoutNode,
  type SplitNode,
} from './layoutTree';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

const outputLeaf = (id = 'out') => ({ kind: 'leaf' as const, id, pane: 'output' as const });
const originalLeaf = (id = 'org') => ({ kind: 'leaf' as const, id, pane: 'original' as const });

// The layout before the source panel existed: a fixture for the tree operations.
const TWO_PANES: LayoutNode = {
  kind: 'split',
  id: 'split-root',
  direction: 'row',
  ratio: 0.3,
  a: { kind: 'leaf', id: 'pane-original', pane: 'original' },
  b: { kind: 'leaf', id: 'pane-output', pane: 'output' },
};

describe('DEFAULT_LAYOUT', () => {
  it('is the output pane alone', () => {
    expect(DEFAULT_LAYOUT).toMatchObject({ kind: 'leaf', pane: 'output' });
    expect(countKind(DEFAULT_LAYOUT, 'output')).toBe(1);
  });

  it('can be split into an original pane next to the output', () => {
    const tree = splitPane(DEFAULT_LAYOUT, 'pane-output', 'row', 'original');
    expect(countKind(tree, 'output')).toBe(1);
    expect(countKind(tree, 'original')).toBe(1);
  });
});

describe('splitPane', () => {
  it('puts the new pane in b at ratio 0.5 and keeps the old leaf as a', () => {
    const tree = splitPane(TWO_PANES, 'pane-output', 'column', 'original');
    const outer = tree as SplitNode;
    expect(outer.id).toBe('split-root');
    const inner = outer.b as SplitNode;
    expect(inner.kind).toBe('split');
    expect(inner.direction).toBe('column');
    expect(inner.ratio).toBe(0.5);
    expect(inner.a).toMatchObject({ kind: 'leaf', id: 'pane-output', pane: 'output' });
    expect(inner.b).toMatchObject({ kind: 'leaf', pane: 'original' });
    expect(listLeaves(tree)).toHaveLength(3);
  });

  it('gives every new node a fresh id', () => {
    const once = splitPane(originalLeaf(), 'org', 'row', 'original');
    const twice = splitPane(once, 'org', 'row', 'original');
    const ids = listLeaves(twice).map((leaf) => leaf.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('returns the tree unchanged for an unknown leaf', () => {
    expect(splitPane(TWO_PANES, 'nope', 'row', 'original')).toBe(TWO_PANES);
  });
});

describe('closePane', () => {
  it('lets the sibling take the parent place', () => {
    const split = splitPane(TWO_PANES, 'pane-output', 'column', 'original');
    const extra = listLeaves(split).find((leaf) => leaf.pane === 'original' && leaf.id !== 'pane-original')!;
    const closed = closePane(split, extra.id);
    expect(closed).toEqual({
      kind: 'split',
      id: 'split-root',
      direction: 'row',
      ratio: 0.3,
      a: { kind: 'leaf', id: 'pane-original', pane: 'original' },
      b: { kind: 'leaf', id: 'pane-output', pane: 'output' },
    });
  });

  it('refuses to close the output pane', () => {
    expect(closePane(TWO_PANES, 'pane-output')).toBe(TWO_PANES);
  });

  it('refuses to close the last pane', () => {
    expect(closePane(outputLeaf(), 'out')).toEqual(outputLeaf());
    const single = originalLeaf();
    expect(closePane(single, 'org')).toBe(single);
  });

  it('closes a deep original pane and keeps the rest', () => {
    const deep = splitPane(
      splitPane(TWO_PANES, 'pane-original', 'column', 'original'),
      'pane-original',
      'row',
      'original',
    );
    const before = listLeaves(deep).length;
    const target = listLeaves(deep).find((leaf) => leaf.pane === 'original')!;
    const after = closePane(deep, target.id);
    expect(listLeaves(after)).toHaveLength(before - 1);
    expect(countKind(after, 'output')).toBe(1);
  });
});

describe('setRatio', () => {
  it('clamps to 0.1..0.9', () => {
    const low = setRatio(TWO_PANES, 'split-root', 0.01) as SplitNode;
    const high = setRatio(TWO_PANES, 'split-root', 5) as SplitNode;
    expect(low.ratio).toBe(0.1);
    expect(high.ratio).toBe(0.9);
  });

  it('sets a value inside the range and leaves the input untouched', () => {
    const next = setRatio(TWO_PANES, 'split-root', 0.62) as SplitNode;
    expect(next.ratio).toBe(0.62);
    expect((TWO_PANES as SplitNode).ratio).toBe(0.3);
  });

  it('ignores NaN and unknown splits', () => {
    expect(setRatio(TWO_PANES, 'split-root', Number.NaN)).toBe(TWO_PANES);
    expect(setRatio(TWO_PANES, 'missing', 0.5)).toBe(TWO_PANES);
  });
});

describe('setPaneKind and the single output rule', () => {
  it('refuses to make a second output pane', () => {
    const tree = splitPane(TWO_PANES, 'pane-original', 'row', 'original');
    const other = listLeaves(tree).find((leaf) => leaf.pane === 'original' && leaf.id !== 'pane-original')!;
    const next = setPaneKind(tree, other.id, 'output');
    expect(next).toBe(tree);
    expect(countKind(next, 'output')).toBe(1);
  });

  it('refuses to turn the only output pane into an original pane', () => {
    expect(setPaneKind(TWO_PANES, 'pane-output', 'original')).toBe(TWO_PANES);
  });

  it('is a no-op for the kind a pane already has', () => {
    expect(setPaneKind(TWO_PANES, 'pane-original', 'original')).toBe(TWO_PANES);
  });
});

describe('normalizeLayout', () => {
  it('returns the default for garbage', () => {
    expect(normalizeLayout(null)).toEqual(DEFAULT_LAYOUT);
    expect(normalizeLayout('x')).toEqual(DEFAULT_LAYOUT);
    expect(normalizeLayout({ kind: 'unknown' })).toEqual(DEFAULT_LAYOUT);
  });

  it('keeps a valid tree as it is', () => {
    expect(normalizeLayout(DEFAULT_LAYOUT)).toEqual(DEFAULT_LAYOUT);
  });

  it('adds an output pane when none exists', () => {
    const repaired = normalizeLayout(originalLeaf('only'));
    expect(countKind(repaired, 'output')).toBe(1);
    expect(listLeaves(repaired).map((leaf) => leaf.id)).toContain('only');
    expect(listLeaves(repaired)).toHaveLength(2);
  });

  it('turns extra output panes into original panes', () => {
    const repaired = normalizeLayout({
      kind: 'split',
      id: 's',
      direction: 'row',
      ratio: 0.5,
      a: outputLeaf('first'),
      b: outputLeaf('second'),
    });
    expect(countKind(repaired, 'output')).toBe(1);
    expect(findLeaf(repaired, 'first')?.pane).toBe('output');
    expect(findLeaf(repaired, 'second')?.pane).toBe('original');
  });

  it('clamps ratios and fills bad direction and ratio values', () => {
    const repaired = normalizeLayout({
      kind: 'split',
      id: 's',
      direction: 'diagonal',
      ratio: 42,
      a: originalLeaf('a'),
      b: outputLeaf('b'),
    }) as SplitNode;
    expect(repaired.direction).toBe('row');
    expect(repaired.ratio).toBe(0.9);
  });

  it('collapses a split whose side is broken onto the surviving side', () => {
    const repaired = normalizeLayout({
      kind: 'split',
      id: 's',
      direction: 'row',
      ratio: 0.5,
      a: { kind: 'nonsense' },
      b: outputLeaf('b'),
    });
    expect(repaired).toEqual(outputLeaf('b'));
  });

  it('renames duplicate ids so keys stay unique', () => {
    const repaired = normalizeLayout({
      kind: 'split',
      id: 's',
      direction: 'row',
      ratio: 0.5,
      a: originalLeaf('same'),
      b: outputLeaf('same'),
    });
    const ids = listLeaves(repaired).map((leaf) => leaf.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives leaves with no id a usable one', () => {
    const repaired: LayoutNode = normalizeLayout({ kind: 'leaf', pane: 'output' });
    expect(repaired.kind).toBe('leaf');
    expect(listLeaves(repaired).every((leaf) => leaf.id.length > 0)).toBe(true);
  });
});

describe('storage', () => {
  it('round-trips a layout under the rework key', () => {
    const storage = memoryStorage();
    const tree = splitPane(TWO_PANES, 'pane-output', 'column', 'original');
    writeStoredLayout(tree, storage);
    expect(readStoredLayout(storage)).toEqual(tree);
    expect(LAYOUT_STORAGE_KEY).toBe('dither-rework:layout-v2');
  });

  it('reads through normalizeLayout, so broken JSON falls back to the default', () => {
    expect(readStoredLayout(memoryStorage({ [LAYOUT_STORAGE_KEY]: '{not json' }))).toEqual(DEFAULT_LAYOUT);
    expect(readStoredLayout(memoryStorage({ [LAYOUT_STORAGE_KEY]: '{"kind":"leaf","pane":"original"}' })))
      .toMatchObject({ kind: 'split' });
  });

  it('returns the default when nothing is stored or storage is missing', () => {
    expect(readStoredLayout(memoryStorage())).toEqual(DEFAULT_LAYOUT);
    expect(readStoredLayout(null)).toEqual(DEFAULT_LAYOUT);
  });
});
