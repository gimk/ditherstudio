/**
 * The messages between the engine worker and the main thread (`rework-plan.md` §9).
 *
 * Kept in its own module so both ends import the same union without pulling in
 * each other's code — the worker must never import the client, or the client
 * would try to start a worker from inside the worker.
 */

import type { ImageSetColors } from '../core/content/imageSet';
import type { BlendMode, Project } from '../core/document/types';
import type { FrameTimings } from './pipeline';
import type { InspectRequest, InspectResult } from './inspectTypes';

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

/**
 * The colours of an image set, which the instances stage matches cells against
 * (§4.6, §4.7). The pixels stay on the main thread: only the renderer reads them.
 *
 * Sent once per set, like the glyph atlas: `key` is the set id.
 */
export interface ImageSetInput extends ImageSetColors {
  key: string;
}

/** Main thread → worker. */
export type WorkerRequest =
  | ({ type: 'setImageSet'; layerId: string } & ImageSetInput)
  /** No set, or it is still being analysed. */
  | { type: 'setImageSet'; layerId: string; key: null }
  | {
      type: 'setImage';
      /** Asset id the pixels belong to, so the engine can cache the working copy. */
      assetId: string;
      /** Transferred: the worker owns it from here on and closes it when read. */
      bitmap: ImageBitmap;
    }
  | { type: 'setProject'; project: Project; requestId: number }
  | ({ type: 'setGlyphs'; layerId: string } & GlyphInput)
  /** The atlas is gone (content changed, or the fonts are still loading). */
  | { type: 'setGlyphs'; layerId: string; key: null }
  /**
   * Summarise these expressions on the cells of the current frame, and publish a
   * heat map if `heatmapIndex` names one (`inspectTypes.ts`). Runs between
   * frames, on the stages already cached: nothing is re-sampled.
   */
  | { type: 'inspect'; request: InspectRequest };

export interface LayerFrameData {
  id: string;
  instances: Float32Array;
  count: number;
  opacity: number;
  blend: BlendMode;
  innerBlend: BlendMode;
  cellCount: number;
}

/** One published frame. `background` and each layer's `instances` are transferred. */
export interface FrameMessage {
  type: 'frame';
  requestId: number;
  /** Canvas background as 0 or 1 instance record (`INSTANCE_STRIDE` floats). */
  background: Float32Array;
  backgroundCount: number;
  /** Visible layers in draw order (bottom to top). */
  layers: LayerFrameData[];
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

/**
 * The answer to one `inspect`, one entry per requested expression.
 *
 * `summaries[i]` is null where that expression failed and `errors[i]` says why;
 * the two are never both set. Latest wins on the main thread, like a frame.
 */
export interface InspectMessage {
  type: 'inspectResult';
  result: InspectResult;
}

/**
 * The heat map of an inspected expression, as an instance buffer to draw
 * **instead of** the frame: one square per drawn cell, and a dark grey canvas
 * block at index 0.
 *
 * `instances` null means "there is no overlay any more": the viewport goes back
 * to the frame. Sent for every inspect — with the request's own id — so the main
 * thread can drop one that a newer request replaced.
 */
export interface OverlayMessage {
  type: 'overlay';
  requestId: number;
  instances: Float32Array | null;
  count: number;
}

/** Worker → main thread. */
export type WorkerResponse = FrameMessage | HistogramMessage | ErrorMessage | InspectMessage | OverlayMessage;
