/**
 * The source picker: the grouped, described list of what a chain can start from
 * (§6 Level 1): the sampled channels, "Your channels" and "Knobs".
 */

import React, { useMemo } from 'react';

import type { DerivedChannel, Knob } from '../../../core/document/types';
import type { ChainSource } from '../../../core/expr/chainTypes';
import { SOURCE_CATALOG } from '../../../core/expr/catalog';
import { PickerList, type PickerItem } from './PickerList';

export function sourceKey(source: ChainSource): string {
  switch (source.kind) {
    case 'channel':
      return `ch:${source.id}`;
    case 'derived':
      return `dv:${source.id}`;
    case 'knob':
      return `kn:${source.id}`;
    case 'number':
      return 'num';
  }
}

export function sourceItems(opts: {
  current?: ChainSource | null;
  colorAllowed: boolean;
  derived: readonly DerivedChannel[];
  knobs: readonly Knob[];
  excludeDerivedIds: readonly string[];
}): PickerItem[] {
  const currentKey = opts.current ? sourceKey(opts.current) : null;
  const out: PickerItem[] = [];
  for (const info of SOURCE_CATALOG) {
    const key = sourceKey(info.source);
    const isColor = info.source.kind === 'channel' && info.source.id === 'color';
    out.push({
      id: key,
      group: info.group,
      name: info.name,
      description: info.description,
      active: key === currentKey,
      disabledReason:
        isColor && !opts.colorAllowed
          ? 'Gives a colour, so it can only drive Color. For a number, pick Brightness, Red or Hue.'
          : undefined,
    });
  }
  for (const channel of opts.derived) {
    const key = `dv:${channel.id}`;
    out.push({
      id: key,
      group: 'Your channels',
      name: channel.name,
      description: 'A channel you defined.',
      active: key === currentKey,
      disabledReason: opts.excludeDerivedIds.includes(channel.id)
        ? 'This channel would read itself.'
        : undefined,
    });
  }
  for (const knob of opts.knobs) {
    const key = `kn:${knob.id}`;
    out.push({
      id: key,
      group: 'Knobs',
      name: knob.name,
      description: 'A slider from the top of the panel.',
      active: key === currentKey,
    });
  }
  return out;
}

/** The source an item id stands for. */
export function sourceFromKey(key: string): ChainSource | null {
  const [kind, ...rest] = key.split(':');
  const id = rest.join(':');
  if (kind === 'ch') return { kind: 'channel', id: id as Extract<ChainSource, { kind: 'channel' }>['id'] };
  if (kind === 'dv') return { kind: 'derived', id };
  if (kind === 'kn') return { kind: 'knob', id };
  return null;
}

export const SourcePicker: React.FC<{
  title: string;
  anchor: HTMLElement | null;
  current?: ChainSource | null;
  colorAllowed: boolean;
  derived: readonly DerivedChannel[];
  knobs: readonly Knob[];
  excludeDerivedIds: readonly string[];
  onPick: (source: ChainSource) => void;
  onClose: () => void;
}> = ({ title, anchor, current, colorAllowed, derived, knobs, excludeDerivedIds, onPick, onClose }) => {
  const items = useMemo(
    () => sourceItems({ current, colorAllowed, derived, knobs, excludeDerivedIds }),
    [current, colorAllowed, derived, knobs, excludeDerivedIds],
  );
  return (
    <PickerList
      title={title}
      anchor={anchor}
      items={items}
      descriptions={false}
      placeholder="Search sources…"
      onClose={onClose}
      onPick={(id) => {
        const source = sourceFromKey(id);
        if (source) onPick(source);
      }}
    />
  );
};
