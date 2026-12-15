/**
 * Content (§4.6): what one cell draws.
 *
 * Phase 2 adds glyphs, so this section is a type switch — "Shape" or "Glyphs" —
 * and each branch edits only its own fields. A glyph set is { characters, font,
 * order }: a charset preset fills the characters, the text field takes any Unicode,
 * the font select takes a preset or an uploaded file, and the order toggle decides
 * whether the set is sorted by ink coverage or kept as typed.
 *
 * Switching to Glyphs also links `choice ← brightness` when nothing else drives
 * `choice`, because a glyph set with no choice link would draw the first glyph in
 * every cell. Switching back to Shape remembers the glyph settings in module state
 * — UI state, not document state (§7.3), so a document that holds a shape carries
 * no unused glyph fields, and going back to Glyphs restores what was there.
 */

import React, { useRef, useState } from 'react';
import { Shapes, Upload } from 'lucide-react';

import { CollapsibleSection } from '../widgets/CollapsibleSection';
import { CHARSETS } from '../../core/content/charsets';
import { makeGlyphContent, type GlyphContent } from '../../core/content/glyphs';
import type { FontRef, Layer, ShapeKind } from '../../core/document/types';
import { makeLink } from '../../core/expr/links';
import { FONT_PRESETS, registerUploadedFont } from '../../render/atlas/fonts';
import { splitGlyphs } from '../../render/atlas/segment';
import { ChoiceRow, Hint, RowShell } from './controlKit';
import { useLayer, useUpdateLayer } from './layerEdit';

const SHAPES: { value: ShapeKind; label: string; title: string }[] = [
  { value: 'square', label: 'SQUARE', title: 'Filled square: pixelate and mosaic' },
  { value: 'circle', label: 'CIRCLE', title: 'The halftone dot' },
  { value: 'ring', label: 'RING', title: 'Outlined dot' },
  { value: 'line', label: 'LINE', title: 'A stroke across the cell: engraving' },
];

const CONTENT_TYPES = [
  { value: 'shape' as const, label: 'SHAPE', title: 'One primitive drawn in every cell' },
  { value: 'glyphs' as const, label: 'GLYPHS', title: 'A character from a set, drawn in a font' },
];

const ORDER_OPTIONS = [
  { value: 'coverage' as const, label: 'BY INK (AUTO)', title: 'Sort the set dark → light by measured ink coverage' },
  { value: 'manual' as const, label: 'AS TYPED', title: 'Keep the characters in the order they are written' },
];

/**
 * The glyph settings of a document that currently holds a shape. Module state, not
 * store state: it is what "switch back to Glyphs" restores, and it must not show up
 * in the saved project or in the undo history.
 */
let glyphMemory: Pick<GlyphContent, 'chars' | 'font' | 'order'> | null = null;

/** File names of uploaded fonts, by family name, for the select's label. */
const uploadedFontNames = new Map<string, string>();

/** The glyph content a switch to Glyphs should produce: memory first, else the default set. */
function rememberedGlyphContent(): GlyphContent {
  return glyphMemory ? { type: 'glyphs', ...glyphMemory } : makeGlyphContent();
}

/** The layer with a glyph content, keeping the rest of the layer as it was. */
export function withGlyphContent(layer: Layer, content: GlyphContent): Layer {
  const props = { ...layer.props };
  // A set with no choice link draws the first glyph everywhere (§4.6).
  if (!props.choice) props.choice = { kind: 'link', expr: makeLink('choice', 'brightness') };
  return { ...layer, content, props };
}

/* -------------------------------------------------------------------------- */
/* Font select                                                                */
/* -------------------------------------------------------------------------- */

/** Preset family names, so an uploaded family is never mistaken for a preset. */
const PRESET_FAMILIES = new Set(FONT_PRESETS.map((preset) => preset.family));

const FontRow: React.FC<{ font: FontRef; onChange: (font: FontRef) => void }> = ({
  font,
  onChange,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const uploaded = !PRESET_FAMILIES.has(font.family);
  const uploadedName = uploaded ? (uploadedFontNames.get(font.family) ?? font.family) : null;

  const onPickFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const ref = await registerUploadedFont(file, file.name);
      uploadedFontNames.set(ref.family, file.name);
      onChange(ref);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'This font could not be read.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".ttf,.otf,.woff,.woff2"
        className="rework-hidden-input"
        onChange={(event) => {
          void onPickFile(event.target.files?.[0]);
          // Clear, so picking the same file twice still fires a change event.
          event.target.value = '';
        }}
      />
      <RowShell label="Font">
        <select
          className="rework-select"
          value={uploaded ? '__uploaded' : font.family}
          title="The face the glyph atlas is drawn with"
          onChange={(event) => {
            const value = event.target.value;
            if (value === '__upload') {
              inputRef.current?.click();
              return;
            }
            if (value === '__uploaded') return;
            onChange({ family: value });
          }}
        >
          {FONT_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.family}>
              {preset.label}
            </option>
          ))}
          {uploaded && (
            <option value="__uploaded">{uploadedName ?? font.family}</option>
          )}
          <option value="__upload">Upload font…</option>
        </select>
        <button
          type="button"
          className="btn btn-sm rework-icon-btn"
          title="Upload a font file (.ttf .otf .woff .woff2)"
          onClick={() => inputRef.current?.click()}
        >
          <Upload size={12} />
        </button>
      </RowShell>
      {uploading && <Hint>Reading the font file…</Hint>}
      {error && <Hint tone="warn">{error}</Hint>}
    </>
  );
};

