/**
 * Pure grid-stack and content operations on a Project document.
 *
 * `grids[0]` is the bottom grid; `grids[grids.length - 1]` is the top.
 * Inside each grid, `contents[0]` is the bottom content and `contents[contents.length - 1]`
 * is the top. Every function returns a new Project without mutating the input.
 */

import { MAX_CONTENTS, newId } from './defaults';
import type { BlendMode, ContentLayer, GridLayer, GridSpec, Project } from './types';

export { MAX_CONTENTS };

export interface ContentLocation {
  grid: GridLayer;
  gridIndex: number;
  content: ContentLayer;
  contentIndex: number;
}

export function countContents(project: Project): number {
  let total = 0;
  for (const grid of project.grids) total += grid.contents.length;
  return total;
}

export function findContent(project: Project, contentId: string): ContentLocation | null {
  for (let gridIndex = 0; gridIndex < project.grids.length; gridIndex += 1) {
    const grid = project.grids[gridIndex];
    const contentIndex = grid.contents.findIndex((c) => c.id === contentId);
    if (contentIndex >= 0) {
      return { grid, gridIndex, content: grid.contents[contentIndex], contentIndex };
    }
  }
  return null;
}

/** Default selection: the top content of the top grid. */
export function defaultSelectedContentId(project: Project): string {
  const topGrid = project.grids[project.grids.length - 1];
  return topGrid.contents[topGrid.contents.length - 1].id;
}

function cloneGridSpec(spec: GridSpec): GridSpec {
  const copy = { ...spec, offset: { ...spec.offset } };
  if (copy.preset === 'radial') copy.center = { ...copy.center };
  return copy;
}

export function cloneContent(source: ContentLayer, id: string, name: string): ContentLayer {
  const content =
    source.content.type === 'shapeSet'
      ? { ...source.content, shapes: [...source.content.shapes] }
      : source.content.type === 'glyphs'
        ? { ...source.content, font: { ...source.content.font } }
        : { ...source.content };
  return {
    ...source,
    id,
    name,
    content,
    props: { ...source.props },
    order: { ...source.order },
  };
}

function nextGridName(grids: readonly GridLayer[]): string {
  const used = new Set(grids.map((g) => g.name));
  let n = grids.length + 1;
  while (used.has(`Grid ${n}`)) n += 1;
  return `Grid ${n}`;
}

/**
 * Adds a new grid above the selected content's grid (copying its grid spec and
 * sampling, holding a copy of the selected content).
 * Returns null if `MAX_CONTENTS` is already reached.
 */
export function addGrid(
  project: Project,
  selectedContentId?: string,
): { project: Project; addedId: string } | null {
  if (countContents(project) >= MAX_CONTENTS) return null;
  const loc =
    (selectedContentId ? findContent(project, selectedContentId) : null) ??
    findContent(project, defaultSelectedContentId(project));
  if (!loc) return null;

  const addedId = newId();
  const newGrid: GridLayer = {
    id: newId(),
    name: nextGridName(project.grids),
    visible: true,
    grid: cloneGridSpec(loc.grid.grid),
    sampling: { ...loc.grid.sampling },
    contents: [cloneContent(loc.content, addedId, loc.content.name)],
  };

  const grids = [
    ...project.grids.slice(0, loc.gridIndex + 1),
    newGrid,
    ...project.grids.slice(loc.gridIndex + 1),
  ];
  return { project: { ...project, grids }, addedId };
}

/**
 * Adds a copy of the selected content (or the grid's top content) into `gridId`.
 * If the selected content lives in `gridId`, the copy is placed right above it;
 * otherwise at the top of `gridId`. Returns null at `MAX_CONTENTS` or if `gridId` is missing.
 */
