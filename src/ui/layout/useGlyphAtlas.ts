/**
 * The glyph atlas, as React sees it.
 *
 * One hook turns the first layer's `glyphs` content into the two things the
 * renderer needs (rework-plan.md §4.6, §8):
 *
 * - the SDF `atlas`, uploaded once and sampled by the shader;
 * - `order`, the atlas tile indexes sorted least ink first, so a `choice` of 0–1
 *   maps onto the set from empty to heaviest.
 *
 * Building an atlas means drawing every glyph and running one distance transform
 * per tile, so it happens only when the set itself changes: the characters, the
 * font, or the ordering mode. A colour edit or a grid edit — the common case by
 * far — re-uses the same atlas, and the same `key` tells the caller so.
 */

import { useEffect, useMemo, useRef, useState } from 'react';

import type { ContentSpec, Project } from '../../core/document/types';
import { ensureFont } from '../../render/atlas/fonts';
import { buildGlyphAtlas, type GlyphAtlas } from '../../render/atlas/glyphAtlas';
import { orderGlyphs } from '../../render/atlas/ordering';
import { splitGlyphs } from '../../render/atlas/segment';
import { useDocument, useDocumentStore } from '../store/documentStore';

export interface GlyphAtlasState {
  /** The SDF atlas, or null while it is built, after a failure, or for other content. */
  atlas: GlyphAtlas | null;
  /** `order[rank] = tile index` into the atlas, rank 0 = least ink. */
  order: Int32Array | null;
  /** JSON of what the atlas was built from; equal keys mean the same atlas. */
  key: string;
  /**
   * True when this atlas is the one the document asks for.
   *
   * False while a new set is being built: the previous atlas (and its `key`) are
   * handed out unchanged so the last frame stays on screen, rather than the empty
   * state, which would flash an empty canvas for the length of one font pass.
   */
  ready: boolean;
}

/**
 * The one empty state, kept by identity so it never causes a re-render.
 *
 * `ready` true: there is nothing to wait for, because there is no glyph content.
 */
const EMPTY: GlyphAtlasState = { atlas: null, order: null, key: '', ready: true };

type GlyphContent = Extract<ContentSpec, { type: 'glyphs' }>;

/** The first layer's content; the v1 UI has exactly one layer (§7.1). */
function firstLayerContent(project: Project): ContentSpec | null {
  const layer = project.layers[0];
  return layer ? layer.content : null;
}

function isGlyphContent(content: ContentSpec | null): content is GlyphContent {
  return content !== null && content.type === 'glyphs';
}

/** Everything an atlas depends on, as one comparable string. */
function glyphKey(content: GlyphContent): string {
  return JSON.stringify({
    chars: content.chars,
    font: content.font,
    order: content.order,
  });
}

export function useGlyphAtlas(): GlyphAtlasState {
  const store = useDocumentStore();
  const content = useDocument(store, firstLayerContent);
  const glyphs = isGlyphContent(content) ? content : null;

  const key = glyphs ? glyphKey(glyphs) : '';

  // The effect below reads the content, but is keyed by `key` alone: a rebuilt
  // content object with the same characters must not throw the atlas away.
  const glyphsRef = useRef<GlyphContent | null>(glyphs);
  glyphsRef.current = glyphs;

  const [state, setState] = useState<GlyphAtlasState>(EMPTY);

  useEffect(() => {
    const source = glyphsRef.current;
    if (key === '' || !source) {
      setState(EMPTY);
      return;
    }

    let cancelled = false;

    const build = async (): Promise<GlyphAtlasState> => {
      try {
        // The atlas is drawn synchronously: a font still loading would bake the
        // fallback shapes in, so wait for it first.
        await ensureFont(source.font);
        const set = splitGlyphs(source.chars);
        const atlas = buildGlyphAtlas({ glyphs: set, font: source.font });
        const coverage = atlas.glyphs.map((glyph) => glyph.coverage);
        const { order } = orderGlyphs(set, coverage, source.order);
        return { atlas, order: Int32Array.from(order), key, ready: true };
      } catch (cause) {
        // Never throw from a hook a viewport depends on: no glyphs beats a blank
        // screen, and the console says why.
        console.error('[useGlyphAtlas] could not build the glyph atlas', cause);
        // `ready` because the build is over: waiting would hold the frame for
        // ever, and a layer with no tiles draws nothing, which is the truth.
        return { atlas: null, order: null, key, ready: true };
      }
    };

    void build().then((next) => {
      if (!cancelled) setState(next);
    });

    return () => {
      cancelled = true;
    };
  }, [key]);

  /**
   * A stable object per atlas, so a consumer's `useEffect` on it runs once.
   *
   * Two cases while `key` and the built atlas disagree:
   *
   * - Nothing built yet (first glyph content of the session): the empty state,
   *   not ready. The renderer has no glyphs to draw, and `useEngine` holds the
   *   project back so the last frame stays.
   * - A previous atlas: the previous atlas, not ready. It is coherent — its
   *   `order` indexes its own tiles — so the picture on screen stays valid until
   *   the new one lands, which is what "no flash of empty canvas" needs.
   */
  return useMemo<GlyphAtlasState>(() => {
    if (key === '') return EMPTY;
    if (state.key === key) return state;
    return { atlas: state.atlas, order: state.order, key: state.key, ready: false };
  }, [state, key]);
}
