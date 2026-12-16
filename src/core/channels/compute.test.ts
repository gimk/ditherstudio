import { describe, expect, it } from 'vitest';

import type { ChannelId, GridSpec } from '../document/types';
import { buildGrid } from '../grid/buildGrid';
import type { CellBuffer } from '../grid/types';
import { srgbToLinear } from '../sampling/color';
import type { CellSamples } from '../sampling/sample';
import { ChannelStore, HISTOGRAM_BINS, type ColorField } from './compute';

/** A cell buffer of a square grid, for the position channels. */
function cellsOf(columns = 4, canvasW = 40, canvasH = 40): CellBuffer {
  return buildGrid(
    {
      preset: 'square',
      columns,
      rotation: 0,
      offset: { x: 0, y: 0 },
      jitter: 0,
      seed: 11,
      outside: 'drop',
    } as GridSpec,
    canvasW,
    canvasH
  );
}

/** Samples of one linear colour for every cell, straight alpha. */
function samplesOf(cells: CellBuffer, r: number, g: number, b: number, a = 1): CellSamples {
  const n = cells.count;
  const samples: CellSamples = {
    count: n,
    r: new Float32Array(n).fill(r),
    g: new Float32Array(n).fill(g),
    b: new Float32Array(n).fill(b),
    a: new Float32Array(n).fill(a),
    coverage: new Float32Array(n).fill(1),
  };
  return samples;
}

function store(samples: CellSamples, cells: CellBuffer, seed = 11): ChannelStore {
  return new ChannelStore(cells, samples, { canvasW: 40, canvasH: 40, seed });
}

function numbers(store: ChannelStore, id: ChannelId): Float32Array {
  return store.get(id) as Float32Array;
}

describe('perceptual channels', () => {
  it('puts brightness at 1 for white and 0 for black', () => {
    const cells = cellsOf();
    const white = store(samplesOf(cells, 1, 1, 1), cells);
    const black = store(samplesOf(cells, 0, 0, 0), cells);
    expect(numbers(white, 'brightness')[0]).toBeCloseTo(1, 5);
    expect(numbers(black, 'brightness')[0]).toBeCloseTo(0, 5);
  });

  it('puts mid grey at about 0.598', () => {
    const cells = cellsOf();
    const grey = srgbToLinear(0.5);
    const s = store(samplesOf(cells, grey, grey, grey), cells);
    const brightness = numbers(s, 'brightness')[0];
    expect(brightness).toBeCloseTo(0.598, 2);
    expect(brightness).toBeGreaterThan(0.5);
  });

  it('makes darkness the complement of brightness', () => {
    const cells = cellsOf();
    const s = store(samplesOf(cells, 0.2, 0.4, 0.6), cells);
    const brightness = numbers(s, 'brightness');
    const darkness = numbers(s, 'darkness');
    for (let i = 0; i < cells.count; i += 1) {
      expect(darkness[i]).toBeCloseTo(1 - brightness[i], 6);
    }
  });

  it('normalizes hue to 0–1 and saturation to 0–1', () => {
    const cells = cellsOf();
    const red = store(samplesOf(cells, 1, 0, 0), cells);
    const hue = numbers(red, 'hue')[0];
    const saturation = numbers(red, 'saturation')[0];
    // Red is about 29 degrees in OKLCH, so a little under 0.1 of a turn.
    expect(hue).toBeGreaterThan(0.05);
    expect(hue).toBeLessThan(0.13);
    expect(saturation).toBeGreaterThan(0.5);
    expect(saturation).toBeLessThanOrEqual(1);

    const grey = store(samplesOf(cells, 0.5, 0.5, 0.5), cells);
    expect(numbers(grey, 'saturation')[0]).toBeCloseTo(0, 5);
  });

  it('treats chroma as saturation for now', () => {
    const cells = cellsOf();
    const s = store(samplesOf(cells, 0.1, 0.6, 0.9), cells);
    expect(Array.from(numbers(s, 'chroma'))).toEqual(Array.from(numbers(s, 'saturation')));
  });
});

