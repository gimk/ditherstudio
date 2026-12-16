import { describe, expect, it } from 'vitest';

import { createDefaultProject } from '../../../core/document/defaults';
import { defaultChainFor } from '../../../core/expr/chain';
import type { Chain } from '../../../core/expr/chainTypes';
import {
  chainSummary,
  changeSource,
  deleteKnob,
  errorForCard,
  makeKnob,
  planInspection,
  summaryText,
  uniqueKnobName,
  type NameLookup,
} from './linkModel';

const EMPTY_NAMES: NameLookup = { derived: [], knobs: [] };

describe('linkModel summary', () => {
  it('formats a chain left to right in plain words', () => {
    const chain: Chain = {
      source: { kind: 'channel', id: 'darkness' },
      steps: [
        { uid: '1', kind: 'invert' },
        {
          uid: '2',
          kind: 'dither',
          algorithm: 'atkinson',
          levels: 4,
          params: { serpentine: true },
        },
      ],
      output: { kind: 'range', lo: 0, hi: 1.2 },
    };
    const segments = chainSummary(chain, EMPTY_NAMES, '×');
    expect(summaryText(segments)).toBe('Darkness → Invert → Dither 4 → 0 … 1.2×');
  });

  it('marks disabled steps and shows knob names', () => {
    const names: NameLookup = {
      derived: [],
      knobs: [{ id: 'k1', name: 'Levels', value: 6, min: 2, max: 16 }],
    };
    const chain: Chain = {
      source: { kind: 'channel', id: 'brightness' },
      steps: [
        { uid: '1', kind: 'invert', disabled: true },
        {
          uid: '2',
          kind: 'combine',
          mode: 'multiply',
          other: {
            source: { kind: 'channel', id: 'saturation' },
            steps: [],
            output: { kind: 'direct' },
          },
        },
        { uid: '3', kind: 'steps', n: { op: 'knob', id: 'k1' } },
      ],
      output: { kind: 'range', lo: 0, hi: 1 },
    };
    const segments = chainSummary(chain, names);
    expect(segments[1].disabled).toBe(true);
    expect(summaryText(segments)).toBe(
      'Brightness → Invert → × Saturation → Steps Levels → 0 … 1',
    );
  });
});

describe('linkModel knobs', () => {
  it('creates unique knob names', () => {
    const existing = [
      { id: 'k1', name: 'Levels', value: 4, min: 2, max: 16 },
      { id: 'k2', name: 'Levels 2', value: 8, min: 2, max: 16 },
    ];
    expect(uniqueKnobName(existing, 'Levels')).toBe('Levels 3');
    expect(uniqueKnobName(existing, 'Gain')).toBe('Gain');
  });

  it('makeKnob expands range if current value is outside', () => {
    const knob = makeKnob([], 'Size', 4, { min: 0, max: 3 });
    expect(knob.name).toBe('Size');
    expect(knob.value).toBe(4);
    expect(knob.min).toBe(0);
    expect(knob.max).toBe(4);
  });

  it('deleteKnob substitutes the current value back into links and channels', () => {
    const base = createDefaultProject();
    const project = {
      ...base,
      knobs: [{ id: 'k1', name: 'Levels', value: 5, min: 2, max: 16 }],
      channels: [
        {
          id: 'c1',
          name: 'poster',
          expr: {
            op: 'call' as const,
            fn: 'steps' as const,
            args: [{ op: 'channel' as const, id: 'brightness' as const }],
            params: { n: { op: 'knob', id: 'k1' } },
          },
        },
      ],
      layers: base.layers.map((layer, idx) =>
        idx === 0
          ? {
              ...layer,
              props: {
                ...layer.props,
                size: {
                  kind: 'link' as const,
                  expr: {
                    op: 'call' as const,
                    fn: 'map' as const,
                    args: [
                      { op: 'channel' as const, id: 'darkness' as const },
                      { op: 'num' as const, value: 0 },
                      { op: 'num' as const, value: 1 },
                      { op: 'num' as const, value: 0 },
                      { op: 'knob' as const, id: 'k1' },
                    ],
                  },
                },
              },
            }
          : layer,
      ),
    };

    const next = deleteKnob(project, 'k1');
    expect(next.knobs).toHaveLength(0);
    expect(next.channels[0].expr).toEqual({
      op: 'call',
      fn: 'steps',
      args: [{ op: 'channel', id: 'brightness' }],
      params: { n: 5 },
    });
    const sizeLink = next.layers[0].props.size;
    expect(sizeLink?.kind).toBe('link');
    if (sizeLink?.kind === 'link' && sizeLink.expr.op === 'call') {
      expect(sizeLink.expr.args[4]).toEqual({ op: 'num', value: 5 });
    }
  });
});

describe('linkModel sources & inspection', () => {
  it('switches color output between direct and gradient when source changes', () => {
    const colorChain = defaultChainFor('color', { kind: 'channel', id: 'color' });
    expect(colorChain.output.kind).toBe('direct');
    const toNumber = changeSource('color', colorChain, { kind: 'channel', id: 'brightness' });
    expect(toNumber.output.kind).toBe('gradient');
    const backToColor = changeSource('color', toNumber, { kind: 'channel', id: 'color' });
    expect(backToColor.output.kind).toBe('direct');
  });

  it('keeps a palette output when the number source changes', () => {
    const palette: Chain = {
      source: { kind: 'channel', id: 'brightness' },
      steps: [],
      output: {
        kind: 'palette',
        colors: [
          { r: 0, g: 0, b: 0, a: 1 },
          { r: 1, g: 1, b: 1, a: 1 },
        ],
      },
    };
    const moved = changeSource('color', palette, { kind: 'channel', id: 'darkness' });
    expect(moved.output).toEqual(palette.output);
    const summary = chainSummary(palette, EMPTY_NAMES);
    expect(summary[summary.length - 1].text).toBe('palette 2');
  });

  it('plans inspection keys for top chain and combine sub-chain and deduplicates errors', () => {
    const chain: Chain = {
      source: { kind: 'channel', id: 'darkness' },
      steps: [
        {
          uid: 'comb1',
          kind: 'combine',
          mode: 'multiply',
          other: {
            source: { kind: 'channel', id: 'saturation' },
            steps: [{ uid: 'sub1', kind: 'invert' }],
            output: { kind: 'direct' },
          },
        },
      ],
      output: { kind: 'range', lo: 0, hi: 1.4 },
    };
    const plan = planInspection(chain);
    expect(plan.keys).toEqual(['src', 'comb1', 'out', 'comb1:src', 'sub1']);
    expect(plan.exprs).toHaveLength(5);

    const errs = [null, 'Missing channel', 'Missing channel', null, null];
    expect(errorForCard(errs, 1)).toBe('Missing channel');
    expect(errorForCard(errs, 2)).toBeNull();
  });
});
