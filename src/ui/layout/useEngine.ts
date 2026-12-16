/**
 * The bridge between the document store and the engine worker
 * (`rework-plan.md` §7.3: "Engine: subscribes to the document, owns caches and
 * the worker, pushes instance buffers to the renderer. Not React." — this file is
 * the thin React seam around it, and nothing more).
 *
 * - the worker comes from `engineContext` (one for the app, so the link editor's
 *   inspections run on the cells the viewport is showing); this hook subscribes
 *   to it and never owns it;
 * - the source is sent when `source.assetId` changes, as a **copy**: the asset
 *   store caches its `ImageBitmap` and the worker takes ownership of what it is
 *   given, so handing over the cached one would detach it;
 * - the project is sent on every change, which is what makes a link edit a new
 *   frame without a re-sample (§3);
 * - the glyph atlas is sent when `key` changes, so the instances stage can pick
 *   a tile per cell (§4.6);
 * - the last good frame stays on screen when a stage reports an error (§5.3).
 */

import { useEffect, useRef, useState } from 'react';

import { loadImage } from '../../assets/assetStore';
import type { FrameTimings } from '../../engine/pipeline';
import type { EngineFrame } from '../../engine/engineClient';
import type { GlyphInput, ImageSetInput } from '../../engine/messages';
import type { InstanceBuffer } from '../../core/instances/types';
import { useAppStore } from '../store/appStore';
import { useEngineClient } from './engineContext';

export interface EngineOptions {
  /**
   * True when everything the frame needs is in hand. False while a new glyph
   * atlas is still being built: the engine then holds the project back, so the
   * last good frame stays on screen instead of flashing an empty canvas with a
   * glyph layer that has no tiles to draw (§4.6).
   */
  ready?: boolean;
  /**
   * The colours of the image set the mosaic matches cells against, from
   * `useImageSet`, or null when there is no set (§4.6). Sent like the glyph atlas:
   * the same `key` and the same arrays mean nothing new to the worker.
   */
  imageSet?: ImageSetInput | null;
}

export interface EngineState {
  /** The newest frame's instances; an empty buffer until the first frame. */
  instances: InstanceBuffer;
  canvasW: number;
  canvasH: number;
  /** Milliseconds per stage of the frame on screen; null before the first frame. */
  timings: FrameTimings | null;
  cellCount: number;
  /** A stage refused to run. The frame on screen is still the last good one. */
  error: string | null;
}

const EMPTY_DRAW_ORDER = new Uint32Array(0);

