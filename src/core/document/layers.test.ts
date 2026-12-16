import { describe, expect, it } from 'vitest';

import { createDefaultProject } from './defaults';
import {
  deleteLayer,
  duplicateLayer,
  MAX_LAYERS,
  moveLayer,
  renameLayer,
  resolveLayerGrid,
  setLayerBlend,
  setLayerGridFrom,
  setLayerOpacity,
  toggleLayerVisibility,
} from './layers';

describe('layer operations', () => {
  it('duplicates a layer above the source with a new id and copy name, up to MAX_LAYERS', () => {
    let project = createDefaultProject();
    const firstId = project.layers[0].id;
    const dup = duplicateLayer(project, firstId);
    expect(dup).not.toBeNull();
    project = dup!.project;
    expect(project.layers).toHaveLength(2);
    expect(project.layers[1].id).toBe(dup!.addedId);
    expect(project.layers[1].id).not.toBe(firstId);
    expect(project.layers[1].name).toBe('Layer 1 copy');

    while (project.layers.length < MAX_LAYERS) {
      const next = duplicateLayer(project, project.layers[0].id);
      expect(next).not.toBeNull();
      project = next!.project;
    }
    expect(project.layers).toHaveLength(MAX_LAYERS);
    expect(duplicateLayer(project, project.layers[0].id)).toBeNull();
  });

  it('deletes a layer, selects its neighbour, and clears gridFrom pointing to it', () => {
    const base = createDefaultProject();
    const l1 = base.layers[0].id;
    const l2res = duplicateLayer(base, l1)!;
    const l2 = l2res.addedId;
    const l3res = duplicateLayer(l2res.project, l2)!;
    const l3 = l3res.addedId;
    let project = setLayerGridFrom(l3res.project, l3, l2);
    expect(project.layers[2].gridFrom).toBe(l2);

    const delMid = deleteLayer(project, l2)!;
    expect(delMid.nextSelectedId).toBe(l3);
    expect(delMid.project.layers).toHaveLength(2);
    expect(delMid.project.layers[1].gridFrom).toBeUndefined();

    const delTop = deleteLayer(delMid.project, l3)!;
    expect(delTop.nextSelectedId).toBe(l1);
    expect(delTop.project.layers).toHaveLength(1);

    expect(deleteLayer(delTop.project, l1)).toBeNull();
  });

  it('moves, renames, toggles visibility, and sets opacity, blend, and gridFrom', () => {
    const base = createDefaultProject();
    const l1 = base.layers[0].id;
    const { project: two, addedId: l2 } = duplicateLayer(base, l1)!;

    const moved = moveLayer(two, l1, 'up');
    expect(moved.layers.map((l) => l.id)).toEqual([l2, l1]);
    expect(moveLayer(moved, l1, 'up').layers.map((l) => l.id)).toEqual([l2, l1]);

    const movedDown = moveLayer(moved, l1, 'down');
    expect(movedDown.layers.map((l) => l.id)).toEqual([l1, l2]);

    const renamed = renameLayer(two, l2, '  Top  ');
    expect(renamed.layers[1].name).toBe('Top');
    expect(renameLayer(renamed, l2, '   ').layers[1].name).toBe('Top');

    const hidden = toggleLayerVisibility(two, l1);
    expect(hidden.layers[0].visible).toBe(false);

    const faded = setLayerOpacity(two, l1, 0.4);
    expect(faded.layers[0].opacity).toBe(0.4);
    expect(setLayerOpacity(two, l1, 2).layers[0].opacity).toBe(1);

    const blended = setLayerBlend(two, l2, 'multiply');
    expect(blended.layers[1].blend).toBe('multiply');

    const withCols = {
      ...two,
      layers: [
        { ...two.layers[0], grid: { ...two.layers[0].grid, columns: 42 } },
        { ...two.layers[1], grid: { ...two.layers[1].grid, columns: 99 } },
      ],
    };
    const shared = setLayerGridFrom(withCols, l2, l1);
    expect(shared.layers[1].gridFrom).toBe(l1);
    expect(resolveLayerGrid(shared.layers, shared.layers[1])).toEqual(shared.layers[0].grid);
  });
});
