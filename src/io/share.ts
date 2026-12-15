/**
 * Generic share-link codec.
 *
 * Knows nothing about the document it carries: it takes and returns plain JSON
 * values (`unknown`). A payload is `<version>.<body>`:
 *
 *   - `1.` deflate-raw of the UTF-8 JSON, then base64url.
 *   - `0.` plain UTF-8 JSON, then base64url. Written only where CompressionStream
 *     is unavailable; every version can read it.
 *
 * base64url (`+/` -> `-_`, padding dropped) because `+` and `=` get escaped or
 * split by chat clients and mail readers, which is where these links travel.
 */

const VERSION_PLAIN = '0';
const VERSION_DEFLATE = '1';

/** Default query parameter that carries the payload. */
export const SHARE_PARAM = 's';

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, '='));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function collectStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** Encodes a JSON value into a payload string. Async because CompressionStream is. */
export async function encodeShare(value: unknown): Promise<string> {
  const raw = new TextEncoder().encode(JSON.stringify(value));
  try {
    if (typeof CompressionStream === 'undefined') throw new Error('no CompressionStream');
    const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const deflated = await collectStream(stream);
    return `${VERSION_DEFLATE}.${bytesToBase64Url(deflated)}`;
  } catch {
    return `${VERSION_PLAIN}.${bytesToBase64Url(raw)}`;
  }
}

/**
 * Decodes a payload string. Returns `undefined` when the payload is malformed,
 * has an unknown version, or needs DecompressionStream and the browser has none.
 * Never throws.
 */
export async function decodeShare(payload: string): Promise<unknown> {
  try {
    const dot = payload.indexOf('.');
    if (dot < 0) return undefined;
    const version = payload.slice(0, dot);
    const bytes = base64UrlToBytes(payload.slice(dot + 1));
    if (version === VERSION_PLAIN) {
      return JSON.parse(new TextDecoder().decode(bytes));
    }
    if (version === VERSION_DEFLATE) {
      if (typeof DecompressionStream === 'undefined') return undefined;
      const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return JSON.parse(new TextDecoder().decode(await collectStream(stream)));
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** Builds a link to the current page with the encoded value in a query parameter. */
export async function buildShareUrl(value: unknown, param: string = SHARE_PARAM): Promise<string> {
  const url = new URL(window.location.origin + window.location.pathname);
  url.searchParams.set(param, await encodeShare(value));
  return url.toString();
}

/** Reads and decodes the value from the current URL, or `undefined` when absent or invalid. */
export async function readShareFromUrl(param: string = SHARE_PARAM): Promise<unknown> {
  const packed = new URLSearchParams(window.location.search).get(param);
  return packed ? decodeShare(packed) : undefined;
}
