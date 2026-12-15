/**
 * Recipes bar (§0 table, §12 Phase 1 milestone): the three looks the whole
 * pipeline is built to reproduce, one click each.
 *
 * Each button is one `update`, so it is one undo step, and it writes both the
 * layer and the canvas background — a halftone on a black canvas is not the look.
 */

import React from 'react';

import { CollapsibleSection } from '../widgets/CollapsibleSection';
import { useUpdateProject } from './layerEdit';
import { RECIPES } from './recipes';

export const RecipeBar: React.FC = () => {
  const update = useUpdateProject();

  return (
    <CollapsibleSection
      title="Recipes"
      persistKey="rework-recipes"
      defaultOpen
      badge={`${RECIPES.length}`}
    >
      <div className="rework-recipes">
        {RECIPES.map((recipe) => (
          <button
            key={recipe.id}
            type="button"
            className="btn btn-sm rework-recipe-btn"
            title={recipe.description}
            onClick={() => update(recipe.apply)}
          >
            <span className="rework-recipe-label">{recipe.label}</span>
            <span className="rework-recipe-desc">{recipe.description}</span>
          </button>
        ))}
      </div>
    </CollapsibleSection>
  );
};
