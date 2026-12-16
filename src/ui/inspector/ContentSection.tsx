/**
 * Content (§4.6): what one cell draws.
 *
 * Phase 4 adds images, so this section is a type switch — "Shape", "Glyphs" or
 * "Images" — and each branch edits only its own fields. A glyph set is { characters,
 * font, order }: a charset preset fills the characters, the text field takes any
 * Unicode, the font select takes a preset or an uploaded file, and the order toggle
 * decides whether the set is sorted by ink coverage or kept as typed.
 *
 * An image set is a folder of photos (§4.6 "Images (mosaic)"). The set editor adds
 * files or a folder, by button or by drop, and shows how far the analysis has got.
 * Each image is then matched to a cell by its colour (`pick: 'match'`, §4.7) or
 * chosen by the Choice property (`pick: 'choice'`). Adding images writes one
 * document edit, so one import is one undo step.
 *
 * Switching to Glyphs also links `choice ← brightness` when nothing else drives
 * `choice`, because a glyph set with no choice link would draw the first glyph in
 * every cell. Switching to Images links it too, but only when the pick is "by
 * choice": a colour match does not read Choice at all.
 *
 * Each type remembers its settings in module state when the user switches away —
 * UI state, not document state (§7.3), so a document that holds a shape carries no
 * unused glyph or image fields, and switching back restores what was there.
 *
 * Phase 5b: the bodies are exported without a frame. `ContentTypeControls` holds the
 * main controls (type, shape, glyph set, image set and Pick); `ContentOptionsControls`
 * holds the second-level options (glyph order, variety, dither, image order, fit) that
 * a step puts in a "More". `ContentSection` keeps the framed section for the inspector.
 */

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FolderOpen, Images, Shapes, Trash2, Upload } from 'lucide-react';

import { CollapsibleSection } from '../widgets/CollapsibleSection';
import { importImageSet } from '../../assets/imageSets';
import {
  imageSetStatus,
  requestImageSet,
  subscribeImageSets,
  type ImageSetStatus,
} from '../../assets/imageSetAnalysis';
import { CHARSETS } from '../../core/content/charsets';
import { makeGlyphContent, type GlyphContent } from '../../core/content/glyphs';
import { makeImageContent, MAX_SET_IMAGES, type ImageContent } from '../../core/content/imageSet';
import { DEFAULT_IMAGE_VARIETY } from '../../core/document/normalize';
import type { FontRef, Layer, ShapeKind } from '../../core/document/types';
import { makeLink } from '../../core/expr/links';
import { FONT_PRESETS, registerUploadedFont } from '../../render/atlas/fonts';
import { splitGlyphs } from '../../render/atlas/segment';
import { ChoiceRow, Hint, RowShell, SliderRow, type ChoiceOption } from './controlKit';
import { useLayer, useUpdateLayer } from './layerEdit';

const SHAPES: ChoiceOption<ShapeKind>[] = [
  { value: 'square', label: 'SQUARE', title: 'Filled square: pixelate and mosaic' },
  { value: 'roundedSquare', label: 'ROUNDED', title: 'Square with rounded corners' },
  { value: 'circle', label: 'CIRCLE', title: 'The halftone dot' },
  { value: 'ellipse', label: 'ELLIPSE', title: 'Oval that fills the cell' },
  { value: 'ring', label: 'RING', title: 'Outlined dot: a hollow circle' },
  { value: 'line', label: 'LINE', title: 'A stroke across the cell: engraving' },
  { value: 'cross', label: 'CROSS', title: 'Two bars crossing in the middle' },
  { value: 'triangle', label: 'TRIANGLE', title: 'Triangle pointing up' },
  { value: 'diamond', label: 'DIAMOND', title: 'Diamond: a square turned on its corner' },
  { value: 'star', label: 'STAR', title: 'Star with a set number of points' },
  { value: 'polygon', label: 'POLYGON', title: 'Regular polygon with a set number of sides' },
];

type ContentKind = 'shape' | 'glyphs' | 'images';

