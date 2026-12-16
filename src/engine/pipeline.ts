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

import type { DerivedChannel, Expr, Layer, Project } from '../core/document/types';
import {
  applyAdjust,
  computeLightnessHistogram,
  isNeutralAdjust,
} from '../core/adjust/applyAdjust';
import { adjustResolutionEdge } from '../core/adjust/resolution';
import { ChannelStore } from '../core/channels/compute';
import { emptyCells, type CellBuffer } from '../core/grid/types';
import { buildGrid } from '../core/grid/buildGrid';
import { backgroundInstanceCount, buildInstances, writeBackground } from '../core/instances/build';
import { createInstanceBuffer, type InstanceBuffer } from '../core/instances/types';
import { createEvalCache, dependencies, evaluate, exprKey, type EvalContext, type Field } from '../core/expr/evaluate';
import type { GlyphInput, ImageSetInput } from './messages';
import { buildOverlay, describeError, drawnCellIndices, summarizeField, type OverlayFrame } from './inspect';
import type { FieldSummary, InspectRequest, InspectResult } from './inspectTypes';
import { workingTransform } from '../core/pipeline';
import type { CellSamples } from '../core/sampling/sample';
import { sampleCells } from '../core/sampling/sample';
import {
  downscaleWorkingImage,
  makeWorkingImage,
  type WorkingImage,
} from '../core/sampling/workingImage';

/**
 * Largest working copy, on the long edge.
 *
 * Not the plan's 4096: the summed-area table is one `Float64Array` of
 * `(w+1)(h+1)` per channel, so 4096² is about 540 MB and the tab dies. 2048² is
 * about 135 MB, and with cells of a pixel or more it is more resolution than the
 * output can show.
 */
export const MAX_EDGE = 2048;

/**
 * How many adjust copies to keep, one per size.
 *
 * Three or four sizes cover a column drag on a fixed canvas (the powers of two
 * from `adjustResolutionEdge`), and each is at most a 2048 px RGBA float buffer,
 * so the cap is what keeps a wide drag from holding a dozen of them.
 */
const MAX_ADJUST_COPIES = 4;

/**
 * Time the Adjust stage may take on a preview frame, in milliseconds.
 *
 * A preview runs while a control moves. The adjust copy is halved until the
 * estimate for it is within this budget, so the picture keeps up with the hand
 * instead of waiting for the full-resolution result.
 */
export const PREVIEW_ADJUST_BUDGET_MS = 24;

/** Smallest adjust copy a preview uses, on the long edge. */
export const PREVIEW_MIN_ADJUST_EDGE = 256;

/** Options of one `Engine.update` run. */
export interface UpdateOptions {
  /**
   * True while the user drags a control. The Adjust stage may then run on a
   * smaller copy (`previewAdjustEdge`); the frame says so in `preview`, and the
   * caller runs again without this flag when the drag stops.
   */
  preview?: boolean;
}

/**
 * Long edge of the adjust copy for a preview frame.
 *
 * Halves `fullEdge` until the estimated cost of Adjust on the copy is within
 * `PREVIEW_ADJUST_BUDGET_MS`, and never goes below `PREVIEW_MIN_ADJUST_EDGE`
 * (or below `fullEdge` when that is already smaller). With no estimate yet
 * (`msPerPixel` 0) the full edge is kept: the first run measures it.
 *
 * The blur and sharpen radii scale with the copy's own long edge
 * (`applyAdjust`), so a smaller copy looks the same, only softer.
 */
export function previewAdjustEdge(
  fullEdge: number,
  imageW: number,
  imageH: number,
  msPerPixel: number,
): number {
  if (!(msPerPixel > 0)) return fullEdge;
  const longEdge = Math.max(1, imageW, imageH);
  const aspect = Math.max(1, Math.min(imageW, imageH)) / longEdge;
  const floor = Math.min(fullEdge, PREVIEW_MIN_ADJUST_EDGE);
  // A copy is never larger than the working image, so its cost is capped there too.
  const cost = (edge: number): number => {
    const long = Math.min(edge, longEdge);
    return long * long * aspect * msPerPixel;
  };
  let edge = fullEdge;
  while (edge / 2 >= floor && cost(edge) > PREVIEW_ADJUST_BUDGET_MS) edge /= 2;
  return edge;
}

