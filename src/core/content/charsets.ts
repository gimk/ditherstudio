export interface CharsetOption {
  id: string;
  name: string;
  chars: string;
}

/**
 * Density ramps, ordered dark to light.
 *
 * Every glyph must have the same advance width as ASCII in the terminal font
 * stack, otherwise the character grid shears apart. Block Elements, Geometric
 * Shapes and Braille all measure a full cell in JuliaMono and are safe; CJK,
 * emoji and half-width katakana are not. Measure with canvas measureText
 * against 'M' before adding anything outside those ranges.
 */
export const CHARSETS: CharsetOption[] = [
  { id: 'standard', name: 'Classic Density', chars: ' .:-=+*#%@' },
  { id: 'dense', name: 'Dense ASCII', chars: ' .`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$' },
  { id: 'blocks', name: 'Shading Blocks', chars: ' ░▒▓█' },
  { id: 'matrix', name: 'Matrix / Binary', chars: ' 010101' },
  { id: 'minimal', name: 'Minimal Dot Ramp', chars: ' ·:oO@' },
  { id: 'math', name: 'Math Operators', chars: ' ·-+=*#%' },
  { id: 'braille', name: 'Braille Pattern', chars: ' ⠁⠃⠇⠗⠷⠿' },
  { id: 'contrast', name: 'High Contrast', chars: '  ..::##@@' },

  // --- Block Elements ---
  // Eighth-block ramps are the smoothest tonal sets available in a monospace
  // grid: nine evenly spaced coverage steps from empty to solid.
  { id: 'blocks-v', name: 'Vertical Fill', chars: ' ▁▂▃▄▅▆▇█' },
  { id: 'blocks-h', name: 'Horizontal Fill', chars: ' ▏▎▍▌▋▊▉█' },
  { id: 'blocks-mixed', name: 'Block Density', chars: ' ·▫□▪■▓█' },

  // --- Symbols ---
  // Ordered by ink coverage, not by codepoint: outlined shapes read lighter
  // than filled ones of the same size.
  { id: 'circles', name: 'Dot Circles', chars: ' .·∘○◉●' },
  { id: 'geometric', name: 'Geometric Phases', chars: ' ·○◔◑◕●' },
  // Uses strictly 6-dot Braille (up to U+283F) to avoid row-4 dot-7/8 vertical bleed into the row below
  { id: 'braille-dense', name: 'Braille Density', chars: ' ⠁⠂⠄⠃⠉⠅⠇⠋⠍⠏⠛⠟⠷⠿' },

  // --- Quadrants & Micro-Blocks ---
  { id: 'quadrants', name: 'Quadrant Blocks', chars: ' ▖▗▘▝▚▞█' },
  { id: 'box-drawing', name: 'Box & Pipe Matrix', chars: ' ·─│┌┐└┘├┤┬┴┼═║' },

  // --- Typographic ---
  { id: 'punct', name: 'Punctuation Ramp', chars: ' .,:;!|Il1+*#' },

  // --- Stylistic ---
  { id: 'hex', name: 'Hex Rain', chars: ' 0123456789ABCDEF' },
];

/** Id of the preset a new glyph set starts from (§4.6: "Classic Density"). */
export const DEFAULT_CHARSET_ID = 'standard';

/** The preset with this id, or undefined. Recipes and the panel both look one up. */
export function findCharset(id: string): CharsetOption | undefined {
  return CHARSETS.find((option) => option.id === id);
}

/**
 * The characters of a preset, with the default preset standing in for an id this
 * build does not know — a recipe or a saved file from a build with other presets
 * must still produce a usable glyph set.
 */
export function charsetChars(id: string): string {
  return (findCharset(id) ?? findCharset(DEFAULT_CHARSET_ID))?.chars ?? '';
}
