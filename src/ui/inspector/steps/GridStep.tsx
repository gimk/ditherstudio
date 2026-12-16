/** Step page "Grid": the grid stack, then how the selected grid cuts the image into cells. */

import React from 'react';

import { GridMainControls, GridPlacementControls } from '../GridSection';
import { GridStack } from '../GridStack';
import { SamplingControls } from '../SamplingSection';
import { openSheet } from '../../layout/canvasFirst/uiState';
import type { StepId } from '../../layout/canvasFirst/uiState';
import { More } from './More';

export interface GridStepProps {
  /** Popover mode: the stack + main grid controls. Sheet mode (default): the full page. */
  compact?: boolean;
}

export const GridStep: React.FC<GridStepProps> = ({ compact = false }) => {
  if (compact) {
    return (
      <div className="step-page">
        <GridStack />
        <GridMainControls />
      </div>
    );
  }

  const nextStep: StepId = 'content';

  return (
    <div className="step-page">
      <GridStack />
      <GridMainControls />

      <More label="Placement and sampling" persistKey="grid-more">
        <GridPlacementControls />
        <SamplingControls />
      </More>

      <button type="button" className="btn step-next" onClick={() => openSheet(nextStep)}>
        Next: Content →
      </button>
    </div>
  );
};
