/**
 * The viewport area: the WebGL view plus everything that acts *over* it — the
 * drop zone and the crop editor.
 *
 * This is also where the engine meets the UI: `useEngine` subscribes to the
 * document, the worker draws, and the frame it hands back goes straight into the
 * viewport. Nothing here holds a copy of the document.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ImagePlus, Upload } from 'lucide-react';

import type { GlyphInput, ImageSetInput } from '../../engine/messages';
import type { FrameTimings } from '../../engine/pipeline';
import type { GlyphAtlas } from '../../render/atlas/glyphAtlas';
import type { Color, ImageSetTextures } from '../../render/renderer';
import type { NormalizedRect } from '../../core/document/types';
import { publishExportSource, type ExportLayerSource } from '../../render/exportSource';
import { useAppStore, useUiState } from '../store/appStore';
import { IMAGE_ACCEPT_ATTRIBUTE, croppedAspect, loadSourceFile, canvasForAspect } from '../store/source';
import { useDocumentSlice, useUpdateProject } from '../inspector/layerEdit';
import { CropEditor } from './CropEditor';
import { Viewport, type ContentRect } from './Viewport';
import { CompareOverlay } from './canvasFirst/CompareOverlay';
import { SURROUND_COLORS, useShell } from './canvasFirst/uiState';
import { useEngine } from './useEngine';
import { useGlyphAtlases } from './useGlyphAtlas';
import { useImageSets } from './useImageSet';

/**
 * A `#rrggbb` colour as the renderer's clear colour. The surround is chosen in the
 * shell (`SURROUND_COLORS`), separate from the UI theme; the document's own
 * background is drawn by the engine as instance 0.
 */
function hexToColor(hex: string): Color {
  const value = parseInt(hex.slice(1), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255, 1];
}


