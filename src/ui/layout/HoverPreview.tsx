/**
 * The heat-map pop-up. While a link card is hovered, the engine's overlay (one grey
 * square per cell, the step's values) is drawn here instead of in the main canvas,
 * so the frame stays visible.
 *
 * - Rendered once, through a portal into `document.body`, by `EngineProvider`.
 * - Shown while an overlay exists and the hovered card is known. When that stops,
 *   the pop-up stays for `PREVIEW_HIDE_DELAY_MS` with its last content, so moving
 *   from one card to the next does not flicker; the same pop-up is reused.
 * - Placed to the LEFT of the card (the inspector is on the right), top-aligned
 *   with it, clamped to the window; below the card when there is no room on the left.
 * - `pointer-events: none`: it never takes the hover from the card.
 *
 * The drawing uses a second `Viewport` (WebGL). The renderer holds no module-level
 * state and the viewport listens only on its own canvas, so two instances coexist.
 */

import React, { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import type { InstanceBuffer } from '../../core/instances/types';
import type { Color } from '../../render/renderer';
import { getHoverAnchor, subscribeHoverAnchor, type HoverAnchor } from '../inspector/links/chainContext';
import { useDocumentSlice } from '../inspector/layerEdit';
import { Viewport } from './Viewport';
import '../styles/preview.css';

export const PREVIEW_WIDTH = 300;
/** The picture's height is the canvas aspect, capped here. */
export const PREVIEW_MAX_IMAGE_HEIGHT = 300;
export const PREVIEW_HIDE_DELAY_MS = 120;
/** Gap between the card and the pop-up. */
const GAP = 12;
/** Minimum distance from the window edges. */
const EDGE = 8;
/** Fixed heights of the title and legend rows; they match preview.css. */
const TITLE_HEIGHT = 24;
const LEGEND_HEIGHT = 24;
const PREVIEW_BACKGROUND: Color = [0.02, 0.02, 0.02, 1];

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(value, high));
}

/**
 * Where the pop-up goes, in window coordinates. Left of the card and top-aligned
 * with it; below the card when the left side has no room. Clamped to the window.
 */
export function placePreview(
  card: { left: number; top: number; bottom: number },
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
): { left: number; top: number } {
  const leftSide = card.left - GAP - width;
  const maxTop = viewportHeight - height - EDGE;
  if (leftSide >= EDGE) {
    return { left: leftSide, top: clamp(card.top, EDGE, maxTop) };
  }
  return {
    left: clamp(card.left, EDGE, viewportWidth - width - EDGE),
    top: clamp(card.bottom + GAP, EDGE, maxTop),
  };
}

/** The picture's height for a canvas of this size: the aspect at 300 px wide, capped. */
export function previewImageHeight(contentWidth: number, contentHeight: number): number {
  if (contentWidth <= 0 || contentHeight <= 0) return PREVIEW_MAX_IMAGE_HEIGHT;
  const height = Math.round((PREVIEW_WIDTH * contentHeight) / contentWidth);
  return clamp(height, 1, PREVIEW_MAX_IMAGE_HEIGHT);
}

/** What the pop-up shows: the last overlay and the card it belongs to. */
interface Latched {
  overlay: InstanceBuffer;
  anchor: HoverAnchor;
}

export interface HoverPreviewProps {
  /** The engine's heat map, or null (`useEngineOverlay`, given by `EngineProvider`). */
  overlay: InstanceBuffer | null;
}

export const HoverPreview: React.FC<HoverPreviewProps> = ({ overlay }) => {
  const anchor = useSyncExternalStore(subscribeHoverAnchor, getHoverAnchor, getHoverAnchor);
  const contentWidth = useDocumentSlice((project) => project.canvas.width);
  const contentHeight = useDocumentSlice((project) => project.canvas.height);

  // The content kept on screen: updated while active, held through the linger.
  const [latched, setLatched] = useState<Latched | null>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });

  useEffect(() => {
    if (overlay && anchor) {
      setLatched({ overlay, anchor });
      setOpen(true);
      return undefined;
    }
    // Nothing to show: hide after the linger. A new hover within the delay cancels it.
    const timer = setTimeout(() => setOpen(false), PREVIEW_HIDE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [overlay, anchor]);

  const imageHeight = previewImageHeight(contentWidth, contentHeight);
  const totalHeight = TITLE_HEIGHT + imageHeight + LEGEND_HEIGHT;

  // Position from the card's rectangle now, and again when the page scrolls or resizes.
  useLayoutEffect(() => {
    if (!latched) return undefined;
    const element = latched.anchor.element;
    const place = (): void => {
      setPosition(
        placePreview(element.getBoundingClientRect(), PREVIEW_WIDTH, totalHeight, window.innerWidth, window.innerHeight),
      );
    };
    place();
    window.addEventListener('scroll', place, { capture: true, passive: true });
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, { capture: true });
      window.removeEventListener('resize', place);
    };
  }, [latched, totalHeight]);

  if (!latched) return null;

  const title = latched.anchor.element.querySelector('.rl-card-title')?.textContent?.trim() || 'Preview';

  return createPortal(
    <div
      className={`rework-hover-preview${open ? ' is-open' : ''}`}
      style={{ left: position.left, top: position.top, width: PREVIEW_WIDTH }}
      aria-hidden
    >
      <div className="rework-hover-preview-title" style={{ height: TITLE_HEIGHT }}>
        {title}
      </div>
      <div className="rework-hover-preview-canvas" style={{ height: imageHeight }}>
        <Viewport
          instances={latched.overlay}
          contentWidth={contentWidth}
          contentHeight={contentHeight}
          backgroundCount={0}
          background={PREVIEW_BACKGROUND}
          empty={false}
          preview={false}
        />
      </div>
      <div className="rework-hover-preview-legend" style={{ height: LEGEND_HEIGHT }}>
        <span>0</span>
        <span className="rework-hover-preview-bar" />
        <span>1</span>
      </div>
    </div>,
    document.body,
  );
};
