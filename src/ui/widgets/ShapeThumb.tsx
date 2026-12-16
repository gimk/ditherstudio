/**
 * ShapeThumb: a tiny picture of one `ShapeKind`.
 *
 * One pure map, `SHAPES`, holds the SVG element(s) of every kind in
 * `ALL_SHAPE_KINDS`, drawn on a 16 × 16 viewBox and filled with `currentColor`
 * so the caller sets the colour with `color`. The shapes keep a hair of margin
 * (roughly 1 unit) so a stroked `ring` is not clipped at the edge.
 *
 * The layer panel uses it to show what a layer draws. Nothing here reads the
 * document or the store: it is presentational only.
 */

import React from 'react';

import type { ShapeKind } from '../../core/document/types';

/**
 * A five-pointed star: centre (8, 8), outer radius 7, inner radius 2.85,
 * starting at the top and alternating every 36 degrees.
 */
const STAR_POINTS =
  '8,1 9.68,5.69 14.66,5.84 10.71,8.88 12.12,13.66 8,10.85 3.88,13.66 5.29,8.88 1.34,5.84 6.33,5.69';

/** A regular hexagon, pointy top: centre (8, 8), radius 7. */
const HEXAGON_POINTS = '8,1 14.06,4.5 14.06,11.5 8,15 1.94,11.5 1.94,4.5';

/** Every shape kind and the element(s) it draws. */
const SHAPES: Record<ShapeKind, React.ReactElement> = {
  square: <rect x="1" y="1" width="14" height="14" />,
  roundedSquare: <rect x="1" y="1" width="14" height="14" rx="3" />,
  circle: <circle cx="8" cy="8" r="7" />,
  ellipse: <ellipse cx="8" cy="8" rx="7" ry="5" />,
  ring: <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeWidth="2.8" />,
  line: <rect x="1" y="6.5" width="14" height="3" />,
  cross: (
    <>
      <rect x="6.5" y="1" width="3" height="14" />
      <rect x="1" y="6.5" width="14" height="3" />
    </>
  ),
  triangle: <polygon points="8,1 15,14 1,14" />,
  diamond: <polygon points="8,1 15,8 8,15 1,8" />,
  star: <polygon points={STAR_POINTS} />,
  polygon: <polygon points={HEXAGON_POINTS} />,
};

export interface ShapeThumbProps {
  shape: ShapeKind;
  /** Any CSS colour: the drawing uses `currentColor`. Defaults to the current text colour. */
  color?: string;
  /** Edge of the square box in px. */
  size?: number;
}

export const ShapeThumb: React.FC<ShapeThumbProps> = ({ shape, color, size = 16 }) => (
  <svg
    className="shape-thumb"
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
    style={{ color, display: 'block' }}
  >
    {SHAPES[shape]}
  </svg>
);
