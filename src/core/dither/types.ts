export type DitherFamily = 'error-diffusion' | 'ordered' | 'blue-noise' | 'algorithmic' | 'modulation';

/**
 * Per-algorithm tuning for the dither pass.
 *
 * Every field is optional and every algorithm ignores the ones it has no use
 * for — `getDitherParamIds` in engine/ditherAlgorithms is the authority on
 * which apply to which, and drives both the resolver and the controls. An
 * absent field takes the parameter's own default, so an empty object and an
 * absent object render identically; that is what keeps links and presets
 * written before this existed rendering the way they always did.
 */
export interface DitherParams {
  /** Mask amplitude / diffused error scale. 1 = one quantization step. */
  intensity?: number;
  /** Cells per mask sample; coarsens a tiling pattern without reshaping it. */
  scale?: number;
  /** Mask rotation in degrees. */
  angle?: number;
  /** Carrier rate multiplier for the wave and line patterns. */
  frequency?: number;
  /** Pattern origin offset. Deterministic — the same seed gives the same frame. */
  seed?: number;
  /** Alternate scan direction per row in the error-diffusion family. */
  serpentine?: boolean;
}

export type DitherAlgorithm =
  // Error Diffusion (12)
  | 'none'
  | 'floyd-steinberg'
  | 'false-floyd-steinberg'
  | 'atkinson'
  | 'sierra-3'
  | 'sierra-2'
  | 'sierra-lite'
  | 'stucki'
  | 'jjn'
  | 'burkes'
  | 'fan'
  | 'shiau-fan'
  | 'ostromoukhov'
  // Ordered & Clustered Matrices (12)
  | 'bayer-2x2'
  | 'bayer-4x4'
  | 'bayer-8x8'
  | 'bayer-16x16'
  | 'cluster-4x4'
  | 'cluster-8x8'
  | 'diagonal-4x4'
  | 'diagonal-8x8'
  | 'horizontal-lines'
  | 'vertical-lines'
  | 'crosshatch-8x8'
  | 'spiral-dot'
  // Blue Noise & Stochastic (5)
  | 'blue-noise'
  | 'void-cluster'
  | 'white-noise'
  | 'gaussian-noise'
  | 'interleaved-gradient'
  // Algorithmic & Space-Filling (5)
  | 'halftone-dot'
  | 'dot-diffusion'
  | 'hilbert'
  | 'peano'
  | 'r-sequence'
  // Modulation & Generative (9)
  | 'rutt-etra'
  | 'scanline-shift'
  | 'sine-drift'
  | 'glitch-displacement'
  | 'threshold-mod'
  | 'phase-modulation'
  | 'bytewave'
  | 'concentric-rings'
  | 'cellular-circuit';
