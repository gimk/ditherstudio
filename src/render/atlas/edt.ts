/**
 * Exact Euclidean distance transform, and the signed distance field built on it.
 *
 * Glyph rendering needs a signed distance to the glyph outline, and an SDF is
 * only as good as the distance it comes from: an approximated (chamfer) distance
 * shows up as square-ish corners on round glyph shapes. So this is the exact
 * one, from Felzenszwalb & Huttenlocher, "Distance Transforms of Sampled
 * Functions" (2012): the squared distance transform of a 2D grid is separable,
 * so it runs as one 1D transform per column, then one per row, each in O(n) with
 * the lower-envelope-of-parabolas trick.
 *
 * The 1D pass works in float64 and the grid comes back as float32. The atlas
 * feeds 64 px tiles (rework-plan.md §8), so float32 is plenty, and it matches
 * what the sampling stage consumes elsewhere.
 */

/* -------------------------------------------------------------------------- */
/* 1D pass                                                                    */
/* -------------------------------------------------------------------------- */

/** Large enough to act as +infinity, small enough that +q*q stays finite. */
const FAR = 1e20;

/**
 * Squared distance transform of one row, in place into `d`.
 *
 * `f[q]` is the squared "height" of the parabola rooted at q: 0 where the row
 * already touches the feature being measured, FAR elsewhere. `d[q]` comes back
 * as the squared distance from q to the nearest feature. Scratch arrays are
 * passed in so a whole image reuses one allocation.
 */
function edt1d(
  f: Float64Array,
  n: number,
  d: Float64Array,
  v: Int32Array,
  z: Float64Array,
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -FAR;
  z[1] = FAR;

  for (let q = 1; q < n; q++) {
    let s = intersection(f, q, v[k]);
    // Keep the envelope's breakpoints increasing: drop parabolas the new one
    // has already covered.
    while (s <= z[k]) {
      k -= 1;
      s = intersection(f, q, v[k]);
    }
    k += 1;
    v[k] = q;
    z[k] = s;
    z[k + 1] = FAR;
  }

  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k += 1;
    const dq = q - v[k];
    d[q] = dq * dq + f[v[k]];
  }
}

/** x where the parabolas rooted at `a` and `b` cross, for a >= 0 geometry. */
function intersection(f: Float64Array, q: number, p: number): number {
  return (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p);
}

/* -------------------------------------------------------------------------- */
/* 2D transform                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Squared Euclidean distance from every pixel to the nearest seed pixel.
 *
 * `seeds[i]` non-zero marks a pixel whose distance is 0. Distances are measured
 * between pixel centers. A grid with no seed at all comes back at `FAR`
 * (effectively infinite) rather than NaN, so callers can clamp it.
 */
export function edtSquared(w: number, h: number, seeds: ArrayLike<number>): Float32Array {
  const out = new Float32Array(Math.max(0, w * h));
  if (w <= 0 || h <= 0) return out;

  const f = new Float64Array(Math.max(w, h));
  const d = new Float64Array(Math.max(w, h));
  const z = new Float64Array(Math.max(w, h) + 1);
  const v = new Int32Array(Math.max(w, h));
  const grid = new Float64Array(w * h);

  for (let i = 0; i < w * h; i++) grid[i] = seeds[i] ? 0 : FAR;

  // Columns, then rows: the transform is separable.
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) f[x] = grid[row + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) grid[row + x] = d[x];
  }

  for (let i = 0; i < w * h; i++) out[i] = grid[i];
  return out;
}

/** Euclidean (not squared) distance to the nearest seed pixel, in pixels. */
export function euclideanDistance(w: number, h: number, seeds: ArrayLike<number>): Float32Array {
  const squared = edtSquared(w, h, seeds);
  for (let i = 0; i < squared.length; i++) squared[i] = Math.sqrt(squared[i]);
  return squared;
}

/* -------------------------------------------------------------------------- */
/* Signed distance field                                                      */
/* -------------------------------------------------------------------------- */

/** Alpha at or above this counts as ink. Midpoint of an 8-bit alpha range. */
const ALPHA_THRESHOLD = 128;

/**
 * Signed distance field of an alpha mask, as one byte per pixel: 128 at the
 * outline, 255 at `range` pixels and further outside, 0 at `range` pixels and
 * deeper inside.
 *
 * `alpha` holds 8-bit coverage (0–255); a pixel with alpha >= 128 is inside.
 * The outline is taken where alpha crosses 128, i.e. half a pixel in from the
 * last fully covered pixel center, which is why both distances are corrected by
 * half a pixel — without that, every outline would sit half a pixel too close
 * on one side and the two sides would not agree.
 *
 * A fully covered image comes back all 0 and a fully empty one all 255: both
 * have no outline inside the frame, so "deep inside" / "far outside" is the
 * only honest answer.
 */
export function makeSdf(
  alpha: Uint8ClampedArray | Float32Array | ArrayLike<number>,
  w: number,
  h: number,
  range: number,
): Uint8Array {
  const size = Math.max(0, w * h);
  const out = new Uint8Array(size);
  if (size === 0) return out;

  const inside = new Uint8Array(size);
  const outside = new Uint8Array(size);
  let insideCount = 0;
  for (let i = 0; i < size; i++) {
    const ink = (alpha[i] ?? 0) >= ALPHA_THRESHOLD;
    inside[i] = ink ? 1 : 0;
    outside[i] = ink ? 0 : 1;
    if (ink) insideCount += 1;
  }

  if (insideCount === size) {
    out.fill(0);
    return out;
  }
  if (insideCount === 0) {
    out.fill(255);
    return out;
  }

  const toOutside = edtSquared(w, h, outside);
  const toInside = edtSquared(w, h, inside);
  const span = Math.max(1e-6, range);

  for (let i = 0; i < size; i++) {
    // Both distances cannot be non-zero: an inside pixel is its own inside seed,
    // so only the distance to the outline on the other side is real.
    const signedOutside = Math.sqrt(toInside[i]) - Math.sqrt(toOutside[i]);
    // Move the half pixel that separates a pixel center from the true outline.
    const corrected = signedOutside > 0 ? signedOutside - 0.5 : signedOutside + 0.5;
    const t = corrected / span;
    const value = 128 + 128 * (t < -1 ? -1 : t > 1 ? 1 : t);
    out[i] = value >= 255 ? 255 : value <= 0 ? 0 : Math.round(value);
  }

  return out;
}
