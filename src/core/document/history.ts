/**
 * Undo/redo history for the project document.
 *
 * The document is immutable: each edit makes a new version. History stores structural
 * patches (rework-plan.md §7.1) instead of full copies, plus their inverse, so memory
 * stays proportional to the size of the edits.
 *
 * Coalescing: consecutive commits that carry the same `coalesceKey` become ONE undo
 * step, which is what a slider drag needs. A commit with a different key, a commit with
 * no key, or `endCoalesce()` ends the open run.
 */

import type { Project } from './types';
import { applyPatches, diff, invert } from './patch';
import type { Patch } from './patch';

export const DEFAULT_HISTORY_LIMIT = 200;

export interface CommitOptions {
  /** Commits that share a key and follow each other merge into a single undo step. */
  coalesceKey?: string;
}

export interface HistoryOptions {
  /** Maximum number of undo steps kept. Oldest steps are dropped first. Default 200. */
  limit?: number;
}

interface Step {
  /** Forward patches: present → next. */
  patches: Patch[];
  /** Inverse patches: next → present. Already in application order. */
  inverse: Patch[];
  /** The coalesce key this step is still open for, if any. */
  key?: string;
}

export interface History {
  present(): Project;
  /** Apply a new version. Returns false when the version changes nothing. */
  commit(next: Project, opts?: CommitOptions): boolean;
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  /** Close the open coalesce run, so the next commit starts a new undo step. */
  endCoalesce(): void;
}

export function createHistory(initial: Project, opts: HistoryOptions = {}): History {
  const limit =
    typeof opts.limit === 'number' && Number.isFinite(opts.limit) && opts.limit >= 1
      ? Math.floor(opts.limit)
      : DEFAULT_HISTORY_LIMIT;

  let present = initial;
  const undoStack: Step[] = [];
  const redoStack: Step[] = [];
  let openKey: string | undefined;

  function commit(next: Project, commitOpts: CommitOptions = {}): boolean {
    if (Object.is(next, present)) return false;
    const patches = diff(present, next);
    if (patches.length === 0) return false;

    const inverse = invert(present, patches);
    const key = commitOpts.coalesceKey;
    const top = undoStack.length > 0 ? undoStack[undoStack.length - 1] : undefined;

    if (key !== undefined && openKey === key && top && top.key === key) {
      // Same drag: extend the open step, keeping the inverse order newest-first.
      top.patches.push(...patches);
      top.inverse = [...inverse, ...top.inverse];
    } else {
      undoStack.push({ patches, inverse, key });
      while (undoStack.length > limit) undoStack.shift();
    }

    openKey = key;
    redoStack.length = 0;
    present = next;
    return true;
  }

  function undo(): boolean {
    const step = undoStack.pop();
    if (!step) return false;
    present = applyPatches(present, step.inverse);
    redoStack.push(step);
    openKey = undefined;
    return true;
  }

  function redo(): boolean {
    const step = redoStack.pop();
    if (!step) return false;
    present = applyPatches(present, step.patches);
    undoStack.push(step);
    while (undoStack.length > limit) undoStack.shift();
    openKey = undefined;
    return true;
  }

  return {
    present: () => present,
    commit,
    undo,
    redo,
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    endCoalesce: () => {
      openKey = undefined;
    },
  };
}
