/**
 * The canvas-first shell. The output image fills the window; the tools float over
 * it (top bar, dock, popover). The settings sheet is the only fixed column, and it
 * takes its width from the canvas so the artwork is never covered.
 *
 * While the pointer drags on the canvas, the floating tools hide (`is-interacting`),
 * so they do not get in the way of the artwork. Pointer-downs on a floating tool
 * do not count as a drag.
 */

import React, { useEffect } from 'react';

import { OpenEditorProvider } from '../../inspector/links/chainContext';
import { AccordionProvider } from '../../widgets/CollapsibleSection';
import { useUiState } from '../../store/appStore';
import { Workspace } from '../workspace/Workspace';
import { TopBar } from './TopBar';
import { Dock } from './Dock';
import { Popover } from './Popover';
import { Sheet } from './Sheet';
import { setInteracting, useShell } from './uiState';
import { useShellShortcuts } from './shortcuts';
import './canvasFirst.css';
import '../../styles/darkroom.css';

export const Shell: React.FC = () => {
  const interacting = useShell((state) => state.interacting);
  const message = useUiState((state) => state.message);

  useShellShortcuts();

  // A drag ends wherever the pointer is released.
  useEffect(() => {
    const release = (): void => setInteracting(false);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, []);

  const onCanvasPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    const target = event.target as Element | null;
    if (target?.closest?.('.cf-float')) return;
    setInteracting(true);
  };

  return (
    <OpenEditorProvider>
      <AccordionProvider autoCollapse={false}>
        <div className={interacting ? 'cf-root is-interacting' : 'cf-root'}>
          <div className="cf-body">
            <div className="cf-canvas" onPointerDown={onCanvasPointerDown}>
              <Workspace />
              {message && (
                <p className="cf-alert rework-alert" role="status">
                  {message}
                </p>
              )}
              <TopBar />
              <Dock />
              <Popover />
            </div>
            <Sheet />
          </div>
        </div>
      </AccordionProvider>
    </OpenEditorProvider>
  );
};
