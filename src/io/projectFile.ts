/**
 * Project files (rework-plan.md §8 "Export"): save and open.
 *
 * - `.json`: the document alone, as `normalizeProject` reads it back.
 * - `.zip`: `project.json` (the document), `manifest.json` (name and type of each
 *   asset) and `assets/<id>`: the source image, the image-set manifest and its
 *   images, and the custom font if there is one. Written with `createZip`, read
 *   with `readZip`. Stored only.
 *
 * Pure logic (which assets a document needs, the file layout, id remapping) is
 * separate from the asset store, which is injected, so it runs in a node test.
 */

import { getAssetInfo, getBlob, putBlob } from '../assets/assetStore';
import { loadImageSetManifest } from '../assets/imageSets';
import { normalizeProject } from '../core/document/normalize';
import type { Project } from '../core/document/types';
import { looksLikeZip, readZip } from './unzip';
import { createZip, type ZipEntry } from './zip';

export const PROJECT_JSON = 'project.json';
export const ASSET_MANIFEST = 'manifest.json';
const ASSET_DIR = 'assets/';

/* -------------------------------------------------------------------------- */
/* Which assets a document needs                                              */
/* -------------------------------------------------------------------------- */

export interface DocumentAssetIds {
  /** The source image, or null when the document has none. */
  source: string | null;
  /** Image-set manifests (each one is an asset that lists more assets). */
  sets: string[];
  /** Custom font assets. */
  fonts: string[];
}

function unique(list: string[]): string[] {
  return [...new Set(list.filter((id) => id !== ''))];
}

/** The assets the document names directly. Pure. */
export function documentAssetIds(project: Project): DocumentAssetIds {
  const sets: string[] = [];
  const fonts: string[] = [];
  for (const grid of project.grids) {
    for (const layer of grid.contents) {
      const content = layer.content;
      if (content.type === 'images') sets.push(content.setId);
      if (content.type === 'glyphs' && content.font.assetId) fonts.push(content.font.assetId);
    }
  }
  return {
    source: project.source.assetId ? project.source.assetId : null,
    sets: unique(sets),
    fonts: unique(fonts),
  };
}

/**
 * Every asset id a project file must carry: source, image-set manifests and the
 * images they list, then fonts. `loadItems` reads a manifest's image ids; a
 * manifest it cannot read stays in the list and is reported in `unreadable`.
 */
export async function collectAssetIds(
  project: Project,
  loadItems: (setId: string) => Promise<string[]>,
): Promise<{ ids: string[]; unreadable: string[] }> {
  const direct = documentAssetIds(project);
  const ids: string[] = [];
  const unreadable: string[] = [];
  if (direct.source) ids.push(direct.source);
  for (const setId of direct.sets) {
    ids.push(setId);
    try {
      ids.push(...(await loadItems(setId)));
    } catch {
      unreadable.push(setId);
    }
  }
  ids.push(...direct.fonts);
  return { ids: unique(ids), unreadable };
}

/* -------------------------------------------------------------------------- */
/* JSON                                                                       */
/* -------------------------------------------------------------------------- */

export function projectToJson(project: Project): string {
  return JSON.stringify(project, null, 2);
}

/** Reads a document from JSON text, filling defaults. Throws on invalid JSON. */
export function projectFromJson(text: string): Project {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('This file is not a project: it is not valid JSON.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('This file is not a project.');
  }
  return normalizeProject(parsed);
}

/* -------------------------------------------------------------------------- */
/* Zip layout                                                                 */
/* -------------------------------------------------------------------------- */

export interface AssetFile {
  id: string;
  name?: string;
  type?: string;
  bytes: Uint8Array;
}

