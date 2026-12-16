/**
 * Pure one-line descriptions for the grid stack in the Grid step:
 *
 * - `gridSummary(grid)`: preset + column count (when present) + content count,
 *   e.g. "Square 80 · 2 contents", "Radial · 1 content".
 * - `contentSummary(content)`: content word + optional "size ← <channel>",
 *   e.g. "Circle · size ← cyan", "Square".
 */

import type { ContentLayer, GridLayer, GridSpec, ShapeKind } from '../../core/document/types';

/** Shape kinds in sentence case, the way a person says them. */
const SHAPE_LABELS: Record<ShapeKind, string> = {
  square: 'Square',
  roundedSquare: 'Rounded square',
  circle: 'Circle',
  ellipse: 'Ellipse',
  ring: 'Ring',
  line: 'Line',
  cross: 'Cross',
  triangle: 'Triangle',
  diamond: 'Diamond',
  star: 'Star',
  polygon: 'Polygon',
};

/** Grid presets in sentence case. */
const GRID_LABELS: Record<GridSpec['preset'], string> = {
  square: 'Square',
  rect: 'Rect',
  hex: 'Hex',
  brick: 'Brick',
  diamond: 'Diamond',
  triangle: 'Triangle',
  radial: 'Radial',
  scatter: 'Scatter',
};

/** "Circle", "Glyphs", "Images", "Shapes". */
export function contentWord(content: ContentLayer['content']): string {
  if (content.type === 'shape') return SHAPE_LABELS[content.shape];
  if (content.type === 'shapeSet') return 'Shapes';
  if (content.type === 'glyphs') return 'Glyphs';
  return 'Images';
}

/** "Square 80", "Hex 60", "Radial", "Scatter". */
export function gridWord(grid: GridSpec): string {
  const label = GRID_LABELS[grid.preset];
  return 'columns' in grid ? `${label} ${grid.columns}` : label;
}

/** "size ← cyan" when Size is linked to a plain channel, else null. */
function sizeWord(content: ContentLayer): string | null {
  const size = content.props.size;
  if (!size || size.kind !== 'link') return null;
  const expr = size.expr;
  if (expr.op !== 'channel') return null;
  return `size ← ${expr.id}`;
}

/** One line about a grid row: "Square 80 · 2 contents". */
export function gridSummary(grid: GridLayer): string {
  const count = grid.contents.length;
  const unit = count === 1 ? 'content' : 'contents';
  return `${gridWord(grid.grid)} · ${count} ${unit}`;
}

/** One line about a content row (without the grid part): "Circle · size ← cyan". */
export function contentSummary(content: ContentLayer): string {
  return [contentWord(content.content), sizeWord(content)]
    .filter((part): part is string => part !== null)
    .join(' · ');
}
