/**
 * The widths of the side panels, in px: UI state, kept in localStorage.
 * One spec per panel (the right inspector, the left source panel). The clamp
 * and the read/write are pure so they can be tested without a DOM.
 */

import { useCallback, useEffect, useState } from 'react';

export interface PanelWidthSpec {
  key: string;
  defaultWidth: number;
  min: number;
  max: number;
}

/** The right inspector panel. */
export const INSPECTOR_WIDTH: PanelWidthSpec = {
  key: 'dither-rework:panel-width',
  defaultWidth: 440,
  min: 360,
  max: 720,
};

/** The settings sheet on the right of the canvas-first shell. */
export const SHEET_WIDTH: PanelWidthSpec = {
  key: 'dither-rework:sheet-width',
  defaultWidth: 440,
  min: 360,
  max: 720,
};

/** The left source panel: the original image and its settings. */
export const SOURCE_PANEL_WIDTH: PanelWidthSpec = {
  key: 'dither-rework:source-width',
  defaultWidth: 320,
  min: 260,
  max: 560,
};

// Kept for the existing callers of the inspector width.
export const PANEL_WIDTH_STORAGE_KEY = INSPECTOR_WIDTH.key;
export const DEFAULT_PANEL_WIDTH = INSPECTOR_WIDTH.defaultWidth;
export const MIN_PANEL_WIDTH = INSPECTOR_WIDTH.min;
export const MAX_PANEL_WIDTH = INSPECTOR_WIDTH.max;

export function clampWidth(spec: PanelWidthSpec, width: number): number {
  if (!Number.isFinite(width)) return spec.defaultWidth;
  return Math.round(Math.min(spec.max, Math.max(spec.min, width)));
}

export function clampPanelWidth(width: number): number {
  return clampWidth(INSPECTOR_WIDTH, width);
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

export function readWidth(spec: PanelWidthSpec, storage: KeyValueStorage | null = defaultStorage()): number {
  if (!storage) return spec.defaultWidth;
  try {
    const raw = storage.getItem(spec.key);
    if (raw === null) return spec.defaultWidth;
    return clampWidth(spec, Number(raw));
  } catch {
    return spec.defaultWidth;
  }
}

export function writeWidth(
  spec: PanelWidthSpec,
  width: number,
  storage: KeyValueStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(spec.key, String(clampWidth(spec, width)));
  } catch {
    // Blocked storage: the width still holds for this session.
  }
}

export function readPanelWidth(storage: KeyValueStorage | null = defaultStorage()): number {
  return readWidth(INSPECTOR_WIDTH, storage);
}

export function writePanelWidth(width: number, storage: KeyValueStorage | null = defaultStorage()): void {
  writeWidth(INSPECTOR_WIDTH, width, storage);
}

/** A panel width, clamped on every set and saved as it changes. */
export function useStoredWidth(spec: PanelWidthSpec): [number, (width: number) => void] {
  const [width, setWidthState] = useState(() => readWidth(spec));
  useEffect(() => writeWidth(spec, width), [spec, width]);
  const setWidth = useCallback((next: number) => setWidthState(clampWidth(spec, next)), [spec]);
  return [width, setWidth];
}

/** The inspector width. */
export function usePanelWidth(): [number, (width: number) => void] {
  return useStoredWidth(INSPECTOR_WIDTH);
}
