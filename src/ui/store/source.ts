/**
 * Source loading: file → local asset → document. Pure helpers plus the one async
 * entry point the drop zone, the paste handler and the Source section share, so
 * all three behave the same (rework-plan.md §4.1).
 *
 * The decoded image size lives in UI state, never in the document: the document
 * keeps an asset id, and the natural size is a property of the file, not of the
 * project (§7.3).
 */

import { getAssetInfo, loadImage, putBlob } from '../../assets/assetStore';
import type { NormalizedRect } from '../../core/document/types';
import type { AppStore } from './appStore';

/** Formats accepted at import: PNG, JPG, WebP, GIF (first frame), AVIF (§4.1). */
export const IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
] as const;

export const IMAGE_ACCEPT_ATTRIBUTE = IMAGE_MIME_TYPES.join(',');

/** The output canvas starts at this long edge, in output units (§4.1 framing note). */
export const CANVAS_LONG_EDGE = 1600;

const EXTENSION_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
};

export function isSupportedImage(file: { type?: string; name?: string }): boolean {
  const type = (file.type ?? '').toLowerCase();
  if ((IMAGE_MIME_TYPES as readonly string[]).includes(type)) return true;
  const name = (file.name ?? '').toLowerCase();
  const ext = name.includes('.') ? name.split('.').pop()! : '';
  return ext in EXTENSION_TYPES;
}

export function unsupportedMessage(file: { type?: string; name?: string }): string {
  const label = file.name ? `"${file.name}"` : 'That file';
  return `${label} is not an image this build reads. Use PNG, JPG, WebP, GIF or AVIF.`;
}

/** Output size for a given source aspect: the long edge is fixed, the short one follows. */
export function canvasForAspect(
  aspect: number,
  longEdge: number = CANVAS_LONG_EDGE,
): { width: number; height: number } {
  const safe = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  return safe >= 1
    ? { width: Math.round(longEdge), height: Math.max(1, Math.round(longEdge / safe)) }
    : { width: Math.max(1, Math.round(longEdge * safe)), height: Math.round(longEdge) };
}

/** Aspect of the visible part of the source, crop included. */
export function croppedAspect(
  crop: NormalizedRect | undefined,
  natural: { width: number; height: number },
): number {
  const box = crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const w = Math.max(1, natural.width * box.w);
  const h = Math.max(1, natural.height * box.h);
  return w / h;
}

export interface ImportedSource {
  assetId: string;
  width: number;
  height: number;
  name: string;
}

/** Store the file, decode it once for its size, and report what was imported. */
export async function importImageFile(file: File): Promise<ImportedSource> {
  if (!isSupportedImage(file)) throw new Error(unsupportedMessage(file));
  const assetId = await putBlob(file, file.name);
  // The bitmap stays cached in the asset store: it is what the engine will read.
  const bitmap = await loadImage(assetId);
  return { assetId, width: bitmap.width, height: bitmap.height, name: file.name || assetId.slice(0, 8) };
}

/**
 * Load a dropped, pasted or picked image into the project: new asset, crop reset
 * to the full frame, canvas sized to the image aspect. One undo step.
 */
export async function loadSourceFile(app: AppStore, file: File): Promise<ImportedSource> {
  app.ui.update((state) => ({ ...state, sourceStatus: 'loading', message: null }));
  try {
    const imported = await importImageFile(file);
    const size = canvasForAspect(imported.width / imported.height);

    app.document.update((project) => ({
      ...project,
      source: {
        kind: 'image',
        assetId: imported.assetId,
        framing: project.source.framing,
      },
      canvas: { ...project.canvas, ...size },
    }));

    app.ui.update((state) => ({
      ...state,
      source: { width: imported.width, height: imported.height, name: imported.name },
      sourceStatus: 'ready',
      message: null,
      cropEditing: false,
    }));
    return imported;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    app.ui.update((state) => ({ ...state, sourceStatus: 'error', message }));
    throw cause;
  }
}

/**
 * Re-read the size of the source already in the document, e.g. after a reload.
 * A missing asset (another browser, cleared storage) reports itself instead of
 * throwing, so the inspector can say what happened.
 */
export async function restoreSourceInfo(app: AppStore, assetId: string): Promise<void> {
  if (!assetId) {
    app.ui.update((state) => ({ ...state, source: null, sourceStatus: 'empty' }));
    return;
  }
  app.ui.update((state) => ({ ...state, sourceStatus: 'loading' }));
  try {
    const bitmap = await loadImage(assetId);
    if (app.document.getState().source.assetId !== assetId) return;
    // The import name is in the asset record, so the inspector can show it again.
    const info = await getAssetInfo(assetId);
    if (app.document.getState().source.assetId !== assetId) return;
    app.ui.update((state) => ({
      ...state,
      source: {
        width: bitmap.width,
        height: bitmap.height,
        name: info?.name ?? state.source?.name ?? 'Saved image',
      },
      sourceStatus: 'ready',
      message: null,
    }));
  } catch {
    if (app.document.getState().source.assetId !== assetId) return;
    app.ui.update((state) => ({
      ...state,
      source: null,
      sourceStatus: 'error',
      message: 'The saved image is not in this browser any more. Load it again to continue.',
    }));
  }
}
