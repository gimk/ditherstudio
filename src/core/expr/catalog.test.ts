import { describe, expect, it } from 'vitest';

import type { ChannelId } from '../document/types';
import type { Chain, CombineMode, StepKind } from './chainTypes';
import { isCustomLink } from './chainTypes';
import { fromChain, toChain } from './chain';
import {
  COMBINE_MODES,
  SOURCE_CATALOG,
  STEP_CATALOG,
  combineModeInfo,
  sourceInfo,
  stepInfo,
} from './catalog';
import { DITHER_PARAM_SPECS } from '../dither/ditherAlgorithms';

/** The channels this build computes (channels/compute.ts). */
const IMPLEMENTED: ChannelId[] = [
  'color',
  'red',
  'green',
  'blue',
  'cyan',
  'magenta',
  'yellow',
  'black',
  'alpha',
  'brightness',
  'darkness',
  'hue',
  'saturation',
  'chroma',
  'x',
  'y',
  'row',
  'col',
  'index',
  'distanceToCenter',
  'angleToCenter',
  'random',
  'coverage',
];

const ALL_KINDS: StepKind[] = [
  'invert',
  'remap',
  'curve',
  'contrast',
  'gamma',
  'steps',
  'dither',
  'smooth',
  'clamp',
  'combine',
];

const ALL_MODES: CombineMode[] = ['multiply', 'average', 'max', 'min', 'add', 'subtract', 'blend'];

describe('STEP_CATALOG', () => {
  it('has exactly one entry per step kind', () => {
    expect(STEP_CATALOG.map((info) => info.kind).sort()).toEqual([...ALL_KINDS].sort());
  });

  it('names and describes every step in plain, single-line language', () => {
    for (const info of STEP_CATALOG) {
      expect(info.name.length).toBeGreaterThan(1);
      expect(info.name).not.toMatch(/[a-z][A-Z]/);
      expect(info.description).not.toMatch(/\n/);
      expect(info.description.length).toBeGreaterThan(10);
      expect(info.icon).toMatch(/^[A-Z][A-Za-z0-9]*$/);
      expect(['Tone', 'Quantize', 'Combine', 'Space', 'Range']).toContain(info.category);
    }
  });

  it('describes each numeric field with sane bounds', () => {
    for (const info of STEP_CATALOG) {
      const keys = info.params.map((param) => param.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const param of info.params) {
        expect(param.label.length).toBeGreaterThan(1);
        expect(param.max).toBeGreaterThan(param.min);
        expect(param.step).toBeGreaterThan(0);
        expect(typeof param.knobbable).toBe('boolean');
      }
    }
  });

  it('offers the dither levels plus every numeric dither parameter', () => {
    const keys = stepInfo('dither').params.map((param) => param.key);
    expect(keys).toContain('levels');
    for (const key of ['intensity', 'scale', 'angle', 'frequency', 'seed']) {
      expect(keys).toContain(key);
      expect(DITHER_PARAM_SPECS[key as keyof typeof DITHER_PARAM_SPECS]).toBeDefined();
    }
    // The bounds come from the dither registry, not from a copy.
    const intensity = stepInfo('dither').params.find((param) => param.key === 'intensity');
    expect(intensity?.max).toBe(DITHER_PARAM_SPECS.intensity.max);
    expect(intensity?.step).toBe(DITHER_PARAM_SPECS.intensity.step);
  });

  it('makes a fresh, chain-shaped step for every kind', () => {
    for (const info of STEP_CATALOG) {
      const made = info.make();
      expect(made.kind).toBe(info.kind);
      expect(made.uid.length).toBeGreaterThan(0);

      const chain: Chain = {
        source: { kind: 'channel', id: 'brightness' },
        steps: [made],
        output: { kind: 'direct' },
      };
      const view = toChain(fromChain(chain));
      if (isCustomLink(view)) throw new Error(`${info.kind} does not read back as a chain`);
      expect(view.steps.map((entry) => entry.kind)).toEqual([info.kind]);
    }
  });

  it('gives every numeric field a value in the step it makes', () => {
    for (const info of STEP_CATALOG) {
      const made = info.make() as unknown as Record<string, unknown>;
      for (const param of info.params) {
        if (info.kind === 'dither' && param.key !== 'levels') continue;
        if (info.kind === 'combine') continue; // the amount is the blend dial only
        expect(made[param.key]).toBeDefined();
      }
    }
  });

  it('gives a new combination the multiply mode and a brightness second input', () => {
    const made = stepInfo('combine').make();
    if (made.kind !== 'combine') throw new Error('unreachable');
    expect(made.mode).toBe('multiply');
    expect(made.other.source).toEqual({ kind: 'channel', id: 'brightness' });
    expect(made.other.steps).toEqual([]);
    expect(made.other.output).toEqual({ kind: 'direct' });
  });

  it('makes a new uid each time', () => {
    expect(stepInfo('invert').make().uid).not.toBe(stepInfo('invert').make().uid);
  });
});

describe('SOURCE_CATALOG', () => {
  it('offers exactly the channels this build computes', () => {
    const offered = SOURCE_CATALOG.map((entry) => entry.source)
      .filter((source) => source.kind === 'channel')
      .map((source) => (source.kind === 'channel' ? source.id : ''))
      .sort();
    expect(offered).toEqual([...IMPLEMENTED].sort());
  });

  it('names and describes every source in plain language', () => {
    for (const entry of SOURCE_CATALOG) {
      expect(entry.name).not.toMatch(/[a-z][A-Z]/);
      expect(entry.name).not.toContain('_');
      expect(entry.description).not.toMatch(/\n/);
      expect(entry.description.length).toBeGreaterThan(10);
      expect(['Light', 'Color', 'Structure', 'Position', 'Random']).toContain(entry.group);
    }
  });

  it('is found by channel id', () => {
    expect(sourceInfo('brightness')?.name).toBe('Brightness');
    expect(sourceInfo('darkness')?.group).toBe('Light');
    expect(sourceInfo('distanceToCenter')?.name).toBe('Distance to center');
    expect(sourceInfo('angleToCenter')?.name).toBe('Angle to center');
    expect(sourceInfo('coverage')?.description).toContain('cell');
  });
});

describe('COMBINE_MODES', () => {
  it('lists every mode once, with plain names', () => {
    expect(COMBINE_MODES.map((entry) => entry.mode).sort()).toEqual([...ALL_MODES].sort());
    for (const entry of COMBINE_MODES) {
      expect(entry.name.length).toBeGreaterThan(1);
      expect(entry.description).not.toMatch(/\n/);
    }
  });

  it('uses the words of §6 for the modes that have them', () => {
    expect(combineModeInfo('max').name).toBe('Stronger of');
    expect(combineModeInfo('min').name).toBe('Weaker of');
    expect(combineModeInfo('blend').name).toBe('Blend');
    expect(combineModeInfo('multiply').name).toBe('Multiply');
  });
});
