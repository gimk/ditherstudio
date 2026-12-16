import { describe, expect, it } from 'vitest';

import type { ChannelId, Color, Expr, PropertyId } from '../document/types';
import { ALL_CHANNEL_IDS, ALL_PROPERTY_IDS } from '../document/types';
import { normalizeExpr } from '../document/normalize';
import type { Chain, ChainView, CombineMode, Step } from './chainTypes';
import { isCustomLink } from './chainTypes';
import {
  chainPrefixes,
  chainSteps,
  defaultChainFor,
  findStep,
  fromChain,
  insertStep,
  moveStep,
  newUid,
  removeStep,
  stepAt,
  toChain,
  toggleStep,
  updateStep,
} from './chain';
import { makeLink, setInvert, setQuantize } from './links';

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** A step with a fresh uid, so tests read like the catalog rather than like uids. */
function step<T extends Omit<Step, 'uid'>>(value: T): Step {
  return { uid: newUid(), ...value } as Step;
}

/** What the UI compares: the shape, with uids replaced by a marker. */
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>)) {
      if (key === 'uid') out[key] = 'uid';
      else out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function asChain(view: ChainView): Chain {
  if (isCustomLink(view)) throw new Error(`expected a chain, got a custom formula`);
  return view;
}

/** `toChain(fromChain(chain))` must give the chain back. */
function expectRoundTrip(chain: Chain): void {
  expect(plain(toChain(fromChain(chain)))).toEqual(plain(chain));
}

const BLACK: Color = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: Color = { r: 1, g: 1, b: 1, a: 1 };

const IMPLEMENTED_CHANNELS: ChannelId[] = [
  'color',
  'red',
  'green',
  'blue',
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

/* -------------------------------------------------------------------------- */
/* Step kinds                                                                 */
/* -------------------------------------------------------------------------- */

describe('toChain / fromChain — every step kind', () => {
  it('round-trips each step kind on its own', () => {
    const chains: Chain[] = [
      {
        source: { kind: 'channel', id: 'brightness' },
        steps: [step({ kind: 'invert' })],
        output: { kind: 'direct' },
      },
      {
        source: { kind: 'channel', id: 'darkness' },
        steps: [step({ kind: 'remap', inLo: 0.2, inHi: 0.8, outLo: 0, outHi: 1.5 })],
        output: { kind: 'direct' },
      },
      {
        source: { kind: 'channel', id: 'brightness' },
        steps: [
          step({
            kind: 'curve',
            points: [
              [0, 0],
              [0.5, 0.7],
              [1, 1],
            ],
          }),
        ],
        output: { kind: 'direct' },
      },
      {
        source: { kind: 'channel', id: 'brightness' },
        steps: [step({ kind: 'contrast', amount: 0.35 })],
        output: { kind: 'direct' },
      },
      {
        source: { kind: 'channel', id: 'brightness' },
        steps: [step({ kind: 'gamma', g: 2.2 })],
        output: { kind: 'direct' },
      },
      {
        source: { kind: 'channel', id: 'brightness' },
        steps: [step({ kind: 'steps', n: 4 })],
        output: { kind: 'direct' },
      },
      {
        source: { kind: 'channel', id: 'brightness' },
        steps: [
          step({
            kind: 'dither',
            algorithm: 'atkinson',
            levels: 4,
            params: { intensity: 1.2, serpentine: false },
          }),
        ],
        output: { kind: 'direct' },
      },
      {
        source: { kind: 'channel', id: 'brightness' },
        steps: [step({ kind: 'smooth', radius: 2 })],
        output: { kind: 'direct' },
      },
      {
        source: { kind: 'channel', id: 'brightness' },
        steps: [step({ kind: 'clamp', lo: 0.1, hi: 0.9 })],
        output: { kind: 'direct' },
      },
    ];

    for (const chain of chains) expectRoundTrip(chain);
  });

  it('round-trips every combine mode, with a sub-chain on the right', () => {
    const modes: CombineMode[] = ['multiply', 'add', 'subtract', 'average', 'max', 'min', 'blend'];
    for (const mode of modes) {
      const other: Chain = {
        source: { kind: 'channel', id: 'saturation' },
        steps: [step({ kind: 'invert' })],
        output: { kind: 'direct' },
      };
      const chain: Chain = {
        source: { kind: 'channel', id: 'brightness' },
        steps: [
          step(mode === 'blend' ? { kind: 'combine', mode, amount: 0.3, other } : { kind: 'combine', mode, other }),
        ],
        output: { kind: 'range', lo: 0, hi: 1 },
      };
      expectRoundTrip(chain);
    }
  });

  it('round-trips disabled steps, and keeps them on the right node', () => {
    const chain: Chain = {
      source: { kind: 'channel', id: 'brightness' },
      steps: [
        step({ kind: 'invert', disabled: true }),
        step({
          kind: 'combine',
          mode: 'multiply',
          disabled: true,
          other: { source: { kind: 'number', value: 0.5 }, steps: [], output: { kind: 'direct' } },
        }),
      ],
      output: { kind: 'range', lo: 0, hi: 1 },
    };
    expectRoundTrip(chain);

    const expr = fromChain(chain);
    expect(expr).toEqual({
      op: 'call',
      fn: 'map',
      args: [
        {
          op: 'binary',
          operator: '*',
          disabled: true,
          a: { op: 'call', fn: 'invert', args: [{ op: 'channel', id: 'brightness' }], disabled: true },
          b: { op: 'num', value: 0.5 },
        },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
      ],
    });
  });

  it('writes the exact contract shapes', () => {
    const chain: Chain = {
      source: { kind: 'derived', id: 'ink' },
      steps: [
        step({ kind: 'contrast', amount: 0.5 }),
        step({ kind: 'steps', n: 4 }),
      ],
      output: { kind: 'gradient', stops: [{ pos: 0, color: BLACK }, { pos: 1, color: WHITE }] },
    };
    expect(fromChain(chain)).toEqual({
      op: 'call',
      fn: 'gradient',
      args: [
        {
          op: 'call',
          fn: 'steps',
          args: [
            {
              op: 'call',
              fn: 'contrast',
              args: [{ op: 'derived', id: 'ink' }],
              params: { amount: 0.5 },
            },
          ],
          params: { n: 4 },
        },
      ],
      params: { stops: [{ pos: 0, color: BLACK }, { pos: 1, color: WHITE }] },
    });
  });

  it('puts knobs in arguments and in params where the contract says', () => {
    const gain = { op: 'knob', id: 'gain' } as const;
    const chain: Chain = {
      source: { kind: 'knob', id: 'gain' },
      steps: [
        step({ kind: 'remap', inLo: 0, inHi: 1, outLo: gain, outHi: 2 }),
        step({ kind: 'steps', n: gain }),
        step({ kind: 'clamp', lo: 0, hi: gain }),
      ],
      output: { kind: 'range', lo: 0, hi: gain },
    };
    expectRoundTrip(chain);

    expect(fromChain(chain)).toEqual({
      op: 'call',
      fn: 'map',
      args: [
        {
          op: 'call',
          fn: 'clamp',
          args: [
            {
              op: 'call',
              fn: 'steps',
              args: [
                {
                  op: 'call',
                  fn: 'map',
                  args: [
                    { op: 'knob', id: 'gain' },
                    { op: 'num', value: 0 },
                    { op: 'num', value: 1 },
                    { op: 'knob', id: 'gain' },
                    { op: 'num', value: 2 },
                  ],
                },
              ],
              params: { n: { op: 'knob', id: 'gain' } },
            },
            { op: 'num', value: 0 },
            { op: 'knob', id: 'gain' },
          ],
        },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
        { op: 'num', value: 0 },
        { op: 'knob', id: 'gain' },
      ],
    });
  });

  it('reads a number source and a knob source as sources, not as steps', () => {
    expect(toChain({ op: 'num', value: 0.5 })).toEqual({
      source: { kind: 'number', value: 0.5 },
      steps: [],
      output: { kind: 'direct' },
    });
    expect(toChain({ op: 'knob', id: 'gain' })).toEqual({
      source: { kind: 'knob', id: 'gain' },
      steps: [],
      output: { kind: 'direct' },
    });
  });
});

/* -------------------------------------------------------------------------- */
/* Level 1 links (links.ts) read as chains                                    */
/* -------------------------------------------------------------------------- */

describe('Level 1 links read as chains and convert back byte-identically', () => {
  const sources: { label: string; source: ChannelId | { derived: string } }[] = [
    ...IMPLEMENTED_CHANNELS.map((channel) => ({ label: channel, source: channel })),
    { label: 'derived', source: { derived: 'ink' } },
  ];

  const quantizes = [
    { label: 'none', apply: (expr: Expr) => expr },
    { label: 'steps', apply: (expr: Expr) => setQuantize(expr, { kind: 'steps', n: 4 }) },
    {
      label: 'dither',
      apply: (expr: Expr) =>
        setQuantize(expr, {
          kind: 'dither',
          algorithm: 'atkinson',
          levels: 4,
          params: { serpentine: false, intensity: 1.25 },
        }),
    },
  ];

  it('converts every property × source × quantize × invert link back exactly', () => {
    const properties: PropertyId[] = [...ALL_PROPERTY_IDS];
    for (const prop of properties) {
      for (const { source } of sources) {
        for (const quantize of quantizes) {
          for (const invert of [false, true]) {
            const expr = setInvert(quantize.apply(makeLink(prop, source)), invert);
            const view = toChain(expr);
            if (isCustomLink(view)) throw new Error(`custom: ${prop} ${JSON.stringify(expr)}`);
            expect(fromChain(view)).toEqual(expr);
          }
        }
      }
    }
  });

  it('reads the pieces of a number link as a chain of cards', () => {
    const expr = setInvert(setQuantize(makeLink('size', 'darkness'), { kind: 'steps', n: 5 }), true);
    const chain = asChain(toChain(expr));
    expect(chain.source).toEqual({ kind: 'channel', id: 'darkness' });
    expect(chain.steps.map((entry) => entry.kind)).toEqual(['invert', 'steps']);
    expect(chain.output).toEqual({ kind: 'range', lo: 0, hi: 1.2 });
  });

  it('round-trips a palette output exactly, with steps in front of it', () => {
    const colors: Color[] = [
      { r: 1, g: 0, b: 0, a: 1 },
      { r: 0, g: 1, b: 0, a: 1 },
      BLACK,
      WHITE,
    ];
    const chain: Chain = {
      source: { kind: 'channel', id: 'brightness' },
      steps: [step({ kind: 'steps', n: 4 })],
      output: { kind: 'palette', colors },
    };
    const expr = fromChain(chain);
    expect(expr).toMatchObject({
      op: 'call',
      fn: 'palette',
      params: { colors },
    });
    const back = asChain(toChain(expr));
    expect(back.output).toEqual({ kind: 'palette', colors });
    expect(fromChain(back)).toEqual(expr);
  });

  it('reads a palette with fewer than two colours as a custom formula', () => {
    const expr: Expr = {
      op: 'call',
      fn: 'palette',
      args: [{ op: 'channel', id: 'brightness' }],
      params: { colors: [WHITE] },
    };
    expect(isCustomLink(toChain(expr))).toBe(true);
  });

  it('reads a gradient link as a gradient output, and a colour link as direct', () => {
    const gradient = asChain(toChain(makeLink('color', 'brightness')));
    expect(gradient.output).toEqual({ kind: 'gradient', stops: [{ pos: 0, color: BLACK }, { pos: 1, color: WHITE }] });

    const direct = asChain(toChain(makeLink('color', 'color')));
    expect(direct).toEqual({
      source: { kind: 'channel', id: 'color' },
      steps: [],
      output: { kind: 'direct' },
    });
  });

  it('reads a derived channel body as a chain with no output mapping', () => {
    const body = toChain({ op: 'call', fn: 'invert', args: [{ op: 'channel', id: 'brightness' }] });
    expect(body).toEqual({
      source: { kind: 'channel', id: 'brightness' },
      steps: [{ uid: expect.any(String), kind: 'invert' }],
      output: { kind: 'direct' },
    });
  });

  it('reads a disabled map as a remap step, never as an output range', () => {
    const expr: Expr = {
      op: 'call',
      fn: 'map',
      disabled: true,
      args: [
        { op: 'channel', id: 'brightness' },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
        { op: 'num', value: 0 },
        { op: 'num', value: 2 },
      ],
    };
    const chain = asChain(toChain(expr));
    expect(chain.steps.map((entry) => entry.kind)).toEqual(['remap']);
    expect(chain.output).toEqual({ kind: 'direct' });
    expect(fromChain(chain)).toEqual(expr);
  });

  it('stabilizes after one pass when a last remap has a 0–1 input range', () => {
    // A neutral remap writes exactly the expression an output range writes, so it
    // reads back as the range it is equal to: the same expression, one card fewer.
    const chain: Chain = {
      source: { kind: 'channel', id: 'brightness' },
      steps: [step({ kind: 'remap', inLo: 0, inHi: 1, outLo: 0, outHi: 2 })],
      output: { kind: 'direct' },
    };
    const expr = fromChain(chain);
    const once = asChain(toChain(expr));
    expect(once).toEqual({
      source: { kind: 'channel', id: 'brightness' },
      steps: [],
      output: { kind: 'range', lo: 0, hi: 2 },
    });
    expect(fromChain(once)).toEqual(expr);
    expect(plain(toChain(fromChain(once)))).toEqual(plain(once));
  });

  it('reads a mid-chain map with another input range as a remap step', () => {
    const expr: Expr = {
      op: 'call',
      fn: 'map',
      args: [
        { op: 'call', fn: 'map', args: [{ op: 'channel', id: 'brightness' }, { op: 'num', value: 0.2 }, { op: 'num', value: 0.8 }, { op: 'num', value: 0 }, { op: 'num', value: 2 }] },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
      ],
    };
    const chain = asChain(toChain(expr));
    expect(chain.steps.map((entry) => entry.kind)).toEqual(['remap']);
    expect(chain.steps[0]).toMatchObject({ inLo: 0.2, inHi: 0.8, outLo: 0, outHi: 2 });
    expect(chain.output).toEqual({ kind: 'range', lo: 0, hi: 1 });
    expect(fromChain(chain)).toEqual(expr);
  });
});

/* -------------------------------------------------------------------------- */
/* Custom fallback                                                            */
/* -------------------------------------------------------------------------- */

describe('custom fallback', () => {
  const custom: Expr[] = [
    { op: 'if', cond: { op: 'binary', operator: '>', a: { op: 'channel', id: 'brightness' }, b: { op: 'num', value: 0.5 } }, then: { op: 'num', value: 1 }, else: { op: 'num', value: 0 } },
    {
      op: 'call',
      fn: 'pow',
      args: [{ op: 'channel', id: 'brightness' }, { op: 'channel', id: 'saturation' }],
    },
    { op: 'binary', operator: '>', a: { op: 'channel', id: 'brightness' }, b: { op: 'num', value: 0.5 } },
    { op: 'binary', operator: '/', a: { op: 'channel', id: 'brightness' }, b: { op: 'num', value: 2 } },
    { op: 'call', fn: 'steps', args: [{ op: 'call', fn: 'map', args: [{ op: 'channel', id: 'x' }, { op: 'num', value: 0 }, { op: 'num', value: 1 }, { op: 'num', value: 0 }, { op: 'num', value: 1 }] }] },
    { op: 'call', fn: 'mix', args: [{ op: 'if', cond: { op: 'num', value: 1 }, then: { op: 'num', value: 1 }, else: { op: 'num', value: 0 } }, { op: 'num', value: 0 }, { op: 'num', value: 0.5 }] },
  ];

  it('shows an expression with no chain shape as one custom formula', () => {
    for (const expr of custom) {
      expect(toChain(expr)).toEqual({ custom: expr });
    }
  });

  it('keeps the custom expression unchanged, so nothing is lost', () => {
    const expr = custom[0]!;
    const view = toChain(expr);
    if (!isCustomLink(view)) throw new Error('expected a custom link');
    expect(view.custom).toBe(expr);
  });
});

/* -------------------------------------------------------------------------- */
/* Prefixes                                                                   */
/* -------------------------------------------------------------------------- */

describe('chainPrefixes', () => {
  it('has one entry per stage plus the output', () => {
    const chain: Chain = {
      source: { kind: 'channel', id: 'brightness' },
      steps: [step({ kind: 'invert' }), step({ kind: 'steps', n: 4 })],
      output: { kind: 'range', lo: 0, hi: 2 },
    };
    const prefixes = chainPrefixes(chain);
    expect(prefixes).toHaveLength(chain.steps.length + 2);
    expect(prefixes[0]).toEqual({ op: 'channel', id: 'brightness' });
    expect(prefixes[1]).toEqual({
      op: 'call',
      fn: 'invert',
      args: [{ op: 'channel', id: 'brightness' }],
    });
    expect(prefixes[2]).toEqual({
      op: 'call',
      fn: 'steps',
      args: [{ op: 'call', fn: 'invert', args: [{ op: 'channel', id: 'brightness' }] }],
      params: { n: 4 },
    });
    expect(prefixes[3]).toEqual(fromChain(chain));
  });

  it('repeats the last entry for a direct output and for a chain without steps', () => {
    const noSteps: Chain = {
      source: { kind: 'channel', id: 'hue' },
      steps: [],
      output: { kind: 'range', lo: 0, hi: 360 },
    };
    expect(chainPrefixes(noSteps)).toHaveLength(2);
    expect(chainPrefixes(noSteps)[0]).toEqual({ op: 'channel', id: 'hue' });
    expect(chainPrefixes(noSteps)[1]).toEqual(fromChain(noSteps));

    const direct: Chain = {
      source: { kind: 'channel', id: 'color' },
      steps: [step({ kind: 'invert' })],
      output: { kind: 'direct' },
    };
    const prefixes = chainPrefixes(direct);
    expect(prefixes).toHaveLength(3);
    expect(prefixes[2]).toEqual(prefixes[1]);
  });
});

/* -------------------------------------------------------------------------- */
/* Defaults                                                                   */
/* -------------------------------------------------------------------------- */

describe('defaultChainFor', () => {
  it('matches what makeLink writes for every implemented source', () => {
    for (const prop of ALL_PROPERTY_IDS) {
      for (const channel of IMPLEMENTED_CHANNELS) {
        const chain = defaultChainFor(prop, { kind: 'channel', id: channel });
        expect(fromChain(chain)).toEqual(makeLink(prop, channel));
      }
      const derived = defaultChainFor(prop, { kind: 'derived', id: 'ink' });
      expect(fromChain(derived)).toEqual(makeLink(prop, { derived: 'ink' }));
    }
  });

  it('gives a derived channel body no output mapping', () => {
    expect(defaultChainFor('derived', { kind: 'channel', id: 'brightness' })).toEqual({
      source: { kind: 'channel', id: 'brightness' },
      steps: [],
      output: { kind: 'direct' },
    });
  });

  it('keeps the property ranges of §6', () => {
    expect(defaultChainFor('size', { kind: 'channel', id: 'darkness' }).output).toEqual({ kind: 'range', lo: 0, hi: 1.2 });
    expect(defaultChainFor('rotation', { kind: 'channel', id: 'x' }).output).toEqual({ kind: 'range', lo: 0, hi: 360 });
    expect(defaultChainFor('opacity', { kind: 'channel', id: 'x' }).output).toEqual({ kind: 'range', lo: 0, hi: 1 });
  });

  it('reads back as the same chain', () => {
    for (const prop of ALL_PROPERTY_IDS) {
      expectRoundTrip(defaultChainFor(prop, { kind: 'channel', id: 'brightness' }));
    }
    expectRoundTrip(defaultChainFor('derived', { kind: 'channel', id: 'color' }));
  });
});

/* -------------------------------------------------------------------------- */
/* Immutable helpers                                                          */
/* -------------------------------------------------------------------------- */

describe('step helpers', () => {
  function sample(): Chain {
    const inner: Chain = {
      source: { kind: 'channel', id: 'saturation' },
      steps: [step({ kind: 'gamma', g: 2 })],
      output: { kind: 'direct' },
    };
    return {
      source: { kind: 'channel', id: 'brightness' },
      steps: [
        step({ kind: 'invert' }),
        step({ kind: 'combine', mode: 'multiply', other: inner }),
        step({ kind: 'steps', n: 4 }),
      ],
      output: { kind: 'range', lo: 0, hi: 1 },
    };
  }

  it('reaches a step inside a sub-chain by uid', () => {
    const chain = sample();
    const combine = chain.steps[1];
    if (!combine || combine.kind !== 'combine') throw new Error('unreachable');
    const nested = combine.other.steps[0];
    if (!nested) throw new Error('unreachable');

    expect(findStep(chain, nested.uid)).toEqual(nested);
    expect(stepAt(chain, nested.uid)).toEqual(nested);
    expect(chainSteps(chain).map((entry) => entry.uid)).toEqual([
      chain.steps[0]!.uid,
      combine.uid,
      nested.uid,
      chain.steps[2]!.uid,
    ]);
  });

  it('patches a step inside a sub-chain without touching the original', () => {
    const chain = sample();
    const combine = chain.steps[1];
    if (!combine || combine.kind !== 'combine') throw new Error('unreachable');
    const nested = combine.other.steps[0];
    if (!nested) throw new Error('unreachable');

    const next = updateStep(chain, nested.uid, { g: 3 });
    expect(findStep(next, nested.uid)).toMatchObject({ kind: 'gamma', g: 3 });
    expect(findStep(chain, nested.uid)).toMatchObject({ kind: 'gamma', g: 2 });
    expect(next.steps[0]).toBe(chain.steps[0]);
  });

  it('toggles a step inside a sub-chain', () => {
    const chain = sample();
    const combine = chain.steps[1];
    if (!combine || combine.kind !== 'combine') throw new Error('unreachable');
    const nested = combine.other.steps[0];
    if (!nested) throw new Error('unreachable');

    const off = toggleStep(chain, nested.uid);
    expect(findStep(off, nested.uid)).toMatchObject({ disabled: true });
    const on = toggleStep(off, nested.uid);
    expect(findStep(on, nested.uid)).not.toHaveProperty('disabled');
    expect(plain(on)).toEqual(plain(chain));
  });

  it('removes a step by uid anywhere and by position', () => {
    const chain = sample();
    const combine = chain.steps[1];
    if (!combine || combine.kind !== 'combine') throw new Error('unreachable');
    const nested = combine.other.steps[0];
    if (!nested) throw new Error('unreachable');

    const withoutNested = removeStep(chain, nested.uid);
    const patched = withoutNested.steps[1];
    if (!patched || patched.kind !== 'combine') throw new Error('unreachable');
    expect(patched.other.steps).toHaveLength(0);

    const withoutFirst = removeStep(chain, 0);
    expect(withoutFirst.steps).toHaveLength(2);
    expect(withoutFirst.steps[0]?.kind).toBe('combine');

    expect(removeStep(chain, 99)).toBe(chain);
    expect(removeStep(chain, 'nope')).toBe(chain);
  });

  it('inserts, moves and reorders steps', () => {
    const chain = sample();
    const inserted = insertStep(chain, 1, { uid: 'new', kind: 'invert' });
    expect(inserted.steps.map((entry) => entry.uid)).toEqual([
      chain.steps[0]!.uid,
      'new',
      chain.steps[1]!.uid,
      chain.steps[2]!.uid,
    ]);

    const front = insertStep(chain, -5, { uid: 'front', kind: 'invert' });
    expect(front.steps[0]?.uid).toBe('front');

    const moved = moveStep(chain, 0, 2);
    expect(moved.steps.map((entry) => entry.uid)).toEqual([
      chain.steps[1]!.uid,
      chain.steps[2]!.uid,
      chain.steps[0]!.uid,
    ]);

    const movedByUid = moveStep(chain, chain.steps[2]!.uid, 0);
    expect(movedByUid.steps[0]?.uid).toBe(chain.steps[2]!.uid);
    expect(moveStep(chain, 99, 0)).toBe(chain);
  });

  it('drops the flag instead of storing false, so an enabled step stays clean', () => {
    const chain = sample();
    const off = toggleStep(chain, chain.steps[0]!.uid);
    const back = updateStep(off, chain.steps[0]!.uid, { disabled: false });
    expect(back.steps[0]).not.toHaveProperty('disabled');
  });
});

/* -------------------------------------------------------------------------- */
/* The document change: a disabled binary stays disabled through normalize     */
/* -------------------------------------------------------------------------- */

describe('normalizeExpr', () => {
  it('keeps a disabled binary and a disabled call', () => {
    const expr: Expr = {
      op: 'binary',
      operator: '*',
      disabled: true,
      a: { op: 'channel', id: 'brightness' },
      b: { op: 'num', value: 0.5 },
    };
    expect(normalizeExpr(expr)).toEqual(expr);
  });

  it('keeps an enabled binary without the flag', () => {
    const expr = { op: 'binary', operator: '+', a: { op: 'num', value: 1 }, b: { op: 'num', value: 2 } };
    expect(normalizeExpr(expr)).toEqual(expr);
  });

  it('rejects a non-boolean flag', () => {
    expect(
      normalizeExpr({
        op: 'binary',
        operator: '+',
        disabled: 'yes',
        a: { op: 'num', value: 1 },
        b: { op: 'num', value: 2 },
      }),
    ).toEqual({ op: 'binary', operator: '+', a: { op: 'num', value: 1 }, b: { op: 'num', value: 2 } });
  });
});

/* -------------------------------------------------------------------------- */
/* Channel ids the picker shows are the ones the engine computes              */
/* -------------------------------------------------------------------------- */

describe('channel coverage', () => {
  it('reads every implemented channel as a source', () => {
    for (const channel of IMPLEMENTED_CHANNELS) {
      expect(toChain({ op: 'channel', id: channel })).toMatchObject({
        source: { kind: 'channel', id: channel },
        steps: [],
      });
    }
    // A guard: the list above must stay a subset of the declared ids.
    for (const channel of IMPLEMENTED_CHANNELS) expect(ALL_CHANNEL_IDS).toContain(channel);
  });
});
