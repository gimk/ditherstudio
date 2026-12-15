/**
 * One-line summary of a linked property or derived channel (§6):
 * `● Darkness → Invert → Dither 4 → 0 … 1.2`.
 * Clicking it toggles the inline chain editor.
 */

import React, { useMemo } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

import type { Expr } from '../../../core/document/types';
import { isCustomLink } from '../../../core/expr/chainTypes';
import { toChain } from '../../../core/expr/chain';
import { printFormula } from '../../../core/expr/formula';
import { colorToHex } from '../colorHex';
import { chainSummary, summaryText, type NameLookup } from './linkModel';

export const LinkSummary: React.FC<{
  expr: Expr;
  names: NameLookup;
  unit?: string;
  expanded: boolean;
  onToggle: () => void;
}> = ({ expr, names, unit = '', expanded, onToggle }) => {
  const view = useMemo(() => toChain(expr), [expr]);
  const custom = isCustomLink(view);
  const segments = useMemo(
    () => (custom ? null : chainSummary(view, names, unit)),
    [custom, view, names, unit],
  );
  const fullText = useMemo(
    () => (custom ? printFormula(view.custom, names) : summaryText(segments!)),
    [custom, view, names, segments],
  );

  return (
    <button
      type="button"
      className={`rl-summary${expanded ? ' is-open' : ''}`}
      aria-expanded={expanded}
      title={fullText}
      onClick={onToggle}
    >
      <span className="rl-summary-dot" aria-hidden>
        ●
      </span>
      <span className="rl-summary-text">
        {custom ? (
          <span className="rl-summary-seg">Custom formula</span>
        ) : (
          segments!.map((seg, i) => (
            <React.Fragment key={i}>
              {i > 0 && (
                <span className="rl-summary-arrow" aria-hidden>
                  →
                </span>
              )}
              <span className={`rl-summary-seg${seg.disabled ? ' is-disabled' : ''}`}>
                {seg.colors ? (
                  <span className="rl-summary-grad">
                    <span
                      className="rl-summary-swatch"
                      style={{ backgroundColor: colorToHex(seg.colors[0]) }}
                    />
                    <span>→</span>
                    <span
                      className="rl-summary-swatch"
                      style={{ backgroundColor: colorToHex(seg.colors[1]) }}
                    />
                  </span>
                ) : (
                  seg.text
                )}
              </span>
            </React.Fragment>
          ))
        )}
      </span>
      <span className="rl-summary-chev" aria-hidden>
        {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
      </span>
    </button>
  );
};
