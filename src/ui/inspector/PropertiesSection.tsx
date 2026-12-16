/**
 * Properties section (§4.6, §4.7, §6) — choice (for set content), size, color,
 * rotation, opacity. Phase 4 adds tint for image content: the amount an image is
 * mixed towards the colour, and "Tint color" for that colour.
 *
 * A constant row has its control and a link button (Level 1). A linked row shows
 * a one-line summary of its chain; clicking the summary opens the inline chain and
 * formula editor (Level 2 & 3). Only one link editor is open at a time.
 */

import React, { useMemo, useState } from 'react';
import { Link2 } from 'lucide-react';

import { CollapsibleSection } from '../widgets/CollapsibleSection';
import type { Color, Expr, Layer, PropertyId, PropValue } from '../../core/document/types';
import { defaultChainFor, fromChain } from '../../core/expr/chain';
import type { ChainSource } from '../../core/expr/chainTypes';
import { WHITE } from '../../core/expr/links';
import { ColorRow, Hint, SliderRow } from './controlKit';
import { useDocumentSlice, useLayer, useUpdateLayer, useUpdateProject } from './layerEdit';
import { ChainEditor } from './links/ChainEditor';
import { useOpenEditor, type WriteOpts } from './links/chainContext';
import { LinkSummary } from './links/LinkSummary';
import type { NameLookup, OutputSpec } from './links/linkModel';
import { SourcePicker } from './links/SourcePicker';

interface PropDef {
  prop: PropertyId;
  label: string;
  /** What the row is called when the content is a glyph set (§4.6). */
  setLabel?: string;
  kind: 'number' | 'color';
  /** Constant control range, in the property's units. */
  min: number;
  max: number;
  step: number;
  /** Range the linked output fields accept: wider than the constant track. */
  linkMin: number;
  linkMax: number;
  unit: string;
  hint: string;
  /** Only shown when the content is a set with an order to choose from. */
  needsSet?: boolean;
  /** What the row is called when the content is an image set (§4.6). */
  imageLabel?: string;
  /** Hint for an image set, where the plain hint would not fit. */
  imageHint?: string;
  /** Only shown for image content. */
  imagesOnly?: boolean;
}

const DEFS: PropDef[] = [
  {
    prop: 'choice',
    label: 'Choice',
    setLabel: 'Glyph',
    kind: 'number',
    min: 0,
    max: 1,
    step: 0.001,
    linkMin: 0,
    linkMax: 1,
    unit: '',
    hint: 'Which item of the set: 0 is the first, 1 the last. The set order is set in Content.',
    needsSet: true,
    imageLabel: 'Image',
  },
  {
    prop: 'size',
    label: 'Size',
    kind: 'number',
    min: 0,
    max: 3,
    step: 0.01,
    linkMin: 0,
    linkMax: 5,
    unit: '×',
    hint: 'A multiple of the cell. 1 fills the cell, above 1 overlaps the neighbours.',
  },
  {
    prop: 'color',
    label: 'Color',
    kind: 'color',
    min: 0,
    max: 1,
    step: 1,
    linkMin: 0,
    linkMax: 1,
    unit: '',
    hint: 'Fill colour of the shape. From a number channel it goes through a gradient.',
    imageLabel: 'Tint color',
    imageHint: 'The colour each image is mixed towards, by Tint. It has no effect at Tint 0.',
  },
  {
    prop: 'tintAmount',
    label: 'Tint',
    kind: 'number',
    min: 0,
    max: 1,
    step: 0.01,
    linkMin: 0,
    linkMax: 1,
    unit: '',
    hint: 'Mixes each image towards Color: 0 keeps the image, 1 is flat colour.',
    imagesOnly: true,
  },
  {
    prop: 'rotation',
    label: 'Rotation',
    kind: 'number',
    min: -180,
    max: 180,
    step: 1,
    linkMin: -720,
    linkMax: 720,
    unit: '°',
    hint: 'Degrees, added to the cell angle.',
  },
  {
    prop: 'opacity',
    label: 'Opacity',
    kind: 'number',
    min: 0,
    max: 1,
    step: 0.01,
    linkMin: 0,
    linkMax: 1,
    unit: '',
    hint: '0 is invisible, 1 is solid.',
  },
];

const DEFAULT_CONST: Record<string, number | Color> = {
  choice: 0,
  size: 1,
  rotation: 0,
  opacity: 1,
  color: WHITE,
  tintAmount: 0,
};

const LinkButton: React.FC<{ title: string; onClick: () => void }> = ({ title, onClick }) => (
  <button type="button" className="btn btn-sm rework-icon-btn" title={title} onClick={onClick}>
    <Link2 size={12} />
  </button>
);

