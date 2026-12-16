/**
 * Colour → choice, the "match" adapter (rework-plan.md §4.7): every cell takes
 * the image of the set whose mean colour is nearest to its own, in OKLab.
 *
 * Two options make a mosaic read better than the nearest colour alone:
 *
 * - **variety**: the same image near itself costs extra, so a flat sky takes a
 *   few close images in turn instead of one image repeated;
 * - **dither**: the colour a cell could not reach is pushed on to the cells not
 *   yet decided (Floyd–Steinberg weights), so a set with few greens still gives
 *   a green area the right *average* colour.
 *
 * Both need an order, so the cells are walked on the logical raster (§4.3),
 * serpentine, the way error diffusion runs elsewhere.
 *
 * **Speed.** Brute force is `cells × images`: 100k × 1024 is 100M distances. So a
 * coarse OKLab grid of bins keeps, per bin, the `K` images nearest to its centre,
 * filled lazily the first time a cell lands in it. A cell then ranks only those
 * `K` with its exact colour. Small sets (≤ `BRUTE_FORCE_MAX`) skip the bins:
 * that is exact, and as cheap.
 */

import type { CellBuffer } from '../grid/types';

/** Up to this many images, every cell compares against every image. */
export const BRUTE_FORCE_MAX = 64;

/** Candidates kept per bin: the variety penalty chooses among them. */
const CANDIDATES = 8;

/** Bins per OKLab axis. L spans 0–1; a and b span ±AB_RANGE. */
const BINS = 24;
const AB_RANGE = 0.4;

/**
 * Cost of one repeat of the same image within `VARIETY_RADIUS`, at variety 1, in
 * OKLab distance. A just-noticeable difference is about 0.02, so at 1 a repeat
 * costs as much as a clearly visible colour error.
 */
const VARIETY_COST = 0.12;
const VARIETY_RADIUS = 2;

export interface MatchSet {
  /** Image count. */
  count: number;
  /** Mean colour per image, OKLab, interleaved `l, a, b`. */
  lab: Float32Array;
}

export interface MatchOptions {
  /** 0–1. */
  variety: number;
  /** 0–1: the share of the colour error passed on. */
  dither: number;
}

/** Cell colours in OKLab, one array per axis. */
export interface LabField {
  l: Float32Array;
  a: Float32Array;
  b: Float32Array;
}

/** Lazily filled candidate lists, one per OKLab bin. */
class CandidateBins {
  private readonly lists: Int32Array;
  private readonly filled: Uint8Array;
  private readonly k: number;
  private readonly best: Float64Array;

  constructor(private readonly set: MatchSet) {
    this.k = Math.min(CANDIDATES, set.count);
    this.lists = new Int32Array(BINS * BINS * BINS * this.k);
    this.filled = new Uint8Array(BINS * BINS * BINS);
    this.best = new Float64Array(this.k);
  }

  get size(): number {
    return this.k;
  }

  /** Offset of the bin's list in `lists`, after filling it if needed. */
  lookup(l: number, a: number, b: number): { lists: Int32Array; offset: number } {
    const bl = binOf(l, 0, 1);
    const ba = binOf(a, -AB_RANGE, AB_RANGE);
    const bb = binOf(b, -AB_RANGE, AB_RANGE);
    const bin = (bl * BINS + ba) * BINS + bb;
    const offset = bin * this.k;
    if (this.filled[bin] === 0) {
      this.fill(offset, centreOf(bl, 0, 1), centreOf(ba, -AB_RANGE, AB_RANGE), centreOf(bb, -AB_RANGE, AB_RANGE));
      this.filled[bin] = 1;
    }
    return { lists: this.lists, offset };
  }

  /** The `k` nearest images to a point, by insertion into a sorted list. */
  private fill(offset: number, l: number, a: number, b: number): void {
    const { lists, best, k } = this;
    const lab = this.set.lab;
    best.fill(Infinity);
    for (let slot = 0; slot < k; slot += 1) lists[offset + slot] = 0;
    for (let image = 0; image < this.set.count; image += 1) {
      const dl = lab[image * 3] - l;
      const da = lab[image * 3 + 1] - a;
      const db = lab[image * 3 + 2] - b;
      const d = dl * dl + da * da + db * db;
      if (d >= best[k - 1]) continue;
      let slot = k - 1;
      while (slot > 0 && best[slot - 1] > d) {
        best[slot] = best[slot - 1];
        lists[offset + slot] = lists[offset + slot - 1];
        slot -= 1;
      }
      best[slot] = d;
      lists[offset + slot] = image;
    }
  }
}

function binOf(value: number, lo: number, hi: number): number {
  const t = (value - lo) / (hi - lo);
  const bin = Math.floor(t * BINS);
  return bin < 0 ? 0 : bin >= BINS ? BINS - 1 : bin;
}

function centreOf(bin: number, lo: number, hi: number): number {
  return lo + ((bin + 0.5) / BINS) * (hi - lo);
}

