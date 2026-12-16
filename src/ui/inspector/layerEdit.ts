/**
 * Row-level document helpers for the inspector: read a slice of the document and
 * make the currently selected layer editable in place.
 */

import { useCallback } from 'react';

import type { Layer, Project } from '../../core/document/types';
import { resolveSelectedLayer, useAppStore, useUiState } from '../store/appStore';
import { useDocument, useDocumentStore, type UpdateOptions } from '../store/documentStore';

export function useDocumentSlice<T>(
  selector: (project: Project) => T,
  isEqual?: (a: T, b: T) => boolean,
): T {
  const store = useDocumentStore();
  return useDocument(store, selector, isEqual);
}

/** The selected layer id, falling back to the top layer. */
export function useSelectedLayerId(): string {
  const selectedId = useUiState((state) => state.selectedLayerId);
  return useDocumentSlice((project) => resolveSelectedLayer(project, selectedId).id);
}

/** The selected layer's index in `project.layers`. */
export function useSelectedLayerIndex(): number {
  const selectedId = useUiState((state) => state.selectedLayerId);
  return useDocumentSlice((project) => {
    const id = resolveSelectedLayer(project, selectedId).id;
    const idx = project.layers.findIndex((l) => l.id === id);
    return idx >= 0 ? idx : 0;
  });
}

/** The layer the inspector edits (selected layer, or top layer by default). */
export function useLayer(): Layer {
  const selectedId = useUiState((state) => state.selectedLayerId);
  return useDocumentSlice((project) => resolveSelectedLayer(project, selectedId));
}

export type LayerEdit = (fn: (layer: Layer) => Layer, opts?: UpdateOptions) => void;

export function useUpdateLayer(): LayerEdit {
  const app = useAppStore();
  const store = app.document;
  return useCallback<LayerEdit>(
    (fn, opts) => {
      store.update((project) => {
        const targetId = resolveSelectedLayer(project, app.ui.getState().selectedLayerId).id;
        return {
          ...project,
          layers: project.layers.map((layer) => (layer.id === targetId ? fn(layer) : layer)),
        };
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
