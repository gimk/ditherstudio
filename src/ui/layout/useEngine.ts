/**
 * The bridge between the document store and the engine worker
 * (`rework-plan.md` §7.3, §9).
 */

import { useEffect, useRef, useState } from 'react';

import { loadImage } from '../../assets/assetStore';
import type { FrameTimings } from '../../engine/pipeline';
import type { EngineFrame } from '../../engine/engineClient';
import type { GlyphInput, ImageSetInput } from '../../engine/messages';
import type { InstanceBuffer } from '../../core/instances/types';
import type { RenderLayer } from '../../render/renderer';
import { useAppStore } from '../store/appStore';
import { useEngineClient } from './engineContext';

export interface EngineOptions {
  ready?: boolean;
  imageSetsByLayer?: ReadonlyMap<string, ImageSetInput>;
}

export interface EngineState {
  background: InstanceBuffer;
  backgroundCount: number;
  layers: RenderLayer[];
  canvasW: number;
  canvasH: number;
  timings: FrameTimings | null;
  cellCount: number;
  error: string | null;
}

const EMPTY_DRAW_ORDER = new Uint32Array(0);
const EMPTY_BUFFER: InstanceBuffer = { count: 0, data: new Float32Array(0), drawOrder: EMPTY_DRAW_ORDER };
const EMPTY_MAP = new Map<string, never>();

