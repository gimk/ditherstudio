/**
 * Keyboard shortcuts of the canvas-first shell.
 *
 * S, G, C, D, L open a popover (the same key again closes it). E opens the Export
 * popover. B toggles the before/after compare. Escape closes the popover if one is open, else the sheet.
 * Keys are ignored while a text field, a select or an editable area has focus,
 * and when Ctrl, Meta or Alt is held (those belong to undo, paste and the browser).
 */

import { useEffect } from 'react';

import {
  closeExport,
  closePopover,
  closeSheet,
  getShellState,
  setCompare,
  toggleExport,
  togglePopover,
  type PopoverId,
} from './uiState';

const POPOVER_KEYS: Record<string, PopoverId> = {
  s: 'source',
  g: 'grid',
  c: 'content',
  d: 'drive',
  y: 'layers',
  l: 'looks',
};

function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  const tag = element.tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || element.isContentEditable === true;
}

/** Install the shell keys on the window. Call once, from the shell. */
export function useShellShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      // A modal dialog owns the keyboard: Escape answers it, letters do nothing.
      if ((event.target as Element | null)?.closest?.('dialog[open]')) return;

      if (event.key === 'Escape') {
        const state = getShellState();
        if (state.exportOpen) closeExport();
        else if (state.popover !== null) closePopover();
        else if (state.sheetOpen) closeSheet();
        return;
      }

      const key = event.key.toLowerCase();
      const popover = POPOVER_KEYS[key];
      if (popover !== undefined) {
        togglePopover(popover);
        return;
      }
      if (key === 'b') setCompare(!getShellState().compare);
      if (key === 'e') toggleExport();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
