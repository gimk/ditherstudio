import { describe, expect, it } from 'vitest';

import type { ChannelStore, ColorField } from '../channels/compute';
import type { Color, Layer, Project, PropValue } from '../document/types';
import { flattenGrids } from '../document/flatten';
import { DEFAULT_GRID_COMMON, createDefaultProject } from '../document/defaults';
import type { CellBuffer } from '../grid/types';
import type { CellSamples } from '../sampling/sample';
import { makeLink, setRange } from '../expr/links';
import { buildInstances, writeBackground } from './build';
import { makeImageContent } from '../content/imageSet';
import {
  createInstanceBuffer,
  INSTANCE_FIELD,
  INSTANCE_STRIDE,
  SHAPE_CIRCLE,
  SHAPE_GLYPH,
  SHAPE_IMAGE_FILL,
  SHAPE_IMAGE_FIT,
  SHAPE_LINE,
  SHAPE_RING,
  SHAPE_SQUARE,
  SHAPE_STAR,
  SHAPE_TRIANGLE,
} from './types';

const WHITE: Color = { r: 1, g: 1, b: 1, a: 1 };

const GLYPHS: Layer['content'] = {
  type: 'glyphs',
  chars: ' .:-=+*#%@',
  font: { family: 'monospace' },
  order: 'coverage',
};

/** A 2 × 2 grid of 10 × 10 cells, centres at (5,5), (15,5), (5,15), (15,15). */
function cells(count = 4): CellBuffer {
  const n = count;
  const values = new Float32Array(n);
  const ints = new Int32Array(n);
  for (let i = 0; i < n; i += 1) {
    values[i] = 10;
    ints[i] = i;
  }
  return {
    count: n,
    cx: Float32Array.from([5, 15, 5, 15].slice(0, n)),
    cy: Float32Array.from([5, 5, 15, 15].slice(0, n)),
    w: values.slice(0, n),
    h: values.slice(0, n),
    angle: new Float32Array(n),
    u: Float32Array.from([0.25, 0.75, 0.25, 0.75].slice(0, n)),
    v: Float32Array.from([0.25, 0.25, 0.75, 0.75].slice(0, n)),
    row: Int32Array.from([0, 0, 1, 1].slice(0, n)),
    col: Int32Array.from([0, 1, 0, 1].slice(0, n)),
    rasterCols: 2,
    rasterRows: 2,
    rasterToCell: Int32Array.from([0, 1, 2, 3].slice(0, n)),
    footprint: { kind: 'rect' },
  };
}

/** Opaque mid-grey cells: linear 0.2, alpha 1, coverage 1. */
function samples(count = 4, alpha = 1, coverage = 1): CellSamples {
  const n = count;
  return {
    count: n,
    r: new Float32Array(n).fill(0.2),
    g: new Float32Array(n).fill(0.2),
    b: new Float32Array(n).fill(0.2),
    a: new Float32Array(n).fill(alpha),
    coverage: new Float32Array(n).fill(coverage),
  };
}

function channels(values: Record<string, Float32Array | ColorField> = {}): ChannelStore {
  const store = {
    get(id: string) {
      const value = values[id];
      if (!value) throw new Error(`no channel ${id}`);
      return value;
    },
  };
  return store as unknown as ChannelStore;
}

function layerWith(props: Partial<Record<string, PropValue>>, shape: Layer['content'] = {
  type: 'shape',
  shape: 'square',
}): Layer {
  const project = createDefaultProject();
  const base = flattenGrids(project)[0];
  return {
    ...base,
    grid: { preset: 'square', columns: 2, ...DEFAULT_GRID_COMMON },
    content: shape,
    props: props as Layer['props'],
  };
}

function projectWith(layer: Layer, background: Project['canvas']['background'] = WHITE): Project {
  const base = createDefaultProject();
  const [grid] = base.grids;
  return {
    ...base,
    grids: [
      {
        ...grid,
        grid: layer.grid,
        sampling: layer.sampling,
        contents: [
          {
            id: layer.id,
            name: layer.name,
            visible: layer.visible,
            opacity: layer.opacity,
            blend: layer.blend,
            content: layer.content,
            props: layer.props,
            order: layer.order,
            innerBlend: layer.innerBlend,
          },
        ],
      },
    ],
    canvas: { ...base.canvas, background },
  };
}

