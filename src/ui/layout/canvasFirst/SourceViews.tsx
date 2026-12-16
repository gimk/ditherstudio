/**
 * The source, in the two places the canvas-first shell shows it.
 *
 * - `SourceQuick`: the popover of the source, 400 px wide. The original image, a
 *   Load button and the Fit choice. Enough to change the input without opening
 *   the sheet.
 * - `SourceSettings`: the side sheet's source tab. The original image on top, then
 *   the full source, adjust and canvas sections, as the old source panel had them.
 *
 * Both sit inside the shell's `OpenEditorProvider`; they do not add one.
 */

import React, { useRef } from 'react';
import { Upload } from 'lucide-react';

import type { FramingFit } from '../../../core/document/types';
import { useAppStore, useUiState } from '../../store/appStore';
import { IMAGE_ACCEPT_ATTRIBUTE, loadSourceFile } from '../../store/source';
import { ChoiceRow, type ChoiceOption } from '../../inspector/controlKit';
import { useDocumentSlice, useUpdateProject } from '../../inspector/layerEdit';
import { SourceSection } from '../../inspector/SourceSection';
import { AdjustSection } from '../../inspector/AdjustSection';
import { CanvasSection } from '../../inspector/CanvasSection';
import { AccordionProvider } from '../../widgets/CollapsibleSection';
import { OriginalPane } from '../workspace/OriginalPane';

const FIT_OPTIONS: readonly ChoiceOption<FramingFit>[] = [
  { value: 'contain', label: 'Contain', title: 'Whole image, letterboxed' },
  { value: 'cover', label: 'Cover', title: 'Fill the canvas, crop the overflow' },
  { value: 'stretch', label: 'Stretch', title: 'Fill the canvas, changing the aspect' },
];

/** The popover: original image, Load image, Fit. */
export const SourceQuick: React.FC = () => {
  const app = useAppStore();
  const update = useUpdateProject();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const hasImage = useDocumentSlice((project) => project.source.assetId !== '');
  const fit = useDocumentSlice((project) => project.source.framing.fit);
  const source = useUiState((state) => state.source);

  // The same document update SourceSection makes for its Fit row.
  const setFit = (value: FramingFit): void => {
    update((project) => ({
      ...project,
      source: { ...project.source, framing: { ...project.source.framing, fit: value } },
    }));
  };

  const loadFile = (file: File | undefined): void => {
    if (!file) return;
    // The message is in UI state; the original pane shows it.
    void loadSourceFile(app, file).catch(() => {});
  };

  return (
    <div className="cf-source-quick">
      <div className={`cf-source-box cf-source-box-quick${hasImage ? '' : ' is-empty'}`}>
        <OriginalPane />
      </div>

      <input
        ref={inputRef}
        type="file"
        accept={IMAGE_ACCEPT_ATTRIBUTE}
        className="rework-hidden-input"
        onChange={(event) => {
          loadFile(event.target.files?.[0]);
          // Clear, so picking the same file twice still fires a change event.
          event.target.value = '';
        }}
      />

      {hasImage && (
        <div className="control-row rework-row">
          <span className="cf-file" title={source?.name}>
            <span className="cf-file-name">{source?.name || 'Image'}</span>
            {source && source.width > 0 && (
              <span className="cf-file-meta">
                {source.width} × {source.height}
              </span>
            )}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            title="Load another image from disk (PNG, JPG, WebP, GIF, AVIF)"
            onClick={() => inputRef.current?.click()}
          >
            <Upload size={12} /> Replace
          </button>
        </div>
      )}

      {hasImage && <ChoiceRow label="Fit" value={fit} options={FIT_OPTIONS} onChange={setFit} />}
    </div>
  );
};

/** The side sheet's source tab: the original on top, then every source setting. */
export const SourceSettings: React.FC = () => (
  <div className="cf-source-settings rework-inspector-body">
    <div className="cf-source-box cf-source-box-settings">
      <OriginalPane />
    </div>
    <AccordionProvider autoCollapse={false}>
      <SourceSection />
      <AdjustSection />
      <CanvasSection />
    </AccordionProvider>
  </div>
);