interface AssetManifestFile {
  kind: 'asciiProject';
  version: 1;
  assets: { id: string; name?: string; type?: string }[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The zip entries for a document and its assets. Pure. */
export function projectZipEntries(project: Project, assets: readonly AssetFile[]): ZipEntry[] {
  const manifest: AssetManifestFile = {
    kind: 'asciiProject',
    version: 1,
    assets: assets.map(({ id, name, type }) => ({ id, ...(name ? { name } : {}), ...(type ? { type } : {}) })),
  };
  return [
    { name: PROJECT_JSON, data: encoder.encode(projectToJson(project)) },
    { name: ASSET_MANIFEST, data: encoder.encode(JSON.stringify(manifest, null, 2)) },
    ...assets.map((asset) => ({ name: ASSET_DIR + asset.id, data: asset.bytes })),
  ];
}

export interface OpenedProject {
  project: Project;
  assets: AssetFile[];
}

/** Reads a `.json` or `.zip` project from its bytes. */
export function readProjectBytes(bytes: Uint8Array): OpenedProject {
  if (!looksLikeZip(bytes)) {
    return { project: projectFromJson(decoder.decode(bytes)), assets: [] };
  }
  const entries = readZip(bytes);
  const documentEntry = entries.find((entry) => entry.name === PROJECT_JSON);
  if (!documentEntry) throw new Error(`This zip has no ${PROJECT_JSON}. It is not a project saved by this app.`);

  const info = new Map<string, { name?: string; type?: string }>();
  const manifestEntry = entries.find((entry) => entry.name === ASSET_MANIFEST);
  if (manifestEntry) {
    try {
      const parsed = JSON.parse(decoder.decode(manifestEntry.data)) as Partial<AssetManifestFile>;
      for (const asset of parsed.assets ?? []) {
        if (asset && typeof asset.id === 'string') info.set(asset.id, { name: asset.name, type: asset.type });
      }
    } catch {
      // The names and types are a convenience; the assets themselves still load.
    }
  }

  const assets: AssetFile[] = [];
  for (const entry of entries) {
    if (!entry.name.startsWith(ASSET_DIR)) continue;
    const id = entry.name.slice(ASSET_DIR.length);
    if (id === '' || id.includes('/')) continue;
    assets.push({ id, ...info.get(id), bytes: entry.data });
  }
  return { project: projectFromJson(decoder.decode(documentEntry.data)), assets };
}

/* -------------------------------------------------------------------------- */
/* Id remapping                                                               */
/* -------------------------------------------------------------------------- */

/** The document with every asset id replaced through `map` (ids not in it stay). Pure. */
export function remapAssetIds(project: Project, map: ReadonlyMap<string, string>): Project {
  const swap = (id: string): string => map.get(id) ?? id;
  return {
    ...project,
    source: { ...project.source, assetId: swap(project.source.assetId) },
    grids: project.grids.map((grid) => ({
      ...grid,
      contents: grid.contents.map((layer) => {
        const content = layer.content;
        if (content.type === 'images') return { ...layer, content: { ...content, setId: swap(content.setId) } };
        if (content.type === 'glyphs' && content.font.assetId) {
          return { ...layer, content: { ...content, font: { ...content.font, assetId: swap(content.font.assetId) } } };
        }
        return layer;
      }),
    })),
  };
}

/* -------------------------------------------------------------------------- */
/* Asset store glue                                                           */
/* -------------------------------------------------------------------------- */

export interface AssetStoreAccess {
  getBlob(id: string): Promise<Blob | undefined>;
  getInfo(id: string): Promise<{ name?: string; type?: string } | undefined>;
  loadItems(setId: string): Promise<string[]>;
  put(blob: Blob, name?: string): Promise<string>;
}

export const defaultAssetStore: AssetStoreAccess = {
  getBlob,
  getInfo: getAssetInfo,
  loadItems: async (setId) => (await loadImageSetManifest(setId)).items,
  put: putBlob,
};

/** The zip of a project with all its assets. Assets missing from the store are listed. */
export async function buildProjectZip(
  project: Project,
  store: AssetStoreAccess = defaultAssetStore,
): Promise<{ blob: Blob; missing: string[] }> {
  const { ids, unreadable } = await collectAssetIds(project, store.loadItems);
  const assets: AssetFile[] = [];
  const missing: string[] = [...unreadable];
  for (const id of ids) {
    const blob = await store.getBlob(id);
    if (!blob) {
      if (!missing.includes(id)) missing.push(id);
      continue;
    }
    const info = await store.getInfo(id);
    assets.push({ id, name: info?.name, type: info?.type ?? (blob.type || undefined), bytes: new Uint8Array(await blob.arrayBuffer()) });
  }
  return { blob: createZip(projectZipEntries(project, assets)), missing };
}

/**
 * Puts the assets of an opened project into the store and returns the document
 * that refers to them. The store ids are content hashes, so they are the same as
 * the saved ids and the document stays as it is. Only if a hash differs (a browser
 * without SubtleCrypto) are the references rewritten: images first, then each
 * image-set manifest with its item ids mapped, then the document.
 */
export async function importOpenedProject(
  opened: OpenedProject,
  store: Pick<AssetStoreAccess, 'put'> = defaultAssetStore,
): Promise<Project> {
  const sets = new Set(documentAssetIds(opened.project).sets);
  const map = new Map<string, string>();

  for (const asset of opened.assets) {
    if (sets.has(asset.id)) continue;
    const id = await store.put(new Blob([asset.bytes as BlobPart], asset.type ? { type: asset.type } : undefined), asset.name);
    if (id !== asset.id) map.set(asset.id, id);
  }

  for (const asset of opened.assets) {
    if (!sets.has(asset.id)) continue;
    let bytes = asset.bytes;
    if (map.size > 0) {
      try {
        const manifest = JSON.parse(decoder.decode(bytes)) as { items?: unknown };
        if (Array.isArray(manifest.items)) {
          manifest.items = manifest.items.map((item) => (typeof item === 'string' ? (map.get(item) ?? item) : item));
          bytes = encoder.encode(JSON.stringify(manifest));
        }
      } catch {
        // Not readable: store it as it came.
      }
    }
    const id = await store.put(new Blob([bytes as BlobPart], asset.type ? { type: asset.type } : undefined), asset.name);
    if (id !== asset.id) map.set(asset.id, id);
  }

  return map.size > 0 ? remapAssetIds(opened.project, map) : opened.project;
}
