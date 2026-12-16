/**
 * A one-line description of what a layer shows, for the second line of its row
 * in the layers panel: "Circle · Square 80 · size ← cyan".
 *
 * Pure: it reads the layer and the project and returns a string, so it is easy to
 * test and cheap to render. The parts, in order:
 *
 * 1. the content word — the shape label in sentence case, "Glyphs", "Images", or
 *    "Shapes" for a shape set;
 * 2. the grid — "grid of <name>" when the layer shares another layer's grid and
 *    that layer still exists, else the preset label plus its column count when the
 *    preset has one ("Square 80", "Hex 60", "Radial", "Scatter");
 * 3. "size ← <channel>" when the Size property is a link whose formula is a plain
 *    channel. Any other link says nothing: the field is a control, not a note.
 *
 * A `gridFrom` that points at a deleted layer falls back to the layer's own grid,
 * which is what the engine renders.
 */

import type { GridSpec, Layer, Project, ShapeKind } from '../../core/document/types';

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
function contentWord(layer: Layer): string {
  const content = layer.content;
  if (content.type === 'shape') return SHAPE_LABELS[content.shape];
  if (content.type === 'shapeSet') return 'Shapes';
  if (content.type === 'glyphs') return 'Glyphs';
  return 'Images';
}

/** "grid of Inks", "Square 80", "Hex 60", "Radial", "Scatter". */
function gridWord(layer: Layer, project: Project): string {
  if (layer.gridFrom) {
    const target = project.layers.find((other) => other.id === layer.gridFrom);
    if (target) return `grid of ${target.name}`;
  }
  const grid = layer.grid;
  const label = GRID_LABELS[grid.preset];
  return 'columns' in grid ? `${label} ${grid.columns}` : label;
}

/** "size ← cyan" when Size is linked to a plain channel, else null. */
function sizeWord(layer: Layer): string | null {
  const size = layer.props.size;
  if (!size || size.kind !== 'link') return null;
  const expr = size.expr;
  if (expr.op !== 'channel') return null;
  return `size ← ${expr.id}`;
}

/** One line about what a layer shows. Never empty. */
export function layerSummary(layer: Layer, project: Project): string {
  return [contentWord(layer), gridWord(layer, project), sizeWord(layer)]
    .filter((part): part is string => part !== null)
    .join(' · ');
}
