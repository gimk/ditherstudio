/**
 * The floating top bar over the canvas. Two small islands, not a full-width bar,
 * so the artwork shows between them:
 * - left: the brand;
 * - right: view tools (before/after, side by side, canvas surround) and the
 *   button that opens or closes the settings sheet.
 */

import React from 'react';
import { Columns2, Download, PanelRight, SquareSplitHorizontal } from 'lucide-react';

import { toggleSplitView, useWorkspaceLayout } from '../workspace/Workspace';
import { ExportPopover } from './ExportPopover';
import {
  SURROUND_COLORS,
  closeSheet,
  openSheet,
  setCompare,
  setSurround,
  toggleExport,
  useShell,
  type Surround,
} from './uiState';

const SURROUNDS: readonly Surround[] = ['black', 'grey', 'paper'];

const SURROUND_LABELS: Record<Surround, string> = {
  black: 'Black surround',
  grey: 'Grey surround',
  paper: 'Paper surround',
};

export const TopBar: React.FC = () => {
  const compare = useShell((state) => state.compare);
  const surround = useShell((state) => state.surround);
  const exportOpen = useShell((state) => state.exportOpen);
  const sheetOpen = useShell((state) => state.sheetOpen);
  const sheetTab = useShell((state) => state.sheetTab);
  const [layout] = useWorkspaceLayout();
  const split = layout.kind !== 'leaf';

  return (
    <header className="cf-topbar">
      <div className="cf-brand cf-float">
        <span className="cf-brand-mark" aria-hidden="true" />
        Dither Studio
      </div>
      <div className="cf-topbar-actions cf-float" role="toolbar" aria-label="View">
        <button
          type="button"
          className="cf-icon-btn"
          aria-pressed={compare}
          aria-label="Compare with the original"
          title="Compare with the original (B)"
          onClick={() => setCompare(!compare)}
        >
          <SquareSplitHorizontal size={14} />
        </button>
        <button
          type="button"
          className="cf-icon-btn"
          aria-pressed={split}
          aria-label="Original side by side"
          title="Original side by side"
          onClick={toggleSplitView}
        >
          <Columns2 size={14} />
        </button>
        <span className="cf-sep" aria-hidden="true" />
        <div className="cf-swatches" role="group" aria-label="Canvas surround">
          {SURROUNDS.map((choice) => (
            <button
              key={choice}
              type="button"
              className="cf-swatch"
              aria-pressed={surround === choice}
              aria-label={SURROUND_LABELS[choice]}
              title={SURROUND_LABELS[choice]}
              style={{ background: SURROUND_COLORS[choice] }}
              onClick={() => setSurround(choice)}
            />
          ))}
        </div>
        <span className="cf-sep" aria-hidden="true" />
        <div className="cf-export">
          <button
            type="button"
            className="cf-text-btn"
            aria-pressed={exportOpen}
            aria-expanded={exportOpen}
            title="Export (E)"
            onClick={toggleExport}
          >
            <Download size={14} />
            Export
          </button>
          {exportOpen && <ExportPopover />}
        </div>
        <button
          type="button"
          className="cf-text-btn"
          aria-pressed={sheetOpen}
          title="All settings"
          onClick={() => (sheetOpen ? closeSheet() : openSheet(sheetTab))}
        >
          <PanelRight size={14} />
          Settings
        </button>
      </div>
    </header>
  );
};
