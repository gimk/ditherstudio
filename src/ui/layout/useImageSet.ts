/**
 * Per-layer image sets, as React sees them (§4.6, §8).
 *
 * Requests analysis for each visible layer with `images` content and returns
 * a map keyed by layer id. Two layers with the same `setId` share the same
 * analysed `ImageSetData`.
 */

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import {
  imageSetStatus,
  requestImageSet,
  subscribeImageSets,
  type ImageSetData,
} from '../../assets/imageSetAnalysis';
import { flattenGrids } from '../../core/document/flatten';
import type { Project } from '../../core/document/types';
import { useDocument, useDocumentStore } from '../store/documentStore';

export interface ImageSetState {
  data: ImageSetData | null;
  key: string;
  ready: boolean;
}

export interface ImageSetsResult {
  byLayer: ReadonlyMap<string, ImageSetState>;
  ready: boolean;
}

function selectImageSetRequests(project: Project): string {
  const parts: string[] = [];
  for (const layer of flattenGrids(project)) {
    if (layer.visible && layer.content.type === 'images' && layer.content.setId !== '') {
      parts.push(`${layer.id}\0${layer.content.setId}`);
    }
  }
  return parts.join('\n');
}

export function useImageSets(): ImageSetsResult {
  const store = useDocumentStore();
  const signature = useDocument(store, selectImageSetRequests);

  const requests = useMemo(() => {
    const map = new Map<string, string>();
    const project = store.getState();
    for (const layer of flattenGrids(project)) {
      if (layer.visible && layer.content.type === 'images' && layer.content.setId !== '') {
        map.set(layer.id, layer.content.setId);
      }
    }
    return map;
  }, [signature, store]);

  useEffect(() => {
    for (const setId of new Set(requests.values())) {
      requestImageSet(setId);
    }
  }, [requests]);

  const statusKey = useSyncExternalStore(subscribeImageSets, () => {
    const parts: string[] = [];
    for (const [layerId, setId] of requests) {
      const s = imageSetStatus(setId);
      parts.push(`${layerId}:${setId}:${s?.state ?? 'none'}`);
    }
    return parts.join('|');
  });

  const prevByLayerRef = useRef<Map<string, ImageSetState>>(new Map());

  return useMemo<ImageSetsResult>(() => {
    const byLayer = new Map<string, ImageSetState>();
    let allReady = true;

    for (const [layerId, setId] of requests) {
      const status = imageSetStatus(setId);
      if (status === undefined || status.state === 'loading') {
        allReady = false;
        const prev = prevByLayerRef.current.get(layerId);
        byLayer.set(
          layerId,
          prev?.data
            ? { data: prev.data, key: prev.data.key, ready: false }
            : { data: null, key: '', ready: false },
        );
      } else if (status.state === 'error') {
        byLayer.set(layerId, { data: null, key: '', ready: true });
      } else {
        byLayer.set(layerId, { data: status.data, key: status.data.key, ready: true });
      }
    }

    prevByLayerRef.current = byLayer;
    return { byLayer, ready: allReady };
  }, [requests, statusKey]);
}