/** Milliseconds per stage. A stage that did not run is 0. */
export interface FrameTimings {
  /** Decode-free working copy: bytes → linear premultiplied floats. */
  image: number;
  /** Cell list for the layer's grid. */
  grid: number;
  /**
   * Tone and filters, on the copy matched to the grid (§4.2). 0 when Adjust is
   * neutral, because the stage is then skipped outright.
   */
  adjust: number;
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
  /**
   * True when Adjust ran on a smaller copy than a full frame uses. The picture
   * is approximate; a run without `preview` replaces it.
   */
  preview: boolean;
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

/**
 * What the bind stage reads through the layer's expressions (§5.2 step 5).
 *
 * Two parts, and the second is the one that saves work:
 *
 * - **Per property**, the dependency set `dependencies` returns. It says which
 *   channels and knobs a property reads, so a key could be finer than the whole
 *   document later on.
 * - **The bodies** of the derived channels those properties reach, by id. The
 *   layer's own expressions are already in the key, but a derived channel lives
 *   in `project.channels`: without this, editing any channel would rebuild every
 *   instance, and with only the ids, editing a channel's formula would not
 *   rebuild anything.
 *
 * Only reachable channels are listed, so an unrelated one is invisible here. The
 * same goes for knobs: `knobs` collects the ids the properties read, and the
 * bind key carries the **values of those ids only**, so dragging a knob nothing
 * reads cannot cost a rebuild (§6 "Knobs": a knob drag must never re-sample).
 */
export function expressionKeyInputs(layer: Layer, derived: DerivedChannel[]): unknown {
  const perProperty: Record<string, unknown> = {};
  const exprs: Expr[] = [];
  const knobIds = new Set<string>();

  for (const [id, value] of Object.entries(layer.props)) {
    if (!value || value.kind !== 'link') continue;
    exprs.push(value.expr);
    const reads = dependencies(value.expr, derived);
    for (const knob of reads.knobs) knobIds.add(knob);
    perProperty[id] = {
      channels: [...reads.channels],
      derived: [...reads.derived],
      knobs: [...reads.knobs],
      spatial: reads.spatial,
    };
  }

  if (layer.order.by === 'value') {
    exprs.push(layer.order.expr);
    for (const knob of dependencies(layer.order.expr, derived).knobs) knobIds.add(knob);
  }

  const bodies: Record<string, string> = {};
  for (const expr of exprs) {
    for (const id of dependencies(expr, derived).derived) {
      const channel = derived.find((candidate) => candidate.id === id);
      if (channel) bodies[id] = exprKey(channel.expr);
    }
  }

  return { props: perProperty, channels: bodies, knobs: [...knobIds].sort() };
}

/**
 * The values of the knobs the layer reads, by id, for the bind key.
 *
 * A knob a property does not read is not here, so a drag on an unrelated slider
 * leaves the key — and the frame — alone. A read knob the project does not
 * define stays absent, which is what `evaluate` reports as `unknown knob`.
 */
export function readKnobValues(project: Project, reads: unknown): Record<string, number> {
  const ids = (reads as { knobs?: unknown }).knobs;
  const values: Record<string, number> = {};
  if (!Array.isArray(ids)) return values;
  for (const id of ids) {
    if (typeof id !== 'string') continue;
    const knob = project.knobs.find((candidate) => candidate.id === id);
    if (knob && Number.isFinite(knob.value)) values[id] = knob.value;
  }
  return values;
}

export class Engine {
  private image: EngineImage | null = null;
  /** Bumped on every `setImage`, so the working copy is rebuilt only then. */
  private imageSerial = 0;

  private working: WorkingImage | null = null;
  private workingKey = '';

  private cells: CellBuffer = emptyCells();
  private gridKey = '';

