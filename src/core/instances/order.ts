/**
 * Draw order of a layer's instances (rework-plan.md §4.8).
 *
 * The renderer draws instances in buffer order, and later instances land on top.
 * This module turns a layer's `DrawOrder` into the permutation of cell indices
 * that the instances stage reads in. Pure: no GL, no document access.
 *
 * - grid:   0, 1, 2 … (row by row, the default);
 * - reverse: count-1 … 0;
 * - random: a seeded Fisher–Yates shuffle, the same seed giving the same order;
 * - value:  a stable sort by a channel or formula, smallest drawn first (so the
 *           biggest value is on top) unless `descending`. Values are quantized to
 *           16 bits and counting-sorted, which is O(n) and about 1 ms for 100k.
 *           NaN values are always drawn first, i.e. at the bottom.
 */

import type { DrawOrder } from '../document/types';

/** Quantization steps of the value key: 16 bits. */
const KEY_LEVELS = 65536;
const KEY_MAX = KEY_LEVELS - 1;

/** True when the order reads a value per cell, so the caller must evaluate one. */
export function orderNeedsValues(order: DrawOrder): boolean {
  return order.by === 'value';
}

/**
 * The cell indices 0..count-1 in draw order: the first entry is drawn first, so
 * the last one is on top.
 *
 * `values` is one number per cell, used only by `by: 'value'`. A `value` order
 * with no values falls back to the grid order. `out` is reused when it is large
 * enough; the returned array always has exactly `count` entries.
 */
export function drawPermutation(
  count: number,
  order: DrawOrder,
  values: Float32Array | null,
  out?: Uint32Array,
): Uint32Array {
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  const target = out && out.length >= n ? out.subarray(0, n) : new Uint32Array(n);

  switch (order.by) {
    case 'reverse':
      for (let i = 0; i < n; i += 1) target[i] = n - 1 - i;
      return target;
    case 'random':
      for (let i = 0; i < n; i += 1) target[i] = i;
      shuffle(target, order.seed);
      return target;
    case 'value':
      if (!values) break;
      sortByValue(target, values, order.descending);
      return target;
    case 'grid':
      break;
  }

  for (let i = 0; i < n; i += 1) target[i] = i;
  return target;
}

/** mulberry32: a small, fast PRNG with a 32-bit state, good enough for layout. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** In-place Fisher–Yates shuffle of `indices`, driven by `seed` only. */
function shuffle(indices: Uint32Array, seed: number): void {
  const next = mulberry32(Number.isFinite(seed) ? Math.floor(seed) : 0);
  for (let i = indices.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    const held = indices[i];
    indices[i] = indices[j];
    indices[j] = held;
  }
}

/**
 * Stable counting sort of the indices by a 16-bit key of `values`.
 *
 * Ties keep index order in both directions: descending flips the key, not the
 * sort, so equal values stay in grid order.
 */
function sortByValue(target: Uint32Array, values: Float32Array, descending: boolean): void {
  const n = target.length;
  const available = Math.min(n, values.length);

  // Range over the finite values; infinities clamp to the ends of the key range.
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < available; i += 1) {
    const v = values[i];
    if (Number.isNaN(v) || v === Infinity || v === -Infinity) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const span = hi - lo;
  const scale = span > 0 ? KEY_MAX / span : 0;

  const keys = new Uint16Array(n);
  const histogram = new Uint32Array(KEY_LEVELS + 1);
  let nanCount = 0;

  for (let i = 0; i < n; i += 1) {
    // Missing values count as NaN, so they sit at the bottom rather than guessing.
    const v = i < available ? values[i] : NaN;
    if (Number.isNaN(v)) {
      nanCount += 1;
      keys[i] = 0;
      continue;
    }
    let q = 0;
    if (v === Infinity) q = KEY_MAX;
    else if (v === -Infinity) q = 0;
    else if (scale > 0) q = Math.floor((v - lo) * scale);
    if (q < 0) q = 0;
    else if (q > KEY_MAX) q = KEY_MAX;
    if (descending) q = KEY_MAX - q;
    keys[i] = q;
    histogram[q + 1] += 1;
  }

  // histogram[k] becomes the first output slot for key k, after the NaN block.
  histogram[0] = nanCount;
  for (let k = 1; k <= KEY_LEVELS; k += 1) histogram[k] += histogram[k - 1];

  let nanSlot = 0;
  for (let i = 0; i < n; i += 1) {
    const v = i < available ? values[i] : NaN;
    if (Number.isNaN(v)) {
      target[nanSlot] = i;
      nanSlot += 1;
      continue;
    }
    const slot = histogram[keys[i]];
    target[slot] = i;
    histogram[keys[i]] = slot + 1;
  }
}
