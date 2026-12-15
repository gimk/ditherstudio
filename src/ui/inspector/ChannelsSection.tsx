/**
 * "Your channels" (§4.5): the derived channels of the project.
 *
 * A derived channel is a named formula defined once and reused in as many links as
 * you like — and it is where "dither in the sampling stage" lives, because a
 * `dither` on a channel is computed once and can drive glyph choice on one layer
 * and size on another. Each entry is edited in the Level 1 form: a source, an
 * invert and a quantize stage, with no output range, because the stored value is
 * `Q(SRC)` — a 0–1 number, not a property in its own units.
 *
 * Uses point at a channel by **id**, so renaming is safe. A delete is the only
 * destructive action here, so it warns when links read the channel and, on
 * confirm, inlines the definition into them (derivedChannels.ts, `deleteChannel`):
 * the picture does not change, the link just carries the formula itself.
 */

import React, { useEffect, useState } from 'react';
import { Plus, SlidersHorizontal, Trash2 } from 'lucide-react';

import { CollapsibleSection } from '../widgets/CollapsibleSection';
import { newId } from '../../core/document/defaults';
import type { DerivedChannel, Expr } from '../../core/document/types';
import {
  channelUses,
  cycleIds,
  deleteChannel,
  nextChannelName,
  sanitizeChannelName,
  uniqueChannelName,
} from '../../core/expr/derivedChannels';
import {
  readChain,
  sourceLabel,
  writeChain,
  type LinkSource,
  type SourceChain,
} from '../../core/expr/links';
import { Hint, RowShell } from './controlKit';
import { useDocumentSlice, useUpdateProject } from './layerEdit';
import { LinkSourcePicker } from './LinkSourcePicker';
import { QuantizeRow, clampLevels } from './QuantizeControl';

/* -------------------------------------------------------------------------- */
/* Name field                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * A name field that commits on blur or Enter.
 *
 * Sanitizing on every keystroke would eat the space in "Ink mix" before the user
 * gets to the "mix", so the text stays as typed while the field has focus and the
 * stored name is `sanitizeChannelName`d, made unique, and written once. An empty
 * field falls back to the name the channel already had.
 */
const NameField: React.FC<{
  channel: DerivedChannel;
  channels: readonly DerivedChannel[];
  onRename: (name: string) => void;
}> = ({ channel, channels, onRename }) => {
  const [text, setText] = useState(channel.name);

  // An undo, a delete or an import can change the stored name under the field.
  useEffect(() => setText(channel.name), [channel.name]);

  const commit = (): void => {
    const next = uniqueChannelName(sanitizeChannelName(text) || channel.name, channels, channel.id);
    setText(next);
    if (next !== channel.name) onRename(next);
  };

  return (
    <input
      type="text"
      className="rework-text-field"
      value={text}
      spellCheck={false}
      aria-label={`Name of ${channel.name}`}
      title="Letters, digits and underscore: the name a formula and the picker use"
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
    />
  );
};

/**
 * Levels a new channel-stage starts at when nothing else says otherwise. A
 * channel is not tied to a set, so it cannot take the item count the way the
 * `choice` row does; eight is the posterize depth the old dither defaulted to.
 */
const DEFAULT_CHANNEL_LEVELS = clampLevels(8);

/* -------------------------------------------------------------------------- */
/* One channel                                                                */
/* -------------------------------------------------------------------------- */

