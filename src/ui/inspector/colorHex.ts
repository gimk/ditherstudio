/**
 * Colour conversions for the inspector.
 *
 * The document stores sRGB in 0–1 (types.ts), while the shared colour widget
 * speaks `#rrggbb`. Keeping the pair here means the sections never re-derive it.
 */

import type { Color } from '../../core/document/types';

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

const channelToHex = (v: number): string =>
  Math.round(clamp01(v) * 255)
    .toString(16)
    .padStart(2, '0');

/** `#rrggbb`, alpha dropped: the widget has no alpha field. */
export function colorToHex(color: Color): string {
  return `#${channelToHex(color.r)}${channelToHex(color.g)}${channelToHex(color.b)}`;
}

/** Keeps alpha when the hex is opaque, so a transparent background stays transparent. */
export function hexToColor(hex: string, alpha = 1): Color {
  const cleaned = hex.replace('#', '').trim();
  const expanded =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((c) => c + c)
          .join('')
      : cleaned;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) return { r: 0, g: 0, b: 0, a: alpha };
  const n = parseInt(expanded, 16);
  return {
    r: ((n >> 16) & 255) / 255,
    g: ((n >> 8) & 255) / 255,
    b: (n & 255) / 255,
    a: alpha,
  };
}

/** Short human form for read-outs, e.g. the source caption. */
export function formatPercent(value: number, digits = 0): string {
  return `${(value * 100).toFixed(digits)}%`;
}
