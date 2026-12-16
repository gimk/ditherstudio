/**
 * Per-layer glyph atlases, as React sees them (§4.6, §8).
 *
 * Builds an SDF atlas and ink ordering for each layer whose content is
 * `'glyphs'`, keyed by layer id. Two layers with the same characters, font
 * and ordering share one cached atlas.
 */

import { useEffect, useMemo, useRef, useState } from 'react';

import { flattenGrids } from '../../core/document/flatten';
import type { ContentSpec, Project } from '../../core/document/types';
import { ensureFont } from '../../render/atlas/fonts';
import { buildGlyphAtlas, type GlyphAtlas } from '../../render/atlas/glyphAtlas';
import { orderGlyphs } from '../../render/atlas/ordering';
import { splitGlyphs } from '../../render/atlas/segment';
import { useDocument, useDocumentStore } from '../store/documentStore';

export interface GlyphAtlasState {
  atlas: GlyphAtlas | null;
  order: Int32Array | null;
  key: string;
  ready: boolean;
}

export interface GlyphAtlasesResult {
  byLayer: ReadonlyMap<string, GlyphAtlasState>;
  ready: boolean;
}

type GlyphContent = Extract<ContentSpec, { type: 'glyphs' }>;

function isGlyphContent(content: ContentSpec | null): content is GlyphContent {
  return content !== null && content.type === 'glyphs';
}

function glyphKey(content: GlyphContent): string {
  return JSON.stringify({
    chars: content.chars,
    font: content.font,
    order: content.order,
  });
}

interface BuiltAtlas {
  atlas: GlyphAtlas | null;
  order: Int32Array | null;
}

function selectGlyphRequests(project: Project): string {
  const parts: string[] = [];
  for (const layer of flattenGrids(project)) {
    if (layer.visible && isGlyphContent(layer.content)) {
      parts.push(`${layer.id}\0${glyphKey(layer.content)}`);
    }
  }
  return parts.join('\n');
}

export function useGlyphAtlases(): GlyphAtlasesResult {
  const store = useDocumentStore();
  const signature = useDocument(store, selectGlyphRequests);

  const requests = useMemo(() => {
    const map = new Map<string, { key: string; content: GlyphContent }>();
    const project = store.getState();
    for (const layer of flattenGrids(project)) {
      if (layer.visible && isGlyphContent(layer.content)) {
        map.set(layer.id, { key: glyphKey(layer.content), content: layer.content });
      }
    }
    return map;
  }, [signature, store]);

  const cacheRef = useRef<Map<string, BuiltAtlas>>(new Map());
  const inFlightRef = useRef<Set<string>>(new Set());
  const prevByLayerRef = useRef<Map<string, GlyphAtlasState>>(new Map());
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    for (const { key, content } of requests.values()) {
      if (cacheRef.current.has(key) || inFlightRef.current.has(key)) continue;
      inFlightRef.current.add(key);

      const run = async (): Promise<void> => {
        try {
          await ensureFont(content.font);
          const set = splitGlyphs(content.chars);
          const atlas = buildGlyphAtlas({ glyphs: set, font: content.font });
          const coverage = atlas.glyphs.map((glyph) => glyph.coverage);
          const { order } = orderGlyphs(set, coverage, content.order);
          cacheRef.current.set(key, { atlas, order: Int32Array.from(order) });
        } catch (cause) {
          console.error('[useGlyphAtlases] could not build the glyph atlas', cause);
          cacheRef.current.set(key, { atlas: null, order: null });
        } finally {
          inFlightRef.current.delete(key);
          if (!cancelled) setVersion((v) => v + 1);
        }
      };

      void run();
    }

    return () => {
      cancelled = true;
    };
  }, [requests]);

  return useMemo<GlyphAtlasesResult>(() => {
    const byLayer = new Map<string, GlyphAtlasState>();
    let allReady = true;

    for (const [layerId, { key }] of requests) {
      const built = cacheRef.current.get(key);
      if (built) {
        const state: GlyphAtlasState = { atlas: built.atlas, order: built.order, key, ready: true };
        byLayer.set(layerId, state);
      } else {
        allReady = false;
        const prev = prevByLayerRef.current.get(layerId);
        byLayer.set(
          layerId,
          prev
            ? { atlas: prev.atlas, order: prev.order, key: prev.key, ready: false }
            : { atlas: null, order: null, key: '', ready: false },
        );
      }
    }

    prevByLayerRef.current = byLayer;
    return { byLayer, ready: allReady };
  }, [requests, version]);
}
