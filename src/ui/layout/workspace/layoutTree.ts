/**
 * The main area's pane layout, as a binary tree (Blender-style split panes).
 *
 * Pure data and pure functions: every operation returns a new tree and never
 * mutates its input. Unchanged subtrees keep their identity, so React can skip
 * them. The UI state lives in localStorage, not in the document: a layout is how
 * the user looks at a project, not part of the project.
 *
 * Rule: exactly one pane is the output pane. The engine and the canvas exist
 * once, so a second output pane is refused, and the output pane cannot be closed
 * or turned into an original pane.
 */

export type PaneKind = 'output' | 'original';
export type SplitDirection = 'row' | 'column';

export interface LeafNode {
  kind: 'leaf';
  id: string;
  pane: PaneKind;
}

export interface SplitNode {
  kind: 'split';
  id: string;
  /** 'row' puts a and b side by side; 'column' stacks them. */
  direction: SplitDirection;
  /** Share of the space given to `a`, clamped to RATIO_MIN..RATIO_MAX. */
  ratio: number;
  a: LayoutNode;
  b: LayoutNode;
}

export type LayoutNode = LeafNode | SplitNode;

export const RATIO_MIN = 0.1;
export const RATIO_MAX = 0.9;
// v2: the default changed to the output alone; older saved layouts are not reused.
export const LAYOUT_STORAGE_KEY = 'dither-rework:layout-v2';

/** Output on the right, the original on the left, a 30 / 70 split. */
// The original image has its own place in the left source panel, so the canvas
// starts with the output alone. Split it to add an original pane next to it.
export const DEFAULT_LAYOUT: LayoutNode = { kind: 'leaf', id: 'pane-output', pane: 'output' };

/* -------------------------------------------------------------------------- */
/* Queries                                                                    */
/* -------------------------------------------------------------------------- */

export function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5;
  return Math.min(RATIO_MAX, Math.max(RATIO_MIN, ratio));
}

/** Every leaf, in reading order (a before b). */
export function listLeaves(tree: LayoutNode): LeafNode[] {
  if (tree.kind === 'leaf') return [tree];
  return [...listLeaves(tree.a), ...listLeaves(tree.b)];
}

export function findLeaf(tree: LayoutNode, leafId: string): LeafNode | undefined {
  return listLeaves(tree).find((leaf) => leaf.id === leafId);
}

export function countKind(tree: LayoutNode, kind: PaneKind): number {
  return listLeaves(tree).filter((leaf) => leaf.pane === kind).length;
}

function listIds(tree: LayoutNode, into: Set<string> = new Set()): Set<string> {
  into.add(tree.id);
  if (tree.kind === 'split') {
    listIds(tree.a, into);
    listIds(tree.b, into);
  }
  return into;
}

let idCounter = 0;

/** `count` ids that do not occur in `tree` (or in each other). */
function freshIds(tree: LayoutNode, count: number): string[] {
  const taken = listIds(tree);
  const ids: string[] = [];
  while (ids.length < count) {
    idCounter += 1;
    const id = `n${Date.now().toString(36)}${idCounter.toString(36)}`;
    if (taken.has(id)) continue;
    taken.add(id);
    ids.push(id);
  }
  return ids;
}

/* -------------------------------------------------------------------------- */
/* Edits                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Split a leaf in two. The leaf keeps its place as `a`; the new pane is `b`, with
 * the ratio at 0.5. Unknown leaf: the tree comes back unchanged.
 */
export function splitPane(
  tree: LayoutNode,
  leafId: string,
  direction: SplitDirection,
  newPane: PaneKind,
): LayoutNode {
  if (!findLeaf(tree, leafId)) return tree;
  const [splitId, newLeafId] = freshIds(tree, 2);
  const replace = (node: LayoutNode): LayoutNode => {
    if (node.kind === 'leaf') {
      if (node.id !== leafId) return node;
      return {
        kind: 'split',
        id: splitId,
        direction,
        ratio: 0.5,
        a: node,
        b: { kind: 'leaf', id: newLeafId, pane: newPane },
      };
    }
    const a = replace(node.a);
    const b = replace(node.b);
    return a === node.a && b === node.b ? node : { ...node, a, b };
  };
  return replace(tree);
}

/**
 * Close a leaf: its sibling takes the parent's place. Refused (tree unchanged)
 * for the output pane, for the last remaining pane, and for an unknown id.
 */
export function closePane(tree: LayoutNode, leafId: string): LayoutNode {
  const leaf = findLeaf(tree, leafId);
  if (!leaf || leaf.pane === 'output') return tree;
  if (tree.kind === 'leaf') return tree;
  const remove = (node: LayoutNode): LayoutNode => {
    if (node.kind === 'leaf') return node;
    if (node.a.kind === 'leaf' && node.a.id === leafId) return node.b;
    if (node.b.kind === 'leaf' && node.b.id === leafId) return node.a;
    const a = remove(node.a);
    const b = remove(node.b);
    return a === node.a && b === node.b ? node : { ...node, a, b };
  };
  return remove(tree);
}

