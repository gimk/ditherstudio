/**
 * UI metadata for the step catalog and the source picker (rework-plan.md §6).
 *
 * Plain data only — no React, no DOM — so the inspector, the mobile layout and the
 * tests can all read the same words. Every name and description here is written for
 * someone who has never opened a chain before: short, concrete, and about what the
 * user sees on the canvas (§6, "+ Add step" with a one-line description).
 *
 * The numeric bounds live next to the control that uses them. `dither` reuses
 * `DITHER_PARAM_SPECS` from ditherAlgorithms.ts instead of copying it, so a change
 * to a dither parameter reaches this picker without an edit.
 */

import type { ChainSource, CombineMode, Step, StepKind } from './chainTypes';
import type { ChannelId } from '../document/types';
import { DITHER_PARAM_SPECS } from '../dither/ditherAlgorithms';
import { newUid } from './chain';

/* -------------------------------------------------------------------------- */
/* Steps                                                                      */
/* -------------------------------------------------------------------------- */

/** One numeric field of a step: what a slider shows, and what a knob can replace. */
export interface ParamInfo {
  key: string;
  /** Plain-language field name, e.g. 'Levels'. */
  label: string;
  min: number;
  max: number;
  step: number;
  /** Unit suffix for the readout: '×', '°', 'cells'… */
  unit?: string;
  /** True when this field may be replaced by a knob (§6, "Make this a knob"). */
  knobbable: boolean;
}

export type StepCategory = 'Tone' | 'Quantize' | 'Combine' | 'Space' | 'Range';

export interface StepInfo {
  kind: StepKind;
  /** Plain name, e.g. 'Invert'. */
  name: string;
  /** One line, plain language, e.g. 'Flip light and dark: 0 becomes 1.' */
  description: string;
  category: StepCategory;
  /** A lucide-react icon name, e.g. 'FlipHorizontal2'. */
  icon: string;
  /** The numeric fields of this step, in the order the card shows them. */
  params: ParamInfo[];
  /** A fresh step with usable defaults, ready to insert in a chain. */
  make(): Step;
}

const KNOB = true;

/** The six tuning fields of a dither, as `ParamInfo`, from the dither registry. */
function ditherParamInfos(): ParamInfo[] {
  const keys = ['intensity', 'scale', 'angle', 'frequency', 'seed'] as const;
  return keys.map((key) => {
    const spec = DITHER_PARAM_SPECS[key];
    const info: ParamInfo = {
      key,
      label: spec.label,
      min: spec.min,
      max: spec.max,
      step: spec.step,
      knobbable: KNOB,
    };
    if (spec.unit !== undefined) info.unit = spec.unit;
    return info;
  });
}

/** The second input a new combination starts with: the brightness channel, no steps. */
function brightnessSource(): ChainSource {
  return { kind: 'channel', id: 'brightness' };
}

