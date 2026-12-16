/**
 * The image set of the current content, as React sees it.
 *
 * One hook turns the first layer's `images` content into what the engine and the
 * renderer need (rework-plan.md §4.6, §8): the set's packed colours for the
 * instances stage, and its thumbnails for the renderer. The analysis itself
 * (decoding each image, drawing its thumbnail, measuring it) lives in
 * `assets/imageSetAnalysis.ts`; this hook only asks for it and listens.
 *
 * A set is analysed once per set id, however many times the content is edited:
 * a colour or a grid change re-uses the same data, and the same `key` tells the
 * caller so. Until the analysis of a new set is over, the previous ready data is
 * handed out unchanged, so the last frame stays on screen instead of flashing an
 * empty mosaic.
 */

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import {
  imageSetStatus,
  requestImageSet,
  subscribeImageSets,
  type ImageSetData,
} from '../../assets/imageSetAnalysis';
import type { ContentSpec, Project } from '../../core/document/types';
import { useDocument, useDocumentStore } from '../store/documentStore';

export interface ImageSetState {
  /** The analysed set, or null while the first one is built, after a failure, or for other content. */
  data: ImageSetData | null;
  /** `data.key`, or '' when there is no data; equal keys mean the same set. */
  key: string;
  /**
   * True when `data` is the set the document asks for.
   *
   * False while a new set is being analysed: the previous data (and its `key`) are
   * handed out unchanged so the last frame stays on screen, as `useGlyphAtlas` does.
   */
  ready: boolean;
}

/**
 * The one empty state, kept by identity so it never causes a re-render.
 *
 * `ready` true: there is nothing to wait for, because there is no image content.
 */
const EMPTY: ImageSetState = { data: null, key: '', ready: true };

/** The first layer's content; the v1 UI has exactly one layer (§7.1). */
function firstLayerContent(project: Project): ContentSpec | null {
  const layer = project.layers[0];
  return layer ? layer.content : null;
}

/** The set id of the first layer's images content, or '' when there is none. */
function setIdOf(project: Project): string {
  const content = firstLayerContent(project);
  return content !== null && content.type === 'images' ? content.setId : '';
}

export function useImageSet(): ImageSetState {
  const store = useDocumentStore();
  const setId = useDocument(store, setIdOf);

  // Starts the analysis once per set id; a set already loading or loaded is left alone.
  useEffect(() => {
    requestImageSet(setId);
  }, [setId]);

  const status = useSyncExternalStore(subscribeImageSets, () => imageSetStatus(setId));

  // The newest ready data, kept while the next set is analysed (see `ready`).
  const readyRef = useRef<ImageSetData | null>(null);
  if (status?.state === 'ready') readyRef.current = status.data;

  /**
   * A stable object per set, so a consumer's `useEffect` on it runs once.
   *
   * - No set id: the empty state.
   * - Still analysing: the previous ready data, not ready. It is coherent — its
   *   colours and thumbnails belong together — so the picture on screen stays valid
   *   until the new one lands. With no previous data, nothing is drawn yet.
   * - Failed: no data, ready. The analysis is over and waiting would hold the frame
   *   for ever; the previous data is not used, because it is not this document's set.
   * - Ready: the new data, ready.
   */
  return useMemo<ImageSetState>(() => {
    if (setId === '') return EMPTY;
    if (status === undefined || status.state === 'loading') {
      const previous = readyRef.current;
      return previous
        ? { data: previous, key: previous.key, ready: false }
        : { data: null, key: '', ready: false };
    }
    if (status.state === 'error') return { data: null, key: '', ready: true };
    return { data: status.data, key: status.data.key, ready: true };
  }, [setId, status]);
}