describe('colour channels', () => {
  it('gives colour in sRGB, not linear light', () => {
    const cells = cellsOf();
    const s = store(samplesOf(cells, srgbToLinear(0.5), srgbToLinear(0.25), 1), cells);
    const color = s.get('color') as ColorField;
    expect(color.r[0]).toBeCloseTo(0.5, 3);
    expect(color.g[0]).toBeCloseTo(0.25, 3);
    expect(color.b[0]).toBeCloseTo(1, 5);
  });

  it('gives red, green and blue in sRGB', () => {
    const cells = cellsOf();
    const s = store(samplesOf(cells, srgbToLinear(0.8), srgbToLinear(0.4), 0), cells);
    expect(numbers(s, 'red')[0]).toBeCloseTo(0.8, 3);
    expect(numbers(s, 'green')[0]).toBeCloseTo(0.4, 3);
    expect(numbers(s, 'blue')[0]).toBeCloseTo(0, 5);
  });

  it('keeps alpha as it was sampled', () => {
    const cells = cellsOf();
    const s = store(samplesOf(cells, 1, 1, 1, 0.25), cells);
    expect(numbers(s, 'alpha')[0]).toBeCloseTo(0.25, 6);
  });

  it('zeroes the colour of a transparent cell but keeps the channel defined', () => {
    const cells = cellsOf();
    const samples = samplesOf(cells, 1, 0, 0, 0);
    const s = store(samples, cells);
    const color = s.get('color') as ColorField;
    expect(color.r[0]).toBe(0);
    expect(numbers(s, 'brightness')[0]).toBe(0);
    expect(numbers(s, 'red')[0]).toBe(0);
    // And the alpha channel still reports 0 rather than throwing or being absent.
    expect(numbers(s, 'alpha')[0]).toBe(0);
  });
});

