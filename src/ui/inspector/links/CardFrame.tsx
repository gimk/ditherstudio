/**
 * The frame every card shares: icon, name, hover tools, body, mini histogram and a
 * plain-language error line. A card is focusable; the heat map follows hover and
 * focus (§6). The keyboard acts only when the card itself has focus, so typing in a
 * number field never deletes the step.
 */

import React, { useRef } from 'react';
import { GripVertical, X } from 'lucide-react';

import { setHoverAnchor, useChainEditor } from './chainContext';
import { MiniHistogram } from './MiniHistogram';

export interface CardFrameProps {
  /** Inspection key of this card: 'src', a step uid, 'out'. */
  cardKey: string;
  icon: React.ReactNode;
  /** The name, usually a plain string; a source card passes a button. */
  title: React.ReactNode;
  className?: string;
  disabled?: boolean;
  /** Draw the histogram (output cards of derived channels, for example, do not). */
  histogram?: boolean;
  /** Draw another card's histogram (the output card shows what goes into it). */
  histogramKey?: string;
  /** Labels under the two ends of the histogram. */
  axis?: [string, string];
  /** What the histogram counts, between the two end labels. */
  caption?: string;
  /** Present on step cards only. */
  tools?: {
    onToggle: () => void;
    onRemove: () => void;
    dragHandle: React.ReactNode;
  };
  /** Extra header controls, right-aligned (collapse, …). */
  headerExtra?: React.ReactNode;
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  dropClass?: string;
  onDragOver?: (event: React.DragEvent<HTMLDivElement>) => void;
  onDrop?: (event: React.DragEvent<HTMLDivElement>) => void;
  onDragLeave?: () => void;
  uid?: string;
  children?: React.ReactNode;
}

export const CardFrame: React.FC<CardFrameProps> = ({
  cardKey,
  icon,
  title,
  className = '',
  disabled = false,
  histogram = true,
  histogramKey,
  axis,
  caption,
  tools,
  headerExtra,
  onKeyDown,
  dropClass = '',
  onDragOver,
  onDrop,
  onDragLeave,
  uid,
  children,
}) => {
  const editor = useChainEditor();
  const error = editor.error(cardKey);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // Hover (or focus) on: the heat map follows the key, and the pop-up anchors to
  // this card's root. Both go out together, so they can never disagree.
  const hoverOn = (): void => {
    const element = rootRef.current;
    editor.setHover(cardKey, element);
    setHoverAnchor(element ? { key: cardKey, element } : null);
  };
  const hoverOff = (): void => {
    editor.setHover(null, null);
    setHoverAnchor(null);
  };

  return (
    <div
      ref={rootRef}
      className={`rl-card${disabled ? ' is-disabled' : ''}${error ? ' has-error' : ''}${dropClass ? ` ${dropClass}` : ''} ${className}`}
      tabIndex={0}
      data-card-key={cardKey}
      data-card-uid={uid}
      onMouseEnter={hoverOn}
      onMouseLeave={hoverOff}
      onFocus={hoverOn}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hoverOff();
      }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget) onKeyDown?.(event);
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragLeave={onDragLeave}
    >
      <div className="rl-card-head">
        {tools && <span className="rl-handle">{tools.dragHandle}</span>}
        <span className="rl-card-icon">{icon}</span>
        <span className="rl-card-title">{title}</span>
        {headerExtra}
        {tools && (
          <span className="rl-card-tools">
            <button
              type="button"
              role="switch"
              aria-checked={!disabled}
              className={`rl-step-switch${disabled ? '' : ' is-on'}`}
              title={disabled ? 'Off: this step is skipped. Click to turn it on.' : 'On. Click to skip this step and compare.'}
              aria-label="Step on"
              onClick={tools.onToggle}
            >
              <span className="rl-step-switch-knob" aria-hidden />
            </button>
            <button
              type="button"
              className="rl-tool"
              title="Remove this step"
              aria-label="Remove step"
              onClick={tools.onRemove}
            >
              <X size={12} />
            </button>
          </span>
        )}
      </div>
      {children && <div className="rl-card-body">{children}</div>}
      {histogram && (
        <MiniHistogram summary={editor.histogram(histogramKey ?? cardKey)} dim={disabled} axis={axis} caption={caption} />
      )}
      {error && (
        <p className="rl-card-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
};

export const DragGlyph: React.FC = () => <GripVertical size={12} aria-hidden />;
