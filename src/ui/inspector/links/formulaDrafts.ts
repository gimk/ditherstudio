/**
 * Formula text that does not parse yet, kept per link editor (`prop:size`,
 * `channel:<id>`) after the editor closes. The link keeps its last valid
 * expression; the draft is what the row shows as an error until it is fixed
 * or thrown away, so closing the editor never silently drops typing.
 *
 * Session state, not document state: a draft is not saved with the project.
 */

import { useSyncExternalStore } from 'react';

export interface FormulaDraft {
  text: string;
  /** The first error, in plain words. */
  message: string;
  /** `exprKey` of the stored expression the draft was typed over. A draft whose
      base no longer matches (undo, an edit elsewhere) is stale and not shown. */
  base: string;
}

let drafts = new Map<string, FormulaDraft>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function setFormulaDraft(key: string, draft: FormulaDraft | null): void {
  const current = drafts.get(key);
  if (draft === null) {
    if (!current) return;
    drafts = new Map(drafts);
    drafts.delete(key);
  } else {
    if (current && current.text === draft.text && current.message === draft.message && current.base === draft.base) return;
    drafts = new Map(drafts);
    drafts.set(key, draft);
  }
  emit();
}

export function getFormulaDraft(key: string): FormulaDraft | null {
  return drafts.get(key) ?? null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The draft of one editor, or null. Re-renders when it changes. */
export function useFormulaDraft(key: string | undefined): FormulaDraft | null {
  return useSyncExternalStore(
    subscribe,
    () => (key ? (drafts.get(key) ?? null) : null),
    () => null,
  );
}

/** How many editors hold a broken draft whose key starts with `prefix`. */
export function useDraftCount(prefix: string): number {
  return useSyncExternalStore(
    subscribe,
    () => {
      let n = 0;
      for (const key of drafts.keys()) if (key.startsWith(prefix)) n += 1;
      return n;
    },
    () => 0,
  );
}