describe('position channels', () => {
  it('reports x and y in 0–1', () => {
    const cells = cellsOf();
    const s = store(samplesOf(cells, 0.5, 0.5, 0.5), cells);
    const x = numbers(s, 'x');
    const y = numbers(s, 'y');
    for (let i = 0; i < cells.count; i += 1) {
      expect(x[i]).toBeGreaterThan(0);
      expect(x[i]).toBeLessThan(1);
      expect(y[i]).toBeGreaterThan(0);
      expect(y[i]).toBeLessThan(1);
    }
    // The first cell of a 40-wide canvas of 10-unit cells is centred at 5.
    expect(x[0]).toBeCloseTo(0.125, 5);
  });

  it('reports row and col over the raster, and index over the count', () => {
    const cells = cellsOf();
    const s = store(samplesOf(cells, 0.5, 0.5, 0.5), cells);
    const row = numbers(s, 'row');
    const col = numbers(s, 'col');
    const index = numbers(s, 'index');
    expect(row[0]).toBe(0);
    expect(col[0]).toBe(0);
    expect(index[0]).toBe(0);
    for (let i = 0; i < cells.count; i += 1) {
      expect(row[i]).toBeGreaterThanOrEqual(0);
      expect(row[i]).toBeLessThanOrEqual(1);
      expect(col[i]).toBeGreaterThanOrEqual(0);
      expect(col[i]).toBeLessThanOrEqual(1);
      expect(index[i]).toBeCloseTo(i / (cells.count - 1), 6);
    }
    expect(row[cells.count - 1]).toBeCloseTo(1, 6);
    expect(col[cells.rasterToCell[0]]).toBe(0);
  });

  it('measures distance to the centre, normalized by the far corner', () => {
    const cells = cellsOf(4, 40, 40);
    const s = store(samplesOf(cells, 0.5, 0.5, 0.5), cells);
    const d = numbers(s, 'distanceToCenter');
    // The centre of the canvas is at (0.5, 0.5) and four cells meet there, so the
    // nearest centre is 0.125 away in u and v: hypot(0.125, 0.125) / hypot(.5, .5).
    let min = Infinity;
    let max = 0;
    for (let i = 0; i < cells.count; i += 1) {
      min = Math.min(min, d[i]);
      max = Math.max(max, d[i]);
      expect(d[i]).toBeGreaterThanOrEqual(0);
      expect(d[i]).toBeLessThanOrEqual(1);
    }
    expect(min).toBeCloseTo(Math.hypot(0.125, 0.125) / Math.hypot(0.5, 0.5), 5);
    // The farthest cell centre is the corner of the 4x4 grid of centres, three
    // quarters of the way to the corner of the canvas.
    expect(max).toBeCloseTo(0.75, 5);
  });

  it('measures the angle to the centre in turns', () => {
    const cells = cellsOf(4, 40, 40);
    const s = store(samplesOf(cells, 0.5, 0.5, 0.5), cells);
    const a = numbers(s, 'angleToCenter');
    for (let i = 0; i < cells.count; i += 1) {
      expect(a[i]).toBeGreaterThanOrEqual(0);
      expect(a[i]).toBeLessThanOrEqual(1);
    }
    // The cell at the bottom-right of the centre is down and to the right: y is
    // down, so that is the first quadrant, a little under an eighth of a turn.
    const i = cells.rasterToCell[2 * cells.rasterCols + 2];
    expect(a[i]).toBeCloseTo(Math.atan2(0.125, 0.125) / (2 * Math.PI), 6);
    // Down and to the left of the centre is three eighths of a turn.
    const downLeft = cells.rasterToCell[2 * cells.rasterCols + 1];
    expect(a[downLeft]).toBeCloseTo(0.375, 6);
  });

  it('accepts another centre', () => {
    const cells = cellsOf(4, 40, 40);
    const s = new ChannelStore(cells, samplesOf(cells, 0.5, 0.5, 0.5), {
      canvasW: 40,
      canvasH: 40,
      seed: 3,
      center: { x: 0, y: 0 },
    });
    const d = numbers(s, 'distanceToCenter');
    // From the top-left corner, the farthest corner is (1,1): distance is hypot(u,v).
    for (let i = 0; i < cells.count; i += 1) {
      expect(d[i]).toBeCloseTo(Math.hypot(cells.u[i], cells.v[i]) / Math.hypot(1, 1), 5);
    }
  });
});

describe('random channel', () => {
  it('is stable for a seed and spread over 0–1', () => {
    const cells = cellsOf(8, 80, 80);
    const a = numbers(store(samplesOf(cells, 0.5, 0.5, 0.5), cells, 5), 'random');
    const b = numbers(store(samplesOf(cells, 0.5, 0.5, 0.5), cells, 5), 'random');
    expect(Array.from(a)).toEqual(Array.from(b));

    let min = Infinity;
    let max = -Infinity;
    let mean = 0;
    for (let i = 0; i < a.length; i += 1) {
      expect(a[i]).toBeGreaterThanOrEqual(0);
      expect(a[i]).toBeLessThan(1);
      min = Math.min(min, a[i]);
      max = Math.max(max, a[i]);
      mean += a[i];
    }
    mean /= a.length;
    // Roughly uniform, not clustered at one end.
    expect(min).toBeLessThan(0.2);
    expect(max).toBeGreaterThan(0.8);
    expect(mean).toBeGreaterThan(0.4);
    expect(mean).toBeLessThan(0.6);
  });

  it('differs between seeds', () => {
    const cells = cellsOf();
    const a = numbers(store(samplesOf(cells, 0.5, 0.5, 0.5), cells, 1), 'random');
    const b = numbers(store(samplesOf(cells, 0.5, 0.5, 0.5), cells, 2), 'random');
    expect(Array.from(a)).not.toEqual(Array.from(b));
  });
});

describe('coverage channel', () => {
  it('passes the sampled coverage through', () => {
    const cells = cellsOf();
    const samples = samplesOf(cells, 1, 1, 1);
    samples.coverage[0] = 0.25;
    samples.coverage[1] = 0;
    const s = store(samples, cells);
    const c = numbers(s, 'coverage');
    expect(c[0]).toBe(0.25);
    expect(c[1]).toBe(0);
    expect(c[2]).toBe(1);
  });
});

