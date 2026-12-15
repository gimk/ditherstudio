/**
 * Adjust section (`rework-plan.md` §4.2): image-level tone and filters, applied
 * to the working image **before** sampling.
 *
 * Everything here writes to `project.adjust` and nothing else. The section never
 * touches the grid, the content or the links, which is the whole point of the
 * stage: a blur means the same thing on a square, hex or scattered grid.
 *
 * Two widgets are not slider rows — the tone curve and the levels editor — and
 * they own a pointer gesture over an SVG rather than over a range input. Their
 * wrapper closes the coalesce run on `pointerup`, so one curve drag is one undo
 * step exactly like one slider drag (`controlKit` does the same for the rows).
 *
 * The picture follows: the engine runs this spec between the working image and
 * sampling, on a copy matched to the grid (§4.2), so the result is visible at every
 * grid and every preset. The histogram next to the levels widget is the **input**
 * one, sent by the engine once per image, which is why auto levels finds the same
 * range whatever the tone controls are doing.
 */

import React from 'react';
import { SlidersHorizontal } from 'lucide-react';

import type { AdjustSpec, LevelsSpec } from '../../core/document/types';
import { isNeutralLevels } from '../../core/adjust/applyAdjust';
import { CollapsibleSection } from '../widgets/CollapsibleSection';
import { CurveEditor } from '../widgets/CurveEditor';
import { LevelsEditor } from '../widgets/LevelsEditor';
import { useUiState } from '../store/appStore';
import { Hint, SliderRow, ToggleRow } from './controlKit';
import { useDocumentSlice, useEndCoalesce, useUpdateProject } from './layerEdit';

type AdjustNumberKey =
  | 'brightness'
  | 'contrast'
  | 'shadows'
  | 'highlights'
  | 'saturation'
  | 'blur'
  | 'sharpen'
  | 'denoise';

interface SliderDef {
  key: AdjustNumberKey;
  label: string;
  min: number;
  max: number;
  step: number;
  /** Shown under the slider, when the number needs a unit or a caveat. */
  hint?: string;
}

/**
 * Tone first, then the filters. On the pixels it is the other way round —
 * filters run before tone — but the tone controls are the ones people reach for,
 * so they come first on screen.
 */
const SLIDERS: readonly SliderDef[] = [
  { key: 'brightness', label: 'Brightness', min: -100, max: 100, step: 1 },
  { key: 'contrast', label: 'Contrast', min: -100, max: 100, step: 1 },
  { key: 'shadows', label: 'Shadows', min: -100, max: 100, step: 1 },
  { key: 'highlights', label: 'Highlights', min: -100, max: 100, step: 1 },
  { key: 'saturation', label: 'Saturation', min: -100, max: 100, step: 1 },
  {
    key: 'blur',
    label: 'Blur',
    min: 0,
    max: 10,
    step: 0.1,
    hint: 'Radius in image pixels at a 1024 px long edge: it scales with the image, so the look survives a change of resolution.',
  },
  { key: 'sharpen', label: 'Sharpen', min: 0, max: 100, step: 1 },
  { key: 'denoise', label: 'Denoise', min: 0, max: 100, step: 1 },
];

/** Which slider belongs to which group on screen. */
const TONE_KEYS: ReadonlyArray<AdjustNumberKey> = [
  'brightness',
  'contrast',
  'shadows',
  'highlights',
  'saturation',
];

const NEUTRAL_LEVELS: LevelsSpec = { black: 0, mid: 128, white: 255 };

/**
 * How many adjustments are on, for the header badge.
 *
 * Counted per control, not per pixel: "3 active" tells a user which of the eight
 * sliders and four extras they have touched since the reset. A tone curve counts
 * once whatever its point count, which is what "the curve is doing something"
 * means to the person who drew it.
 */
export function activeAdjustCount(spec: AdjustSpec): number {
  let count = 0;
  for (const slider of SLIDERS) {
    if ((spec[slider.key] ?? 0) !== 0) count += 1;
  }
  if (spec.invert === true) count += 1;
  if (spec.toneCurve && spec.toneCurve.length >= 2) count += 1;
  if (!isNeutralLevels(spec.levels)) count += 1;
  return count;
}

export const AdjustSection: React.FC = () => {
  const adjust = useDocumentSlice((project) => project.adjust);
  const update = useUpdateProject();
  const endCoalesce = useEndCoalesce();
  const histogram = useUiState((state) => state.imageHistogram);

  const patch = (part: Partial<AdjustSpec>, coalesceKey?: string): void => {
    update(
      (project) => ({ ...project, adjust: { ...project.adjust, ...part } }),
      coalesceKey ? { coalesceKey } : undefined,
    );
  };

  /** One slider. The coalesce key is the control's own, so a drag is one step. */
  const patchNumber = (key: AdjustNumberKey, value: number): void => {
    update((project) => {
      const next: AdjustSpec = { ...project.adjust };
      next[key] = value;
      return { ...project, adjust: next };
    }, { coalesceKey: `adjust.${key}` });
  };

  const reset = (): void => {
    update((project) => ({ ...project, adjust: {} }));
  };

  const sliderRow = (slider: SliderDef): React.ReactElement => (
    <React.Fragment key={slider.key}>
      <SliderRow
        label={slider.label}
        value={adjust[slider.key] ?? 0}
        min={slider.min}
        max={slider.max}
        step={slider.step}
        resetTo={0}
        onChange={(value) => patchNumber(slider.key, value)}
      />
      {slider.hint && <Hint>{slider.hint}</Hint>}
    </React.Fragment>
  );

  const active = activeAdjustCount(adjust);
  const levels = adjust.levels ?? NEUTRAL_LEVELS;

  return (
    <CollapsibleSection
      title="Adjust"
      icon={<SlidersHorizontal size={13} />}
      persistKey="rework-adjust"
      defaultOpen
      badge={active === 0 ? 'neutral' : `${active} active`}
    >
      {SLIDERS.filter((slider) => TONE_KEYS.includes(slider.key)).map(sliderRow)}

      <ToggleRow
        label="Invert"
        checked={adjust.invert === true}
        title="Invert lightness and swap the colour axes"
        onChange={(checked) => patch({ invert: checked })}
      />

      <div className="tonal-subheading">
        <span>Tone curve</span>
      </div>
      <div onPointerUp={endCoalesce} onPointerCancel={endCoalesce}>
        <CurveEditor
          points={adjust.toneCurve}
          onChange={(points) => patch({ toneCurve: points }, 'adjust.toneCurve')}
        />
      </div>

      <div onPointerUp={endCoalesce} onPointerCancel={endCoalesce}>
        <LevelsEditor
          value={levels}
          histogram={histogram}
          onChange={(value) => patch({ levels: value }, 'adjust.levels')}
        />
      </div>
      {!histogram && <Hint>No histogram yet: the engine fills it once an image is loaded.</Hint>}

      <div className="tonal-subheading">
        <span>Filters</span>
      </div>
      {SLIDERS.filter((slider) => !TONE_KEYS.includes(slider.key)).map(sliderRow)}

      <div className="control-row rework-row">
        <span className="control-label">Everything</span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={reset}
          disabled={active === 0}
          title="Turn off every tone control, the curve, the levels and the filters"
        >
          RESET ADJUST
        </button>
      </div>
    </CollapsibleSection>
  );
};
