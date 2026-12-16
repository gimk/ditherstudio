/** Step page "Drive" (Phase 5b): link what the image shows to what each cell draws. */

import React, { useEffect } from 'react';
import { Link2 } from 'lucide-react';

import type { PropertyId } from '../../../core/document/types';
import { ChannelsControls } from '../ChannelsSection';
import { KnobsControls } from '../KnobsSection';
import { PropertyRows } from '../PropertiesSection';
import { useDocumentSlice, useLayer } from '../layerEdit';
import { useOpenEditor } from '../links/chainContext';
import { openSheet } from '../../layout/canvasFirst/uiState';
import { More } from './More';

export interface DriveStepProps {
  /** Popover mode: only the main rows. Sheet mode (default): the full page. */
  compact?: boolean;
}

/** The rows a page shows first: size and colour, the choice, then the shape's own parameters. */
const MAIN_PROPS: readonly PropertyId[] = [
  'size',
  'color',
  'tintAmount',
  'choice',
  'rotation',
  'opacity',
  'roundness',
  'thickness',
  'points',
  'innerRadius',
  'sides',
];

const OUTLINE_PROPS: readonly PropertyId[] = ['strokeWidth', 'strokeColor'];

export const DriveStep: React.FC<DriveStepProps> = ({ compact = false }) => {
  const layer = useLayer();
  const { openKey } = useOpenEditor();
  const knobCount = useDocumentSlice((project) => project.knobs.length);
  const channelCount = useDocumentSlice((project) => project.channels.length);
  // A closed Outline section still says when something inside follows the image.
  const outlineLinked = OUTLINE_PROPS.filter((id) => layer.props[id]?.kind === 'link').length;

  // A link editor is too large for a popover: opening one moves to the sheet,
  // which keeps the same open key and so shows the editor open.
  useEffect(() => {
    if (compact && openKey !== null) openSheet('drive');
  }, [compact, openKey]);

  if (compact) {
    return (
      <div className="step-page">
        <div className="step-main">
          <PropertyRows props={MAIN_PROPS} compact />
        </div>
      </div>
    );
  }

  return (
    <div className="step-page">
      {/* The one key to the colour code: green marks a value that follows the image. */}
      <p className="drive-legend">
        <span className="drive-legend-bar" aria-hidden />
        <Link2 size={13} className="drive-legend-icon" aria-hidden />
        <span>
          <strong>Green</strong>: follows the image, one value per cell.
        </span>
      </p>

      <div className="step-main">
        <PropertyRows props={MAIN_PROPS} />
      </div>

      {layer.content.type === 'shape' && (
        <More
          label="Outline"
          summary={outlineLinked > 0 ? `${outlineLinked} linked` : undefined}
          persistKey="drive-outline"
        >
          <PropertyRows props={OUTLINE_PROPS} />
        </More>
      )}

      <More label="Knobs" count={knobCount} persistKey="drive-knobs">
        <KnobsControls />
      </More>

      <More label="Custom channels" count={channelCount} persistKey="drive-channels">
        <ChannelsControls />
      </More>
    </div>
  );
};
