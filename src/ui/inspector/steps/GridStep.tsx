/** Step page "Grid" (Phase 5b): how the image is cut into cells. */

import React from 'react';

import { setLayerGridFrom } from '../../../core/document/layers';
import { GridMainControls, GridPlacementControls } from '../GridSection';
import { SamplingControls } from '../SamplingSection';
import { useDocumentSlice, useLayer, useUpdateProject } from '../layerEdit';
import { openSheet } from '../../layout/canvasFirst/uiState';
import type { StepId } from '../../layout/canvasFirst/uiState';
import { More } from './More';

export interface GridStepProps {
  /** Popover mode: only the main controls. Sheet mode (default): the full page. */
  compact?: boolean;
}

export const GridStep: React.FC<GridStepProps> = ({ compact = false }) => {
  const layer = useLayer();
  const layers = useDocumentSlice((project) => project.layers);
  const updateProject = useUpdateProject();
  const gridSource = layer.gridFrom ? layers.find((candidate) => candidate.id === layer.gridFrom) : undefined;

  const sharedNotice = gridSource ? (
    <div className="rework-shared-grid">
      <p className="rework-hint">Uses the grid of {gridSource.name}.</p>
      <button
        type="button"
        className="btn"
        onClick={() => updateProject((project) => setLayerGridFrom(project, layer.id, undefined))}
      >
        Use own grid
      </button>
    </div>
  ) : null;

  if (compact) {
    return (
      <div className="step-page">
        {sharedNotice ?? <GridMainControls />}
      </div>
    );
  }

  const nextStep: StepId = 'content';

  return (
    <div className="step-page">
      {sharedNotice ?? <GridMainControls />}

      {gridSource ? (
        <More label="Sampling" persistKey="grid-more">
          <SamplingControls />
        </More>
      ) : (
        <More label="Placement and sampling" persistKey="grid-more">
          <GridPlacementControls />
          <SamplingControls />
        </More>
      )}

      <button type="button" className="btn step-next" onClick={() => openSheet(nextStep)}>
        Next: Content →
      </button>
    </div>
  );
};
