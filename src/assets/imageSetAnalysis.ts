/**
 * Image-set analysis: decode every image of a set once, draw its thumbnail, and
 * measure it (rework-plan.md §4.6 "Images (mosaic)").
 *
 * Runs on the main thread because it needs `createImageBitmap` and a canvas; the
 * decode itself is off-thread in every browser that matters, and four images are
 * in flight at a time. Results are cached twice:
 *
 * - **per image**, by asset id: adding ten images to a set of five hundred
 *   analyses ten, not five hundred and ten;
 * - **per set**, by set id: the packed arrays the engine and the renderer read.
 *
 * Progress and results go through a tiny store (`subscribeImageSets`), so the
 * viewport and the inspector both see the same state without a second decode.
 *
 * Decoded bitmaps are closed as soon as their thumbnail is drawn: a set of a
 * thousand 12-megapixel photos would not fit in memory otherwise. That is also
 * why this does not use `loadImage`, which keeps every bitmap it decodes.
 */

import { getBlob } from './assetStore';
import { loadImageSetManifest } from './imageSets';
import {
  contentRect,
  padThumbnail,
  THUMB_SIZE,
  thumbnailFeatures,
  type ThumbnailFeatures,
} from '../core/content/imageSet';

/** A set, packed for the engine (colours) and the renderer (pixels). */
export interface ImageSetData {
  /** The set id these arrays were built from. */
  key: string;
  /** Images that decoded. Indexes below run 0 … count − 1. */
  count: number;
  /** Thumbnail edge, pixels. */
  size: number;
  /** `count` thumbnails, `size² × 4` bytes each, sRGB RGBA, edge-padded. */
  pixels: Uint8Array;
  /** Width / height of each image. */
  aspect: Float32Array;
  /** Mean colour, OKLab `l, a, b` per image, over the centre square (fill). */
  labFill: Float32Array;
  /** Mean colour, OKLab `l, a, b` per image, over the whole image (fit). */
  labFit: Float32Array;
  /** Images of the manifest that could not be read or decoded. */
  failed: number;
}

export type ImageSetStatus =
  | { setId: string; state: 'loading'; done: number; total: number }
  | { setId: string; state: 'ready'; data: ImageSetData }
  | { setId: string; state: 'error'; message: string };

interface Thumbnail {
  pixels: Uint8ClampedArray;
  aspect: number;
  features: ThumbnailFeatures;
}

/** Images decoded at the same time. */
const CONCURRENCY = 4;
/** Sets kept packed: the current one and the one before it (undo). */
const MAX_SETS = 2;

const thumbnails = new Map<string, Promise<Thumbnail | null>>();
const statuses = new Map<string, ImageSetStatus>();
const listeners = new Set<() => void>();

function publish(status: ImageSetStatus): void {
  statuses.set(status.setId, status);
  for (const listener of listeners) listener();
}

