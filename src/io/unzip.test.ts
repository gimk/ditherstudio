import { describe, expect, it } from 'vitest';

import { readZip, looksLikeZip } from './unzip';
import { createZip } from './zip';

async function zipBytes(entries: { name: string; data: Uint8Array }[]): Promise<Uint8Array> {
  return new Uint8Array(await createZip(entries, new Date(2026, 0, 1)).arrayBuffer());
}

describe('readZip', () => {
  it('round-trips names and bytes from createZip', async () => {
    const entries = [
      { name: 'project.json', data: new TextEncoder().encode('{"a":1}') },
      { name: 'assets/ab12', data: Uint8Array.from([0, 1, 2, 253, 254, 255]) },
      { name: 'assets/ünï.bin', data: new Uint8Array(0) },
    ];
    const bytes = await zipBytes(entries);
    expect(looksLikeZip(bytes)).toBe(true);
    const back = readZip(bytes);
    expect(back.map((e) => e.name)).toEqual(entries.map((e) => e.name));
    back.forEach((e, i) => expect(Array.from(e.data)).toEqual(Array.from(entries[i].data)));
  });

  it('rejects a method other than stored, with a clear error', async () => {
    const bytes = await zipBytes([{ name: 'a.txt', data: Uint8Array.from([1, 2, 3]) }]);
    const view = new DataView(bytes.buffer);
    // Patch the central directory record: method at offset 10 of the record.
    const eocd = bytes.length - 22;
    const central = view.getUint32(eocd + 16, true);
    view.setUint16(central + 10, 8, true);
    expect(() => readZip(bytes)).toThrow(/compression method 8/);
  });

  it('rejects data that is not a zip, and a damaged entry', async () => {
    expect(() => readZip(new Uint8Array(100))).toThrow(/not a zip/);
    const bytes = await zipBytes([{ name: 'a.txt', data: Uint8Array.from([1, 2, 3]) }]);
    bytes[30 + 'a.txt'.length] ^= 0xff; // flip the first data byte
    expect(() => readZip(bytes)).toThrow(/checksum/);
  });
});