function emptyState(): EngineState {
  return {
    instances: { count: 0, data: new Float32Array(0), drawOrder: EMPTY_DRAW_ORDER },
    canvasW: 0,
    canvasH: 0,
    timings: null,
    cellCount: 0,
    error: null,
  };
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * A decoded source the worker may take ownership of.
 *
 * `loadImage` hands out the same bitmap to every caller, so this makes a copy.
 */
async function loadImageCopy(assetId: string): Promise<ImageBitmap> {
  const cached = await loadImage(assetId);
  try {
    return await createImageBitmap(cached);
  } catch {
    // Older engines cannot copy a bitmap directly; a canvas round trip always works.
    const canvas = new OffscreenCanvas(cached.width, cached.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot copy the source image.');
    context.drawImage(cached, 0, 0);
    return createImageBitmap(canvas);
  }
}

/**
 * The engine's newest frame for the current document.
 *
 * `glyphs` is the glyph atlas of the current content, or null when there is none
 * (§4.6). It is an argument rather than store state because the atlas is built
 * outside the document — see `useGlyphAtlas`. The image set travels the same way,
 * in `options.imageSet` — see `useImageSet`.
 */
export function useEngine(
  glyphs: GlyphInput | null = null,
  options: EngineOptions = {},
): EngineState {
  const { document: store, ui } = useAppStore();
  const client = useEngineClient();
  const [state, setState] = useState<EngineState>(emptyState);

  /** The newest atlas a render produced, for the worker to be given on mount. */
  const latestGlyphs = useRef<GlyphInput | null>(glyphs);
  latestGlyphs.current = glyphs;
  /** Set by the worker effect below, so the atlas effect can reach the client. */
  const sendGlyphs = useRef<((next: GlyphInput | null) => void) | null>(null);
  /** The newest image set a render produced, for the worker to be given on mount. */
  const imageSetInput = options.imageSet ?? null;
  const latestImageSet = useRef<ImageSetInput | null>(imageSetInput);
  latestImageSet.current = imageSetInput;
  /** Set by the worker effect below, so the image-set effect can reach the client. */
  const sendImageSet = useRef<((next: ImageSetInput | null) => void) | null>(null);
  /** True once the frame on screen may be replaced; see `EngineOptions.ready`. */
  const readyRef = useRef(options.ready ?? true);
  readyRef.current = options.ready ?? true;
  /**
   * The effect's `sync`, so the gate can release the document when the atlas
   * arrives: `ready` false → true is not a document change, so the store's
   * subscription does not fire.
   */
  const syncRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!client) return undefined;
    let disposed = false;

    // The asset whose pixels the worker holds, and the one being decoded.
    let loadedAsset = '';
    let pendingAsset = '';
    let showing = false;

    // Instances are re-ordered by nothing yet (§4.8: grid order), so one identity
    // array is enough for as long as the count holds.
    let orderCount = -1;
    let order = EMPTY_DRAW_ORDER;

    const onFrame = (frame: EngineFrame): void => {
      if (disposed) return;
      if (orderCount !== frame.count) {
        order = new Uint32Array(frame.count);
        for (let i = 0; i < frame.count; i += 1) order[i] = i;
        orderCount = frame.count;
      }
      showing = true;
      setState({
        instances: { count: frame.count, data: frame.instances, drawOrder: order },
        canvasW: frame.canvasW,
        canvasH: frame.canvasH,
        timings: frame.timings,
        cellCount: frame.cellCount,
        error: null,
      });
    };

    const onError = (message: string): void => {
      if (disposed) return;
      setState((previous) => (previous.error === message ? previous : { ...previous, error: message }));
    };

    // The levels widget reads the input histogram, and auto levels needs it (§4.2).
    // UI state, not the document: derived from the pixels, not undoable, not saved.
    const onHistogram = (bins: Uint32Array): void => {
      if (disposed) return;
      ui.update((state) => (state.imageHistogram === bins ? state : { ...state, imageHistogram: bins }));
    };

    const unsubscribeFrame = client.onFrame(onFrame);
    const unsubscribeError = client.onError(onError);
    const unsubscribeHistogram = client.onHistogram(onHistogram);

    // The atlas is identified by `key` plus the identity of its arrays: the
    // caller rebuilds an object on every render, but rebuilding the atlas
    // itself is what has to reach the worker.
    let sentKey: string | null = null;
    let sentOrder: Int32Array | null = null;
    let sentEmpty: Uint8Array | null = null;
    const syncGlyphs = (next: GlyphInput | null): void => {
      if (disposed) return;
      const key = next ? next.key : null;
      const empty = next ? next.emptyTiles ?? null : null;
      const unchanged = key === sentKey && (next === null || (next.order === sentOrder && empty === sentEmpty));
      if (unchanged) return;
      sentKey = key;
      sentOrder = next ? next.order : null;
      sentEmpty = empty;
      client.setGlyphs(next);
    };
    sendGlyphs.current = syncGlyphs;

    // The image set is identified the same way: `key` plus the identity of its
    // arrays. `useImageSet` hands out the same arrays for as long as the set holds,
    // so a colour or grid edit sends nothing here.
    let sentImageKey: string | null = null;
    let sentLabFill: Float32Array | null = null;
    let sentLabFit: Float32Array | null = null;
    const syncImageSet = (next: ImageSetInput | null): void => {
      if (disposed) return;
      const key = next ? next.key : null;
      const unchanged =
        key === sentImageKey && (next === null || (next.labFill === sentLabFill && next.labFit === sentLabFit));
      if (unchanged) return;
      sentImageKey = key;
      sentLabFill = next ? next.labFill : null;
      sentLabFit = next ? next.labFit : null;
      client.setImageSet(next);
    };
    sendImageSet.current = syncImageSet;

    const sync = (): void => {
      // A frame is on screen and the new one is not ready yet (a glyph atlas is
      // still building): keep the last good frame rather than replace it with a
      // blank one. `sync` runs again when the gate opens.
      if (!readyRef.current && showing) return;

      const project = store.getState();
      const assetId = project.source.assetId;

      if (assetId === '') {
        // No source: the viewport shows its hint, and there is nothing to draw.
        loadedAsset = '';
        pendingAsset = '';
        if (showing) {
          showing = false;
          setState(emptyState());
        }
        return;
      }

      if (assetId !== loadedAsset && assetId !== pendingAsset) {
        pendingAsset = assetId;
        loadImageCopy(assetId)
          .then((bitmap) => {
            if (disposed) {
              bitmap.close();
              return;
            }
            loadedAsset = assetId;
            pendingAsset = '';
            client.setImage(assetId, bitmap);
            // The worker draws as soon as both are in, whichever arrived last.
            client.setProject(store.getState());
          })
          .catch((cause: unknown) => {
            pendingAsset = '';
            if (!disposed) onError(messageOf(cause));
          });
      }

      client.setProject(project);
    };

    syncRef.current = sync;
    sync();
    syncGlyphs(latestGlyphs.current);
    syncImageSet(latestImageSet.current);
    const unsubscribe = store.subscribe(sync);

    return () => {
      disposed = true;
      sendGlyphs.current = null;
      sendImageSet.current = null;
      syncRef.current = null;
      unsubscribe();
      unsubscribeFrame();
      unsubscribeError();
      unsubscribeHistogram();
      // The client outlives this hook: `EngineProvider` disposes it.
    };
  }, [client, store]);

  // A new atlas, without a document change: the bytes changed, so the frame
  // has to be rebuilt even though the project is identical.
  const glyphKey = glyphs ? glyphs.key : null;
  useEffect(() => {
    sendGlyphs.current?.(glyphs);
  }, [glyphKey, glyphs]);

  // The same for the image set: a new set, or new colour arrays, goes to the worker
  // without a document change. `null` sends the "no set" message.
  const imageKey = imageSetInput ? imageSetInput.key : null;
  useEffect(() => {
    sendImageSet.current?.(imageSetInput);
  }, [imageKey, imageSetInput]);

  // The gate opening is not a document change, so the store's subscription will
  // not fire: run the sync it would have run. Only on the false → true edge, so a
  // mount does not send the document twice.
  const ready = options.ready ?? true;
  const lastReady = useRef(ready);
  useEffect(() => {
    const was = lastReady.current;
    lastReady.current = ready;
    if (ready && !was) syncRef.current?.();
  }, [ready]);

  return state;
}
