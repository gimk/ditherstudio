/**
 * Crop editor: the source image over the viewport, with a draggable, resizable
 * rectangle in normalized source coordinates (0–1) — the same units as
 * `SourceSpec.crop` (§7.1), so there is no conversion to get wrong.
 *
 * The old `CropOverlay.tsx` was tied to the raster grid (`cols`, `rows`,
 * `pxPerCol`, cell aspect, resampling) because it drew the marquee through the
 * renderer's framing maths. Phase 1 has no raster yet, so this editor shows the
 * image framed `contain` and does its own geometry: fewer inputs, no coupling to
 * a pipeline that does not exist.
 *
 * While it is open the draft is local. Apply commits it (one undo step), Cancel
 * throws it away, Reset clears the crop entirely.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Crop as CropIcon, Maximize, X } from 'lucide-react';

import { getBlob } from '../../assets/assetStore';
import type { NormalizedRect } from '../../core/document/types';

const MIN_SPAN = 0.02;
const FULL: NormalizedRect = { x: 0, y: 0, w: 1, h: 1 };

const clamp = (value: number, low: number, high: number): number =>
  value < low ? low : value > high ? high : value;

export interface CropEditorProps {
  assetId: string;
  natural: { width: number; height: number } | null;
  initial?: NormalizedRect;
  onApply: (rect: NormalizedRect) => void;
  onReset: () => void;
  onCancel: () => void;
}

type Handle = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se' | 'move';

const HANDLES: { id: Handle; label: string }[] = [
  { id: 'nw', label: 'top left' },
  { id: 'n', label: 'top' },
  { id: 'ne', label: 'top right' },
  { id: 'e', label: 'right' },
  { id: 'se', label: 'bottom right' },
  { id: 's', label: 'bottom' },
  { id: 'sw', label: 'bottom left' },
  { id: 'w', label: 'left' },
];

/** Move without leaving the frame. */
export function moveRect(rect: NormalizedRect, dx: number, dy: number): NormalizedRect {
  return {
    x: clamp(rect.x + dx, 0, 1 - rect.w),
    y: clamp(rect.y + dy, 0, 1 - rect.h),
    w: rect.w,
    h: rect.h,
  };
}

/** Resize one edge or corner, keeping at least `MIN_SPAN` on both axes. */
export function resizeRect(rect: NormalizedRect, handle: Handle, dx: number, dy: number): NormalizedRect {
  if (handle === 'move') return moveRect(rect, dx, dy);
  let { x, y, w, h } = rect;
  if (handle.includes('w')) {
    const nextX = clamp(x + dx, 0, x + w - MIN_SPAN);
    w += x - nextX;
    x = nextX;
  }
  if (handle.includes('e')) {
    w = clamp(w + dx, MIN_SPAN, 1 - x);
  }
  if (handle.includes('n')) {
    const nextY = clamp(y + dy, 0, y + h - MIN_SPAN);
    h += y - nextY;
    y = nextY;
  }
  if (handle.includes('s')) {
    h = clamp(h + dy, MIN_SPAN, 1 - y);
  }
  return { x, y, w, h };
}