/** Set a split's ratio, clamped. A non-finite value or an unknown split: unchanged. */
export function setRatio(tree: LayoutNode, splitId: string, ratio: number): LayoutNode {
  if (!Number.isFinite(ratio)) return tree;
  const next = clampRatio(ratio);
  const walk = (node: LayoutNode): LayoutNode => {
    if (node.kind === 'leaf') return node;
    if (node.id === splitId) return node.ratio === next ? node : { ...node, ratio: next };
    const a = walk(node.a);
    const b = walk(node.b);
    return a === node.a && b === node.b ? node : { ...node, a, b };
  };
  return walk(tree);
}

/**
 * Change what a leaf shows. Refused (tree unchanged) when:
 * - the leaf is already of that kind;
 * - the kind is 'output' and another pane already is one;
 * - the leaf is the only output pane and would stop being one.
 */
export function setPaneKind(tree: LayoutNode, leafId: string, kind: PaneKind): LayoutNode {
  const leaf = findLeaf(tree, leafId);
  if (!leaf || leaf.pane === kind) return tree;
  if (kind === 'output' && countKind(tree, 'output') >= 1) return tree;
  if (kind === 'original' && countKind(tree, 'output') <= 1) return tree;
  const walk = (node: LayoutNode): LayoutNode => {
    if (node.kind === 'leaf') return node.id === leafId ? { ...node, pane: kind } : node;
    const a = walk(node.a);
    const b = walk(node.b);
    return a === node.a && b === node.b ? node : { ...node, a, b };
  };
  return walk(tree);
}

/* -------------------------------------------------------------------------- */
/* Repair and storage                                                         */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Read one node from unknown data. Null when nothing usable is there. */
function readNode(value: unknown, seen: Set<string>): LayoutNode | null {
  if (!isRecord(value)) return null;
  const idIsUsable = typeof value.id === 'string' && value.id.length > 0 && !seen.has(value.id);
  if (value.kind === 'leaf') {
    const pane: PaneKind = value.pane === 'output' ? 'output' : 'original';
    const id = idIsUsable ? (value.id as string) : freshIds(DEFAULT_LAYOUT, 1)[0];
    seen.add(id);
    return { kind: 'leaf', id, pane };
  }
  if (value.kind === 'split') {
    const direction: SplitDirection = value.direction === 'column' ? 'column' : 'row';
    const ratio = typeof value.ratio === 'number' ? clampRatio(value.ratio) : 0.5;
    const id = idIsUsable ? (value.id as string) : freshIds(DEFAULT_LAYOUT, 1)[0];
    seen.add(id);
    const a = readNode(value.a, seen);
    const b = readNode(value.b, seen);
    // A split with one broken side collapses onto the side that survived.
    if (a && b) return { kind: 'split', id, direction, ratio, a, b };
    return a ?? b;
  }
  return null;
}

function mapLeaves(tree: LayoutNode, fn: (leaf: LeafNode) => LeafNode): LayoutNode {
  if (tree.kind === 'leaf') return fn(tree);
  return { ...tree, a: mapLeaves(tree.a, fn), b: mapLeaves(tree.b, fn) };
}

/**
 * Repair whatever was stored: unknown or old data becomes a valid tree.
 * - no usable data: DEFAULT_LAYOUT;
 * - exactly one output pane: extra output panes become original panes, and a
 *   missing output pane is added as a new pane on the right of the whole layout;
 * - ratios are clamped, missing ids are filled in, duplicate ids are renamed.
 */
export function normalizeLayout(value: unknown): LayoutNode {
  const root = readNode(value, new Set<string>()) ?? DEFAULT_LAYOUT;

  let outputs = 0;
  const single = mapLeaves(root, (leaf) => {
    if (leaf.pane !== 'output') return leaf;
    outputs += 1;
    return outputs > 1 ? { ...leaf, pane: 'original' } : leaf;
  });
  if (outputs > 0) return single;

  const [splitId, leafId] = freshIds(single, 2);
  return {
    kind: 'split',
    id: splitId,
    direction: 'row',
    ratio: 0.5,
    a: single,
    b: { kind: 'leaf', id: leafId, pane: 'output' },
  };
}

interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): KeyValueStorage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** The stored layout, repaired through normalizeLayout. Anything unreadable: DEFAULT_LAYOUT. */
export function readStoredLayout(
  storage: KeyValueStorage | null = defaultStorage(),
  key: string = LAYOUT_STORAGE_KEY,
): LayoutNode {
  if (!storage) return DEFAULT_LAYOUT;
  try {
    const raw = storage.getItem(key);
    if (!raw) return DEFAULT_LAYOUT;
    return normalizeLayout(JSON.parse(raw));
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function writeStoredLayout(
  tree: LayoutNode,
  storage: KeyValueStorage | null = defaultStorage(),
  key: string = LAYOUT_STORAGE_KEY,
): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(tree));
  } catch {
    // Quota or blocked storage: the layout still works for this session.
  }
}
