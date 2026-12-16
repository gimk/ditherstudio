/**
 * What every card of one open link editor shares: the names, the histograms, the
 * heat-map hover. A context, so a sub-chain three cards deep does not need ten props.
 */

import React, { createContext, useContext, useState } from 'react';

import type { Knob, PropertyId } from '../../../core/document/types';
import type { Chain } from '../../../core/expr/chainTypes';
import type { FieldSummary } from '../../../engine/inspectTypes';
import type { NameLookup, OutputSpec } from './linkModel';

export interface WriteOpts {
  coalesceKey?: string;
  /** A knob created by this edit: added to the project in the same undo step. */
  knob?: Knob;
}

/** A chain edit: the new chain, and how to commit it. */
export type ChainChange = (chain: Chain, opts?: WriteOpts) => void;

export interface ChainEditorContext {
  target: PropertyId | 'derived';
  names: NameLookup;
  knobs: readonly Knob[];
  spec: OutputSpec | null;
  /** Derived channel ids the source picker shows disabled (a loop, or the channel itself). */
  excludeDerivedIds: readonly string[];
  /** The newest histogram of a card, or the one before while a new one is pending. */
  histogram(key: string): FieldSummary | undefined;
  error(key: string): string | null;
  /**
   * The card under the pointer or focus, for the heat-map pop-up. `element` is the
   * card's root, so the pop-up can anchor to it. It is optional: callers that only
   * know the key still work. The element is also recorded in the hover-anchor store
   * below, which is what the pop-up reads (see `CardFrame`).
   */
  setHover(key: string | null, element?: Element | null): void;
  /** The step the user just added, so a curve opens its editor at once. */
  lastInserted: string | null;
  markInserted(uid: string): void;
}

const Ctx = createContext<ChainEditorContext | null>(null);

export const ChainEditorProvider: React.FC<{
  value: ChainEditorContext;
  children: React.ReactNode;
}> = ({ value, children }) => <Ctx.Provider value={value}>{children}</Ctx.Provider>;

export function useChainEditor(): ChainEditorContext {
  const value = useContext(Ctx);
  if (!value) throw new Error('useChainEditor outside a ChainEditor');
  return value;
}

/* -------------------------------------------------------------------------- */
/* Hover anchor: the card the pointer is on, for the heat-map pop-up          */
/* -------------------------------------------------------------------------- */

/** The hovered card: its inspection key and its root element. */
export interface HoverAnchor {
  key: string;
  element: Element;
}

/*
 * A module-level store rather than context: the pop-up lives in another subtree
 * (a portal under the engine provider), and the card updates it on every hover.
 * Updates are synchronous and only notify when the anchor really changes.
 */
let hoverAnchor: HoverAnchor | null = null;
const hoverAnchorListeners = new Set<() => void>();

/** Record the card under the pointer or focus, or null when none. */
export function setHoverAnchor(next: HoverAnchor | null): void {
  const same =
    hoverAnchor === next ||
    (hoverAnchor !== null && next !== null && hoverAnchor.key === next.key && hoverAnchor.element === next.element);
  if (same) return;
  hoverAnchor = next;
  for (const listener of hoverAnchorListeners) listener();
}

/** The current hovered card, or null. Used with `useSyncExternalStore`. */
export function getHoverAnchor(): HoverAnchor | null {
  return hoverAnchor;
}

/** Subscribe to hover changes. Returns the unsubscribe function. */
export function subscribeHoverAnchor(listener: () => void): () => void {
  hoverAnchorListeners.add(listener);
  return () => {
    hoverAnchorListeners.delete(listener);
  };
}

/* -------------------------------------------------------------------------- */
/* Single open link editor across the inspector                               */
/* -------------------------------------------------------------------------- */

interface OpenEditorState {
  openKey: string | null;
  setOpenKey: (key: string | null) => void;
}

const OpenCtx = createContext<OpenEditorState | null>(null);

export const OpenEditorProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [openKey, setOpenKey] = useState<string | null>(null);
  return <OpenCtx.Provider value={{ openKey, setOpenKey }}>{children}</OpenCtx.Provider>;
};

export function useOpenEditor(): OpenEditorState {
  const value = useContext(OpenCtx);
  if (!value) throw new Error('useOpenEditor outside OpenEditorProvider');
  return value;
}
