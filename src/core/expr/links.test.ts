import { describe, expect, it } from 'vitest';

import type { ChannelId, Color, Expr, PropertyId } from '../document/types';
import {
  BLACK,
  WHITE,
  channelLabel,
  defaultRange,
  isDerivedLink,
  isDerivedSource,
  isDitherQuantize,
  isDirectColorLink,
  isGradientLink,
  isNumberLink,
  isStepsQuantize,
  linkSource,
  makeLink,
  readChain,
  readLink,
  readQuantize,
  setChannel,
  setGradient,
  setInvert,
  setQuantize,
  setRange,
  setSource,
  sourceLabel,
  writeChain,
  type LinkSource,
  type Quantize,
} from './links';

const NUMBER_PROPS: PropertyId[] = ['size', 'rotation', 'opacity'];
const NUMBER_CHANNELS: ChannelId[] = ['brightness', 'darkness', 'x', 'random'];

describe('makeLink / readLink round trip', () => {
  it('round-trips a number link for every number property and channel', () => {
    for (const prop of NUMBER_PROPS) {
      for (const channel of NUMBER_CHANNELS) {
        const expr = makeLink(prop, channel);
        const read = readLink(expr);
        expect(read).not.toBeNull();
        expect(isNumberLink(read!)).toBe(true);
        if (!read || !isNumberLink(read)) throw new Error('unreachable');
        const { lo, hi } = defaultRange(prop, channel);
        expect(read).toEqual({ channel, invert: false, outLo: lo, outHi: hi });
      }
    }
  });

  it('builds the persisted map shape from §6', () => {
    expect(makeLink('size', 'darkness')).toEqual({
      op: 'call',
      fn: 'map',
      args: [
        { op: 'channel', id: 'darkness' },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
        { op: 'num', value: 0 },
        { op: 'num', value: 1.2 },
      ],
    });
  });

  it('uses the property units for the default range', () => {
    const size = readLink(makeLink('size', 'darkness'))!;
    expect(isNumberLink(size) && [size.outLo, size.outHi]).toEqual([0, 1.2]);

    const sizeOther = readLink(makeLink('size', 'random'))!;
    expect(isNumberLink(sizeOther) && [sizeOther.outLo, sizeOther.outHi]).toEqual([0, 1]);

    const rotation = readLink(makeLink('rotation', 'brightness'))!;
    expect(isNumberLink(rotation) && [rotation.outLo, rotation.outHi]).toEqual([0, 360]);

    const opacity = readLink(makeLink('opacity', 'brightness'))!;
    expect(isNumberLink(opacity) && [opacity.outLo, opacity.outHi]).toEqual([0, 1]);
  });

  it('links colour from colour directly', () => {
    const expr = makeLink('color', 'color');
    expect(expr).toEqual({ op: 'channel', id: 'color' });
    const read = readLink(expr);
    expect(read).toEqual({ channel: 'color', direct: true });
    expect(isDirectColorLink(read!)).toBe(true);
  });

  it('links colour from a number channel through a black to white gradient', () => {
    const expr = makeLink('color', 'brightness');
    expect(expr.op).toBe('call');
    const read = readLink(expr);
    expect(read).not.toBeNull();
    expect(isGradientLink(read!)).toBe(true);
    if (!read || !isGradientLink(read)) throw new Error('unreachable');
    expect(read.channel).toBe('brightness');
    expect(read.invert).toBe(false);
    expect(read.gradient).toEqual([BLACK, WHITE]);
    expect(read.quantize).toBeUndefined();
  });
});

describe('the choice property (§4.6, §4.7)', () => {
  it('maps the source 0 → 1 onto the ordered set', () => {
    expect(makeLink('choice', 'brightness')).toEqual({
      op: 'call',
      fn: 'map',
      args: [
        { op: 'channel', id: 'brightness' },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
      ],
    });
    expect(readLink(makeLink('choice', 'brightness'))).toEqual({
      channel: 'brightness',
      invert: false,
      outLo: 0,
      outHi: 1,
    });
  });

  it('defaults choice to 0 → 1 for any source', () => {
    expect(defaultRange('choice', 'brightness')).toEqual({ lo: 0, hi: 1 });
    expect(defaultRange('choice', null)).toEqual({ lo: 0, hi: 1 });
  });
});

