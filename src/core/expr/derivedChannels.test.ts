import { describe, expect, it } from 'vitest';

import { createDefaultProject } from '../document/defaults';
import type { DerivedChannel, Expr, Project } from '../document/types';
import {
  channelSources,
  channelUses,
  cycleIds,
  deleteChannel,
  derivedRefs,
  nextChannelName,
  referencesDerived,
  sanitizeChannelName,
  uniqueChannelName,
} from './derivedChannels';
import { makeLink, readLink, setQuantize, setSource, writeChain } from './links';

const channel = (id: string, name: string, expr: Expr): DerivedChannel => ({ id, name, expr });
const brightnessNode: Expr = { op: 'channel', id: 'brightness' };

describe('names', () => {
  it('keeps letters, digits and underscores only', () => {
    expect(sanitizeChannelName('Ink mix')).toBe('Ink_mix');
    expect(sanitizeChannelName('  dark/light  ')).toBe('dark_light');
    expect(sanitizeChannelName('a__b')).toBe('a__b');
    expect(sanitizeChannelName('luminance-brute')).toBe('luminance_brute');
    // Nothing usable left: the caller falls back to the default name.
    expect(sanitizeChannelName('   ')).toBe('');
    expect(sanitizeChannelName('***')).toBe('');
    // A leading digit would read as a number in a formula.
    expect(sanitizeChannelName('2x')).toBe('channel_2x');
  });

  it('makes a name unique without touching the renamed channel itself', () => {
    const channels = [channel('a', 'ink', brightnessNode), channel('b', 'ink_2', brightnessNode)];
    expect(uniqueChannelName('ink', channels)).toBe('ink_3');
    expect(uniqueChannelName('ink', channels, 'a')).toBe('ink');
    expect(uniqueChannelName('new', channels)).toBe('new');
    // Case does not make a second channel: a formula must not be ambiguous.
    expect(uniqueChannelName('INK', channels)).toBe('INK_3');
  });

  it('numbers the channels it creates', () => {
    expect(nextChannelName([])).toBe('channel_1');
    expect(nextChannelName([channel('a', 'channel_1', brightnessNode)])).toBe('channel_2');
    expect(
      nextChannelName([channel('a', 'channel_1', brightnessNode), channel('b', 'channel_2', brightnessNode)]),
    ).toBe('channel_3');
  });
});

describe('references', () => {
  it('walks the whole tree, stops and all', () => {
    const expr: Expr = {
      op: 'if',
      cond: { op: 'derived', id: 'gate' },
      then: { op: 'call', fn: 'steps', args: [{ op: 'derived', id: 'ink' }], params: { n: 4 } },
      else: {
        op: 'binary',
        operator: '*',
        a: { op: 'channel', id: 'x' },
        b: { op: 'derived', id: 'other' },
      },
    };
    expect(derivedRefs(expr)).toEqual(['gate', 'ink', 'other']);
    expect(referencesDerived(expr, 'ink')).toBe(true);
    expect(referencesDerived(expr, 'nope')).toBe(false);
    expect(referencesDerived(brightnessNode, 'ink')).toBe(false);
  });

  it('lists the channels a definition reads', () => {
    const channels = [
      channel('a', 'a', { op: 'derived', id: 'b' }),
      channel('b', 'b', brightnessNode),
    ];
    expect(channelSources(channels, 'a')).toEqual(['b']);
    expect(channelSources(channels, 'b')).toEqual([]);
    expect(channelSources(channels, 'gone')).toEqual([]);
  });
});

describe('cycles', () => {
  it('blocks the channel itself and everything that reads it', () => {
    const channels = [
      channel('a', 'a', brightnessNode),
      channel('b', 'b', { op: 'derived', id: 'a' }),
      channel('c', 'c', { op: 'derived', id: 'b' }),
      channel('d', 'd', brightnessNode),
    ];
    expect(cycleIds(channels, 'a').sort()).toEqual(['a', 'b', 'c']);
    expect(cycleIds(channels, 'c')).toEqual(['c']);
    expect(cycleIds(channels, 'd')).toEqual(['d']);
  });
});

