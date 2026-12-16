/**
 * What the exporters read: the newest frame and the inputs the viewport draws it
 * with. The viewport publishes it after each frame (`ViewportArea`), the export
 * actions read it on click. A small module store, not a copy of engine work:
 * the instance buffer, glyph atlas and image-set pixels are the same objects the
 * renderer uses.
 */

import type { FontRef } from '../core/document/types';
import type { PngSource } from './exportPng';

export interface ExportSource extends PngSource {
  /** The layer's glyph font, or null when the content has no glyphs. */
  font: FontRef | null;
  /** The image-set manifest id, or '' when the content has no images. */
  setId: string;
  /** Aspects of the decoded images, to size them in the SVG. */
  imageAspect: Float32Array | null;
  /** Images of the manifest that did not decode (their indexes are skipped). */
  imageFailed: number;
}

let current: ExportSource | null = null;

export function publishExportSource(source: ExportSource | null): void {
  current = source;
}

/** The newest frame's inputs, or null before the first frame. */
export function getExportSource(): ExportSource | null {
  return current;
}