describe('derived sources (§4.5)', () => {
  it('builds and reads a link that reads a derived channel', () => {
    const expr = makeLink('choice', { derived: 'doubled' });
    expect(expr).toEqual({
      op: 'call',
      fn: 'map',
      args: [
        { op: 'derived', id: 'doubled' },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
      ],
    });
    const read = readLink(expr);
    expect(read).toEqual({ derived: 'doubled', invert: false, outLo: 0, outHi: 1 });
    expect(isNumberLink(read!)).toBe(true);
    expect(isDerivedLink(read!)).toBe(true);
    // The channel field stays absent, which is what makes the two discriminate.
    expect('channel' in read!).toBe(false);
    if (!read || !isNumberLink(read)) throw new Error('not a number link');
    expect(linkSource(read)).toEqual({ derived: 'doubled' });
  });

  it('keeps a derived channel through a gradient and an invert', () => {
    const expr = setInvert(makeLink('color', { derived: 'tone' }), true);
    expect(expr).toEqual({
      op: 'call',
      fn: 'gradient',
      args: [{ op: 'call', fn: 'invert', args: [{ op: 'derived', id: 'tone' }] }],
      params: {
        stops: [
          { pos: 0, color: BLACK },
          { pos: 1, color: WHITE },
        ],
      },
    });
    const read = readLink(expr);
    if (!read || !isGradientLink(read)) throw new Error('not a gradient');
    expect(read.derived).toBe('tone');
    expect(read.invert).toBe(true);
    expect(isDerivedLink(read)).toBe(true);
  });

  it('moves a link between a raw channel and a derived one', () => {
    const raw = setRange(makeLink('size', 'brightness'), 0.1, 1.4);
    const derived = setSource(raw, { derived: 'ink' });
    expect(readLink(derived)).toEqual({ derived: 'ink', invert: false, outLo: 0.1, outHi: 1.4 });

    const back = setSource(derived, { channel: 'darkness' });
    expect(readLink(back)).toEqual({ channel: 'darkness', invert: false, outLo: 0.1, outHi: 1.4 });
    expect(setChannel(derived, 'darkness')).toEqual(back);
  });

  it('drops the direct colour link when a derived channel drives colour', () => {
    const expr = setSource(makeLink('color', 'color'), { derived: 'tone' });
    const read = readLink(expr);
    if (!read || !isGradientLink(read)) throw new Error('not a gradient');
    expect(read.derived).toBe('tone');
    expect(read.gradient).toEqual([BLACK, WHITE]);
  });

  it('labels a source with its channel name or its derived channel name', () => {
    const channels = [{ id: 'c1', name: 'Ink mix', expr: { op: 'channel', id: 'brightness' } as Expr }];
    expect(sourceLabel({ channel: 'brightness' }, channels)).toBe('Brightness');
    expect(sourceLabel({ derived: 'c1' }, channels)).toBe('Ink mix');
    // A use of a channel that is no longer there still shows something.
    expect(sourceLabel({ derived: 'gone' }, channels)).toBe('gone');
  });
});

