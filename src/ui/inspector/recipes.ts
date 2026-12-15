/**
 * Recipes (§0 table, §12 Phase 1 milestone): one grid, one content, a few links.
 *
 * A recipe is a pure function from project to project, so applying one is a single
 * document edit — one undo step — and the bar needs no knowledge of the store.
 * Only what a recipe is *for* is written: the grid, the content, the four Phase 1
 * properties and the canvas background. Layer identity, sampling mode and framing
 * are left as they are, because a recipe describes a look, not a source.
 */

import type { Color, Expr, Layer, Project, PropValue, PropertyId } from '../../core/document/types';
import { DEFAULT_GRID_COMMON } from '../../core/document/defaults';
import { makeLink, setRange } from '../../core/expr/links';

const BLACK: Color = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: Color = { r: 1, g: 1, b: 1, a: 1 };

const constant = (value: number | Color): PropValue => ({ kind: 'const', value });
const linked = (expr: Expr): PropValue => ({ kind: 'link', expr });

export type RecipeId = 'pixelate' | 'halftone' | 'coloredDots';

export interface Recipe {
  id: RecipeId;
  label: string;
  /** One line under the button: what the look is. */
  description: string;
  apply(project: Project): Project;
}

function withLayerProps(layer: Layer, props: Partial<Record<PropertyId, PropValue>>): Layer {
  return { ...layer, props };
}

export const RECIPES: readonly Recipe[] = [
  {
    id: 'pixelate',
    label: 'PIXELATE',
    description: 'Square cells, filled square, cell colour',
    apply: (project) => ({
      ...project,
      canvas: { ...project.canvas, background: BLACK },
      layers: project.layers.map((layer, index) =>
        index !== 0
          ? layer
          : withLayerProps(
              {
                ...layer,
                grid: { preset: 'square', columns: 80, ...DEFAULT_GRID_COMMON, rotation: 0 },
                content: { type: 'shape', shape: 'square' },
              },
              {
                size: constant(1),
                color: linked(makeLink('color', 'color')),
                opacity: constant(1),
                rotation: constant(0),
              },
            ),
      ),
    }),
  },
  {
    id: 'halftone',
    label: 'HALFTONE',
    description: 'Rotated grid, dots sized by darkness, black on white',
    apply: (project) => ({
      ...project,
      canvas: { ...project.canvas, background: WHITE },
      layers: project.layers.map((layer, index) =>
        index !== 0
          ? layer
          : withLayerProps(
              {
                ...layer,
                grid: { preset: 'square', columns: 60, ...DEFAULT_GRID_COMMON, rotation: 45 },
                content: { type: 'shape', shape: 'circle' },
              },
              {
                color: constant(BLACK),
                size: linked(setRange(makeLink('size', 'darkness'), 0, 1.42)),
                opacity: constant(1),
                rotation: constant(0),
              },
            ),
      ),
    }),
  },
  {
    id: 'coloredDots',
    label: 'COLORED DOTS',
    description: 'Hex grid of coloured dots, sized by brightness',
    apply: (project) => ({
      ...project,
      canvas: { ...project.canvas, background: BLACK },
      layers: project.layers.map((layer, index) =>
        index !== 0
          ? layer
          : withLayerProps(
              {
                ...layer,
                grid: {
                  preset: 'hex',
                  columns: 70,
                  orientation: 'pointy',
                  ...DEFAULT_GRID_COMMON,
                  rotation: 0,
                },
                content: { type: 'shape', shape: 'circle' },
              },
              {
                color: linked(makeLink('color', 'color')),
                size: linked(setRange(makeLink('size', 'brightness'), 0.2, 1.1)),
                opacity: constant(1),
                rotation: constant(0),
              },
            ),
      ),
    }),
  },
];

export function findRecipe(id: RecipeId): Recipe | undefined {
  return RECIPES.find((recipe) => recipe.id === id);
}
