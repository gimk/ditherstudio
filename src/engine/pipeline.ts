/**
 * The engine: the sampling and binding stages with one cache each
 * (`rework-plan.md` §3, §9).
 *
 * Each stage is a pure function of its inputs, so each gets a **key**: a stable
 * string built from exactly the document fields that stage reads. A stage re-runs
 * only when its key changed, and the keys chain, which is what makes the plan's
 * promise hold:
 *
 * | the user changes…            | re-runs from |
 * |------------------------------|--------------|
 * | a link, a knob, a colour     | bind         |
 * | the grid, the canvas size    | grid         |
 * | crop, framing, sampling mode | sample       |
 * | the image                    | image        |
 *
 * So dragging a knob or editing a link range costs the bind stage only. The keys
 * are built from the fields a stage reads, never from the whole document: a key
 * that includes too much only costs a re-run, but one that includes too little
 * shows a stale picture, so each key is written out by hand next to the code
 * that reads those fields.
 *
 * Runs in a worker (§9). `update` is asynchronous on purpose: it hands control
 * back between stages so a newer document can interrupt a long re-sample, and
 * `isStale` is checked at every boundary.
 */

import type { Project } from '../core/document/types';
import { ChannelStore } from '../core/channels/compute';
import { emptyCells, type CellBuffer } from '../core/grid/types';
import { buildGrid } from '../core/grid/buildGrid';
import { backgroundInstanceCount, buildInstances, writeBackground } from '../core/instances/build';
import { createInstanceBuffer, type InstanceBuffer } from '../core/instances/types';
import { workingTransform } from '../core/pipeline';
import type { CellSamples } from '../core/sampling/sample';
import { sampleCells } from '../core/sampling/sample';
import { makeWorkingImage, type WorkingImage } from '../core/sampling/workingImage';

/**
 * Largest working copy, on the long edge.
 *
 * Not the plan's 4096: the summed-area table is one `Float64Array` of
 * `(w+1)(h+1)` per channel, so 4096² is about 540 MB and the tab dies. 2048² is
 * about 135 MB, and with cells of a pixel or more it is more resolution than the
 * output can show.
 */
export const MAX_EDGE = 2048;

/** Milliseconds per stage. A stage that did not run is 0. */
export interface FrameTimings {
  /** Decode-free working copy: bytes → linear premultiplied floats. */
  image: number;
  /** Cell list for the layer's grid. */
  grid: number;
  /** Reading the image through every footprint. */
  sample: number;
  /**
   * Bindings: instance records. Channel computation is lazy, so it happens
   * inside this stage and is counted here.
   */
  bind: number;
  total: number;
}

/** What the worker sends: the instance records plus what the UI wants to show. */
export interface EngineFrame {
  instances: Float32Array;
  count: number;
  canvasW: number;
  canvasH: number;
  timings: FrameTimings;
  cellCount: number;
}

/** The decoded source, as the worker reads it. */
export interface EngineImage {
  assetId: string;
  width: number;
  height: number;
  /** sRGB bytes, RGBA, as `ImageData.data`. */
  rgba: Uint8ClampedArray;
}

const now = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

/** JSON with sorted keys, so an equivalent document gives the same key. */
function key(value: unknown): string {
  return JSON.stringify(value, (_name, item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
    const record = item as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const name of Object.keys(record).sort()) sorted[name] = record[name];
    return sorted;
  });
}

