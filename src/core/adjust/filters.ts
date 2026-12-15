/**
 * Spatial filters on a single-channel Float32Array of width x height.
 * Values are 0..1; a negative value (-1) marks a masked (transparent) cell
 * and is never averaged into its neighbours. All operations work in place.
 */

let tempBlurBuffer = new Float32Array(0);
let blendBlurBuffer = new Float32Array(0);
let blurBuffer = new Float32Array(0);
let edgeBuffer = new Float32Array(0);
let guideMeanBuffer = new Float32Array(0);
let guideCoeffBuffer = new Float32Array(0);

function ensureScratch(total: number): void {
  if (tempBlurBuffer.length === total) return;
  tempBlurBuffer = new Float32Array(total);
  blendBlurBuffer = new Float32Array(total);
  blurBuffer = new Float32Array(total);
  edgeBuffer = new Float32Array(total);
  guideMeanBuffer = new Float32Array(total);
  guideCoeffBuffer = new Float32Array(total);
}

export const MAX_BLUR_RADIUS = 10;

/** One separable box blur at a whole-cell radius. */
function applyIntegerBoxBlur(
  src: Float32Array,
  dest: Float32Array,
  width: number,
  height: number,
  radius: number
) {
  const r = Math.min(Math.max(1, Math.floor(radius)), MAX_BLUR_RADIUS);

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let count = 0;
      const minX = Math.max(0, x - r);
      const maxX = Math.min(width - 1, x + r);
      for (let k = minX; k <= maxX; k++) {
        const val = src[rowOffset + k];
        if (val >= 0) {
          sum += val;
          count++;
        }
      }
      tempBlurBuffer[rowOffset + x] = count > 0 ? sum / count : -1;
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      let sum = 0;
      let count = 0;
      const minY = Math.max(0, y - r);
      const maxY = Math.min(height - 1, y + r);
      for (let k = minY; k <= maxY; k++) {
        const val = tempBlurBuffer[k * width + x];
        if (val >= 0) {
          sum += val;
          count++;
        }
      }
      dest[y * width + x] = count > 0 ? sum / count : -1;
    }
  }
}

/**
 * Box blur at a fractional radius.
 *
 * A box kernel only exists at whole radii, so anything in between is a linear
 * crossfade between the two neighbouring kernels -- and below radius 1, between
 * the source and the narrowest kernel. Without this the smallest non-zero blur
 * or denoise setting jumped straight to a full one-cell average, which is why
 * the bottom of those ranges felt like an on/off switch rather than a dial.
 */
export function applyFastBoxBlur(
  src: Float32Array,
  dest: Float32Array,
  width: number,
  height: number,
  radius: number
) {
  if (radius <= 0) {
    dest.set(src);
    return;
  }

  const clamped = Math.min(radius, MAX_BLUR_RADIUS);
  const lower = Math.floor(clamped);
  const frac = clamped - lower;

  if (frac <= 1e-4) {
    applyIntegerBoxBlur(src, dest, width, height, lower);
    return;
  }

  // Wider kernel into dest, narrower into the blend scratch, then mix in place.
  applyIntegerBoxBlur(src, dest, width, height, lower + 1);
  const narrow = lower === 0 ? src : blendBlurBuffer;
  if (lower > 0) {
    applyIntegerBoxBlur(src, blendBlurBuffer, width, height, lower);
  }

  const total = width * height;
  for (let i = 0; i < total; i++) {
    const a = narrow[i];
    const b = dest[i];
    // -1 marks a cell masked out by alpha; it must not be averaged into.
    dest[i] = a < 0 || b < 0 ? -1 : a + (b - a) * frac;
  }
}

