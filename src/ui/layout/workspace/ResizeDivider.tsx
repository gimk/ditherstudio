/**
 * A draggable divider between two sides. It only reports pointer positions; the
 * owner decides what they mean (a split ratio, a panel width).
 *
 * Pointer capture keeps the drag alive when the pointer leaves the 6 px bar.
 * Double-click calls `onReset`.
 */

import React, { useState } from 'react';

/** Thickness of a divider, in px. Owners subtract it when they measure a split. */
export const DIVIDER_PX = 6;

export interface ResizeDividerProps {
  /** 'row': the two sides sit side by side, so the bar is vertical (col-resize). */
  direction: 'row' | 'column';
  /** Accessible name, e.g. "Resize panels". */
  label: string;
  /** Called on every pointer move while dragging, with viewport coordinates. */
  onDrag: (clientX: number, clientY: number) => void;
  onReset?: () => void;
  title?: string;
}

export const ResizeDivider: React.FC<ResizeDividerProps> = ({ direction, label, onDrag, onReset, title }) => {
  const [dragging, setDragging] = useState(false);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    onDrag(event.clientX, event.clientY);
  };

  const endDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
  };

  const classes = ['ws-divider', direction === 'row' ? 'ws-divider-row' : 'ws-divider-column'];
  if (dragging) classes.push('is-dragging');

  return (
    <div
      role="separator"
      aria-orientation={direction === 'row' ? 'vertical' : 'horizontal'}
      aria-label={label}
      title={title ?? 'Drag to resize. Double-click to reset.'}
      className={classes.join(' ')}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={onReset}
    />
  );
};