/** A yield that lets queued worker messages run before the next stage. */
function makeYield(): () => Promise<void> {
  if (typeof MessageChannel !== 'function') {
    return () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  const channel = new MessageChannel();
  const waiting: (() => void)[] = [];
  channel.port1.onmessage = () => {
    const resolve = waiting.shift();
    if (resolve) resolve();
  };
  return () =>
    new Promise<void>((resolve) => {
      waiting.push(resolve);
      channel.port2.postMessage(0);
    });
}

const yieldToQueue = makeYield();

export class Engine {
  private image: EngineImage | null = null;
  /** Bumped on every `setImage`, so the working copy is rebuilt only then. */
  private imageSerial = 0;

  private working: WorkingImage | null = null;
  private workingKey = '';

  private cells: CellBuffer = emptyCells();
  private gridKey = '';

  private samples: CellSamples | null = null;
  private sampleKey = '';

  private channels: ChannelStore | null = null;
  private channelsKey = '';

  private instances: InstanceBuffer = createInstanceBuffer(0);
  private bindKey = '';

  /** Timings of the last `update`, stage by stage. */
  readonly timings: FrameTimings = { image: 0, grid: 0, sample: 0, bind: 0, total: 0 };

  /** The decoded source is known; a project can be run against it. */
  hasImage(): boolean {
    return this.image !== null;
  }

  /** Asset id of the pixels in hand, so a caller can tell "the wrong image". */
  get imageAssetId(): string {
    return this.image?.assetId ?? '';
  }

  setImage(image: EngineImage): void {
    this.image = image;
    this.imageSerial += 1;
  }

  /** Forget everything: a new document usually means a new source too. */
  reset(): void {
    this.image = null;
    this.working = null;
    this.workingKey = '';
    this.cells = emptyCells();
    this.gridKey = '';
    this.samples = null;
    this.sampleKey = '';
    this.channels = null;
    this.channelsKey = '';
    this.instances = createInstanceBuffer(0);
    this.bindKey = '';
    this.imageSerial += 1;
  }

  /** Instance records of the last run, for a caller that wants them again. */
  get buffer(): InstanceBuffer {
    return this.instances;
  }

  /**
   * Run whatever changed.
   *
   * Returns null when `isStale()` turned true: the caller's document was
   * replaced while this one was being computed, and publishing it would show an
   * older picture after a newer one.
   */
  async update(project: Project, isStale: () => boolean = () => false): Promise<EngineFrame | null> {
    const start = now();
    const timings = this.timings;
    timings.image = 0;
    timings.grid = 0;
    timings.sample = 0;
    timings.bind = 0;

    const canvasW = Math.max(1, project.canvas.width);
    const canvasH = Math.max(1, project.canvas.height);
    const layer = project.layers[0];

    if (!layer) return null;

    /* ------------------------------------------------------------- image ---- */

    const image = this.image;
    if (!image) throw new Error('No image is loaded yet.');

    const workingKey = `${image.assetId}:${this.imageSerial}:${MAX_EDGE}`;
    if (workingKey !== this.workingKey || !this.working) {
      const started = now();
      this.working = makeWorkingImage(image.rgba, image.width, image.height, MAX_EDGE);
      timings.image = now() - started;
      this.workingKey = workingKey;
    }

    if (isStale()) return null;
    await yieldToQueue();
    if (isStale()) return null;

    const working = this.working;

    /* -------------------------------------------------------------- grid ---- */

    const gridKey = key({ grid: layer.grid, canvasW, canvasH });
    if (gridKey !== this.gridKey) {
      const started = now();
      this.cells = buildGrid(layer.grid, canvasW, canvasH);
      timings.grid = now() - started;
      this.gridKey = gridKey;
    }

    if (isStale()) return null;
    await yieldToQueue();
    if (isStale()) return null;

    /* ---------------------------------------------------------- sampling ---- */

    // The framing transform reads the crop and the framing, so both are in the key.
    const sampleKey = key({
      grid: this.gridKey,
      source: project.source,
      sampling: layer.sampling,
      image: workingKey,
    });
    if (sampleKey !== this.sampleKey || !this.samples) {
      const started = now();
      const toWorking = workingTransform(working, project, image.width, image.height);
      this.samples = sampleCells(working, this.cells, toWorking, layer.sampling, this.samples ?? undefined);
      timings.sample = now() - started;
      this.sampleKey = sampleKey;
    }

    if (isStale()) return null;
    await yieldToQueue();
    if (isStale()) return null;

    const samples = this.samples;

    /* ---------------------------------------------------------- channels ---- */

    // The store is lazy, so this stage costs a constructor call; the actual
    // channel work happens in the bind stage, and is timed there.
    const channelsKey = key({
      sample: this.sampleKey,
      seed: layer.grid.seed,
      canvasW,
      canvasH,
    });
    if (channelsKey !== this.channelsKey || !this.channels) {
      this.channels = new ChannelStore(this.cells, samples, {
        canvasW,
        canvasH,
        seed: layer.grid.seed,
      });
      this.channelsKey = channelsKey;
    }

    const channels = this.channels;

    /* --------------------------------------------------------- instances ---- */

    // Everything here is what the bind stage reads: the layer's properties and
    // content, the knobs they may reference, and the canvas background, which is
    // instance 0.
    const bindKey = key({
      channels: this.channelsKey,
      props: layer.props,
      content: layer.content,
      knobs: project.knobs,
      order: layer.order,
      blend: layer.innerBlend,
      opacity: layer.opacity,
      visible: layer.visible,
      background: project.canvas.background,
    });
    if (bindKey !== this.bindKey) {
      const started = now();
      const background = backgroundInstanceCount(project);
      const buffer = buildInstances(project, layer, this.cells, samples, channels, this.instances, {
        startIndex: background,
      });
      if (background > 0) {
        // The background is record 0; the cells follow it.
        writeBackground(project, buffer.data, 0);
        buffer.count = Math.max(background, buffer.count);
      }
      buffer.drawOrder[0] = 0;
      this.instances = buffer;
      timings.bind = now() - started;
      this.bindKey = bindKey;
    }

    timings.total = now() - start;

    return {
      instances: this.instances.data,
      count: this.instances.count,
      canvasW,
      canvasH,
      timings: { ...timings },
      cellCount: this.cells.count,
    };
  }
}