export const STEP_CATALOG: StepInfo[] = [
  {
    kind: 'invert',
    name: 'Invert',
    description: 'Flip light and dark: 0 becomes 1.',
    category: 'Tone',
    icon: 'FlipHorizontal2',
    params: [],
    make: () => ({ uid: newUid(), kind: 'invert' }),
  },
  {
    kind: 'remap',
    name: 'Remap range',
    description: 'Stretch one part of the range over another.',
    category: 'Range',
    icon: 'Scaling',
    params: [
      { key: 'inLo', label: 'From', min: 0, max: 1, step: 0.01, knobbable: KNOB },
      { key: 'inHi', label: 'To', min: 0, max: 1, step: 0.01, knobbable: KNOB },
      { key: 'outLo', label: 'Becomes', min: 0, max: 4, step: 0.01, knobbable: KNOB },
      { key: 'outHi', label: 'Becomes', min: 0, max: 4, step: 0.01, knobbable: KNOB },
    ],
    // Not the neutral 0–1 → 0–1: a step that changes nothing is invisible on the
    // canvas, and a neutral remap is the one chain shape an output range cannot be
    // told apart from (see chain.ts, "and the one documented exception").
    make: () => ({ uid: newUid(), kind: 'remap', inLo: 0.2, inHi: 0.8, outLo: 0, outHi: 1 }),
  },
  {
    kind: 'curve',
    name: 'Curve',
    description: 'Bend the values with a curve you draw.',
    category: 'Tone',
    icon: 'Spline',
    params: [],
    make: () => ({
      uid: newUid(),
      kind: 'curve',
      points: [
        [0, 0],
        [0.5, 0.5],
        [1, 1],
      ],
    }),
  },
  {
    kind: 'contrast',
    name: 'Contrast',
    description: 'Push light and dark apart, or pull them together.',
    category: 'Tone',
    icon: 'Contrast',
    params: [{ key: 'amount', label: 'Amount', min: -1, max: 1, step: 0.01, knobbable: KNOB }],
    make: () => ({ uid: newUid(), kind: 'contrast', amount: 0 }),
  },
  {
    kind: 'gamma',
    name: 'Gamma',
    description: 'Brighten or darken the middle without moving the ends.',
    category: 'Tone',
    icon: 'SunMedium',
    params: [{ key: 'g', label: 'Gamma', min: 0.1, max: 10, step: 0.05, knobbable: KNOB }],
    make: () => ({ uid: newUid(), kind: 'gamma', g: 1 }),
  },
  {
    kind: 'steps',
    name: 'Steps',
    description: 'Squash the values into a few even levels.',
    category: 'Quantize',
    icon: 'Rows3',
    params: [{ key: 'n', label: 'Levels', min: 2, max: 64, step: 1, knobbable: KNOB }],
    make: () => ({ uid: newUid(), kind: 'steps', n: 4 }),
  },
  {
    kind: 'dither',
    name: 'Dither',
    description: 'Trade exact values for a texture of dots.',
    category: 'Quantize',
    icon: 'Grid2x2',
    params: [{ key: 'levels', label: 'Levels', min: 2, max: 64, step: 1, knobbable: KNOB }, ...ditherParamInfos()],
    make: () => ({
      uid: newUid(),
      kind: 'dither',
      algorithm: 'atkinson',
      levels: 4,
      params: {},
    }),
  },
  {
    kind: 'smooth',
    name: 'Smooth with neighbours',
    description: 'Average each cell with the ones around it.',
    category: 'Space',
    icon: 'Droplets',
    params: [{ key: 'radius', label: 'Radius', min: 1, max: 16, step: 1, unit: 'cells', knobbable: KNOB }],
    make: () => ({ uid: newUid(), kind: 'smooth', radius: 1 }),
  },
  {
    kind: 'clamp',
    name: 'Clamp',
    description: 'Keep the values between a lowest and a highest.',
    category: 'Range',
    icon: 'Shrink',
    params: [
      { key: 'lo', label: 'Lowest', min: 0, max: 1, step: 0.01, knobbable: KNOB },
      { key: 'hi', label: 'Highest', min: 0, max: 1, step: 0.01, knobbable: KNOB },
    ],
    make: () => ({ uid: newUid(), kind: 'clamp', lo: 0, hi: 1 }),
  },
  {
    kind: 'combine',
    name: 'Combine',
    description: 'Mix this chain with a second one.',
    category: 'Combine',
    icon: 'Combine',
    params: [{ key: 'amount', label: 'Blend', min: 0, max: 1, step: 0.01, knobbable: KNOB }],
    make: () => ({
      uid: newUid(),
      kind: 'combine',
      mode: 'multiply',
      other: { source: brightnessSource(), steps: [], output: { kind: 'direct' } },
    }),
  },
];

const STEP_BY_KIND = new Map<StepKind, StepInfo>(STEP_CATALOG.map((info) => [info.kind, info]));

/** The catalog entry for a kind. Unknown kinds fall back to the first entry, which never throws. */
export function stepInfo(kind: StepKind): StepInfo {
  const found = STEP_BY_KIND.get(kind);
  if (found) return found;
  const first = STEP_CATALOG[0];
  if (!first) throw new Error('the step catalog is empty');
  return first;
}

/* -------------------------------------------------------------------------- */
/* Sources                                                                    */
/* -------------------------------------------------------------------------- */

export type SourceGroup = 'Light' | 'Color' | 'Structure' | 'Position' | 'Random';

export interface SourceInfo {
  source: ChainSource;
  /** Plain name, e.g. 'Distance to center'. */
  name: string;
  /** One line a non-engineer understands. */
  description: string;
  group: SourceGroup;
}

/**
 * The sources the picker offers: the channels this build computes, and nothing
 * else. `detail`, `edge`, `edgeAngle`, `noise` and the ink set are declared in §4.5
 * but not implemented, so offering them would link a property to a value that
 * cannot be read yet (channels/compute.ts says so and throws).
 *
 * `coverage` sits under *Structure*: it measures the cell against the image, like
 * the other structure channels, and §6's picker has no separate group for it.
 */
