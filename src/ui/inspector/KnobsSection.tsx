/**
 * Knobs section (§6): a short list of named sliders at the top of the inspector,
 * hidden when there are no knobs. Double-click a name to rename; the ⋯ menu edits
 * min/max or deletes the knob (putting its current value back into links).
 */

import React, { useEffect, useRef, useState } from 'react';
import { Sliders, Trash2 } from 'lucide-react';

import type { Knob } from '../../core/document/types';
import { CollapsibleSection } from '../widgets/CollapsibleSection';
import { NumberInput, PrecisionSlider } from '../widgets/controlPrimitives';
import { Hint, useGestureEnd } from './controlKit';
import { useDocumentSlice, useSelectedContentId, useUpdateProject } from './layerEdit';
import { deleteKnob, knobUsage, uniqueKnobName } from './links/linkModel';
import { propertyLabel } from './PropertiesSection';

function knobStep(min: number, max: number): number {
  const span = Math.abs(max - min);
  if (span <= 2) return 0.01;
  if (span <= 20) return 0.1;
  return 1;
}

const KnobRow: React.FC<{
  knob: Knob;
  knobs: readonly Knob[];
  /** What reads this knob, in words: "Size, Rotation, Ink". */
  usedBy: string[];
  onPatch: (patch: Partial<Knob>, coalesceKey?: string) => void;
  onDelete: () => void;
}> = ({ knob, knobs, usedBy, onPatch, onDelete }) => {
  const gesture = useGestureEnd();
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(knob.name);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraftName(knob.name);
  }, [knob.name]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onDown = (event: PointerEvent): void => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [menuOpen]);

  const commitName = (): void => {
    setEditingName(false);
    const trimmed = draftName.trim();
    if (!trimmed || trimmed === knob.name) {
      setDraftName(knob.name);
      return;
    }
    const others = knobs.filter((entry) => entry.id !== knob.id);
    const next = uniqueKnobName(others, trimmed);
    setDraftName(next);
    if (next !== knob.name) onPatch({ name: next });
  };

  const step = knobStep(knob.min, knob.max);

  return (
    <div className="rl-knob-wrap" {...gesture}>
      <div className="control-row rework-row">
        {editingName ? (
          <input
            type="text"
            className="rework-text-field rl-knob-name-input"
            value={draftName}
            autoFocus
            spellCheck={false}
            aria-label={`Rename knob ${knob.name}`}
            onChange={(event) => setDraftName(event.target.value)}
            onBlur={commitName}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commitName();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                setDraftName(knob.name);
                setEditingName(false);
              }
            }}
          />
        ) : (
          <span
            className="control-label rl-knob-label"
            title="Double-click to rename"
            onDoubleClick={() => {
              setDraftName(knob.name);
              setEditingName(true);
            }}
          >
            {knob.name}
          </span>
        )}
        <PrecisionSlider
          value={knob.value}
          sliderMin={knob.min}
          sliderMax={knob.max}
          step={step}
          onChange={(value) => onPatch({ value }, `knob.${knob.id}`)}
        />
        <button
          type="button"
          className="rl-dots"
          title="Knob range and delete"
          aria-label={`Options for knob ${knob.name}`}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          ⋯
        </button>
      </div>
      <p className={`rl-knob-usage${usedBy.length === 0 ? ' is-unused' : ''}`}>
        {usedBy.length > 0 ? `Moves ${usedBy.join(', ')}` : 'Unused'}
      </p>

      {menuOpen && (
        <div
          ref={menuRef}
          className="rl-knob-menu"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setMenuOpen(false);
            }
          }}
        >
          <div className="rl-pair">
            <span className="rl-param-label">Range</span>
            <NumberInput
              value={knob.min}
              step={step}
              onChange={(min) => onPatch({ min: Math.min(min, knob.max) })}
            />
            <span className="rl-arrow">→</span>
            <NumberInput
              value={knob.max}
              step={step}
              onChange={(max) => onPatch({ max: Math.max(max, knob.min) })}
            />
          </div>
          <button
            type="button"
            className="btn btn-sm rl-knob-delete"
            onClick={() => {
              setMenuOpen(false);
              onDelete();
            }}
          >
            <Trash2 size={11} aria-hidden /> Delete knob
          </button>
        </div>
      )}
    </div>
  );
};

/** The knob sliders, without a frame. Knobs appear here when a link or formula creates one. */
export const KnobsControls: React.FC = () => {
  const knobs = useDocumentSlice((project) => project.knobs);
  const project = useDocumentSlice((current) => current);
  const selectedContentId = useSelectedContentId();
  const update = useUpdateProject();

  if (knobs.length === 0) {
    return <Hint>No knobs yet.</Hint>;
  }

  return (
    <>
      {knobs.map((knob) => (
        <KnobRow
          key={knob.id}
          knob={knob}
          knobs={knobs}
          usedBy={(() => {
            const usage = knobUsage(project, knob.id, selectedContentId);
            return [...usage.props.map(propertyLabel), ...usage.channels];
          })()}
          onPatch={(patch, coalesceKey) =>
            update(
              (project) => ({
                ...project,
                knobs: project.knobs.map((entry) =>
                  entry.id === knob.id ? { ...entry, ...patch } : entry,
                ),
              }),
              coalesceKey ? { coalesceKey } : undefined,
            )
          }
          onDelete={() => update((project) => deleteKnob(project, knob.id))}
        />
      ))}
    </>
  );
};

/** The knob sliders in their frame. Renders nothing while there are no knobs. */
export const KnobsSection: React.FC = () => {
  const knobs = useDocumentSlice((project) => project.knobs);
  if (knobs.length === 0) return null;
  return (
    <CollapsibleSection
      title="Knobs"
      icon={<Sliders size={13} />}
      persistKey="rework-knobs"
      defaultOpen
      badge={`${knobs.length}`}
    >
      <KnobsControls />
    </CollapsibleSection>
  );
};
