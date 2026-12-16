import { describe, expect, it } from 'vitest';

import { createDefaultContent, createDefaultGrid } from '../../core/document/defaults';
import { contentSummary, gridSummary } from './layerSummary';

describe('gridSummary', () => {
  it('describes preset, columns when present, and content count', () => {
    const g1 = createDefaultGrid();
    expect(gridSummary(g1)).toBe('Square 80 · 1 content');

    const g2 = {
      ...g1,
      grid: { ...g1.grid, preset: 'hex' as const, columns: 60, orientation: 'pointy' as const },
      contents: [createDefaultContent('a'), createDefaultContent('b')],
    };
    expect(gridSummary(g2)).toBe('Hex 60 · 2 contents');

    const radial = {
      ...g1,
      grid: {
        preset: 'radial' as const,
        rings: 8,
        sectors: 16,
        growSectors: false,
        center: { x: 0.5, y: 0.5 },
        rotation: 0,
        offset: { x: 0, y: 0 },
        jitter: 0,
        seed: 1,
        outside: 'drop' as const,
      },
    };
    expect(gridSummary(radial)).toBe('Radial · 1 content');
  });
});

describe('contentSummary', () => {
  it('describes the content and plain-channel size link without the grid', () => {
    const c1 = createDefaultContent();
    expect(contentSummary(c1)).toBe('Square');

    const c2 = {
      ...c1,
      content: { type: 'shape' as const, shape: 'circle' as const },
      props: { size: { kind: 'link' as const, expr: { op: 'channel' as const, id: 'cyan' as const } } },
    };
    expect(contentSummary(c2)).toBe('Circle · size ← cyan');

    const glyphs = {
      ...c1,
      content: { type: 'glyphs' as const, chars: ' .#', font: { family: 'monospace' }, order: 'coverage' as const },
    };
    expect(contentSummary(glyphs)).toBe('Glyphs');

    const images = {
      ...c1,
      content: {
        type: 'images' as const,
        setId: 's',
        fit: 'fill' as const,
        order: 'brightness' as const,
        pick: 'match' as const,
        variety: 0.3,
        matchDither: 0,
      },
    };
    expect(contentSummary(images)).toBe('Images');
  });
});