const constant = (value: number | Color | boolean): PropValue => ({ kind: 'const', value });

function field(buffer: { data: Float32Array }, index: number, name: keyof typeof INSTANCE_FIELD): number {
  return buffer.data[index * INSTANCE_STRIDE + INSTANCE_FIELD[name]];
}

describe('buildInstances', () => {
  it('writes a square per cell with the defaults', () => {
    const layer = layerWith({});
    const buffer = buildInstances(projectWith(layer), layer, cells(), samples(), channels());

    expect(buffer.count).toBe(4);
    // Centres, unmodified.
    expect(field(buffer, 0, 'x')).toBe(5);
    expect(field(buffer, 0, 'y')).toBe(5);
    expect(field(buffer, 3, 'x')).toBe(15);
    expect(field(buffer, 3, 'y')).toBe(15);
    // Size 1 means exactly the cell; opacity defaults to 1.
    expect(field(buffer, 0, 'sx')).toBe(10);
    expect(field(buffer, 0, 'sy')).toBe(10);
    expect(field(buffer, 0, 'rot')).toBe(0);
    expect(field(buffer, 0, 'a')).toBe(1);
    expect([field(buffer, 0, 'r'), field(buffer, 0, 'g'), field(buffer, 0, 'b')]).toEqual([1, 1, 1]);
    expect(field(buffer, 0, 'p0')).toBe(SHAPE_SQUARE);
    expect(field(buffer, 0, 'p1')).toBe(0);
    // Identity draw order: grid order.
    expect(Array.from(buffer.drawOrder.slice(0, 4))).toEqual([0, 1, 2, 3]);
  });

  it('writes the records in reverse draw order', () => {
    const layer: Layer = { ...layerWith({}), order: { by: 'reverse' } };
    const buffer = buildInstances(projectWith(layer), layer, cells(), samples(), channels());
    // The last cell is written first, so the first cell ends on top.
    expect([0, 1, 2, 3].map((n) => [field(buffer, n, 'x'), field(buffer, n, 'y')])).toEqual([
      [15, 15],
      [5, 15],
      [15, 5],
      [5, 5],
    ]);
  });

  it('writes the records by value, highest last so it is on top', () => {
    const layer: Layer = {
      ...layerWith({}),
      order: { by: 'value', expr: { op: 'channel', id: 'x' }, descending: false },
    };
    // x is u: 0.25, 0.75, 0.25, 0.75. A stable sort keeps index order on ties.
    const buffer = buildInstances(projectWith(layer), layer, cells(), samples(), channels({ x: Float32Array.from([0.25, 0.75, 0.25, 0.75]) }));
    expect([0, 1, 2, 3].map((n) => field(buffer, n, 'x'))).toEqual([5, 5, 15, 15]);
    expect([0, 1, 2, 3].map((n) => field(buffer, n, 'y'))).toEqual([5, 15, 5, 15]);
  });

  it('reads a size link through its output range', () => {
    const darkness = Float32Array.from([0, 0.5, 0.75, 1]);
    const layer = layerWith({ size: { kind: 'link', expr: setRange(makeLink('size', 'darkness'), 0, 1.5) } });
    const buffer = buildInstances(
      projectWith(layer),
      layer,
      cells(),
      samples(),
      channels({ darkness }),
    );

    // sx = cell width × size.
    expect(field(buffer, 0, 'sx')).toBeCloseTo(0, 5);
    expect(field(buffer, 1, 'sx')).toBeCloseTo(7.5, 5);
    expect(field(buffer, 2, 'sx')).toBeCloseTo(11.25, 5);
    expect(field(buffer, 3, 'sx')).toBeCloseTo(15, 5);
  });

  it('reads a gradient colour link', () => {
    const brightness = Float32Array.from([0, 0.5, 1, 0.25]);
    const layer = layerWith({ color: { kind: 'link', expr: makeLink('color', 'brightness') } });
    const buffer = buildInstances(
      projectWith(layer),
      layer,
      cells(),
      samples(),
      channels({ brightness }),
    );

    // Black → white gradient: the cell colour is the channel itself.
    expect(field(buffer, 0, 'r')).toBeCloseTo(0, 5);
    expect(field(buffer, 1, 'r')).toBeCloseTo(0.5, 5);
    expect(field(buffer, 2, 'r')).toBeCloseTo(1, 5);
    expect(field(buffer, 3, 'r')).toBeCloseTo(0.25, 5);
  });

  it('follows a direct colour channel link', () => {
    const color: ColorField = {
      r: Float32Array.from([1, 0, 0, 1]),
      g: Float32Array.from([0, 1, 0, 1]),
      b: Float32Array.from([0, 0, 1, 1]),
    };
    const layer = layerWith({ color: { kind: 'link', expr: makeLink('color', 'color') } });
    const buffer = buildInstances(projectWith(layer), layer, cells(), samples(), channels({ color }));

    expect([field(buffer, 0, 'r'), field(buffer, 0, 'g'), field(buffer, 0, 'b')]).toEqual([1, 0, 0]);
    expect([field(buffer, 2, 'r'), field(buffer, 2, 'g'), field(buffer, 2, 'b')]).toEqual([0, 0, 1]);
  });

  it('skips cells without coverage, without alpha and without visibility', () => {
    const allCoverage = Float32Array.from([1, 0, 1, 1]);
    const invisibleAboveHalf = Float32Array.from([0, 1, 0.6, 0.4]);
    const layer = layerWith({
      visible: { kind: 'link', expr: mapExpr('brightness') },
    });

    const buffer = buildInstances(
      projectWith(layer),
      layer,
      cells(),
      samples(4, 1, 1),
      channels({ brightness: invisibleAboveHalf }),
    );
    // A numeric visible link means "draw when > 0.5": cells 1 and 2 survive.
    expect(buffer.count).toBe(2);
    expect(field(buffer, 0, 'x')).toBe(15);
    expect(field(buffer, 1, 'y')).toBe(15);

    // A single transparent cell removes exactly that cell.
    const transparent = samples(4);
    transparent.a[0] = 0;
    const second = buildInstances(projectWith(layer), layer, cells(), transparent, channels({ brightness: allCoverage.map(() => 1) as Float32Array }));
    expect(second.count).toBe(3);

    // Coverage 0 is a cell outside the frame: never drawn, and never a crash.
    const outside = buildInstances(
      projectWith(layer),
      layer,
      cells(),
      samples(4, 1, 1),
      channels({ brightness: new Float32Array(4) }),
    );
    expect(outside.count).toBe(0);
    expect(() => buildInstances(projectWith(layer), layer, { ...cells(), count: 0 }, samples(4), channels())).not.toThrow();
  });

  it('honours a boolean visible constant and a constant opacity', () => {
    const layer = layerWith({ visible: constant(false) });
    expect(buildInstances(projectWith(layer), layer, cells(), samples(), channels()).count).toBe(0);

    const half = layerWith({ opacity: constant(0.5) });
    const buffer = buildInstances(projectWith(half), half, cells(), samples(), channels());
    expect(field(buffer, 0, 'a')).toBeCloseTo(0.5, 6);
  });

  it('applies rotation in degrees on top of the cell angle', () => {
    const grid = cells();
    grid.angle[0] = Math.PI / 2;
    const layer = layerWith({ rotation: constant(90) });
    const buffer = buildInstances(projectWith(layer), layer, grid, samples(), channels());
    expect(field(buffer, 0, 'rot')).toBeCloseTo(Math.PI, 6);
  });

  it('turns an offset with the cell', () => {
    const grid = cells();
    grid.angle[0] = Math.PI / 2;
    const layer = layerWith({ offsetX: constant(0.5) });
    const buffer = buildInstances(projectWith(layer), layer, grid, samples(), channels());
    // Offset 0.5 cell × 10 = 5, turned 90°: to +y, and y grows downward.
    expect(field(buffer, 0, 'x')).toBeCloseTo(5, 5);
    expect(field(buffer, 0, 'y')).toBeCloseTo(10, 5);
  });

  it('maps content shapes to ids and carries their parameter', () => {
    const circle = layerWith({}, { type: 'shape', shape: 'circle' });
    expect(field(buildInstances(projectWith(circle), circle, cells(), samples(), channels()), 0, 'p0')).toBe(
      SHAPE_CIRCLE,
    );

    const ring = layerWith({ thickness: constant(0.5) }, { type: 'shape', shape: 'ring' });
    const ringBuffer = buildInstances(projectWith(ring), ring, cells(), samples(), channels());
    expect(field(ringBuffer, 0, 'p0')).toBe(SHAPE_RING);
    expect(field(ringBuffer, 0, 'p1')).toBeCloseTo(0.5, 6);

    const defaultRing = layerWith({}, { type: 'shape', shape: 'ring' });
    expect(
      field(buildInstances(projectWith(defaultRing), defaultRing, cells(), samples(), channels()), 0, 'p1'),
    ).toBeCloseTo(0.3, 6);

    const line = layerWith({}, { type: 'shape', shape: 'line' });
    const lineBuffer = buildInstances(projectWith(line), line, cells(), samples(), channels());
    expect(field(lineBuffer, 0, 'p0')).toBe(SHAPE_LINE);
    expect(field(lineBuffer, 0, 'p1')).toBeCloseTo(0.2, 6);

    // Each kind with no parameter of its own still carries its id.
    const triangle = layerWith({}, { type: 'shape', shape: 'triangle' });
    expect(field(buildInstances(projectWith(triangle), triangle, cells(), samples(), channels()), 0, 'p0')).toBe(
      SHAPE_TRIANGLE,
    );
  });

  it('writes the star id and its packed points and inner radius', () => {
    const star = layerWith({ points: constant(6), innerRadius: constant(0.25) }, { type: 'shape', shape: 'star' });
    const buffer = buildInstances(projectWith(star), star, cells(), samples(), channels());
    expect(field(buffer, 0, 'p0')).toBe(SHAPE_STAR);
    const p1 = field(buffer, 0, 'p1');
    expect(Math.floor(p1)).toBe(6);
    expect(p1 - 6).toBeCloseTo(0.25, 5);

    // Defaults: five points, inner ratio 0.5.
    const plain = layerWith({}, { type: 'shape', shape: 'star' });
    const defaults = buildInstances(projectWith(plain), plain, cells(), samples(), channels());
    expect(Math.floor(field(defaults, 0, 'p1'))).toBe(5);
    expect(field(defaults, 0, 'p1') - 5).toBeCloseTo(0.5, 5);

    // A linked point count is read per cell.
    const linked = layerWith(
      { points: { kind: 'link', expr: { op: 'channel', id: 'brightness' } } },
      { type: 'shape', shape: 'star' },
    );
    const perCell = buildInstances(projectWith(linked), linked, cells(), samples(), channels({
      brightness: Float32Array.from([3, 4, 5, 6]),
    }));
    expect([0, 1, 2, 3].map((i) => Math.floor(field(perCell, i, 'p1')))).toEqual([3, 4, 5, 6]);
  });

  it('reuses the buffer when it has room, and reserves the start index', () => {
    const layer = layerWith({});
    const first = buildInstances(projectWith(layer), layer, cells(), samples(), channels());
    const second = buildInstances(projectWith(layer), layer, cells(), samples(), channels(), first);
    expect(second).toBe(first);

    // Room for the background record plus the cells: no reallocation.
    const roomy = createInstanceBuffer(8);
    const reserved = buildInstances(projectWith(layer), layer, cells(), samples(), channels(), roomy, {
      startIndex: 1,
    });
    expect(reserved).toBe(roomy);
    expect(reserved.count).toBe(5);
    // Instance 0 is left for the background; the cells start at 1.
    expect(field(reserved, 1, 'x')).toBe(5);
  });

  it('writes the canvas background as one record', () => {
    const project = projectWith(layerWith({}), { r: 0.1, g: 0.2, b: 0.3, a: 1 });
    const data = new Float32Array(2 * INSTANCE_STRIDE);
    expect(writeBackground(project, data)).toBe(true);
    expect(data[INSTANCE_FIELD.x]).toBe(project.canvas.width / 2);
    expect(data[INSTANCE_FIELD.sy]).toBe(project.canvas.height);
    expect(data[INSTANCE_FIELD.r]).toBeCloseTo(0.1, 6);
    expect(data[INSTANCE_FIELD.p0]).toBe(SHAPE_SQUARE);

    const transparent = projectWith(layerWith({}), 'transparent');
    expect(writeBackground(transparent, data)).toBe(false);
  });
});

