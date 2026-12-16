/**
 * Inspector control rows.
 *
 * Every row owns its coalesce handling (§7.1: a slider drag is one undo step).
 * The row calls `endCoalesce()` when the gesture ends — pointerup, pointercancel,
 * focusout or keyup — and the caller passes a `coalesceKey` that is stable for the
 * control, so consecutive edits inside one gesture merge and the next gesture
 * starts a new undo step.
 *
 * The point is that a section file only names its label, its range and what to
 * write: no key handling and no layout noise repeated twenty times.
 */

import React from 'react';

import { useDocumentStore } from '../store/documentStore';
import {
  DeferredColorInput,
  NumberInput,
  PrecisionSlider,
  ToggleSwitch,
} from '../widgets/controlPrimitives';
import { colorToHex, hexToColor } from './colorHex';
import type { Color } from '../../core/document/types';

/** Props that close the open coalesce run. Spread them on the row element. */
export function useGestureEnd(): {
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onBlur: () => void;
  onKeyUp: () => void;
} {
  const store = useDocumentStore();
  return React.useMemo(
    () => ({
      onPointerUp: () => store.endCoalesce(),
      onPointerCancel: () => store.endCoalesce(),
      onBlur: () => store.endCoalesce(),
      onKeyUp: () => store.endCoalesce(),
    }),
    [store],
  );
}

export interface RowShellProps {
  label: React.ReactNode;
  /** Shows the label dimmed, for a control that is off (transparent background). */
  muted?: boolean;
  right?: React.ReactNode;
  children?: React.ReactNode;
}

export const RowShell: React.FC<RowShellProps> = ({ label, muted = false, right, children }) => {
  const gesture = useGestureEnd();
  return (
    <div className="control-row rework-row" {...gesture}>
      <span className={`control-label${muted ? ' is-muted' : ''}`}>{label}</span>
      {children}
      {right}
    </div>
  );
};

export const SliderRow: React.FC<{
  label: React.ReactNode;
  value: number;
  min: number;
  max: number;
  /** Range the number field accepts, when wider than the track. */
  hardMin?: number;
  hardMax?: number;
  step?: number;
  resetTo?: number;
  muted?: boolean;
  right?: React.ReactNode;
  onChange: (value: number) => void;
}> = ({ label, value, min, max, hardMin, hardMax, step = 1, resetTo, muted, right, onChange }) => (
  <RowShell label={label} muted={muted} right={right}>
    <PrecisionSlider
      value={value}
      sliderMin={min}
      sliderMax={max}
      hardMin={hardMin}
      hardMax={hardMax}
      step={step}
      resetTo={resetTo}
      onChange={onChange}
    />
  </RowShell>
);

/**
 * A slider whose track is logarithmic: `columns` runs 4–1000, and a linear track
 * would spend nine tenths of its length above 100 columns (rework-plan.md §4.3).
 *
 * `hardMax` lets the number field go past the track, the way `PrecisionSlider`
 * does: the thumb then stays at the end of the track.
 */
export const LogSliderRow: React.FC<{
  label: React.ReactNode;
  value: number;
  min: number;
  max: number;
  /** Largest value the number field accepts. Defaults to `max`. */
  hardMax?: number;
  step?: number;
  onChange: (value: number) => void;
}> = ({ label, value, min, max, hardMax = max, step = 1, onChange }) => {
  const span = Math.log(max / min);
  const shown = Math.round(Math.min(Math.max(max, hardMax), Math.max(min, value)));
  const safe = Math.min(max, Math.max(min, value));
  const position = span > 0 ? Math.log(safe / min) / span : 0;
  const fillPct = Math.max(0, Math.min(100, position * 100));

  return (
    <RowShell label={label}>
      <div className="control-input-wrapper">
        <input
          type="range"
          className="range-slider"
          min={0}
          max={1}
          step={0.001}
          value={position}
          style={{ '--slider-pct': `${fillPct}%` } as React.CSSProperties}
          onChange={(e) => {
            const t = parseFloat(e.target.value);
            onChange(Math.round(min * Math.pow(max / min, t)));
          }}
          title={`${shown} across`}
        />
        <NumberInput value={shown} min={min} max={Math.max(max, hardMax)} step={step} onChange={onChange} />
      </div>
    </RowShell>
  );
};

export const ColorRow: React.FC<{
  label: React.ReactNode;
  value: Color;
  muted?: boolean;
  right?: React.ReactNode;
  onChange: (value: Color) => void;
}> = ({ label, value, muted, right, onChange }) => (
  <RowShell label={label} muted={muted} right={right}>
    <div className="control-input-wrapper">
      <DeferredColorInput
        value={colorToHex(value)}
        hexFieldWidth="72px"
        onChange={(hex) => onChange(hexToColor(hex, value.a))}
      />
    </div>
  </RowShell>
);

export const ToggleRow: React.FC<{
  label: React.ReactNode;
  checked: boolean;
  title?: string;
  right?: React.ReactNode;
  onChange: (checked: boolean) => void;
}> = ({ label, checked, title, right, onChange }) => (
  <RowShell label={label} right={right}>
    <ToggleSwitch checked={checked} onChange={onChange} title={title} />
  </RowShell>
);

export interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  title?: string;
}

export function ChoiceRow<T extends string>({
  label,
  value,
  options,
  right,
  onChange,
}: {
  label?: React.ReactNode;
  value: T;
  options: readonly ChoiceOption<T>[];
  right?: React.ReactNode;
  onChange: (value: T) => void;
}): React.ReactElement {
  const buttons = (
    <div className="btn-group rework-choice">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={`btn btn-sm${option.value === value ? ' active' : ''}`}
          title={option.title ?? option.label}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );

  if (label === undefined) {
    return (
      <div className="control-row rework-row">
        {buttons}
        {right}
      </div>
    );
  }

  return (
    <RowShell label={label} right={right}>
      {buttons}
    </RowShell>
  );
}

/**
 * A seed with a shuffle button. The reshuffle draws a new seed instead of nudging
 * the old one, so two shuffles in a row cannot walk back to the same pattern.
 */
export const SeedRow: React.FC<{
  label: React.ReactNode;
  value: number;
  onChange: (value: number) => void;
}> = ({ label, value, onChange }) => (
  <RowShell label={label}>
    <div className="control-input-wrapper rework-seed">
      <NumberInput value={value} min={0} max={999999} step={1} onChange={onChange} />
      <button
        type="button"
        className="btn btn-sm"
        title="New seed: a different pattern from the same settings"
        onClick={() => onChange(Math.floor(Math.random() * 100000))}
      >
        Shuffle
      </button>
    </div>
  </RowShell>
);

/** Static text under a control: units, hints, "custom formula", errors. */
export const Hint: React.FC<{ children: React.ReactNode; tone?: 'muted' | 'warn' }> = ({
  children,
  tone = 'muted',
}) => <p className={`rework-hint${tone === 'warn' ? ' is-warn' : ''}`}>{children}</p>;
