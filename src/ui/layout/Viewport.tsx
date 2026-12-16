import React, { useEffect, useMemo, useRef, useState } from 'react';

import type { BlendMode } from '../../core/document/types';
import type { InstanceBuffer } from '../../core/instances/types';
import type { GlyphAtlas } from '../../render/atlas/glyphAtlas';
import { Renderer, type Color, type ImageSetTextures, type RenderLayer } from '../../render/renderer';
import { fitView, panBy, worldToScreen, zoomAt, type View } from '../../render/viewport';

/**
 * Where the content (the output) sits on screen, in CSS pixels from the top-left
 * of the canvas. The before/after compare lines its overlay up with this.
 */
export interface ContentRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The surround: `--bg-primary` from `terminal.css`, so the area around the
 * document reads as part of the app rather than as part of the picture. The
 * document's own background is instance 0, not this clear color.
 */
const DEFAULT_BACKGROUND: Color = [0.039, 0.039, 0.039, 1];
/** Crisp text-free output does not need more than 2× on a retina panel, and 3× costs fill rate. */
const MAX_DEVICE_PIXEL_RATIO = 2;
const WHEEL_ZOOM_SPEED = 0.0015;
/** Pinch arrives as a wheel event with ctrlKey and much smaller deltas. */
const PINCH_ZOOM_SPEED = 0.01;

const EMPTY_INSTANCES: InstanceBuffer = {
  count: 0,
  data: new Float32Array(0),
  drawOrder: new Uint32Array(0),
};
const EMPTY_ATLASES = new Map<string, GlyphAtlas | null>();
const EMPTY_IMAGE_SETS = new Map<string, ImageSetTextures | null>();

export interface ViewportProps {
  /** Single-layer convenience buffer (e.g. HoverPreview). */
  instances?: InstanceBuffer;
  /** Multi-layer frame: background + visible layers bottom to top. */
  backgroundInstances?: InstanceBuffer;
  layers?: readonly RenderLayer[];
  /** Content size in output units. */
  contentWidth: number;
  contentHeight: number;
  /** Per-layer glyph SDF atlases. */
  glyphAtlases?: ReadonlyMap<string, GlyphAtlas | null>;
  /** Per-layer image-set thumbnails. */
  imageSets?: ReadonlyMap<string, ImageSetTextures | null>;
  /** Single-layer convenience props. */
  glyphAtlas?: GlyphAtlas | null;
  imageSet?: ImageSetTextures | null;
  innerBlend?: BlendMode;
  backgroundCount?: number;
  /** The area around the canvas. Not the document background. */
  background?: Color;
  /** No source yet: no instances, and the hint instead. */
  empty?: boolean;
  /** What shows while `empty`: the start screen. */
  emptyContent?: React.ReactNode;
  /** A stage of the engine refused to run; the last good frame stays visible. */
  banner?: string | null;
  /** Readout beside the zoom: cells and the frame's cost. */
  status?: string | null;
  /** Tooltip of the readout: the cost of each stage. */
  statusDetail?: string | null;
  /** Called when the content moves or resizes on screen (pan, zoom, fit, resize). */
  onContentRect?: (rect: ContentRect) => void;
  /**
   * True while the instances on screen are a preview (a link's heat map) rather
   * than the frame. The chip says so, because a grey ramp is easy to mistake for
   * a broken render.
   */
  preview?: boolean;
}

/**
 * The canvas view: pan, zoom, fit. It owns the renderer and the view, nothing else.
 * Instances arrive as a flat buffer, so a layer update never rebuilds the component.
 */
