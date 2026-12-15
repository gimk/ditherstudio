/**
 * Content section (§4.6). Phase 1 draws one shape per cell; glyphs and image sets
 * come later (§12), so this section only writes `{ type: 'shape', shape }`.
 */

import React from 'react';
import { Shapes } from 'lucide-react';

import { CollapsibleSection } from '../widgets/CollapsibleSection';
import type { ShapeKind } from '../../core/document/types';
import { ChoiceRow, Hint } from './controlKit';
import { useLayer, useUpdateLayer } from './layerEdit';

const SHAPES: { value: ShapeKind; label: string; title: string }[] = [
  { value: 'square', label: 'SQUARE', title: 'Filled square: pixelate and mosaic' },
  { value: 'circle', label: 'CIRCLE', title: 'The halftone dot' },
  { value: 'ring', label: 'RING', title: 'Outlined dot' },
  { value: 'line', label: 'LINE', title: 'A stroke across the cell: engraving' },
];

export const ContentSection: React.FC = () => {
  const layer = useLayer();
  const update = useUpdateLayer();
  const content = layer.content;
  const shape = content.type === 'shape' ? content.shape : null;
  const shown = SHAPES.some((option) => option.value === shape);

  return (
    <CollapsibleSection
      title="Content"
      icon={<Shapes size={13} />}
      persistKey="rework-content"
      defaultOpen
      badge={shape ?? content.type}
    >
      <ChoiceRow
        label="Shape"
        value={shown && shape ? shape : 'square'}
        options={SHAPES}
        onChange={(next) =>
          update((current) => ({ ...current, content: { type: 'shape', shape: next } }))
        }
      />
      {content.type !== 'shape' && (
        <Hint tone="warn">
          This file draws “{content.type}” content, which this build does not edit yet. Picking a
          shape replaces it.
        </Hint>
      )}
      <Hint>Size 1 draws a shape exactly one cell wide. Values above 1 overlap the neighbours.</Hint>
    </CollapsibleSection>
  );
};
