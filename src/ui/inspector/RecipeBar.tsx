/**
 * Looks grid: the recipes that reproduce a known look, one click each.
 *
 * Small cards in two columns (three when the grid is wider than 520 px). The
 * shell shows it in a popover; it takes no wrapper of its own.
 *
 * Each card is one `update`, so it is one undo step, and it writes both the
 * layer and the canvas background — a halftone on a black canvas is not the look.
 */

import React, { useEffect, useRef, useState } from 'react';

import { useSelectedContentId, useUpdateProject } from './layerEdit';
import { RECIPES } from './recipes';

/** Grid width above which the looks take three columns. */
const WIDE_PANEL_PX = 520;

export interface LooksGridProps {
  /** Called after a look is applied, so the host can close its popover. */
  onPicked?: () => void;
}

export const LooksGrid: React.FC<LooksGridProps> = ({ onPicked }) => {
  const update = useUpdateProject();
  const selectedContentId = useSelectedContentId();
  const boxRef = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);

  useEffect(() => {
    const element = boxRef.current;
    if (!element) return;
    const measure = () => setWide(element.clientWidth > WIDE_PANEL_PX);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="look-strip" ref={boxRef}>
      <div className="look-grid" style={{ gridTemplateColumns: `repeat(${wide ? 3 : 2}, minmax(0, 1fr))` }}>
        {RECIPES.map((recipe) => (
          <button
            key={recipe.id}
            type="button"
            className="look-card"
            title={recipe.description}
            onClick={() => {
              update((project) => recipe.apply(project, selectedContentId));
              onPicked?.();
            }}
          >
            <span className="look-card-name">{recipe.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
};