describe('quantize: steps and dither (§5.1)', () => {
  it('builds the persisted steps shape and reads it back', () => {
    const expr = setQuantize(makeLink('size', 'brightness'), { kind: 'steps', n: 4 });
    expect(expr).toEqual({
      op: 'call',
      fn: 'map',
      args: [
        { op: 'call', fn: 'steps', args: [{ op: 'channel', id: 'brightness' }], params: { n: 4 } },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
        { op: 'num', value: 0 },
        { op: 'num', value: 1.2 },
      ],
    });
    const read = readLink(expr);
    if (!read || !isNumberLink(read)) throw new Error('not a number link');
    expect(read.quantize).toEqual({ kind: 'steps', n: 4 });
    expect(isStepsQuantize(read.quantize!)).toBe(true);
  });

  it('builds the persisted dither shape and reads it back', () => {
    const expr = setQuantize(makeLink('choice', 'brightness'), {
      kind: 'dither',
      algorithm: 'atkinson',
      levels: 10,
      params: {},
    });
    expect(expr).toEqual({
      op: 'call',
      fn: 'map',
      args: [
        {
          op: 'call',
          fn: 'dither',
          args: [{ op: 'channel', id: 'brightness' }],
          params: { algorithm: 'atkinson', levels: 10 },
        },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
      ],
    });
    const read = readLink(expr);
    if (!read || !isNumberLink(read)) throw new Error('not a number link');
    expect(read.quantize).toEqual({
      kind: 'dither',
      algorithm: 'atkinson',
      levels: 10,
      params: {},
    });
    expect(isDitherQuantize(read.quantize!)).toBe(true);
  });

  it('keeps the dither params and spreads them beside algorithm and levels', () => {
    const expr = setQuantize(makeLink('size', 'darkness'), {
      kind: 'dither',
      algorithm: 'bayer-8x8',
      levels: 3,
      params: { intensity: 0.5, angle: 45 },
    });
    const quantize = readQuantize((expr as Extract<Expr, { op: 'call' }>).args[0]);
    expect(quantize).toEqual({
      kind: 'dither',
      algorithm: 'bayer-8x8',
      levels: 3,
      params: { intensity: 0.5, angle: 45 },
    });
    const call = (expr as Extract<Expr, { op: 'call' }>).args[0] as Extract<Expr, { op: 'call' }>;
    expect(call.params).toEqual({
      algorithm: 'bayer-8x8',
      levels: 3,
      intensity: 0.5,
      angle: 45,
    });
  });

  it('quantizes a gradient source and keeps the two colours', () => {
    const from: Color = { r: 1, g: 0, b: 0, a: 1 };
    const to: Color = { r: 0, g: 0, b: 1, a: 1 };
    const expr = setQuantize(setGradient(makeLink('color', 'brightness'), from, to), {
      kind: 'steps',
      n: 3,
    });
    const read = readLink(expr);
    if (!read || !isGradientLink(read)) throw new Error('not a gradient');
    expect(read.gradient).toEqual([from, to]);
    expect(read.quantize).toEqual({ kind: 'steps', n: 3 });
  });

  it('removes the stage again, and keeps invert and range', () => {
    const withStage = setQuantize(setRange(setInvert(makeLink('size', 'brightness'), true), 0, 2), {
      kind: 'steps',
      n: 6,
    });
    const without = setQuantize(withStage, undefined);
    expect(readLink(without)).toEqual({ channel: 'brightness', invert: true, outLo: 0, outHi: 2 });
    // The other stages survive a change of quantize too.
    const changed = setQuantize(withStage, { kind: 'steps', n: 8 });
    expect(readLink(changed)).toEqual({
      channel: 'brightness',
      invert: true,
      quantize: { kind: 'steps', n: 8 },
      outLo: 0,
      outHi: 2,
    });
  });

  it('keeps the stage across a source change', () => {
    const expr = setQuantize(makeLink('choice', 'brightness'), {
      kind: 'dither',
      algorithm: 'floyd-steinberg',
      levels: 8,
      params: {},
    });
    const read = readLink(setSource(expr, { derived: 'ink' }));
    expect(read).toEqual({
      derived: 'ink',
      invert: false,
      quantize: { kind: 'dither', algorithm: 'floyd-steinberg', levels: 8, params: {} },
      outLo: 0,
      outHi: 1,
    });
  });

  it('ignores setQuantize on a direct colour link', () => {
    const direct = makeLink('color', 'color');
    expect(setQuantize(direct, { kind: 'steps', n: 4 })).toEqual(direct);
  });

  it('rejects a malformed quantize stage', () => {
    expect(readQuantize({ op: 'call', fn: 'steps', args: [] })).toBeNull();
    expect(
      readQuantize({ op: 'call', fn: 'steps', args: [{ op: 'channel', id: 'x' }] }),
    ).toBeNull();
    expect(
      readQuantize({
        op: 'call',
        fn: 'dither',
        args: [{ op: 'channel', id: 'x' }],
        params: { algorithm: 'atkinson' },
      }),
    ).toBeNull();
    expect(readLink({ op: 'call', fn: 'smooth', args: [{ op: 'channel', id: 'x' }] })).toBeNull();
  });
});

