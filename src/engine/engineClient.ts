/**
 * The main-thread end of the engine worker (`rework-plan.md` §9).
 *
 * Small on purpose: it starts one worker, forwards images and documents, and
 * hands frames back. No engine state lives here, so the UI cannot fall out of
 * step with the worker — the newest frame wins, and a stale one is dropped by
 * `requestId`.
 */

import type { Project } from '../core/document/types';
import type { WorkerRequest, WorkerResponse } from './messages';
import type { FrameTimings } from './pipeline';

/** A frame as the main thread receives it. */
export interface EngineFrame {
  instances: Float32Array;
  count: number;
  canvasW: number;
  canvasH: number;
  timings: FrameTimings;
  cellCount: number;
}

export interface EngineClient {
  /** Hand the decoded source over. The worker takes ownership of the bitmap. */
  setImage(assetId: string, bitmap: ImageBitmap): void;
  /** Ask for the project to be drawn. Latest wins. */
  setProject(project: Project): void;
  /** A newer frame; returns an unsubscribe. */
  onFrame(listener: (frame: EngineFrame) => void): () => void;
  /** A stage refused to run; returns an unsubscribe. */
  onError(listener: (message: string) => void): () => void;
  dispose(): void;
}

export function createEngineClient(): EngineClient {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });

  let requestId = 0;
  let lastAccepted = 0;
  let disposed = false;

  const frameListeners = new Set<(frame: EngineFrame) => void>();
  const errorListeners = new Set<(message: string) => void>();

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
        instances: message.instances,
        count: message.count,
        canvasW: message.canvasW,
        canvasH: message.canvasH,
        timings: message.timings,
        cellCount: message.cellCount,
      };
      for (const listener of [...frameListeners]) listener(frame);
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

    setProject(project) {
      requestId += 1;
      post({ type: 'setProject', project, requestId });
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

    dispose() {
      if (disposed) return;
      disposed = true;
      frameListeners.clear();
      errorListeners.clear();
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    },
  };
}
