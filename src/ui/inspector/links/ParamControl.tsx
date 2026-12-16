/**
 * One numeric field of a card (§6): a slider with a number field, or just the number
 * field. Knobbable fields carry a knob button and a right-click menu: "Make this a
 * knob". A field that is a knob shows the knob's name as a chip instead; the chip's
 * menu has "Unlink from knob", which puts the current value back.
 */

import React, { useEffect, useRef, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';

import type { Knob } from '../../../core/document/types';
import type { ParamValue } from '../../../core/expr/chainTypes';
import { NumberInput, PrecisionSlider } from '../../widgets/controlPrimitives';
import { useGestureEnd } from '../controlKit';
import type { WriteOpts } from './chainContext';
import { knobIdOf, makeKnob, resolveParam } from './linkModel';

export interface ParamControlProps {
  label: string;
  value: ParamValue;
  min: number;
  max: number;
  step: number;
  unit?: string;
  knobbable: boolean;
  /** The range a knob made here starts with. Defaults to the field's range. */
  knobMin?: number;
  knobMax?: number;
  knobs: readonly Knob[];
  /** Show the slider next to the number field. */
  slider?: boolean;
  /** Stable per field: drags with the same key merge into one undo step. */
  coalesceKey: string;
  /** Hide the label (the card says what the field is). */
  bare?: boolean;
  onSet: (value: ParamValue, opts?: WriteOpts) => void;
}

const FieldMenu: React.FC<{
  knob: Knob | null;
  onMake: () => void;
  onUnlink: () => void;
  onClose: () => void;
}> = ({ knob, onMake, onUnlink, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button')?.focus();
    const onDown = (event: PointerEvent): void => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="rl-menu"
      role="menu"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {knob ? (
        <button type="button" role="menuitem" className="rl-menu-item" onClick={onUnlink}>
          Unlink from knob “{knob.name}”
        </button>
      ) : (
        <button type="button" role="menuitem" className="rl-menu-item" onClick={onMake}>
          Make this a knob
        </button>
      )}
    </div>
  );
};

export const ParamControl: React.FC<ParamControlProps> = ({
  label,
  value,
  min,
  max,
  step,
  unit,
  knobbable,
  knobMin,
  knobMax,
  knobs,
  slider = true,
  coalesceKey,
  bare = false,
  onSet,
}) => {
  const gesture = useGestureEnd();
  const [menuOpen, setMenuOpen] = useState(false);
  const knobId = knobIdOf(value);
  const knob = knobId ? (knobs.find((entry) => entry.id === knobId) ?? null) : null;
  const current = resolveParam(value, knobs);

  const make = (): void => {
    setMenuOpen(false);
    const created = makeKnob(knobs, label, current, {
      min: knobMin ?? min,
      max: knobMax ?? max,
    });
    onSet({ op: 'knob', id: created.id }, { knob: created });
  };
  const unlink = (): void => {
    setMenuOpen(false);
    onSet(current);
  };

  const set = (next: number): void => onSet(next, { coalesceKey });

  return (
    <div
      className={`rl-param${bare ? ' is-bare' : ''}`}
      {...gesture}
      onContextMenu={(event) => {
        if (!knobbable) return;
        event.preventDefault();
        setMenuOpen(true);
      }}
    >
      {!bare && <span className="rl-param-label">{label}</span>}
      {knob || knobId ? (
        <button
          type="button"
          className="rl-chip"
          title={`Linked to the knob “${knob?.name ?? '?'}” (${current}). Click for options.`}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <SlidersHorizontal size={11} aria-hidden />
          <span className="rl-chip-name">{knob?.name ?? 'missing knob'}</span>
          <span className="rl-chip-value">{Number(current.toFixed(3))}</span>
        </button>
      ) : slider ? (
        <PrecisionSlider
          value={current}
          sliderMin={min}
          sliderMax={max}
          hardMin={min}
          hardMax={max}
          step={step}
          unit={unit}
          onChange={set}
        />
      ) : (
        <NumberInput
          value={current}
          min={min}
          max={max}
          step={step}
          unit={unit}
          ariaLabel={bare ? label : undefined}
          onChange={set}
        />
      )}
      {knobbable && !knobId && (
        <button
          type="button"
          className="rl-knob-btn"
          title="Make this a knob: a slider you can move without opening the link"
          aria-label={`Make ${label} a knob`}
          aria-haspopup="menu"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <SlidersHorizontal size={12} />
        </button>
      )}
      {menuOpen && (
        <FieldMenu knob={knobId ? knob : null} onMake={make} onUnlink={unlink} onClose={() => setMenuOpen(false)} />
      )}
    </div>
  );
};
