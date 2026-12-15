import { describe, expect, it } from 'vitest';

import type { NameContext } from '../../../core/expr/formula';
import {
  analyzeFormula,
  applyCompletion,
  applySuggestion,
  expectedType,
  underlineSegments,
  wantsCompletions,
} from './formulaState';

const NAMES: NameContext = { derived: [], knobs: [] };

describe('formulaState', () => {
  it('rejects empty text and accepts valid formulas', () => {
    const empty = analyzeFormula('   ', NAMES, 'number');
    expect(empty.ok).toBe(false);

    const valid = analyzeFormula('darkness * 1.2', NAMES, 'number');
    expect(valid.ok).toBe(true);
  });

  it('reports typo with suggestion and applies it', () => {
    const bad = analyzeFormula('brigtness', NAMES, 'number');
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors[0].suggestion).toBe('brightness');
      const fixed = applySuggestion('brigtness', bad.errors[0]);
      expect(fixed).toBe('brightness');
      expect(analyzeFormula(fixed, NAMES, 'number').ok).toBe(true);
    }
  });

  it('applies completion over the word before cursor', () => {
    const result = applyCompletion('invert(dark', 11, {
      label: 'darkness',
      insert: 'darkness',
      detail: '1 - brightness',
      kind: 'channel',
    });
    expect(result).toEqual({ text: 'invert(darkness', cursor: 15 });
  });

  it('detects when completions popup should open', () => {
    expect(wantsCompletions('dark', 4)).toBe(true);
    expect(wantsCompletions('invert(', 7)).toBe(true);
    expect(wantsCompletions('darkness ', 9)).toBe(false);
  });

  it('splits text into underline segments for error spans', () => {
    const segments = underlineSegments('invert(brigtness)', [
      { message: 'Unknown name', start: 7, end: 16, suggestion: 'brightness' },
    ]);
    expect(segments).toEqual([
      { text: 'invert(', error: false },
      { text: 'brigtness', error: true },
      { text: ')', error: false },
    ]);
  });

  it('maps target to expected formula type', () => {
    expect(expectedType('color')).toBe('color');
    expect(expectedType('size')).toBe('number');
    expect(expectedType('derived')).toBe('number');
  });
});