const ChannelEntry: React.FC<{
  channel: DerivedChannel;
  channels: DerivedChannel[];
  uses: number;
  onRename: (name: string) => void;
  onWriteExpr: (expr: Expr) => void;
  onDelete: () => void;
}> = ({ channel, channels, uses, onRename, onWriteExpr, onDelete }) => {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const chain: SourceChain | null = readChain(channel.expr);
  const blocked = cycleIds(channels, channel.id);

  const writeChainPart = (update: (current: SourceChain) => SourceChain): void => {
    const base: SourceChain = chain ?? { source: { channel: 'brightness' }, invert: false };
    onWriteExpr(writeChain(update(base)));
  };

  const onPick = (source: LinkSource): void => {
    writeChainPart((current) => ({ ...current, source }));
    setPickerOpen(false);
  };

  return (
    <div className="rework-channel">
      <RowShell label="Name">
        <NameField channel={channel} channels={channels} onRename={onRename} />
        <button
          type="button"
          className="btn btn-sm rework-icon-btn"
          title={uses > 0 ? `Used by ${uses} link${uses === 1 ? '' : 's'}` : 'Delete this channel'}
          onClick={() => (uses > 0 ? setConfirming(true) : onDelete())}
        >
          <Trash2 size={12} />
        </button>
      </RowShell>

      {confirming && (
        <div className="rework-confirm">
          <span>
            Used by {uses} link{uses === 1 ? '' : 's'} — delete anyway?
          </span>
          <div className="btn-group">
            <button type="button" className="btn btn-sm" onClick={() => setConfirming(false)}>
              Keep
            </button>
            <button
              type="button"
              className="btn btn-sm"
              title="Delete the channel and put its formula into the links that read it"
              onClick={() => {
                setConfirming(false);
                onDelete();
              }}
            >
              Delete
            </button>
          </div>
        </div>
      )}

      {!chain && (
        <Hint tone="warn">
          This channel holds a formula the simple editor cannot read. Picking a source replaces it.
        </Hint>
      )}

      <RowShell
        label="Source"
        right={
          <div className="btn-group">
            <button
              type="button"
              className="btn btn-sm rework-source-btn"
              title="Change the source"
              onClick={() => setPickerOpen((open) => !open)}
            >
              {chain ? sourceLabel(chain.source, channels) : 'formula'}
            </button>
          </div>
        }
      >
        <span className="rework-note">{chain && chain.invert ? 'inverted' : 'value'}</span>
      </RowShell>

      <RowShell label="Invert">
        <button
          type="button"
          className={`btn btn-sm${chain?.invert ? ' active' : ''}`}
          aria-pressed={chain?.invert === true}
          title="Read the source backwards (1 − value)"
          onClick={() => writeChainPart((current) => ({ ...current, invert: !current.invert }))}
        >
          {chain?.invert ? 'ON' : 'OFF'}
        </button>
      </RowShell>

      <QuantizeRow
        quantize={chain?.quantize}
        defaultLevels={DEFAULT_CHANNEL_LEVELS}
        onChange={(next) => writeChainPart((current) => ({ ...current, quantize: next }))}
      />

      {pickerOpen && (
        <LinkSourcePicker
          prop={`${channel.name}`}
          colorAllowed={false}
          current={chain?.source ?? null}
          channels={channels}
          excludeIds={blocked}
          onPick={onPick}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Section                                                                    */
/* -------------------------------------------------------------------------- */

export const ChannelsSection: React.FC = () => {
  const channels = useDocumentSlice((project) => project.channels);
  const project = useDocumentSlice((document) => document);
  const update = useUpdateProject();

  const addChannel = (): void => {
    update((current) => ({
      ...current,
      channels: [
        ...current.channels,
        {
          id: newId(),
          name: nextChannelName(current.channels),
          // A new channel starts at the channel every project has (§4.5).
          expr: { op: 'channel', id: 'brightness' } as Expr,
        },
      ],
    }));
  };

  return (
    <CollapsibleSection
      title="Your channels"
      icon={<SlidersHorizontal size={13} />}
      persistKey="rework-channels"
      defaultOpen={channels.length > 0}
      badge={`${channels.length}`}
    >
      {channels.length === 0 && (
        <Hint>
          A channel is a named value you define once and reuse in any link: “ink = dither(darkness,
          Atkinson, 4)”. Links read it from the source picker.
        </Hint>
      )}

      {channels.map((channel) => (
        <ChannelEntry
          key={channel.id}
          channel={channel}
          channels={channels}
          uses={channelUses(project, channel.id).length}
          onRename={(name) =>
            update((current) => ({
              ...current,
              channels: current.channels.map((entry) =>
                entry.id === channel.id ? { ...entry, name } : entry,
              ),
            }))
          }
          onWriteExpr={(expr) =>
            update((current) => ({
              ...current,
              channels: current.channels.map((entry) =>
                entry.id === channel.id ? { ...entry, expr } : entry,
              ),
            }))
          }
          onDelete={() => update((current) => deleteChannel(current, channel.id))}
        />
      ))}

      <button
        type="button"
        className="btn btn-sm"
        title="Add a derived channel: a named value any link can read"
        onClick={addChannel}
      >
        <Plus size={12} /> ADD CHANNEL
      </button>
    </CollapsibleSection>
  );
};