/** Called on every progress step and result. */
export function subscribeImageSets(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The state of a set, or undefined before `requestImageSet` asked for it. */
export function imageSetStatus(setId: string): ImageSetStatus | undefined {
  return statuses.get(setId);
}

/**
 * Start analysing a set if nothing has yet. Idempotent: a set already loading or
 * loaded is left alone, and an error is retried only by a new set id.
 */
export function requestImageSet(setId: string): void {
  if (!setId || statuses.has(setId)) return;
  publish({ setId, state: 'loading', done: 0, total: 0 });
  void analyse(setId).then(
    (data) => {
      publish({ setId, state: 'ready', data });
      evict(setId);
    },
    (cause: unknown) => {
      publish({ setId, state: 'error', message: cause instanceof Error ? cause.message : String(cause) });
    },
  );
}

/** Keep the newest `MAX_SETS` ready sets, and only the thumbnails they use. */
function evict(newest: string): void {
  const ready = [...statuses.values()].filter((status) => status.state === 'ready');
  if (ready.length <= MAX_SETS) return;
  const keep = new Set([newest, ...ready.slice(-MAX_SETS).map((status) => status.setId)]);
  for (const status of ready) {
    if (!keep.has(status.setId)) statuses.delete(status.setId);
  }
  // The thumbnails are what holds memory; the manifests decide which are still used.
  void Promise.all([...keep].map((id) => loadImageSetManifest(id).catch(() => null))).then((manifests) => {
    const used = new Set(manifests.flatMap((manifest) => manifest?.items ?? []));
    for (const id of thumbnails.keys()) if (!used.has(id)) thumbnails.delete(id);
  });
}

async function analyse(setId: string): Promise<ImageSetData> {
  const manifest = await loadImageSetManifest(setId);
  const items = manifest.items;
  const total = items.length;
  const results: (Thumbnail | null)[] = new Array(total).fill(null);

  let done = 0;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < total) {
      const index = next;
      next += 1;
      results[index] = await thumbnailOf(items[index]);
      done += 1;
      publish({ setId, state: 'loading', done, total });
    }
  };
  publish({ setId, state: 'loading', done: 0, total });
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, worker));

  const good = results.filter((thumb): thumb is Thumbnail => thumb !== null);
  const count = good.length;
  const stride = THUMB_SIZE * THUMB_SIZE * 4;
  const data: ImageSetData = {
    key: setId,
    count,
    size: THUMB_SIZE,
    pixels: new Uint8Array(count * stride),
    aspect: new Float32Array(count),
    labFill: new Float32Array(count * 3),
    labFit: new Float32Array(count * 3),
    failed: total - count,
  };
  good.forEach((thumb, index) => {
    data.pixels.set(thumb.pixels, index * stride);
    data.aspect[index] = thumb.aspect;
    data.labFill.set([thumb.features.fill.l, thumb.features.fill.a, thumb.features.fill.b], index * 3);
    data.labFit.set([thumb.features.fit.l, thumb.features.fit.a, thumb.features.fit.b], index * 3);
  });
  return data;
}

/** One image's thumbnail, cached by asset id. Null when it cannot be decoded. */
function thumbnailOf(assetId: string): Promise<Thumbnail | null> {
  const cached = thumbnails.get(assetId);
  if (cached) return cached;
  const pending = makeThumbnail(assetId).catch((cause: unknown) => {
    console.warn('[imageSet] skipped an image that could not be decoded', cause);
    return null;
  });
  thumbnails.set(assetId, pending);
  return pending;
}

type Canvas2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

function thumbnailContext(): Canvas2D {
  if (typeof OffscreenCanvas === 'function') {
    const context = new OffscreenCanvas(THUMB_SIZE, THUMB_SIZE).getContext('2d', { willReadFrequently: true });
    if (context) return context;
  }
  const canvas = document.createElement('canvas');
  canvas.width = THUMB_SIZE;
  canvas.height = THUMB_SIZE;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('This browser cannot draw image thumbnails.');
  return context;
}

let sharedContext: Canvas2D | null = null;

async function makeThumbnail(assetId: string): Promise<Thumbnail> {
  const blob = await getBlob(assetId);
  if (!blob) throw new Error(`Image ${assetId} is not in the local store.`);
  const bitmap = await createImageBitmap(blob);
  try {
    const aspect = bitmap.width / Math.max(1, bitmap.height);
    const rect = contentRect(aspect, THUMB_SIZE);
    // One canvas for every thumbnail: drawing is synchronous, so two images can
    // never share it at the same time.
    const context = (sharedContext ??= thumbnailContext());
    context.clearRect(0, 0, THUMB_SIZE, THUMB_SIZE);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, rect.x, rect.y, rect.w, rect.h);
    const pixels = context.getImageData(0, 0, THUMB_SIZE, THUMB_SIZE).data;
    padThumbnail(pixels, THUMB_SIZE, rect);
    return { pixels, aspect, features: thumbnailFeatures(pixels, THUMB_SIZE, rect) };
  } finally {
    bitmap.close();
  }
}
