/**
 * The Level 1 source picker (§6): plain names, grouped, one click to link.
 *
 * A popover rather than a modal: the row it belongs to stays visible, so picking a
 * source is one gesture and the preview behind it never leaves the screen.
 */

import React from 'react';

import { LINK_CHANNEL_GROUPS, channelLabel } from '../../core/expr/links';
import type { ChannelId, PropertyId } from '../../core/document/types';

export const LinkSourcePicker: React.FC<{
  prop: PropertyId;
  /** Channels this property can take: number properties cannot read `color` alone. */
  current: ChannelId | null;
  onPick: (channel: ChannelId) => void;
  onClose: () => void;
}> = ({ prop, current, onPick, onClose }) => {
  const colorProperty = prop === 'color';

  return (
    <div className="rework-picker" role="dialog" aria-label={`Source for ${prop}`}>
      <div className="rework-picker-head">
        <span>Source for {prop}</span>
        <button type="button" className="btn btn-sm" onClick={onClose} title="Close without changing">
          ×
        </button>
      </div>
      {LINK_CHANNEL_GROUPS.map((group) => (
        <div className="rework-picker-group" key={group.group}>
          <span className="rework-picker-title">{group.group}</span>
          <div className="rework-picker-options">
            {group.channels.map((channel) => {
              const disabled = !colorProperty && channel === 'color';
              return (
                <button
                  key={channel}
                  type="button"
                  className={`btn btn-sm rework-picker-btn${current === channel ? ' active' : ''}`}
                  disabled={disabled}
                  title={
                    disabled
                      ? 'A number property cannot read colour directly. Use Brightness of, or link the Color property instead.'
                      : `${channelLabel(channel)} drives ${prop}`
                  }
                  onClick={() => onPick(channel)}
                >
                  {channelLabel(channel)}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      <p className="rework-hint">
        The default range is set for {prop} in its own units. Change it on the row after picking.
      </p>
    </div>
  );
};
