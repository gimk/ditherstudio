/**
 * Canvas section: the output size in output units and what is behind the cells
 * (§4.1, §4.6 "background colour is set on the canvas, not per layer").
 *
 * The aspect lock is UI state: it decides what a width edit does to the height,
 * and it is not worth a document field or an undo step.
 */

import React, { useState } from 'react';
import { Frame } from 'lucide-react';

import { CollapsibleSection } from '../widgets/CollapsibleSection';
import { ColorRow, RowShell, ToggleRow } from './controlKit';
import { useDocumentSlice, useUpdateProject } from './layerEdit';
import { NumberInput } from '../widgets/controlPrimitives';
import { BLACK } from '../../core/expr/links';
import { colorToHex } from './colorHex';

const MIN_SIZE = 16;
const MAX_SIZE = 8192;

export const CanvasSection: React.FC = () => {
  const update = useUpdateProject();
  const canvas = useDocumentSlice((project) => project.canvas);
  const [lockAspect, setLockAspect] = useState(true);

  const aspect = canvas.width / canvas.height;

  const setWidth = (width: number, coalesceKey?: string): void => {
    update(
      (project) => {
        const next = { ...project.canvas, width };
        if (lockAspect) next.height = Math.max(MIN_SIZE, Math.min(MAX_SIZE, Math.round(width / aspect)));
        return { ...project, canvas: next };
      },
      coalesceKey ? { coalesceKey } : undefined,
    );
  };

  const setHeight = (height: number, coalesceKey?: string): void => {
    update(
      (project) => {
        const next = { ...project.canvas, height };
        if (lockAspect) next.width = Math.max(MIN_SIZE, Math.min(MAX_SIZE, Math.round(height * aspect)));
        return { ...project, canvas: next };
      },
      coalesceKey ? { coalesceKey } : undefined,
    );
  };

  const backgroundHex = canvas.background === 'transparent' ? colorToHex(BLACK) : colorToHex(canvas.background);
  const transparent = canvas.background === 'transparent';

  return (
    <CollapsibleSection
      title="Canvas"
      icon={<Frame size={13} />}
      persistKey="rework-canvas"
      defaultOpen
      badge={`${canvas.width} × ${canvas.height}`}
    >
      <RowShell label="Width">
        <NumberInput
          value={canvas.width}
          min={MIN_SIZE}
          max={MAX_SIZE}
          step={1}
          onChange={(width) => setWidth(width, 'canvas.width')}
        />
      </RowShell>
      <RowShell label="Height">
        <NumberInput
          value={canvas.height}
          min={MIN_SIZE}
          max={MAX_SIZE}
          step={1}
          onChange={(height) => setHeight(height, 'canvas.height')}
        />
      </RowShell>
      <ToggleRow
        label="Keep aspect"
        checked={lockAspect}
        title="On: changing one side rescales the other. Off: the two sides are independent."
        onChange={setLockAspect}
      />
      <ToggleRow
        label="Transparent background"
        checked={transparent}
        onChange={(on) =>
          update((project) => ({
            ...project,
            canvas: { ...project.canvas, background: on ? 'transparent' : BLACK },
          }))
        }
      />
      <ColorRow
        label="Background"
        muted={transparent}
        value={canvas.background === 'transparent' ? BLACK : canvas.background}
        onChange={(color) =>
          update((project) => ({ ...project, canvas: { ...project.canvas, background: color } }))
        }
      />
      <p className="rework-hint">
        Output units. Cell size is a fraction of the canvas, so resizing keeps the column count.
        {transparent ? ' Background is transparent.' : ` Background ${backgroundHex.toUpperCase()}.`}
      </p>
    </CollapsibleSection>
  );
};
