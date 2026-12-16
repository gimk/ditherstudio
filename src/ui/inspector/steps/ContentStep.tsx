/** Step page "Content" (Phase 5b): what each cell draws, then the optional settings. */

import React from 'react';

import { ContentOptionsControls, ContentTypeControls, contentHasOptions } from '../ContentSection';
import { DrawControls } from '../DrawSection';
import { useLayer } from '../layerEdit';
import { openSheet } from '../../layout/canvasFirst/uiState';
import type { StepId } from '../../layout/canvasFirst/uiState';
import { More } from './More';
import './pages.css';

export interface ContentStepProps {
  /** Popover mode: only the main controls. Sheet mode (default): the full page. */
  compact?: boolean;
}

export const ContentStep: React.FC<ContentStepProps> = ({ compact = false }) => {
  const layer = useLayer();

  if (compact) {
    return (
      <div className="step-page">
        <div className="step-main">
          <ContentTypeControls />
        </div>
      </div>
    );
  }

  const nextStep: StepId = 'drive';

  return (
    <div className="step-page">
      <p className="step-intro">Choose what each cell draws.</p>

      <div className="step-main">
        <ContentTypeControls />
      </div>

      {contentHasOptions(layer.content) && (
        <More label="Options" persistKey="content-options">
          <ContentOptionsControls />
        </More>
      )}

      <More label="Draw order and blend" summary="order, blend" persistKey="content-draw">
        <DrawControls />
      </More>

      <button type="button" className="btn step-next" onClick={() => openSheet(nextStep)}>
        Next: Drive →
      </button>
    </div>
  );
};
