/**
 * Row-level document helpers for the inspector: read a slice of the document and
 * make the currently selected grid / content editable in place.
 */

import { useCallback } from 'react';

import { countContents } from '../../core/document/layers';
import type { ContentLayer, GridLayer, Layer, Project } from '../../core/document/types';
import { resolveSelectedContent, useAppStore, useUiState } from '../store/appStore';
import { useDocument, useDocumentStore, type UpdateOptions } from '../store/documentStore';

export function useDocumentSlice<T>(
  selector: (project: Project) => T,
  isEqual?: (a: T, b: T) => boolean,
): T {
  const store = useDocumentStore();
  return useDocument(store, selector, isEqual);
}

/** The selected content id, falling back to the top content of the top grid. */
export function useSelectedContentId(): string {
  const selectedId = useUiState((state) => state.selectedContentId);
  return useDocumentSlice((project) => resolveSelectedContent(project, selectedId).content.id);
}

/** The selected content's index in `flattenGrids(project)`. */
export function useSelectedLayerIndex(): number {
  const selectedId = useUiState((state) => state.selectedContentId);
  return useDocumentSlice((project) => resolveSelectedContent(project, selectedId).flatIndex);
}

/** The selected grid. */
export function useSelectedGrid(): GridLayer {
  const selectedId = useUiState((state) => state.selectedContentId);
  return useDocumentSlice((project) => resolveSelectedContent(project, selectedId).grid);
}

/** The selected content. */
export function useSelectedContent(): ContentLayer {
  const selectedId = useUiState((state) => state.selectedContentId);
  return useDocumentSlice((project) => resolveSelectedContent(project, selectedId).content);
}

/** Total number of contents across all grids. */
export function useTotalContentCount(): number {
  return useDocumentSlice((project) => countContents(project));
}

/**
 * The selected content combined with its grid's `grid` and `sampling` as a flat
 * `Layer`, so section editors (`GridSection`, `ContentSection`, `PropertiesSection`,
 * `DrawSection`) can read and update it uniformly.
 */
export function useLayer(): Layer {
  const selectedId = useUiState((state) => state.selectedContentId);
  return useDocumentSlice((project) => {
    const { grid, content } = resolveSelectedContent(project, selectedId);
    return {
      id: content.id,
      name: content.name,
      visible: grid.visible && content.visible,
      opacity: content.opacity,
      blend: content.blend,
      grid: grid.grid,
      sampling: grid.sampling,
      content: content.content,
      props: content.props,
      order: content.order,
      innerBlend: content.innerBlend,
    };
  });
}

export type LayerEdit = (fn: (layer: Layer) => Layer, opts?: UpdateOptions) => void;

export function useUpdateLayer(): LayerEdit {
  const app = useAppStore();
  const store = app.document;
  return useCallback<LayerEdit>(
    (fn, opts) => {
      store.update((project) => {
        const loc = resolveSelectedContent(project, app.ui.getState().selectedContentId);
        const flatBefore: Layer = {
          id: loc.content.id,
          name: loc.content.name,
          visible: loc.grid.visible && loc.content.visible,
          opacity: loc.content.opacity,
          blend: loc.content.blend,
          grid: loc.grid.grid,
          sampling: loc.grid.sampling,
          content: loc.content.content,
          props: loc.content.props,
          order: loc.content.order,
          innerBlend: loc.content.innerBlend,
        };
        const next = fn(flatBefore);
        if (next === flatBefore) return project;

        const grids = project.grids.map((g, gi) => {
          if (gi !== loc.gridIndex) return g;
          return {
            ...g,
            grid: next.grid,
            sampling: next.sampling,
            contents: g.contents.map((c, ci) => {
              if (ci !== loc.contentIndex) return c;
              return {
                ...c,
                name: next.name,
                opacity: next.opacity,
                blend: next.blend,
                content: next.content,
                props: next.props,
                order: next.order,
                innerBlend: next.innerBlend,
              };
            }),
          };
        });
        return { ...project, grids };
      }, opts);
    },
    [app, store],
  );
}

export type ProjectEdit = (fn: (project: Project) => Project, opts?: UpdateOptions) => void;

export function useUpdateProject(): ProjectEdit {
  const store = useDocumentStore();
  return useCallback<ProjectEdit>((fn, opts) => store.update(fn, opts), [store]);
}

/** End the open coalesce run: from a gesture's pointerup, blur or unmount. */
export function useEndCoalesce(): () => void {
  const store = useDocumentStore();
  return useCallback(() => store.endCoalesce(), [store]);
}
