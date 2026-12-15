/**
 * The bridge between the document store and the engine worker
 * (`rework-plan.md` §7.3: "Engine: subscribes to the document, owns caches and
 * the worker, pushes instance buffers to the renderer. Not React." — this file is
 * the thin React seam around it, and nothing more).
 *
 * - one worker for the life of the component (StrictMode's second mount gets a
 *   fresh one; the first is disposed);
 * - the source is sent when `source.assetId` changes, as a **copy**: the asset
 *   store caches its `ImageBitmap` and the worker takes ownership of what it is
 *   given, so handing over the cached one would detach it;
 * - the project is sent on every change, which is what makes a link edit a new
 *   frame without a re-sample (§3);
 * - the last good frame stays on screen when a stage reports an error (§5.3).
 */

import { useEffect, useState } from 'react';

import { loadImage } from '../../assets/assetStore';
import type { FrameTimings } from '../../engine/pipeline';
import { createEngineClient, type EngineFrame } from '../../engine/engineClient';
import type { InstanceBuffer } from '../../core/instances/types';
import { useAppStore } from '../store/appStore';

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

/** The engine's newest frame for the current document. */
export function useEngine(): EngineState {
  const { document: store } = useAppStore();
  const [state, setState] = useState<EngineState>(emptyState);

  useEffect(() => {
    const client = createEngineClient();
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

    const unsubscribeFrame = client.onFrame(onFrame);
    const unsubscribeError = client.onError(onError);

    const sync = (): void => {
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

    sync();
    const unsubscribe = store.subscribe(sync);

    return () => {
      disposed = true;
      unsubscribe();
      unsubscribeFrame();
      unsubscribeError();
      client.dispose();
    };
  }, [store]);

  return state;
}