function emptyState(): EngineState {
  return {
    background: EMPTY_BUFFER,
    backgroundCount: 0,
    layers: [],
    canvasW: 0,
    canvasH: 0,
    timings: null,
    cellCount: 0,
    error: null,
  };
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

async function loadImageCopy(assetId: string): Promise<ImageBitmap> {
  const cached = await loadImage(assetId);
  try {
    return await createImageBitmap(cached);
  } catch {
    const canvas = new OffscreenCanvas(cached.width, cached.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot copy the source image.');
    context.drawImage(cached, 0, 0);
    return createImageBitmap(canvas);
  }
}

export function useEngine(
  glyphsByLayer: ReadonlyMap<string, GlyphInput> = EMPTY_MAP,
  options: EngineOptions = {},
): EngineState {
  const { document: store, ui } = useAppStore();
  const client = useEngineClient();
  const [state, setState] = useState<EngineState>(emptyState);

  const latestGlyphs = useRef(glyphsByLayer);
  latestGlyphs.current = glyphsByLayer;
  const sendGlyphs = useRef<((next: ReadonlyMap<string, GlyphInput>) => void) | null>(null);

  const imageSetsByLayer = options.imageSetsByLayer ?? EMPTY_MAP;
  const latestImageSets = useRef(imageSetsByLayer);
  latestImageSets.current = imageSetsByLayer;
  const sendImageSets = useRef<((next: ReadonlyMap<string, ImageSetInput>) => void) | null>(null);

  const readyRef = useRef(options.ready ?? true);
  readyRef.current = options.ready ?? true;
  const syncRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!client) return undefined;
    let disposed = false;

    let loadedAsset = '';
    let pendingAsset = '';
    let showing = false;

    const orderCache = new Map<number, Uint32Array>();
    const identityOrder = (count: number): Uint32Array => {
      if (count <= 0) return EMPTY_DRAW_ORDER;
      let order = orderCache.get(count);
      if (!order) {
        order = new Uint32Array(count);
        for (let i = 0; i < count; i += 1) order[i] = i;
        if (orderCache.size > 16) orderCache.clear();
        orderCache.set(count, order);
      }
      return order;
    };

    const onFrame = (frame: EngineFrame): void => {
      if (disposed) return;
      showing = true;
      const background: InstanceBuffer = {
        count: frame.backgroundCount,
        data: frame.background,
        drawOrder: identityOrder(frame.backgroundCount),
      };
      const layers: RenderLayer[] = frame.layers.map((layer) => ({
        id: layer.id,
        instances: {
          count: layer.count,
          data: layer.instances,
          drawOrder: identityOrder(layer.count),
        },
        opacity: layer.opacity,
        blend: layer.blend,
        innerBlend: layer.innerBlend,
      }));
      setState({
        background,
        backgroundCount: frame.backgroundCount,
        layers,
        canvasW: frame.canvasW,
        canvasH: frame.canvasH,
        timings: frame.timings,
        cellCount: frame.cellCount,
        error: null,
      });
    };

    const onError = (message: string): void => {
      if (disposed) return;
      setState((previous) => (previous.error === message ? previous : { ...previous, error: message }));
    };

    const onHistogram = (bins: Uint32Array): void => {
      if (disposed) return;
      ui.update((state) => (state.imageHistogram === bins ? state : { ...state, imageHistogram: bins }));
    };

    const unsubscribeFrame = client.onFrame(onFrame);
    const unsubscribeError = client.onError(onError);
    const unsubscribeHistogram = client.onHistogram(onHistogram);

    const sentGlyphs = new Map<string, GlyphInput>();
    const syncGlyphs = (next: ReadonlyMap<string, GlyphInput>): void => {
      if (disposed) return;
      for (const layerId of [...sentGlyphs.keys()]) {
        if (!next.has(layerId)) {
          sentGlyphs.delete(layerId);
          client.setGlyphs(layerId, null);
        }
      }
      for (const [layerId, input] of next) {
        const prev = sentGlyphs.get(layerId);
        if (
          prev &&
          prev.key === input.key &&
          prev.order === input.order &&
          (prev.emptyTiles ?? null) === (input.emptyTiles ?? null)
        ) {
          continue;
        }
        sentGlyphs.set(layerId, input);
        client.setGlyphs(layerId, input);
      }
    };
    sendGlyphs.current = syncGlyphs;

    const sentImageSets = new Map<string, ImageSetInput>();
    const syncImageSets = (next: ReadonlyMap<string, ImageSetInput>): void => {
      if (disposed) return;
      for (const layerId of [...sentImageSets.keys()]) {
        if (!next.has(layerId)) {
          sentImageSets.delete(layerId);
          client.setImageSet(layerId, null);
        }
      }
      for (const [layerId, input] of next) {
        const prev = sentImageSets.get(layerId);
        if (
          prev &&
          prev.key === input.key &&
          prev.labFill === input.labFill &&
          prev.labFit === input.labFit
        ) {
          continue;
        }
        sentImageSets.set(layerId, input);
        client.setImageSet(layerId, input);
      }
    };
    sendImageSets.current = syncImageSets;

    const sync = (): void => {
      if (!readyRef.current && showing) return;

      const project = store.getState();
      const assetId = project.source.assetId;

      if (assetId === '') {
        loadedAsset = '';
        pendingAsset = '';
        if (showing) {
          showing = false;
          setState(emptyState());
        }
        return;
      }

      if (assetId !== loadedAsset && assetId !== pendingAsset) {
        pendingAsset = assetId;
        loadImageCopy(assetId)
          .then((bitmap) => {
            if (disposed) {
              bitmap.close();
              return;
            }
            loadedAsset = assetId;
            pendingAsset = '';
            client.setImage(assetId, bitmap);
            client.setProject(store.getState());
          })
          .catch((cause: unknown) => {
            pendingAsset = '';
            if (!disposed) onError(messageOf(cause));
          });
      }

      client.setProject(project);
    };

    syncRef.current = sync;
    sync();
    syncGlyphs(latestGlyphs.current);
    syncImageSets(latestImageSets.current);
    const unsubscribe = store.subscribe(sync);

    return () => {
      disposed = true;
      sendGlyphs.current = null;
      sendImageSets.current = null;
      syncRef.current = null;
      unsubscribe();
      unsubscribeFrame();
      unsubscribeError();
      unsubscribeHistogram();
    };
  }, [client, store, ui]);

  useEffect(() => {
    sendGlyphs.current?.(glyphsByLayer);
  }, [glyphsByLayer]);

  useEffect(() => {
    sendImageSets.current?.(imageSetsByLayer);
  }, [imageSetsByLayer]);

  const ready = options.ready ?? true;
  const lastReady = useRef(ready);
  useEffect(() => {
    const was = lastReady.current;
    lastReady.current = ready;
    if (ready && !was) syncRef.current?.();
  }, [ready]);

  return state;
}
