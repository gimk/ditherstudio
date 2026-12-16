/**
 * The floating dock at the bottom centre of the canvas.
 *
 * Source comes first, on its own: every layer draws from the same image, so the
 * source is above the layers. Then, after a separator, the layer tools — Layers
 * picks the level, Grid, Content and Drive edit the selected layer — with no
 * separator between them, because they all act on that one layer. Then the usual
 * separator and Looks. Each button shows its keyboard key and opens or closes its
 * popover.
 */

import React from 'react';

import { LinkedBadge } from './LinkedBadge';
import { togglePopover, useShell, type PopoverId } from './uiState';

interface DockItem {
  id: PopoverId;
  label: string;
  key: string;
}

const SOURCE_ITEM: DockItem = { id: 'source', label: 'Source', key: 'S' };

/** The level and the steps that act on the selected layer: no separators inside. */
const LAYER_ITEMS: readonly DockItem[] = [
  { id: 'layers', label: 'Layers', key: 'Y' },
  { id: 'grid', label: 'Grid', key: 'G' },
  { id: 'content', label: 'Content', key: 'C' },
  { id: 'drive', label: 'Drive', key: 'D' },
];

const LOOKS_ITEM: DockItem = { id: 'looks', label: 'Looks', key: 'L' };

const DockButton: React.FC<{ item: DockItem }> = ({ item }) => {
  const active = useShell((state) => state.popover === item.id);
  return (
    <button
      type="button"
      className={active ? 'cf-dock-btn is-active' : 'cf-dock-btn'}
      data-popover-id={item.id}
      aria-expanded={active}
      onClick={() => togglePopover(item.id)}
    >
      {item.label}
      {item.id === 'drive' && <LinkedBadge errorsOnly />}
      <span className="cf-key">{item.key}</span>
    </button>
  );
};

export const Dock: React.FC = () => (
  <div className="cf-dock cf-float" role="toolbar" aria-label="Tools">
    <DockButton item={SOURCE_ITEM} />
    <span className="cf-dock-sep" aria-hidden="true" />
    {LAYER_ITEMS.map((item) => (
      <DockButton key={item.id} item={item} />
    ))}
    <span className="cf-dock-sep" aria-hidden="true" />
    <DockButton item={LOOKS_ITEM} />
  </div>
);
