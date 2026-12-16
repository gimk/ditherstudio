/**
 * PNG export at any size (rework-plan.md §8 "Export").
 *
 * The picture is drawn in tiles of at most `TILE_EDGE` px by a second `Renderer`
 * on an offscreen canvas, so no texture or renderbuffer ever passes the GPU's
 * limit, whatever the output size. Each row of tiles is stitched into one strip
 * of PNG scanlines and handed to a deflate stream, so only one strip plus the
 * compressed output is in memory: a 12000 px poster does not need a 12000 px
 * canvas (browsers cap those, Safari at 16 M pixels).
 *
 * Pure parts (tile plan, view of a tile, size maths, the PNG encoder) are exported
 * and tested; `renderPng` is the DOM and WebGL part.
 */

import type { BlendMode } from '../core/document/types';
import type { InstanceBuffer } from '../core/instances/types';
import { crc32 } from '../io/zip';
import type { GlyphAtlas } from './atlas/glyphAtlas';
import { Renderer, type ImageSetTextures } from './renderer';
import type { View } from './viewport';

/** Longest tile edge, px. Small enough for a strip of a 16000 px poster to stay under 130 MB. */
export const TILE_EDGE = 2048;

/** Longest output edge the dialog offers, px. */
export const MAX_EXPORT_EDGE = 16000;

/** Most pixels one export may have: 300 M, a 17000 × 17000 square. */
export const MAX_EXPORT_PIXELS = 300_000_000;

/* -------------------------------------------------------------------------- */
/* Pure: tiles and sizes                                                       */
/* -------------------------------------------------------------------------- */

export interface TileRect {
  /** Top-left corner in output pixels, and size. */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Row-major tiles that cover `width × height` exactly once, none larger than `tile`. */
export function planTiles(width: number, height: number, tile: number = TILE_EDGE): TileRect[] {
  const w = Math.max(0, Math.floor(width));
  const h = Math.max(0, Math.floor(height));
  const edge = Math.max(1, Math.floor(tile));
  const out: TileRect[] = [];
  for (let y = 0; y < h; y += edge) {
    for (let x = 0; x < w; x += edge) {
      out.push({ x, y, w: Math.min(edge, w - x), h: Math.min(edge, h - y) });
    }
  }
  return out;
}

/** The view that makes a tile fill an offscreen canvas of the tile's size. */
export function tileView(rect: TileRect, scale: number): View {
  return { centerX: (rect.x + rect.w / 2) / scale, centerY: (rect.y + rect.h / 2) / scale, zoom: scale };
}

/** Output size for a width, with the canvas aspect kept. Both at least 1. */
export function sizeForWidth(canvasWidth: number, canvasHeight: number, width: number): { width: number; height: number } {
  const w = Math.max(1, Math.round(width));
  const aspect = canvasWidth > 0 && canvasHeight > 0 ? canvasHeight / canvasWidth : 1;
  return { width: w, height: Math.max(1, Math.round(w * aspect)) };
}

/** Output size for a height, with the canvas aspect kept. */
export function sizeForHeight(canvasWidth: number, canvasHeight: number, height: number): { width: number; height: number } {
  const h = Math.max(1, Math.round(height));
  const aspect = canvasWidth > 0 && canvasHeight > 0 ? canvasWidth / canvasHeight : 1;
  return { width: Math.max(1, Math.round(h * aspect)), height: h };
}

/** A size inside the export limits, aspect kept (shrunk when it is too large). */
export function clampExportSize(width: number, height: number): { width: number; height: number } {
  let w = Math.max(1, width);
  let h = Math.max(1, height);
  const edge = Math.max(w, h);
  if (edge > MAX_EXPORT_EDGE) {
    const k = MAX_EXPORT_EDGE / edge;
    w *= k;
    h *= k;
  }
  if (w * h > MAX_EXPORT_PIXELS) {
    const k = Math.sqrt(MAX_EXPORT_PIXELS / (w * h));
    w *= k;
    h *= k;
  }
  return { width: Math.max(1, Math.floor(w)), height: Math.max(1, Math.floor(h)) };
}

/* -------------------------------------------------------------------------- */
/* Pure: the PNG encoder                                                       */
/* -------------------------------------------------------------------------- */

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** One PNG chunk: length, type, data, CRC of type + data. */
export function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** True when the browser can deflate a stream, which the tiled path needs. */
export function canStreamPng(): boolean {
  return typeof CompressionStream === 'function';
}

/**
 * Writes an 8-bit RGBA PNG from scanlines pushed in order. Each row is the
 * filter byte 0 followed by `width × 4` bytes (a strip is many rows back to back).
 */
export class PngEncoder {
  private readonly writer: WritableStreamDefaultWriter<Uint8Array>;
  private readonly chunks: Uint8Array[] = [];
  private readonly reading: Promise<void>;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    const stream = new CompressionStream('deflate');
    this.writer = stream.writable.getWriter() as WritableStreamDefaultWriter<Uint8Array>;
    const reader = stream.readable.getReader();
    this.reading = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        this.chunks.push(value as Uint8Array);
      }
    })();
  }

  /** Bytes per row in the strips this encoder takes. */
  get rowBytes(): number {
    return 1 + this.width * 4;
  }

  async addRows(rows: Uint8Array): Promise<void> {
    await this.writer.write(rows);
  }

  async finish(): Promise<Blob> {
    await this.writer.close();
    await this.reading;
    const header = new Uint8Array(13);
    const view = new DataView(header.buffer);
    view.setUint32(0, this.width);
    view.setUint32(4, this.height);
    header[8] = 8; // bit depth
    header[9] = 6; // colour type: RGBA
    // compression 0, filter 0, interlace 0
    const parts: BlobPart[] = [PNG_SIGNATURE as BlobPart, pngChunk('IHDR', header) as BlobPart];
    for (const chunk of this.chunks) parts.push(pngChunk('IDAT', chunk) as BlobPart);
    parts.push(pngChunk('IEND', new Uint8Array(0)) as BlobPart);
    return new Blob(parts, { type: 'image/png' });
  }
}

