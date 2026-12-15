/**
 * The messages between the engine worker and the main thread (`rework-plan.md` §9).
 *
 * Kept in its own module so both ends import the same union without pulling in
 * each other's code — the worker must never import the client, or the client
 * would try to start a worker from inside the worker.
 */

import type { Project } from '../core/document/types';
import type { FrameTimings } from './pipeline';

/** Main thread → worker. */
export type WorkerRequest =
  | {
      type: 'setImage';
      /** Asset id the pixels belong to, so the engine can cache the working copy. */
      assetId: string;
      /** Transferred: the worker owns it from here on and closes it when read. */
      bitmap: ImageBitmap;
    }
  | { type: 'setProject'; project: Project; requestId: number };

/** One published frame. `instances` is transferred. */
export interface FrameMessage {
  type: 'frame';
  requestId: number;
  /** `count * INSTANCE_STRIDE` floats are meaningful. */
  instances: Float32Array;
  count: number;
  canvasW: number;
  canvasH: number;
  timings: FrameTimings;
  cellCount: number;
}

/** A stage refused to run; the worker stays alive (§9, §5.3). */
export interface ErrorMessage {
  type: 'error';
  requestId: number;
  message: string;
}

/** Worker → main thread. */
export type WorkerResponse = FrameMessage | ErrorMessage;
