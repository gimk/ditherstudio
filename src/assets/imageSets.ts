/**
 * Image sets in the asset store (rework-plan.md §4.6, §7.1).
 *
 * A set is stored the way a source image is: by content hash. Each image is its
 * own blob, and the set itself is one more blob — a small JSON manifest listing
 * the image ids in import order. The manifest's id is the `setId` the document
 * holds, so:
 *
 * - the same files imported twice give the same set, and undo over an import
 *   duplicates nothing;
 * - adding images makes a new manifest, hence a new `setId`: the old set is still
 *   there for undo, and a cache keyed by `setId` is never stale.
 */

import { getBlob, putBlob } from './assetStore';
import { MAX_SET_IMAGES } from '../core/content/imageSet';

export interface ImageSetManifest {
  kind: 'imageSet';
  version: 1;
  /** Asset ids of the images, in import order. */
  items: string[];
}

const MANIFEST_TYPE = 'application/vnd.dither.image-set+json';

/** Image types a browser decodes with `createImageBitmap`. */
const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp|gif|avif|bmp)$/i;

/** True for a file that looks like an image, by type or, for a folder pick, by name. */
export function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || IMAGE_EXTENSIONS.test(file.name);
}

/** What `importImageSet` did, for the inspector to say. */
export interface ImportResult {
  /** The new set, or '' when nothing was added. */
  setId: string;
  count: number;
  /** Files that are not images, or past `MAX_SET_IMAGES`. */
  skipped: number;
}

/**
 * Store `files` as images and return the set they make, appended to `baseSetId`
 * when one is given. Non-image files are skipped, duplicates are kept once, and
 * the set is capped at `MAX_SET_IMAGES`.
 *
 * Files are sorted by name first: a folder pick comes in an order that depends on
 * the browser, and `manual` order should mean the folder's order.
 */
export async function importImageSet(
  files: readonly File[],
  baseSetId = '',
  onProgress?: (done: number, total: number) => void,
): Promise<ImportResult> {
  const base = baseSetId ? await loadImageSetManifest(baseSetId).catch(() => null) : null;
  const items = base ? [...base.items] : [];
  const seen = new Set(items);

  const images = files
    .filter(isImageFile)
    .sort((p, q) => (p.webkitRelativePath || p.name).localeCompare(q.webkitRelativePath || q.name, undefined, { numeric: true }));
  let skipped = files.length - images.length;

  for (let index = 0; index < images.length; index += 1) {
    if (items.length >= MAX_SET_IMAGES) {
      skipped += images.length - index;
      break;
    }
    const file = images[index];
    const id = await putBlob(file, file.name);
    if (!seen.has(id)) {
      seen.add(id);
      items.push(id);
    }
    onProgress?.(index + 1, images.length);
  }

  if (items.length === 0) return { setId: '', count: 0, skipped };
  const setId = await saveImageSetManifest(items);
  return { setId, count: items.length, skipped };
}

/** Store a manifest and return its id. */
export async function saveImageSetManifest(items: readonly string[]): Promise<string> {
  const manifest: ImageSetManifest = { kind: 'imageSet', version: 1, items: [...items] };
  const blob = new Blob([JSON.stringify(manifest)], { type: MANIFEST_TYPE });
  return putBlob(blob, 'image-set.json');
}

/** Read a manifest. Rejects when the id is unknown or is not an image set. */
export async function loadImageSetManifest(setId: string): Promise<ImageSetManifest> {
  const blob = await getBlob(setId);
  if (!blob) throw new Error('This image set is not stored in this browser. Import the images again.');
  const parsed: unknown = JSON.parse(await blob.text());
  const record = parsed as Partial<ImageSetManifest> | null;
  if (!record || record.kind !== 'imageSet' || !Array.isArray(record.items)) {
    throw new Error('This asset is not an image set.');
  }
  return {
    kind: 'imageSet',
    version: 1,
    items: record.items.filter((item): item is string => typeof item === 'string'),
  };
}
