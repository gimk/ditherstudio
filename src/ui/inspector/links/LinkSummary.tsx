/**
 * One-line summary of a linked property or derived channel (§6), read like a
 * value: what it follows on the left, what the property gets on the right.
 *
 *   Darkness · Invert · Dither 4                 0–1.2×
 *   ƒ darkness, Amount                          formula
 *
 * Clicking it toggles the inline chain editor, or, in the popover, opens the
 * editor in the side panel (`opensSheet`), which the button says up front.
 */

import React, { useMemo } from 'react';
import { ChevronDown, ChevronRight, PanelRight, TriangleAlert } from 'lucide-react';

import type { Expr } from '../../../core/document/types';
import { isCustomLink } from '../../../core/expr/chainTypes';
import { toChain } from '../../../core/expr/chain';
import { printFormula } from '../../../core/expr/formula';
import { colorToHex } from '../colorHex';
import { chainSummary, formulaInputs, summaryText, type NameLookup } from './linkModel';

export const LinkSummary: React.FC<{
  expr: Expr;
  names: NameLookup;
  unit?: string;
  expanded: boolean;
  onToggle: () => void;
  /** The editor opens in the side panel rather than under the row. */
  opensSheet?: boolean;
  /** A formula draft that does not parse: shown instead of the output. */
  error?: string | null;
}> = ({ expr, names, unit = '', expanded, onToggle, opensSheet = false, error = null }) => {
  const view = useMemo(() => toChain(expr), [expr]);
  const custom = isCustomLink(view);
  const segments = useMemo(
    () => (custom ? null : chainSummary(view, names, unit)),
    [custom, view, names, unit],
  );
  const inputs = useMemo(
    () => (custom ? formulaInputs(view.custom, names) : []),
    [custom, view, names],
  );
  const fullText = useMemo(
    () => (custom ? printFormula(view.custom, names) : summaryText(segments!)),
    [custom, view, names, segments],
  );

  const output = segments?.find((seg) => seg.role === 'output') ?? null;
  const lead = segments?.filter((seg) => seg.role !== 'output') ?? [];

  const title = error
    ? `The formula has an error: ${error}`
    : `${fullText}${opensSheet ? ' — opens in the side panel' : ''}`;

  let chevron: React.ReactNode;
  if (opensSheet) chevron = <PanelRight size={12} />;
  else if (expanded) chevron = <ChevronDown size={12} />;
  else chevron = <ChevronRight size={12} />;

  return (
    <button
      type="button"
      className={`rl-summary${expanded ? ' is-open' : ''}${error ? ' has-error' : ''}`}
      aria-expanded={opensSheet ? undefined : expanded}
      title={title}
      onClick={onToggle}
    >
      <span className="rl-summary-text">
        {custom ? (
          <>
            <span className="rl-summary-fx" aria-hidden>
              ƒ
            </span>
            <span className="rl-summary-source">
              {inputs.length > 0 ? inputs.join(', ') : 'constant'}
            </span>
          </>
        ) : (
          lead.map((seg, i) => (
            <React.Fragment key={i}>
              {i > 0 && (
                <span className="rl-summary-sep" aria-hidden>
                  ·
                </span>
              )}
              <span
                className={`${seg.role === 'source' ? 'rl-summary-source' : 'rl-summary-step'}${seg.disabled ? ' is-disabled' : ''}`}
              >
                {seg.text}
              </span>
            </React.Fragment>
          ))
        )}
      </span>

      {error ? (
        <span className="rl-summary-out is-error">
          <TriangleAlert size={12} aria-hidden /> Formula error
        </span>
      ) : custom ? (
        <span className="rl-summary-out is-quiet">formula</span>
      ) : output ? (
        <span className={`rl-summary-out${output.reversed ? ' is-reversed' : ''}`}>
          {output.colors ? (
            <span className="rl-summary-grad" aria-label={output.text}>
              <span className="rl-summary-swatch" style={{ backgroundColor: colorToHex(output.colors[0]) }} />
              <span className="rl-summary-grad-line" aria-hidden />
              <span className="rl-summary-swatch" style={{ backgroundColor: colorToHex(output.colors[1]) }} />
            </span>
          ) : (
            output.text
          )}
        </span>
      ) : null}

      <span className="rl-summary-chev" aria-hidden>
        {chevron}
      </span>
    </button>
  );
};
