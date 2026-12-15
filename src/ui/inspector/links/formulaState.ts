/**
 * The non-visual state of the formula tab (§6 Level 3, §5.3): what a piece of text
 * means, where its errors sit, and what a suggestion or a completion does to it.
 * Pure, so the rules are tested without a browser.
 */

import type { Expr } from '../../../core/document/types';
import {
  checkFormula,
  parseFormula,
  type Completion,
  type FormulaError,
  type FormulaType,
  type NameContext,
} from '../../../core/expr/formula';

export type FormulaStatus =
  | { ok: true; expr: Expr; errors: [] }
  | { ok: false; errors: FormulaError[] };

/** Parse and type-check. An empty field is an error, not an empty expression. */
export function analyzeFormula(
  text: string,
  names: NameContext,
  expected: FormulaType,
): FormulaStatus {
  if (text.trim() === '') {
    return { ok: false, errors: [{ message: 'The formula is empty.', start: 0, end: 0 }] };
  }
  const parsed = parseFormula(text, names);
  if ('error' in parsed) return { ok: false, errors: [parsed.error] };
  const errors = checkFormula(parsed.expr, names, expected);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, expr: parsed.expr, errors: [] };
}

/** The type a link on this target must produce. */
export function expectedType(target: string): FormulaType {
  return target === 'color' ? 'color' : 'number';
}

/** The text with the error's span replaced by its suggestion. */
export function applySuggestion(text: string, error: FormulaError): string {
  if (error.suggestion === undefined) return text;
  return text.slice(0, error.start) + error.suggestion + text.slice(error.end);
}

/** The text with the word before the cursor replaced by the completion. */
export function applyCompletion(
  text: string,
  cursor: number,
  completion: Completion,
): { text: string; cursor: number } {
  const at = Math.max(0, Math.min(text.length, cursor));
  let start = at;
  while (start > 0 && /[A-Za-z0-9_.]/.test(text[start - 1] ?? '')) start -= 1;
  const next = text.slice(0, start) + completion.insert + text.slice(at);
  return { text: next, cursor: start + completion.insert.length };
}

/** Whether the completions popup should open after typing at `cursor`. */
export function wantsCompletions(text: string, cursor: number): boolean {
  const before = text.slice(0, cursor);
  return /[A-Za-z0-9_.]$/.test(before) || /[(,:]\s?$/.test(before);
}

export interface TextSegment {
  text: string;
  error: boolean;
}

/**
 * The text cut into plain and erroneous runs, for the underline layer. An error with
 * no width (or at the end of the text) still marks one character so it is visible.
 */
export function underlineSegments(text: string, errors: readonly FormulaError[]): TextSegment[] {
  const marks: [number, number][] = [];
  let padded = text;
  for (const error of errors) {
    let { start, end } = error;
    if (start === 0 && end === 0) continue;
    if (start >= padded.length) padded += ' ';
    if (end <= start) end = start + 1;
    marks.push([Math.max(0, start), Math.min(padded.length, end)]);
  }
  if (marks.length === 0) return [{ text, error: false }];
  marks.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const mark of marks) {
    const last = merged[merged.length - 1];
    if (last && mark[0] <= last[1]) last[1] = Math.max(last[1], mark[1]);
    else merged.push([mark[0], mark[1]]);
  }
  const out: TextSegment[] = [];
  let cursor = 0;
  for (const [from, to] of merged) {
    if (from > cursor) out.push({ text: padded.slice(cursor, from), error: false });
    out.push({ text: padded.slice(from, to), error: true });
    cursor = to;
  }
  if (cursor < padded.length) out.push({ text: padded.slice(cursor), error: false });
  return out;
}
