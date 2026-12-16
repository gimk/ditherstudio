/**
 * A floating dropdown layer, anchored to the element that opened it.
 *
 * It renders in a portal on top of everything, so opening it never moves the
 * content around it and no panel can clip it. It opens below the anchor, or
 * above it when there is more room there, and stays inside the window. It
 * follows the anchor when a panel scrolls, and closes on a pointerdown outside
 * it and outside the anchor (a click on the anchor is left to its own toggle).
 */

import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const GAP = 4;
const MARGIN = 8;
const MIN_WIDTH = 260;

interface Place {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  above: boolean;
}

function place(anchor: HTMLElement, minWidth: number): Place {
  const box = anchor.getBoundingClientRect();
  const viewW = window.innerWidth;
  const viewH = window.innerHeight;
  const width = Math.min(Math.max(box.width, minWidth), viewW - 2 * MARGIN);
  const left = Math.min(Math.max(MARGIN, box.left), viewW - MARGIN - width);
  const below = viewH - box.bottom - GAP - MARGIN;
  const aboveRoom = box.top - GAP - MARGIN;
  const above = below < 220 && aboveRoom > below;
  return {
    left,
    width,
    above,
    top: above ? box.top - GAP : box.bottom + GAP,
    maxHeight: Math.max(120, above ? aboveRoom : below),
  };
}

export const Dropdown: React.FC<{
  /** The element the dropdown hangs from: usually the button that opened it. */
  anchor: HTMLElement | null;
  onClose: () => void;
  minWidth?: number;
  children: React.ReactNode;
}> = ({ anchor, onClose, minWidth = MIN_WIDTH, children }) => {
  const ref = useRef<HTMLDivElement>(null);
  // Placed on the first render, not after it: a hidden layer cannot take focus,
  // and the picker inside focuses its search box as soon as it mounts.
  const [pos, setPos] = useState<Place | null>(() => (anchor ? place(anchor, minWidth) : null));
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    if (!anchor) return;
    let frame = 0;
    const update = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!anchor.isConnected) {
          closeRef.current();
          return;
        }
        setPos(place(anchor, minWidth));
      });
    };
    setPos(place(anchor, minWidth));
    const onDown = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (ref.current?.contains(target) || anchor.contains(target)) return;
      closeRef.current();
    };
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    window.addEventListener('pointerdown', onDown, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [anchor, minWidth]);

  if (!anchor) return null;

  return createPortal(
    <div
      ref={ref}
      className={`ui-dropdown${pos?.above ? ' is-above' : ''}`}
      style={
        pos
          ? {
              left: pos.left,
              top: pos.top,
              width: pos.width,
              maxHeight: pos.maxHeight,
              transform: pos.above ? 'translateY(-100%)' : undefined,
            }
          : { visibility: 'hidden' }
      }
      // Keys and clicks bubble through a portal to the React parents (a step card
      // deletes itself on Backspace): keep them here.
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  );
};
