/**
 * The inline link editor (§6): header (`Steps | Formula`), the chain of
 * step cards with live histograms and canvas heat-map hover, or the formula tab,
 * then a quiet footer to unlink.
 */

import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Code2, Trash2 } from 'lucide-react';

import type { Expr, PropertyId } from '../../../core/document/types';
import type { Chain } from '../../../core/expr/chainTypes';
import { isCustomLink } from '../../../core/expr/chainTypes';
import { fromChain, keepUids, toChain } from '../../../core/expr/chain';
import { printFormula } from '../../../core/expr/formula';
import type { FieldSummary } from '../../../engine/inspectTypes';
import { useInspection } from '../../layout/engineContext';
import { useDocumentSlice } from '../layerEdit';
import { CardFrame } from './CardFrame';
import { ChainColumn } from './ChainColumn';
import { ChainEditorProvider, type WriteOpts } from './chainContext';
import { FormulaEditor } from './FormulaEditor';
import { useFormulaDraft } from './formulaDrafts';
import { exprKey } from '../../../core/expr/evaluate';
import { errorForCard, planInspection, type NameLookup, type OutputSpec } from './linkModel';

export interface ChainEditorProps {
  target: PropertyId | 'derived';
  layerIndex?: number;
  expr: Expr;
  spec: OutputSpec | null;
  excludeDerivedIds?: readonly string[];
  onCommit: (expr: Expr, opts?: WriteOpts) => void;
  onUnlink?: () => void;
  onClose?: () => void;
  /** Where broken formula text is kept when the editor closes (see formulaDrafts). */
  draftKey?: string;
}

export const ChainEditor: React.FC<ChainEditorProps> = ({
  target,
  layerIndex = 0,
  expr,
  spec,
  excludeDerivedIds = [],
  onCommit,
  onUnlink,
  onClose,
  draftKey,
}) => {
  const derived = useDocumentSlice((project) => project.channels);
  const knobs = useDocumentSlice((project) => project.knobs);
  const names: NameLookup = useMemo(() => ({ derived, knobs }), [derived, knobs]);

  // A broken draft reopens on the formula tab, where it can be fixed.
  const draft = useFormulaDraft(draftKey);
  const hasDraft = draft !== null && draft.base === exprKey(expr);
  const [tab, setTab] = useState<'steps' | 'formula'>(hasDraft ? 'formula' : 'steps');
  const [formulaInvalid, setFormulaInvalid] = useState(hasDraft);
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [lastInserted, setLastInserted] = useState<string | null>(null);

  // Each edit writes an expression and reads it back as a chain. Reading gives
  // fresh step uids, and the cards are keyed by uid: without the old uids every
  // edit would mount new cards and close their panels (the curve, for example).
  const lastChain = useRef<Chain | null>(null);
  const view = useMemo(() => {
    const fresh = toChain(expr);
    if (isCustomLink(fresh) || !lastChain.current) return fresh;
    return keepUids(lastChain.current, fresh);
  }, [expr]);
  if (!isCustomLink(view)) lastChain.current = view;
  const custom = isCustomLink(view);
  const plan = useMemo(() => (custom ? null : planInspection(view)), [custom, view]);
  const inspectExprs = useMemo(() => (plan ? plan.exprs : [expr]), [plan, expr]);

  const heatmapIndex = useMemo(() => {
    if (hoverKey === null) return null;
    if (!plan) return hoverKey === 'custom' ? 0 : null;
    return plan.index.get(hoverKey) ?? null;
  }, [hoverKey, plan]);

  const inspection = useInspection(layerIndex, inspectExprs, heatmapIndex);

  // Keep the last non-null summary per card key so bars stay steady while pending.
  const cachedSummaries = useRef(new Map<string, FieldSummary>());
  if (plan) {
    plan.keys.forEach((key, idx) => {
      const summary = inspection.summaries[idx];
      if (summary) cachedSummaries.current.set(key, summary);
    });
  } else if (inspection.summaries[0]) {
    cachedSummaries.current.set('custom', inspection.summaries[0]);
  }

  const histogram = useCallback(
    (key: string): FieldSummary | undefined => {
      const idx = plan ? plan.index.get(key) : key === 'custom' ? 0 : undefined;
      const live = idx !== undefined ? inspection.summaries[idx] : null;
      return live ?? cachedSummaries.current.get(key);
    },
    [plan, inspection.summaries],
  );

  const error = useCallback(
    (key: string): string | null => {
      if (!plan) return key === 'custom' ? (inspection.errors[0] ?? null) : null;
      const idx = plan.index.get(key);
      return idx !== undefined ? errorForCard(inspection.errors, idx) : null;
    },
    [plan, inspection.errors],
  );

  const ctxValue = useMemo(
    () => ({
      target,
      names,
      knobs,
      spec,
      excludeDerivedIds,
      histogram,
      error,
      setHover: setHoverKey,
      lastInserted,
      markInserted: setLastInserted,
    }),
    [target, names, knobs, spec, excludeDerivedIds, histogram, error, lastInserted],
  );

  const handleValidChange = useCallback((valid: boolean) => {
    setFormulaInvalid(!valid);
  }, []);

  return (
    <div
      className="rl-editor"
      onMouseLeave={() => setHoverKey(null)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && onClose) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="rl-editor-head">
        <div className="rl-tabs" role="tablist" aria-label="Link editor mode">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'steps'}
            className={`rl-tab${tab === 'steps' ? ' is-active' : ''}`}
            onClick={() => setTab('steps')}
          >
            Steps
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'formula'}
            className={`rl-tab${tab === 'formula' ? ' is-active' : ''}`}
            onClick={() => setTab('formula')}
          >
            <span>Formula</span>
            {formulaInvalid && (
              <span className="rl-warn-dot" title="The formula has an error" aria-label="Formula error" />
            )}
          </button>
        </div>
      </div>

      {tab === 'steps' ? (
        <ChainEditorProvider value={ctxValue}>
          {custom ? (
            <div className="rl-column">
              <CardFrame
                cardKey="custom"
                className="rl-custom"
                icon={<Code2 size={13} aria-hidden />}
                title="Custom formula"
              >
                <pre className="rl-custom-code">{printFormula(view.custom, names)}</pre>
                <button
                  type="button"
                  className="btn btn-sm rl-wide-btn"
                  onClick={() => setTab('formula')}
                >
                  Edit formula
                </button>
              </CardFrame>
            </div>
          ) : (
            <ChainColumn
              chain={view}
              columnId="top"
              depth={0}
              onChange={(nextChain, opts) => {
                lastChain.current = nextChain;
                onCommit(fromChain(nextChain), opts);
              }}
            />
          )}
        </ChainEditorProvider>
      ) : (
        <FormulaEditor
          expr={expr}
          target={target}
          names={names}
          onCommit={(nextExpr) => {
            setFormulaInvalid(false);
            onCommit(nextExpr);
          }}
          onValidChange={handleValidChange}
          draftKey={draftKey}
        />
      )}

      {onUnlink && (
        <div className="rl-editor-foot">
          <button
            type="button"
            className="rl-unlink-btn"
            title="Remove the link and go back to the fixed value this had before"
            onClick={onUnlink}
          >
            <Trash2 size={12} aria-hidden /> Remove link
          </button>
        </div>
      )}
    </div>
  );
};
