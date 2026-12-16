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
import type { Color } from '../../render/renderer';
import type { NormalizedRect } from '../../core/document/types';
import { backgroundInstanceCount } from '../../core/instances/build';
import { publishExportSource } from '../../render/exportSource';
import { useAppStore, useUiState } from '../store/appStore';
import { IMAGE_ACCEPT_ATTRIBUTE, croppedAspect, loadSourceFile, canvasForAspect } from '../store/source';
import { useDocumentSlice, useUpdateProject } from '../inspector/layerEdit';
import { CropEditor } from './CropEditor';
import { Viewport, type ContentRect } from './Viewport';
import { CompareOverlay } from './canvasFirst/CompareOverlay';
import { SURROUND_COLORS, useShell } from './canvasFirst/uiState';
import { useEngine } from './useEngine';
import { useGlyphAtlas } from './useGlyphAtlas';
import { useImageSet } from './useImageSet';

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

  /**
   * The glyph atlas of the current content, or the previous one while a new set
   * is being built (§4.6). It reaches the engine and the renderer from here
   * because it is neither document state nor engine state: it is what a font pass
   * makes out of the document's characters.
   */
  const glyphs = useGlyphAtlas();
  const glyphInput = useMemo<GlyphInput | null>(() => {
    const { atlas, order, key } = glyphs;
    if (!atlas || !order) return null;
    // One flag per tile: a cell that lands on a blank glyph draws nothing, so the
    // instances stage can skip it instead of emitting an invisible quad.
    const emptyTiles = new Uint8Array(atlas.glyphs.length);
    for (let tile = 0; tile < atlas.glyphs.length; tile += 1) {
      if (atlas.glyphs[tile].coverage === 0) emptyTiles[tile] = 1;
    }
    return { key, order, emptyTiles };
  }, [glyphs]);

  /**
   * The image set of the current content, or the previous one while a new set is
   * being analysed (§4.6). Like the glyph atlas it goes to the engine and the
   * renderer from here: it is derived from the analysis, not from the document.
   */
  const images = useImageSet();
  const imageData = images.data;
  const imageSetInput = useMemo<ImageSetInput | null>(() => {
    if (!imageData) return null;
    return {
      key: imageData.key,
      count: imageData.count,
      labFill: imageData.labFill,
      labFit: imageData.labFit,
    };
  }, [imageData]);

  // `ready` false holds the last frame while the atlas or the image set builds: a
  // glyph layer with no tiles, or a mosaic with no images, would paint an empty
  // canvas, which reads as a flash.
  const engine = useEngine(glyphInput, { ready: glyphs.ready && images.ready, imageSet: imageSetInput });

  // The link editor's heat map is not drawn here any more: it shows in its own
  // pop-up (`HoverPreview`, mounted by `EngineProvider`), so the frame stays visible.

  const assetId = useDocumentSlice((project) => project.source.assetId);
  const crop = useDocumentSlice((project) => project.source.crop);
  const canvasWidth = useDocumentSlice((project) => project.canvas.width);
  const canvasHeight = useDocumentSlice((project) => project.canvas.height);
  // The first layer's inner blend (§4.8), and whether instance 0 is the background.
  const innerBlend = useDocumentSlice((project) => project.layers[0]?.innerBlend ?? 'normal');
  const backgroundCount = useDocumentSlice((project) => backgroundInstanceCount(project));

  const layerContent = useDocumentSlice((project) => project.layers[0]?.content);

  // The exporters (PNG, SVG) read the newest frame and what it is drawn with.
  useEffect(() => {
    publishExportSource({
      instances: engine.instances,
      backgroundCount,
      innerBlend,
      canvasWidth,
      canvasHeight,
      glyphAtlas: glyphs.atlas,
      imageSet: imageData,
      font: layerContent?.type === 'glyphs' ? layerContent.font : null,
      setId: layerContent?.type === 'images' ? layerContent.setId : '',
      imageAspect: imageData?.aspect ?? null,
      imageFailed: imageData?.failed ?? 0,
    });
  }, [engine.instances, backgroundCount, innerBlend, canvasWidth, canvasHeight, glyphs.atlas, imageData, layerContent]);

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
        instances={engine.instances}
        glyphAtlas={glyphs.atlas}
        imageSet={imageData}
        innerBlend={innerBlend}
        backgroundCount={backgroundCount}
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