/**
 * Pick one image per cell.
 *
 * `active[i]` is 0 for a cell that draws nothing: it is skipped, takes no image,
 * and passes no error on. The result is -1 there, and for every cell when the
 * set is empty.
 */
export function matchImages(
  cells: Pick<CellBuffer, 'count' | 'rasterCols' | 'rasterRows' | 'rasterToCell'>,
  target: LabField,
  active: Uint8Array,
  set: MatchSet,
  options: MatchOptions,
  out?: Int32Array,
): Int32Array {
  const count = cells.count;
  const chosen = out && out.length >= count ? out : new Int32Array(count);
  chosen.fill(-1, 0, count);
  if (set.count <= 0 || count === 0) return chosen;

  const variety = clamp01(options.variety) * VARIETY_COST;
  const dither = clamp01(options.dither);
  const lab = set.lab;
  const bins = set.count > BRUTE_FORCE_MAX ? new CandidateBins(set) : null;

  // Error carried into a cell from the cells decided before it.
  const errL = dither > 0 ? new Float32Array(count) : null;
  const errA = dither > 0 ? new Float32Array(count) : null;
  const errB = dither > 0 ? new Float32Array(count) : null;

  const cols = cells.rasterCols;
  const rows = cells.rasterRows;
  const raster = cells.rasterToCell;
  const at = (row: number, col: number): number =>
    row < 0 || row >= rows || col < 0 || col >= cols ? -1 : raster[row * cols + col];

  /** How often `image` is already used within the radius around (row, col). */
  const repeats = (row: number, col: number, image: number): number => {
    let n = 0;
    for (let dr = -VARIETY_RADIUS; dr <= VARIETY_RADIUS; dr += 1) {
      for (let dc = -VARIETY_RADIUS; dc <= VARIETY_RADIUS; dc += 1) {
        if (dr === 0 && dc === 0) continue;
        const cell = at(row + dr, col + dc);
        if (cell >= 0 && chosen[cell] === image) n += 1;
      }
    }
    return n;
  };

  const decide = (cell: number, row: number, col: number): number => {
    let l = target.l[cell];
    let a = target.a[cell];
    let b = target.b[cell];
    if (errL && errA && errB) {
      l += errL[cell];
      a += errA[cell];
      b += errB[cell];
    }

    let bestImage = -1;
    let bestCost = Infinity;
    const consider = (image: number): void => {
      const dl = lab[image * 3] - l;
      const da = lab[image * 3 + 1] - a;
      const db = lab[image * 3 + 2] - b;
      let cost = Math.sqrt(dl * dl + da * da + db * db);
      // The penalty only matters if it could change the answer: skip the
      // neighbourhood walk for a candidate already worse without it.
      if (variety > 0 && row >= 0 && cost < bestCost) cost += variety * repeats(row, col, image);
      if (cost < bestCost) {
        bestCost = cost;
        bestImage = image;
      }
    };

    if (bins) {
      const { lists, offset } = bins.lookup(l, a, b);
      for (let slot = 0; slot < bins.size; slot += 1) consider(lists[offset + slot]);
    } else {
      for (let image = 0; image < set.count; image += 1) consider(image);
    }

    chosen[cell] = bestImage;

    if (errL && errA && errB && row >= 0) {
      const el = (l - lab[bestImage * 3]) * dither;
      const ea = (a - lab[bestImage * 3 + 1]) * dither;
      const eb = (b - lab[bestImage * 3 + 2]) * dither;
      const spread = (r: number, c: number, weight: number): void => {
        const next = at(r, c);
        if (next < 0 || active[next] === 0 || chosen[next] >= 0) return;
        errL[next] += el * weight;
        errA[next] += ea * weight;
        errB[next] += eb * weight;
      };
      const step = (row & 1) === 0 ? 1 : -1;
      spread(row, col + step, 7 / 16);
      spread(row + 1, col - step, 3 / 16);
      spread(row + 1, col, 5 / 16);
      spread(row + 1, col + step, 1 / 16);
    }
    return bestImage;
  };

  // Serpentine over the logical raster: even rows left → right, odd rows back.
  for (let row = 0; row < rows; row += 1) {
    const forward = (row & 1) === 0;
    for (let k = 0; k < cols; k += 1) {
      const col = forward ? k : cols - 1 - k;
      const cell = raster[row * cols + col];
      if (cell < 0 || cell >= count || active[cell] === 0) continue;
      decide(cell, row, col);
    }
  }

  // A cell the raster does not reach (none today; scatter grids later) still
  // gets its nearest image, without variety or dither.
  for (let cell = 0; cell < count; cell += 1) {
    if (active[cell] !== 0 && chosen[cell] < 0) decide(cell, -1, -1);
  }

  return chosen;
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? (v < 0 ? 0 : v > 1 ? 1 : v) : 0;
}
