/**
 * Document store: the Project plus its undo history, exposed to React through
 * `useSyncExternalStore` (rework-plan.md §7.3). No new dependency.
 *
 * - `createDocumentStore` is framework-free; the engine and tests use it directly.
 * - `useDocument` selects a slice and only re-renders when that slice changes.
 * - `DocumentStoreProvider` / `useDocumentStore` hand the store down the tree.
 */

import { createContext, createElement, useCallback, useContext, useRef, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { Project } from '../../core/document/types';
import { createDefaultProject } from '../../core/document/defaults';
import { createHistory } from '../../core/document/history';

export interface UpdateOptions {
  /** Commits that share a key and follow each other merge into a single undo step. */
  coalesceKey?: string;
}

export interface DocumentStore {
  getState(): Project;
  /** Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Apply an edit. Listeners are notified only when the document changes. */
  update(fn: (p: Project) => Project, opts?: UpdateOptions): void;
  /** Load a document (keeps it as is) and clear the undo history. */
  replace(p: Project): void;
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  endCoalesce(): void;
}

export function createDocumentStore(initial: Project = createDefaultProject()): DocumentStore {
  let history = createHistory(initial);
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  return {
    getState: () => history.present(),

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    update(fn, opts) {
      const next = fn(history.present());
      if (history.commit(next, opts)) notify();
    },

    replace(p) {
      history = createHistory(p);
      notify();
    },

    undo() {
      if (history.undo()) notify();
    },

    redo() {
      if (history.redo()) notify();
    },

    canUndo: () => history.canUndo(),
    canRedo: () => history.canRedo(),
    endCoalesce: () => {
      history.endCoalesce();
    },
  };
}

/* -------------------------------------------------------------------------- */
/* React bindings                                                             */
/* -------------------------------------------------------------------------- */

/** Default comparison: identity. Use it for primitives and stable references. */
export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => Object.is(item, b[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const aKeys = Object.keys(ao);
  const bKeys = Object.keys(bo);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => Object.prototype.hasOwnProperty.call(bo, key) && Object.is(ao[key], bo[key]));
}

/**
 * Read a slice of the document.
 *
 * The selected value is memoized: when the newly selected value `isEqual`s the previous
 * one, the previous reference is returned, so a selector that builds a new object with
 * equal content does not re-render forever.
 */
export function useDocument<T>(
  store: DocumentStore,
  selector: (p: Project) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const cache = useRef<{ state: Project; selector: (p: Project) => T; value: T } | null>(null);
  const selectorRef = useRef(selector);
  const isEqualRef = useRef(isEqual);
  selectorRef.current = selector;
  isEqualRef.current = isEqual;

  const getSnapshot = useCallback(() => {
    const state = store.getState();
    const previous = cache.current;
    const select = selectorRef.current;
    // A new selector (for example, another layer id) must be run again on the same state.
    if (previous && previous.state === state && previous.selector === select) return previous.value;

    let value = select(state);
    if (previous && isEqualRef.current(previous.value, value)) value = previous.value;
    cache.current = { state, selector: select, value };
    return value;
  }, [store]);

  const getServerSnapshot = useCallback(() => selectorRef.current(store.getState()), [store]);

  return useSyncExternalStore(store.subscribe, getSnapshot, getServerSnapshot);
}

const DocumentStoreContext = createContext<DocumentStore | null>(null);

export function DocumentStoreProvider({
  store,
  children,
}: {
  store: DocumentStore;
  children?: ReactNode;
}) {
  return createElement(DocumentStoreContext.Provider, { value: store }, children);
}

export function useDocumentStore(): DocumentStore {
  const store = useContext(DocumentStoreContext);
  if (!store) throw new Error('useDocumentStore must be used inside a DocumentStoreProvider.');
  return store;
}
