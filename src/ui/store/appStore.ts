/**
 * Application state (rework-plan.md §7.3): one document store plus the small,
 * non-undoable UI state the inspector needs, and the wiring around them.
 *
 * - `createAppStore()` makes the document store, restoring the last project from
 *   localStorage (through `normalizeProject`, so an old or broken file still opens).
 * - `startPersistence()` writes the project back, debounced, and flushes on unload.
 * - `installHistoryShortcuts()` gives Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z and Ctrl+Y.
 *
 * Kept framework-free apart from the React bindings at the bottom, so the tests
 * can drive it in a plain node process.
 */

import { createContext, createElement, useContext, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';

import { createDefaultProject } from '../../core/document/defaults';
import { defaultSelectedContentId, findContent } from '../../core/document/layers';
import { normalizeProject } from '../../core/document/normalize';
import type { ContentLayer, GridLayer, Project } from '../../core/document/types';
import { createDocumentStore } from './documentStore';
import type { DocumentStore } from './documentStore';

export const PROJECT_STORAGE_KEY = 'dither-rework:project';
/** Long enough that a slider drag writes once, short enough that a reload keeps it. */
export const SAVE_DEBOUNCE_MS = 300;

/* -------------------------------------------------------------------------- */
/* Storage                                                                    */
/* -------------------------------------------------------------------------- */

/** The two methods of `localStorage` this module uses. */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): KeyValueStorage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    // Blocked storage throws on access, not on use.
    return null;
  }
}

/** The stored project, or null when there is none or it cannot be read. */
export function readStoredProject(
  storage: KeyValueStorage | null = defaultStorage(),
  key: string = PROJECT_STORAGE_KEY,
): Project | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    return normalizeProject(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function persistProject(
  project: Project,
  storage: KeyValueStorage | null = defaultStorage(),
  key: string = PROJECT_STORAGE_KEY,
): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(project));
  } catch {
    // Quota or private mode: the session still works, it just will not restore.
  }
}

/**
 * Most columns a restored project opens with. Matches the column slider's end
 * (`GridSection`): more can be typed after a warning, but never on a restore.
 */
export const SAFE_START_COLUMNS = 500;

/**
 * The project with its column count lowered to `SAFE_START_COLUMNS` when it is
 * higher; the same object when nothing changes.
 *
 * A project is saved as it is edited, so a column count that makes the page run
 * out of memory is also the one the next load restores, and every reload
 * crashed again. Opening with fewer columns breaks that loop; the user can
 * type the larger count again, past the warning.
 */
export function withSafeColumns(project: Project): Project {
  let changed = false;
  const grids = project.grids.map((gridLayer) => {
    const grid = gridLayer.grid as { columns?: unknown };
    if (typeof grid.columns !== 'number' || grid.columns <= SAFE_START_COLUMNS) return gridLayer;
    changed = true;
    return {
      ...gridLayer,
      grid: { ...gridLayer.grid, columns: SAFE_START_COLUMNS },
    } as typeof gridLayer;
  });
  return changed ? { ...project, grids } : project;
}

/** The project to open with: the stored one when there is one, else the default. */
export function loadInitialProject(
  storage: KeyValueStorage | null = defaultStorage(),
): Project {
  const stored = readStoredProject(storage);
  return stored ? withSafeColumns(stored) : createDefaultProject();
}

/**
 * Save every document change, at most once per `delay`. The returned function
 * stops listening and flushes anything still waiting, so closing the tab does
 * not lose the last edit.
 */
export function startPersistence(
  store: DocumentStore,
  options: { delay?: number; storage?: KeyValueStorage | null; key?: string } = {},
): () => void {
  const delay = options.delay ?? SAVE_DEBOUNCE_MS;
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const key = options.key ?? PROJECT_STORAGE_KEY;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;

  const flush = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!dirty) return;
    dirty = false;
    persistProject(store.getState(), storage, key);
  };

  const unsubscribe = store.subscribe(() => {
    dirty = true;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!dirty) return;
      dirty = false;
      persistProject(store.getState(), storage, key);
    }, delay);
  });

  return () => {
    unsubscribe();
    flush();
  };
}

/* -------------------------------------------------------------------------- */
/* Keyboard: undo / redo                                                      */
/* -------------------------------------------------------------------------- */

type KeyEventTarget = Pick<Window, 'addEventListener' | 'removeEventListener'>;

