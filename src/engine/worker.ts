/**
 * The engine worker (`rework-plan.md` §9).
 *
 * One `Engine` lives here, so sampling, channels and bindings never touch the
 * main thread. The rules the plan sets for staying responsive:
 *
 * - **Latest-wins.** Every `setProject` carries a `requestId`. The engine yields
 *   between stages, so a newer document is processed as soon as the current
 *   stage ends, and `isStale()` throws the older result away instead of
 *   publishing it.
 * - **Errors do not kill the worker.** A preset that is not implemented yet, or a
 *   function that is not available yet, comes back as an `error` message and the
 *   next document runs normally.
 *
 * The worker reads the pixels itself with `OffscreenCanvas`, so the bitmap never
 * needs a main-thread round trip.
 */

import { Engine } from './pipeline';
import type { WorkerRequest, WorkerResponse } from './messages';
import { INSTANCE_STRIDE } from '../core/instances/types';
import type { Project } from '../core/document/types';
import type { InspectRequest, InspectResult } from './inspectTypes';

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
}

const scope = globalThis as unknown as WorkerScope;

const engine = new Engine();

/** The document to draw, and the id of the newest one. */
let project: Project | null = null;
let latestRequest = 0;
/** True while a run is in flight, so an image arriving mid-run starts a fresh one. */
let running = false;
let rerun = false;

/**
 * The image whose histogram the main thread already has (§4.2).
 *
 * One message per image change, not per frame: tone controls do not move the
 * input histogram, so a slider drag must not resend the same 1 kB 60 times.
 */
let histogramToken: string | null = null;

/**
 * The last inspection asked for, so a document change can re-compute its heat
 * map (`inspectTypes.ts`).
 *
 * An overlay is derived from the frame, and the frame is what a project edit
 * replaces: without this, a heat map would keep showing the cells of a picture
 * that is no longer on screen. Only an inspection that asked for an overlay is
 * kept — the summaries are read once by the caller and are not refreshed.
 */
let lastInspect: InspectRequest | null = null;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function publishError(requestId: number, error: unknown): void {
  scope.postMessage({ type: 'error', requestId, message: messageOf(error) });
}

/**
 * Send the input histogram when the pixels behind it are new.
 *
 * After the frame, so the picture appears first: the OKLab pass over a 2048 px
 * image costs a few tens of milliseconds, and nothing on screen waits for it.
 */
function publishHistogram(): void {
  const token = engine.histogramToken;
  if (token === null || token === histogramToken) return;
  const bins = engine.lightnessHistogram();
  if (!bins) return;
  histogramToken = token;
  // Cloned by `postMessage`: the engine's array stays its own.
  scope.postMessage({ type: 'histogram', requestId: latestRequest, bins });
}

/** Read the bitmap's pixels in linear-ready sRGB bytes, then release it. */
function readPixels(bitmap: ImageBitmap): { data: Uint8ClampedArray; width: number; height: number } {
  const width = Math.max(1, bitmap.width);
  const height = Math.max(1, bitmap.height);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('This browser cannot read image pixels in the engine worker.');
  context.drawImage(bitmap, 0, 0);
  const image = context.getImageData(0, 0, width, height);
  return { data: image.data, width, height };
}

/**
 * Send a heat map, or its removal.
 *
 * The payload is copied to its exact length and transferred, the same way a
 * frame is: the engine keeps its own buffer, and nothing is cloned twice.
 */
function publishOverlay(requestId: number, overlay: { data: Float32Array; count: number } | null): void {
  if (!overlay || overlay.count <= 0) {
    scope.postMessage({ type: 'overlay', requestId, instances: null, count: 0 });
    return;
  }
  const instances = overlay.data.slice(0, overlay.count * INSTANCE_STRIDE);
  scope.postMessage({ type: 'overlay', requestId, instances, count: overlay.count }, [instances.buffer]);
}

/** The summaries of one inspection, on the stages already cached. */
function inspect(request: InspectRequest): void {
  const answer = engine.inspect(request);
  const result: InspectResult = answer.result;
  scope.postMessage({ type: 'inspectResult', result });
  publishOverlay(request.requestId, answer.overlay);
}

/**
 * Rebuild the overlay of the last inspection against the frame just published.
 *
 * The request id is the same one, so the main thread treats it as a refresh
 * rather than as a newer answer: nothing else about the inspection changed.
 */
function refreshOverlay(): void {
  const request = lastInspect;
  if (!request || request.heatmapIndex === null) return;
  // The summaries are not resent: they were read when the user asked, and an
  // overlay refresh is about the cells, not about the distribution.
  publishOverlay(request.requestId, engine.inspect(request).overlay);
}

async function run(): Promise<void> {
  if (!project) return;
  if (running) {
    rerun = true;
    return;
  }
  running = true;
  try {
    do {
      rerun = false;
      const current = project;
      const requestId = latestRequest;
      // The pixels are on their way, or the ones in hand belong to the previous
      // source: the image handler runs this again when the right ones arrive.
      const wanted = current.source.assetId;
      if (wanted !== '' && engine.imageAssetId !== wanted) break;

      try {
        const frame = await engine.update(current, () => latestRequest !== requestId);
        if (!frame) continue;
        if (latestRequest !== requestId) continue;
        // One copy, exact length, so the engine keeps its own buffer and the
        // rest can be transferred rather than cloned.
        const instances = frame.instances.slice(0, frame.count * INSTANCE_STRIDE);
        scope.postMessage(
          {
            type: 'frame',
            requestId,
            instances,
            count: frame.count,
            canvasW: frame.canvasW,
            canvasH: frame.canvasH,
            timings: frame.timings,
            cellCount: frame.cellCount,
          },
          [instances.buffer],
        );
        publishHistogram();
        // A new frame is new cells: an active heat map describes the old ones.
        refreshOverlay();
      } catch (error) {
        // An unimplemented preset or function lands here and the worker survives.
        publishError(requestId, error);
      }
    } while (rerun);
  } finally {
    running = false;
  }
}

scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;

  if (message.type === 'setImage') {
    try {
      const pixels = readPixels(message.bitmap);
      engine.setImage({
        assetId: message.assetId,
        width: pixels.width,
        height: pixels.height,
        rgba: pixels.data,
      });
    } catch (error) {
      publishError(latestRequest, error);
    } finally {
      // The worker owns the bitmap now; a transferred one must be closed here.
      message.bitmap.close();
      histogramToken = null;
    }
    void run();
    return;
  }

  if (message.type === 'setGlyphs') {
    // The atlas decides which tile each cell draws: a new one is a new bind.
    engine.setGlyphs(
      message.key === null
        ? null
        : { key: message.key, order: message.order, emptyTiles: message.emptyTiles },
    );
    void run();
    return;
  }

  if (message.type === 'setImageSet') {
    // The set decides which image each cell draws: a new one is a new bind.
    engine.setImageSet(
      message.key === null
        ? null
        : { key: message.key, count: message.count, labFill: message.labFill, labFit: message.labFit },
    );
    void run();
    return;
  }

  if (message.type === 'inspect') {
    // Latest wins for free: an inspection is synchronous, so a newer request is
    // only handled once this one has answered.
    lastInspect = message.request.heatmapIndex === null ? null : message.request;
    try {
      inspect(message.request);
    } catch (error) {
      // An inspection must never take the worker down with it.
      publishError(latestRequest, error);
      publishOverlay(message.request.requestId, null);
    }
    return;
  }

  if (message.type === 'setProject') {
    // A new image for the same asset id invalidates the cached working copy.
    project = message.project;
    latestRequest = message.requestId;
    void run();
  }
};