export const Viewport: React.FC<ViewportProps> = ({
  instances,
  backgroundInstances,
  layers,
  contentWidth,
  contentHeight,
  glyphAtlases,
  imageSets,
  glyphAtlas = null,
  imageSet = null,
  innerBlend = 'normal',
  backgroundCount = 0,
  background = DEFAULT_BACKGROUND,
  empty = false,
  emptyContent,
  banner = null,
  status = null,
  statusDetail = null,
  preview = false,
  onContentRect,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onContentRectRef = useRef(onContentRect);
  useEffect(() => {
    onContentRectRef.current = onContentRect;
  }, [onContentRect]);
  const rendererRef = useRef<Renderer | null>(null);
  const sizeRef = useRef({ width: 0, height: 0 });
  const contentRef = useRef({ width: contentWidth, height: contentHeight });
  const viewRef = useRef<View>(fitView(contentWidth, contentHeight, 1, 1));
  const fitRef = useRef<() => void>(() => {});
  const fittedRef = useRef(false);
  // True while the view is the fitted one. A resize then refits (the sheet opening,
  // the window changing size); a pan or zoom by the user turns it off.
  const autoFitRef = useRef(true);

  const [zoomText, setZoomText] = useState('100%');
  const [error, setError] = useState<string | null>(null);

  // The canvas, the renderer and the input handlers live for the whole mount.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let renderer: Renderer;
    try {
      renderer = new Renderer(canvas);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    rendererRef.current = renderer;

    const updateZoomText = () => {
      // Real scale: 100% is one output pixel per screen pixel, as in any image editor.
      setZoomText(`${Math.round(viewRef.current.zoom * 100)}%`);
    };

    // The content's corners on screen, for the compare overlay. Same maths as the
    // renderer's view, so the overlay sits exactly over the drawn output.
    const reportContentRect = () => {
      const size = sizeRef.current;
      const content = contentRef.current;
      if (size.width <= 0 || size.height <= 0) return;
      const view = viewRef.current;
      const topLeft = worldToScreen(view, 0, 0, size.width, size.height);
      const bottomRight = worldToScreen(view, content.width, content.height, size.width, size.height);
      onContentRectRef.current?.({
        left: topLeft.x,
        top: topLeft.y,
        width: bottomRight.x - topLeft.x,
        height: bottomRight.y - topLeft.y,
      });
    };

    const applyView = (next: View) => {
      viewRef.current = next;
      renderer.setView(next);
      updateZoomText();
      reportContentRect();
    };

    // Floating tools cover the edges of the canvas. The stylesheet says by how
    // much (--fit-inset-*), and the fitted view keeps the content clear of them.
    const readInsets = () => {
      const style = getComputedStyle(canvas);
      const read = (name: string) => {
        const value = parseFloat(style.getPropertyValue(name));
        return Number.isFinite(value) ? value : 0;
      };
      return {
        top: read('--fit-inset-top'),
        right: read('--fit-inset-right'),
        bottom: read('--fit-inset-bottom'),
        left: read('--fit-inset-left'),
      };
    };

    const fit = () => {
      const size = sizeRef.current;
      const content = contentRef.current;
      if (size.width <= 0 || size.height <= 0) return;
      if (content.width <= 0 || content.height <= 0) return;
      const inset = readInsets();
      const usableW = size.width - inset.left - inset.right;
      const usableH = size.height - inset.top - inset.bottom;
      // A pane too small for the insets fits the whole pane instead.
      const clear = usableW > size.width / 2 && usableH > size.height / 2;
      const view = clear
        ? fitView(content.width, content.height, usableW, usableH)
        : fitView(content.width, content.height, size.width, size.height);
      if (clear) {
        // Centre the content in the clear area rather than in the whole pane.
        view.centerX -= (inset.left - inset.right) / 2 / view.zoom;
        view.centerY -= (inset.top - inset.bottom) / 2 / view.zoom;
      }
      autoFitRef.current = true;
      applyView(view);
    };
    fitRef.current = fit;

    const measure = () => {
      const rect = canvas.getBoundingClientRect();
      const width = rect.width || canvas.clientWidth;
      const height = rect.height || canvas.clientHeight;
      if (width <= 0 || height <= 0) return;

      const dpr = Math.min(MAX_DEVICE_PIXEL_RATIO, window.devicePixelRatio || 1);
      sizeRef.current = { width, height };
      renderer.resize(width, height, dpr);

      // First real size, or a resize while the view is fitted: show all the content.
      if (!fittedRef.current || autoFitRef.current) {
        fittedRef.current = true;
        fit();
      }
      updateZoomText();
      reportContentRect();
    };

    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    measure();

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();

      const size = sizeRef.current;
      if (size.width <= 0 || size.height <= 0) return;

      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;

      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.height : 1;
      const speed = event.ctrlKey ? PINCH_ZOOM_SPEED : WHEEL_ZOOM_SPEED;
      const factor = Math.exp(-event.deltaY * unit * speed);
      if (!Number.isFinite(factor) || factor <= 0) return;

      autoFitRef.current = false;
      applyView(zoomAt(viewRef.current, x, y, factor, size.width, size.height));
    };

    let dragPointer: number | null = null;
    let lastX = 0;
    let lastY = 0;

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 && event.pointerType === 'mouse') return;
      dragPointer = event.pointerId;
      lastX = event.clientX;
      lastY = event.clientY;
      canvas.setPointerCapture(event.pointerId);
      canvas.classList.add('is-panning');
    };

    const onPointerMove = (event: PointerEvent) => {
      if (dragPointer !== event.pointerId) return;

      const dx = event.clientX - lastX;
      const dy = event.clientY - lastY;
      lastX = event.clientX;
      lastY = event.clientY;
      if (dx === 0 && dy === 0) return;

      autoFitRef.current = false;
      applyView(panBy(viewRef.current, dx, dy));
    };

    const endDrag = (event: PointerEvent) => {
      if (dragPointer !== event.pointerId) return;
      dragPointer = null;
      if (canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
      canvas.classList.remove('is-panning');
    };

    const onDoubleClick = () => fit();

    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('dblclick', onDoubleClick);

    return () => {
      observer.disconnect();
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', endDrag);
      canvas.removeEventListener('pointercancel', endDrag);
      canvas.removeEventListener('dblclick', onDoubleClick);
      canvas.classList.remove('is-panning');
      renderer.dispose();
      rendererRef.current = null;
      fitRef.current = () => {};
    };
  }, []);

  const resolvedBg = backgroundInstances ?? instances ?? EMPTY_INSTANCES;
  const resolvedLayers = useMemo<readonly RenderLayer[]>(() => {
    if (layers !== undefined) return layers;
    if (!instances || instances.count <= 0) return [];
    return [{ id: 'single', instances, opacity: 1, blend: 'normal', innerBlend }];
  }, [layers, instances, innerBlend]);

  const resolvedAtlases = useMemo(() => {
    if (glyphAtlases) return glyphAtlases;
    if (glyphAtlas) return new Map<string, GlyphAtlas | null>([['single', glyphAtlas]]);
    return EMPTY_ATLASES;
  }, [glyphAtlases, glyphAtlas]);

  const resolvedImageSets = useMemo(() => {
    if (imageSets) return imageSets;
    if (imageSet) return new Map<string, ImageSetTextures | null>([['single', imageSet]]);
    return EMPTY_IMAGE_SETS;
  }, [imageSets, imageSet]);

  useEffect(() => {
    rendererRef.current?.setFrame(resolvedBg, backgroundCount, resolvedLayers);
  }, [resolvedBg, backgroundCount, resolvedLayers]);

  useEffect(() => {
    rendererRef.current?.setGlyphAtlases(resolvedAtlases);
  }, [resolvedAtlases]);

  useEffect(() => {
    rendererRef.current?.setImageSets(resolvedImageSets);
  }, [resolvedImageSets]);

  useEffect(() => {
    rendererRef.current?.setBackground(background);
  }, [background]);

  // New content size: refit, so the whole output stays visible. This is also the
  // clip rectangle: cells that overflow the document are not drawn outside it.
  useEffect(() => {
    contentRef.current = { width: contentWidth, height: contentHeight };
    rendererRef.current?.setCanvasRect(contentWidth, contentHeight);
    fitRef.current();
  }, [contentWidth, contentHeight]);

  // The first image: fit it once, even when the canvas size did not change.
  const wasEmpty = useRef(empty);
  useEffect(() => {
    if (wasEmpty.current && !empty) fitRef.current();
    wasEmpty.current = empty;
  }, [empty]);

  return (
    <div className="rework-viewport">
      <canvas ref={canvasRef} className="rework-viewport-canvas" />

      {empty && !error && emptyContent && <div className="rework-viewport-empty">{emptyContent}</div>}

      {banner && (
        <div className="rework-viewport-banner" role="alert">
          {banner}
        </div>
      )}

      {preview && (
        <div className="rework-viewport-preview" role="status">
          Preview
        </div>
      )}

      {error ? (
        <div className="rework-viewport-error" role="alert">
          {error}
        </div>
      ) : empty ? null : (
        <div className="rework-viewport-readout" aria-live="off" title={statusDetail ?? undefined}>
          {status && <span className="rework-viewport-status">{status}</span>}
          <span className="rework-viewport-zoom">{zoomText}</span>
        </div>
      )}
    </div>
  );
};
