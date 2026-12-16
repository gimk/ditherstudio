/**
 * The step catalog popover (§6, "+ Add step"): search, then the steps grouped by
 * category, each with its icon, plain name and a one-line description.
 */

import React, { useMemo } from 'react';

import { STEP_CATALOG, type StepCategory, type StepInfo } from '../../../core/expr/catalog';
import { PickerList, type PickerItem } from './PickerList';
import { StepIcon } from './StepIcon';

const CATEGORY_ORDER: StepCategory[] = ['Tone', 'Quantize', 'Combine', 'Space', 'Range'];

export function catalogItems(): PickerItem[] {
  const ordered = [...STEP_CATALOG].sort(
    (a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category),
  );
  return ordered.map((info) => ({
    id: info.kind,
    group: info.category,
    name: info.name,
    description: info.description,
    icon: <StepIcon name={info.icon} />,
  }));
}

export const StepCatalog: React.FC<{
  anchor: HTMLElement | null;
  onPick: (info: StepInfo) => void;
  onClose: () => void;
}> = ({ anchor, onPick, onClose }) => {
  const items = useMemo(catalogItems, []);
  return (
    <PickerList
      title="Add a step"
      anchor={anchor}
      items={items}
      placeholder="Search steps…"
      onClose={onClose}
      onPick={(id) => {
        const info = STEP_CATALOG.find((entry) => entry.kind === id);
        if (info) onPick(info);
      }}
    />
  );
};
