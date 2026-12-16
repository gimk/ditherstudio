import { describe, expect, it } from 'vitest';

import { createDefaultProject, DEFAULT_GRID_COMMON } from './defaults';
import {
  addContent,
  addGrid,
  countContents,
  deleteContent,
  deleteGrid,
  duplicateContent,
  MAX_CONTENTS,
  moveContent,
  moveGrid,
  renameContent,
  renameGrid,
  setContentBlend,
  setContentOpacity,
  toggleContentVisible,
  toggleGridVisible,
} from './layers';

describe('grid stack operations', () => {
  it('adds a grid copying the selected grid spec and content, up to MAX_CONTENTS', () => {
    let project = createDefaultProject();
    project = {
      ...project,
      grids: [
        {
          ...project.grids[0],
          grid: { preset: 'square', columns: 42, ...DEFAULT_GRID_COMMON },
          sampling: { mode: 'center' },
        },
      ],
    };
    const firstContentId = project.grids[0].contents[0].id;
    const added = addGrid(project, firstContentId);
    expect(added).not.toBeNull();
    project = added!.project;

    expect(project.grids).toHaveLength(2);
    expect(project.grids[1].name).toBe('Grid 2');
    expect(project.grids[1].grid).toMatchObject({ columns: 42 });
    expect(project.grids[1].sampling).toEqual({ mode: 'center' });
    expect(project.grids[1].contents).toHaveLength(1);
    expect(project.grids[1].contents[0].id).toBe(added!.addedId);
    expect(project.grids[1].contents[0].id).not.toBe(firstContentId);

    while (countContents(project) < MAX_CONTENTS) {
      const next = addGrid(project, added!.addedId);
      expect(next).not.toBeNull();
      project = next!.project;
    }
    expect(countContents(project)).toBe(MAX_CONTENTS);
    expect(addGrid(project, added!.addedId)).toBeNull();
  });

  it('adds and duplicates content in a grid up to MAX_CONTENTS', () => {
    let project = createDefaultProject();
    const gridId = project.grids[0].id;
    const c1 = project.grids[0].contents[0].id;

    const added = addContent(project, gridId, c1);
    expect(added).not.toBeNull();
    project = added!.project;
    expect(project.grids[0].contents).toHaveLength(2);
    expect(project.grids[0].contents[1].id).toBe(added!.addedId);

    const dup = duplicateContent(project, c1);
    expect(dup).not.toBeNull();
    project = dup!.project;
    expect(project.grids[0].contents.map((c) => c.id)).toEqual([c1, dup!.addedId, added!.addedId]);
    expect(project.grids[0].contents[1].name).toBe('Content 1 copy');

    while (countContents(project) < MAX_CONTENTS) {
      const next = duplicateContent(project, c1);
      expect(next).not.toBeNull();
      project = next!.project;
    }
    expect(duplicateContent(project, c1)).toBeNull();
    expect(addContent(project, gridId, c1)).toBeNull();
  });

  it('deletes content, removes empty grid, and refuses to delete the last content', () => {
    const base = createDefaultProject();
    const c1 = base.grids[0].contents[0].id;
    const g2Res = addGrid(base, c1)!;
    const c2 = g2Res.addedId;
    const c3Res = duplicateContent(g2Res.project, c2)!;
    const c3 = c3Res.addedId;

    const delC2 = deleteContent(c3Res.project, c2)!;
    expect(delC2.nextSelectedId).toBe(c3);
    expect(delC2.project.grids).toHaveLength(2);
    expect(delC2.project.grids[1].contents.map((c) => c.id)).toEqual([c3]);

    // Deleting the last content of Grid 2 deletes Grid 2.
    const delC3 = deleteContent(delC2.project, c3)!;
    expect(delC3.project.grids).toHaveLength(1);
    expect(delC3.nextSelectedId).toBe(c1);

    // Refused for the very last content of the project.
    expect(deleteContent(delC3.project, c1)).toBeNull();
  });

  it('deletes a grid and refuses to delete the last grid', () => {
    const base = createDefaultProject();
    const g1 = base.grids[0].id;
    const c1 = base.grids[0].contents[0].id;
    expect(deleteGrid(base, g1)).toBeNull();

    const g2Res = addGrid(base, c1)!;
    const g2 = g2Res.project.grids[1].id;
    const del = deleteGrid(g2Res.project, g2)!;
    expect(del.project.grids).toHaveLength(1);
    expect(del.nextSelectedId).toBe(c1);
  });

  it('moves grids and moves content within or across grids', () => {
    const base = createDefaultProject();
    const c1 = base.grids[0].contents[0].id;
    const g1 = base.grids[0].id;
    const g2Res = addGrid(base, c1)!;
    const c2 = g2Res.addedId;
    const g2 = g2Res.project.grids[1].id;
    const c3Res = duplicateContent(g2Res.project, c2)!;
    const c3 = c3Res.addedId;

    const reorderedGrids = moveGrid(c3Res.project, g1, 1);
    expect(reorderedGrids.grids.map((g) => g.id)).toEqual([g2, g1]);

    // Reorder within g2
    const within = moveContent(c3Res.project, c2, g2, 1);
    expect(within.grids[1].contents.map((c) => c.id)).toEqual([c3, c2]);

    // Move c2 from g2 into g1
    const across = moveContent(within, c2, g1, 0);
    expect(across.grids[0].contents.map((c) => c.id)).toEqual([c2, c1]);
    expect(across.grids[1].contents.map((c) => c.id)).toEqual([c3]);

    // Moving the last content out of g2 removes g2
    const emptied = moveContent(across, c3, g1, 2);
    expect(emptied.grids).toHaveLength(1);
    expect(emptied.grids[0].contents.map((c) => c.id)).toEqual([c2, c1, c3]);
  });

  it('renames, toggles visibility, and sets opacity and blend', () => {
    const base = createDefaultProject();
    const g1 = base.grids[0].id;
    const c1 = base.grids[0].contents[0].id;

    expect(renameGrid(base, g1, '  Halftone  ').grids[0].name).toBe('Halftone');
    expect(renameGrid(base, g1, '   ').grids[0].name).toBe('Grid 1');

    expect(renameContent(base, c1, '  Dots  ').grids[0].contents[0].name).toBe('Dots');
    expect(renameContent(base, c1, '   ').grids[0].contents[0].name).toBe('Content 1');

    expect(toggleGridVisible(base, g1).grids[0].visible).toBe(false);
    expect(toggleContentVisible(base, c1).grids[0].contents[0].visible).toBe(false);

    expect(setContentOpacity(base, c1, 0.4).grids[0].contents[0].opacity).toBe(0.4);
    expect(setContentOpacity(base, c1, 2).grids[0].contents[0].opacity).toBe(1);

    expect(setContentBlend(base, c1, 'multiply').grids[0].contents[0].blend).toBe('multiply');
  });
});
