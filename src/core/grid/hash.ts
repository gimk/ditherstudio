/**
 * A stable value hash, so seeded randomness is reproducible across workers, page
 * reloads and machines.
 *
 * `Math.random` cannot be used: the same grid has to come back identical after
 * an undo, after a reload from a share link, and in the worker thread that
 * re-samples it. Every "random" number in the engine is therefore a hash of its
 * address — the cell's row and column, or its index — plus the layer's seed.
 *
 * 32-bit integer arithmetic with `Math.imul` throughout: the products stay exact
 * inside a double, so the same inputs give the same bits everywhere.
 */

/** 32-bit integer mix of two integers. */
function mix32(h: number): number {
  let x = h | 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x2545f491);
  x ^= x >>> 13;
  x = Math.imul(x, 0x9e3779b9);
  x ^= x >>> 16;
  return x | 0;
}

/** A hash of one integer and a seed, as a 32-bit signed integer. */
export function hashInt(seed: number, a: number): number {
  return mix32(Math.imul(seed | 0, 0x9e3779b9) + Math.imul(a | 0, 0x85ebca6b));
}

/** A hash of two integers and a seed, as a 32-bit signed integer. */
export function hashInt2(seed: number, a: number, b: number): number {
  return mix32(
    Math.imul(seed | 0, 0x9e3779b9) + Math.imul(a | 0, 0x85ebca6b) + Math.imul(b | 0, 0xc2b2ae35)
  );
}

/** A stable hash of one integer and a seed, in [0, 1). */
export function hash1(seed: number, a: number): number {
  return (hashInt(seed, a) >>> 0) / 4294967296;
}

/** A stable hash of two integers and a seed, in [0, 1). */
export function hash2(seed: number, a: number, b: number): number {
  return (hashInt2(seed, a, b) >>> 0) / 4294967296;
}
