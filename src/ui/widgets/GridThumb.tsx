/**
 * GridThumb: a tiny inline SVG of one `GridPreset` (16 × 16 viewBox).
 *
 * Presentational only; used in the grid rows of the Grid step stack.
 */

import React from 'react';

import type { GridPreset } from '../../core/document/types';

const GRID_ICONS: Record<GridPreset, React.ReactElement> = {
  square: (
    <>
      <circle cx="3" cy="3" r="1.4" />
      <circle cx="8" cy="3" r="1.4" />
      <circle cx="13" cy="3" r="1.4" />
      <circle cx="3" cy="8" r="1.4" />
      <circle cx="8" cy="8" r="1.4" />
      <circle cx="13" cy="8" r="1.4" />
      <circle cx="3" cy="13" r="1.4" />
      <circle cx="8" cy="13" r="1.4" />
      <circle cx="13" cy="13" r="1.4" />
    </>
  ),
  rect: (
    <>
      <rect x="1.5" y="2" width="3" height="5" rx="0.5" />
      <rect x="6.5" y="2" width="3" height="5" rx="0.5" />
      <rect x="11.5" y="2" width="3" height="5" rx="0.5" />
      <rect x="1.5" y="9" width="3" height="5" rx="0.5" />
      <rect x="6.5" y="9" width="3" height="5" rx="0.5" />
      <rect x="11.5" y="9" width="3" height="5" rx="0.5" />
    </>
  ),
  hex: (
    <>
      <circle cx="4.5" cy="3" r="1.4" />
      <circle cx="11.5" cy="3" r="1.4" />
      <circle cx="2" cy="8" r="1.4" />
      <circle cx="8" cy="8" r="1.4" />
      <circle cx="14" cy="8" r="1.4" />
      <circle cx="4.5" cy="13" r="1.4" />
      <circle cx="11.5" cy="13" r="1.4" />
    </>
  ),
  brick: (
    <>
      <rect x="1" y="2" width="6" height="3" rx="0.5" />
      <rect x="9" y="2" width="6" height="3" rx="0.5" />
      <rect x="4" y="6.5" width="7" height="3" rx="0.5" />
      <rect x="1" y="11" width="6" height="3" rx="0.5" />
      <rect x="9" y="11" width="6" height="3" rx="0.5" />
    </>
  ),
  diamond: (
    <>
      <polygon points="8,1.2 9.8,3 8,4.8 6.2,3" />
      <polygon points="3,6.2 4.8,8 3,9.8 1.2,8" />
      <polygon points="8,6.2 9.8,8 8,9.8 6.2,8" />
      <polygon points="13,6.2 14.8,8 13,9.8 11.2,8" />
      <polygon points="8,11.2 9.8,13 8,14.8 6.2,13" />
    </>
  ),
  triangle: (
    <>
      <polygon points="4.5,2 7.5,7 1.5,7" />
      <polygon points="11.5,2 14.5,7 8.5,7" />
      <polygon points="8,7 11,2 5,2" opacity="0.5" />
      <polygon points="4.5,14 7.5,9 1.5,9" />
      <polygon points="11.5,14 14.5,9 8.5,9" />
    </>
  ),
  radial: (
    <>
      <circle cx="8" cy="8" r="1.5" />
      <circle cx="8" cy="8" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.2" />
    </>
  ),
  scatter: (
    <>
      <circle cx="3" cy="4" r="1.3" />
      <circle cx="10.5" cy="2.5" r="1.1" />
      <circle cx="13.5" cy="7" r="1.4" />
      <circle cx="7" cy="7.5" r="1.2" />
      <circle cx="2.5" cy="11.5" r="1.3" />
      <circle cx="9.5" cy="13" r="1.4" />
    </>
  ),
};

export interface GridThumbProps {
  preset: GridPreset;
  size?: number;
}

export const GridThumb: React.FC<GridThumbProps> = ({ preset, size = 14 }) => (
  <svg
    className="grid-thumb"
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
    style={{ display: 'block' }}
  >
    {GRID_ICONS[preset]}
  </svg>
);