describe('chains: a derived channel definition (§4.5)', () => {
  it('writes and reads Q(SRC) with no output range', () => {
    const expr = writeChain({
      source: { channel: 'brightness' },
      invert: false,
      quantize: { kind: 'dither', algorithm: 'atkinson', levels: 4, params: { serpentine: true } },
    });
    expect(expr).toEqual({
      op: 'call',
      fn: 'dither',
      args: [{ op: 'channel', id: 'brightness' }],
      params: { algorithm: 'atkinson', levels: 4, serpentine: true },
    });
    expect(readChain(expr)).toEqual({
      source: { channel: 'brightness' },
      invert: false,
      quantize: { kind: 'dither', algorithm: 'atkinson', levels: 4, params: { serpentine: true } },
    });
  });

  it('keeps the invert inside the quantize', () => {
    const expr = writeChain({
      source: { derived: 'ink' },
      invert: true,
      quantize: { kind: 'steps', n: 2 },
    });
    expect(expr).toEqual({
      op: 'call',
      fn: 'steps',
      args: [{ op: 'call', fn: 'invert', args: [{ op: 'derived', id: 'ink' }] }],
      params: { n: 2 },
    });
    expect(readChain(expr)).toEqual({
      source: { derived: 'ink' },
      invert: true,
      quantize: { kind: 'steps', n: 2 },
    });
  });

  it('writes a bare source when there is no stage and no invert', () => {
    expect(writeChain({ source: { channel: 'brightness' }, invert: false })).toEqual({
      op: 'channel',
      id: 'brightness',
    });
    expect(readChain({ op: 'channel', id: 'brightness' })).toEqual({
      source: { channel: 'brightness' },
      invert: false,
    });
  });

  it('refuses a chain with a formula source', () => {
    expect(
      readChain({
        op: 'call',
        fn: 'invert',
        args: [
          { op: 'binary', operator: '*', a: { op: 'channel', id: 'x' }, b: { op: 'num', value: 2 } },
        ],
      }),
    ).toBeNull();
  });
});

describe('setters', () => {
  it('changes the output range and keeps the rest', () => {
    const expr = makeLink('size', 'brightness');
    const narrower = setRange(expr, 0.2, 1.1);
    const read = readLink(narrower);
    expect(isNumberLink(read!) && [read.outLo, read.outHi]).toEqual([0.2, 1.1]);
    // The source and the input range are untouched.
    expect((narrower as Extract<Expr, { op: 'call' }>).args[0]).toEqual({ op: 'channel', id: 'brightness' });
    // Immutable: the original still reads as before.
    expect(isNumberLink(readLink(expr)!) && readLink(expr)!.channel).toBe('brightness');
  });

  it('ignores setRange on a gradient and on a direct colour link', () => {
    const gradient = makeLink('color', 'brightness');
    expect(setRange(gradient, 0, 2)).toEqual(gradient);
    const direct = makeLink('color', 'color');
    expect(setRange(direct, 0, 2)).toEqual(direct);
  });

  it('toggles invert on and off again', () => {
    const expr = makeLink('rotation', 'brightness');
    const inverted = setInvert(expr, true);
    const read = readLink(inverted);
    expect(isNumberLink(read!)).toBe(true);
    expect(read).toEqual({ channel: 'brightness', invert: true, outLo: 0, outHi: 360 });
    expect((inverted as Extract<Expr, { op: 'call' }>).args[0]).toEqual({
      op: 'call',
      fn: 'invert',
      args: [{ op: 'channel', id: 'brightness' }],
    });
    expect(readLink(setInvert(inverted, false))).toEqual({
      channel: 'brightness',
      invert: false,
      outLo: 0,
      outHi: 360,
    });
  });

  it('inverts a gradient source too, and leaves a direct colour link alone', () => {
    const gradient = makeLink('color', 'darkness');
    const read = readLink(setInvert(gradient, true));
    expect(isGradientLink(read!) && read.invert).toBe(true);
    const direct = makeLink('color', 'color');
    expect(setInvert(direct, true)).toEqual(direct);
  });

  it('changes the channel and keeps the range', () => {
    const expr = setRange(makeLink('size', 'darkness'), 0.2, 1.42);
    const read = readLink(setChannel(expr, 'brightness'));
    expect(isNumberLink(read!)).toBe(true);
    expect(read).toEqual({ channel: 'brightness', invert: false, outLo: 0.2, outHi: 1.42 });
  });

  it('turns a direct colour link into a gradient when the channel is a number', () => {
    const read = readLink(setChannel(makeLink('color', 'color'), 'brightness'));
    expect(isGradientLink(read!) && read.channel).toBe('brightness');
    expect(isGradientLink(read!) && read.gradient).toEqual([BLACK, WHITE]);
  });

  it('drops the gradient when a colour link goes to the colour channel', () => {
    expect(setChannel(makeLink('color', 'brightness'), 'color')).toEqual({ op: 'channel', id: 'color' });
  });

  it('keeps invert when the channel changes', () => {
    const expr = setInvert(makeLink('opacity', 'brightness'), true);
    const read = readLink(setChannel(expr, 'darkness'));
    expect(read).toEqual({ channel: 'darkness', invert: true, outLo: 0, outHi: 1 });
  });

  it('replaces the two gradient colours', () => {
    const from: Color = { r: 1, g: 0, b: 0, a: 1 };
    const to: Color = { r: 0, g: 0, b: 1, a: 1 };
    const read = readLink(setGradient(makeLink('color', 'brightness'), from, to));
    expect(isGradientLink(read!) && read.gradient).toEqual([from, to]);
    // Still not a Level 1 shape after a third stop would be added: 2 stops stays readable.
    const direct = makeLink('color', 'color');
    expect(setGradient(direct, from, to)).toEqual(direct);
  });
});

