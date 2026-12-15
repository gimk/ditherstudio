import { describe, expect, it } from 'vitest';

import { splitGlyphs } from './segment';

describe('splitGlyphs', () => {
  it('splits ASCII into one glyph per character, keeping spaces', () => {
    expect(splitGlyphs(' .:-=+*#%@')).toEqual([' ', '.', ':', '-', '=', '+', '*', '#', '%', '@']);
  });

  it('keeps a leading and an inner space of a ramp', () => {
    expect(splitGlyphs(' 01 1')).toEqual([' ', '0', '1', ' ', '1']);
  });

  it('splits block elements one per code point', () => {
    expect(splitGlyphs(' ░▒▓█')).toEqual([' ', '░', '▒', '▓', '█']);
    expect(splitGlyphs(' ▁▂▃▄▅▆▇█')).toHaveLength(9);
  });

  it('splits braille patterns one per code point', () => {
    expect(splitGlyphs(' ⠁⠃⠇⠗⠷⠿')).toEqual([' ', '⠁', '⠃', '⠇', '⠗', '⠷', '⠿']);
  });

  it('keeps an emoji with a skin-tone modifier as one glyph', () => {
    expect(splitGlyphs('a👍🏽b')).toEqual(['a', '👍🏽', 'b']);
  });

  it('keeps a surrogate pair as one glyph', () => {
    expect(splitGlyphs('x🙂')).toEqual(['x', '🙂']);
  });

  it('keeps a combining mark with its base letter', () => {
    expect(splitGlyphs('e\u0301o')).toEqual(['e\u0301', 'o']);
  });

  it('splits a string with no characters into nothing', () => {
    expect(splitGlyphs('')).toEqual([]);
  });

  it('is lossless: the pieces join back into the input', () => {
    for (const chars of [' .:-=+*#%@', ' ⠁⠃⠇⠗⠷⠿', 'a👍🏽b', 'e\u0301o\u0308u']) {
      expect(splitGlyphs(chars).join('')).toBe(chars);
    }
  });
});
