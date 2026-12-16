/**
 * Shared facts about colour lists for gradient and palette outputs (rework-plan.md §4.7).
 *
 * Plain data only: the limits the evaluator, the chain model, the formula checker and
 * the output card all enforce, and the built-in presets the card offers as one-click
 * buttons. Nothing here reads the document.
 */

import type { Color } from '../document/types';

/** A gradient has between two and this many stops. */
export const GRADIENT_MIN = 2;
export const GRADIENT_MAX = 16;

/** A palette has between two and this many colours. */
export const PALETTE_MIN = 2;
export const PALETTE_MAX = 32;

/** A colour stop of a gradient: a position from 0 to 1 and a colour. */
export interface GradientStop {
  pos: number;
  color: Color;
}

/** A new stop halfway into the largest gap, colored between its neighbours. */
export function addStop(stops: readonly GradientStop[]): GradientStop[] {
  if (stops.length < 2) return [...stops];
  const sorted = [...stops].sort((a, b) => a.pos - b.pos);
  let at = 0;
  let widest = -1;
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const gap = sorted[i + 1].pos - sorted[i].pos;
    if (gap > widest) {
      widest = gap;
      at = i;
    }
  }
  const a = sorted[at];
  const b = sorted[at + 1];
  const mix = (x: number, y: number): number => (x + y) / 2;
  const added: GradientStop = {
    pos: Number(mix(a.pos, b.pos).toFixed(3)),
    color: {
      r: mix(a.color.r, b.color.r),
      g: mix(a.color.g, b.color.g),
      b: mix(a.color.b, b.color.b),
      a: mix(a.color.a, b.color.a),
    },
  };
  return [...sorted, added].sort((x, y) => x.pos - y.pos);
}

/** The stops of a gradient in position order, as the colours of a palette. */
export function gradientToPalette(stops: readonly GradientStop[]): Color[] {
  return [...stops].sort((a, b) => a.pos - b.pos).map((stop) => ({ ...stop.color }));
}

/**
 * Evenly placed stops from a palette. A palette longer than the gradient limit is
 * sampled at evenly spaced entries, so the first and last colours are kept.
 */
export function paletteToGradient(colors: readonly Color[]): GradientStop[] {
  const count = Math.min(colors.length, GRADIENT_MAX);
  const last = colors.length - 1;
  return Array.from({ length: count }, (_, i) => {
    const index = count === 1 ? 0 : Math.round((i * last) / (count - 1));
    const pos = count === 1 ? 0 : Number((i / (count - 1)).toFixed(3));
    return { pos, color: { ...colors[index] } };
  });
}

/** `#rrggbb` to a colour with full opacity. Presets only use this, so it accepts 6 digits. */
export function hexColor(hex: string): Color {
  const digits = hex.replace(/^#/, '');
  const byte = (index: number): number => parseInt(digits.slice(index * 2, index * 2 + 2), 16) / 255;
  return { r: byte(0), g: byte(1), b: byte(2), a: 1 };
}

export interface GradientPreset {
  id: string;
  /** Plain-language name, shown on the button. */
  name: string;
  stops: { pos: number; color: Color }[];
}

export interface PalettePreset {
  id: string;
  /** Plain-language name, shown on the button. */
  name: string;
  colors: Color[];
}

const stop = (pos: number, hex: string): { pos: number; color: Color } => ({
  pos,
  color: hexColor(hex),
});

export const GRADIENT_PRESETS: GradientPreset[] = [
  {
    id: 'black-white',
    name: 'Black → white',
    stops: [stop(0, '#000000'), stop(1, '#ffffff')],
  },
  {
    id: 'sepia',
    name: 'Sepia',
    stops: [stop(0, '#2b1d12'), stop(0.5, '#8a6a4a'), stop(1, '#f5e9d3')],
  },
  {
    id: 'heat',
    name: 'Heat',
    stops: [stop(0, '#000000'), stop(0.33, '#d81e1e'), stop(0.66, '#ffd21f'), stop(1, '#ffffff')],
  },
  {
    id: 'ocean',
    name: 'Ocean',
    stops: [stop(0, '#03123a'), stop(0.5, '#0a7ea4'), stop(1, '#d8f7ff')],
  },
  {
    id: 'duotone',
    name: 'Duotone',
    stops: [stop(0, '#1b2a4a'), stop(1, '#ffcba4')],
  },
];

export const PALETTE_PRESETS: PalettePreset[] = [
  {
    id: 'game-boy',
    name: 'Game Boy',
    colors: ['#0f380f', '#306230', '#8bac0f', '#9bbc0f'].map(hexColor),
  },
  {
    id: 'cga',
    name: 'CGA',
    colors: ['#000000', '#55ffff', '#ff55ff', '#ffffff'].map(hexColor),
  },
  {
    id: 'risograph',
    name: 'Risograph',
    colors: ['#ff48b0', '#0078bf', '#ffe800'].map(hexColor),
  },
  {
    id: 'grayscale-4',
    name: 'Grayscale 4',
    colors: ['#000000', '#555555', '#aaaaaa', '#ffffff'].map(hexColor),
  },
];
