/**
 * Properties section (§4.6, §4.7) — the drawable properties Phase 2 exposes:
 * choice (for set content), size, color, rotation, opacity.
 *
 * Each row is a constant *or* a Level 1 link. The link half is a compact editor:
 * the source name (click to change), an invert toggle, the output range or the two
 * gradient colours, the quantize stage (steps / dither, §5.1), and an unlink button.
 * Anything that is not exactly a Level 1 shape shows as "Custom formula" and is
 * left alone (§6, round-trip rule): the formula editor is Phase 3, and rewriting
 * what the user wrote would lose it.
 *
 * `choice` only appears when the content is a set — glyphs now, shapes and images
 * later — because "which one" is meaningless for a single primitive.
 */

import React, { useState } from 'react';
import { Link2, Unlink } from 'lucide-react';

import { CollapsibleSection } from '../widgets/CollapsibleSection';
import { DeferredColorInput, NumberInput } from '../widgets/controlPrimitives';
import { splitGlyphs } from '../../render/atlas/segment';
import type { Color, DerivedChannel, Expr, PropertyId, PropValue } from '../../core/document/types';
import {
  WHITE,
  isDirectColorLink,
  isGradientLink,
  isNumberLink,
  linkSource,
  makeLink,
  readLink,
  setGradient,
  setInvert,
  setQuantize,
  setRange,
  setSource,
  sourceLabel,
  type LinkSource,
} from '../../core/expr/links';
import { RowShell, SliderRow, ColorRow, Hint } from './controlKit';
import { colorToHex, hexToColor } from './colorHex';
import { useDocumentSlice, useLayer, useUpdateLayer } from './layerEdit';
import { LinkSourcePicker } from './LinkSourcePicker';
import { QuantizeRow, clampLevels } from './QuantizeControl';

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
};

const LinkButton: React.FC<{ title: string; onClick: () => void }> = ({ title, onClick }) => (
  <button type="button" className="btn btn-sm rework-icon-btn" title={title} onClick={onClick}>
    <Link2 size={12} />
  </button>
);

const UnlinkButton: React.FC<{ title: string; onClick: () => void }> = ({ title, onClick }) => (
  <button type="button" className="btn btn-sm rework-icon-btn" title={title} onClick={onClick}>
    <Unlink size={12} />
  </button>
);

/** Two colour swatches, for a gradient link. */
const GradientRow: React.FC<{
  from: Color;
  to: Color;
  onChange: (from: Color, to: Color) => void;
}> = ({ from, to, onChange }) => {
  const right = (
    <div className="rework-gradient">
      <DeferredColorInput
        value={colorToHex(from)}
        showHexField={false}
        title="Colour at channel 0"
        onChange={(hex) => onChange(hexToColor(hex, from.a), to)}
      />
      <DeferredColorInput
        value={colorToHex(to)}
        showHexField={false}
        title="Colour at channel 1"
        onChange={(hex) => onChange(from, hexToColor(hex, to.a))}
      />
    </div>
  );
  return <RowShell label="Gradient" right={right} />;
};

