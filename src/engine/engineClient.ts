/**
 * The main-thread end of the engine worker (`rework-plan.md` §9).
 *
 * Small on purpose: it starts one worker, forwards images and documents, and
 * hands frames back. No engine state lives here, so the UI cannot fall out of
 * step with the worker — the newest frame wins, and a stale one is dropped by
 * `requestId`.
 */

import type { Project } from '../core/document/types';
import type { GlyphInput, ImageSetInput, LayerFrameData, WorkerRequest, WorkerResponse } from './messages';
import type { FrameTimings } from './pipeline';
import type { InspectRequest, InspectResult } from './inspectTypes';

/** A frame as the main thread receives it. */
export interface EngineFrame {
  background: Float32Array;
  backgroundCount: number;
  layers: LayerFrameData[];
  canvasW: number;
  canvasH: number;
  timings: FrameTimings;
  cellCount: number;
}

export interface EngineClient {
  /** Hand the decoded source over. The worker takes ownership of the bitmap. */
  setImage(assetId: string, bitmap: ImageBitmap): void;
  /**
   * Hand the glyph atlas for one layer over, or null to say there is none yet.
   * Sent on every change of `key`; the arrays are copied, so the caller keeps theirs.
   */
  setGlyphs(layerId: string, glyphs: GlyphInput | null): void;
  /**
   * Hand the colours of an image set for one layer over, or null when there is none (§4.6).
   * Copied, like the glyph order.
   */
  setImageSet(layerId: string, set: ImageSetInput | null): void;
  /** Ask for the project to be drawn. Latest wins. */
  setProject(project: Project): void;
  /** A newer frame; returns an unsubscribe. */
  onFrame(listener: (frame: EngineFrame) => void): () => void;
  /**
   * Summarise these expressions on the cells of the frame on screen, and ask for
   * a heat map if `heatmapIndex` names one (`inspectTypes.ts`).
   *
   * **Only the newest answer matters, so only it is used.** Every pending call
   * resolves with the newest answer this client receives, not with the one for
   * its own request: the chain editor asks faster than a user can read, and a
   * promise that resolved with an outdated summary would draw the wrong
   * histogram under the wrong card. A promise still pending when the client is
   * disposed is **rejected** with an `AbortError`-named error.
   */
  inspect(request: Omit<InspectRequest, 'requestId'>): Promise<InspectResult>;
  /**
   * The heat map to draw instead of the frame, or null when there is none.
   * Returns an unsubscribe.
   */
  onOverlay(listener: (instances: Float32Array | null, count: number) => void): () => void;
  /** A stage refused to run; returns an unsubscribe. */
  onError(listener: (message: string) => void): () => void;
  /**
   * The input histogram of the image, once per image change (§4.2). Returns an
   * unsubscribe.
   */
  onHistogram(listener: (bins: Uint32Array) => void): () => void;
  dispose(): void;
}

/** Sent when the caller does not know which tiles are blank. */
const NO_EMPTY_TILES = new Uint8Array(0);

