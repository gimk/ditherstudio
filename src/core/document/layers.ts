/**
 * Pure layer operations on a Project document.
 *
 * `layers[0]` is the bottom layer; `layers[layers.length - 1]` is the top.
 * Every function returns a new Project without mutating the input.
 */

import { newId } from './defaults';
import { normalizeGridFromLinks } from './normalize';
import type { BlendMode, GridSpec, Layer, Project } from './types';

export const MAX_LAYERS = 8;

function cloneLayer(source: Layer, id: string, name: string): Layer {
  const grid = { ...source.grid, offset: { ...source.grid.offset } };
  if (grid.preset === 'radial') grid.center = { ...grid.center };

  const content =
    source.content.type === 'shapeSet'
      ? { ...source.content, shapes: [...source.content.shapes] }
      : source.content.type === 'glyphs'
        ? { ...source.content, font: { ...source.content.font } }
        : { ...source.content };

  const copy: Layer = {
    ...source,
    id,
    name,
    grid,
    sampling: { ...source.sampling },
    content,
    props: { ...source.props },
    order: { ...source.order },
  };
  if (source.gridFrom) copy.gridFrom = source.gridFrom;
  return copy;
}

/**
 * Duplicates `layerId` right above it with a new id and `<name> copy`.
 * Returns null if the project already has `MAX_LAYERS` or `layerId` is missing.
 */
export function duplicateLayer(
  project: Project,
  layerId: string,
): { project: Project; addedId: string } | null {
  if (project.layers.length >= MAX_LAYERS) return null;
  const index = project.layers.findIndex((l) => l.id === layerId);
  if (index < 0) return null;

  const source = project.layers[index];
  const addedId = newId();
  const copy = cloneLayer(source, addedId, `${source.name} copy`);
  const layers = [
    ...project.layers.slice(0, index + 1),
    copy,
    ...project.layers.slice(index + 1),
  ];
  return { project: { ...project, layers }, addedId };
}

/**
 * Deletes `layerId` and picks its neighbour to select next.
 * Returns null if only one layer remains or `layerId` is missing.
 */
export function deleteLayer(
  project: Project,
  layerId: string,
): { project: Project; nextSelectedId: string } | null {
  if (project.layers.length <= 1) return null;
  const index = project.layers.findIndex((l) => l.id === layerId);
  if (index < 0) return null;

  const remaining = project.layers
    .filter((l) => l.id !== layerId)
    .map((l) => {
      if (l.gridFrom !== layerId) return l;
      const next = { ...l };
      delete next.gridFrom;
      return next;
    });

  const nextIndex = Math.min(index, remaining.length - 1);
  return {
    project: { ...project, layers: remaining },
    nextSelectedId: remaining[nextIndex].id,
  };
}

/** Moves `layerId` one step `'up'` (towards the top) or `'down'` (towards the bottom). */
export function moveLayer(project: Project, layerId: string, direction: 'up' | 'down'): Project {
  const index = project.layers.findIndex((l) => l.id === layerId);
  if (index < 0) return project;
  const target = direction === 'up' ? index + 1 : index - 1;
  if (target < 0 || target >= project.layers.length) return project;

  const layers = [...project.layers];
  const [moved] = layers.splice(index, 1);
  layers.splice(target, 0, moved);
  return { ...project, layers };
}

export function renameLayer(project: Project, layerId: string, name: string): Project {
  const trimmed = name.trim();
  if (trimmed === '') return project;
  let changed = false;
  const layers = project.layers.map((l) => {
    if (l.id !== layerId || l.name === trimmed) return l;
    changed = true;
    return { ...l, name: trimmed };
  });
  return changed ? { ...project, layers } : project;
}

export function toggleLayerVisibility(project: Project, layerId: string): Project {
  let changed = false;
  const layers = project.layers.map((l) => {
    if (l.id !== layerId) return l;
    changed = true;
    return { ...l, visible: !l.visible };
  });
  return changed ? { ...project, layers } : project;
}

export function setLayerOpacity(project: Project, layerId: string, opacity: number): Project {
  const clamped = Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 1;
  let changed = false;
  const layers = project.layers.map((l) => {
    if (l.id !== layerId || l.opacity === clamped) return l;
    changed = true;
    return { ...l, opacity: clamped };
  });
  return changed ? { ...project, layers } : project;
}

export function setLayerBlend(project: Project, layerId: string, blend: BlendMode): Project {
  let changed = false;
  const layers = project.layers.map((l) => {
    if (l.id !== layerId || l.blend === blend) return l;
    changed = true;
    return { ...l, blend };
  });
  return changed ? { ...project, layers } : project;
}

/**
 * Sets or clears `gridFrom` on `layerId`, then normalizes links so chains resolve
 * to their root and cycles are broken.
 */
export function setLayerGridFrom(
  project: Project,
  layerId: string,
  gridFrom: string | undefined,
): Project {
  const exists = project.layers.some((l) => l.id === layerId);
  if (!exists) return project;

  const layers = project.layers.map((l) => {
    if (l.id !== layerId) return { ...l };
    const next = { ...l };
    if (gridFrom && gridFrom !== layerId) next.gridFrom = gridFrom;
    else delete next.gridFrom;
    return next;
  });
  normalizeGridFromLinks(layers);
  return { ...project, layers };
}

/** Effective `GridSpec` for `layer`, following `gridFrom` when valid. */
export function resolveLayerGrid(layers: readonly Layer[], layer: Layer): GridSpec {
  if (!layer.gridFrom || layer.gridFrom === layer.id) return layer.grid;
  const visited = new Set<string>([layer.id]);
  let curr: Layer | undefined = layer;
  while (curr?.gridFrom) {
    if (visited.has(curr.gridFrom)) break;
    const target = layers.find((l) => l.id === curr!.gridFrom);
    if (!target) break;
    visited.add(target.id);
    curr = target;
  }
  return curr ? curr.grid : layer.grid;
}
