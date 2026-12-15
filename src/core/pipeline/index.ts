/**
 * The sampling half of the pipeline, in one call (`rework-plan.md` §3, §4.1, §4.3,
 * §4.4, §4.5).
 *
 * Source framing → grid → sampling → channels is four stages with four caches in the
 * engine; this function is the convenience path for anything that just wants the
 * result for one layer — a test, a worker message, an export. It deliberately holds
 * no state, so the engine can keep its own cache keys and call the stages itself
 * when it needs finer control.
 */

import type { Layer, Project } from '../document/types';
import { buildGrid } from '../grid/buildGrid';
import type { CellBuffer } from '../grid/types';
import { ChannelStore } from '../channels/compute';
import { multiplyAffine, outputToImage, type Affine2D } from '../source/transform';
import { sampleCells, type CellSamples } from '../sampling/sample';
import type { WorkingImage } from '../sampling/workingImage';

export interface SamplingPipelineResult {
  cells: CellBuffer;
  samples: CellSamples;
  channels: ChannelStore;
}

/**
 * Run the sampling stages for one layer.
 *
 * `imageW` / `imageH` are the **original** source dimensions, not the working
 * copy's: the framing rules are written in source pixels, and the working image only
 * ever changes the resolution they are read at. The final transform therefore gets
 * `WorkingImage.scale` folded in, which is exactly what makes a 4096 px working copy
 * behave like the full-resolution image it stands in for.
 *
 * The channel store is created but nothing is computed yet: channels are lazy, and
 * a layer that uses two of them should pay for two.
 */
export function runSampling(
  workingImage: WorkingImage,
  imageW: number,
  imageH: number,
  project: Project,
  layer: Layer
): SamplingPipelineResult {
  const canvasW = project.canvas.width;
  const canvasH = project.canvas.height;

  const toWorking = workingTransform(workingImage, project, imageW, imageH);

  const cells = buildGrid(layer.grid, canvasW, canvasH);
  const samples = sampleCells(workingImage, cells, toWorking, layer.sampling);

  const channels = new ChannelStore(cells, samples, {
    canvasW,
    canvasH,
    seed: layer.grid.seed,
  });

  return { cells, samples, channels };
}

/** The transform `runSampling` uses, for callers that need it on its own. */
export function workingTransform(
  workingImage: Pick<WorkingImage, 'scale'>,
  project: Project,
  imageW: number,
  imageH: number
): Affine2D {
  const toSource = outputToImage(
    project.source,
    imageW,
    imageH,
    project.canvas.width,
    project.canvas.height
  );
  const s = workingImage.scale;
  return multiplyAffine(toSource, [s, 0, 0, s, 0, 0]);
}