/* -------------------------------------------------------------------------- */
/* DOM and WebGL: render the tiles                                             */
/* -------------------------------------------------------------------------- */

/** What the renderer was drawing: the same inputs the viewport gives its `Renderer`. */
export interface PngSource {
  instances: InstanceBuffer;
  backgroundCount: number;
  innerBlend: BlendMode;
  /** Document size, output units. */
  canvasWidth: number;
  canvasHeight: number;
  glyphAtlas: GlyphAtlas | null;
  imageSet: ImageSetTextures | null;
}

export interface PngOptions {
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

let cachedTile = 0;

/** The tile edge this GPU allows: `TILE_EDGE`, or its texture / renderbuffer limit if smaller. */
export function maxTileEdge(): number {
  if (cachedTile > 0) return cachedTile;
  let edge = TILE_EDGE;
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2');
    if (gl) {
      edge = Math.min(
        edge,
        gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
        gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
      );
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch {
    // Keep the default.
  }
  cachedTile = Math.max(256, edge);
  return cachedTile;
}

const yieldToBrowser = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function checkAbort(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
}

/** Renders the source at `width × height` px and returns the PNG. */
export async function renderPng(source: PngSource, width: number, height: number, options: PngOptions = {}): Promise<Blob> {
  const { width: outW, height: outH } = clampExportSize(width, height);
  const scale = outW / source.canvasWidth;
  const tiles = planTiles(outW, outH, maxTileEdge());
  const edge = Math.min(maxTileEdge(), Math.max(outW, outH));

  const glCanvas = document.createElement('canvas');
  glCanvas.width = Math.min(edge, outW);
  glCanvas.height = Math.min(edge, outH);
  const renderer = new Renderer(glCanvas);
  try {
    renderer.setBackground([0, 0, 0, 0]);
    renderer.setCanvasRect(source.canvasWidth, source.canvasHeight);
    renderer.setGlyphAtlas(source.glyphAtlas);
    renderer.setImageSet(source.imageSet);
    renderer.setInnerBlend(source.innerBlend);
    renderer.setInstances(source.instances, source.backgroundCount);

    const streaming = canStreamPng();
    // The slow path (no CompressionStream) keeps the whole picture on one 2D canvas.
    const whole = streaming ? null : document.createElement('canvas');
    if (whole) {
      if (outW * outH > 16_000_000) {
        throw new Error('This browser cannot save a PNG this large. Choose a smaller size, or use Chrome or Firefox.');
      }
      whole.width = outW;
      whole.height = outH;
    }
    const wholeCtx = whole?.getContext('2d') ?? null;

    const tileCanvas = document.createElement('canvas');
    const tileCtx = tileCanvas.getContext('2d', { willReadFrequently: true });
    if (!tileCtx) throw new Error('This browser cannot read the picture back from the canvas.');

    const encoder = streaming ? new PngEncoder(outW, outH) : null;
    const rowBytes = 1 + outW * 4;
    let strip: Uint8Array | null = null;
    let stripY = -1;

    const flush = async (): Promise<void> => {
      if (encoder && strip) await encoder.addRows(strip);
      strip = null;
    };

    for (let i = 0; i < tiles.length; i++) {
      checkAbort(options.signal);
      const tile = tiles[i];
      renderer.resize(tile.w, tile.h, 1);
      renderer.setView(tileView(tile, scale));
      renderer.render();

      if (wholeCtx) {
        wholeCtx.drawImage(glCanvas, 0, 0, tile.w, tile.h, tile.x, tile.y, tile.w, tile.h);
      } else {
        if (tile.y !== stripY) {
          await flush();
          strip = new Uint8Array(tile.h * rowBytes);
          stripY = tile.y;
        }
        tileCanvas.width = tile.w;
        tileCanvas.height = tile.h;
        tileCtx.clearRect(0, 0, tile.w, tile.h);
        tileCtx.drawImage(glCanvas, 0, 0, tile.w, tile.h, 0, 0, tile.w, tile.h);
        const pixels = tileCtx.getImageData(0, 0, tile.w, tile.h).data;
        for (let row = 0; row < tile.h; row++) {
          strip!.set(pixels.subarray(row * tile.w * 4, (row + 1) * tile.w * 4), row * rowBytes + 1 + tile.x * 4);
        }
      }
      options.onProgress?.(i + 1, tiles.length);
      await yieldToBrowser();
    }

    if (encoder) {
      await flush();
      return await encoder.finish();
    }
    return await new Promise<Blob>((resolve, reject) => {
      whole!.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The browser could not write the PNG.'))), 'image/png');
    });
  } finally {
    renderer.dispose();
  }
}
