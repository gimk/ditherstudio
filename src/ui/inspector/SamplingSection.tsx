/**
 * Sampling controls (§4.4). Phase 1 supports `area` and `center` only; the other
 * modes exist in the document but are not offered until they are implemented,
 * so nothing here can promise a result the engine cannot give.
 *
 * No frame: the Grid step page places `SamplingControls` in its "More" area.
 */

import React from 'react';

import { ChoiceRow, Hint } from './controlKit';
import { useLayer, useUpdateLayer } from './layerEdit';
import type { SamplingMode } from '../../core/document/types';

const MODES = [
  { value: 'area' as const, label: 'AREA', title: 'Average over the whole cell footprint' },
  { value: 'center' as const, label: 'CENTER', title: 'The single pixel at the cell center' },
];

export const SamplingControls: React.FC = () => {
  const layer = useLayer();
  const update = useUpdateLayer();
  const mode = layer.sampling.mode;
  const supported = mode === 'area' || mode === 'center';

  return (
    <>
      <ChoiceRow
        label="Mode"
        value={supported ? mode : 'area'}
        options={MODES}
        onChange={(next: SamplingMode) =>
          update((current) => ({ ...current, sampling: { mode: next } }))
        }
      />
      {!supported && (
        <Hint tone="warn">
          This file samples with “{mode}”, which this build does not run yet. AREA reads the same
          image, smoother.
        </Hint>
      )}
      <Hint>
        AREA averages in linear light, so pixelated edges keep their brightness. CENTER is the crisp,
        aliased look.
      </Hint>
    </>
  );
};
