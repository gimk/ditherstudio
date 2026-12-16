import { describe, expect, it } from 'vitest';

import {
  MAX_EXPORT_EDGE,
  MAX_EXPORT_PIXELS,
  PngEncoder,
  clampExportSize,
  planTiles,
  pngChunk,
  sizeForHeight,
  sizeForWidth,
  tileView,
} from './exportPng';

/** Every pixel of the image is covered by exactly one tile. */
function coverage(width: number, height: number, tile: number): Uint8Array {
  const seen = new Uint8Array(width * height);
  for (const t of planTiles(width, height, tile)) {
    expect(t.w).toBeGreaterThan(0);
    expect(t.h).toBeGreaterThan(0);
    expect(t.w).toBeLessThanOrEqual(tile);
    expect(t.h).toBeLessThanOrEqual(tile);
    expect(t.x + t.w).toBeLessThanOrEqual(width);
    expect(t.y + t.h).toBeLessThanOrEqual(height);
    for (let y = t.y; y < t.y + t.h; y++) for (let x = t.x; x < t.x + t.w; x++) seen[y * width + x]++;
  }
  return seen;
}

/** Inflates a zlib stream with the platform's own DecompressionStream. */
async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

describe('planTiles', () => {
  it.each([
    [64, 64, 16], // exact multiples
    [100, 37, 16], // not multiples
    [5, 5, 16], // smaller than one tile
    [16, 33, 16], // one exact column, ragged rows
    [1, 1, 1],
    [257, 3, 128],
  ])('covers %i × %i with %i px tiles, no gaps or overlaps', (w, h, tile) => {
    const seen = coverage(w, h, tile);
    expect(seen.every((count) => count === 1)).toBe(true);
  });

  it('is row-major, and counts ceil(w / t) × ceil(h / t)', () => {
    const tiles = planTiles(100, 40, 32);
    expect(tiles).toHaveLength(4 * 2);
    expect(tiles.slice(0, 4).every((t) => t.y === 0)).toBe(true);
    expect(tiles[3]).toEqual({ x: 96, y: 0, w: 4, h: 32 });
    expect(tiles[7]).toEqual({ x: 96, y: 32, w: 4, h: 8 });
  });

  it('plans nothing for an empty size', () => {
    expect(planTiles(0, 10)).toEqual([]);
  });
});

describe('tileView', () => {
  it('centres the tile and zooms by the output scale', () => {
    expect(tileView({ x: 200, y: 100, w: 100, h: 50 }, 2)).toEqual({ centerX: 125, centerY: 62.5, zoom: 2 });
  });
});

describe('sizes', () => {
  it('keeps the canvas aspect', () => {
    expect(sizeForWidth(1600, 900, 3200)).toEqual({ width: 3200, height: 1800 });
    expect(sizeForHeight(1600, 900, 450)).toEqual({ width: 800, height: 450 });
    expect(sizeForWidth(0, 0, 10)).toEqual({ width: 10, height: 10 });
  });

  it('shrinks a size past the limits, keeping the aspect', () => {
    const big = clampExportSize(40000, 20000);
    expect(Math.max(big.width, big.height)).toBeLessThanOrEqual(MAX_EXPORT_EDGE);
    expect(big.width / big.height).toBeCloseTo(2, 2);
    const wide = clampExportSize(16000, 16000);
    expect(wide.width * wide.height).toBeLessThanOrEqual(MAX_EXPORT_PIXELS);
    expect(clampExportSize(800, 600)).toEqual({ width: 800, height: 600 });
  });
});

describe('PngEncoder', () => {
  it('writes a PNG whose header and pixels read back', async () => {
    const width = 3;
    const height = 2;
    const encoder = new PngEncoder(width, height);
    const rows = new Uint8Array(height * encoder.rowBytes);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const at = y * encoder.rowBytes + 1 + x * 4;
        rows.set([x * 50, y * 100, 7, 255 - x], at);
      }
    }
    // Two pushes, as two tile rows would.
    await encoder.addRows(rows.subarray(0, encoder.rowBytes));
    await encoder.addRows(rows.subarray(encoder.rowBytes));
    const bytes = new Uint8Array(await (await encoder.finish()).arrayBuffer());

    expect(Array.from(bytes.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(bytes.buffer);
    expect(String.fromCharCode(...bytes.subarray(12, 16))).toBe('IHDR');
    expect(view.getUint32(16)).toBe(width);
    expect(view.getUint32(20)).toBe(height);
    expect(bytes[24]).toBe(8);
    expect(bytes[25]).toBe(6);

    // Gather the IDAT payloads and inflate them.
    const idat: number[] = [];
    let at = 8;
    let sawEnd = false;
    while (at < bytes.length) {
      const length = view.getUint32(at);
      const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
      if (type === 'IDAT') idat.push(...bytes.subarray(at + 8, at + 8 + length));
      if (type === 'IEND') sawEnd = true;
      at += 12 + length;
    }
    expect(sawEnd).toBe(true);
    expect(Array.from(await inflate(Uint8Array.from(idat)))).toEqual(Array.from(rows));
  });

  it('writes the well-known IEND chunk', () => {
    expect(Array.from(pngChunk('IEND', new Uint8Array(0)))).toEqual([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  });
});
