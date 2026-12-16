/**
 * Before/after compare: the original source, framed exactly as the pipeline frames
 * it into the output, drawn over the output's area on the left of a vertical
 * handle. The output shows on the right.
 *
 * The overlay sits where the viewport draws the content (`ContentRect`, reported
 * by the viewport on every pan, zoom and resize). It is transparent to the
 * pointer except for the handle, so wheel zoom and pan still reach the viewport.
 *
 * The framing is `imageToOutput` (the sampler's own affine), so the original and
 * the output register by construction. The maths is in `compareMath.ts`.
 */

import React, { useEffect, useRef, useState } from 'react';

import { loadImage } from '../../../assets/assetStore';
import { useDocumentSlice } from '../../inspector/layerEdit';
import type { ContentRect } from '../Viewport';
import {
  SPLIT_DEFAULT,
  originalSourceRect,
  originalTransform,
  splitFromPointer,
  stepSplit,
} from './compareMath';
import './compare.css';

/** Same cap as the viewport: 3x costs fill rate and the compare is a look, not a loupe. */
const MAX_DEVICE_PIXEL_RATIO = 2;

export interface CompareOverlayProps {
  /** Where the output is on screen, or null while the viewport has not measured it. */
  rect: ContentRect | null;
}

export const CompareOverlay: React.FC<CompareOverlayProps> = ({ rect }) => {
  const assetId = useDocumentSlice((project) => project.source.assetId);
  const source = useDocumentSlice((project) => project.source);
  const canvasWidth = useDocumentSlice((project) => project.canvas.width);
  const canvasHeight = useDocumentSlice((project) => project.canvas.height);

  // The decode is keyed by asset id, so a stale result for an old asset is ignored.
  const [loaded, setLoaded] = useState<{ id: string; bitmap: ImageBitmap } | null>(null);
  const [split, setSplit] = useState(SPLIT_DEFAULT);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!assetId) return;
    let alive = true;
    loadImage(assetId).then(
      (bitmap) => {
        if (alive) setLoaded({ id: assetId, bitmap });
      },
      () => {
        // No decode: the left side stays empty and the handle still works.
      },
    );
    return () => {
      alive = false;
    };
  }, [assetId]);

  const bitmap = loaded && loaded.id === assetId ? loaded.bitmap : null;
  const width = rect?.width ?? 0;
  const height = rect?.height ?? 0;
  const dpr = Math.min(MAX_DEVICE_PIXEL_RATIO, window.devicePixelRatio || 1);

  // Redraw when the framing, the output size or the on-screen size changes. A pan
  // only moves the overlay, so it does not redraw.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !bitmap || width <= 0 || height <= 0 || canvasWidth <= 0 || canvasHeight <= 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    const pixelsPerUnit = (width / canvasWidth) * dpr;
    const m = originalTransform(source, bitmap.width, bitmap.height, canvasWidth, canvasHeight, pixelsPerUnit);
    const r = originalSourceRect(source, bitmap.width, bitmap.height);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // Source and destination rects are the same: the transform does the placing.
    ctx.drawImage(bitmap, r.sx, r.sy, r.sw, r.sh, r.sx, r.sy, r.sw, r.sh);
  }, [bitmap, source, canvasWidth, canvasHeight, width, height, dpr]);

  if (!rect || width <= 0 || height <= 0) return null;

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const root = rootRef.current;
    if (!root) return;
    const box = root.getBoundingClientRect();
    setSplit(splitFromPointer(event.clientX, box.left, box.width));
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const next = stepSplit(split, event.key);
    if (next === null) return;
    event.preventDefault();
    setSplit(next);
  };

  return (
    <div
      ref={rootRef}
      className="cf-compare"
      style={{ left: rect.left, top: rect.top, width, height }}
    >
      <canvas
        ref={canvasRef}
        className="cf-compare-original"
        aria-hidden="true"
        style={{ width, height, clipPath: `inset(0 ${100 - split}% 0 0)` }}
      />
      <span className="cf-compare-label cf-compare-label-left">ORIGINAL</span>
      <span className="cf-compare-label cf-compare-label-right">OUTPUT</span>
      <div
        className="cf-compare-handle"
        role="slider"
        aria-label="Before and after split"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(split)}
        tabIndex={0}
        style={{ left: `${split}%` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
      >
        <span className="cf-compare-knob" aria-hidden="true" />
      </div>
    </div>
  );
};
