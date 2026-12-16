/**
 * Source section: the input image, its framing, and the crop entry point (§4.1).
 *
 * The natural size of the loaded file is not in the document, so it comes from UI
 * state; the section says so plainly when no image is loaded yet.
 */

import React, { useRef } from 'react';
import { Crop as CropIcon, Image as ImageIcon, Upload } from 'lucide-react';

import { CollapsibleSection } from '../widgets/CollapsibleSection';
import { useAppStore, useUiState } from '../store/appStore';
import { IMAGE_ACCEPT_ATTRIBUTE, loadSourceFile } from '../store/source';
import { Hint, ChoiceRow, SliderRow, ToggleRow } from './controlKit';
import { useDocumentSlice, useUpdateProject } from './layerEdit';

export const SourceSection: React.FC = () => {
  const app = useAppStore();
  const update = useUpdateProject();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const source = useDocumentSlice((project) => project.source);
  const canvasWidth = useDocumentSlice((project) => project.canvas.width);
  const canvasHeight = useDocumentSlice((project) => project.canvas.height);

  const sourceName = useUiState((state) => state.source?.name ?? '');
  const sourceWidth = useUiState((state) => state.source?.width ?? 0);
  const sourceHeight = useUiState((state) => state.source?.height ?? 0);
  const status = useUiState((state) => state.sourceStatus);
  const cropEditing = useUiState((state) => state.cropEditing);

  const hasImage = source.assetId.length > 0;
  const framed = source.framing;

  const patchFraming = (patch: Partial<typeof framed>, coalesceKey?: string): void => {
    update(
      (project) => ({
        ...project,
        source: { ...project.source, framing: { ...project.source.framing, ...patch } },
      }),
      coalesceKey ? { coalesceKey } : undefined,
    );
  };

  const onPickFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    try {
      await loadSourceFile(app, file);
    } catch {
      // The message is already in UI state; the section shows it.
    }
  };

  return (
    <CollapsibleSection
      title="Source"
      icon={<ImageIcon size={13} />}
      persistKey="rework-source"
      defaultOpen
      badge={hasImage ? (sourceWidth > 0 ? `${sourceWidth} × ${sourceHeight}` : 'loading…') : 'no image'}
    >
      <input
        ref={inputRef}
        type="file"
        accept={IMAGE_ACCEPT_ATTRIBUTE}
        className="rework-hidden-input"
        onChange={(e) => {
          void onPickFile(e.target.files?.[0]);
          // Clear, so picking the same file twice still fires a change event.
          e.target.value = '';
        }}
      />

      <div className="control-row rework-row">
        <span className="control-label">
          {hasImage ? sourceName || 'Loaded image' : 'No image loaded'}
        </span>
        <button
          type="button"
          className="btn btn-sm"
          title="Load an image from disk (PNG, JPG, WebP, GIF, AVIF)"
          onClick={() => inputRef.current?.click()}
        >
          <Upload size={12} /> LOAD IMAGE
        </button>
      </div>

      {hasImage && status === 'ready' && (
        <Hint>
          {sourceWidth} × {sourceHeight} px source → {canvasWidth} × {canvasHeight} output units
        </Hint>
      )}

      <div className="control-row rework-row">
        <span className="control-label">
          {source.crop ? 'Cropped' : 'Full frame'}
        </span>
        <div className="btn-group">
          <button
            type="button"
            className={`btn btn-sm${cropEditing ? ' active' : ''}`}
            title="Crop the source over the viewport"
            disabled={!hasImage}
            onClick={() => app.ui.update((state) => ({ ...state, cropEditing: !state.cropEditing }))}
          >
            <CropIcon size={12} /> CROP
          </button>
          <button
            type="button"
            className="btn btn-sm"
            title="Use the whole image again"
            disabled={!hasImage || !source.crop}
            onClick={() => {
              update((project) => {
                const next = { ...project, source: { ...project.source } };
                delete next.source.crop;
                return next;
              });
              app.ui.update((state) => ({ ...state, cropEditing: false }));
            }}
          >
            Reset
          </button>
        </div>
      </div>

      <ChoiceRow
        label="Fit"
        value={framed.fit}
        options={[
          { value: 'contain', label: 'Contain', title: 'Whole image, letterboxed' },
          { value: 'cover', label: 'Cover', title: 'Fill the canvas, crop the overflow' },
          { value: 'stretch', label: 'Stretch', title: 'Fill the canvas, changing the aspect' },
        ]}
        onChange={(fit) => patchFraming({ fit })}
      />

      <SliderRow
        label="Scale"
        value={framed.scale}
        min={0.25}
        max={4}
        hardMin={0.05}
        hardMax={16}
        step={0.01}
        resetTo={1}
        onChange={(scale) => patchFraming({ scale }, 'source.scale')}
      />
      <SliderRow
        label="Offset X"
        value={framed.offsetX}
        min={-1}
        max={1}
        step={0.01}
        resetTo={0}
        onChange={(offsetX) => patchFraming({ offsetX }, 'source.offsetX')}
      />
      <SliderRow
        label="Offset Y"
        value={framed.offsetY}
        min={-1}
        max={1}
        step={0.01}
        resetTo={0}
        onChange={(offsetY) => patchFraming({ offsetY }, 'source.offsetY')}
      />
      <SliderRow
        label="Rotation"
        value={framed.rotation}
        min={-180}
        max={180}
        hardMin={-360}
        hardMax={360}
        step={1}
        resetTo={0}
        onChange={(rotation) => patchFraming({ rotation }, 'source.rotation')}
      />
      <ToggleRow
        label="Flip X"
        checked={framed.flipX}
        onChange={(flipX) => patchFraming({ flipX })}
      />
      <ToggleRow
        label="Flip Y"
        checked={framed.flipY}
        onChange={(flipY) => patchFraming({ flipY })}
      />
    </CollapsibleSection>
  );
};