export const SOURCE_CATALOG: SourceInfo[] = [
  {
    source: { kind: 'channel', id: 'brightness' },
    name: 'Brightness',
    description: 'How light the image is in this cell, from black to white.',
    group: 'Light',
  },
  {
    source: { kind: 'channel', id: 'darkness' },
    name: 'Darkness',
    description: 'How dark the cell is: brightness turned around.',
    group: 'Light',
  },
  {
    source: { kind: 'channel', id: 'color' },
    name: 'Color',
    description: 'The colour of the image in this cell.',
    group: 'Color',
  },
  {
    source: { kind: 'channel', id: 'red' },
    name: 'Red',
    description: 'How much red the cell has.',
    group: 'Color',
  },
  {
    source: { kind: 'channel', id: 'green' },
    name: 'Green',
    description: 'How much green the cell has.',
    group: 'Color',
  },
  {
    source: { kind: 'channel', id: 'blue' },
    name: 'Blue',
    description: 'How much blue the cell has.',
    group: 'Color',
  },
  {
    source: { kind: 'channel', id: 'cyan' },
    name: 'Cyan',
    description: 'How much cyan ink the cell needs.',
    group: 'Color',
  },
  {
    source: { kind: 'channel', id: 'magenta' },
    name: 'Magenta',
    description: 'How much magenta ink the cell needs.',
    group: 'Color',
  },
  {
    source: { kind: 'channel', id: 'yellow' },
    name: 'Yellow',
    description: 'How much yellow ink the cell needs.',
    group: 'Color',
  },
  {
    source: { kind: 'channel', id: 'black' },
    name: 'Black (K)',
    description: 'How much black ink the cell needs.',
    group: 'Color',
  },
  {
    source: { kind: 'channel', id: 'alpha' },
    name: 'Alpha',
    description: 'How solid the cell is, from see-through to solid.',
    group: 'Color',
  },
  {
    source: { kind: 'channel', id: 'hue' },
    name: 'Hue',
    description: 'Where the colour sits on the colour wheel.',
    group: 'Color',
  },
  {
    source: { kind: 'channel', id: 'saturation' },
    name: 'Saturation',
    description: 'How colourful the cell is, from grey to vivid.',
    group: 'Color',
  },
  {
    source: { kind: 'channel', id: 'chroma' },
    name: 'Chroma',
    description: 'How strong the colour is, counted as a colour amount.',
    group: 'Color',
  },
  {
    source: { kind: 'channel', id: 'coverage' },
    name: 'Coverage',
    description: 'How much of this cell sits inside the image, from none to all.',
    group: 'Structure',
  },
  {
    source: { kind: 'channel', id: 'x' },
    name: 'X',
    description: 'Where the cell is from left (0) to right (1).',
    group: 'Position',
  },
  {
    source: { kind: 'channel', id: 'y' },
    name: 'Y',
    description: 'Where the cell is from top (0) to bottom (1).',
    group: 'Position',
  },
  {
    source: { kind: 'channel', id: 'row' },
    name: 'Row',
    description: 'Which row the cell is in, from the top.',
    group: 'Position',
  },
  {
    source: { kind: 'channel', id: 'col' },
    name: 'Column',
    description: 'Which column the cell is in, from the left.',
    group: 'Position',
  },
  {
    source: { kind: 'channel', id: 'index' },
    name: 'Index',
    description: 'The number of the cell, counting from the first one drawn.',
    group: 'Position',
  },
  {
    source: { kind: 'channel', id: 'distanceToCenter' },
    name: 'Distance to center',
    description: 'How far the cell is from the middle of the canvas.',
    group: 'Position',
  },
  {
    source: { kind: 'channel', id: 'angleToCenter' },
    name: 'Angle to center',
    description: 'Which way the middle of the canvas is from this cell.',
    group: 'Position',
  },
  {
    source: { kind: 'channel', id: 'random' },
    name: 'Random',
    description: 'A fixed random value per cell: lively, but the same on every redraw.',
    group: 'Random',
  },
];

/** The picker entry for a channel id, or undefined for one this build does not offer. */
export function sourceInfo(id: ChannelId): SourceInfo | undefined {
  return SOURCE_CATALOG.find((entry) => {
    const source = entry.source;
    return source.kind === 'channel' && source.id === id;
  });
}

/* -------------------------------------------------------------------------- */
/* Combinations                                                               */
/* -------------------------------------------------------------------------- */

export interface CombineModeInfo {
  mode: CombineMode;
  /** Plain name, e.g. 'Stronger of'. */
  name: string;
  description: string;
}

export const COMBINE_MODES: CombineModeInfo[] = [
  {
    mode: 'multiply',
    name: 'Multiply',
    description: 'Both must be high: dark wins, so the result is darker than either.',
  },
  {
    mode: 'average',
    name: 'Average',
    description: 'The middle of the two values.',
  },
  {
    mode: 'max',
    name: 'Stronger of',
    description: 'Whichever value is higher, cell by cell.',
  },
  {
    mode: 'min',
    name: 'Weaker of',
    description: 'Whichever value is lower, cell by cell.',
  },
  {
    mode: 'add',
    name: 'Add',
    description: 'The two values added up, so the result is brighter than either.',
  },
  {
    mode: 'subtract',
    name: 'Subtract',
    description: 'The first value minus the second one.',
  },
  {
    mode: 'blend',
    name: 'Blend',
    description: 'A dial from the first value to the second one.',
  },
];

/* -------------------------------------------------------------------------- */
/* Colour outputs                                                             */
/* -------------------------------------------------------------------------- */

export interface ColorOutputInfo {
  kind: 'gradient' | 'palette';
  /** Plain name, e.g. 'Palette'. */
  name: string;
  description: string;
}

/** The two ways a number becomes a colour, as the output card names them. */
export const COLOR_OUTPUTS: Record<'gradient' | 'palette', ColorOutputInfo> = {
  gradient: {
    kind: 'gradient',
    name: 'Gradient',
    description: 'Blends smoothly between the colours by the value: 0 gives the first, 1 the last.',
  },
  palette: {
    kind: 'palette',
    name: 'Palette',
    description: 'Picks one colour from a list by the value: no blending, like a print with few inks.',
  },
};

/** The catalog entry for a combine mode. */
export function combineModeInfo(mode: CombineMode): CombineModeInfo {
  const found = COMBINE_MODES.find((entry) => entry.mode === mode);
  return found ?? COMBINE_MODES[0];
}
