/**
 * SVG writer: the instance buffer on the CPU, no WebGL (rework-plan.md §8 "Export").
 *
 * One element per instance, in buffer order (the draw order the renderer uses).
 * The geometry follows the signed-distance functions of `shaders/shape.ts`:
 * the same box, radius, corner radius, ring band, cross arm, star and polygon
 * vertices, with the shader's rotation (radians, clockwise on screen, y down).
 *
 * Pure: it takes plain data and returns a string, so it runs in a node test. The
 * image data URLs and the custom font rule are read by the caller and passed in.
 *
 * Where the picture is only approximate:
 * - A stroke is centred on the outline; the shader draws it inside.
 * - A glyph is a `<text>` in the layer's font, sized from the atlas; it is centred
 *   on the em box, the atlas centres each glyph on its ink box.
 * - An image tint is not written (a comment says so).
 * - `overlay` and `difference` inner blends draw as `normal`, as the renderer does.
 */

import type { BlendMode } from '../core/document/types';
import {
  clampInstanceCount,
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
  SHAPE_STAR,
  SHAPE_TRIANGLE,
  type InstanceBuffer,
} from '../core/instances/types';

/** An image of the set, ready to embed. `aspect` is width / height. */
export interface SvgImage {
  href: string;
  aspect: number;
}

/** What the writer reads of the glyph atlas. */
export interface SvgGlyphAtlas {
  glyphs: readonly { char: string }[];
  fontSizePx: number;
  tilePx: number;
  range: number;
}

export interface SvgLayerOptions {
  id: string;
  name?: string;
  instances: InstanceBuffer;
  opacity: number;
  blend: BlendMode;
  innerBlend: BlendMode;
  glyphAtlas?: SvgGlyphAtlas | null;
  fontFamily?: string;
  fontFaceCss?: string;
  images?: ReadonlyMap<number, SvgImage>;
}

export interface SvgOptions {
  /** Document size, output units. */
  width: number;
  height: number;
  /** 0 or 1: how many leading records are the canvas background. */
  backgroundCount: number;
  /** Separate background buffer (used when `layers` is provided). */
  background?: InstanceBuffer;
  /** Multi-layer export: one `<g>` per visible layer, bottom to top. */
  layers?: readonly SvgLayerOptions[];
  /** Single-layer convenience fields (legacy callers / unit tests). */
  instances?: InstanceBuffer;
  innerBlend?: BlendMode;
  glyphAtlas?: SvgGlyphAtlas | null;
  /** CSS family name of the glyph font. */
  fontFamily?: string;
  /** An `@font-face` rule that embeds a custom font. */
  fontFaceCss?: string;
  /** Embedded images by index in the set. */
  images?: ReadonlyMap<number, SvgImage>;
}

const GENERIC_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  'math',
  'emoji',
  'fangsong',
]);

