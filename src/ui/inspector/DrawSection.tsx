/**
 * Draw section (§4.8): the order the layer's cells are drawn in, and how the
 * layer's own shapes blend where they overlap.
 *
 * Order decides what sits on top: later cells are drawn over earlier ones. The
 * value order sorts by a channel, so "biggest on top" or "darkest on top" is one
 * click. Blend is the inner blend of the layer (`layer.innerBlend`); overlay and
 * difference need the colour below in the shader, so they are not offered yet.
 */

import React from 'react';
import { Layers } from 'lucide-react';

import { CollapsibleSection } from '../widgets/CollapsibleSection';
import type { BlendMode, ChannelId, DrawOrder, Layer } from '../../core/document/types';
import { SOURCE_CATALOG, type SourceGroup } from '../../core/expr/catalog';
import { ChoiceRow, Hint, RowShell, SeedRow } from './controlKit';
import { useLayer, useUpdateLayer } from './layerEdit';

type OrderBy = DrawOrder['by'];

const ORDER_OPTIONS = [
  {
    value: 'grid' as const,
    label: 'GRID',
    title: 'Draw row by row, from the top left. Predictable, and the default.',
  },
  {
    value: 'reverse' as const,
    label: 'REVERSE',
    title: 'Draw from the last cell back to the first, so the top left ends up on top.',
  },
  {
    value: 'random' as const,
    label: 'RANDOM',
    title: 'Draw in a shuffled order. Organic and painterly. The same seed gives the same order.',
  },
  {
    value: 'value' as const,
    label: 'BY VALUE',
    title: 'Draw sorted by a channel or formula, so the cells with the biggest value sit on top.',
  },
];

const TOP_OPTIONS = [
  {
    value: 'high' as const,
    label: 'HIGH',
    title: 'Highest on top: the cells with the biggest value are drawn last, over the rest.',
  },
  {
    value: 'low' as const,
    label: 'LOW',
    title: 'Lowest on top: the cells with the smallest value are drawn last, over the rest.',
  },
];

const BLEND_OPTIONS = [
  {
    value: 'normal' as const,
    label: 'NORMAL',
    title: 'Each shape covers the ones below it.',
  },
  {
    value: 'multiply' as const,
    label: 'MULTIPLY',
    title: 'Overlapping shapes darken each other, like ink.',
  },
  {
    value: 'screen' as const,
    label: 'SCREEN',
    title: 'Overlapping shapes lighten each other, like projected light.',
  },
  {
    value: 'add' as const,
    label: 'ADD',
    title: 'Overlapping shapes add up and get brighter, up to white.',
  },
];

/** Blends this build draws. Overlay and difference are in the document, not yet here. */
const SUPPORTED_BLENDS: readonly BlendMode[] = ['normal', 'multiply', 'screen', 'add'];

/** Channels the value order can sort by: the ones the picker of §6 offers. */
const CHANNEL_CHOICES = SOURCE_CATALOG.flatMap((entry) =>
  entry.source.kind === 'channel'
    ? [{ id: entry.source.id, name: entry.name, group: entry.group }]
    : [],
);
const CHANNEL_GROUPS: SourceGroup[] = Array.from(new Set(CHANNEL_CHOICES.map((c) => c.group)));

/** Seed of a random order when the layer does not have one yet. */
const DEFAULT_RANDOM_SEED = 1;

/** Sorting by brightness is the common first choice, so it is the default. */
const DEFAULT_VALUE_CHANNEL: ChannelId = 'brightness';

/** Switches the order kind, keeping the settings of the new kind where it has any. */
function withOrderKind(order: DrawOrder, by: OrderBy): DrawOrder {
  switch (by) {
    case 'grid':
      return { by: 'grid' };
    case 'reverse':
      return { by: 'reverse' };
    case 'random':
      return { by: 'random', seed: order.by === 'random' ? order.seed : DEFAULT_RANDOM_SEED };
    case 'value':
      return order.by === 'value'
        ? order
        : { by: 'value', expr: { op: 'channel', id: DEFAULT_VALUE_CHANNEL }, descending: false };
  }
}

/** The short summary on the section header, e.g. "grid · normal". */
function drawBadge(order: DrawOrder, blend: BlendMode): string {
  return `${order.by} · ${blend}`;
}

/** The Draw controls, without a frame: order, its settings, and blend. */
export const DrawControls: React.FC = () => {
  const layer: Layer = useLayer();
  const update = useUpdateLayer();
  const order = layer.order;
  const blend = layer.innerBlend;
  const blendSupported = SUPPORTED_BLENDS.includes(blend);

  const setOrder = (next: (current: DrawOrder) => DrawOrder): void =>
    update((current) => ({ ...current, order: next(current.order) }));

  const valueExpr = order.by === 'value' ? order.expr : null;
  const channelId = valueExpr && valueExpr.op === 'channel' ? valueExpr.id : '';

  return (
    <>
      <ChoiceRow<OrderBy>
        label="Order"
        value={order.by}
        options={ORDER_OPTIONS}
        onChange={(by: OrderBy) => setOrder((current) => withOrderKind(current, by))}
      />

      {order.by === 'random' && (
        <SeedRow
          label="Seed"
          value={order.seed}
          onChange={(seed) => setOrder(() => ({ by: 'random', seed }))}
        />
      )}

      {order.by === 'value' && (
        <>
          <RowShell label="Value">
            <select
              className="rework-select"
              value={channelId}
              title="The channel the cells are sorted by"
              onChange={(event) => {
                const id = event.target.value as ChannelId;
                setOrder((current) => {
                  const descending = current.by === 'value' ? current.descending : false;
                  return { by: 'value', expr: { op: 'channel', id }, descending };
                });
              }}
            >
              {channelId === '' && (
                <option value="" disabled>
                  Custom formula
                </option>
              )}
              {CHANNEL_GROUPS.map((group) => (
                <optgroup key={group} label={group}>
                  {CHANNEL_CHOICES.filter((choice) => choice.group === group).map((choice) => (
                    <option key={choice.id} value={choice.id}>
                      {choice.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </RowShell>
          <ChoiceRow<'high' | 'low'>
            label="On top"
            value={order.descending ? 'low' : 'high'}
            options={TOP_OPTIONS}
            onChange={(top) =>
              setOrder((current) => {
                const expr = current.by === 'value' ? current.expr : { op: 'channel' as const, id: DEFAULT_VALUE_CHANNEL };
                return { by: 'value', expr, descending: top === 'low' };
              })
            }
          />
          <Hint>Cells with no value at all are drawn first, so they sit at the bottom.</Hint>
        </>
      )}

      <ChoiceRow<BlendMode>
        label="Blend"
        value={blendSupported ? blend : 'normal'}
        options={BLEND_OPTIONS}
        onChange={(next: BlendMode) => update((current) => ({ ...current, innerBlend: next }))}
      />
      {!blendSupported && (
        <Hint tone="warn">
          This file blends overlaps with “{blend}”, which this build does not run yet. NORMAL is
          drawn instead.
        </Hint>
      )}
    </>
  );
};

/** The Draw section in its frame: order and blend, as the inspector shows them. */
export const DrawSection: React.FC = () => {
  const layer = useLayer();
  return (
    <CollapsibleSection
      title="Draw"
      icon={<Layers size={13} />}
      persistKey="rework-draw"
      defaultOpen
      badge={drawBadge(layer.order, layer.innerBlend)}
    >
      <DrawControls />
    </CollapsibleSection>
  );
};
