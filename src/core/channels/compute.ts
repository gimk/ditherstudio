/**
 * Channel computation (`rework-plan.md` §4.5).
 *
 * A channel is a `Float32Array` of 0–1 values, one per cell. One range everywhere
 * means a link never has to know where a value came from, and it means every
 * channel can share the same histogram and the same mapping UI.
 *
 * **Lazy and cached.** A document can reference fifteen channels and use three;
 * only the ones asked for are computed, and each is computed once. The instance
 * stage then reads them as plain arrays, with no per-cell function calls.
 *
 * **Raw channels only, so far.** `detail`, `edge`, `edgeAngle`, `noise` and the ink
 * set need work in the sampling or image stage that is not built yet; they throw a
 * named error rather than quietly returning zeros, so a half-linked document says
 * what it is missing.
 */

import type { ChannelId, Vec2 } from '../document/types';
import type { CellBuffer } from '../grid/types';
import { hash1 } from '../grid/hash';
import { linearToSrgbLut, linearRgbToOklab, makeOklab, makeOklch, oklabToOklch } from '../sampling/color';
import type { CellSamples } from '../sampling/sample';

/** An RGB field in sRGB-encoded 0–1: what a user sees, not linear light. */
export interface ColorField {
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
}

/** Either a numeric channel or the one colour channel. */
export type ChannelValue = Float32Array | ColorField;

export interface ChannelStoreOptions {
  canvasW: number;
  canvasH: number;
  /** Per-layer seed, so `random` differs between layers of the same grid. */
  seed: number;
  /** Centre for `distanceToCenter` / `angleToCenter`. Defaults to the canvas centre. */
  center?: Vec2;
}

/** Chroma is normalised against this: a strongly saturated colour reaches 1. */
const CHROMA_MAX = 0.37;

/** Below this, a cell counts as transparent and its colour channels are 0. */
const ALPHA_EPSILON = 1e-4;

/** How many bins every histogram has. */
export const HISTOGRAM_BINS = 256;

export class ChannelStore {
  private readonly cells: CellBuffer;
  private readonly samples: CellSamples;
  /**
   * The canvas size, in output units.
   *
   * Nothing here needs it — `x`/`y` are already normalized, so the canvas size
   * cancels out of every position channel. It is kept because a channel that reads
   * in output units (a `noise` scale, a pixel-radius `detail`) will, and passing it
   * once is cheaper than threading it through later.
   */
  readonly canvasW: number;
  readonly canvasH: number;
  private readonly seed: number;
  private readonly center: Vec2;

  /** Computed channels, keyed by id. */
  private readonly values = new Map<ChannelId, ChannelValue>();

  /** Histograms, keyed by id. Computed with the channel and cached with it. */
  private readonly histograms = new Map<ChannelId, Uint32Array>();

  /** Reused for the OKLab and OKLCH conversions, so the loop allocates nothing. */
  private readonly lab = makeOklab();
  private readonly lch = makeOklch();

  constructor(cells: CellBuffer, samples: CellSamples, opts: ChannelStoreOptions) {
    this.cells = cells;
    this.samples = samples;
    this.canvasW = Math.max(1, opts.canvasW);
    this.canvasH = Math.max(1, opts.canvasH);
    this.seed = opts.seed | 0;
    this.center = opts.center ?? { x: 0.5, y: 0.5 };
  }

  /**
   * The channel's values. Computed on first request, then cached.
   *
   * Numeric channels give a `Float32Array` of 0–1 values; `color` gives a
   * `ColorField` in sRGB-encoded 0–1, which is what a colour input expects.
   */
  get(id: ChannelId): ChannelValue {
    const cached = this.values.get(id);
    if (cached) return cached;
    const computed = this.compute(id);
    this.values.set(id, computed);
    return computed;
  }

  /**
   * A 256-bin histogram of the channel, for the link editor's distribution view.
   *
   * For `color` it is the histogram of `brightness`, because a histogram needs one
   * dimension and brightness is the one a colour mapping is read against.
   */
  histogram(id: ChannelId): Uint32Array {
    const cached = this.histograms.get(id);
    if (cached) return cached;

    const source = id === 'color' ? (this.get('brightness') as Float32Array) : (this.get(id) as Float32Array);
    const bins = new Uint32Array(HISTOGRAM_BINS);
    for (let i = 0; i < source.length; i += 1) {
      const v = source[i];
      // Out-of-range values land in the end bin rather than vanishing, so the
      // counts always add up to the cell count.
      let bin = v <= 0 ? 0 : v >= 1 ? HISTOGRAM_BINS - 1 : (v * (HISTOGRAM_BINS - 1) + 0.5) | 0;
      if (bin < 0) bin = 0;
      else if (bin >= HISTOGRAM_BINS) bin = HISTOGRAM_BINS - 1;
      bins[bin] += 1;
    }

    this.histograms.set(id, bins);
    return bins;
  }

  /** Drop everything computed. Called when the grid, sampling or seed changes. */
  invalidate(): void {
    this.values.clear();
    this.histograms.clear();
  }

  /**
   * Compute one channel.
   *
   * Each numeric channel gets its own straight-line loop rather than a shared
   * "call this function per cell" helper: an indirect call per cell costs about
   * ten times what the arithmetic does, and a 100k-cell channel has to fit inside a
   * knob-drag frame.
   */
  private compute(id: ChannelId): ChannelValue {
    const n = this.cells.count;
    const s = this.samples;
    const c = this.cells;

    switch (id) {
      case 'color':
        return this.computeColor();

      case 'alpha': {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) out[i] = s.a[i];
        return out;
      }

      case 'red':
      case 'green':
      case 'blue': {
        const source = id === 'red' ? s.r : id === 'green' ? s.g : s.b;
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) {
          // A transparent cell keeps a defined 0 rather than a stale colour.
          out[i] = this.isTransparent(i) ? 0 : linearToSrgbLut(source[i]);
        }
        return out;
      }

