/**
 * One leaf of the layout: a slim header (what the pane shows, split, settings,
 * close) above the pane body. The body is passed in; the header knows nothing
 * about the engine or the image.
 */

import React from 'react';
import { Columns2, Rows2, SlidersHorizontal, X } from 'lucide-react';

import type { PaneKind, SplitDirection } from './layoutTree';

export interface PaneProps {
  kind: PaneKind;
  /** The Output option is disabled when another pane already is the output. */
  outputDisabled: boolean;
  /** The Original option is disabled for the only output pane. */
  originalDisabled: boolean;
  canClose: boolean;
  /** The header is shown only when the view is split; a lone output needs none. */
  showHeader?: boolean;
  onKind: (kind: PaneKind) => void;
  onSplit: (direction: SplitDirection) => void;
  onClose: () => void;
  /** Only the original pane has image settings; undefined hides the button. */
  settingsOpen?: boolean;
  onToggleSettings?: () => void;
  children: React.ReactNode;
}

export const Pane: React.FC<PaneProps> = ({
  kind,
  outputDisabled,
  originalDisabled,
  canClose,
  showHeader = true,
  onKind,
  onSplit,
  onClose,
  settingsOpen,
  onToggleSettings,
  children,
}) => (
  <section className="ws-pane">
    {showHeader && (
    <header className="ws-pane-header">
      <select
        className="ws-select"
        aria-label="Pane content"
        value={kind}
        onChange={(event) => onKind(event.target.value as PaneKind)}
      >
        <option value="output" disabled={outputDisabled}>
          Output
        </option>
        <option value="original" disabled={originalDisabled}>
          Original
        </option>
      </select>
      <span className="ws-spacer" />
      {onToggleSettings && (
        <button
          type="button"
          className={`ws-icon-btn${settingsOpen ? ' is-active' : ''}`}
          aria-label="Image settings"
          aria-pressed={settingsOpen ? 'true' : 'false'}
          title="Image settings: framing, tone, output canvas"
          onClick={onToggleSettings}
        >
          <SlidersHorizontal size={14} />
        </button>
      )}
      <button
        type="button"
        className="ws-icon-btn"
        aria-label="Split right"
        title="Split right"
        onClick={() => onSplit('row')}
      >
        <Columns2 size={14} />
      </button>
      <button
        type="button"
        className="ws-icon-btn"
        aria-label="Split down"
        title="Split down"
        onClick={() => onSplit('column')}
      >
        <Rows2 size={14} />
      </button>
      {canClose && (
        <button type="button" className="ws-icon-btn" aria-label="Close pane" title="Close pane" onClick={onClose}>
          <X size={14} />
        </button>
      )}
    </header>
    )}
    <div className="ws-pane-body">{children}</div>
  </section>
);
