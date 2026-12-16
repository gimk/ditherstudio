/**
 * Level 3 formula editor (§6, §5.3): monospace multi-line field with a mirrored
 * error-underline layer, clickable "Did you mean …?" fixes, and a completions popup.
 * Commits on Cmd/Ctrl+Enter or blur when valid; while invalid, the link keeps its
 * last valid expression and the tab shows a warning dot.
 */

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { Expr, PropertyId } from '../../../core/document/types';
import { exprKey } from '../../../core/expr/evaluate';
import { completions, printFormula, type FormulaError } from '../../../core/expr/formula';
import {
  analyzeFormula,
  applyCompletion,
  applySuggestion,
  expectedType,
  underlineSegments,
  wantsCompletions,
} from './formulaState';
import type { NameLookup } from './linkModel';
import { getFormulaDraft, setFormulaDraft } from './formulaDrafts';

export const FormulaEditor: React.FC<{
  expr: Expr;
  target: PropertyId | 'derived';
  names: NameLookup;
  onCommit: (expr: Expr) => void;
  onValidChange?: (valid: boolean) => void;
  /** Where broken text is kept when the editor closes (see formulaDrafts). */
  draftKey?: string;
}> = ({ expr, target, names, onCommit, onValidChange, draftKey }) => {
  const printed = useMemo(() => printFormula(expr, names), [expr, names]);
  const currentKey = useMemo(() => exprKey(expr), [expr]);

  // Reopening over a broken draft brings the draft back, not the stored formula.
  const [text, setText] = useState(() => {
    const draft = draftKey ? getFormulaDraft(draftKey) : null;
    return draft && draft.base === currentKey ? draft.text : printed;
  });
  const [cursor, setCursor] = useState(text.length);
  const [popupOpen, setPopupOpen] = useState(false);
  const [popupIndex, setPopupIndex] = useState(0);

  const lastSyncedKey = useRef(currentKey);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const backdropRef = useRef<HTMLPreElement>(null);
  const pendingCursor = useRef<number | null>(null);

  // Sync from outside (undo/redo, Steps tab edit) when the stored expr changes.
  useEffect(() => {
    if (currentKey !== lastSyncedKey.current) {
      lastSyncedKey.current = currentKey;
      setText(printed);
      if (draftKey) setFormulaDraft(draftKey, null);
    }
  }, [currentKey, printed, draftKey]);

  useLayoutEffect(() => {
    const pos = pendingCursor.current;
    if (pos === null || !textareaRef.current) return;
    pendingCursor.current = null;
    textareaRef.current.focus();
    textareaRef.current.setSelectionRange(pos, pos);
  });

  const expected = expectedType(target);
  const status = useMemo(() => analyzeFormula(text, names, expected), [text, names, expected]);

  useEffect(() => {
    onValidChange?.(status.ok);
  }, [status.ok, onValidChange]);

  // Keep broken text outside the editor, so the row can show it after closing.
  useEffect(() => {
    if (!draftKey) return;
    if (status.ok) setFormulaDraft(draftKey, null);
    else
      setFormulaDraft(draftKey, {
        text,
        message: (status.errors[0]?.message ?? 'The formula has an error.').replace(/\*/g, ''),
        base: currentKey,
      });
  }, [draftKey, status, text, currentKey]);

  const discard = (): void => {
    setText(printed);
    setPopupOpen(false);
    if (draftKey) setFormulaDraft(draftKey, null);
  };

  const items = useMemo(
    () => (popupOpen ? completions(text, cursor, names) : []),
    [popupOpen, text, cursor, names],
  );

  useEffect(() => {
    setPopupIndex(0);
  }, [text, cursor, popupOpen]);

  const commitIfValid = (nextStatus = status): void => {
    if (!nextStatus.ok) return;
    const nextKey = exprKey(nextStatus.expr);
    if (nextKey !== lastSyncedKey.current) {
      lastSyncedKey.current = nextKey;
      onCommit(nextStatus.expr);
    }
  };

  const handleChange = (event: React.ChangeEvent<HTMLTextAreaElement>): void => {
    const nextText = event.target.value;
    const nextCursor = event.target.selectionStart ?? nextText.length;
    setText(nextText);
    setCursor(nextCursor);
    setPopupOpen(wantsCompletions(nextText, nextCursor));
  };

  const handleSelect = (event: React.SyntheticEvent<HTMLTextAreaElement>): void => {
    setCursor(event.currentTarget.selectionStart ?? text.length);
  };

  const insertCompletion = (index: number): void => {
    const item = items[index];
    if (!item) return;
    const applied = applyCompletion(text, cursor, item);
    setText(applied.text);
    setCursor(applied.cursor);
    setPopupOpen(false);
    pendingCursor.current = applied.cursor;
  };

  const fixSuggestion = (error: FormulaError): void => {
    const nextText = applySuggestion(text, error);
    setText(nextText);
    setPopupOpen(false);
    const nextStatus = analyzeFormula(nextText, names, expected);
    if (nextStatus.ok) commitIfValid(nextStatus);
    const pos = error.start + (error.suggestion?.length ?? 0);
    pendingCursor.current = pos;
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (popupOpen && items.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setPopupIndex((i) => (i + 1) % items.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setPopupIndex((i) => (i - 1 + items.length) % items.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        insertCompletion(popupIndex);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setPopupOpen(false);
        return;
      }
    }

    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      setPopupOpen(false);
      commitIfValid();
    }
  };

  const segments = useMemo(
    () => underlineSegments(text, status.ok ? [] : status.errors),
    [text, status],
  );

  const isDirty = status.ok && exprKey(status.expr) !== currentKey;

  return (
    <div className="rl-formula">
      <div className={`rl-formula-box${status.ok ? '' : ' has-error'}`}>
        <pre ref={backdropRef} className="rl-formula-backdrop" aria-hidden="true">
          {segments.map((seg, i) =>
            seg.error ? (
              <mark key={i} className="rl-formula-err">
                {seg.text}
              </mark>
            ) : (
              <React.Fragment key={i}>{seg.text}</React.Fragment>
            ),
          )}
          {'\n'}
        </pre>
        <textarea
          ref={textareaRef}
          className="rl-formula-input"
          value={text}
          rows={3}
          spellCheck={false}
          aria-label="Formula expression"
          onChange={handleChange}
          onSelect={handleSelect}
          onKeyDown={handleKeyDown}
          onScroll={(event) => {
            if (backdropRef.current) backdropRef.current.scrollTop = event.currentTarget.scrollTop;
          }}
          onBlur={() => {
            setPopupOpen(false);
            commitIfValid();
          }}
        />
      </div>

      {popupOpen && items.length > 0 && (
        <div className="rl-completions" role="listbox" aria-label="Formula completions">
          {items.slice(0, 8).map((item, i) => (
            <button
              key={`${item.kind}:${item.label}`}
              type="button"
              role="option"
              aria-selected={i === popupIndex}
              className={`rl-completion${i === popupIndex ? ' is-cursor' : ''}`}
              onMouseDown={(event) => {
                event.preventDefault();
                insertCompletion(i);
              }}
              onMouseEnter={() => setPopupIndex(i)}
            >
              <span className="rl-completion-label">{item.label}</span>
              <span className="rl-completion-detail">{item.detail}</span>
              <span className="rl-completion-kind">{item.kind}</span>
            </button>
          ))}
        </div>
      )}

      {!status.ok && (
        <div className="rl-formula-errors" role="alert">
          {status.errors.map((err, i) => (
            <div key={i} className="rl-formula-error-row">
              <span>{withEmphasis(err.message)}</span>
              {err.suggestion !== undefined && (
                <button
                  type="button"
                  className="btn btn-sm rl-fix-btn"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => fixSuggestion(err)}
                >
                  Did you mean “{err.suggestion}”?
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="rl-formula-foot">
        <span className="rl-formula-hint">
          {status.ok
            ? isDirty
              ? 'Cmd/Ctrl+Enter or blur to apply'
              : 'Valid formula'
            : 'Not applied: the link keeps its last working formula'}
        </span>
        {!status.ok && (
          <button
            type="button"
            className="btn btn-sm"
            onMouseDown={(event) => event.preventDefault()}
            onClick={discard}
          >
            Discard changes
          </button>
        )}
        {isDirty && (
          <button
            type="button"
            className="btn btn-sm"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => commitIfValid()}
          >
            Apply
          </button>
        )}
      </div>
    </div>
  );
};

/** Messages mark names as *name* (§5.3); show them as emphasis, not raw asterisks. */
function withEmphasis(text: string): React.ReactNode[] {
  return text.split(/\*([^*]+)\*/g).map((part, i) => (i % 2 === 1 ? <em key={i}>{part}</em> : part));
}
