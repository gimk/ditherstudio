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
 * - **But a frame always gets through.** When no frame was published for
 *   `MAX_FRAME_GAP_MS`, a run that a newer document overtook is finished and
 *   published anyway. Without this, a stage slower than the gap between two
 *   slider steps never finished during a drag, and the picture stayed frozen
 *   until the hand stopped.
 * - **Preview first, then refine.** Every document runs as a preview
 *   (`UpdateOptions.preview`): when Adjust is too slow for a drag, it runs on a
 *   smaller copy. Once no document arrived for `REFINE_AFTER_MS`, a preview
 *   frame on screen is replaced by a full one. Every document, not only the
 *   second one of a drag: the first step of a drag cannot be told from a single
 *   edit, and a full Adjust on it would block the worker for the whole drag.
 * - **Errors do not kill the worker.** A preset that is not implemented yet, or a
 *   function that is not available yet, comes back as an `error` message and the
 *   next document runs normally.
 *
 * The worker reads the pixels itself with `OffscreenCanvas`, so the bitmap never
 * needs a main-thread round trip.
 */

import { Engine } from './pipeline';
import type { LayerFrameData, WorkerRequest, WorkerResponse } from './messages';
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
 * Longest time without a published frame before an overtaken run is finished
 * anyway, in milliseconds. About three display frames.
 */
const MAX_FRAME_GAP_MS = 50;
/**
 * How long the documents must stop, in milliseconds, before a preview frame is
 * replaced by a full one. Longer than the gap between two steps of a slow drag.
 */
const REFINE_AFTER_MS = 150;

/** When the last frame was published, and whether it was a preview. */
let lastPublishedAt = Number.NEGATIVE_INFINITY;
let lastPublishedPreview = false;
/** When the newest document arrived. */
let lastProjectAt = Number.NEGATIVE_INFINITY;
/** True for the run that replaces a preview frame: it runs at full resolution. */
let refining = false;
let refineTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Replace a preview frame with a full one once the documents stop.
 *
 * Waits until no document arrived for `REFINE_AFTER_MS`, then runs the newest
 * one again without the preview flag. The cached stages make that run cost only
 * Adjust and what follows it.
 */
function scheduleRefine(): void {
  if (refineTimer !== null) clearTimeout(refineTimer);
  const wait = Math.max(0, lastProjectAt + REFINE_AFTER_MS - performance.now());
  refineTimer = setTimeout(() => {
    refineTimer = null;
    if (!lastPublishedPreview) return;
    if (performance.now() - lastProjectAt < REFINE_AFTER_MS) {
      scheduleRefine();
      return;
    }
    refining = true;
    void run();
  }, wait);
}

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

      // Overtaken, and a frame went out recently: drop this run. Overtaken but
      // the screen has waited too long: finish it, it is still newer than the
      // frame on screen, and the next pass picks up the newest document.
      const isStale = (): boolean =>
        latestRequest !== requestId && performance.now() - lastPublishedAt < MAX_FRAME_GAP_MS;

      try {
        const preview = !refining;
        refining = false;
        const frame = await engine.update(current, isStale, { preview });
        if (!frame) continue;
        if (isStale()) continue;
        lastPublishedAt = performance.now();
        lastPublishedPreview = frame.preview;
        if (frame.preview) scheduleRefine();
        // One copy, exact length, so the engine keeps its own buffer and the
        // rest can be transferred rather than cloned.
        const transfer: Transferable[] = [];
        const background = frame.background.slice(0, frame.backgroundCount * INSTANCE_STRIDE);
        transfer.push(background.buffer);
        const layers: LayerFrameData[] = frame.layers.map((layer) => {
          const instances = layer.instances.slice(0, layer.count * INSTANCE_STRIDE);
          transfer.push(instances.buffer);
          return {
            id: layer.id,
            instances,
            count: layer.count,
            opacity: layer.opacity,
            blend: layer.blend,
            innerBlend: layer.innerBlend,
            cellCount: layer.cellCount,
          };
        });
        scope.postMessage(
          {
            type: 'frame',
            requestId,
            background,
            backgroundCount: frame.backgroundCount,
            layers,
            canvasW: frame.canvasW,
            canvasH: frame.canvasH,
            timings: frame.timings,
            cellCount: frame.cellCount,
          },
          transfer,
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
      message.layerId,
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
      message.layerId,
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
    lastProjectAt = performance.now();
    void run();
  }
};