const PropertyRow: React.FC<{
  def: PropDef;
  channels: DerivedChannel[];
  /** Levels a new quantize stage starts at: the item count of the set. */
  defaultLevels: number;
  /** The row label, which depends on the content type. */
  label: string;
}> = ({ def, channels, defaultLevels, label }) => {
  const layer = useLayer();
  const update = useUpdateLayer();
  const [pickerOpen, setPickerOpen] = useState(false);

  const value: PropValue | undefined = layer.props[def.prop];
  const expr: Expr | null = value && value.kind === 'link' ? value.expr : null;
  const link = expr ? readLink(expr) : null;
  const currentSource: LinkSource | null = !link
    ? null
    : isDirectColorLink(link)
      ? { channel: 'color' }
      : linkSource(link);

  const writeProp = (next: PropValue | undefined, coalesceKey?: string): void => {
    update(
      (current) => {
        const props = { ...current.props };
        if (next === undefined) delete props[def.prop];
        else props[def.prop] = next;
        return { ...current, props };
      },
      coalesceKey ? { coalesceKey } : undefined,
    );
  };

  const setConstant = (next: number | Color, coalesceKey?: string): void =>
    writeProp({ kind: 'const', value: next }, coalesceKey);

  const setLinkExpr = (next: Expr | null, coalesceKey?: string): void =>
    writeProp(next === null ? undefined : { kind: 'link', expr: next }, coalesceKey);

  const onPick = (source: LinkSource): void => {
    setLinkExpr(expr ? setSource(expr, source) : makeLink(def.prop, source));
    setPickerOpen(false);
  };

  const picker = pickerOpen ? (
    <LinkSourcePicker
      prop={label.toLowerCase()}
      colorAllowed={def.kind === 'color'}
      current={currentSource}
      channels={channels}
      onPick={onPick}
      onClose={() => setPickerOpen(false)}
    />
  ) : null;

  /* ---------------------------------------------------------------- constant */
  if (!expr) {
    const constant = value && value.kind === 'const' ? value.value : DEFAULT_CONST[def.prop];
    const linkButton = (
      <LinkButton
        title={`Drive ${label.toLowerCase()} from a source`}
        onClick={() => setPickerOpen((open) => !open)}
      />
    );
    return (
      <div className="rework-prop">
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
        {picker}
      </div>
    );
  }

  /* ---------------------------------------------------------------- custom */
  if (!link) {
    return (
      <div className="rework-prop">
        <RowShell
          label={label}
          right={<UnlinkButton title="Back to a constant" onClick={() => setLinkExpr(null)} />}
        >
          <span className="rework-note">Custom formula</span>
        </RowShell>
        <Hint>This row holds a formula the simple editor cannot read. Unlink to replace it.</Hint>
      </div>
    );
  }

  const invertToggle = !isDirectColorLink(link) ? (
    <RowShell label="Invert">
      <button
        type="button"
        className={`btn btn-sm${link.invert ? ' active' : ''}`}
        aria-pressed={link.invert}
        title="Read the channel backwards (1 − value)"
        onClick={() => setLinkExpr(setInvert(expr, !link.invert))}
      >
        {link.invert ? 'ON' : 'OFF'}
      </button>
    </RowShell>
  ) : null;

  const quantizeRow = !isDirectColorLink(link) ? (
    <QuantizeRow
      quantize={link.quantize}
      defaultLevels={defaultLevels}
      onChange={(next, coalesceKey) => setLinkExpr(setQuantize(expr, next), coalesceKey)}
    />
  ) : null;

  return (
    <div className="rework-prop">
      <RowShell
        label={label}
        right={
          <div className="btn-group">
            <button
              type="button"
              className="btn btn-sm rework-source-btn"
              title="Change the source"
              onClick={() => setPickerOpen((open) => !open)}
            >
              {currentSource ? sourceLabel(currentSource, channels) : 'source'}
            </button>
            <UnlinkButton title="Back to a constant" onClick={() => setLinkExpr(null)} />
          </div>
        }
      >
        <span className="rework-note">{isDirectColorLink(link) ? 'direct' : 'linked'}</span>
      </RowShell>

      {isDirectColorLink(link) && (
        <Hint>The cell colour drives the shape colour directly, with no gradient.</Hint>
      )}

      {isGradientLink(link) && (
        <>
          {invertToggle}
          <GradientRow
            from={link.gradient[0]}
            to={link.gradient[1]}
            onChange={(from, to) => setLinkExpr(setGradient(expr, from, to))}
          />
          {quantizeRow}
        </>
      )}

      {isNumberLink(link) && (
        <>
          {invertToggle}
          <RowShell label="Range">
            <div className="rework-range">
              <NumberInput
                value={link.outLo}
                min={def.linkMin}
                max={def.linkMax}
                step={def.step}
                onChange={(outLo) => setLinkExpr(setRange(expr, outLo, link.outHi), `link.${def.prop}.lo`)}
              />
              <span className="rework-range-arrow">→</span>
              <NumberInput
                value={link.outHi}
                min={def.linkMin}
                max={def.linkMax}
                step={def.step}
                onChange={(outHi) => setLinkExpr(setRange(expr, link.outLo, outHi), `link.${def.prop}.hi`)}
              />
              {def.unit && <span className="rework-unit">{def.unit}</span>}
            </div>
          </RowShell>
          {quantizeRow}
        </>
      )}

      {picker}
      <Hint>{def.hint}</Hint>
    </div>
  );
};

/** True when the content is a set, so "which one" is a real question (§4.6). */
function isSetContent(content: { type: string }): boolean {
  return content.type === 'glyphs' || content.type === 'shapeSet' || content.type === 'images';
}

export const PropertiesSection: React.FC = () => {
  const layer = useLayer();
  const channels = useDocumentSlice((project) => project.channels);
  const content = layer.content;

  // The levels a quantize starts at: one tone per item of the set, so "one dither
  // level per glyph" is the default and it follows the charset.
  const itemCount =
    content.type === 'glyphs'
      ? splitGlyphs(content.chars).length
      : content.type === 'shapeSet'
        ? content.shapes.length
        : 0;
  const defaultLevels = clampLevels(itemCount > 0 ? itemCount : 8);

  const shown = DEFS.filter((def) => !def.needsSet || isSetContent(content));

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
          channels={channels}
          defaultLevels={defaultLevels}
          label={def.setLabel && content.type === 'glyphs' ? def.setLabel : def.label}
        />
      ))}
      <Hint>
        A linked row reads one source and maps it to the property. Invert flips the source first,
        quantize groups it into steps, and the range sets what 0 and 1 become.
      </Hint>
    </CollapsibleSection>
  );
};