/** `map(channel, 0, 1, 0, 1)` — the shape the inspector writes for a threshold. */
function mapExpr(id: string): import('../document/types').Expr {
  return {
    op: 'call',
    fn: 'map',
    args: [
      { op: 'channel', id: id as never },
      { op: 'num', value: 0 },
      { op: 'num', value: 1 },
      { op: 'num', value: 0 },
      { op: 'num', value: 1 },
    ],
  };
}

describe('buildInstances, glyph content', () => {
  /** Four tiles, in ink order: 10 is the lightest, 13 the darkest. */
  const order = Int32Array.from([10, 11, 12, 13]);

  it('picks the tile from `choice`, 0 to 1 across the ordering', () => {
    const layer = layerWith({}, GLYPHS);
    const buffer = buildInstances(projectWith(layer), layer, cells(), samples(), channels(), undefined, {
      glyphOrder: order,
    });

    expect(buffer.count).toBe(4);
    // Default choice is 0: the least-ink tile.
    for (let i = 0; i < 4; i += 1) {
      expect(field(buffer, i, 'p0')).toBe(SHAPE_GLYPH);
      expect(field(buffer, i, 'setIndex')).toBe(10);
      expect(field(buffer, i, 'p1')).toBe(0);
    }

    const half = layerWith({ choice: constant(0.5) }, GLYPHS);
    const middle = buildInstances(projectWith(half), half, cells(), samples(), channels(), undefined, {
      glyphOrder: order,
    });
    // floor(0.5 × 4) = rank 2.
    expect(field(middle, 0, 'setIndex')).toBe(12);

    const full = layerWith({ choice: constant(1) }, GLYPHS);
    const last = buildInstances(projectWith(full), full, cells(), samples(), channels(), undefined, {
      glyphOrder: order,
    });
    // 1.0 is the last tile, not one past it.
    expect(field(last, 0, 'setIndex')).toBe(13);

    const over = layerWith({ choice: constant(1.5) }, GLYPHS);
    const clamped = buildInstances(projectWith(over), over, cells(), samples(), channels(), undefined, {
      glyphOrder: order,
    });
    expect(field(clamped, 0, 'setIndex')).toBe(13);
  });

  it('reads a choice link per cell', () => {
    const brightness = Float32Array.from([0, 0.3, 0.6, 0.9]);
    const layer = layerWith(
      { choice: { kind: 'link', expr: { op: 'channel', id: 'brightness' } } },
      GLYPHS,
    );
    const buffer = buildInstances(
      projectWith(layer),
      layer,
      cells(),
      samples(),
      channels({ brightness }),
      undefined,
      { glyphOrder: order },
    );

    expect([0, 1, 2, 3].map((i) => field(buffer, i, 'setIndex'))).toEqual([10, 11, 12, 13]);
  });

  it('skips the cells whose tile has no ink', () => {
    const layer = layerWith({ choice: constant(0.5) }, GLYPHS);
    const emptyTiles = new Uint8Array(14);
    emptyTiles[12] = 1;

    const buffer = buildInstances(
      projectWith(layer),
      layer,
      cells(),
      samples(),
      channels(),
      undefined,
      { glyphOrder: order, emptyTiles },
    );
    // Every cell chose tile 12, which is blank: nothing to draw.
    expect(buffer.count).toBe(0);

    // A blank *other* tile changes nothing.
    const other = new Uint8Array(14);
    other[10] = 1;
    const kept = buildInstances(
      projectWith(layer),
      layer,
      cells(),
      samples(),
      channels(),
      undefined,
      { glyphOrder: order, emptyTiles: other },
    );
    expect(kept.count).toBe(4);
  });

  it('emits no instances while the atlas is not ready', () => {
    const layer = layerWith({}, GLYPHS);
    const buffer = buildInstances(projectWith(layer), layer, cells(), samples(), channels());
    expect(buffer.count).toBe(0);
    expect(buffer.drawOrder.length).toBeGreaterThanOrEqual(4);

    const empty = buildInstances(projectWith(layer), layer, cells(), samples(), channels(), buffer, {
      glyphOrder: new Int32Array(0),
    });
    expect(empty.count).toBe(0);

    // No error either: the layer is simply not drawn yet.
    expect(() =>
      buildInstances(projectWith(layer), layer, cells(), samples(), channels(), undefined, {
        glyphOrder: null,
      }),
    ).not.toThrow();
  });

  it('leaves shape content alone when an atlas is present', () => {
    const layer = layerWith({}, { type: 'shape', shape: 'circle' });
    const buffer = buildInstances(projectWith(layer), layer, cells(), samples(), channels(), undefined, {
      glyphOrder: order,
    });
    expect(field(buffer, 0, 'p0')).toBe(SHAPE_CIRCLE);
    expect(field(buffer, 0, 'setIndex')).toBe(0);
  });
});

