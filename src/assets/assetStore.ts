/**
 * Local asset store: source images (and later image sets, fonts) kept in the
 * browser by content hash, so the project document only carries an id
 * (rework-plan.md §7.1).
 *
 * - One record per hash: importing the same file twice stores one blob.
 * - The hash is the SHA-256 of the bytes, as hex. Without `crypto.subtle` (an
 *   insecure context) a 128-bit FNV-style digest stands in, so the store still
 *   works locally; ids are not comparable across contexts either way.
 * - No IndexedDB (private mode, blocked storage, a test runner) falls back to an
 *   in-memory map: everything works until the page reloads.
 * - Decoded `ImageBitmap`s are cached in memory by id. They are the expensive
 *   part, and the engine re-reads them on every source or crop change.
 */

export interface StoredAsset {
  id: string;
  blob: Blob;
  /** MIME type as reported by the file, or guessed from the file name. */
  type: string;
  name?: string;
  createdAt: number;
}

const DB_NAME = 'dither-rework';
const DB_VERSION = 1;
const STORE_NAME = 'assets';

/* -------------------------------------------------------------------------- */
/* Storage                                                                    */
/* -------------------------------------------------------------------------- */

/** Filled only when IndexedDB is missing or fails, so behaviour degrades softly. */
const memoryAssets = new Map<string, StoredAsset>();

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    const factory = typeof indexedDB === 'undefined' ? undefined : indexedDB;
    if (!factory) {
      resolve(null);
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readRecord(id: string): Promise<StoredAsset | undefined> {
  const db = await openDatabase();
  if (!db) return memoryAssets.get(id);
  try {
    const store = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME);
    return (await requestResult(store.get(id))) as StoredAsset | undefined;
  } catch {
    return memoryAssets.get(id);
  }
}

/* -------------------------------------------------------------------------- */
/* Hashing                                                                    */
/* -------------------------------------------------------------------------- */

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

/** 64-bit FNV-1a twice with different offsets: a stable id when SHA-256 is out of reach. */
function fallbackHash(bytes: Uint8Array): string {
  let a = 0xcbf29ce484222325n;
  let b = 0x9e3779b97f4a7c15n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const byte of bytes) {
    a = ((a ^ BigInt(byte)) * prime) & mask;
    b = ((b ^ BigInt(byte + 17)) * prime) & mask;
  }
  return a.toString(16).padStart(16, '0') + b.toString(16).padStart(16, '0');
}

async function hashBytes(bytes: Uint8Array): Promise<string> {
  const subtle = typeof crypto === 'undefined' ? undefined : crypto.subtle;
  if (!subtle) return fallbackHash(bytes);
  try {
    const digest = await subtle.digest('SHA-256', bytes as unknown as ArrayBuffer);
    return toHex(new Uint8Array(digest));
  } catch {
    return fallbackHash(bytes);
  }
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
};

function guessType(name?: string): string {
  const ext = name && name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return IMAGE_TYPES[ext] ?? 'application/octet-stream';
}

/**
 * Store a blob and return its id. Storing the same bytes twice keeps one record,
 * so undo/redo over a re-import does not duplicate anything.
 */
export async function putBlob(blob: Blob, name?: string): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const id = await hashBytes(bytes);
  const existing = await readRecord(id);
  if (existing) return id;

  const record: StoredAsset = { id, blob, type: blob.type || guessType(name), createdAt: Date.now() };
  if (name) record.name = name;

  const db = await openDatabase();
  if (!db) {
    memoryAssets.set(id, record);
    return id;
  }
  try {
    const store = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME);
    await requestResult(store.put(record));
  } catch {
    memoryAssets.set(id, record);
  }
  return id;
}

export async function getBlob(id: string): Promise<Blob | undefined> {
  if (!id) return undefined;
  const record = await readRecord(id);
  return record?.blob;
}

/** Name, type and import time, for the inspector and project export. */
export async function getAssetInfo(id: string): Promise<Omit<StoredAsset, 'blob'> | undefined> {
  const record = await readRecord(id);
  if (!record) return undefined;
  return { id: record.id, type: record.type, name: record.name, createdAt: record.createdAt };
}

const imageCache = new Map<string, Promise<ImageBitmap>>();

/**
 * Decode an asset to an `ImageBitmap`, once per id. Concurrent callers share one
 * decode. Rejects when the blob is missing or the browser cannot decode it.
 */
export function loadImage(id: string): Promise<ImageBitmap> {
  const cached = imageCache.get(id);
  if (cached) return cached;

  const pending = (async (): Promise<ImageBitmap> => {
    const blob = await getBlob(id);
    if (!blob) throw new Error(`Asset ${id} is not in the local store.`);
    if (typeof createImageBitmap !== 'function') {
      throw new Error('This browser cannot decode images for the canvas (createImageBitmap is missing).');
    }
    return createImageBitmap(blob);
  })();

  imageCache.set(id, pending);
  pending.catch(() => imageCache.delete(id));
  return pending;
}

/** Drop a decoded image from memory, e.g. when the source is replaced. */
export function forgetImage(id: string): void {
  imageCache.delete(id);
}

/** Test and HMR helper: empty the in-memory fallback and the decode cache. */
export function clearAssetCaches(): void {
  memoryAssets.clear();
  imageCache.clear();
}
