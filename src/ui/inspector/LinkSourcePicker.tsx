/**
 * The Level 1 source picker (§6): plain names, grouped, one click to link.
 *
 * A popover rather than a modal: the row it belongs to stays visible, so picking a
 * source is one gesture and the preview behind it never leaves the screen.
 *
 * Two kinds of source are offered (§4.5): the raw sampled channels, and the user's
 * own derived channels under "Your channels", by name. A derived channel is picked
 * by id, so renaming one later keeps every link that reads it. Ids in `excludeIds`
 * are shown disabled rather than hidden — a channel that would close a loop
 * (derivedChannels.ts, `cycleIds`) is worth explaining, not omitting.
 */

import React from 'react';

import { LINK_CHANNEL_GROUPS, channelLabel, isDerivedSource, type LinkSource } from '../../core/expr/links';
import type { ChannelId, DerivedChannel } from '../../core/document/types';

export interface LinkSourcePickerProps {
  /** The property being linked, for the title and the "colour allowed" rule. */
  prop?: string;
  /** Whether the raw colour channel can drive this row. Default: `prop === 'color'`. */
  colorAllowed?: boolean;
  /** The source the row reads now, for the pressed state. */
  current?: LinkSource | null;
  /** The user's channels, listed by name (§4.5). */
  channels?: readonly DerivedChannel[];
  /** Ids to show disabled: the channel being edited, and whatever would make a cycle. */
  excludeIds?: readonly string[];
  onPick: (source: LinkSource) => void;
  onClose: () => void;
}

export const LinkSourcePicker: React.FC<LinkSourcePickerProps> = ({
  prop,
  colorAllowed,
  current = null,
  channels = [],
  excludeIds = [],
  onPick,
  onClose,
}) => {
  const takesColor = colorAllowed ?? prop === 'color';
  const excluded = new Set(excludeIds);
  const currentChannel = current && !isDerivedSource(current) ? current.channel : null;
  const currentDerived = current && isDerivedSource(current) ? current.derived : null;

  const pickChannel = (channel: ChannelId): void => onPick({ channel });
  const pickDerived = (id: string): void => onPick({ derived: id });

  return (
    <div className="rework-picker" role="dialog" aria-label={prop ? `Source for ${prop}` : 'Source'}>
      <div className="rework-picker-head">
        <span>{prop ? `Source for ${prop}` : 'Source'}</span>
        <button type="button" className="btn btn-sm" onClick={onClose} title="Close without changing">
          ×
        </button>
      </div>
      {LINK_CHANNEL_GROUPS.map((group) => (
        <div className="rework-picker-group" key={group.group}>
          <span className="rework-picker-title">{group.group}</span>
          <div className="rework-picker-options">
            {group.channels.map((channel) => {
              const disabled = !takesColor && channel === 'color';
              return (
                <button
                  key={channel}
                  type="button"
                  className={`btn btn-sm rework-picker-btn${currentChannel === channel ? ' active' : ''}`}
                  disabled={disabled}
                  title={
                    disabled
                      ? 'A number property cannot read colour directly. Use Brightness of, or link the Color property instead.'
                      : `${channelLabel(channel)} drives ${prop ?? 'this row'}`
                  }
                  onClick={() => pickChannel(channel)}
                >
                  {channelLabel(channel)}
                </button>
              );
            })}
          </div>
        </div>
      ))}

      {channels.length > 0 && (
        <div className="rework-picker-group">
          <span className="rework-picker-title">Your channels</span>
          <div className="rework-picker-options">
            {channels.map((channel) => {
              const disabled = excluded.has(channel.id);
              return (
                <button
                  key={channel.id}
                  type="button"
                  className={`btn btn-sm rework-picker-btn${currentDerived === channel.id ? ' active' : ''}`}
                  disabled={disabled}
                  title={
                    disabled
                      ? `${channel.name} cannot be used here: it reads this row, or it is this row.`
                      : `${channel.name} drives ${prop ?? 'this row'}`
                  }
                  onClick={() => pickDerived(channel.id)}
                >
                  {channel.name}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <p className="rework-hint">
        The default range is set for {prop ?? 'the property'} in its own units. Change it on the row
        after picking.
      </p>
    </div>
  );
};