export function addContent(
  project: Project,
  gridId: string,
  selectedContentId?: string,
): { project: Project; addedId: string } | null {
  if (countContents(project) >= MAX_CONTENTS) return null;
  const gridIndex = project.grids.findIndex((g) => g.id === gridId);
  if (gridIndex < 0) return null;
  const targetGrid = project.grids[gridIndex];
  const selectedLoc = selectedContentId ? findContent(project, selectedContentId) : null;
  const sourceContent =
    selectedLoc?.content ?? targetGrid.contents[targetGrid.contents.length - 1];
  const insertAt =
    selectedLoc && selectedLoc.grid.id === gridId
      ? selectedLoc.contentIndex + 1
      : targetGrid.contents.length;

  const addedId = newId();
  const copy = cloneContent(sourceContent, addedId, `${sourceContent.name} copy`);
  const contents = [
    ...targetGrid.contents.slice(0, insertAt),
    copy,
    ...targetGrid.contents.slice(insertAt),
  ];
  const grids = project.grids.map((g, i) => (i === gridIndex ? { ...g, contents } : g));
  return { project: { ...project, grids }, addedId };
}

/**
 * Duplicates `contentId` right above it in its grid with a new id and `<name> copy`.
 * Returns null if `MAX_CONTENTS` is reached or `contentId` is missing.
 */
export function duplicateContent(
  project: Project,
  contentId: string,
): { project: Project; addedId: string } | null {
  if (countContents(project) >= MAX_CONTENTS) return null;
  const loc = findContent(project, contentId);
  if (!loc) return null;

  const addedId = newId();
  const copy = cloneContent(loc.content, addedId, `${loc.content.name} copy`);
  const contents = [
    ...loc.grid.contents.slice(0, loc.contentIndex + 1),
    copy,
    ...loc.grid.contents.slice(loc.contentIndex + 1),
  ];
  const grids = project.grids.map((g, i) => (i === loc.gridIndex ? { ...g, contents } : g));
  return { project: { ...project, grids }, addedId };
}

/**
 * Deletes `contentId`. Deleting the last content of a grid deletes that grid.
 * Returns null if it is the very last content of the project or if missing.
 */
export function deleteContent(
  project: Project,
  contentId: string,
): { project: Project; nextSelectedId: string } | null {
  if (countContents(project) <= 1) return null;
  const loc = findContent(project, contentId);
  if (!loc) return null;

  let grids: GridLayer[];
  let nextSelectedId: string;

  if (loc.grid.contents.length > 1) {
    const remaining = loc.grid.contents.filter((c) => c.id !== contentId);
    const nextIndex = Math.min(loc.contentIndex, remaining.length - 1);
    nextSelectedId = remaining[nextIndex].id;
    grids = project.grids.map((g, i) => (i === loc.gridIndex ? { ...g, contents: remaining } : g));
  } else {
    grids = project.grids.filter((_, i) => i !== loc.gridIndex);
    const nextGridIndex = Math.min(loc.gridIndex, grids.length - 1);
    const nextGrid = grids[nextGridIndex];
    nextSelectedId = nextGrid.contents[nextGrid.contents.length - 1].id;
  }

  return { project: { ...project, grids }, nextSelectedId };
}

/**
 * Deletes `gridId` and selects the top content of a neighbouring grid.
 * Returns null if only one grid remains or `gridId` is missing.
 */
export function deleteGrid(
  project: Project,
  gridId: string,
): { project: Project; nextSelectedId: string } | null {
  if (project.grids.length <= 1) return null;
  const index = project.grids.findIndex((g) => g.id === gridId);
  if (index < 0) return null;

  const grids = project.grids.filter((g) => g.id !== gridId);
  const nextGridIndex = Math.min(index, grids.length - 1);
  const nextGrid = grids[nextGridIndex];
  const nextSelectedId = nextGrid.contents[nextGrid.contents.length - 1].id;
  return { project: { ...project, grids }, nextSelectedId };
}

/** Moves `gridId` to `toIndex` (clamped to `0..grids.length - 1`). */
export function moveGrid(project: Project, gridId: string, toIndex: number): Project {
  const fromIndex = project.grids.findIndex((g) => g.id === gridId);
  if (fromIndex < 0) return project;
  const target = Math.max(0, Math.min(project.grids.length - 1, Math.round(toIndex)));
  if (fromIndex === target) return project;

  const grids = [...project.grids];
  const [moved] = grids.splice(fromIndex, 1);
  grids.splice(target, 0, moved);
  return { ...project, grids };
}

