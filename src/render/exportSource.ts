/**
 * What the exporters read: the newest frame and the inputs the viewport draws it
 * with. The viewport publishes it after each frame (`ViewportArea`), the export
 * actions read it on click.
 */

import type { BlendMode, FontRef } from '../core/document/types';
import type { InstanceBuffer } from '../core/instances/types';
import type { GlyphAtlas } from './atlas/glyphAtlas';
import type { PngSource } from './exportPng';
import type { ImageSetTextures } from './renderer';

export interface ExportLayerSource {
  id: string;
  name: string;
  instances: InstanceBuffer;
  opacity: number;
  blend: BlendMode;
  innerBlend: BlendMode;
  glyphAtlas: GlyphAtlas | null;
  imageSet: ImageSetTextures | null;
  font: FontRef | null;
  setId: string;
  imageAspect: Float32Array | null;
  imageFailed: number;
}

export interface ExportSource extends PngSource {
  exportLayers: readonly ExportLayerSource[];
}

let current: ExportSource | null = null;

export function publishExportSource(source: ExportSource | null): void {
  current = source;
}

/** The newest frame's inputs, or null before the first frame. */
export function getExportSource(): ExportSource | null {
  return current;
}