/* -------------------------------------------------------------------------- */
/* Glyph editor                                                               */
/* -------------------------------------------------------------------------- */

const GlyphEditor: React.FC<{ content: GlyphContent; onChange: (next: GlyphContent) => void }> = ({
  content,
  onChange,
}) => {
  const glyphs = splitGlyphs(content.chars);
  const activePreset = CHARSETS.find((option) => option.chars === content.chars)?.id ?? null;

  return (
    <>
      <RowShell label="Preset">
        <span className="rework-note">{activePreset ? 'from a preset' : 'custom'}</span>
      </RowShell>
      <div className="rework-charsets">
        {CHARSETS.map((option) => (
          <button
            key={option.id}
            type="button"
            className={`btn btn-sm rework-charset-btn${activePreset === option.id ? ' active' : ''}`}
            title={`${option.name} — ${splitGlyphs(option.chars).length} glyphs`}
            onClick={() => onChange({ ...content, chars: option.chars })}
          >
            <span className="rework-charset-sample">{option.chars.trim() === '' ? '␠' : option.chars}</span>
            <span className="rework-charset-name">{option.name}</span>
          </button>
        ))}
      </div>

      <RowShell label="Characters">
        <span className="rework-note">{glyphs.length} glyphs</span>
      </RowShell>
      <input
        type="text"
        className="rework-text-field"
        value={content.chars}
        spellCheck={false}
        aria-label="Glyph characters, dark to light"
        title="The characters to draw, in order. Any Unicode: spaces count as a glyph."
        onChange={(event) => onChange({ ...content, chars: event.target.value })}
      />

      <FontRow font={content.font} onChange={(font) => onChange({ ...content, font })} />

      <ChoiceRow
        label="Order"
        value={content.order}
        options={ORDER_OPTIONS}
        onChange={(order) => onChange({ ...content, order })}
      />
      <Hint>
        {content.order === 'coverage'
          ? 'Glyphs are sorted dark → light by their ink coverage, so any string becomes a density ramp.'
          : 'The set keeps the order you typed it in; the Choice link maps 0 → 1 onto that order.'}
      </Hint>
    </>
  );
};

/* -------------------------------------------------------------------------- */
/* Section                                                                    */
/* -------------------------------------------------------------------------- */

export const ContentSection: React.FC = () => {
  const layer = useLayer();
  const update = useUpdateLayer();
  const content = layer.content;
  const isGlyphs = content.type === 'glyphs';
  const shape = content.type === 'shape' ? content.shape : null;
  const shapeShown = SHAPES.some((option) => option.value === shape);
  const glyphBadge = isGlyphs ? `glyphs · ${splitGlyphs(content.chars).length}` : null;

  const switchType = (next: 'shape' | 'glyphs'): void => {
    if (next === 'glyphs') {
      if (isGlyphs) return;
      const glyphContent = rememberedGlyphContent();
      update((current) => withGlyphContent(current, glyphContent));
      return;
    }
    // Remember what the glyph set was, so switching back restores it. UI state,
    // not document state: a shape layer carries no unused glyph fields.
    if (isGlyphs) glyphMemory = { chars: content.chars, font: content.font, order: content.order };
    update((current) => ({
      ...current,
      content: current.content.type === 'shape' ? current.content : { type: 'shape', shape: 'square' },
    }));
  };

  const updateGlyphs = (next: GlyphContent): void => {
    glyphMemory = { chars: next.chars, font: next.font, order: next.order };
    update((current) => ({ ...current, content: next }));
  };

  return (
    <CollapsibleSection
      title="Content"
      icon={<Shapes size={13} />}
      persistKey="rework-content"
      defaultOpen
      badge={glyphBadge ?? (shape ?? content.type)}
    >
      <ChoiceRow
        label="Type"
        value={isGlyphs ? 'glyphs' : 'shape'}
        options={CONTENT_TYPES}
        onChange={switchType}
      />

      {isGlyphs && <GlyphEditor content={content} onChange={updateGlyphs} />}

      {!isGlyphs && (
        <>
          <ChoiceRow
            label="Shape"
            value={shapeShown && shape ? shape : 'square'}
            options={SHAPES}
            onChange={(next) =>
              update((current) => ({ ...current, content: { type: 'shape', shape: next } }))
            }
          />
          {content.type !== 'shape' && (
            <Hint tone="warn">
              This file draws “{content.type}” content, which this build does not edit yet. Picking
              a shape or Glyphs replaces it.
            </Hint>
          )}
          <Hint>Size 1 draws a shape exactly one cell wide. Values above 1 overlap the neighbours.</Hint>
        </>
      )}
    </CollapsibleSection>
  );
};