/** Text fields keep their own undo, and a shortcut there would eat a keystroke. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const element = target as { tagName?: unknown; isContentEditable?: unknown; type?: unknown };
  const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    // Range and colour inputs do not accept text, so undo should still work.
    const type = typeof element.type === 'string' ? element.type.toLowerCase() : 'text';
    return !['range', 'color', 'checkbox', 'radio', 'button', 'submit', 'file'].includes(type);
  }
  return element.isContentEditable === true;
}

/**
 * Cmd/Ctrl+Z undo, Shift+Cmd/Ctrl+Z and Ctrl+Y redo. Returns an unsubscribe.
 */
export function installHistoryShortcuts(store: DocumentStore, target: KeyEventTarget): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!event.metaKey && !event.ctrlKey) return;
    if (event.altKey) return;
    if (isTypingTarget(event.target)) return;

    const key = event.key.toLowerCase();
    if (key === 'z') {
      event.preventDefault();
      if (event.shiftKey) store.redo();
      else store.undo();
      return;
    }
    if (key === 'y' && event.ctrlKey) {
      event.preventDefault();
      store.redo();
    }
  };

  target.addEventListener('keydown', onKeyDown as EventListener);
  return () => target.removeEventListener('keydown', onKeyDown as EventListener);
}

/* -------------------------------------------------------------------------- */
/* UI state: not undoable, not persisted                                     */
/* -------------------------------------------------------------------------- */

export interface SourceInfo {
  /** Natural size of the decoded source image, in source pixels. */
  width: number;
  height: number;
  name: string;
}

export interface UiState {
  source: SourceInfo | null;
  sourceStatus: 'empty' | 'loading' | 'ready' | 'error';
  /** Plain-language error or hint shown above the inspector sections. */
  message: string | null;
  /** The crop editor is open over the viewport. */
  cropEditing: boolean;
  /** A file is being dragged over the viewport. */
  dropping: boolean;
  /**
   * 256-bin histogram of the adjusted image's perceptual lightness, for the
   * levels widget (§4.2).
   *
   * Here rather than in the document because it is derived from the working
   * image: it is neither undoable nor worth persisting, and it changes size with
   * the source. `undefined` means "not sampled yet" — the widget still draws,
   * it just has no bars and cannot run auto levels.
   */
  imageHistogram: Uint32Array | undefined;
  /** Selected content id, or null to select the top content of the top grid. */
  selectedContentId: string | null;
}

export interface SelectedLocation {
  grid: GridLayer;
  gridIndex: number;
  content: ContentLayer;
  contentIndex: number;
  /** Index in `flattenGrids(project)`. */
  flatIndex: number;
}

export function resolveSelectedContent(
  project: Project,
  selectedContentId: string | null,
): SelectedLocation {
  const id =
    selectedContentId && findContent(project, selectedContentId)
      ? selectedContentId
      : defaultSelectedContentId(project);
  const loc = findContent(project, id)!;
  let flatIndex = 0;
  for (let gi = 0; gi < loc.gridIndex; gi += 1) {
    flatIndex += project.grids[gi].contents.length;
  }
  flatIndex += loc.contentIndex;
  return { ...loc, flatIndex };
}

export function createDefaultUiState(): UiState {
  return {
    source: null,
    sourceStatus: 'empty',
    message: null,
    cropEditing: false,
    dropping: false,
    imageHistogram: undefined,
    selectedContentId: null,
  };
}

export interface UiStore {
  getState(): UiState;
  subscribe(listener: () => void): () => void;
  update(fn: (state: UiState) => UiState): void;
}

export function createUiStore(initial: UiState = createDefaultUiState()): UiStore {
  let state = initial;
  const listeners = new Set<() => void>();

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update(fn) {
      const next = fn(state);
      if (next === state) return;
      state = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

/* -------------------------------------------------------------------------- */
/* The app store                                                             */
/* -------------------------------------------------------------------------- */

export interface AppStore {
  document: DocumentStore;
  ui: UiStore;
}

export function createAppStore(initial?: Project): AppStore {
  return {
    document: createDocumentStore(initial ?? loadInitialProject()),
    ui: createUiStore(),
  };
}

/* -------------------------------------------------------------------------- */
/* React bindings                                                            */
/* -------------------------------------------------------------------------- */

const AppStoreContext = createContext<AppStore | null>(null);

export function AppStoreProvider({
  store,
  children,
}: {
  store: AppStore;
  children?: ReactNode;
}) {
  return createElement(AppStoreContext.Provider, { value: store }, children);
}

export function useAppStore(): AppStore {
  const store = useContext(AppStoreContext);
  if (!store) throw new Error('useAppStore must be used inside an AppStoreProvider.');
  return store;
}

export function useUiState<T>(selector: (state: UiState) => T): T {
  const { ui } = useAppStore();
  return useSyncExternalStore(
    ui.subscribe,
    () => selector(ui.getState()),
    () => selector(ui.getState()),
  );
}