export function createEngineClient(): EngineClient {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });

  let requestId = 0;
  let lastAccepted = 0;
  let disposed = false;

  /** Id of the newest inspection; older answers and overlays are dropped. */
  let inspectId = 0;
  let lastInspectAccepted = 0;
  let lastOverlayAccepted = 0;
  const pendingInspections = new Map<
    number,
    { resolve: (result: InspectResult) => void; reject: (error: Error) => void }
  >();

  const frameListeners = new Set<(frame: EngineFrame) => void>();
  const errorListeners = new Set<(message: string) => void>();
  const histogramListeners = new Set<(bins: Uint32Array) => void>();
  const overlayListeners = new Set<(instances: Float32Array | null, count: number) => void>();

  /** The error a disposal rejects a pending inspection with. */
  const aborted = (): Error => {
    const error = new Error('The engine stopped before the inspection finished.');
    error.name = 'AbortError';
    return error;
  };

  const emitError = (message: string): void => {
    for (const listener of [...errorListeners]) listener(message);
  };

  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    if (disposed) return;
    const message = event.data;
    if (!message || typeof message !== 'object') return;

    if (message.type === 'frame') {
      // A frame for an older document may still arrive after a newer one started.
      if (message.requestId < lastAccepted) return;
      lastAccepted = message.requestId;
      const frame: EngineFrame = {
        background: message.background,
        backgroundCount: message.backgroundCount,
        layers: message.layers,
        canvasW: message.canvasW,
        canvasH: message.canvasH,
        timings: message.timings,
        cellCount: message.cellCount,
      };
      for (const listener of [...frameListeners]) listener(frame);
      return;
    }

    if (message.type === 'histogram') {
      // Not order-sensitive like a frame: a histogram describes the pixels of one
      // image, and an older message carries the same bins as the newest one for
      // that image, so a late one cannot make it wrong.
      for (const listener of [...histogramListeners]) listener(message.bins);
      return;
    }

    if (message.type === 'inspectResult') {
      const result = message.result;
      if (result.requestId < lastInspectAccepted) return;
      lastInspectAccepted = result.requestId;
      // Every pending caller gets the newest answer: see `inspect` above.
      for (const [id, pending] of [...pendingInspections]) {
        if (id > result.requestId) continue;
        pendingInspections.delete(id);
        pending.resolve(result);
      }
      return;
    }

    if (message.type === 'overlay') {
      if (message.requestId < lastOverlayAccepted) return;
      lastOverlayAccepted = message.requestId;
      for (const listener of [...overlayListeners]) listener(message.instances, message.count);
      return;
    }

    emitError(message.message);
  };

  // An uncaught error in the worker would otherwise only reach the browser console.
  worker.onerror = (event: ErrorEvent) => {
    if (disposed) return;
    emitError(event.message || 'The engine worker stopped unexpectedly.');
  };
  worker.onmessageerror = () => {
    if (disposed) return;
    emitError('The engine worker sent a message this browser could not read.');
  };

  const post = (message: WorkerRequest, transfer?: Transferable[]): void => {
    if (disposed) return;
    worker.postMessage(message, transfer ?? []);
  };

  return {
    setImage(assetId, bitmap) {
      // No requestId: the frame that follows is published under the current one.
      post({ type: 'setImage', assetId, bitmap }, [bitmap]);
    },

    setGlyphs(layerId, glyphs) {
      // Like `setImage`: no requestId, the frame that follows is current.
      if (!glyphs) {
        post({ type: 'setGlyphs', layerId, key: null });
        return;
      }
      post({
        type: 'setGlyphs',
        layerId,
        key: glyphs.key,
        order: glyphs.order,
        emptyTiles: glyphs.emptyTiles ?? NO_EMPTY_TILES,
      });
    },

    setImageSet(layerId, set) {
      if (!set) {
        post({ type: 'setImageSet', layerId, key: null });
        return;
      }
      post({ type: 'setImageSet', layerId, key: set.key, count: set.count, labFill: set.labFill, labFit: set.labFit });
    },

    setProject(project) {
      requestId += 1;
      post({ type: 'setProject', project, requestId });
    },

    inspect(request) {
      inspectId += 1;
      const id = inspectId;
      const promise = new Promise<InspectResult>((resolve, reject) => {
        if (disposed) {
          reject(aborted());
          return;
        }
        // An answer for a later request also answers this one, so the entry is
        // resolved from the message handler rather than from a timeout.
        pendingInspections.set(id, { resolve, reject });
      });
      post({ type: 'inspect', request: { ...request, requestId: id } });
      return promise;
    },

    onOverlay(listener) {
      overlayListeners.add(listener);
      return () => {
        overlayListeners.delete(listener);
      };
    },

    onFrame(listener) {
      frameListeners.add(listener);
      return () => {
        frameListeners.delete(listener);
      };
    },

    onError(listener) {
      errorListeners.add(listener);
      return () => {
        errorListeners.delete(listener);
      };
    },

    onHistogram(listener) {
      histogramListeners.add(listener);
      return () => {
        histogramListeners.delete(listener);
      };
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const pending of pendingInspections.values()) pending.reject(aborted());
      pendingInspections.clear();
      frameListeners.clear();
      errorListeners.clear();
      histogramListeners.clear();
      overlayListeners.clear();
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    },
  };
}