      case 'cyan':
      case 'magenta':
      case 'yellow': {
        const source = id === 'cyan' ? s.r : id === 'magenta' ? s.g : s.b;
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) {
          out[i] = this.isTransparent(i) ? 0 : 1 - linearToSrgbLut(source[i]);
        }
        return out;
      }

      case 'black': {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) {
          if (this.isTransparent(i)) continue;
          const r = linearToSrgbLut(s.r[i]);
          const g = linearToSrgbLut(s.g[i]);
          const b = linearToSrgbLut(s.b[i]);
          out[i] = 1 - Math.max(r, g, b);
        }
        return out;
      }

      case 'brightness': {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) out[i] = this.lightness(i);
        return out;
      }

      case 'darkness': {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) out[i] = 1 - this.lightness(i);
        return out;
      }

      case 'hue': {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) out[i] = this.chromaHue(i).h / 360;
        return out;
      }

      case 'saturation':
      case 'chroma': {
        // One definition for both until a gamut-relative reading exists.
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) {
          out[i] = Math.min(1, this.chromaHue(i).c / CHROMA_MAX);
        }
        return out;
      }

      case 'x': {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) out[i] = c.u[i];
        return out;
      }

      case 'y': {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) out[i] = c.v[i];
        return out;
      }

      case 'row': {
        const scale = 1 / Math.max(1, c.rasterRows - 1);
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) out[i] = c.row[i] * scale;
        return out;
      }

      case 'col': {
        const scale = 1 / Math.max(1, c.rasterCols - 1);
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) out[i] = c.col[i] * scale;
        return out;
      }

      case 'index': {
        const scale = 1 / Math.max(1, n - 1);
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) out[i] = i * scale;
        return out;
      }

      case 'distanceToCenter': {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) out[i] = this.distanceToCenter(i);
        return out;
      }

      case 'angleToCenter': {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) out[i] = this.angleToCenter(i);
        return out;
      }

      case 'random': {
        const seed = this.seed;
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) out[i] = hash1(seed, i);
        return out;
      }

      case 'coverage': {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i += 1) out[i] = s.coverage[i];
        return out;
      }

      default:
        throw new Error(`channel ${id} is not implemented yet`);
    }
  }

  /**
   * The colour channel as sRGB-encoded 0–1.
   *
   * Straight, not premultiplied: the alpha channel carries transparency, and an
   * instance that wants it composites with `alpha`. Pre-multiplying here would
   * darken every edge twice.
   */
  private computeColor(): ColorField {
    const n = this.cells.count;
    const field: ColorField = {
      r: new Float32Array(n),
      g: new Float32Array(n),
      b: new Float32Array(n),
    };
    for (let i = 0; i < n; i += 1) {
      if (this.isTransparent(i)) continue;
      field.r[i] = linearToSrgbLut(this.samples.r[i]);
      field.g[i] = linearToSrgbLut(this.samples.g[i]);
      field.b[i] = linearToSrgbLut(this.samples.b[i]);
    }
    return field;
  }

  /** A cell with no ink and no picture: numeric colour channels are 0. */
  private isTransparent(i: number): boolean {
    return this.samples.a[i] < ALPHA_EPSILON || this.samples.coverage[i] <= 0;
  }

  /** OKLab lightness of the cell's linear colour, 0–1. */
  private lightness(i: number): number {
    if (this.isTransparent(i)) return 0;
    const lab = linearRgbToOklab(this.samples.r[i], this.samples.g[i], this.samples.b[i], this.lab);
    return lab.l;
  }

  /** OKLCH of the cell's linear colour, in the reused `lch` object. */
  private chromaHue(i: number): { l: number; c: number; h: number } {
    if (this.isTransparent(i)) {
      this.lch.l = 0;
      this.lch.c = 0;
      this.lch.h = 0;
      return this.lch;
    }
    const lab = linearRgbToOklab(this.samples.r[i], this.samples.g[i], this.samples.b[i], this.lab);
    return oklabToOklch(lab, this.lch);
  }

  /**
   * Distance from the centre in canvas-normalized units, divided by the farthest
   * canvas corner — so the far corner is 1 wherever the centre is.
   */
  private distanceToCenter(i: number): number {
    const dx = this.cells.u[i] - this.center.x;
    const dy = this.cells.v[i] - this.center.y;
    const maxX = Math.max(this.center.x, 1 - this.center.x);
    const maxY = Math.max(this.center.y, 1 - this.center.y);
    const max = Math.hypot(maxX, maxY);
    return max > 0 ? Math.hypot(dx, dy) / max : 0;
  }

  /**
   * Direction from the centre to the cell, as 0–1 = 0–360°.
   *
   * Zero points along +x and the angle increases clockwise on screen, because y is
   * down — the same convention as `hue`, so a link can mix the two.
   */
  private angleToCenter(i: number): number {
    const dx = this.cells.u[i] - this.center.x;
    const dy = this.cells.v[i] - this.center.y;
    if (dx === 0 && dy === 0) return 0;
    const turns = Math.atan2(dy, dx) / (Math.PI * 2);
    return turns < 0 ? turns + 1 : turns;
  }
}
