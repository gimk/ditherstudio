/**
 * UI state of the canvas-first shell: which popover is open, the side sheet,
 * before/after compare, the canvas surround, and "the user is dragging on the
 * canvas" (the floating tools hide while it is true).
 *
 * A module store (not React context) so the dock, the popovers, the sheet, the
 * step pages and the viewport can all read and write it without a provider.
 * Only the sheet, its tab, its width and the surround persist.
 *
 * The sheet tabs follow the order of the work — Source (one image for every layer),
 * then Layers, then the layer steps Grid, Content and Drive — in `SHEET_TABS`. The
 * order is the only thing that list decides: the default tab stays Grid.
 */

import { useSyncExternalStore } from 'react';

export type StepId = 'grid' | 'content' | 'drive';
export type SheetTab = 'source' | StepId | 'layers';
export type PopoverId = SheetTab | 'looks';
export type Surround = 'black' | 'grey' | 'paper';

export interface ShellState {
  /** The open popover above the dock, or null. */
  popover: PopoverId | null;
  /** The Export popover under the top bar. */
  exportOpen: boolean;
  /** The side sheet with every setting. Opening it closes the popover. */
  sheetOpen: boolean;
  sheetTab: SheetTab;
  /** Before/after compare over the output. */
  compare: boolean;
  /** The colour around the artwork, separate from the UI theme. */
  surround: Surround;
  /** True while the pointer drags on the canvas. */
  interacting: boolean;
}

const STORAGE_KEY = 'dither-rework:shell';

export const SURROUND_COLORS: Record<Surround, string> = {
  black: '#0c0c0c',
  grey: '#3a3a3a',
  paper: '#efe9dc',
};

export const DEFAULT_SHELL_STATE: ShellState = {
  popover: null,
  exportOpen: false,
  sheetOpen: false,
  sheetTab: 'grid',
  compare: false,
  surround: 'black',
  interacting: false,
};

const SHEET_TABS: readonly SheetTab[] = ['source', 'layers', 'grid', 'content', 'drive'];
const SURROUNDS: readonly Surround[] = ['black', 'grey', 'paper'];

interface Persisted {
  sheetOpen?: unknown;
  sheetTab?: unknown;
  surround?: unknown;
}

/** Read the persisted part; anything unknown falls back to the default. Pure. */
export function parseShellState(raw: string | null): ShellState {
  if (!raw) return DEFAULT_SHELL_STATE;
  try {
    const value = JSON.parse(raw) as Persisted;
    return {
      ...DEFAULT_SHELL_STATE,
      sheetOpen: value.sheetOpen === true,
      sheetTab: SHEET_TABS.includes(value.sheetTab as SheetTab) ? (value.sheetTab as SheetTab) : 'grid',
      surround: SURROUNDS.includes(value.surround as Surround) ? (value.surround as Surround) : 'black',
    };
  } catch {
    return DEFAULT_SHELL_STATE;
  }
}

function load(): ShellState {
  try {
    return parseShellState(localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_SHELL_STATE;
  }
}

let state: ShellState = typeof localStorage === 'undefined' ? DEFAULT_SHELL_STATE : load();
const listeners = new Set<() => void>();

function set(next: Partial<ShellState>): void {
  const merged = { ...state, ...next };
  const changed = (Object.keys(merged) as (keyof ShellState)[]).some((key) => merged[key] !== state[key]);
  if (!changed) return;
  state = merged;
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ sheetOpen: state.sheetOpen, sheetTab: state.sheetTab, surround: state.surround }),
    );
  } catch {
    // Blocked storage: the state still holds for this session.
  }
  for (const listener of listeners) listener();
}

export function getShellState(): ShellState {
  return state;
}

export function subscribeShell(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Read a slice of the shell state. Return a primitive or a stable value. */
export function useShell<T>(select: (s: ShellState) => T): T {
  return useSyncExternalStore(
    subscribeShell,
    () => select(state),
    () => select(DEFAULT_SHELL_STATE),
  );
}

/** Open a popover; the same id again closes it. Closes nothing else. */
export function togglePopover(id: PopoverId): void {
  set({ popover: state.popover === id ? null : id, exportOpen: false });
}

/** Open or close the Export popover. It closes the dock popover: one floating tool at a time. */
export function toggleExport(): void {
  set({ exportOpen: !state.exportOpen, popover: null });
}

export function closeExport(): void {
  set({ exportOpen: false });
}

export function closePopover(): void {
  set({ popover: null });
}

/** Open the side sheet on a tab. It closes the popover: at most two floating layers. */
export function openSheet(tab: SheetTab): void {
  set({ sheetOpen: true, sheetTab: tab, popover: null });
}

export function closeSheet(): void {
  set({ sheetOpen: false });
}

export function setCompare(on: boolean): void {
  set({ compare: on });
}

export function setSurround(surround: Surround): void {
  set({ surround });
}

export function setInteracting(on: boolean): void {
  set({ interacting: on });
}

/** For tests: put the store back to the default. */
export function resetShellStateForTests(): void {
  state = DEFAULT_SHELL_STATE;
  for (const listener of listeners) listener();
}