/**
 * Moves `contentId` to `toGridId` at `toIndex` (clamped to valid range).
 * If moving out of a grid leaves that source grid empty, the empty grid is removed.
 */
export function moveContent(
  project: Project,
  contentId: string,
  toGridId: string,
  toIndex: number,
): Project {
  const loc = findContent(project, contentId);
  if (!loc) return project;
  const destGridIndex = project.grids.findIndex((g) => g.id === toGridId);
  if (destGridIndex < 0) return project;

  if (loc.grid.id === toGridId) {
    const contents = [...loc.grid.contents];
    const target = Math.max(0, Math.min(contents.length - 1, Math.round(toIndex)));
    if (loc.contentIndex === target) return project;
    const [moved] = contents.splice(loc.contentIndex, 1);
    contents.splice(target, 0, moved);
    const grids = project.grids.map((g, i) => (i === loc.gridIndex ? { ...g, contents } : g));
    return { ...project, grids };
  }

  const moved = loc.content;
  const grids: GridLayer[] = [];
  for (let i = 0; i < project.grids.length; i += 1) {
    const g = project.grids[i];
    if (i === loc.gridIndex) {
      const remaining = g.contents.filter((c) => c.id !== contentId);
      if (remaining.length > 0) grids.push({ ...g, contents: remaining });
    } else if (i === destGridIndex) {
      const contents = [...g.contents];
      const target = Math.max(0, Math.min(contents.length, Math.round(toIndex)));
      contents.splice(target, 0, moved);
      grids.push({ ...g, contents });
    } else {
      grids.push(g);
    }
  }
  return { ...project, grids };
}

export function renameGrid(project: Project, gridId: string, name: string): Project {
  const trimmed = name.trim();
  if (trimmed === '') return project;
  let changed = false;
  const grids = project.grids.map((g) => {
    if (g.id !== gridId || g.name === trimmed) return g;
    changed = true;
    return { ...g, name: trimmed };
  });
  return changed ? { ...project, grids } : project;
}

export function renameContent(project: Project, contentId: string, name: string): Project {
  const trimmed = name.trim();
  if (trimmed === '') return project;
  let changed = false;
  const grids = project.grids.map((g) => {
    const contents = g.contents.map((c) => {
      if (c.id !== contentId || c.name === trimmed) return c;
      changed = true;
      return { ...c, name: trimmed };
    });
    return changed ? { ...g, contents } : g;
  });
  return changed ? { ...project, grids } : project;
}

export function toggleGridVisible(project: Project, gridId: string): Project {
  let changed = false;
  const grids = project.grids.map((g) => {
    if (g.id !== gridId) return g;
    changed = true;
    return { ...g, visible: !g.visible };
  });
  return changed ? { ...project, grids } : project;
}

export function toggleContentVisible(project: Project, contentId: string): Project {
  let changed = false;
  const grids = project.grids.map((g) => {
    let gridChanged = false;
    const contents = g.contents.map((c) => {
      if (c.id !== contentId) return c;
      gridChanged = true;
      changed = true;
      return { ...c, visible: !c.visible };
    });
    return gridChanged ? { ...g, contents } : g;
  });
  return changed ? { ...project, grids } : project;
}

export function setContentOpacity(
  project: Project,
  contentId: string,
  opacity: number,
): Project {
  const clamped = Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 1;
  let changed = false;
  const grids = project.grids.map((g) => {
    let gridChanged = false;
    const contents = g.contents.map((c) => {
      if (c.id !== contentId || c.opacity === clamped) return c;
      gridChanged = true;
      changed = true;
      return { ...c, opacity: clamped };
    });
    return gridChanged ? { ...g, contents } : g;
  });
  return changed ? { ...project, grids } : project;
}

export function setContentBlend(
  project: Project,
  contentId: string,
  blend: BlendMode,
): Project {
  let changed = false;
  const grids = project.grids.map((g) => {
    let gridChanged = false;
    const contents = g.contents.map((c) => {
      if (c.id !== contentId || c.blend === blend) return c;
      gridChanged = true;
      changed = true;
      return { ...c, blend };
    });
    return gridChanged ? { ...g, contents } : g;
  });
  return changed ? { ...project, grids } : project;
}
