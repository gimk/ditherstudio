import { describe, expect, it } from 'vitest';

import { createHistory } from './history';
import { createDefaultProject } from './defaults';
import type { Project } from './types';

function withOpacity(project: Project, opacity: number): Project {
  const [grid, ...restGrids] = project.grids;
  const [content, ...restContents] = grid.contents;
  return {
    ...project,
    grids: [{ ...grid, contents: [{ ...content, opacity }, ...restContents] }, ...restGrids],
  };
}

function withWidth(project: Project, width: number): Project {
  return { ...project, canvas: { ...project.canvas, width } };
}

describe('history', () => {
  it('starts with no undo or redo', () => {
    const history = createHistory(createDefaultProject());
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);
    expect(history.undo()).toBe(false);
    expect(history.redo()).toBe(false);
  });

  it('undoes and redoes a commit', () => {
    const initial = createDefaultProject();
    const history = createHistory(initial);

    const next = withWidth(initial, 1920);
    history.commit(next);
    expect(history.present()).toBe(next);
    expect(history.canUndo()).toBe(true);

    history.undo();
    expect(history.present()).toEqual(initial);
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(true);

    history.redo();
    expect(history.present()).toEqual(next);
    expect(history.canRedo()).toBe(false);
    expect(history.canUndo()).toBe(true);
  });

  it('walks several steps back and forth', () => {
    const a = createDefaultProject();
    const b = withWidth(a, 1000);
    const c = withWidth(b, 1000);
    const d = withOpacity(c, 0.25);

    const history = createHistory(a);
    history.commit(b);
    history.commit(d);

    history.undo();
    expect(history.present()).toEqual(b);
    history.undo();
    expect(history.present()).toEqual(a);
    history.undo();
    expect(history.present()).toEqual(a);

    history.redo();
    expect(history.present()).toEqual(b);
    history.redo();
    expect(history.present()).toEqual(d);
  });

  it('merges commits that share a coalesce key into one undo step', () => {
    const initial = createDefaultProject();
    const history = createHistory(initial);

    for (let i = 1; i <= 10; i += 1) {
      history.commit(withOpacity(history.present(), i / 20), { coalesceKey: 'opacity-slider' });
    }
    expect(history.present().grids[0].contents[0].opacity).toBeCloseTo(0.5);

    history.undo();
    expect(history.present()).toEqual(initial);
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(true);

    history.redo();
    expect(history.present().grids[0].contents[0].opacity).toBeCloseTo(0.5);
  });

  it('starts a new step when the key changes or disappears', () => {
    const initial = createDefaultProject();
    const history = createHistory(initial);

    history.commit(withOpacity(initial, 0.4), { coalesceKey: 'a' });
    history.commit(withWidth(withOpacity(initial, 0.5), 900), { coalesceKey: 'b' });
    history.commit(withWidth(withOpacity(initial, 0.6), 901));

    history.undo();
    expect(history.present().canvas.width).toBe(900);
    history.undo();
    expect(history.present().grids[0].contents[0].opacity).toBeCloseTo(0.4);
    history.undo();
    expect(history.present()).toEqual(initial);
  });

  it('ends coalescing on demand', () => {
    const initial = createDefaultProject();
    const history = createHistory(initial);

    history.commit(withOpacity(initial, 0.3), { coalesceKey: 'drag' });
    history.endCoalesce();
    history.commit(withOpacity(history.present(), 0.6), { coalesceKey: 'drag' });

    history.undo();
    expect(history.present().grids[0].contents[0].opacity).toBeCloseTo(0.3);
    history.undo();
    expect(history.present()).toEqual(initial);
  });

  it('ignores a commit that changes nothing', () => {
    const initial = createDefaultProject();
    const history = createHistory(initial);

    expect(history.commit(initial)).toBe(false);
    expect(history.commit(withWidth(initial, 1920))).toBe(true);
    expect(history.canUndo()).toBe(true);

    // Same content, new object: still nothing to record, and the redo stack stays.
    history.undo();
    expect(history.canRedo()).toBe(true);
    expect(history.commit(withWidth(initial, 1920))).toBe(true);
  });

  it('does not record a no-op edit as an undo step', () => {
    const initial = createDefaultProject();
    const history = createHistory(initial);
    const copy: Project = { ...initial, canvas: { ...initial.canvas } };

    expect(history.commit(copy)).toBe(false);
    expect(history.canUndo()).toBe(false);
    expect(history.present()).toBe(initial);
  });

  it('clears the redo stack on a new commit', () => {
    const initial = createDefaultProject();
    const history = createHistory(initial);

    history.commit(withWidth(initial, 1000));
    history.undo();
    expect(history.canRedo()).toBe(true);

    history.commit(withOpacity(history.present(), 0.5));
    expect(history.canRedo()).toBe(false);
  });

  it('respects the limit', () => {
    const initial = createDefaultProject();
    const history = createHistory(initial, { limit: 3 });

    let project = initial;
    const versions: Project[] = [];
    for (let i = 1; i <= 6; i += 1) {
      project = withWidth(project, 1000 + i);
      versions.push(project);
      history.commit(project);
    }

    let undos = 0;
    while (history.canUndo()) {
      history.undo();
      undos += 1;
    }
    expect(undos).toBe(3);
    // Three steps back from the last version: the one just before the kept window.
    expect(history.present()).toEqual(versions[2]);
  });

  it('keeps patch-level history: undo restores values from the inverse, not a copy', () => {
    const initial = createDefaultProject();
    const history = createHistory(initial);
    const next = withOpacity(initial, 0.25);

    history.commit(next);
    history.undo();
    expect(history.present()).toEqual(initial);
    expect(history.present().grids[0].contents[0].opacity).toBe(1);
    expect(history.present()).not.toBe(next);
  });
});
