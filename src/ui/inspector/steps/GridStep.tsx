/** Step page "Grid" (Phase 5b): how the image is cut into cells. */

import React from 'react';

import { GridMainControls, GridPlacementControls } from '../GridSection';
import { SamplingControls } from '../SamplingSection';
import { openSheet } from '../../layout/canvasFirst/uiState';
import type { StepId } from '../../layout/canvasFirst/uiState';
import { More } from './More';
import './pages.css';

export interface GridStepProps {
  /** Popover mode: only the main controls. Sheet mode (default): the full page. */
  compact?: boolean;
}

export const GridStep: React.FC<GridStepProps> = ({ compact = false }) => {
  if (compact) {
    return (
      <div className="step-page">
        <GridMainControls />
      </div>
    );
  }

  const nextStep: StepId = 'content';

  return (
    <div className="step-page">
      <p className="step-intro">Choose how the image is cut into cells.</p>

      <GridMainControls />

      <More
        label="Placement and sampling"
        summary="offset, jitter, seed, outside, sampling"
        persistKey="grid-more"
      >
        <GridPlacementControls />
        <SamplingControls />
      </More>

      <button type="button" className="btn step-next" onClick={() => openSheet(nextStep)}>
        Next: Content →
      </button>
    </div>
  );
};
