import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDefaultProject } from '../../core/document/defaults';
import { normalizeProject } from '../../core/document/normalize';
import { createDocumentStore } from './documentStore';
import {
  PROJECT_STORAGE_KEY,
  SAVE_DEBOUNCE_MS,
  installHistoryShortcuts,
  isTypingTarget,
  persistProject,
  readStoredProject,
  loadInitialProject,
  SAFE_START_COLUMNS,
  startPersistence,
  type KeyValueStorage,
} from './appStore';

function fakeStorage(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe('project persistence', () => {
  it('round-trips a project through normalizeProject', () => {
    const storage = fakeStorage();
    const project = createDefaultProject();
    project.canvas = { width: 800, height: 600, background: 'transparent' };

    persistProject(project, storage);
    const restored = readStoredProject(storage);

    expect(restored).not.toBeNull();
    expect(restored).toEqual(normalizeProject(JSON.parse(JSON.stringify(project))));
    expect(restored!.canvas).toEqual({ width: 800, height: 600, background: 'transparent' });
    // The link on the colour property survives the trip.
    expect(restored!.grids[0].contents[0].props.color).toEqual({
      kind: 'link',
      expr: { op: 'channel', id: 'color' },
    });
  });

  it('returns null for junk, for a missing key and for blocked storage', () => {
    const storage = fakeStorage();
    expect(readStoredProject(storage)).toBeNull();
    storage.setItem(PROJECT_STORAGE_KEY, '{not json');
    expect(readStoredProject(storage)).toBeNull();
    expect(readStoredProject(null)).toBeNull();
  });

  it('normalizes a partial stored document instead of failing', () => {
    const storage = fakeStorage();
    storage.setItem(PROJECT_STORAGE_KEY, JSON.stringify({ canvas: { width: 300 } }));
    const restored = readStoredProject(storage);
    expect(restored).not.toBeNull();
    expect(restored!.canvas.width).toBe(300);
    expect(restored!.canvas.height).toBe(createDefaultProject().canvas.height);
    expect(restored!.grids).toHaveLength(1);
  });
});

describe('safe start', () => {
  const withColumns = (columns: number) => {
    const project = createDefaultProject();
    return {
      ...project,
      grids: [{ ...project.grids[0], grid: { ...project.grids[0].grid, columns } }],
    } as typeof project;
  };

  it('opens a saved project with too many columns at the safe count', () => {
    const storage = fakeStorage();
    persistProject(withColumns(1000), storage);
    const grid = loadInitialProject(storage).grids[0].grid as { columns: number };
    expect(grid.columns).toBe(SAFE_START_COLUMNS);
  });

  it('leaves a normal column count alone', () => {
    const storage = fakeStorage();
    persistProject(withColumns(120), storage);
    const grid = loadInitialProject(storage).grids[0].grid as { columns: number };
    expect(grid.columns).toBe(120);
  });
});

describe('debounced saving', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes once per burst and flushes on dispose', () => {
    const storage = fakeStorage();
    const store = createDocumentStore(createDefaultProject());
    const stop = startPersistence(store, { storage, delay: SAVE_DEBOUNCE_MS });

    store.update((p) => ({ ...p, canvas: { ...p.canvas, width: 400 } }));
    store.update((p) => ({ ...p, canvas: { ...p.canvas, width: 500 } }));
    expect(storage.getItem(PROJECT_STORAGE_KEY)).toBeNull();

    vi.advanceTimersByTime(SAVE_DEBOUNCE_MS);
    const stored = JSON.parse(storage.getItem(PROJECT_STORAGE_KEY)!);
    expect(stored.canvas.width).toBe(500);

    // An edit still waiting when the caller disposes is written, not lost.
    store.update((p) => ({ ...p, canvas: { ...p.canvas, width: 600 } }));
    stop();
    expect(JSON.parse(storage.getItem(PROJECT_STORAGE_KEY)!).canvas.width).toBe(600);
    vi.advanceTimersByTime(SAVE_DEBOUNCE_MS * 2);
    expect(JSON.parse(storage.getItem(PROJECT_STORAGE_KEY)!).canvas.width).toBe(600);
  });
});

describe('undo shortcuts', () => {
  type Handler = (event: unknown) => void;

  function fakeTarget() {
    const handlers = new Map<string, Set<Handler>>();
    return {
      addEventListener(type: string, handler: EventListener) {
        const set = handlers.get(type) ?? new Set<Handler>();
        set.add(handler as unknown as Handler);
        handlers.set(type, set);
      },
      removeEventListener(type: string, handler: EventListener) {
        handlers.get(type)?.delete(handler as unknown as Handler);
      },
      dispatch(type: string, event: unknown) {
        for (const handler of handlers.get(type) ?? []) handler(event);
      },
      size(type: string) {
        return handlers.get(type)?.size ?? 0;
      },
    };
  }

  function keyEvent(key: string, mods: { meta?: boolean; ctrl?: boolean; shift?: boolean } = {}) {
    return {
      key,
      metaKey: mods.meta ?? false,
      ctrlKey: mods.ctrl ?? false,
      shiftKey: mods.shift ?? false,
      altKey: false,
      target: null,
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
    };
  }

  it('undoes and redoes with Cmd/Ctrl+Z, Shift, and Ctrl+Y', () => {
    const store = createDocumentStore(createDefaultProject());
    const target = fakeTarget();
    const stop = installHistoryShortcuts(store, target as unknown as Window);
    const before = store.getState().canvas.width;

    store.update((p) => ({ ...p, canvas: { ...p.canvas, width: 700 } }));
    expect(store.getState().canvas.width).toBe(700);

    const undo = keyEvent('z', { meta: true });
    target.dispatch('keydown', undo);
    expect(store.getState().canvas.width).toBe(before);
    expect(undo.prevented).toBe(true);

    target.dispatch('keydown', keyEvent('z', { meta: true, shift: true }));
    expect(store.getState().canvas.width).toBe(700);

    target.dispatch('keydown', keyEvent('z', { ctrl: true }));
    expect(store.getState().canvas.width).toBe(before);

    target.dispatch('keydown', keyEvent('y', { ctrl: true }));
    expect(store.getState().canvas.width).toBe(700);

    stop();
    expect(target.size('keydown')).toBe(0);
  });

  it('ignores keystrokes while typing', () => {
    expect(isTypingTarget({ tagName: 'INPUT', type: 'text' } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(true);
    // A slider or colour well cannot hold text, so undo still passes through.
    expect(isTypingTarget({ tagName: 'INPUT', type: 'range' } as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget({ tagName: 'DIV' } as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);

    const store = createDocumentStore(createDefaultProject());
    const target = fakeTarget();
    installHistoryShortcuts(store, target as unknown as Window);
    store.update((p) => ({ ...p, canvas: { ...p.canvas, width: 900 } }));
    const event = { ...keyEvent('z', { meta: true }), target: { tagName: 'INPUT', type: 'text' } };
    target.dispatch('keydown', event);
    expect(store.getState().canvas.width).toBe(900);
  });
});