/** A number with at most three decimals and no `-0`. */
function n(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function hex(r: number, g: number, b: number): string {
  const part = (v: number): string =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** True for a character XML 1.0 can hold. */
function isXmlChar(char: string): boolean {
  for (const c of char) {
    const code = c.codePointAt(0) ?? 0;
    const ok = code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || code >= 0x10000;
    if (!ok) return false;
  }
  return true;
}

/** The value of a `font-family` attribute: generic names bare, others quoted. */
export function svgFontFamily(family: string | undefined): string {
  const name = (family ?? '').trim().replace(/["\\']/g, '');
  if (name === '') return 'monospace';
  return GENERIC_FAMILIES.has(name.toLowerCase()) ? name : `'${name}', monospace`;
}

const INNER_BLEND_CSS: Partial<Record<BlendMode, string>> = {
  multiply: 'multiply',
  screen: 'screen',
  add: 'plus-lighter',
};

const LAYER_BLEND_CSS: Partial<Record<BlendMode, string>> = {
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  add: 'plus-lighter',
  difference: 'difference',
};

function points(list: readonly (readonly [number, number])[]): string {
  return list.map(([x, y]) => `${n(x)},${n(y)}`).join(' ');
}

function circlePath(r: number): string {
  return `M${n(r)} 0A${n(r)} ${n(r)} 0 1 0 ${n(-r)} 0A${n(r)} ${n(r)} 0 1 0 ${n(r)} 0Z`;
}

/** Vertices of a star (inner ratio < 1) or a polygon, with a vertex at angle 0. */
function radialPoints(count: number, outer: number, inner: number | null): [number, number][] {
  const sector = (Math.PI * 2) / count;
  const out: [number, number][] = [];
  for (let k = 0; k < count; k++) {
    out.push([outer * Math.cos(k * sector), outer * Math.sin(k * sector)]);
    if (inner !== null) {
      const a = (k + 0.5) * sector;
      out.push([inner * Math.cos(a), inner * Math.sin(a)]);
    }
  }
  return out;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** The set indexes the image instances use, ascending, so the caller embeds only those. */
export function usedImageIndexes(instances: InstanceBuffer): number[] {
  const used = new Set<number>();
  const count = clampInstanceCount(instances);
  for (let i = 0; i < count; i++) {
    const shape = Math.round(instances.data[i * INSTANCE_STRIDE + F.p0]);
    if (shape === SHAPE_IMAGE_FILL || shape === SHAPE_IMAGE_FIT) {
      used.add(Math.round(instances.data[i * INSTANCE_STRIDE + F.setIndex]));
    }
  }
  return [...used].sort((a, b) => a - b);
}

function renderLayerElements(
  layer: SvgLayerOptions,
  startIndex: number,
  imagePrefix: string,
  defs: string[],
): { body: string[]; tintSkipped: boolean } {
  const { instances, glyphAtlas = null, images } = layer;
  const count = clampInstanceCount(instances);
  const data = instances.data;
  const body: string[] = [];
  const usedImages = new Set<number>();
  let tintSkipped = false;

  for (let i = startIndex; i < count; i++) {
    const o = i * INSTANCE_STRIDE;
    const x = data[o + F.x];
    const y = data[o + F.y];
    const sx = Math.abs(data[o + F.sx]);
    const sy = Math.abs(data[o + F.sy]);
    const rot = data[o + F.rot];
    const alpha = data[o + F.a];
    const shape = Math.round(data[o + F.p0]);
    const param = data[o + F.p1];
    if (![x, y, sx, sy, rot, alpha].every(Number.isFinite) || sx <= 0 || sy <= 0 || alpha <= 0) continue;

    const hx = sx / 2;
    const hy = sy / 2;
    const r = Math.min(hx, hy);
    const degrees = (rot * 180) / Math.PI;
    const transform = `translate(${n(x)} ${n(y)})${rot !== 0 ? ` rotate(${n(degrees)})` : ''}`;
    const opacity = alpha < 1 ? n(alpha) : '';

    const strokeW = data[o + F.strokeW];
    const fill = `fill="${hex(data[o + F.r], data[o + F.g], data[o + F.b])}"${opacity ? ` fill-opacity="${opacity}"` : ''}`;
    const stroke =
      strokeW > 0
        ? ` stroke="${hex(data[o + F.sr], data[o + F.sg], data[o + F.sb])}" stroke-width="${n(strokeW)}"${opacity ? ` stroke-opacity="${opacity}"` : ''}`
        : '';
    const paint = fill + stroke;

    switch (shape) {
      case SHAPE_GLYPH: {
        const tile = glyphAtlas?.glyphs[Math.round(data[o + F.setIndex])];
        if (!glyphAtlas || !tile || tile.char.trim() === '' || !isXmlChar(tile.char)) break;
        const ink = Math.max(glyphAtlas.tilePx - 2 * glyphAtlas.range, 1);
        const size = (glyphAtlas.fontSizePx * Math.max(sx, sy)) / ink;
        body.push(`<text transform="${transform}" font-size="${n(size)}" ${paint}>${escapeXml(tile.char)}</text>`);
        break;
      }
      case SHAPE_IMAGE_FILL:
      case SHAPE_IMAGE_FIT: {
        const index = Math.round(data[o + F.setIndex]);
        const image = images?.get(index);
        if (!image) break;
        usedImages.add(index);
        if (param > 0) tintSkipped = true;
        const a = image.aspect > 0 ? image.aspect : 1;
        const mode = shape === SHAPE_IMAGE_FILL ? 'slice' : 'meet';
        body.push(
          `<g transform="${transform}"${opacity ? ` opacity="${opacity}"` : ''}>` +
            `<svg x="${n(-hx)}" y="${n(-hy)}" width="${n(sx)}" height="${n(sy)}" viewBox="${n(-a / 2)} -0.5 ${n(a)} 1" preserveAspectRatio="xMidYMid ${mode}">` +
            `<use xlink:href="#${imagePrefix}${index}"/></svg></g>`,
        );
        break;
      }
      case SHAPE_CIRCLE:
        body.push(`<circle transform="${transform}" r="${n(r)}" ${paint}/>`);
        break;
      case SHAPE_ELLIPSE:
        body.push(`<ellipse transform="${transform}" rx="${n(hx)}" ry="${n(hy)}" ${paint}/>`);
        break;
      case SHAPE_RING: {
        const band = r * clamp(param, 0, 1);
        const inner = r - band;
        const d = inner > 0.0005 ? `${circlePath(r)}${circlePath(inner)}` : circlePath(r);
        body.push(`<path transform="${transform}" d="${d}" fill-rule="evenodd" ${paint}/>`);
        break;
      }
      case SHAPE_LINE: {
        const h = Math.max(sy * clamp(param, 0, 1), 0.00001);
        body.push(`<rect transform="${transform}" x="${n(-hx)}" y="${n(-h / 2)}" width="${n(sx)}" height="${n(h)}" ${paint}/>`);
        break;
      }
      case SHAPE_ROUNDED_SQUARE: {
        const radius = clamp(param, 0, 1) * r;
        body.push(
          `<rect transform="${transform}" x="${n(-hx)}" y="${n(-hy)}" width="${n(sx)}" height="${n(sy)}"${radius > 0 ? ` rx="${n(radius)}"` : ''} ${paint}/>`,
        );
        break;
      }
      case SHAPE_CROSS: {
        const a = Math.max(r * clamp(param, 0, 1), 0.00001);
        const pts = points([
          [-a, -hy], [a, -hy], [a, -a], [hx, -a], [hx, a], [a, a],
          [a, hy], [-a, hy], [-a, a], [-hx, a], [-hx, -a], [-a, -a],
        ]);
        body.push(`<polygon transform="${transform}" points="${pts}" ${paint}/>`);
        break;
      }
      case SHAPE_TRIANGLE:
        body.push(`<polygon transform="${transform}" points="${points([[0, -hy], [hx, hy], [-hx, hy]])}" ${paint}/>`);
        break;
      case SHAPE_DIAMOND:
        body.push(`<polygon transform="${transform}" points="${points([[0, -hy], [hx, 0], [0, hy], [-hx, 0]])}" ${paint}/>`);
        break;
      case SHAPE_STAR: {
        const points_ = clamp(Math.floor(param), 3, 12);
        const ratio = clamp(param - Math.floor(param), 0.05, 0.95);
        body.push(`<polygon transform="${transform}" points="${points(radialPoints(points_, r, r * ratio))}" ${paint}/>`);
        break;
      }
      case SHAPE_POLYGON: {
        const sides = clamp(Math.floor(param + 0.5), 3, 12);
        body.push(`<polygon transform="${transform}" points="${points(radialPoints(sides, r, null))}" ${paint}/>`);
        break;
      }
      default: {
        const crisp = rot === 0 && strokeW <= 0 ? ' shape-rendering="crispEdges"' : '';
        body.push(`<rect transform="${transform}" x="${n(-hx)}" y="${n(-hy)}" width="${n(sx)}" height="${n(sy)}"${crisp} ${paint}/>`);
      }
    }
  }

  for (const index of [...usedImages].sort((p, q) => p - q)) {
    const image = images?.get(index);
    if (!image) continue;
    const a = image.aspect > 0 ? image.aspect : 1;
    defs.push(`<image id="${imagePrefix}${index}" x="${n(-a / 2)}" y="-0.5" width="${n(a)}" height="1" preserveAspectRatio="none" xlink:href="${escapeXml(image.href)}"/>`);
  }

  return { body, tintSkipped };
}

/** Writes the document as one SVG string. Deterministic for the same input. */
export function writeSvg(options: SvgOptions): string {
  const { width, height, backgroundCount } = options;
  const multi = options.layers !== undefined;
  const layerList: readonly SvgLayerOptions[] = multi
    ? options.layers!
    : [
        {
          id: 'cells',
          instances: options.instances ?? { count: 0, data: new Float32Array(0), drawOrder: new Uint32Array(0) },
          opacity: 1,
          blend: 'normal',
          innerBlend: options.innerBlend ?? 'normal',
          glyphAtlas: options.glyphAtlas,
          fontFamily: options.fontFamily,
          fontFaceCss: options.fontFaceCss,
          images: options.images,
        },
      ];

  const cssSet = new Set<string>();
  const css: string[] = [];
  const imageDefs: string[] = [];
  const groups: string[] = [];
  let tintSkipped = false;

  for (let idx = 0; idx < layerList.length; idx += 1) {
    const layer = layerList[idx];
    const groupId = multi ? `layer-${idx}` : 'cells';
    const imagePrefix = multi ? `im${idx}_` : 'im';
    const startIndex = multi ? 0 : Math.min(backgroundCount >= 1 ? 1 : 0, clampInstanceCount(layer.instances));
    const rendered = renderLayerElements(layer, startIndex, imagePrefix, imageDefs);
    if (rendered.tintSkipped) tintSkipped = true;

    if (layer.fontFaceCss && !cssSet.has(layer.fontFaceCss)) {
      cssSet.add(layer.fontFaceCss);
      css.push(layer.fontFaceCss);
    }
    const inner = INNER_BLEND_CSS[layer.innerBlend];
    if (inner) css.push(`#${groupId}>*{mix-blend-mode:${inner}}`);

    const attrs: string[] = [`id="${groupId}"`];
    if (layer.opacity < 1) attrs.push(`opacity="${n(clamp(layer.opacity, 0, 1))}"`);
    const layerBlend = LAYER_BLEND_CSS[layer.blend];
    if (layerBlend) attrs.push(`style="mix-blend-mode:${layerBlend}"`);
    if (layer.glyphAtlas) {
      attrs.push(`font-family="${escapeXml(svgFontFamily(layer.fontFamily))}" text-anchor="middle" dominant-baseline="central"`);
    }
    groups.push(`<g ${attrs.join(' ')}>`, ...rendered.body, '</g>');
  }

  const defs: string[] = [];
  if (css.length > 0) defs.push(`<style>${css.join('\n')}</style>`);
  defs.push(...imageDefs);

  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${n(width)}" height="${n(height)}" viewBox="0 0 ${n(width)} ${n(height)}" style="isolation:isolate">`,
  ];
  if (defs.length > 0) out.push(`<defs>${defs.join('\n')}</defs>`);
  if (tintSkipped) out.push('<!-- tint not exported -->');

  const bgSource = multi ? options.background : options.instances;
  const hasBg = backgroundCount >= 1 && bgSource && clampInstanceCount(bgSource) >= 1;
  if (hasBg) {
    const bgData = bgSource.data;
    const alpha = bgData[F.a];
    out.push(
      `<rect width="${n(width)}" height="${n(height)}" fill="${hex(bgData[F.r], bgData[F.g], bgData[F.b])}"${alpha < 1 ? ` fill-opacity="${n(alpha)}"` : ''}/>`,
    );
  }

  out.push(...groups, '</svg>', '');
  return out.join('\n');
}
