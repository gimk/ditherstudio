import { describe, expect, it } from 'vitest';

import {
  INSTANCE_FIELD as F,
  INSTANCE_STRIDE,
  SHAPE_CIRCLE,
  SHAPE_CROSS,
  SHAPE_DIAMOND,
  SHAPE_ELLIPSE,
  SHAPE_GLYPH,
  SHAPE_IMAGE_FILL,
  SHAPE_IMAGE_FIT,
  SHAPE_LINE,
  SHAPE_POLYGON,
  SHAPE_RING,
  SHAPE_ROUNDED_SQUARE,
  SHAPE_SQUARE,
  SHAPE_STAR,
  SHAPE_TRIANGLE,
  createInstanceBuffer,
  type InstanceBuffer,
} from '../core/instances/types';
import { svgFontFamily, writeSvg, type SvgOptions } from './exportSvg';

interface Cell {
  x?: number;
  y?: number;
  sx?: number;
  sy?: number;
  rot?: number;
  rgba?: [number, number, number, number];
  set?: number;
  stroke?: number;
  strokeRgb?: [number, number, number];
  shape?: number;
  param?: number;
}

/** An instance buffer with one record per cell. */
function fill(cells: Cell[]): InstanceBuffer {
  const out = createInstanceBuffer(cells.length);
  cells.forEach((c, i) => {
    const o = i * INSTANCE_STRIDE;
    const [r, g, b, a] = c.rgba ?? [1, 0, 0, 1];
    const d = out.data;
    d[o + F.x] = c.x ?? 10;
    d[o + F.y] = c.y ?? 20;
    d[o + F.sx] = c.sx ?? 8;
    d[o + F.sy] = c.sy ?? 6;
    d[o + F.rot] = c.rot ?? 0;
    d[o + F.r] = r;
    d[o + F.g] = g;
    d[o + F.b] = b;
    d[o + F.a] = a;
    d[o + F.setIndex] = c.set ?? 0;
    d[o + F.strokeW] = c.stroke ?? 0;
    d[o + F.sr] = c.strokeRgb?.[0] ?? 0;
    d[o + F.sg] = c.strokeRgb?.[1] ?? 0;
    d[o + F.sb] = c.strokeRgb?.[2] ?? 0;
    d[o + F.p0] = c.shape ?? SHAPE_SQUARE;
    d[o + F.p1] = c.param ?? 0;
  });
  out.count = cells.length;
  return out;
}

function svg(cells: Cell[], extra: Partial<SvgOptions> = {}): string {
  return writeSvg({
    width: 100,
    height: 50,
    instances: fill(cells),
    backgroundCount: 0,
    innerBlend: 'normal',
    ...extra,
  });
}

