/**
 * Viewport maths. Pure functions only: no DOM, no WebGL, so it is testable in
 * node and reusable by the SVG exporter.
 *
 * Coordinate systems:
 * - Output space: the document, y grows downward, origin at its top-left.
 * - Screen space: CSS pixels inside the canvas, y grows downward.
 * - Clip space: x and y in [-1, 1], y grows upward.
 */

export interface View {
  /** Output-space point shown at the center of the screen. */
  centerX: number;
  centerY: number;
  /** Screen CSS pixels per output unit. */
  zoom: number;
}

export const MIN_ZOOM = 0.01;
export const MAX_ZOOM = 256;

/** Default share of the screen kept free around fitted content, per side. */
export const DEFAULT_FIT_MARGIN = 0.05;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return MIN_ZOOM;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** A view that shows all of `contentW × contentH` inside the screen. */
export function fitView(
  contentW: number,
  contentH: number,
  screenW: number,
  screenH: number,
  margin = DEFAULT_FIT_MARGIN
): View {
  const width = Math.max(0, contentW);
  const height = Math.max(0, contentH);
  const usable = Math.max(0, 1 - 2 * Math.max(0, margin));

  const scaleX = screenW > 0 && width > 0 ? screenW / width : 1;
  const scaleY = screenH > 0 && height > 0 ? screenH / height : 1;
  const zoom = clampZoom(Math.min(scaleX, scaleY) * usable);

  return { centerX: width / 2, centerY: height / 2, zoom };
}

/**
 * Zooms by `factor` while the output point under the cursor stays put.
 * Zoom is clamped, so the center adjustment uses the clamped value.
 */
export function zoomAt(
  view: View,
  screenX: number,
  screenY: number,
  factor: number,
  screenW: number,
  screenH: number
): View {
  if (!Number.isFinite(factor) || factor <= 0) return view;

  const zoom = clampZoom(view.zoom * factor);
  if (zoom === view.zoom) return view;

  // Offset of the cursor from the screen center, in output units.
  const offX = (screenX - screenW / 2) / view.zoom;
  const offY = (screenY - screenH / 2) / view.zoom;

  return {
    centerX: view.centerX + offX - (offX * view.zoom) / zoom,
    centerY: view.centerY + offY - (offY * view.zoom) / zoom,
    zoom,
  };
}

/** Moves the content by a screen-space delta (drag): positive dx moves it right. */
export function panBy(view: View, dxScreen: number, dyScreen: number): View {
  if (!Number.isFinite(dxScreen) || !Number.isFinite(dyScreen)) return view;
  if (dxScreen === 0 && dyScreen === 0) return view;

  return {
    centerX: view.centerX - dxScreen / view.zoom,
    centerY: view.centerY - dyScreen / view.zoom,
    zoom: view.zoom,
  };
}

export interface Point {
  x: number;
  y: number;
}

export function screenToWorld(
  view: View,
  screenX: number,
  screenY: number,
  screenW: number,
  screenH: number
): Point {
  return {
    x: view.centerX + (screenX - screenW / 2) / view.zoom,
    y: view.centerY + (screenY - screenH / 2) / view.zoom,
  };
}

export function worldToScreen(
  view: View,
  worldX: number,
  worldY: number,
  screenW: number,
  screenH: number
): Point {
  return {
    x: (worldX - view.centerX) * view.zoom + screenW / 2,
    y: (worldY - view.centerY) * view.zoom + screenH / 2,
  };
}

/** Zoom as a percentage of the fit zoom; 100% means "the content just fills the screen". */
export function zoomPercent(
  view: View,
  contentW: number,
  contentH: number,
  screenW: number,
  screenH: number
): number {
  const fit = fitView(contentW, contentH, screenW, screenH);
  return Math.round((view.zoom / fit.zoom) * 100);
}

/**
 * Output units -> clip space, column-major mat3, ready for `uniformMatrix3fv`.
 *
 * Index order is [m00, m10, m20, m01, m11, m21, m02, m12, m22].
 */
export function viewMatrix(view: View, screenW: number, screenH: number): Float32Array {
  const zoom = view.zoom;
  const halfW = screenW / 2;
  const halfH = screenH / 2;

  const a = halfW !== 0 ? zoom / halfW : 0;
  const d = halfH !== 0 ? -zoom / halfH : 0;

  return new Float32Array([
    a, 0, 0,
    0, d, 0,
    -a * view.centerX, -d * view.centerY, 1,
  ]);
}