describe('old links still read the same', () => {
  it('reads a stored Phase 1 project unchanged', () => {
    // The exact expressions Phase 1 wrote, spelled out as a saved file would hold them.
    const stored: Record<string, Expr> = {
      size: {
        op: 'call',
        fn: 'map',
        args: [
          { op: 'channel', id: 'darkness' },
          { op: 'num', value: 0 },
          { op: 'num', value: 1 },
          { op: 'num', value: 0 },
          { op: 'num', value: 1.42 },
        ],
      },
      rotation: {
        op: 'call',
        fn: 'map',
        args: [
          { op: 'call', fn: 'invert', args: [{ op: 'channel', id: 'brightness' }] },
          { op: 'num', value: 0 },
          { op: 'num', value: 1 },
          { op: 'num', value: 0 },
          { op: 'num', value: 360 },
        ],
      },
      color: {
        op: 'call',
        fn: 'gradient',
        args: [{ op: 'channel', id: 'brightness' }],
        params: {
          stops: [
            { pos: 0, color: { r: 0, g: 0, b: 0, a: 1 } },
            { pos: 1, color: { r: 1, g: 1, b: 1, a: 1 } },
          ],
        },
      },
      direct: { op: 'channel', id: 'color' },
    };

    expect(readLink(stored.size)).toEqual({
      channel: 'darkness',
      invert: false,
      outLo: 0,
      outHi: 1.42,
    });
    expect(readLink(stored.rotation)).toEqual({
      channel: 'brightness',
      invert: true,
      outLo: 0,
      outHi: 360,
    });
    const gradient = readLink(stored.color);
    if (!gradient || !isGradientLink(gradient)) throw new Error('not a gradient');
    expect(gradient.gradient).toEqual([BLACK, WHITE]);
    // No quantize key at all: an old link reads exactly as it did before Phase 2.
    expect(Object.keys(gradient)).toEqual(['channel', 'invert', 'gradient']);
    expect(readLink(stored.direct)).toEqual({ channel: 'color', direct: true });
  });

  it('re-reads what it writes, for every source and every stage', () => {
    const sources: LinkSource[] = [
      { channel: 'brightness' },
      { channel: 'color' },
      { derived: 'ink' },
    ];
    const stages: (Quantize | undefined)[] = [
      undefined,
      { kind: 'steps', n: 2 },
      { kind: 'steps', n: 64 },
      { kind: 'dither', algorithm: 'atkinson', levels: 10, params: {} },
      { kind: 'dither', algorithm: 'white-noise', levels: 4, params: { scale: 2 } },
    ];
    for (const prop of ['choice', 'size', 'rotation', 'opacity'] as PropertyId[]) {
      for (const source of sources) {
        for (const stage of stages) {
          const expr = setQuantize(makeLink(prop, source), stage);
          const read = readLink(expr);
          expect(read).not.toBeNull();
          if (!read || !isNumberLink(read)) throw new Error('not a number link');
          const expected = stage ? { quantize: stage } : {};
          const id = isDerivedSource(source) ? { derived: source.derived } : { channel: source.channel };
          const { lo, hi } = defaultRange(prop, isDerivedSource(source) ? null : source.channel);
          expect(read).toEqual({ ...id, invert: false, ...expected, outLo: lo, outHi: hi });
        }
      }
    }
  });
});

