/**
 * Row-level document helpers for the inspector: read a slice of the document and
 * make the v1 layer (always `layers[0]`) editable in place.
 */

import { useCallback } from 'react';

import type { Layer, Project } from '../../core/document/types';
import { useDocument, useDocumentStore, type UpdateOptions } from '../store/documentStore';

export function useDocumentSlice<T>(
  selector: (project: Project) => T,
  isEqual?: (a: T, b: T) => boolean,
): T {
  const store = useDocumentStore();
  return useDocument(store, selector, isEqual);
}

/** The layer the inspector edits. v1 keeps exactly one (§7.1). */
export function useLayer(): Layer {
  return useDocumentSlice((project) => project.layers[0]);
}

export type LayerEdit = (fn: (layer: Layer) => Layer, opts?: UpdateOptions) => void;

export function useUpdateLayer(): LayerEdit {
  const store = useDocumentStore();
  return useCallback<LayerEdit>(
    (fn, opts) => {
      store.update((project) => ({
        ...project,
        layers: project.layers.map((layer, index) => (index === 0 ? fn(layer) : layer)),
      }), opts);
    },
    [store],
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
