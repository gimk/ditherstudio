/**
 * The original pane: the source image as it was imported, before any framing,
 * crop or adjustment. It is for looking at the input next to the output.
 *
 * The pixels come from the asset store (`getBlob`, keyed by the document's
 * `source.assetId`). The object URL is made per asset and revoked when the asset
 * changes or the pane unmounts.
 *
 * Zoom is wheel (anchored under the pointer), pan is drag, Fit resets both. The
 * image is sized by CSS (max-width / max-height), so "1×" is always the fit size.
 *
 * It is used twice: at the top of the left source panel, and as a workspace pane.
 */

import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, Maximize2, Upload } from 'lucide-react';

import { getBlob } from '../../../assets/assetStore';
import { useAppStore, useUiState } from '../../store/appStore';
import { IMAGE_ACCEPT_ATTRIBUTE, loadSourceFile } from '../../store/source';
import { useDocumentSlice } from '../../inspector/layerEdit';

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 16;

interface View {
  zoom: number;
  x: number;
  y: number;
}

const FIT: View = { zoom: 1, x: 0, y: 0 };

export const OriginalPane: React.FC = () => {
  const app = useAppStore();
  const assetId = useDocumentSlice((project) => project.source.assetId);
  const sourceName = useUiState((state) => state.source?.name ?? '');
  const status = useUiState((state) => state.sourceStatus);
  const message = useUiState((state) => state.message);

  const [url, setUrl] = useState<string | null>(null);
  const [view, setView] = useState<View>(FIT);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);

  // One object URL per asset. The cleanup revokes it, so switching images or
  // closing the pane does not keep the blob alive.
  useEffect(() => {
    if (!assetId) {
      setUrl(null);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setView(FIT);
    getBlob(assetId)
      .then((blob) => {
        if (cancelled || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setUrl(null);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [assetId]);

  const loadFile = (file: File | undefined): void => {
    if (!file) return;
    void loadSourceFile(app, file).catch(() => {
      // The message is in UI state; the empty state shows it.
    });
  };

  const onWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    // Pointer offset from the centre, where the image is centred too.
    const cx = event.clientX - (rect.left + rect.width / 2);
    const cy = event.clientY - (rect.top + rect.height / 2);
    const factor = Math.exp(-event.deltaY * 0.0015);
    setView((current) => {
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current.zoom * factor));
      const k = zoom / current.zoom;
      // Keep the image point under the pointer where it is.
      return { zoom, x: cx - (cx - current.x) * k, y: cy - (cy - current.y) * k };
    });
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const last = drag.current;
    if (!last) return;
    const dx = event.clientX - last.x;
    const dy = event.clientY - last.y;
    drag.current = { x: event.clientX, y: event.clientY };
    setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
  };

  const endDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const hasImage = assetId !== '' && url !== null;

  return (
    <div className="ws-original">
      <div
        className="ws-stage"
        ref={stageRef}
        onWheel={hasImage ? onWheel : undefined}
        onPointerDown={hasImage ? onPointerDown : undefined}
        onPointerMove={hasImage ? onPointerMove : undefined}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          loadFile(event.dataTransfer.files?.[0]);
        }}
      >
        <input
          ref={inputRef}
          type="file"
          accept={IMAGE_ACCEPT_ATTRIBUTE}
          className="rework-hidden-input"
          onChange={(event) => {
            loadFile(event.target.files?.[0]);
            // Clear, so picking the same file twice still fires a change event.
            event.target.value = '';
          }}
        />

        {hasImage ? (
          <>
            <div className="ws-stage-canvas">
              <img
                className={`ws-image${view.zoom > 1 ? ' is-zoomed' : ''}`}
                src={url}
                alt={sourceName || 'Original image'}
                draggable={false}
                style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
              />
            </div>
            <div className="ws-stage-overlay">
              <button type="button" className="btn btn-sm" title="Fit the image in the pane" onClick={() => setView(FIT)}>
                <Maximize2 size={12} /> Fit
              </button>
              <span className="ws-stage-readout">
                {Math.round(view.zoom * 100)}% of fit · {sourceName}
              </span>
            </div>
          </>
        ) : (
          <div className="ws-empty">
            <ImagePlus size={20} className="ws-empty-icon" />
            <strong>{assetId && status === 'loading' ? 'Loading image…' : 'No image yet'}</strong>
            {message && status === 'error' && <span className="ws-error">{message}</span>}
            <button type="button" className="btn btn-primary" onClick={() => inputRef.current?.click()}>
              <Upload size={14} /> Choose image
            </button>
            <span className="ws-hint">or drop or paste one here</span>
          </div>
        )}
      </div>
    </div>
  );
};