/** "102 400" — a plain space every three digits, as the status line reads. */
function groupCount(value: number): string {
  return String(Math.max(0, Math.round(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/**
 * The status line: how many cells, and what each stage of the last frame cost.
 *
 * A stage that did not run reads 0 ms, which is what makes a property edit
 * visibly different from a grid edit (§3): the same cells, and `sample 0 ms`.
 */
export function statusLine(cellCount: number, timings: FrameTimings | null): string | null {
  if (!timings) return null;
  const stages = [
    ['image', timings.image],
    ['grid', timings.grid],
    ['adjust', timings.adjust],
    ['sample', timings.sample],
    ['bind', timings.bind],
  ] as const;
  const parts = [`${groupCount(cellCount)} cells`];
  for (const [label, ms] of stages) parts.push(`${label} ${Math.round(ms)} ms`);
  return parts.join(' · ');
}

/** The short readout: cells and the whole frame's cost. The stages are in `statusLine`. */
export function statusShort(cellCount: number, timings: FrameTimings | null): string | null {
  if (!timings) return null;
  const total = timings.image + timings.grid + timings.adjust + timings.sample + timings.bind;
  return `${groupCount(cellCount)} cells · ${Math.round(total)} ms`;
}

export const ViewportArea: React.FC = () => {
  const app = useAppStore();
  const update = useUpdateProject();

  const glyphs = useGlyphAtlases();
  const glyphInputs = useMemo<ReadonlyMap<string, GlyphInput>>(() => {
    const map = new Map<string, GlyphInput>();
    for (const [layerId, state] of glyphs.byLayer) {
      const { atlas, order, key } = state;
      if (!atlas || !order) continue;
      const emptyTiles = new Uint8Array(atlas.glyphs.length);
      for (let tile = 0; tile < atlas.glyphs.length; tile += 1) {
        if (atlas.glyphs[tile].coverage === 0) emptyTiles[tile] = 1;
      }
      map.set(layerId, { key, order, emptyTiles });
    }
    return map;
  }, [glyphs]);

  const images = useImageSets();
  const imageSetInputs = useMemo<ReadonlyMap<string, ImageSetInput>>(() => {
    const map = new Map<string, ImageSetInput>();
    for (const [layerId, state] of images.byLayer) {
      const data = state.data;
      if (!data) continue;
      map.set(layerId, {
        key: data.key,
        count: data.count,
        labFill: data.labFill,
        labFit: data.labFit,
      });
    }
    return map;
  }, [images]);

  const engine = useEngine(glyphInputs, {
    ready: glyphs.ready && images.ready,
    imageSetsByLayer: imageSetInputs,
  });

  const assetId = useDocumentSlice((project) => project.source.assetId);
  const crop = useDocumentSlice((project) => project.source.crop);
  const canvasWidth = useDocumentSlice((project) => project.canvas.width);
  const canvasHeight = useDocumentSlice((project) => project.canvas.height);
  const docGrids = useDocumentSlice((project) => project.grids);

  const glyphAtlases = useMemo<ReadonlyMap<string, GlyphAtlas | null>>(() => {
    const map = new Map<string, GlyphAtlas | null>();
    for (const [layerId, state] of glyphs.byLayer) map.set(layerId, state.atlas);
    return map;
  }, [glyphs]);

  const imageSets = useMemo<ReadonlyMap<string, ImageSetTextures | null>>(() => {
    const map = new Map<string, ImageSetTextures | null>();
    for (const [layerId, state] of images.byLayer) map.set(layerId, state.data);
    return map;
  }, [images]);

  // The exporters (PNG, SVG) read the newest frame and what it is drawn with.
  useEffect(() => {
    const byId = new Map(
      docGrids.flatMap((grid) => grid.contents.map((c) => [c.id, c] as const)),
    );
    const exportLayers: ExportLayerSource[] = engine.layers.map((layer) => {
      const docLayer = byId.get(layer.id);
      const content = docLayer?.content;
      const atlas = glyphs.byLayer.get(layer.id)?.atlas ?? null;
      const imageData = images.byLayer.get(layer.id)?.data ?? null;
      return {
        id: layer.id,
        name: docLayer?.name ?? 'Layer',
        instances: layer.instances,
        opacity: layer.opacity,
        blend: layer.blend,
        innerBlend: layer.innerBlend,
        glyphAtlas: atlas,
        imageSet: imageData,
        font: content?.type === 'glyphs' ? content.font : null,
        setId: content?.type === 'images' ? content.setId : '',
        imageAspect: imageData?.aspect ?? null,
        imageFailed: imageData?.failed ?? 0,
      };
    });
    publishExportSource({
      background: engine.background,
      backgroundCount: engine.backgroundCount,
      layers: engine.layers,
      canvasWidth,
      canvasHeight,
      glyphAtlases,
      imageSets,
      exportLayers,
    });
  }, [engine.background, engine.backgroundCount, engine.layers, canvasWidth, canvasHeight, glyphAtlases, imageSets, glyphs, images, docGrids]);

  const source = useUiState((state) => state.source);
  const cropEditing = useUiState((state) => state.cropEditing);
  const dropping = useUiState((state) => state.dropping);

  const [dropError, setDropError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const loadFile = (file: File | undefined): void => {
    if (!file) return;
    setDropError(null);
    void loadSourceFile(app, file).catch((cause: unknown) => {
      setDropError(cause instanceof Error ? cause.message : String(cause));
    });
  };
  const depth = useRef(0);

  const surround = useShell((state) => state.surround);
  const compare = useShell((state) => state.compare);
  const background = useMemo(() => hexToColor(SURROUND_COLORS[surround]), [surround]);
  // Where the output is on screen, for the compare overlay. The viewport reports it.
  const [contentRect, setContentRect] = useState<ContentRect | null>(null);

  const setDropping = (value: boolean): void =>
    app.ui.update((state) => (state.dropping === value ? state : { ...state, dropping: value }));

  const onDrop = (event: React.DragEvent): void => {
    event.preventDefault();
    depth.current = 0;
    setDropping(false);
    setDropError(null);
    loadFile(event.dataTransfer.files?.[0]);
  };

  const applyCrop = (rect: NormalizedRect): void => {
    const natural = source ?? { width: 0, height: 0 };
    const isFull = rect.x === 0 && rect.y === 0 && rect.w === 1 && rect.h === 1;
    update((project) => {
      const next = { ...project, source: { ...project.source } };
      if (isFull) delete next.source.crop;
      else next.source.crop = rect;
      const aspect =
        natural.width > 0 && natural.height > 0
          ? croppedAspect(isFull ? undefined : rect, natural)
          : project.canvas.width / project.canvas.height;
      return { ...project, source: next.source, canvas: { ...project.canvas, ...canvasForAspect(aspect) } };
    });
    app.ui.update((state) => ({ ...state, cropEditing: false }));
  };

  const resetCrop = (): void => {
    update((project) => {
      const next = { ...project, source: { ...project.source } };
      delete next.source.crop;
      const aspect =
        source && source.width > 0 ? source.width / source.height : project.canvas.width / project.canvas.height;
      return { ...project, source: next.source, canvas: { ...project.canvas, ...canvasForAspect(aspect) } };
    });
  };

  const hasSource = assetId !== '';

  return (
    <div
      className={`rework-viewport-wrap${dropping ? ' is-dropping' : ''}`}
      onDragEnter={(event) => {
        event.preventDefault();
        depth.current += 1;
        setDropping(true);
      }}
      onDragOver={(event) => {
        // Without this the browser refuses the drop and opens the file instead.
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setDropping(false);
      }}
      onDrop={onDrop}
    >
      <Viewport
        backgroundInstances={engine.background}
        backgroundCount={engine.backgroundCount}
        layers={engine.layers}
        glyphAtlases={glyphAtlases}
        imageSets={imageSets}
        contentWidth={canvasWidth}
        contentHeight={canvasHeight}
        background={background}
        empty={!hasSource}
        emptyContent={
          <div className="rework-start">
            <ImagePlus size={24} className="rework-start-icon" />
            <p className="rework-start-title">Start with an image</p>
            <p className="rework-start-text">Drop it here, paste it, or choose a file.</p>
            <button type="button" className="btn btn-primary" onClick={() => fileRef.current?.click()}>
              <Upload size={14} />
              Choose image
            </button>
            <p className="rework-start-meta">PNG · JPG · WebP · GIF · AVIF</p>
            <input
              ref={fileRef}
              type="file"
              accept={IMAGE_ACCEPT_ATTRIBUTE}
              className="rework-hidden-input"
              onChange={(event) => {
                loadFile(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </div>
        }
        banner={dropError ?? engine.error}
        status={hasSource ? statusShort(engine.cellCount, engine.timings) : null}
        statusDetail={hasSource ? statusLine(engine.cellCount, engine.timings) : null}
        onContentRect={setContentRect}
      />

      {compare && hasSource && <CompareOverlay rect={contentRect} />}

      {dropping && (
        <div className="rework-drop">
          <ImagePlus size={28} />
          <span>Drop an image to use it as the source</span>
        </div>
      )}

      {cropEditing && assetId && (
        <CropEditor
          assetId={assetId}
          natural={source}
          initial={crop}
          onApply={applyCrop}
          onReset={resetCrop}
          onCancel={() => app.ui.update((state) => ({ ...state, cropEditing: false }))}
        />
      )}
    </div>
  );
};
