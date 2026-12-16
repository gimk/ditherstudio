/**
 * The floating top bar over the canvas: the brand, the before/after toggle, the
 * surround colour picker, and the button that opens or closes the settings sheet.
 */

import React from 'react';

import { SURROUND_COLORS, closeSheet, openSheet, setCompare, setSurround, useShell, type Surround } from './uiState';

const SURROUNDS: readonly Surround[] = ['black', 'grey', 'paper'];

const SURROUND_LABELS: Record<Surround, string> = {
  black: 'Black surround',
  grey: 'Grey surround',
  paper: 'Paper surround',
};

export const TopBar: React.FC = () => {
  const compare = useShell((state) => state.compare);
  const surround = useShell((state) => state.surround);
  const sheetOpen = useShell((state) => state.sheetOpen);
  const sheetTab = useShell((state) => state.sheetTab);

  return (
    <header className="cf-topbar cf-float">
      <div className="cf-brand">DITHER STUDIO</div>
      <div className="cf-topbar-actions">
        <button
          type="button"
          className="btn cf-icon-btn"
          aria-pressed={compare}
          aria-label="Compare with the original"
          title="Compare with the original (B)"
          onClick={() => setCompare(!compare)}
        >
          A|B
        </button>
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
        <button
          type="button"
          className="btn"
          aria-pressed={sheetOpen}
          onClick={() => (sheetOpen ? closeSheet() : openSheet(sheetTab))}
        >
          All settings
        </button>
      </div>
    </header>
  );
};
