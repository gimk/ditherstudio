import { describe, expect, it, vi } from 'vitest';

import { createDocumentStore, shallowEqual } from './documentStore';
import { createDefaultProject } from '../../core/document/defaults';
import type { Project } from '../../core/document/types';

function withOpacity(project: Project, opacity: number): Project {
  const [grid, ...restGrids] = project.grids;
  const [content, ...restContents] = grid.contents;
  return {
    ...project,
    grids: [{ ...grid, contents: [{ ...content, opacity }, ...restContents] }, ...restGrids],
  };
}

describe('createDocumentStore', () => {
  it('starts with the given project, or a default one', () => {
    const initial = createDefaultProject();
    expect(createDocumentStore(initial).getState()).toBe(initial);

    const fallback = createDocumentStore();
    expect(fallback.getState().version).toBe(2);
    expect(fallback.getState().grids).toHaveLength(1);
  });

  it('updates the document and notifies listeners', () => {
    const initial = createDefaultProject();
    const store = createDocumentStore(initial);
    const listener = vi.fn();
    store.subscribe(listener);

    store.update((p) => withOpacity(p, 0.25));

    expect(store.getState().grids[0].contents[0].opacity).toBe(0.25);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.canUndo()).toBe(true);
  });

  it('does not notify for an edit that changes nothing', () => {
    const store = createDocumentStore(createDefaultProject());
    const listener = vi.fn();
    store.subscribe(listener);

    store.update((p) => p);

    expect(listener).not.toHaveBeenCalled();
    expect(store.canUndo()).toBe(false);
  });

  it('undoes and redoes, notifying each time', () => {
    const initial = createDefaultProject();
    const store = createDocumentStore(initial);
    const listener = vi.fn();
    store.subscribe(listener);

    store.update((p) => withOpacity(p, 0.5));
    store.undo();
    expect(store.getState().grids[0].contents[0].opacity).toBe(1);
    expect(store.canRedo()).toBe(true);

    store.redo();
    expect(store.getState().grids[0].contents[0].opacity).toBe(0.5);

    // Nothing left to redo: no change, no notification.
    listener.mockClear();
    store.redo();
    expect(listener).not.toHaveBeenCalled();
  });

  it('coalesces a drag into one undo step', () => {
    const initial = createDefaultProject();
    const store = createDocumentStore(initial);

    for (let i = 1; i <= 10; i += 1) {
      store.update((p) => withOpacity(p, i / 20), { coalesceKey: 'opacity' });
    }
    expect(store.getState().grids[0].contents[0].opacity).toBeCloseTo(0.5);

    store.undo();
    expect(store.getState().grids[0].contents[0].opacity).toBe(1);
    expect(store.canUndo()).toBe(false);
  });

  it('ends coalescing on demand, so the next drag is its own step', () => {
    const initial = createDefaultProject();
    const store = createDocumentStore(initial);

    store.update((p) => withOpacity(p, 0.3), { coalesceKey: 'opacity' });
    store.endCoalesce();
    store.update((p) => withOpacity(p, 0.6), { coalesceKey: 'opacity' });

    store.undo();
    expect(store.getState().grids[0].contents[0].opacity).toBe(0.3);
    store.undo();
    expect(store.getState().grids[0].contents[0].opacity).toBe(1);
  });

  it('replaces the document and clears the history', () => {
    const store = createDocumentStore(createDefaultProject());
    store.update((p) => withOpacity(p, 0.2));
    expect(store.canUndo()).toBe(true);

    const listener = vi.fn();
    store.subscribe(listener);

    const loaded = createDefaultProject();
    loaded.canvas.width = 3000;
    store.replace(loaded);

    expect(store.getState()).toBe(loaded);
    expect(store.canUndo()).toBe(false);
    expect(store.canRedo()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes cleanly', () => {
    const store = createDocumentStore(createDefaultProject());
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.update((p) => withOpacity(p, 0.4));
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    store.update((p) => withOpacity(p, 0.8));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('notifies every listener once per change', () => {
    const store = createDocumentStore(createDefaultProject());
    const first = vi.fn();
    const second = vi.fn();
    store.subscribe(first);
    store.subscribe(second);

    store.update((p) => withOpacity(p, 0.7));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('keeps getState stable between changes', () => {
    const store = createDocumentStore(createDefaultProject());
    const before = store.getState();
    expect(store.getState()).toBe(before);

    store.update((p) => withOpacity(p, 0.9));
    expect(store.getState()).not.toBe(before);
  });
});

describe('shallowEqual', () => {
  it('compares flat objects and arrays by value', () => {
    expect(shallowEqual({ a: 1, b: 'x' }, { a: 1, b: 'x' })).toBe(true);
    expect(shallowEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(shallowEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(shallowEqual([1, 2, 3], [1, 2, 3])).toBe(true);
    expect(shallowEqual([1, 2, 3], [1, 2])).toBe(false);
    expect(shallowEqual('a', 'a')).toBe(true);
    expect(shallowEqual('a', 'b')).toBe(false);
    expect(shallowEqual(null, {})).toBe(false);
    expect(shallowEqual({ nested: { x: 1 } }, { nested: { x: 1 } })).toBe(false);
  });
});