/**
 * Edge-preserving denoise: a self-guided filter (He, Sun & Tang).
 *
 * Denoise used to be added straight onto the blur radius and run through the
 * same box kernel, which is to say it was not a denoiser at all — it removed
 * grain and the edges holding the picture together in equal measure, and on an
 * ASCII grid, where an edge is often one cell wide, the edges went first.
 *
 * The guided filter fits a local linear model `out = a·I + b` over a window,
 * with `a = var / (var + eps)`. That single ratio is the whole mechanism: where
 * the local variance is far below `eps` the window is flat, `a` falls to 0 and
 * the output is the local mean; where variance is far above it there is real
 * structure, `a` rises to 1 and the input passes through untouched. Blending
 * `a` and `b` spatially before applying them is what keeps the transition
 * between those two regimes from showing as a seam.
 *
 * Chosen over a bilateral filter because it costs four box blurs *whatever the
 * radius is*, where a bilateral is quadratic in it. The separable kernel here
 * is already alpha-aware, so transparency is handled once rather than in every
 * tap of a range weight.
 *
 * `eps` is in squared luminance and reads directly as a contrast threshold:
 * detail below `sqrt(eps)` local standard deviation is treated as noise.
 */
export function applyGuidedDenoise(
  buffer: Float32Array,
  width: number,
  height: number,
  radius: number,
  eps: number
) {
  const total = width * height;

  /*
   * mean(I*I) into the coefficient buffer. The sentinel is squared away
   * deliberately — carrying -1 through would let a transparent cell read as a
   * bright one, and the blur only skips values that are still negative.
   */
  for (let i = 0; i < total; i++) {
    const v = buffer[i];
    guideCoeffBuffer[i] = v < 0 ? -1 : v * v;
  }
  /*
   * In-place is safe here and below: the separable kernel drains `src` into
   * `tempBlurBuffer` on the horizontal pass and only then writes `dest`.
   */
  applyIntegerBoxBlur(guideCoeffBuffer, guideCoeffBuffer, width, height, radius);
  applyIntegerBoxBlur(buffer, guideMeanBuffer, width, height, radius);

  for (let i = 0; i < total; i++) {
    const mean = guideMeanBuffer[i];
    if (buffer[i] < 0 || mean < 0) {
      guideCoeffBuffer[i] = -1;
      guideMeanBuffer[i] = -1;
      continue;
    }
    /* Clamped at zero: the subtraction is catastrophic cancellation on a flat
     * window, and a variance of -1e-9 would invert the ratio below. */
    const variance = Math.max(0, guideCoeffBuffer[i] - mean * mean);
    const a = variance / (variance + eps);
    guideCoeffBuffer[i] = a;
    guideMeanBuffer[i] = mean - a * mean;
  }

  applyIntegerBoxBlur(guideCoeffBuffer, guideCoeffBuffer, width, height, radius);
  applyIntegerBoxBlur(guideMeanBuffer, guideMeanBuffer, width, height, radius);

  for (let i = 0; i < total; i++) {
    const v = buffer[i];
    if (v < 0) continue;
    const a = guideCoeffBuffer[i];
    const b = guideMeanBuffer[i];
    if (a < 0 || b < 0) continue;
    buffer[i] = Math.max(0, Math.min(1, a * v + b));
  }
}

/** Edge-preserving denoise. `strength` is the slider value (0 = off). */
export function denoise(buffer: Float32Array, width: number, height: number, strength: number): void {
  if (!(strength > 0)) return;
  ensureScratch(width * height);
  const radius = Math.min(MAX_BLUR_RADIUS, Math.round(1 + strength / 2));
  const eps = (0.015 * strength) ** 2;
  applyGuidedDenoise(buffer, width, height, radius, eps);
}

/** Box blur. `amount` is the slider value; the kernel radius is amount / 2. */
export function blur(lumBuffer: Float32Array, cols: number, rows: number, amount: number): void {
  const blurRadius = amount > 0 ? amount / 2 : 0;
  if (blurRadius <= 0) return;
  const totalCells = cols * rows;
  ensureScratch(totalCells);
  applyFastBoxBlur(lumBuffer, blurBuffer, cols, rows, blurRadius);
  for (let i = 0; i < totalCells; i++) {
    if (lumBuffer[i] >= 0 && blurBuffer[i] >= 0) lumBuffer[i] = blurBuffer[i];
  }
}

