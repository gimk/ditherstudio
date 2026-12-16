/**
 * Minimal ZIP reader, stored method only: the counterpart of `createZip`.
 *
 * It reads the central directory (so it also handles archives whose local headers
 * carry a data descriptor), checks each entry's CRC-32, and rejects any other
 * compression method with a message a user can act on. No Zip64, no encryption.
 */

import { crc32, type ZipEntry } from './zip';

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;

/** The end-of-central-directory record is 22 bytes plus a comment of up to 65535. */
const EOCD_MIN = 22;
const EOCD_SEARCH = EOCD_MIN + 0xffff;

/** True when the bytes start like a ZIP archive ("PK"). */
export function looksLikeZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5);
}

function findEocd(view: DataView): number {
  const last = view.byteLength - EOCD_MIN;
  const first = Math.max(0, view.byteLength - EOCD_SEARCH);
  for (let at = last; at >= first; at--) {
    if (view.getUint32(at, true) === EOCD_SIG) return at;
  }
  return -1;
}

/**
 * Reads every entry of a stored-only ZIP archive.
 * Throws an `Error` with a plain message when the file is not a readable archive.
 */
export function readZip(bytes: Uint8Array): ZipEntry[] {
  if (bytes.length < EOCD_MIN) throw new Error('This file is not a zip archive.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEocd(view);
  if (eocd < 0) throw new Error('This file is not a zip archive.');

  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];

  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== CENTRAL_SIG) {
      throw new Error('The zip archive is damaged (bad central directory).');
    }
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const compressed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;

    if (method !== 0) {
      throw new Error(
        `The zip entry "${name}" uses compression method ${method}. Only archives saved by this app (no compression) can be opened.`,
      );
    }
    if (compressed !== size) throw new Error(`The zip entry "${name}" is damaged (size mismatch).`);
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== LOCAL_SIG) {
      throw new Error(`The zip entry "${name}" is damaged (bad local header).`);
    }
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    if (dataStart + size > bytes.length) throw new Error(`The zip entry "${name}" is cut short.`);

    const data = bytes.slice(dataStart, dataStart + size);
    if (crc32(data) !== crc) throw new Error(`The zip entry "${name}" is damaged (checksum mismatch).`);
    // Folder entries carry no data and no use here.
    if (name.endsWith('/')) continue;
    entries.push({ name, data });
  }
  return entries;
}
