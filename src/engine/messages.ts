/**
 * The messages between the engine worker and the main thread (`rework-plan.md` §9).
 *
 * Kept in its own module so both ends import the same union without pulling in
 * each other's code — the worker must never import the client, or the client
 * would try to start a worker from inside the worker.
 */

import type { Project } from '../core/document/types';
import type { FrameTimings } from './pipeline';

/**
 * The glyph atlas the instances stage reads (§4.6).
 *
 * Sent once per atlas, like the image: `key` names its contents, so the engine
 * can tell "the same atlas" from "a rebuilt one" without comparing the arrays.
 * The arrays are copied by `postMessage`, not transferred: the main thread keeps
 * its own for the next document change.
 */
export interface GlyphInput {
  /** Identifies the contents; a new key rebuilds the instances. */
  key: string;
  /** `order[rank]` = atlas tile index, rank 0 being the least ink. */
  order: Int32Array;
  /**
   * One flag per tile: 1 = the tile has no ink, so a cell using it can be
   * skipped instead of drawn invisibly. Optional: absent means "not known
   * here", and every cell is then emitted.
   */
  emptyTiles?: Uint8Array;
}

/** Main thread → worker. */
export type WorkerRequest =
  | {
      type: 'setImage';
      /** Asset id the pixels belong to, so the engine can cache the working copy. */
      assetId: string;
      /** Transferred: the worker owns it from here on and closes it when read. */
      bitmap: ImageBitmap;
    }
  | { type: 'setProject'; project: Project; requestId: number }
  | ({ type: 'setGlyphs' } & GlyphInput)
  /** The atlas is gone (content changed, or the fonts are still loading). */
  | { type: 'setGlyphs'; key: null };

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

/**
 * The input histogram of the image, sent once per image change (§4.2).
 *
 * Of the working image **before** Adjust: the levels widget shows the range the
 * source has, so auto levels maps that range rather than chasing its own output.
 * A copy rather than a transfer, because the worker keeps its own for the next
 * frame it publishes.
 */
export interface HistogramMessage {
  type: 'histogram';
  requestId: number;
  /** 256 bins of perceptual lightness, bin = round(OKLab L × 255). */
  bins: Uint32Array;
}

/** A stage refused to run; the worker stays alive (§9, §5.3). */
export interface ErrorMessage {
  type: 'error';
  requestId: number;
  message: string;
}

/** Worker → main thread. */
export type WorkerResponse = FrameMessage | HistogramMessage | ErrorMessage;