/** Unsharp mask. `strength` is 0..100, `radius` is in cells. */
export function sharpen(lumBuffer: Float32Array, cols: number, rows: number, strength: number, radius: number): void {
  const sharpenStrength = (strength || 0) / 100.0;
  if (!(sharpenStrength > 0)) return;
  ensureScratch(cols * rows);
  const sharpenRadius = Math.max(0.1, Math.min(MAX_BLUR_RADIUS, radius || 1));
  for (let y = 0; y < rows; y++) {
    const rowOffset = y * cols;
    const edgeY = Math.min(y, rows - 1 - y);

    for (let x = 0; x < cols; x++) {
      const i = rowOffset + x;
      const orig = lumBuffer[i];
      if (orig < 0) continue;

      const blurred = blurBuffer[i];
      if (blurred < 0) continue;

      const edgeX = Math.min(x, cols - 1 - x);
      const minEdge = Math.min(edgeX, edgeY);

      // Check for boundary next to transparent alpha background
      let isAlphaBoundary = false;
      if (x > 0 && lumBuffer[i - 1] < 0) isAlphaBoundary = true;
      else if (x < cols - 1 && lumBuffer[i + 1] < 0) isAlphaBoundary = true;
      else if (y > 0 && lumBuffer[i - cols] < 0) isAlphaBoundary = true;
      else if (y < rows - 1 && lumBuffer[i + cols] < 0) isAlphaBoundary = true;

      if (isAlphaBoundary || minEdge === 0) {
        // Do not sharpen outermost perimeter or transparent silhouette edges
        continue;
      }

      // Taper sharpening delta near edges to prevent boundary ringing
      const edgeFade = Math.min(1.0, minEdge / sharpenRadius);
      const unsharp = orig + sharpenStrength * edgeFade * (orig - blurred);
      lumBuffer[i] = Math.max(0, Math.min(1, unsharp));
    }
  }
}

/** Sobel edge boost added onto the luminance. `threshold` and `strength` are slider values (percent). */
export function sobelEdges(lumBuffer: Float32Array, cols: number, rows: number, threshold: number, strength: number): void {
  const totalCells = cols * rows;
  ensureScratch(totalCells);
  const edgeThreshold = (threshold || 25) / 100.0;
  const edgeStrength = (strength || 100) / 100.0;
  edgeBuffer.fill(0);
  for (let y = 1; y < rows - 1; y++) {
    const rowOffset = y * cols;
    const prevRow = (y - 1) * cols;
    const nextRow = (y + 1) * cols;
    for (let x = 1; x < cols - 1; x++) {
      const l00 = Math.max(0, lumBuffer[prevRow + x - 1]);
      const l01 = Math.max(0, lumBuffer[prevRow + x]);
      const l02 = Math.max(0, lumBuffer[prevRow + x + 1]);
      const l10 = Math.max(0, lumBuffer[rowOffset + x - 1]);
      const l12 = Math.max(0, lumBuffer[rowOffset + x + 1]);
      const l20 = Math.max(0, lumBuffer[nextRow + x - 1]);
      const l21 = Math.max(0, lumBuffer[nextRow + x]);
      const l22 = Math.max(0, lumBuffer[nextRow + x + 1]);
      const gx = -l00 - 2 * l10 - l20 + l02 + 2 * l12 + l22;
      const gy = -l00 - 2 * l01 - l02 + l20 + 2 * l21 + l22;
      const mag = Math.hypot(gx, gy);
      if (mag > edgeThreshold) {
        edgeBuffer[rowOffset + x] = Math.min(1, (mag - edgeThreshold) * edgeStrength * 2);
      }
    }
  }
  for (let i = 0; i < totalCells; i++) {
    if (lumBuffer[i] >= 0) {
      lumBuffer[i] = Math.max(0, Math.min(1, lumBuffer[i] + edgeBuffer[i]));
    }
  }
}