describe('writeSvg', () => {
  it('writes the canvas size, a viewBox and the cells group', () => {
    const out = svg([]);
    expect(out).toContain('width="100" height="50" viewBox="0 0 100 50"');
    expect(out).toContain('<g id="cells">');
    expect(out.endsWith('</svg>\n')).toBe(true);
  });

  it('writes the background record as a full-canvas rect and not as a cell', () => {
    const out = svg([{ rgba: [0, 0, 1, 0.5], sx: 100, sy: 50 }, { rgba: [1, 1, 1, 1] }], { backgroundCount: 1 });
    expect(out).toContain('<rect width="100" height="50" fill="#0000ff" fill-opacity="0.5"/>');
    expect(out.match(/<rect /g)).toHaveLength(2); // the background and one cell
  });

  it('writes a square with a transform, a fill and no opacity when opaque', () => {
    const out = svg([{ x: 10, y: 20, sx: 8, sy: 6 }]);
    expect(out).toContain('<rect transform="translate(10 20)" x="-4" y="-3" width="8" height="6" shape-rendering="crispEdges" fill="#ff0000"/>');
  });

  it('writes rotation in degrees, and opacity for alpha below one', () => {
    const out = svg([{ rot: Math.PI / 2, rgba: [0, 1, 0, 0.25] }]);
    expect(out).toContain('transform="translate(10 20) rotate(90)"');
    expect(out).toContain('fill="#00ff00" fill-opacity="0.25"');
    expect(out).not.toContain('crispEdges'); // a rotated square is not pixel-aligned
  });

  it('writes the right element for each shape', () => {
    const cases: [number, number, RegExp][] = [
      [SHAPE_CIRCLE, 0, /<circle [^>]*r="3"/],
      [SHAPE_ELLIPSE, 0, /<ellipse [^>]*rx="4" ry="3"/],
      [SHAPE_ROUNDED_SQUARE, 0.5, /<rect [^>]*width="8" height="6" rx="1.5"/],
      [SHAPE_LINE, 0.5, /<rect [^>]*y="-1.5" width="8" height="3"/],
      [SHAPE_RING, 0.5, /<path [^>]*d="M3 0A3 3 0 1 0 -3 0A3 3 0 1 0 3 0ZM1\.5 0[^"]*" fill-rule="evenodd"/],
      [SHAPE_CROSS, 0.5, /<polygon [^>]*points="-1\.5,-3 1\.5,-3 1\.5,-1\.5 4,-1\.5/],
      [SHAPE_TRIANGLE, 0, /<polygon [^>]*points="0,-3 4,3 -4,3"/],
      [SHAPE_DIAMOND, 0, /<polygon [^>]*points="0,-3 4,0 0,3 -4,0"/],
      [SHAPE_STAR, 5.5, /<polygon [^>]*points="3,0 /],
      [SHAPE_POLYGON, 4, /<polygon [^>]*points="3,0 0,3 -3,0 0,-3"/],
    ];
    for (const [shape, param, pattern] of cases) {
      expect(svg([{ shape, param }]), `shape ${shape}`).toMatch(pattern);
    }
  });

  it('draws a star with 2 × points vertices', () => {
    const out = svg([{ shape: SHAPE_STAR, param: 5.5 }]);
    const pts = /points="([^"]+)"/.exec(out)![1].split(' ');
    expect(pts).toHaveLength(10);
  });

  it('writes a stroke with its colour and width', () => {
    const out = svg([{ stroke: 1.5, strokeRgb: [0, 0, 1], shape: SHAPE_CIRCLE, rgba: [1, 1, 1, 0.5] }]);
    expect(out).toContain('stroke="#0000ff" stroke-width="1.5" stroke-opacity="0.5"');
  });

  it('skips cells that are empty or invisible', () => {
    const out = svg([{ rgba: [1, 0, 0, 0] }, { sx: 0 }, { x: Number.NaN }]);
    expect(out).not.toContain('<rect');
  });

  it('writes glyphs as text from the atlas, with the font on the group', () => {
    const atlas = { glyphs: [{ char: ' ' }, { char: '&' }], fontSizePx: 40, tilePx: 64, range: 8 };
    const out = svg([{ shape: SHAPE_GLYPH, set: 1, sx: 12, sy: 12 }, { shape: SHAPE_GLYPH, set: 0 }], {
      glyphAtlas: atlas,
      fontFamily: 'JuliaMono',
    });
    expect(out).toContain('font-family="\'JuliaMono\', monospace" text-anchor="middle" dominant-baseline="central"');
    // font size = 40 * 12 / (64 - 16) = 10
    expect(out).toContain('<text transform="translate(10 20)" font-size="10" fill="#ff0000">&amp;</text>');
    expect(out.match(/<text /g)).toHaveLength(1); // the blank glyph draws nothing
  });

  it('embeds each used image once and places it with a clipping box', () => {
    const images = new Map([[2, { href: 'data:image/png;base64,AAAA', aspect: 2 }]]);
    const out = svg(
      [
        { shape: SHAPE_IMAGE_FILL, set: 2 },
        { shape: SHAPE_IMAGE_FIT, set: 2, param: 0.4 },
        { shape: SHAPE_IMAGE_FIT, set: 9 },
      ],
      { images },
    );
    expect(out.match(/<image /g)).toHaveLength(1);
    expect(out).toContain('<image id="im2" x="-1" y="-0.5" width="2" height="1"');
    expect(out).toContain('preserveAspectRatio="xMidYMid slice"');
    expect(out).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(out.match(/<use /g)).toHaveLength(2); // image 9 is not in the set
    expect(out).toContain('<!-- tint not exported -->');
  });

  it('puts the inner blend on every cell, not on a group', () => {
    expect(svg([{}], { innerBlend: 'multiply' })).toContain('#cells>*{mix-blend-mode:multiply}');
    expect(svg([{}], { innerBlend: 'add' })).toContain('mix-blend-mode:plus-lighter');
    expect(svg([{}], { innerBlend: 'normal' })).not.toContain('mix-blend-mode');
    // The renderer draws overlay as normal, so the file does too.
    expect(svg([{}], { innerBlend: 'overlay' })).not.toContain('mix-blend-mode');
  });

  it('is deterministic', () => {
    const cells: Cell[] = [{ shape: SHAPE_STAR, param: 6.4, rot: 0.3 }, { shape: SHAPE_RING, param: 0.2 }];
    expect(svg(cells)).toBe(svg(cells));
  });
});

describe('svgFontFamily', () => {
  it('quotes named families and leaves generic ones bare', () => {
    expect(svgFontFamily('serif')).toBe('serif');
    expect(svgFontFamily('Space Mono')).toBe("'Space Mono', monospace");
    expect(svgFontFamily(undefined)).toBe('monospace');
    expect(svgFontFamily("a'b\"c")).toBe("'abc', monospace");
  });
});

describe('multi-layer writeSvg', () => {
  it('writes one <g> per layer with opacity and mix-blend-mode', () => {
    const mk = (x: number) => {
      const buf = createInstanceBuffer(1);
      buf.count = 1;
      buf.data[F.x] = x;
      buf.data[F.y] = 10;
      buf.data[F.sx] = 10;
      buf.data[F.sy] = 10;
      buf.data[F.r] = 1;
      buf.data[F.a] = 1;
      buf.data[F.p0] = SHAPE_CIRCLE;
      return buf;
    };

    const out = writeSvg({
      width: 100,
      height: 100,
      backgroundCount: 0,
      layers: [
        { id: 'a', instances: mk(10), opacity: 0.5, blend: 'multiply', innerBlend: 'normal' },
        { id: 'b', instances: mk(20), opacity: 1, blend: 'difference', innerBlend: 'screen' },
      ],
    });

    expect(out).toContain('<g id="layer-0" opacity="0.5" style="mix-blend-mode:multiply">');
    expect(out).toContain('<g id="layer-1" style="mix-blend-mode:difference">');
    expect(out).toContain('#layer-1>*{mix-blend-mode:screen}');
  });
});
