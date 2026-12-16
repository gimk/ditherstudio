/**
 * "Your channels" (§4.5, §6): the derived channels of the project.
 *
 * A derived channel is a named formula defined once and reused in as many links as
 * you like. Each entry is edited with the same chain & formula editor as a link
 * (target 'derived', no output card).
 *
 * Uses point at a channel by **id**, so renaming is safe. Deleting a channel in
 * use confirms and inlines its definition into links (`deleteChannel`).
 */

import React, { useEffect, useMemo, useState } from 'react';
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
import { Hint, RowShell } from './controlKit';
import { useDocumentSlice, useUpdateProject } from './layerEdit';
import { ChainEditor } from './links/ChainEditor';
import { useOpenEditor, type WriteOpts } from './links/chainContext';
import { LinkSummary } from './links/LinkSummary';
import type { NameLookup } from './links/linkModel';

/* -------------------------------------------------------------------------- */
/* Name field                                                                 */
/* -------------------------------------------------------------------------- */

const NameField: React.FC<{
  channel: DerivedChannel;
  channels: readonly DerivedChannel[];
  onRename: (name: string) => void;
}> = ({ channel, channels, onRename }) => {
  const [text, setText] = useState(channel.name);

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

/* -------------------------------------------------------------------------- */
/* One channel                                                                */
/* -------------------------------------------------------------------------- */

const ChannelEntry: React.FC<{
  channel: DerivedChannel;
  channels: DerivedChannel[];
  names: NameLookup;
  uses: number;
  onRename: (name: string) => void;
  onWriteExpr: (expr: Expr, opts?: WriteOpts) => void;
  onDelete: () => void;
}> = ({ channel, channels, names, uses, onRename, onWriteExpr, onDelete }) => {
  const { openKey, setOpenKey } = useOpenEditor();
  const [confirming, setConfirming] = useState(false);

  const editorKey = `channel:${channel.id}`;
  const expanded = openKey === editorKey;
  const blocked = useMemo(() => [...cycleIds(channels, channel.id)], [channels, channel.id]);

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
                if (expanded) setOpenKey(null);
                onDelete();
              }}
            >
              Delete
            </button>
          </div>
        </div>
      )}

      <RowShell label="Chain">
        <LinkSummary
          expr={channel.expr}
          names={names}
          expanded={expanded}
          onToggle={() => setOpenKey(expanded ? null : editorKey)}
        />
      </RowShell>

      {expanded && (
        <ChainEditor
          target="derived"
          expr={channel.expr}
          spec={null}
          excludeDerivedIds={blocked}
          onCommit={onWriteExpr}
          onClose={() => setOpenKey(null)}
        />
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Section                                                                    */
/* -------------------------------------------------------------------------- */

/** The channel list and its add button, without a frame. */
export const ChannelsControls: React.FC = () => {
  const project = useDocumentSlice((document) => document);
  const channels = project.channels;
  const knobs = project.knobs;
  const names: NameLookup = useMemo(() => ({ derived: channels, knobs }), [channels, knobs]);
  const update = useUpdateProject();
  const { setOpenKey } = useOpenEditor();

  const addChannel = (): void => {
    const id = newId();
    update((current) => ({
      ...current,
      channels: [
        ...current.channels,
        {
          id,
          name: nextChannelName(current.channels),
          expr: { op: 'channel', id: 'brightness' } as Expr,
        },
      ],
    }));
    setOpenKey(`channel:${id}`);
  };

  return (
    <>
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
          names={names}
          uses={channelUses(project, channel.id).length}
          onRename={(name) =>
            update((current) => ({
              ...current,
              channels: current.channels.map((entry) =>
                entry.id === channel.id ? { ...entry, name } : entry,
              ),
            }))
          }
          onWriteExpr={(expr, opts) =>
            update(
              (current) => ({
                ...current,
                knobs: opts?.knob ? [...current.knobs, opts.knob] : current.knobs,
                channels: current.channels.map((entry) =>
                  entry.id === channel.id ? { ...entry, expr } : entry,
                ),
              }),
              opts?.coalesceKey ? { coalesceKey: opts.coalesceKey } : undefined,
            )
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
        <Plus size={12} /> Add channel
      </button>
    </>
  );
};

/** The channels in their frame, as the inspector shows them. */
export const ChannelsSection: React.FC = () => {
  const channels = useDocumentSlice((document) => document.channels);
  return (
    <CollapsibleSection
      title="Your channels"
      icon={<SlidersHorizontal size={13} />}
      persistKey="rework-channels"
      defaultOpen={channels.length > 0}
      badge={`${channels.length}`}
    >
      <ChannelsControls />
    </CollapsibleSection>
  );
};