describe('histograms', () => {
  it('sums to the cell count', () => {
    const cells = cellsOf(8, 80, 80);
    const s = store(samplesOf(cells, 0.5, 0.5, 0.5), cells);
    for (const id of ['brightness', 'x', 'row', 'random', 'coverage', 'color'] as ChannelId[]) {
      const bins = s.histogram(id);
      expect(bins.length).toBe(HISTOGRAM_BINS);
      let total = 0;
      for (let i = 0; i < bins.length; i += 1) total += bins[i];
      expect(total).toBe(cells.count);
    }
  });

  it('puts a uniform channel in one bin', () => {
    const cells = cellsOf();
    const s = store(samplesOf(cells, 0.5, 0.5, 0.5), cells);
    const bins = s.histogram('x');
    // 4 columns across 40 → 4 distinct x values, so at most 4 bins are used.
    let used = 0;
    for (let i = 0; i < bins.length; i += 1) if (bins[i] > 0) used += 1;
    expect(used).toBe(4);
  });

  it('histograms colour by brightness', () => {
    const cells = cellsOf();
    const s = store(samplesOf(cells, 1, 1, 1), cells);
    const byColor = s.histogram('color');
    const byBrightness = s.histogram('brightness');
    expect(Array.from(byColor)).toEqual(Array.from(byBrightness));
    // White is brightness 1, which lands in the last bin.
    expect(byColor[HISTOGRAM_BINS - 1]).toBe(cells.count);
  });
});

describe('caching', () => {
  it('computes each channel once', () => {
    const cells = cellsOf();
    const s = store(samplesOf(cells, 0.5, 0.5, 0.5), cells);
    const first = s.get('x');
    const second = s.get('x');
    expect(second).toBe(first);
  });

  it('drops everything on invalidate', () => {
    const cells = cellsOf();
    const s = store(samplesOf(cells, 0.5, 0.5, 0.5), cells);
    const first = s.get('x');
    s.histogram('x');
    s.invalidate();
    const second = s.get('x');
    expect(second).not.toBe(first);
    expect(Array.from(second as Float32Array)).toEqual(Array.from(first as Float32Array));
  });
});

describe('CMYK ink channels', () => {
  it('computes cyan, magenta, yellow and black from sRGB', () => {
    const cells = cellsOf();
    // Red in linear/sRGB: r=1, g=0, b=0 -> cyan=0, magenta=1, yellow=1, black=0
    const s = store(samplesOf(cells, 1, 0, 0), cells);
    expect((s.get('cyan') as Float32Array)[0]).toBeCloseTo(0);
    expect((s.get('magenta') as Float32Array)[0]).toBeCloseTo(1);
    expect((s.get('yellow') as Float32Array)[0]).toBeCloseTo(1);
    expect((s.get('black') as Float32Array)[0]).toBeCloseTo(0);

    // Black: r=0, g=0, b=0 -> all 1
    const k = store(samplesOf(cells, 0, 0, 0), cells);
    expect((k.get('cyan') as Float32Array)[0]).toBeCloseTo(1);
    expect((k.get('magenta') as Float32Array)[0]).toBeCloseTo(1);
    expect((k.get('yellow') as Float32Array)[0]).toBeCloseTo(1);
    expect((k.get('black') as Float32Array)[0]).toBeCloseTo(1);
  });
});

describe('unimplemented channels', () => {
  it('throws a named error for each', () => {
    const cells = cellsOf();
    const s = store(samplesOf(cells, 0.5, 0.5, 0.5), cells);
    for (const id of [
      'detail',
      'edge',
      'edgeAngle',
      'noise',
    ] as ChannelId[]) {
      expect(() => s.get(id)).toThrow(`channel ${id} is not implemented yet`);
    }
  });
});