export const CropEditor: React.FC<CropEditorProps> = ({
  assetId,
  natural,
  initial,
  onApply,
  onReset,
  onCancel,
}) => {
  const [draft, setDraft] = useState<NormalizedRect>(initial ?? FULL);
  const [url, setUrl] = useState<string | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(natural);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [drag, setDrag] = useState<{ handle: Handle; x: number; y: number; rect: NormalizedRect } | null>(
    null,
  );
  const frameRef = useRef<HTMLDivElement | null>(null);

  // The blob behind the id, as an object URL that is revoked on unmount.
  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    void getBlob(assetId).then((blob) => {
      if (!blob || cancelled) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [assetId]);

  // Natural size when the inspector does not have it yet (a reload mid-crop).
  useEffect(() => {
    if (natural) {
      setNaturalSize(natural);
      return;
    }
    if (!url) return;
    const image = new Image();
    image.onload = () => setNaturalSize({ width: image.naturalWidth, height: image.naturalHeight });
    image.src = url;
    return () => {
      image.onload = null;
    };
  }, [natural, url]);

  // Container size, so the rectangle can be drawn where the image actually is.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setBox({ width: rect.width, height: rect.height });
    });
    observer.observe(frame);
    setBox({ width: frame.clientWidth, height: frame.clientHeight });
    return () => observer.disconnect();
  }, []);

  const geometry = useMemo(() => {
    if (!naturalSize || box.width <= 0 || box.height <= 0) return null;
    const scale = Math.min(box.width / naturalSize.width, box.height / naturalSize.height);
    const width = naturalSize.width * scale;
    const height = naturalSize.height * scale;
    return {
      left: (box.width - width) / 2,
      top: (box.height - height) / 2,
      width,
      height,
    };
  }, [naturalSize, box.width, box.height]);

  const onPointerDown = (handle: Handle) => (event: React.PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setDrag({ handle, x: event.clientX, y: event.clientY, rect: draft });
  };

  useEffect(() => {
    if (!drag || !geometry) return;
    const onMove = (event: PointerEvent) => {
      const dx = (event.clientX - drag.x) / geometry.width;
      const dy = (event.clientY - drag.y) / geometry.height;
      setDraft(drag.handle === 'move' ? moveRect(drag.rect, dx, dy) : resizeRect(drag.rect, drag.handle, dx, dy));
    };
    const onUp = () => setDrag(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [drag, geometry]);

  const apply = useCallback(() => {
    const isFull = draft.x < 1e-6 && draft.y < 1e-6 && draft.w > 1 - 1e-6 && draft.h > 1 - 1e-6;
    onApply(isFull ? FULL : draft);
  }, [draft, onApply]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        apply();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [apply, onCancel]);

  const pixelWidth = naturalSize ? Math.round(naturalSize.width * draft.w) : 0;
  const pixelHeight = naturalSize ? Math.round(naturalSize.height * draft.h) : 0;

  const rectStyle: React.CSSProperties | undefined = geometry
    ? {
        left: geometry.left + draft.x * geometry.width,
        top: geometry.top + draft.y * geometry.height,
        width: draft.w * geometry.width,
        height: draft.h * geometry.height,
      }
    : undefined;

  return (
    <div className="rework-crop-stage">
      <div className="rework-crop-frame" ref={frameRef}>
        {geometry && url && (
          <img
            className="rework-crop-image"
            src={url}
            alt="Source, uncropped"
            style={{
              left: geometry.left,
              top: geometry.top,
              width: geometry.width,
              height: geometry.height,
            }}
            draggable={false}
          />
        )}
        {geometry && rectStyle && (
          <div className="rework-crop-rect" style={rectStyle} onPointerDown={onPointerDown('move')}>
            {HANDLES.map((handle) => (
              <span
                key={handle.id}
                className={`rework-crop-handle is-${handle.id}`}
                title={`Drag the ${handle.label} edge`}
                onPointerDown={onPointerDown(handle.id)}
              />
            ))}
          </div>
        )}
        {!geometry && <span className="rework-crop-empty">Loading the image…</span>}
      </div>

      <div className="rework-crop-bar">
        <span className="rework-crop-readout">
          <CropIcon size={11} /> {pixelWidth} × {pixelHeight} px
        </span>
        <button type="button" className="btn btn-sm" onClick={onReset} title="Use the whole image">
          <Maximize size={11} /> RESET
        </button>
        <button type="button" className="btn btn-sm" onClick={onCancel} title="Discard this crop (Esc)">
          <X size={11} /> CANCEL
        </button>
        <button type="button" className="btn btn-sm btn-primary" onClick={apply} title="Apply this crop (Enter)">
          <Check size={11} /> APPLY
        </button>
      </div>
    </div>
  );
};