  /**
   * Downscaled copies of the working image, one per size, so an adjust slider
   * drag re-uses the copy the whole time and only a grid change earns a new one.
   */
  private adjustCopies = new Map<number, WorkingImage>();
  /** The adjusted image the sampler reads; the working image itself when neutral. */
  private adjusted: WorkingImage | null = null;
  /**
   * Cost of the last non-neutral Adjust run, in milliseconds per pixel, or 0
   * before the first one. A preview uses it to choose its copy size.
   */
  private adjustMsPerPixel = 0;
  private adjustKey = '';

  /**
   * 256-bin lightness histogram of the working image **before** Adjust (§4.2),
   * cached per image: the levels widget shows the input, so auto levels maps the
   * same range whatever the tone controls are doing.
   */
  private histogram: Uint32Array | null = null;
  private histogramKey = '';

  private samples: CellSamples | null = null;
  private sampleKey = '';

  private channels: ChannelStore | null = null;
  private channelsKey = '';

  private instances: InstanceBuffer = createInstanceBuffer(0);
  private bindKey = '';

  /**
   * The last document the engine ran, kept for `inspect`: a link preview must
   * read the same knobs and derived channels the frame on screen used.
   */
  private project: Project | null = null;

  /**
   * Index of the layer whose stages are cached. The v1 UI has one layer (§7.1),
   * so this is 0; it exists so an inspection for another layer says so instead of
   * answering with the wrong cells.
   */
  readonly layerIndex = 0;

  /** The glyph atlas, or null while there is none (§4.6). */
  private glyphKey: string | null = null;
  private glyphOrder: Int32Array | null = null;
  private glyphEmptyTiles: Uint8Array | null = null;

  /** The colours of the image set, or null while there is none (§4.6). */
  private imageSet: ImageSetInput | null = null;

  /** Timings of the last `update`, stage by stage. */
  readonly timings: FrameTimings = { image: 0, grid: 0, adjust: 0, sample: 0, bind: 0, total: 0 };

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

  /**
   * The glyph atlas, or null when there is none.
   *
   * Only the key is cached: the arrays are read straight by the bind stage, so
   * they must not be modified while the engine runs.
   */
  setGlyphs(glyphs: GlyphInput | null): void {
    this.glyphKey = glyphs ? glyphs.key : null;
    this.glyphOrder = glyphs ? glyphs.order : null;
    this.glyphEmptyTiles = glyphs ? glyphs.emptyTiles ?? null : null;
  }

  /**
   * The colours of an image set, or null when there is none. Kept by reference,
   * like the glyph arrays: the bind stage reads them as they are.
   */
  setImageSet(set: ImageSetInput | null): void {
    this.imageSet = set;
  }

  /** Forget everything: a new document usually means a new source too. */
  reset(): void {
    this.image = null;
    this.project = null;
    this.working = null;
    this.workingKey = '';
    this.cells = emptyCells();
    this.gridKey = '';
    this.adjustCopies.clear();
    this.adjusted = null;
    this.adjustKey = '';
    this.histogram = null;
    this.histogramKey = '';
    this.samples = null;
    this.sampleKey = '';
    this.channels = null;
    this.channelsKey = '';
    this.instances = createInstanceBuffer(0);
    this.bindKey = '';
    this.glyphKey = null;
    this.glyphOrder = null;
    this.glyphEmptyTiles = null;
    this.imageSet = null;
    this.imageSerial += 1;
  }

  /** Instance records of the last run, for a caller that wants them again. */
  get buffer(): InstanceBuffer {
    return this.instances;
  }

  /**
   * The downscaled copy the Adjust stage runs on, made once per size (§4.2).
   *
   * `downscaleWorkingImage` hands the same object back when the target is at or
   * above the working edge, which is the common case at high column counts: the
   * cache then holds the working image itself and nothing is copied.
   */
  private adjustCopy(working: WorkingImage, edge: number): WorkingImage {
    const cached = this.adjustCopies.get(edge);
    if (cached) return cached;
    const copy = downscaleWorkingImage(working, edge);
    // Only the sizes the current grid asks for are worth keeping; a column drag
    // passes through a handful of them and the map would grow without bound.
    if (this.adjustCopies.size >= MAX_ADJUST_COPIES) this.adjustCopies.clear();
    this.adjustCopies.set(edge, copy);
    return copy;
  }

