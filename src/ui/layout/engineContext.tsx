/**
 * The engine, as React sees it: one client for the app, and the two hooks the
 * link editor needs (`rework-plan.md` §6, §7.3).
 *
 * Why a provider: there is exactly one engine, and until now the viewport owned
 * it. The chain editor has to reach the same engine — its inspections must run on
 * the cells the viewport is showing, not on a second copy — so the client moves
 * up here and is handed down. `useEngine` takes it from the context; nothing else
 * about the frame path changes.
 *
 * Three pieces:
 *
 * - `EngineProvider` creates the client and keeps the overlay it publishes. The
 *   client is created in an effect, not a memo, because StrictMode mounts twice:
 *   an effect that disposes what it created is the only pattern that survives it
 *   with one live worker.
 * - `useInspection` is the chain editor's side: debounced, structurally
 *   deduplicated, and it always removes its preview when it goes away.
 * - `useEngineOverlay` is the viewport's side: the heat map to draw instead of
 *   the frame, or null.
 */

import React, { createContext, useContext, useEffect, useRef, useState } from 'react';

import type { Expr } from '../../core/document/types';
import { exprKey } from '../../core/expr/evaluate';
import type { InstanceBuffer } from '../../core/instances/types';
import { createEngineClient, type EngineClient } from '../../engine/engineClient';
import type { FieldSummary } from '../../engine/inspectTypes';

import { HoverPreview } from './HoverPreview';

/** How long an inspection waits for the user to stop typing or dragging. */
export const INSPECT_DEBOUNCE_MS = 40;

const ClientContext = createContext<EngineClient | null>(null);
const OverlayContext = createContext<InstanceBuffer | null>(null);

/**
 * The one engine client, or null while it is being created.
 *
 * Null on the very first render of a mount, and after an unmount: a caller that
 * must not act before the worker exists (sending a document, inspecting) checks
 * for it. That is the same rule the frame path already follows.
 */
export function useEngineClient(): EngineClient | null {
  return useContext(ClientContext);
}

/**
 * The heat map of the hovered link card, or null when there is none. It is drawn
 * in the `HoverPreview` pop-up, never over the frame: the main canvas always shows
 * the real picture.
 *
 * An overlay is a full instance buffer — every drawn cell as a grey square.
 */
export function useEngineOverlay(): InstanceBuffer | null {
  return useContext(OverlayContext);
}

/** One empty overlay buffer per count, so a re-render does not rebuild it. */
function identityOrder(count: number): Uint32Array {
  const order = new Uint32Array(count);
  for (let i = 0; i < count; i += 1) order[i] = i;
  return order;
}

export const EngineProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [client, setClient] = useState<EngineClient | null>(null);
  const [overlay, setOverlay] = useState<InstanceBuffer | null>(null);

  useEffect(() => {
    const created = createEngineClient();
    setClient(created);
    // A remount (StrictMode, or a route change) must not keep the old preview.
    setOverlay(null);
    return () => {
      setClient(null);
      setOverlay(null);
      created.dispose();
    };
  }, []);

  useEffect(() => {
    if (!client) return undefined;
    return client.onOverlay((instances, count) => {
      if (!instances || count <= 0) {
        // Clearing: keep the identity stable so a null overlay is one render.
        setOverlay((previous) => (previous === null ? previous : null));
        return;
      }
      setOverlay({ count, data: instances, drawOrder: identityOrder(count) });
    });
  }, [client]);

  return (
    <ClientContext.Provider value={client}>
      <OverlayContext.Provider value={overlay}>
        {children}
        {/* One pop-up for the whole app, outside the layout (a portal into body). */}
        <HoverPreview overlay={overlay} />
      </OverlayContext.Provider>
    </ClientContext.Provider>
  );
};

/** What `useInspection` reports: one entry per requested expression. */
export interface InspectionState {
  summaries: (FieldSummary | null)[];
  errors: (string | null)[];
  /** True from the moment the request is scheduled until its answer arrives. */
  pending: boolean;
}

const EMPTY: InspectionState = { summaries: [], errors: [], pending: false };

/**
 * Summaries of a link's intermediate expressions, from the engine
 * (`inspectTypes.ts`).
 *
 * - **Debounced.** 40 ms is enough to merge the renders of one keystroke or one
 *   slider tick and short enough to feel immediate; the engine answers in a few
 *   milliseconds, so the wait, not the work, is the latency.
 * - **Structurally deduplicated.** The request is keyed by the expressions' own
 *   hash, not by array identity: the chain editor rebuilds its prefix list on
 *   almost every render, and re-asking for the same trees would flicker the
 *   histograms.
 * - **It always cleans up.** Unmounting, or passing `exprs: null`, sends an
 *   inspection with no expressions and no heat map, which is how the engine is
 *   told to drop the overlay. A preview must never outlive the card that asked
 *   for it.
 */
export function useInspection(
  layerIndex: number,
  exprs: Expr[] | null,
  heatmapIndex: number | null,
): InspectionState {
  const client = useEngineClient();
  const [state, setState] = useState<InspectionState>(EMPTY);

  const hash = exprs === null ? null : exprs.map(exprKey).join('\n');
  // The newest array for this hash. Held in a ref so the effect can depend on the
  // hash alone: an equal-but-rebuilt array must not reschedule anything.
  const latest = useRef<Expr[] | null>(exprs);
  latest.current = exprs;

  useEffect(() => {
    if (!client) return undefined;

    if (hash === null) {
      setState((previous) => (previous === EMPTY ? previous : EMPTY));
      // No link: remove the preview, and do not wait for anything.
      void client.inspect({ layerIndex, exprs: [], heatmapIndex: null }).catch(() => {});
      return undefined;
    }

    setState((previous) => (previous.pending ? previous : { ...previous, pending: true }));

    const timer = setTimeout(() => {
      const request = latest.current;
      if (!request) return;
      client
        .inspect({ layerIndex, exprs: request, heatmapIndex })
        .then((result) => {
          setState({ summaries: result.summaries, errors: result.errors, pending: false });
        })
        .catch(() => {
          // A disposal or a worker failure: nothing is pending any more, and the
          // engine has already dropped the overlay.
          setState((previous) => ({ ...previous, pending: false }));
        });
    }, INSPECT_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [client, layerIndex, hash, heatmapIndex]);

  // The overlay belongs to the caller, so it goes away with it.
  useEffect(() => {
    const current = client;
    return () => {
      void current?.inspect({ layerIndex, exprs: [], heatmapIndex: null }).catch(() => {});
    };
  }, [client, layerIndex]);

  return state;
}
