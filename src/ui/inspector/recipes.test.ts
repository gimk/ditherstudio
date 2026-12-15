import { describe, expect, it } from 'vitest';

import { createDefaultProject } from '../../core/document/defaults';
import { normalizeProject } from '../../core/document/normalize';
import { isGradientLink, isNumberLink, readLink } from '../../core/expr/links';
import { RECIPES, findRecipe } from './recipes';

describe('recipes', () => {
  it('offers the three Phase 1 looks', () => {
    expect(RECIPES.map((recipe) => recipe.id)).toEqual(['pixelate', 'halftone', 'coloredDots']);
    expect(findRecipe('halftone')?.label).toBe('HALFTONE');
    expect(findRecipe('nope' as never)).toBeUndefined();
  });

  it('pixelate: square grid of squares coloured by the cell', () => {
    const project = findRecipe('pixelate')!.apply(createDefaultProject());
    const layer = project.layers[0];

    expect(layer.grid.preset).toBe('square');
    expect('columns' in layer.grid && layer.grid.columns).toBe(80);
    expect(layer.grid.rotation).toBe(0);
    expect(layer.content).toEqual({ type: 'shape', shape: 'square' });
    expect(layer.props.size).toEqual({ kind: 'const', value: 1 });
    expect(layer.props.opacity).toEqual({ kind: 'const', value: 1 });
    expect(layer.props.rotation).toEqual({ kind: 'const', value: 0 });
    expect(project.canvas.background).toEqual({ r: 0, g: 0, b: 0, a: 1 });

    const color = layer.props.color;
    expect(color?.kind).toBe('link');
    if (color?.kind !== 'link') throw new Error('unreachable');
    expect(readLink(color.expr)).toEqual({ channel: 'color', direct: true });
  });

  it('halftone: rotated square grid, dots sized by darkness, black on white', () => {
    const project = findRecipe('halftone')!.apply(createDefaultProject());
    const layer = project.layers[0];

    expect(layer.grid.preset).toBe('square');
    expect('columns' in layer.grid && layer.grid.columns).toBe(60);
    expect(layer.grid.rotation).toBe(45);
    expect(layer.content).toEqual({ type: 'shape', shape: 'circle' });
    expect(layer.props.color).toEqual({ kind: 'const', value: { r: 0, g: 0, b: 0, a: 1 } });
    expect(project.canvas.background).toEqual({ r: 1, g: 1, b: 1, a: 1 });

    const size = layer.props.size;
    if (size?.kind !== 'link') throw new Error('size is not a link');
    const read = readLink(size.expr);
    expect(isNumberLink(read!)).toBe(true);
    expect(read).toEqual({ channel: 'darkness', invert: false, outLo: 0, outHi: 1.42 });
  });

  it('colored dots: pointy hex grid, dots sized by brightness', () => {
    const project = findRecipe('coloredDots')!.apply(createDefaultProject());
    const layer = project.layers[0];

    expect(layer.grid.preset).toBe('hex');
    if (layer.grid.preset !== 'hex') throw new Error('unreachable');
    expect(layer.grid.columns).toBe(70);
    expect(layer.grid.orientation).toBe('pointy');
    expect(layer.content).toEqual({ type: 'shape', shape: 'circle' });

    const size = layer.props.size;
    if (size?.kind !== 'link') throw new Error('size is not a link');
    expect(readLink(size.expr)).toEqual({ channel: 'brightness', invert: false, outLo: 0.2, outHi: 1.1 });

    const color = layer.props.color;
    if (color?.kind !== 'link') throw new Error('color is not a link');
    expect(readLink(color.expr)).toEqual({ channel: 'color', direct: true });
  });

  it('keeps the palette work out of it: a colour link is never a gradient here', () => {
    for (const recipe of RECIPES) {
      const layer = recipe.apply(createDefaultProject()).layers[0];
      const color = layer.props.color;
      if (color?.kind === 'link') expect(isGradientLink(readLink(color.expr)!)).toBe(false);
    }
  });

  it('survives normalization, so a recipe can be saved and reloaded', () => {
    for (const recipe of RECIPES) {
      const applied = recipe.apply(createDefaultProject());
      const restored = normalizeProject(JSON.parse(JSON.stringify(applied)));
      // Nothing a recipe writes is dropped or reshaped by a save and a reload.
      expect(restored).toEqual(applied);
    }
  });

  it('leaves the layer identity and the source alone', () => {
    const before = createDefaultProject();
    before.layers[0].name = 'Mine';
    before.source.assetId = 'abc123';
    const after = findRecipe('halftone')!.apply(before);

    expect(after.layers[0].id).toBe(before.layers[0].id);
    expect(after.layers[0].name).toBe('Mine');
    expect(after.source).toBe(before.source);
    // Only the first layer is touched.
    expect(after.layers).toHaveLength(before.layers.length);
  });
});