const CONTENT_TYPES: ChoiceOption<ContentKind>[] = [
  { value: 'shape', label: 'SHAPE', title: 'One primitive drawn in every cell' },
  { value: 'glyphs', label: 'GLYPHS', title: 'A character from a set, drawn in a font' },
  { value: 'images', label: 'IMAGES', title: 'A photo from your set in every cell: a mosaic' },
];

const ORDER_OPTIONS = [
  { value: 'coverage' as const, label: 'BY INK (AUTO)', title: 'Sort the set dark → light by measured ink coverage' },
  { value: 'manual' as const, label: 'AS TYPED', title: 'Keep the characters in the order they are written' },
];

const PICK_OPTIONS: ChoiceOption<ImageContent['pick']>[] = [
  {
    value: 'match',
    label: 'MATCH COLOR',
    title: 'Each cell takes the image whose average colour is nearest the cell colour',
  },
  {
    value: 'choice',
    label: 'BY CHOICE',
    title: 'The Choice property picks an image from the set, in the order below',
  },
];

const FIT_OPTIONS: ChoiceOption<ImageContent['fit']>[] = [
  { value: 'fill', label: 'FILL', title: 'Crop each image to fill its cell' },
  { value: 'fit', label: 'FIT', title: 'Show the whole image inside its cell' },
];

const IMAGE_ORDER_OPTIONS: ChoiceOption<ImageContent['order']>[] = [
  { value: 'brightness', label: 'BY BRIGHTNESS', title: 'Sort the set dark → light by mean brightness' },
  { value: 'manual', label: 'AS IMPORTED', title: 'Keep the files in the order they were added' },
];

/**
 * The glyph settings of a document that currently holds a shape. Module state, not
 * store state: it is what "switch back to Glyphs" restores, and it must not show up
 * in the saved project or in the undo history.
 */
let glyphMemory: Pick<GlyphContent, 'chars' | 'font' | 'order'> | null = null;

/** The image settings last used, restored when the user switches back to Images. */
let imageMemory: ImageContent | null = null;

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

/** The layer with `choice ← brightness` when nothing else drives Choice yet. */
function withChoiceLink(layer: Layer): Layer {
  if (layer.props.choice) return layer;
  return {
    ...layer,
    props: { ...layer.props, choice: { kind: 'link', expr: makeLink('choice', 'brightness') } },
  };
}