describe('uses and deletion', () => {
  const projectWithUse = (): Project => {
    const project = createDefaultProject();
    const ink = channel(
      'ink',
      'ink',
      writeChain({
        source: { channel: 'darkness' },
        invert: false,
        quantize: { kind: 'steps', n: 4 },
      }),
    );
    return {
      ...project,
      channels: [ink],
      grids: [
        {
          ...project.grids[0],
          contents: [
            {
              ...project.grids[0].contents[0],
              props: { size: { kind: 'link', expr: setSource(makeLink('size', 'brightness'), { derived: 'ink' }) } },
            },
          ],
        },
      ],
    };
  };

  it('counts the links that read a channel', () => {
    const project = projectWithUse();
    expect(channelUses(project, 'ink')).toEqual([{ prop: 'size', layerId: project.grids[0].contents[0].id }]);
    expect(channelUses(project, 'other')).toEqual([]);
  });

  it('replaces every use with the definition, so nothing breaks', () => {
    const project = projectWithUse();
    const after = deleteChannel(project, 'ink');
    expect(after.channels).toEqual([]);

    const size = after.grids[0].contents[0].props.size;
    if (!size || size.kind !== 'link') throw new Error('size is not a link');
    // The link still reads the same values: the chain is inline now.
    expect(readLink(size.expr)).toEqual({
      channel: 'darkness',
      invert: false,
      quantize: { kind: 'steps', n: 4 },
      outLo: 0,
      outHi: 1.2,
    });
    expect(referencesDerived(size.expr, 'ink')).toBe(false);
  });

  it('rewrites the other channels that read the deleted one', () => {
    const project = projectWithUse();
    const doubled = channel('dbl', 'dbl', { op: 'derived', id: 'ink' });
    const after = deleteChannel({ ...project, channels: [...project.channels, doubled] }, 'ink');
    expect(after.channels.map((entry) => entry.id)).toEqual(['dbl']);
    expect(after.channels[0].expr).toEqual(project.channels[0].expr);
  });

  it('leaves the project alone when the channel is not there', () => {
    const project = projectWithUse();
    expect(deleteChannel(project, 'gone')).toBe(project);
  });

  it('survives a cyclic file without recursing forever', () => {
    // A hand-edited file can hold a cycle; the delete must still terminate.
    const project = createDefaultProject();
    const a = channel('a', 'a', { op: 'derived', id: 'b' });
    const b = channel('b', 'b', { op: 'derived', id: 'a' });
    const after = deleteChannel({ ...project, channels: [a, b] }, 'a');
    expect(after.channels.map((entry) => entry.id)).toEqual(['b']);
    expect(referencesDerived(after.channels[0].expr, 'a')).toBe(false);
  });

  it('keeps a dither stage when a channel is inlined', () => {
    const project = createDefaultProject();
    const ink = channel(
      'ink',
      'ink',
      writeChain({
        source: { channel: 'brightness' },
        invert: true,
        quantize: { kind: 'dither', algorithm: 'atkinson', levels: 8, params: {} },
      }),
    );
    const withLink: Project = {
      ...project,
      channels: [ink],
      grids: [
        {
          ...project.grids[0],
          contents: [
            {
              ...project.grids[0].contents[0],
              props: { choice: { kind: 'link', expr: makeLink('choice', { derived: 'ink' }) } },
            },
          ],
        },
      ],
    };
    const after = deleteChannel(withLink, 'ink');
    const choice = after.grids[0].contents[0].props.choice;
    if (!choice || choice.kind !== 'link') throw new Error('choice is not a link');
    // The definition carries its own stage, so the link keeps it verbatim and still
    // reads as a Level 1 link: the dither is now the source stage of the mapping.
    expect(readLink(choice.expr)).toEqual({
      channel: 'brightness',
      invert: true,
      quantize: { kind: 'dither', algorithm: 'atkinson', levels: 8, params: {} },
      outLo: 0,
      outHi: 1,
    });
  });

  it('nests two stages when the use already had one, and leaves the values alone', () => {
    const project = createDefaultProject();
    const ink = channel('ink', 'ink', writeChain({ source: { channel: 'darkness' }, invert: false, quantize: { kind: 'steps', n: 4 } }));
    const withLink: Project = {
      ...project,
      channels: [ink],
      grids: [
        {
          ...project.grids[0],
          contents: [
            {
              ...project.grids[0].contents[0],
              props: {
                choice: {
                  kind: 'link',
                  expr: setQuantize(makeLink('choice', { derived: 'ink' }), { kind: 'steps', n: 3 }),
                },
              },
            },
          ],
        },
      ],
    };
    const after = deleteChannel(withLink, 'ink');
    const choice = after.grids[0].contents[0].props.choice;
    if (!choice || choice.kind !== 'link') throw new Error('choice is not a link');

    const inner: Expr = {
      op: 'call',
      fn: 'steps',
      args: [{ op: 'channel', id: 'darkness' }],
      params: { n: 4 },
    };
    const expected: Expr = {
      op: 'call',
      fn: 'map',
      args: [
        { op: 'call', fn: 'steps', args: [inner], params: { n: 3 } },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
        { op: 'num', value: 0 },
        { op: 'num', value: 1 },
      ],
    };
    // Two stacked stages are a chain, not a Level 1 link: the row shows
    // "Custom formula" until the chain editor arrives (Phase 3), and the engine
    // still evaluates the tree exactly as before.
    expect(choice.expr).toEqual(expected);
    expect(readLink(choice.expr)).toBeNull();
  });
});
