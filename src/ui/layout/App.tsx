import React, { useMemo } from 'react';

import { makeDemoInstances } from '../../render/demo';
import { Viewport } from './Viewport';

/** Phase 0 test pattern: 320 × 320 cells of 4 output units = 1280 × 1280. */
const DEMO_COLS = 320;
const DEMO_ROWS = 320;
const DEMO_CELL = 4;
const CONTENT_WIDTH = DEMO_COLS * DEMO_CELL;
const CONTENT_HEIGHT = DEMO_ROWS * DEMO_CELL;
const VIEWPORT_BACKGROUND: [number, number, number, number] = [0.016, 0.016, 0.02, 1];

/** Minimal rework shell: header, viewport, inspector. */
export const App: React.FC = () => {
  // 102 400 instances: a real load for the instanced draw, not a toy.
  const instances = useMemo(() => makeDemoInstances(DEMO_COLS, DEMO_ROWS, DEMO_CELL), []);

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="brand-title">DITHER STUDIO — rework preview</div>
      </header>
      <div className="rework-body">
        <main className="rework-main">
          <Viewport
            instances={instances}
            contentWidth={CONTENT_WIDTH}
            contentHeight={CONTENT_HEIGHT}
            background={VIEWPORT_BACKGROUND}
          />
        </main>
        <aside className="rework-inspector">Inspector</aside>
      </div>
    </div>
  );
};
