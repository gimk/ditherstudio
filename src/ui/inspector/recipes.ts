/**
 * Recipes (§0 table, §12): one grid, one content, a few links.
 *
 * A recipe is a pure function from project to project, so applying one is a single
 * document edit — one undo step — and the bar needs no knowledge of the store.
 * Only what a recipe is *for* is written: the grid, the content, the properties it
 * drives and the canvas background. Layer identity, sampling mode and framing are
 * left as they are, because a recipe describes a look, not a source.
 *
 * Phase 2 adds the glyph looks: ASCII is a `rect` grid at the monospace aspect with
 * `choice ← brightness`, and ASCII DITHERED is the same with a dither between the
 * channel and the glyph count, which is what gives it the gradients of a printed
 * halftone rather than flat bands of characters. Phase 1's three looks stay as they
 * were, so a saved project and a user's muscle memory both keep working.
 */

import type { Color, Expr, Layer, Project, PropValue, PropertyId } from '../../core/document/types';
import { DEFAULT_GRID_COMMON } from '../../core/document/defaults';
import { charsetChars } from '../../core/content/charsets';
import { glyphLevels, makeGlyphContent, type GlyphContent } from '../../core/content/glyphs';
import { makeImageContent } from '../../core/content/imageSet';
import { makeLink, setQuantize, setRange } from '../../core/expr/links';

const BLACK: Color = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: Color = { r: 1, g: 1, b: 1, a: 1 };
/** The off-white of the ASCII look: white enough to read, dim enough not to glare. */
const GLYPH_GREY: Color = { r: 232 / 255, g: 232 / 255, b: 232 / 255, a: 1 };

const constant = (value: number | Color): PropValue => ({ kind: 'const', value });
const linked = (expr: Expr): PropValue => ({ kind: 'link', expr });

export type RecipeId =
  | 'pixelate'
  | 'halftone'
  | 'coloredDots'
  | 'ascii'
  | 'asciiDithered'
  | 'blocks'
  | 'mosaic';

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

/** A glyph content from a charset preset (§4.6: presets become glyph sets). */
function glyphContent(charsetId: string): GlyphContent {
  return makeGlyphContent(charsetChars(charsetId));
}

/** `choice ← brightness`, dithered into as many levels as the set has glyphs. */
function ditheredChoice(content: GlyphContent): Expr {
  return setQuantize(makeLink('choice', 'brightness'), {
    kind: 'dither',
    algorithm: 'atkinson',
    levels: glyphLevels(content),
    params: {},
  });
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
  {
    id: 'ascii',
    label: 'ASCII',
    description: 'Rect cells at the monospace aspect, one glyph per cell by brightness',
    apply: (project) => {
      const content = glyphContent('standard');
      return {
        ...project,
        canvas: { ...project.canvas, background: BLACK },
        layers: project.layers.map((layer, index) =>
          index !== 0
            ? layer
            : withLayerProps(
                {
                  ...layer,
                  grid: {
                    preset: 'rect',
                    columns: 120,
                    aspect: 0.6,
                    ...DEFAULT_GRID_COMMON,
                    rotation: 0,
                  },
                  content,
                },
                {
                  choice: linked(makeLink('choice', 'brightness')),
                  size: constant(1),
                  color: constant(GLYPH_GREY),
                  opacity: constant(1),
                  rotation: constant(0),
                },
              ),
        ),
      };
    },
  },
  {
    id: 'asciiDithered',
    label: 'ASCII DITHERED',
    description: 'The same, with the tone dithered into one level per glyph',
    apply: (project) => {
      const content = glyphContent('standard');
      return {
        ...project,
        canvas: { ...project.canvas, background: BLACK },
        layers: project.layers.map((layer, index) =>
          index !== 0
            ? layer
            : withLayerProps(
                {
                  ...layer,
                  grid: {
                    preset: 'rect',
                    columns: 120,
                    aspect: 0.6,
                    ...DEFAULT_GRID_COMMON,
                    rotation: 0,
                  },
                  content,
                },
                {
                  choice: linked(ditheredChoice(content)),
                  size: constant(1),
                  color: constant(GLYPH_GREY),
                  opacity: constant(1),
                  rotation: constant(0),
                },
              ),
        ),
      };
    },
  },
  {
    id: 'blocks',
    label: 'BLOCKS',
    description: 'Monospace cells of shading blocks, by brightness, in the cell colour',
    apply: (project) => {
      const content = glyphContent('blocks');
      return {
        ...project,
        canvas: { ...project.canvas, background: BLACK },
        layers: project.layers.map((layer, index) =>
          index !== 0
            ? layer
            : withLayerProps(
                {
                  ...layer,
                  grid: { preset: 'rect', columns: 160, aspect: 0.6, ...DEFAULT_GRID_COMMON, rotation: 0 },
                  content,
                },
                {
                  choice: linked(makeLink('choice', 'brightness')),
                  size: constant(1),
                  color: linked(makeLink('color', 'color')),
                  opacity: constant(1),
                  rotation: constant(0),
                },
              ),
        ),
      };
    },
  },
  {
    id: 'mosaic',
    label: 'MOSAIC',
    description: 'Square cells, each the photo of your set nearest in colour',
    apply: (project) => {
      // Keep the set the layer already uses, so a look can be tried on the same photos.
      // The set itself lives in the asset store, so a new layer has none yet.
      const current = project.layers[0]?.content;
      const setId = current?.type === 'images' ? current.setId : '';
      return {
        ...project,
        canvas: { ...project.canvas, background: BLACK },
        layers: project.layers.map((layer, index) =>
          index !== 0
            ? layer
            : withLayerProps(
                {
                  ...layer,
                  grid: { preset: 'square', columns: 40, ...DEFAULT_GRID_COMMON, rotation: 0 },
                  content: { ...makeImageContent(setId), pick: 'match' },
                },
                {
                  color: linked(makeLink('color', 'color')),
                  tintAmount: constant(0.25),
                  size: constant(1),
                  opacity: constant(1),
                  rotation: constant(0),
                },
              ),
        ),
      };
    },
  },
];

export function findRecipe(id: RecipeId): Recipe | undefined {
  return RECIPES.find((recipe) => recipe.id === id);
}