describe('readLink returns null for other shapes', () => {
  it('rejects constants, formulas and other calls', () => {
    expect(readLink({ op: 'num', value: 1 })).toBeNull();
    expect(readLink({ op: 'color', value: WHITE })).toBeNull();
    expect(readLink({ op: 'knob', id: 'k' })).toBeNull();
    expect(readLink(null)).toBeNull();
    expect(readLink(undefined)).toBeNull();
    // A number channel read as a bare channel is not a Level 1 property link.
    expect(readLink({ op: 'channel', id: 'brightness' })).toBeNull();
    // A derived channel read bare is a chain, not a property link.
    expect(readLink({ op: 'derived', id: 'ink' })).toBeNull();
  });

  it('rejects a map with a non-default input range or a formula source', () => {
    const base = makeLink('size', 'brightness') as Extract<Expr, { op: 'call' }>;
    const shifted: Expr = {
      ...base,
      args: [base.args[0], { op: 'num', value: 0.2 }, ...base.args.slice(2)],
    };
    expect(readLink(shifted)).toBeNull();

    const formulaSource: Expr = {
      ...base,
      args: [
        { op: 'binary', operator: '*', a: base.args[0], b: { op: 'num', value: 2 } },
        ...base.args.slice(1),
      ],
    };
    expect(readLink(formulaSource)).toBeNull();

    // A shortened map is a custom formula, not a Level 1 link.
    expect(readLink({ op: 'call', fn: 'map', args: [base.args[0]] })).toBeNull();
  });

  it('rejects a gradient with three stops or a malformed colour', () => {
    const gradient = makeLink('color', 'brightness') as Extract<Expr, { op: 'call' }>;
    const threeStops: Expr = {
      ...gradient,
      params: {
        stops: [
          { pos: 0, color: BLACK },
          { pos: 0.5, color: WHITE },
          { pos: 1, color: BLACK },
        ],
      },
    };
    expect(readLink(threeStops)).toBeNull();

    const badColor: Expr = {
      ...gradient,
      params: { stops: [{ pos: 0, color: { r: 0, g: 0, b: 0, a: 1 } }, { pos: 1, color: 'white' }] },
    };
    expect(readLink(badColor)).toBeNull();

    expect(readLink({ op: 'call', fn: 'invert', args: [gradient] })).toBeNull();
  });

  it('rejects a double invert, which is a chain, not a Level 1 link', () => {
    const expr = setInvert(makeLink('size', 'brightness'), true) as Extract<Expr, { op: 'call' }>;
    // Sanity: one invert is a Level 1 link.
    expect(readLink(expr)).not.toBeNull();
    const doubleInvert: Expr = {
      ...expr,
      args: [{ op: 'call', fn: 'invert', args: [expr.args[0]] }, ...expr.args.slice(1)],
    };
    expect(readLink(doubleInvert)).toBeNull();
  });

  it('rejects a quantize stage wrapped around a step that is not a source', () => {
    const base = makeLink('size', 'brightness') as Extract<Expr, { op: 'call' }>;
    const invert: Expr = { op: 'call', fn: 'invert', args: [base.args[0]] };
    const nested: Expr = {
      ...base,
      args: [
        {
          op: 'call',
          fn: 'steps',
          args: [{ op: 'call', fn: 'invert', args: [invert] }],
          params: { n: 4 },
        },
        ...base.args.slice(1),
      ],
    };
    expect(readLink(nested)).toBeNull();
  });
});

describe('picker helpers', () => {
  it('names channels in plain language', () => {
    expect(channelLabel('brightness')).toBe('Brightness');
    expect(channelLabel('distanceToCenter')).toBe('Distance to center');
  });

  it('falls back to 0 → 1 for properties the table does not name', () => {
    expect(defaultRange('width', 'brightness')).toEqual({ lo: 0, hi: 1 });
  });
});
