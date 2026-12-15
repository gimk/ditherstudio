import { describe, expect, it } from 'vitest';

import {
  DEFAULT_FIT_MARGIN,
  MAX_ZOOM,
  MIN_ZOOM,
  fitView,
  panBy,
  screenToWorld,
  viewMatrix,
  worldToScreen,
  zoomAt,
  zoomPercent,
  type View,
} from './viewport';

const SCREEN_W = 800;
const SCREEN_H = 600;

function applyMat3(m: Float32Array, x: number, y: number): { x: number; y: number } {
  // Column-major: [m00, m10, m20, m01, m11, m21, m02, m12, m22].
  return {
    x: m[0] * x + m[3] * y + m[6],
    y: m[1] * x + m[4] * y + m[7],
  };
}

describe('fitView', () => {
  it('centers the content and fits it inside the screen with the margin', () => {
    const view = fitView(1280, 640, 800, 600);

    expect(view.centerX).toBe(640);
    expect(view.centerY).toBe(320);
    // Width is the limiting axis: 800 / 1280 * 0.9.
    expect(view.zoom).toBeCloseTo((800 / 1280) * (1 - 2 * DEFAULT_FIT_MARGIN), 10);
    expect(640 * view.zoom * 2).toBeLessThanOrEqual(800);
    expect(640 * view.zoom * 2).toBeGreaterThan(800 * 0.85);
  });

  it('uses the height when the content is tall', () => {
    const view = fitView(400, 1600, 800, 600);
    expect(view.zoom).toBeCloseTo((600 / 1600) * (1 - 2 * DEFAULT_FIT_MARGIN), 10);
    expect(view.centerY).toBe(800);
  });

  it('honours a custom margin and clamps extreme zoom', () => {
    expect(fitView(100, 100, 100, 100, 0).zoom).toBeCloseTo(1, 10);
    expect(fitView(1, 1, 400, 400, 0).zoom).toBe(MAX_ZOOM);
    expect(fitView(1e7, 1e7, 100, 100, 0).zoom).toBe(MIN_ZOOM);
  });

  it('survives degenerate sizes', () => {
    const empty = fitView(0, 0, 800, 600);
    expect(Number.isFinite(empty.zoom)).toBe(true);
    expect(empty.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
    expect(Number.isFinite(fitView(100, 100, 0, 0).zoom)).toBe(true);
  });
});

describe('zoomAt', () => {
  const base: View = { centerX: 500, centerY: 300, zoom: 1.5 };

  it('keeps the output point under the cursor fixed', () => {
    const sx = 611;
    const sy = 143;
    const before = screenToWorld(base, sx, sy, SCREEN_W, SCREEN_H);
    const zoomed = zoomAt(base, sx, sy, 2.5, SCREEN_W, SCREEN_H);
    const after = screenToWorld(zoomed, sx, sy, SCREEN_W, SCREEN_H);

    expect(zoomed.zoom).toBeCloseTo(3.75, 10);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });

  it('holds the fixed point for zooming out too', () => {
    const before = screenToWorld(base, 40, 590, SCREEN_W, SCREEN_H);
    const zoomed = zoomAt(base, 40, 590, 0.3, SCREEN_W, SCREEN_H);
    const after = screenToWorld(zoomed, 40, 590, SCREEN_W, SCREEN_H);

    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });

  it('clamps zoom to the allowed range', () => {
    expect(zoomAt(base, 0, 0, 1e6, SCREEN_W, SCREEN_H).zoom).toBe(MAX_ZOOM);
    expect(zoomAt(base, 0, 0, 1e-6, SCREEN_W, SCREEN_H).zoom).toBe(MIN_ZOOM);
  });

  it('returns the same view for a useless factor', () => {
    expect(zoomAt(base, 10, 10, 1, SCREEN_W, SCREEN_H)).toBe(base);
    expect(zoomAt(base, 10, 10, 0, SCREEN_W, SCREEN_H)).toBe(base);
    expect(zoomAt(base, 10, 10, Number.NaN, SCREEN_W, SCREEN_H)).toBe(base);
  });
});

describe('panBy', () => {
  const base: View = { centerX: 100, centerY: 200, zoom: 4 };

  it('moves the content with the pointer and keeps the zoom', () => {
    const panned = panBy(base, 40, -20);
    expect(panned.zoom).toBe(base.zoom);
    expect(panned.centerX).toBeCloseTo(100 - 40 / 4, 10);
    expect(panned.centerY).toBeCloseTo(200 + 20 / 4, 10);
  });

  it('shifts a world point by exactly the drag delta on screen', () => {
    const panned = panBy(base, 37, -53);
    const before = worldToScreen(base, 100, 200, SCREEN_W, SCREEN_H);
    const after = worldToScreen(panned, 100, 200, SCREEN_W, SCREEN_H);

    expect(after.x - before.x).toBeCloseTo(37, 9);
    expect(after.y - before.y).toBeCloseTo(-53, 9);
  });

  it('is a no-op for a zero drag', () => {
    expect(panBy(base, 0, 0)).toBe(base);
  });
});

describe('screen and world conversion', () => {
  it('round-trips a point', () => {
    const view: View = { centerX: 12.5, centerY: -3, zoom: 0.37 };
    const screen = worldToScreen(view, 90, 42, SCREEN_W, SCREEN_H);
    const world = screenToWorld(view, screen.x, screen.y, SCREEN_W, SCREEN_H);

    expect(world.x).toBeCloseTo(90, 9);
    expect(world.y).toBeCloseTo(42, 9);
  });

  it('maps the screen center to the view center', () => {
    const view: View = { centerX: 300, centerY: 400, zoom: 2 };
    const center = screenToWorld(view, SCREEN_W / 2, SCREEN_H / 2, SCREEN_W, SCREEN_H);

    expect(center.x).toBeCloseTo(300, 10);
    expect(center.y).toBeCloseTo(400, 10);
  });
});

describe('viewMatrix', () => {
  it('maps the screen corners to the clip-space corners (y up in clip)', () => {
    const view: View = { centerX: 512, centerY: 256, zoom: 1.75 };
    const m = viewMatrix(view, SCREEN_W, SCREEN_H);

    const corners: Array<[number, number, number, number]> = [
      // screenX, screenY, clipX, clipY
      [0, 0, -1, 1],
      [SCREEN_W, 0, 1, 1],
      [0, SCREEN_H, -1, -1],
      [SCREEN_W, SCREEN_H, 1, -1],
    ];

    for (const [sx, sy, cx, cy] of corners) {
      const world = screenToWorld(view, sx, sy, SCREEN_W, SCREEN_H);
      const clip = applyMat3(m, world.x, world.y);
      expect(clip.x).toBeCloseTo(cx, 6);
      expect(clip.y).toBeCloseTo(cy, 6);
    }
  });

  it('maps the view center to the clip-space origin', () => {
    const m = viewMatrix({ centerX: 37, centerY: 91, zoom: 0.5 }, SCREEN_W, SCREEN_H);
    const clip = applyMat3(m, 37, 91);
    expect(clip.x).toBeCloseTo(0, 6);
    expect(clip.y).toBeCloseTo(0, 6);
  });

  it('is column-major with a unit third row', () => {
    const m = viewMatrix({ centerX: 1, centerY: 2, zoom: 3 }, SCREEN_W, SCREEN_H);
    expect(m).toHaveLength(9);
    expect(m[2]).toBe(0);
    expect(m[5]).toBe(0);
    expect(m[8]).toBe(1);
    // 2 * zoom / screenW and -2 * zoom / screenH.
    // The matrix is Float32, so compare against the float32 rounding.
    expect(m[0]).toBe(Math.fround((2 * 3) / SCREEN_W));
    expect(m[4]).toBe(Math.fround((-2 * 3) / SCREEN_H));
  });

  it('does not divide by zero on a zero-size screen', () => {
    const m = viewMatrix({ centerX: 0, centerY: 0, zoom: 1 }, 0, 0);
    for (const value of m) expect(Number.isFinite(value)).toBe(true);
  });
});

describe('zoomPercent', () => {
  it('reads 100% at the fit zoom', () => {
    const view = fitView(1280, 1280, 800, 600);
    expect(zoomPercent(view, 1280, 1280, 800, 600)).toBe(100);
    expect(zoomPercent({ ...view, zoom: view.zoom * 2.4 }, 1280, 1280, 800, 600)).toBe(240);
  });
});