  /**
   * 256-bin lightness histogram of the working image, **before** Adjust (§4.2).
   *
   * The levels widget and auto levels read the input, not the output: the range a
   * user is mapping is the one the source has, and recomputing it after a contrast
   * change would move the levels under their own effect. Computed once per image,
   * because that is the only thing that changes it.
   */
  lightnessHistogram(): Uint32Array | null {
    if (!this.working) return null;
    if (this.histogram && this.histogramKey === this.workingKey) return this.histogram;
    this.histogram = computeLightnessHistogram(this.working);
    this.histogramKey = this.workingKey;
    return this.histogram;
  }

  /**
   * Identifies the pixels `lightnessHistogram` describes, or null before an image
   * is loaded.
   *
   * The worker compares it against the last token it sent, which is what makes the
   * histogram one message per image change rather than one per frame.
   */
  get histogramToken(): string | null {
    return this.working ? this.workingKey : null;
  }

  /**
   * Run whatever changed.
   *
   * Returns null when `isStale()` turned true: the caller's document was
   * replaced while this one was being computed, and publishing it would show an
   * older picture after a newer one.
   */
  async update(
    project: Project,
    isStale: () => boolean = () => false,
    options: UpdateOptions = {},
  ): Promise<EngineFrame | null> {
    const start = now();
    const timings = this.timings;
    timings.image = 0;
    timings.grid = 0;
    timings.adjust = 0;
    timings.sample = 0;
    timings.bind = 0;
    this.project = project;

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
      // New pixels: every copy below is made of the old ones.
      this.adjustCopies.clear();
      this.adjusted = null;
      this.adjustKey = '';
      this.histogram = null;
      this.histogramKey = '';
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

    /* ------------------------------------------------------------ adjust ---- */

    // The key holds every input of the stage: the pixels, the spec, and the
    // resolution the spec runs at — which depends on the grid, hence on the
    // stage above. `workingKey` rather than the adjusted copy: a copy has no
    // identity of its own, and its size is already in the key.
    const spec = project.adjust;
    const neutral = isNeutralAdjust(spec);
    const fullAdjustEdge = neutral
      ? Math.max(working.width, working.height)
      : adjustResolutionEdge({
          cellCount: Math.max(1, this.cells.count),
          canvasW,
          canvasH,
          imageEdge: Math.max(working.width, working.height),
        });
    // A preview shrinks the copy only when Adjust must run anyway: when the
    // full-resolution result for this spec is already cached (a grid or drive
    // drag), it costs nothing and is kept.
    const fullAdjustKey = key({ image: workingKey, adjust: spec ?? {}, edge: fullAdjustEdge });
    const fullCached = fullAdjustKey === this.adjustKey && this.adjusted !== null;
    const adjustEdge =
      options.preview && !neutral && !fullCached
        ? previewAdjustEdge(fullAdjustEdge, working.width, working.height, this.adjustMsPerPixel)
        : fullAdjustEdge;
    const preview = adjustEdge < fullAdjustEdge;
    const adjustKey =
      adjustEdge === fullAdjustEdge ? fullAdjustKey : key({ image: workingKey, adjust: spec ?? {}, edge: adjustEdge });
    if (adjustKey !== this.adjustKey || !this.adjusted) {
      const started = now();
      // Neutral keeps sampling from the full working image: there is nothing to
      // gain from a copy, and the full one is the reference the result is judged
      // against.
      this.adjusted = neutral ? working : applyAdjust(this.adjustCopy(working, adjustEdge), spec);
      timings.adjust = now() - started;
      this.adjustKey = adjustKey;
      if (!neutral) {
        const pixels = this.adjusted.width * this.adjusted.height;
        if (pixels > 0) this.adjustMsPerPixel = timings.adjust / pixels;
      }
    }
    // Read once into a local: `this.adjusted` is not narrowed across the yields.
    const adjusted = this.adjusted;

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
      adjust: this.adjustKey,
    });
    if (sampleKey !== this.sampleKey || !this.samples) {
      const started = now();
      const toWorking = workingTransform(adjusted, project, image.width, image.height);
      this.samples = sampleCells(adjusted, this.cells, toWorking, layer.sampling, this.samples ?? undefined);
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
    const reads = expressionKeyInputs(layer, project.channels);
    const bindKey = key({
      channels: this.channelsKey,
      props: layer.props,
      // What the properties read (§5.2 step 5): the channels and derived
      // channels they depend on, and the bodies of those derived channels. An
      // edit to an unrelated channel therefore does not rebuild the instances.
      reads,
      content: layer.content,
      glyphs: this.glyphKey,
      imageSet: this.imageSet ? this.imageSet.key : null,
      // The **values of the knobs those properties read** (§6 "Knobs"), not the
      // whole knob list: a drag on a slider nothing uses must not rebuild a
      // frame, and the slider a recipe exposes is exactly the case that has to
      // stay interactive.
      knobs: readKnobValues(project, reads),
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
        glyphOrder: this.glyphOrder,
        emptyTiles: this.glyphEmptyTiles,
        imageSet: this.imageSet,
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
      preview,
    };
  }

  /**
   * Summarise a link's intermediate expressions on the cells already in hand
   * (`inspectTypes.ts`, §6 "Each card shows a mini histogram").
   *
   * **No stage runs.** The cells, the samples and the channel store are the
   * ones the last `update` left, so an inspection costs the evaluation of the
   * expressions and nothing else — no re-sample, no re-grid, no adjust. That is
   * what makes it safe to call on a hover.
   *
   * **One evaluation cache for the whole request.** The chain editor sends a
   * link's prefixes in order — the source, then the source with step one, and so
   * on — and those literally contain one another, so with a shared cache each
   * prefix pays only for the steps nobody before it computed.
   *
   * Answers per expression: a `FieldSummary` over the drawn cells, or a
   * plain-language error. The overlay frame (the heat map) is built from the
   * expression `heatmapIndex` names, if that one succeeded.
   */
  inspect(request: InspectRequest): InspectAnswer {
    const exprs = Array.isArray(request.exprs) ? request.exprs : [];
    const requestId = request.requestId;

    const refuse = (message: string): InspectAnswer => ({
      result: {
        requestId,
        summaries: exprs.map(() => null),
        errors: exprs.map(() => message),
      },
      overlay: null,
    });

    const project = this.project;
    const samples = this.samples;
    const channels = this.channels;
    if (!project || !samples || !channels || this.cells.count === 0) {
      return refuse(NO_IMAGE);
    }
    if (request.layerIndex !== this.layerIndex) {
      return refuse(`Layer ${request.layerIndex + 1} is not drawn yet.`);
    }

    const knobs: Record<string, number> = {};
    for (const knob of project.knobs) knobs[knob.id] = knob.value;

    const ctx: EvalContext = {
      channels,
      count: this.cells.count,
      knobs,
      cells: this.cells,
      derived: project.channels,
      cache: createEvalCache(),
    };

    // The drawn cells do not depend on which expression is inspected, so the
    // walk is done once for the whole request.
    const drawn = drawnCellIndices(samples);
    const summaries: (FieldSummary | null)[] = [];
    const errors: (string | null)[] = [];
    let heatField: Field | null = null;
    let heatSummary: FieldSummary | null = null;

    for (let index = 0; index < exprs.length; index += 1) {
      try {
        const field = evaluate(exprs[index], ctx);
        const summary = summarizeField(field, drawn);
        summaries.push(summary);
        errors.push(null);
        if (index === request.heatmapIndex) {
          heatField = field;
          heatSummary = summary;
        }
      } catch (error) {
        summaries.push(null);
        errors.push(describeError(error));
      }
    }

    const overlay =
      heatField && heatSummary && drawn.length > 0
        ? buildOverlay(project, this.cells, heatField, drawn, heatSummary)
        : null;

    return { result: { requestId, summaries, errors }, overlay };
  }
}

/** What `Engine.inspect` answers: the summaries, and the heat map if asked. */
export interface InspectAnswer {
  result: InspectResult;
  /** `null` when nothing was asked for, or when the heat-map expression failed. */
  overlay: OverlayFrame | null;
}

/** The plan's wording for "there is nothing to inspect yet" (§5.3). */
const NO_IMAGE = 'No image yet';
