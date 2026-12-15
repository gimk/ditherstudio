/**
 * The quantize stage under a Level 1 link (§5.1, §6): none, `steps` or `dither`.
 *
 * One control, used in three places — a linked number row, a gradient colour row
 * and a derived channel definition — because it is the same stage in all three.
 * It sits between the source and the output range, so what the user sees here is
 * what `map(...)` maps: quantize the tone, then remap it to the property's units.
 *
 * `levels` defaults to the number of items in the ordered set. For glyphs that is
 * the count of the current characters, which makes "one dither level per glyph"
 * the zero-configuration case and the only one that survives a change of charset.
 * The count is clamped to the 2–64 range of the control, so a forty-glyph charset
 * and a four-glyph one both start somewhere useful.
 */

import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

import { DitherAlgorithmPicker } from '../widgets/DitherAlgorithmPicker';
import { DitherParamControls } from '../widgets/DitherParamControls';
import { NumberInput } from '../widgets/controlPrimitives';
import {
  QUANTIZE_LIMITS,
  type DitherQuantize,
  type Quantize,
  type StepsQuantize,
} from '../../core/expr/links';
import type { DitherAlgorithm, DitherParams } from '../../core/dither/types';
import { RowShell, Hint } from './controlKit';

/** Levels inside the control's range, rounded: a level count is a whole number. */
export function clampLevels(levels: number): number {
  const { min, max } = QUANTIZE_LIMITS.steps;
  if (!Number.isFinite(levels)) return min;
  return Math.max(min, Math.min(max, Math.round(levels)));
}

/** A steps stage at `levels`. */
export function makeSteps(levels: number): StepsQuantize {
  return { kind: 'steps', n: clampLevels(levels) };
}

/** A dither stage at `levels`, with the default algorithm and no tuning. */
export function makeDither(levels: number, algorithm: DitherAlgorithm = QUANTIZE_LIMITS.dither.algorithm): DitherQuantize {
  return { kind: 'dither', algorithm, levels: clampLevels(levels), params: {} };
}

type Mode = 'none' | 'steps' | 'dither';

const quantizeMode = (quantize: Quantize | undefined): Mode =>
  quantize === undefined ? 'none' : quantize.kind;

export interface QuantizeRowProps {
  /** The stage the link carries now, from `readLink(...).quantize`. */
  quantize: Quantize | undefined;
  /** Levels a new stage starts at: the item count of the set, clamped. */
  defaultLevels: number;
  onChange: (next: Quantize | undefined, coalesceKey?: string) => void;
}

export const QuantizeRow: React.FC<QuantizeRowProps> = ({
  quantize,
  defaultLevels,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const [paramsOpen, setParamsOpen] = useState(false);
  const mode = quantizeMode(quantize);

  const chooseMode = (next: Mode): void => {
    if (next === 'none') {
      onChange(undefined);
      setOpen(false);
      return;
    }
    // Keep what the other mode was set to, so flipping between Steps and Dither to
    // compare two looks does not throw away the level count each time.
    if (next === 'steps') onChange(quantize?.kind === 'steps' ? quantize : makeSteps(defaultLevels));
    else onChange(quantize?.kind === 'dither' ? quantize : makeDither(defaultLevels));
    setOpen(true);
  };

  const setLevels = (levels: number, coalesceKey: string): void => {
    if (!quantize) return;
    if (quantize.kind === 'steps') onChange(makeSteps(levels), coalesceKey);
    else onChange({ ...quantize, levels: clampLevels(levels) }, coalesceKey);
  };

  const setAlgorithm = (algorithm: DitherAlgorithm): void => {
    if (!quantize || quantize.kind !== 'dither') onChange(makeDither(defaultLevels, algorithm));
    else onChange({ ...quantize, algorithm });
  };

  const setParams = (params: DitherParams): void => {
    if (!quantize || quantize.kind !== 'dither') return;
    onChange({ ...quantize, params });
  };

  const levels = quantize ? (quantize.kind === 'steps' ? quantize.n : quantize.levels) : defaultLevels;
  const limits = QUANTIZE_LIMITS.steps;

  return (
    <div className="rework-quantize">
      <RowShell
        label="Quantize"
        right={
          <button
            type="button"
            className="btn btn-sm rework-icon-btn"
            title={open ? 'Hide the quantize settings' : 'Show the quantize settings'}
            aria-expanded={open}
            onClick={() => setOpen((current) => !current)}
          >
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        }
      >
        <div className="btn-group rework-choice">
          {(['none', 'steps', 'dither'] as const).map((option) => (
            <button
              key={option}
              type="button"
              className={`btn btn-sm${mode === option ? ' active' : ''}`}
              aria-pressed={mode === option}
              title={
                option === 'none'
                  ? 'Use the source as it is'
                  : option === 'steps'
                    ? 'Posterize the source into a few flat levels'
                    : 'Dither the source into levels, using the cell neighbours'
              }
              onClick={() => chooseMode(option)}
            >
              {option === 'none' ? 'NONE' : option === 'steps' ? 'STEPS' : 'DITHER'}
            </button>
          ))}
        </div>
      </RowShell>

      {open && quantize && (
        <div className="rework-quantize-body">
          {quantize.kind === 'dither' && (
            <>
              <DitherAlgorithmPicker value={quantize.algorithm} onChange={setAlgorithm} compact />
              <RowShell label="Levels">
                <div className="rework-range">
                  <NumberInput
                    value={quantize.levels}
                    min={limits.min}
                    max={limits.max}
                    step={1}
                    onChange={(next) => setLevels(next, 'quantize.levels')}
                  />
                  <span className="rework-unit">{quantize.levels} tones</span>
                </div>
              </RowShell>
              <RowShell label="Tuning">
                <button
                  type="button"
                  className="btn btn-sm"
                  title="Mask strength, scale, angle, seed and serpentine for this algorithm"
                  aria-expanded={paramsOpen}
                  onClick={() => setParamsOpen((current) => !current)}
                >
                  {paramsOpen ? 'HIDE' : 'PARAMS'}
                </button>
              </RowShell>
              {paramsOpen && (
                <div className="rework-quantize-params">
                  <DitherParamControls
                    algorithm={quantize.algorithm}
                    params={quantize.params}
                    onChange={setParams}
                    embedded
                  />
                </div>
              )}
            </>
          )}

          {quantize.kind === 'steps' && (
            <RowShell label="Steps">
              <div className="rework-range">
                <NumberInput
                  value={quantize.n}
                  min={limits.min}
                  max={limits.max}
                  step={1}
                  onChange={(next) => setLevels(next, 'quantize.n')}
                />
                <span className="rework-unit">{quantize.n} flat levels</span>
              </div>
            </RowShell>
          )}

          <Hint>
            {levels} tones{quantize.kind === 'dither' ? ', spread across neighbouring cells' : ''}.
            The range under it still maps 0 → 1 to the property.
          </Hint>
        </div>
      )}
    </div>
  );
};