/** How many of a noun, for a status line: "1 image", "512 images". */
function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** True when the content has second-level options a step can put in a "More". */
export function contentHasOptions(content: Layer['content']): boolean {
  return content.type === 'glyphs' || content.type === 'images';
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
/* Glyph set                                                                  */
/* -------------------------------------------------------------------------- */

/** Main glyph controls: the charset presets, the characters and the font. */
const GlyphMain: React.FC<{ content: GlyphContent; onChange: (next: GlyphContent) => void }> = ({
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
    </>
  );
};

/** Second-level glyph option: the order of the set. */
const GlyphOptions: React.FC<{ content: GlyphContent; onChange: (next: GlyphContent) => void }> = ({
  content,
  onChange,
}) => (
  <>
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

/* -------------------------------------------------------------------------- */
/* Image set editor                                                           */
/* -------------------------------------------------------------------------- */

/** Subscribe to a set's analysis, and start it when the set is new. */
function useImageSetStatus(setId: string): ImageSetStatus | undefined {
  useEffect(() => {
    if (setId) requestImageSet(setId);
  }, [setId]);
  return useSyncExternalStore(subscribeImageSets, () => imageSetStatus(setId));
}

/**
 * The set itself: its state, the buttons that add or clear it, and a drop box.
 *
 * Adding files runs `importImageSet` with the current set id, so new images append
 * to the set. The new set id is written once, when the import is done, so an
 * import is one undo step and a cancelled one leaves the document alone.
 */
const ImageSetEditor: React.FC<{
  setId: string;
  status: ImageSetStatus | undefined;
  onSetId: (setId: string) => void;
}> = ({ setId, status, onSetId }) => {
  const filesRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState<{ done: number; total: number } | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const addFiles = async (files: File[]): Promise<void> => {
    if (files.length === 0 || importing) return;
    setError(null);
    setReport(null);
    setImporting({ done: 0, total: files.length });
    try {
      const result = await importImageSet(files, setId, (done, total) =>
        setImporting({ done, total }),
      );
      if (result.setId) {
        onSetId(result.setId);
        // The set state below already says how many images there are: the report
        // only adds what it cannot know, the files that were left out.
        setReport(
          result.skipped > 0
            ? `${result.skipped} skipped: not images, or past the ${MAX_SET_IMAGES} limit.`
            : null,
        );
      } else {
        setReport('No images in that selection.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The images could not be added.');
    } finally {
      setImporting(null);
    }
  };

  let state: React.ReactNode;
  if (importing) {
    state = <Hint>Importing {importing.done} / {importing.total} files…</Hint>;
  } else if (!setId) {
    state = <Hint>Add a folder of photos to build a mosaic.</Hint>;
  } else if (!status || status.state === 'loading') {
    state = (
      <Hint>
        {status && status.state === 'loading' && status.total > 0
          ? `Analysing ${status.done} / ${status.total} images…`
          : 'Reading the images…'}
      </Hint>
    );
  } else if (status.state === 'error') {
    state = <Hint tone="warn">{status.message}</Hint>;
  } else {
    state = (
      <>
        <Hint>{plural(status.data.count, 'image')} in the set.</Hint>
        {status.data.failed > 0 && (
          <Hint tone="warn">{status.data.failed} could not be read and are left out.</Hint>
        )}
      </>
    );
  }

  return (
    <div
      className={`rework-images${dragging ? ' is-dragging' : ''}`}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        // Only when the pointer leaves the box, not when it crosses a child.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        void addFiles(Array.from(event.dataTransfer.files));
      }}
    >
      <input
        ref={filesRef}
        type="file"
        accept="image/*"
        multiple
        className="rework-hidden-input"
        onChange={(event) => {
          const picked = Array.from(event.target.files ?? []);
          // Clear, so picking the same files twice still fires a change event.
          event.target.value = '';
          void addFiles(picked);
        }}
      />
      <input
        ref={folderRef}
        type="file"
        multiple
        className="rework-hidden-input"
        {...{ webkitdirectory: '' }}
        onChange={(event) => {
          const picked = Array.from(event.target.files ?? []);
          // Clear, so picking the same folder twice still fires a change event.
          event.target.value = '';
          void addFiles(picked);
        }}
      />

      {state}
      {report && <Hint>{report}</Hint>}
      {error && <Hint tone="warn">{error}</Hint>}

      <div className="rework-images-actions">
        <button
          type="button"
          className="btn btn-sm"
          disabled={importing !== null}
          title="Add image files to the set"
          onClick={() => filesRef.current?.click()}
        >
          <Images size={12} /> Add images…
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={importing !== null}
          title="Add every image in a folder, including its sub-folders"
          onClick={() => folderRef.current?.click()}
        >
          <FolderOpen size={12} /> Add folder…
        </button>
        {setId && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={importing !== null}
            title="Empty the set. Undo brings it back."
            onClick={() => {
              setReport(null);
              setError(null);
              onSetId('');
            }}
          >
            <Trash2 size={12} /> Clear
          </button>
        )}
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Image editor                                                               */
/* -------------------------------------------------------------------------- */

/** Options for one edit of the image content. */
interface ImageEditOpts {
  /** Slider drags share one key, so a drag is one undo step (§7.1). */
  coalesceKey?: string;
  /** Link `choice ← brightness` in the same edit, when the pick becomes "by choice". */
  linkChoice?: boolean;
}

/** Main image controls: the set (add, clear, drop) and the Pick. */
const ImageMain: React.FC<{
  content: ImageContent;
  status: ImageSetStatus | undefined;
  onEdit: (patch: (current: ImageContent) => ImageContent, opts?: ImageEditOpts) => void;
}> = ({ content, status, onEdit }) => (
  <>
    <ImageSetEditor
      setId={content.setId}
      status={status}
      onSetId={(setId) => onEdit((current) => ({ ...current, setId }))}
    />

    <ChoiceRow
      label="Pick"
      value={content.pick}
      options={PICK_OPTIONS}
      onChange={(pick) =>
        onEdit((current) => ({ ...current, pick }), { linkChoice: pick === 'choice' })
      }
    />
  </>
);

/** Second-level image options: variety and dither when matching, order when by choice, fit. */
const ImageOptions: React.FC<{
  content: ImageContent;
  onEdit: (patch: (current: ImageContent) => ImageContent, opts?: ImageEditOpts) => void;
}> = ({ content, onEdit }) => (
  <>
    {content.pick === 'match' ? (
      <>
        <SliderRow
          label="Variety"
          value={content.variety}
          min={0}
          max={1}
          step={0.01}
          resetTo={DEFAULT_IMAGE_VARIETY}
          onChange={(variety) =>
            onEdit((current) => ({ ...current, variety }), { coalesceKey: 'images.variety' })
          }
        />
        <Hint>Stops one photo repeating next to itself. 0 allows repeats, 1 avoids them.</Hint>
        <SliderRow
          label="Dither"
          value={content.matchDither}
          min={0}
          max={1}
          step={0.01}
          resetTo={0}
          onChange={(matchDither) =>
            onEdit((current) => ({ ...current, matchDither }), { coalesceKey: 'images.matchDither' })
          }
        />
        <Hint>
          Spreads each cell’s colour error onto its neighbours, so the mosaic blends like a print. 0
          is off.
        </Hint>
      </>
    ) : (
      <ChoiceRow
        label="Order"
        value={content.order}
        options={IMAGE_ORDER_OPTIONS}
        onChange={(order) => onEdit((current) => ({ ...current, order }))}
      />
    )}

    <ChoiceRow
      label="Fit"
      value={content.fit}
      options={FIT_OPTIONS}
      onChange={(fit) => onEdit((current) => ({ ...current, fit }))}
    />
  </>
);

/* -------------------------------------------------------------------------- */
/* Shared state of the two bodies                                             */
/* -------------------------------------------------------------------------- */

/**
 * The content of the layer and the edits the bodies make. Both bodies use it, so the
 * type switch and the set edits behave the same wherever they are shown.
 */
function useContentEdit() {
  const layer = useLayer();
  const update = useUpdateLayer();
  const content = layer.content;
  const kind: ContentKind = content.type === 'glyphs' ? 'glyphs' : content.type === 'images' ? 'images' : 'shape';

  const switchType = (next: ContentKind): void => {
    if (next === kind) return;
    // Remember what is being left, so switching back restores it. UI state, not
    // document state.
    if (content.type === 'glyphs') glyphMemory = { chars: content.chars, font: content.font, order: content.order };
    if (content.type === 'images') imageMemory = content;

    if (next === 'glyphs') {
      const glyphContent = rememberedGlyphContent();
      update((current) => withGlyphContent(current, glyphContent));
      return;
    }
    if (next === 'images') {
      const imageContent = imageMemory ? { ...imageMemory } : makeImageContent();
      update((current) => ({ ...current, content: imageContent }));
      return;
    }
    update((current) => ({
      ...current,
      content: current.content.type === 'shape' ? current.content : { type: 'shape', shape: 'square' },
    }));
  };

  const updateGlyphs = (next: GlyphContent): void => {
    glyphMemory = { chars: next.chars, font: next.font, order: next.order };
    update((current) => ({ ...current, content: next }));
  };

  /**
   * Edit the image content in place. A no-op when the layer has since changed type
   * (an import can finish after the user switched to Shape), so nothing is written
   * over another type's content.
   */
  const editImages = (patch: (current: ImageContent) => ImageContent, opts?: ImageEditOpts): void => {
    update(
      (current) => {
        if (current.content.type !== 'images') return current;
        const next = patch(current.content);
        imageMemory = next;
        const edited: Layer = { ...current, content: next };
        return opts?.linkChoice ? withChoiceLink(edited) : edited;
      },
      opts?.coalesceKey ? { coalesceKey: opts.coalesceKey } : undefined,
    );
  };

  return { content, kind, update, switchType, updateGlyphs, editImages };
}

/* -------------------------------------------------------------------------- */
/* Bodies                                                                     */
/* -------------------------------------------------------------------------- */

/** Main content controls, without a frame: the type, then the controls of that type. */
export const ContentTypeControls: React.FC = () => {
  const { content, kind, update, switchType, updateGlyphs, editImages } = useContentEdit();
  const imageSetId = content.type === 'images' ? content.setId : '';
  const imageStatus = useImageSetStatus(imageSetId);
  const shape = content.type === 'shape' ? content.shape : null;
  const shapeShown = SHAPES.some((option) => option.value === shape);

  return (
    <>
      <ChoiceRow label="Type" value={kind} options={CONTENT_TYPES} onChange={switchType} />

      {content.type === 'glyphs' && <GlyphMain content={content} onChange={updateGlyphs} />}

      {content.type === 'images' && (
        <ImageMain content={content} status={imageStatus} onEdit={editImages} />
      )}

      {kind === 'shape' && (
        <>
          {/* Eleven shapes do not fit a segmented row in the inspector width, so a select. */}
          <RowShell label="Shape">
            <select
              className="rework-select"
              value={shapeShown && shape ? shape : 'square'}
              title={SHAPES.find((option) => option.value === (shapeShown && shape ? shape : 'square'))?.title}
              onChange={(event) =>
                update((current) => ({
                  ...current,
                  content: { type: 'shape', shape: event.target.value as ShapeKind },
                }))
              }
            >
              {SHAPES.map((option) => (
                <option key={option.value} value={option.value} title={option.title}>
                  {option.label}
                </option>
              ))}
            </select>
          </RowShell>
          {content.type !== 'shape' && (
            <Hint tone="warn">
              This file draws “{content.type}” content, which this build does not edit yet. Picking
              a shape, Glyphs or Images replaces it.
            </Hint>
          )}
          <Hint>Size 1 draws a shape exactly one cell wide. Values above 1 overlap the neighbours.</Hint>
        </>
      )}
    </>
  );
};

/** Second-level content options, without a frame. Renders nothing for a shape. */
export const ContentOptionsControls: React.FC = () => {
  const { content, updateGlyphs, editImages } = useContentEdit();
  if (content.type === 'glyphs') return <GlyphOptions content={content} onChange={updateGlyphs} />;
  if (content.type === 'images') return <ImageOptions content={content} onEdit={editImages} />;
  return null;
};

/* -------------------------------------------------------------------------- */
/* Section                                                                    */
/* -------------------------------------------------------------------------- */

export const ContentSection: React.FC = () => {
  const layer = useLayer();
  const content = layer.content;
  const glyphBadge = content.type === 'glyphs' ? `glyphs · ${splitGlyphs(content.chars).length}` : null;

  // The set's analysis drives the badge. Empty while not images.
  const imageSetId = content.type === 'images' ? content.setId : '';
  const imageStatus = useImageSetStatus(imageSetId);
  const imageBadge = content.type === 'images'
    ? imageStatus?.state === 'ready'
      ? `images · ${imageStatus.data.count}`
      : 'images'
    : null;
  const shape = content.type === 'shape' ? content.shape : null;

  return (
    <CollapsibleSection
      title="Content"
      icon={<Shapes size={13} />}
      persistKey="rework-content"
      defaultOpen
      badge={glyphBadge ?? imageBadge ?? (shape ?? content.type)}
    >
      <ContentTypeControls />
      <ContentOptionsControls />
    </CollapsibleSection>
  );
};
