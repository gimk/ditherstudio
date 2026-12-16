import { afterEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_SHELL_STATE,
  closePopover,
  getShellState,
  openSheet,
  parseShellState,
  resetShellStateForTests,
  togglePopover,
} from './uiState';

afterEach(() => resetShellStateForTests());

describe('parseShellState', () => {
  it('returns the default for missing or broken data', () => {
    expect(parseShellState(null)).toEqual(DEFAULT_SHELL_STATE);
    expect(parseShellState('{oops')).toEqual(DEFAULT_SHELL_STATE);
  });

  it('keeps known values and drops unknown ones', () => {
    const parsed = parseShellState(JSON.stringify({ sheetOpen: true, sheetTab: 'drive', surround: 'neon' }));
    expect(parsed.sheetOpen).toBe(true);
    expect(parsed.sheetTab).toBe('drive');
    expect(parsed.surround).toBe('black');
    expect(parsed.popover).toBeNull();
  });
});

describe('popover and sheet', () => {
  it('toggles a popover with the same id', () => {
    togglePopover('grid');
    expect(getShellState().popover).toBe('grid');
    togglePopover('grid');
    expect(getShellState().popover).toBeNull();
  });

  it('switches to another popover directly', () => {
    togglePopover('grid');
    togglePopover('looks');
    expect(getShellState().popover).toBe('looks');
    closePopover();
    expect(getShellState().popover).toBeNull();
  });

  it('closes the popover when the sheet opens', () => {
    togglePopover('content');
    openSheet('drive');
    expect(getShellState()).toMatchObject({ popover: null, sheetOpen: true, sheetTab: 'drive' });
  });
});
