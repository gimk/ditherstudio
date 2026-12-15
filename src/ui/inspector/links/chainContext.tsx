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
  /** The card under the pointer or focus, for the canvas heat map. */
  setHover(key: string | null): void;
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
