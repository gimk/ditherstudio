/**
 * The popover above the dock: one tool at a time, centred on its dock button.
 *
 * It closes on a pointerdown outside it and outside the dock. A pointerdown in the
 * hover preview pop-up or in a native select does not close it. Escape is handled
 * by the shell shortcuts (shortcuts.ts), so it is not repeated here: two listeners
 * would both act on one key press.
 */

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, X } from 'lucide-react';

import { GridStep } from '../../inspector/steps/GridStep';
import { ContentStep } from '../../inspector/steps/ContentStep';
import { DriveStep } from '../../inspector/steps/DriveStep';
import {
  useSelectedContent,
  useSelectedGrid,
  useTotalContentCount,
} from '../../inspector/layerEdit';
import { LooksGrid } from '../../inspector/RecipeBar';
import { LinkedBadge } from './LinkedBadge';
import { SourceQuick } from './SourceViews';
import { closePopover, openSheet, useShell, type PopoverId } from './uiState';

const POPOVER_WIDTH = 380;
const WINDOW_MARGIN = 8;
const DOCK_GAP = 12;

const TITLES: Record<PopoverId, string> = {
  source: 'Source',
  grid: '1 Grid',
  content: '2 Content',
  drive: '3 Drive',
  looks: 'Looks',
};

interface Place {
  /** Viewport x of the centre of the popover. */
  left: number;
  /** Distance from the bottom of the window to the popover's bottom edge. */
  bottom: number;
}

function renderBody(id: PopoverId): React.ReactNode {
  switch (id) {
    case 'source':
      return <SourceQuick />;
    case 'grid':
      return <GridStep compact />;
    case 'content':
      return <ContentStep compact />;
    case 'drive':
      return <DriveStep compact />;
    case 'looks':
      return <LooksGrid onPicked={closePopover} />;
  }
}

/** Where the popover goes: above the dock button, centred on it, inside the window. */
function placeAbove(id: PopoverId): Place | null {
  const button = document.querySelector<HTMLElement>(`[data-popover-id="${id}"]`);
  if (!button) return null;
  const rect = button.getBoundingClientRect();
  const width = Math.min(POPOVER_WIDTH, window.innerWidth - 2 * WINDOW_MARGIN);
  const centre = rect.left + rect.width / 2;
  const low = WINDOW_MARGIN + width / 2;
  const high = window.innerWidth - WINDOW_MARGIN - width / 2;
  return {
    left: Math.min(Math.max(centre, low), high),
    bottom: window.innerHeight - rect.top + DOCK_GAP,
  };
}

/** "1 Grid" → a dim step number, then the name. */
export const StepTitle: React.FC<{ text: string }> = ({ text }) => {
  const match = /^(\d) (.+)$/.exec(text);
  if (!match) return <>{text}</>;
  return (
    <>
      <span className="cf-step-num">{match[1]}</span>
      {match[2]}
    </>
  );
};

export const Popover: React.FC = () => {
  const popover = useShell((state) => state.popover);
  const totalContents = useTotalContentCount();
  const selectedContent = useSelectedContent();
  const selectedGrid = useSelectedGrid();
  const ref = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState<Place | null>(null);

  // Measure before paint, and again when the window changes size.
  useLayoutEffect(() => {
    if (popover === null) return;
    const update = (): void => setPlace(placeAbove(popover));
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [popover]);

  // Close on a pointerdown outside the popover and outside the dock.
  useEffect(() => {
    if (popover === null) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Element | null;
      if (!target || !target.closest) return;
      if (ref.current?.contains(target)) return;
      if (target.closest('.cf-dock')) return;
      if (target.closest('.rework-hover-preview')) return;
      if (target.closest('.ui-dropdown')) return;
      if (target.closest('select, option')) return;
      closePopover();
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [popover]);

  if (popover === null) return null;

  const baseTitle = TITLES[popover];
  const title =
    totalContents > 1 && (popover === 'content' || popover === 'drive')
      ? `${baseTitle} — ${selectedContent.name} on ${selectedGrid.name}`
      : baseTitle;

  return (
    <div
      ref={ref}
      className="cf-popover cf-float rework-inspector"
      role="dialog"
      aria-label={title}
      style={place ? { left: place.left, bottom: place.bottom } : { visibility: 'hidden' }}
    >
      <div className="cf-popover-head">
        <span className="cf-popover-title">
          <StepTitle text={title} />
          {popover === 'drive' && <LinkedBadge verbose />}
        </span>
        <button type="button" className="cf-icon-btn" aria-label="Close" title="Close (Esc)" onClick={closePopover}>
          <X size={14} />
        </button>
      </div>
      <div className="cf-popover-body rework-inspector-body">{renderBody(popover)}</div>
      {popover !== 'looks' && (
        <div className="cf-popover-foot">
          <button type="button" className="cf-link-btn" onClick={() => openSheet(popover)}>
            All {TITLES[popover].replace(/^\d /, '').toLowerCase()} settings
            <ArrowRight size={12} />
          </button>
        </div>
      )}
    </div>
  );
};