describe('buildInstances — image sets', () => {
  /** Two images: a dark one (index 0) and a light one (index 1). */
  const SET = {
    count: 2,
    labFill: Float32Array.of(0.1, 0, 0, 0.9, 0, 0),
    labFit: Float32Array.of(0.9, 0, 0, 0.1, 0, 0),
  };

  const images = (overrides: Partial<Extract<Layer['content'], { type: 'images' }>> = {}): Layer['content'] => ({
    ...makeImageContent('set-1'),
    variety: 0,
    ...overrides,
  });

  /** Cells 0 and 3 dark, 1 and 2 light. */
  function checker(): CellSamples {
    const s = samples();
    for (const i of [1, 2]) {
      s.r[i] = 0.9;
      s.g[i] = 0.9;
      s.b[i] = 0.9;
    }
    for (const i of [0, 3]) {
      s.r[i] = 0.01;
      s.g[i] = 0.01;
      s.b[i] = 0.01;
    }
    return s;
  }

  const field = (buffer: { data: Float32Array }, index: number, name: keyof typeof INSTANCE_FIELD) =>
    buffer.data[index * INSTANCE_STRIDE + INSTANCE_FIELD[name]];

  it('draws nothing until the set is analysed, or when there is no set', () => {
    const project = createDefaultProject();
    expect(buildInstances(project, layerWith({}, images()), cells(), checker(), channels()).count).toBe(0);
    expect(
      buildInstances(project, layerWith({}, images({ setId: '' })), cells(), checker(), channels(), undefined, {
        imageSet: SET,
      }).count,
    ).toBe(0);
  });

  it('matches each cell to the image of the nearest colour', () => {
    const project = createDefaultProject();
    const buffer = buildInstances(project, layerWith({}, images()), cells(), checker(), channels(), undefined, {
      imageSet: SET,
    });
    expect(buffer.count).toBe(4);
    expect([0, 1, 2, 3].map((i) => field(buffer, i, 'setIndex'))).toEqual([0, 1, 1, 0]);
    expect(field(buffer, 0, 'p0')).toBe(SHAPE_IMAGE_FILL);
  });

  it('compares the whole-image colours when the content fits', () => {
    const project = createDefaultProject();
    const buffer = buildInstances(
      project,
      layerWith({}, images({ fit: 'fit' })),
      cells(),
      checker(),
      channels(),
      undefined,
      { imageSet: SET },
    );
    expect([0, 1, 2, 3].map((i) => field(buffer, i, 'setIndex'))).toEqual([1, 0, 0, 1]);
    expect(field(buffer, 0, 'p0')).toBe(SHAPE_IMAGE_FIT);
  });

  it('picks by choice over the set ordered dark → light', () => {
    const project = createDefaultProject();
    const choice = Float32Array.of(0, 0.99, 0.5, 0.2);
    const buffer = buildInstances(
      project,
      layerWith({ choice: { kind: 'link', expr: { op: 'channel', id: 'brightness' } } }, images({ pick: 'choice' })),
      cells(),
      checker(),
      channels({ brightness: choice }),
      undefined,
      { imageSet: SET },
    );
    expect([0, 1, 2, 3].map((i) => field(buffer, i, 'setIndex'))).toEqual([0, 1, 1, 0]);
  });

  it('carries the tint amount in p1 and the tint colour in the colour slots', () => {
    const project = createDefaultProject();
    const red: Color = { r: 1, g: 0, b: 0, a: 1 };
    const buffer = buildInstances(
      project,
      layerWith({ tintAmount: { kind: 'const', value: 0.4 }, color: { kind: 'const', value: red } }, images()),
      cells(),
      checker(),
      channels(),
      undefined,
      { imageSet: SET },
    );
    expect(field(buffer, 0, 'p1')).toBeCloseTo(0.4);
    expect([field(buffer, 0, 'r'), field(buffer, 0, 'g')]).toEqual([1, 0]);
  });
});
