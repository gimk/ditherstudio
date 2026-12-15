import { describe, expect, it } from 'vitest';

import type { ChannelId, Color, Expr, PropertyId } from '../document/types';
import {
  BLACK,
  WHITE,
  channelLabel,
  defaultRange,
  isDirectColorLink,
  isGradientLink,
  isNumberLink,
  makeLink,
  readLink,
  setChannel,
  setGradient,
  setInvert,
  setRange,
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

describe('readLink returns null for other shapes', () => {
  it('rejects constants, formulas and other calls', () => {
    expect(readLink({ op: 'num', value: 1 })).toBeNull();
    expect(readLink({ op: 'color', value: WHITE })).toBeNull();
    expect(readLink({ op: 'derived', id: 'ink' })).toBeNull();
    expect(readLink({ op: 'knob', id: 'k' })).toBeNull();
    expect(readLink(null)).toBeNull();
    expect(readLink(undefined)).toBeNull();
    // A number channel read as a bare channel is not a Level 1 property link.
    expect(readLink({ op: 'channel', id: 'brightness' })).toBeNull();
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
