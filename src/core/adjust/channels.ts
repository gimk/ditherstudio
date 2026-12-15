/** Channel mixing: RGBA bytes to a single luminance channel. */

export interface ChannelMix {
  /** Mixer percentages, 100 = neutral. */
  r: number;
  g: number;
  b: number;
}

export const NEUTRAL_MIX: ChannelMix = { r: 100, g: 100, b: 100 };

/**
 * Writes Rec.709 weighted luminance (0..1) of `rgba` into `out`.
 * Cells with alpha <= alphaThreshold get the transparency sentinel -1.
 * `out` must hold at least width * height values; `rgba` four bytes per cell.
 */
export function mixChannelsToLuminance(
  rgba: ArrayLike<number>,
  out: Float32Array,
  width: number,
  height: number,
  mix: ChannelMix = NEUTRAL_MIX,
  alphaThreshold = 10
): void {
  const totalCells = width * height;
  const mixR = mix.r / 100.0;
  const mixG = mix.g / 100.0;
  const mixB = mix.b / 100.0;
  const normWeight = 0.2126 * mixR + 0.7152 * mixG + 0.0722 * mixB || 1.0;

  for (let i = 0; i < totalCells; i++) {
    const p = i * 4;
    if (rgba[p + 3] <= alphaThreshold) {
      out[i] = -1;
      continue;
    }
    const lum = (0.2126 * rgba[p] * mixR + 0.7152 * rgba[p + 1] * mixG + 0.0722 * rgba[p + 2] * mixB) / (255.0 * normWeight);
    out[i] = Math.max(0, Math.min(1, lum));
  }
}
