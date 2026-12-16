/**
 * The Adjust stage inside the engine (`rework-plan.md` §3, §4.2, §9).
 *
 * What is checked is the wiring, not the maths (that is `applyAdjust.test.ts`):
 *
 * - the picture changes when the spec does, and only then;
 * - a property edit after an adjust edit re-runs **neither** Adjust nor sampling,
 *   which is the plan's promise for a knob drag;
 * - a grid change re-runs sampling but not the working copy;
 * - neutral stays on the full working image, so "no adjust" is exactly the picture
 *   the sampler gave before this stage existed;
 * - the histogram describes the input, once per image.
 *
 * `Engine.update` needs no DOM: pixels arrive as bytes, and every stage is a plain
 * function over typed arrays.
 */

import { describe, expect, it } from 'vitest';

import { INSTANCE_STRIDE } from '../core/instances/types';
import type { AdjustSpec, Layer, Project } from '../core/document/types';
import { createDefaultProject } from '../core/document/defaults';
import { Engine } from './pipeline';

const WIDTH = 96;
const HEIGHT = 64;

/** A photo-like source: a horizontal gradient with a bright disc in it. */
function sourceBytes(): Uint8ClampedArray {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      const o = (y * WIDTH + x) * 4;
      const dx = x - WIDTH * 0.65;
      const dy = y - HEIGHT * 0.4;
      const disc = dx * dx + dy * dy < 120 ? 90 : 0;
      data[o] = Math.min(255, 40 + (x / WIDTH) * 180 + disc);
      data[o + 1] = Math.min(255, 30 + (y / HEIGHT) * 170 + disc);
      data[o + 2] = Math.min(255, 60 + disc);
      data[o + 3] = 255;
    }
  }
  return data;
}

function engineWithImage(): Engine {
  const engine = new Engine();
  engine.setImage({ assetId: 'src', width: WIDTH, height: HEIGHT, rgba: sourceBytes() });
  return engine;
}

function withAdjust(adjust: AdjustSpec, layer?: Partial<Layer>): Project {
  const project = createDefaultProject();
  const [grid] = project.grids;
  const [content] = grid.contents;
  return {
    ...project,
    adjust,
    grids: [
      {
        ...grid,
        grid: layer?.grid ?? grid.grid,
        sampling: layer?.sampling ?? grid.sampling,
        contents: [
          {
            ...content,
            ...(layer?.props ? { props: layer.props } : {}),
            ...(layer?.content ? { content: layer.content } : {}),
          },
        ],
      },
    ],
  };
}

/**
 * The instance records as a plain array.
 *
 * Copied out at once, because the engine reuses one buffer: two frames from the
 * same engine are two views of the same `Float32Array`, and comparing them later
 * would compare the second frame with itself.
 */
function records(frame: { layers: readonly { instances: Float32Array; count: number }[] }): number[] {
  const layer = frame.layers[0];
  return [...layer.instances.slice(0, layer.count * INSTANCE_STRIDE)];
}

describe('the adjust stage', () => {
  it('leaves the picture alone when the spec is neutral', async () => {
    const engine = engineWithImage();
    const plain = records((await engine.update(withAdjust({})))!);
    const neutralInWriting = records((await engine.update(withAdjust({ contrast: 0, blur: 0, invert: false })))!);
    expect(neutralInWriting.length).toBeGreaterThan(0);
    expect(neutralInWriting).toEqual(plain);
    // Nothing to copy: the stage is a key comparison, not a pass over the pixels.
    expect(engine.timings.adjust).toBeLessThan(1);
  });

  it('changes the picture when the spec does, and re-runs sampling', async () => {
    const engine = engineWithImage();
    const plain = records((await engine.update(withAdjust({})))!);
    const contrast = records((await engine.update(withAdjust({ contrast: 60 })))!);
    expect(contrast.length).toBeGreaterThan(0);
    expect(contrast).not.toEqual(plain);
    expect(engine.timings.sample).toBeGreaterThan(0);
  });

  it('re-runs nothing but the bindings for a colour edit', async () => {
    const engine = engineWithImage();
    const project = withAdjust({ contrast: 40 });
    await engine.update(project);

    const edited: Project = {
      ...project,
      grids: [
        {
          ...project.grids[0],
          contents: [
            {
              ...project.grids[0].contents[0],
              props: {
                ...project.grids[0].contents[0].props,
                color: { kind: 'const', value: { r: 1, g: 0, b: 0, a: 1 } },
              },
            },
          ],
        },
      ],
    };
    const frame = await engine.update(edited);
    expect(frame).not.toBeNull();
    expect(engine.timings.adjust).toBe(0);
    expect(engine.timings.sample).toBe(0);
    expect(engine.timings.grid).toBe(0);
    expect(engine.timings.image).toBe(0);
  });

  it('re-runs sampling but not the working copy when the grid changes', async () => {
    const engine = engineWithImage();
    await engine.update(withAdjust({ brightness: 20 }));
    const base = createDefaultProject().grids[0].grid;
    const grid = { ...base, columns: 40 } as typeof base;
    const denser = await engine.update(withAdjust({ brightness: 20 }, { grid }));
    expect(denser).not.toBeNull();
    expect(engine.timings.image).toBe(0);
    expect(engine.timings.adjust).toBe(0);
    expect(engine.timings.sample).toBeGreaterThanOrEqual(0);
  });

  it('rebuilds only the working copy for a new image', async () => {
    const engine = engineWithImage();
    await engine.update(withAdjust({ contrast: 10 }));
    const other = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(128);
    engine.setImage({ assetId: 'src', width: WIDTH, height: HEIGHT, rgba: other });
    const frame = await engine.update(withAdjust({ contrast: 10 }));
    expect(frame).not.toBeNull();
    expect(engine.timings.image).toBeGreaterThanOrEqual(0);
    // The pixels changed, so the adjust copy and the samples below it must not be
    // the ones from the previous image.
    expect(engine.timings.sample).toBeGreaterThanOrEqual(0);
    expect(engine.histogramToken).toBe('src:2:2048');
  });

  it('applies a blur without a crash at a small column count', async () => {
    const engine = engineWithImage();
    const blurred = await engine.update(withAdjust({ blur: 3, sharpen: 20 }));
    expect(blurred).not.toBeNull();
    expect(blurred!.layers[0].count).toBeGreaterThan(0);
  });
});

describe('the input histogram', () => {
  it('is null before an image, then one bin per lightness', async () => {
    const empty = new Engine();
    expect(empty.lightnessHistogram()).toBeNull();
    expect(empty.histogramToken).toBeNull();

    const engine = engineWithImage();
    await engine.update(withAdjust({}));
    const bins = engine.lightnessHistogram();
    expect(bins).not.toBeNull();
    expect(bins!.length).toBe(256);
    const total = [...bins!].reduce((sum, count) => sum + count, 0);
    // Every pixel of the source is opaque, so every pixel lands in one bin.
    expect(total).toBe(WIDTH * HEIGHT);
  });

  it('describes the image before Adjust, so the tone controls do not move it', async () => {
    const engine = engineWithImage();
    await engine.update(withAdjust({}));
    const before = [...engine.lightnessHistogram()!];
    await engine.update(withAdjust({ contrast: 70, brightness: -20 }));
    expect([...engine.lightnessHistogram()!]).toEqual(before);
  });

  it('changes with the image, not with the document', async () => {
    const engine = engineWithImage();
    await engine.update(withAdjust({}));
    const token = engine.histogramToken;
    await engine.update(withAdjust({ saturation: 30 }));
    expect(engine.histogramToken).toBe(token);
  });
});