const PropertyRow: React.FC<{
  def: PropDef;
  names: NameLookup;
  label: string;
  /** Shown as a tooltip on the row, so the hint is there without taking space. */
  hint: string;
}> = ({ def, names, label, hint }) => {
  const layer = useLayer();
  const updateLayer = useUpdateLayer();
  const updateProject = useUpdateProject();
  const { openKey, setOpenKey } = useOpenEditor();
  const [pickerOpen, setPickerOpen] = useState(false);

  const editorKey = `prop:${def.prop}`;
  const expanded = openKey === editorKey;

  const value: PropValue | undefined = layer.props[def.prop];
  const expr: Expr | null = value && value.kind === 'link' ? value.expr : null;

  const spec: OutputSpec | null = useMemo(
    () =>
      def.kind === 'number'
        ? {
            label,
            unit: def.unit,
            min: def.linkMin,
            max: def.linkMax,
            step: def.step,
            knobMin: def.min,
            knobMax: def.max,
          }
        : null,
    [def, label],
  );

  const setConstant = (next: number | Color, coalesceKey?: string): void => {
    updateLayer(
      (current) => ({
        ...current,
        props: { ...current.props, [def.prop]: { kind: 'const', value: next } },
      }),
      coalesceKey ? { coalesceKey } : undefined,
    );
  };

  const commitLink = (next: Expr | null, opts?: WriteOpts): void => {
    updateProject(
      (project) => ({
        ...project,
        knobs: opts?.knob ? [...project.knobs, opts.knob] : project.knobs,
        layers: project.layers.map((entry, index) => {
          if (index !== 0) return entry;
          const props = { ...entry.props };
          if (next === null) delete props[def.prop];
          else props[def.prop] = { kind: 'link', expr: next };
          return { ...entry, props };
        }),
      }),
      opts?.coalesceKey ? { coalesceKey: opts.coalesceKey } : undefined,
    );
  };

  const onPickSource = (source: ChainSource): void => {
    setPickerOpen(false);
    commitLink(fromChain(defaultChainFor(def.prop, source)));
  };

  if (!expr) {
    const constant = value && value.kind === 'const' ? value.value : DEFAULT_CONST[def.prop];
    const linkButton = (
      <LinkButton
        title={`Drive ${label.toLowerCase()} from a source`}
        onClick={() => setPickerOpen((open) => !open)}
      />
    );
    return (
      <div className="rework-prop" title={hint}>
        {def.kind === 'color' ? (
          <ColorRow
            label={label}
            value={typeof constant === 'object' ? constant : (DEFAULT_CONST[def.prop] as Color)}
            right={linkButton}
            onChange={(color) => setConstant(color, `prop.${def.prop}`)}
          />
        ) : (
          <SliderRow
            label={label}
            value={typeof constant === 'number' ? constant : 1}
            min={def.min}
            max={def.max}
            hardMin={def.linkMin}
            hardMax={def.linkMax}
            step={def.step}
            resetTo={typeof DEFAULT_CONST[def.prop] === 'number' ? (DEFAULT_CONST[def.prop] as number) : 0}
            right={linkButton}
            onChange={(next) => setConstant(next, `prop.${def.prop}`)}
          />
        )}
        {pickerOpen && (
          <SourcePicker
            title={`Link ${label.toLowerCase()} to`}
            colorAllowed={def.kind === 'color'}
            derived={names.derived}
            knobs={names.knobs}
            excludeDerivedIds={[]}
            onPick={onPickSource}
            onClose={() => setPickerOpen(false)}
          />
        )}
      </div>
    );
  }

  return (
    <div className="rework-prop" title={hint}>
      {/* Linked: the label on its own line, the summary at full width under it. */}
      <div className="control-row rework-row rl-linked-row">
        <span className="control-label">{label}</span>
        <LinkSummary
          expr={expr}
          names={names}
          unit={def.unit}
          expanded={expanded}
          onToggle={() => setOpenKey(expanded ? null : editorKey)}
        />
      </div>
      {expanded && (
        <ChainEditor
          target={def.prop}
          expr={expr}
          spec={spec}
          onCommit={(nextExpr, opts) => commitLink(nextExpr, opts)}
          onUnlink={() => {
            if (expanded) setOpenKey(null);
            commitLink(null);
          }}
          onClose={() => setOpenKey(null)}
        />
      )}
    </div>
  );
};

/** True when the content is a set, so "which one" is a real question (§4.6). */
function isSetContent(content: { type: string }): boolean {
  return content.type === 'glyphs' || content.type === 'shapeSet' || content.type === 'images';
}

/**
 * Whether a row applies to the content. An image set picks by colour unless the
 * pick is "by choice" (§4.7), so Choice only shows then; Tint shows only for images.
 */
function isShown(def: PropDef, content: Layer['content']): boolean {
  if (def.imagesOnly) return content.type === 'images';
  if (!def.needsSet) return true;
  if (content.type === 'images') return content.pick === 'choice';
  return isSetContent(content);
}

/** The row's name for the content: a set calls Choice by its own word (§4.6). */
function labelFor(def: PropDef, content: Layer['content']): string {
  if (content.type === 'glyphs' && def.setLabel) return def.setLabel;
  if (content.type === 'images' && def.imageLabel) return def.imageLabel;
  return def.label;
}

export const PropertiesSection: React.FC = () => {
  const layer = useLayer();
  const derived = useDocumentSlice((project) => project.channels);
  const knobs = useDocumentSlice((project) => project.knobs);
  const names: NameLookup = useMemo(() => ({ derived, knobs }), [derived, knobs]);
  const content = layer.content;

  const shown = DEFS.filter((def) => isShown(def, content));

  return (
    <CollapsibleSection
      title="Properties"
      persistKey="rework-properties"
      defaultOpen
      badge={`${shown.length}`}
    >
      {shown.map((def) => (
        <PropertyRow
          key={def.prop}
          def={def}
          names={names}
          label={labelFor(def, content)}
          hint={content.type === 'images' && def.imageHint ? def.imageHint : def.hint}
        />
      ))}
      <Hint>
        Click a link summary to open its chain of steps or formula. Hover any card to preview its
        values on the canvas.
      </Hint>
    </CollapsibleSection>
  );
};
