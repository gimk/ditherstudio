import { describe, expect, it } from 'vitest';

import type { Color } from '../document/types';
import {
  GRADIENT_MAX,
  GRADIENT_PRESETS,
  PALETTE_MAX,
  PALETTE_MIN,
  PALETTE_PRESETS,
  addStop,
  gradientToPalette,
  hexColor,
  paletteToGradient,
} from './colorLists';

const BLACK: Color = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: Color = { r: 1, g: 1, b: 1, a: 1 };
const RED: Color = { r: 1, g: 0, b: 0, a: 1 };

describe('addStop', () => {
  it('puts the new stop in the middle of the widest gap, coloured between its neighbours', () => {
    const stops = [
      { pos: 0, color: BLACK },
      { pos: 0.2, color: RED },
      { pos: 1, color: WHITE },
    ];
    const next = addStop(stops);
    expect(next).toHaveLength(4);
    // The widest gap is 0.2 → 1, so the new stop sits at 0.6, between red and white.
    expect(next[2].pos).toBeCloseTo(0.6, 5);
    expect(next[2].color.r).toBeCloseTo(1, 5);
    expect(next[2].color.g).toBeCloseTo(0.5, 5);
    expect(next[2].color.b).toBeCloseTo(0.5, 5);
  });

  it('keeps the input unchanged', () => {
    const stops = [
      { pos: 1, color: WHITE },
      { pos: 0, color: BLACK },
    ];
    addStop(stops);
    expect(stops[0].pos).toBe(1);
  });
});

describe('gradientToPalette and paletteToGradient', () => {
  it('lists gradient stops by position as palette colours', () => {
    const colors = gradientToPalette([
      { pos: 1, color: WHITE },
      { pos: 0, color: BLACK },
      { pos: 0.5, color: RED },
    ]);
    expect(colors).toEqual([BLACK, RED, WHITE]);
  });

  it('spreads palette colours evenly over 0–1 as stops', () => {
    const stops = paletteToGradient([BLACK, RED, WHITE]);
    expect(stops.map((stop) => stop.pos)).toEqual([0, 0.5, 1]);
    expect(stops.map((stop) => stop.color)).toEqual([BLACK, RED, WHITE]);
  });

  it('samples a palette longer than the gradient limit and keeps its first and last colours', () => {
    const colors: Color[] = Array.from({ length: PALETTE_MAX }, (_, i) => ({ r: i / (PALETTE_MAX - 1), g: 0, b: 0, a: 1 }));
    const stops = paletteToGradient(colors);
    expect(stops).toHaveLength(GRADIENT_MAX);
    expect(stops[0].color).toEqual(colors[0]);
    expect(stops[GRADIENT_MAX - 1].color).toEqual(colors[PALETTE_MAX - 1]);
    expect(stops[GRADIENT_MAX - 1].pos).toBe(1);
  });
});

describe('presets', () => {
  it('keeps every gradient preset within the stop limits, with positions in 0–1', () => {
    expect(GRADIENT_PRESETS.length).toBeGreaterThanOrEqual(3);
    for (const preset of GRADIENT_PRESETS) {
      expect(preset.stops.length, preset.name).toBeGreaterThanOrEqual(2);
      expect(preset.stops.length, preset.name).toBeLessThanOrEqual(GRADIENT_MAX);
      for (const stop of preset.stops) {
        expect(stop.pos, preset.name).toBeGreaterThanOrEqual(0);
        expect(stop.pos, preset.name).toBeLessThanOrEqual(1);
      }
    }
  });

  it('keeps every palette preset within the colour limits', () => {
    expect(PALETTE_PRESETS.length).toBeGreaterThanOrEqual(3);
    for (const preset of PALETTE_PRESETS) {
      expect(preset.colors.length, preset.name).toBeGreaterThanOrEqual(PALETTE_MIN);
      expect(preset.colors.length, preset.name).toBeLessThanOrEqual(PALETTE_MAX);
    }
  });

  it('reads six-digit hex as an opaque colour', () => {
    expect(hexColor('#ff8000')).toEqual({ r: 1, g: 128 / 255, b: 0, a: 1 });
  });
});
