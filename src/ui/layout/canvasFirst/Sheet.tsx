/**
 * The settings sheet: a column at the right of the window with every setting.
 * It is not floating: the canvas shrinks beside it, so the artwork is never covered.
 * Its left edge is a divider; its width is kept in localStorage.
 *
 * The tabs follow the order of the work: Source first, because every layer draws
 * from the same image; then Layers, the level that holds the three layer steps —
 * Grid, Content and Drive — which edit the selected layer.
 */

import React, { useRef } from 'react';
import { X } from 'lucide-react';

import { ResizeDivider } from '../workspace/ResizeDivider';
import { SHEET_WIDTH, useStoredWidth } from '../workspace/panelWidth';
import { GridStep } from '../../inspector/steps/GridStep';
import { ContentStep } from '../../inspector/steps/ContentStep';
import { DriveStep } from '../../inspector/steps/DriveStep';
import {
  useSelectedContent,
  useSelectedGrid,
  useTotalContentCount,
} from '../../inspector/layerEdit';
import { SourceSettings } from './SourceViews';
import { LinkedBadge } from './LinkedBadge';
import { StepTitle } from './Popover';
import { closeSheet, openSheet, useShell, type SheetTab } from './uiState';

const TABS: readonly { id: SheetTab; label: string }[] = [
  { id: 'source', label: 'Source' },
  { id: 'grid', label: '1 Grid' },
  { id: 'content', label: '2 Content' },
  { id: 'drive', label: '3 Drive' },
];

function renderBody(tab: SheetTab): React.ReactNode {
  switch (tab) {
    case 'source':
      return <SourceSettings />;
    case 'grid':
      return <GridStep />;
    case 'content':
      return <ContentStep />;
    case 'drive':
      return <DriveStep />;
  }
}

export const Sheet: React.FC = () => {
  const open = useShell((state) => state.sheetOpen);
  const tab = useShell((state) => state.sheetTab);
  const totalContents = useTotalContentCount();
  const selectedContent = useSelectedContent();
  const selectedGrid = useSelectedGrid();
  const [width, setWidth] = useStoredWidth(SHEET_WIDTH);
  const sheetRef = useRef<HTMLElement | null>(null);

  if (!open) return null;

  const contextTitle =
    totalContents > 1 && (tab === 'content' || tab === 'drive')
      ? `${tab === 'content' ? '2 Content' : '3 Drive'} — ${selectedContent.name} on ${selectedGrid.name}`
      : null;

  return (
    <>
      <ResizeDivider
        direction="row"
        label="Resize settings sheet"
        onDrag={(clientX) => {
          // The sheet's right edge is fixed at the window edge, so the width is the distance to it.
          const sheet = sheetRef.current;
          if (!sheet) return;
          setWidth(sheet.getBoundingClientRect().right - clientX);
        }}
        onReset={() => setWidth(SHEET_WIDTH.defaultWidth)}
      />
      <aside ref={sheetRef} className="cf-sheet rework-inspector" style={{ width }}>
        <div className="cf-sheet-head" role="tablist" aria-label="Settings">
          {TABS.map((item) => {
            const selected = item.id === tab;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                className={selected ? 'cf-sheet-tab is-active' : 'cf-sheet-tab'}
                onClick={() => openSheet(item.id)}
              >
                <StepTitle text={item.label} />
                {item.id === 'drive' && <LinkedBadge />}
              </button>
            );
          })}
          <span className="cf-sheet-spacer" />
          <button type="button" className="cf-icon-btn" aria-label="Close settings" title="Close settings" onClick={closeSheet}>
            <X size={14} />
          </button>
        </div>
        <div className="cf-sheet-body rework-inspector-body">
          {contextTitle && <div className="cf-sheet-context">{contextTitle}</div>}
          {renderBody(tab)}
        </div>
      </aside>
    </>
  );
};
