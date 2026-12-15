/**
 * Hex -> RGB, falling back per-channel only when the channel is genuinely
 * unparseable.
 *
 * The guard has to be an isNaN test, not `|| fallback`: parseInt('00', 16) is
 * 0, which is falsy, so `||` substituted the fallback channel for every zero
 * byte. #00ff66 came out as (255, 255, 102) -- a green tint rendered yellow.
 */
export function parseHexRgb(hex?: string, fallback = { r: 255, g: 255, b: 255 }): { r: number; g: number; b: number } {
  if (!hex) return fallback;
  const c = hex.replace('#', '').trim();

  const channel = (raw: string, fb: number): number => {
    const parsed = parseInt(raw, 16);
    if (Number.isNaN(parsed)) return fb;
    return Math.max(0, Math.min(255, parsed));
  };

  if (c.length === 3) {
    return {
      r: channel(c[0] + c[0], fallback.r),
      g: channel(c[1] + c[1], fallback.g),
      b: channel(c[2] + c[2], fallback.b),
    };
  }
  if (c.length === 6) {
    return {
      r: channel(c.substring(0, 2), fallback.r),
      g: channel(c.substring(2, 4), fallback.g),
      b: channel(c.substring(4, 6), fallback.b),
    };
  }
  return fallback;
}

