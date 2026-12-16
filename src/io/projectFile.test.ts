import { describe, expect, it } from 'vitest';

import { createDefaultProject } from '../core/document/defaults';
import { normalizeProject } from '../core/document/normalize';
import type { Project } from '../core/document/types';
import {
  buildProjectZip,
  collectAssetIds,
  documentAssetIds,
  importOpenedProject,
  projectFromJson,
  projectToJson,
  projectZipEntries,
  readProjectBytes,
  remapAssetIds,
  type AssetStoreAccess,
} from './projectFile';
import { createZip } from './zip';

function withContent(content: unknown, assetId = 'src1'): Project {
  const base = createDefaultProject();
  return {
    ...base,
    source: { ...base.source, assetId },
    grids: [
      {
        ...base.grids[0],
        contents: [
          {
            ...base.grids[0].contents[0],
            content: content as Project['grids'][number]['contents'][number]['content'],
          },
        ],
      },
    ],
  };
}

const imagesDoc = (): Project =>
  withContent({ type: 'images', setId: 'set1', fit: 'fill', order: 'brightness', pick: 'match', variety: 0.3 });
const fontDoc = (): Project =>
  withContent({ type: 'glyphs', chars: ' .#', font: { family: 'user-abc', assetId: 'font1' }, order: 'coverage' });

describe('project json', () => {
  it('document -> json -> normalize gives an equal document', () => {
    for (const doc of [createDefaultProject(), imagesDoc(), fontDoc()]) {
      const normalized = normalizeProject(doc);
      expect(projectFromJson(projectToJson(normalized))).toEqual(normalized);
    }
  });

  it('rejects text that is not a project', () => {
    expect(() => projectFromJson('not json')).toThrow(/not valid JSON/);
    expect(() => projectFromJson('[1,2]')).toThrow(/not a project/);
  });
});

describe('asset ids', () => {
  it('finds the source, the set manifest and its images, and the font', async () => {
    expect(documentAssetIds(imagesDoc())).toEqual({ source: 'src1', sets: ['set1'], fonts: [] });
    expect(documentAssetIds(fontDoc())).toEqual({ source: 'src1', sets: [], fonts: ['font1'] });

    const found = await collectAssetIds(imagesDoc(), async (id) => (id === 'set1' ? ['i1', 'i2', 'i1'] : []));
    expect(found.ids).toEqual(['src1', 'set1', 'i1', 'i2']);
    expect(found.unreadable).toEqual([]);

    const font = await collectAssetIds(fontDoc(), async () => []);
    expect(font.ids).toEqual(['src1', 'font1']);
  });

  it('lists a manifest it cannot read, and skips an empty source', async () => {
    const doc = { ...imagesDoc(), source: { ...imagesDoc().source, assetId: '' } };
    const found = await collectAssetIds(doc, async () => {
      throw new Error('gone');
    });
    expect(found.ids).toEqual(['set1']);
    expect(found.unreadable).toEqual(['set1']);
  });
});

function memoryStore(blobs: Record<string, string>, sets: Record<string, string[]>): AssetStoreAccess & { puts: string[] } {
  const puts: string[] = [];
  return {
    puts,
    getBlob: async (id) => (id in blobs ? new Blob([blobs[id]]) : undefined),
    getInfo: async (id) => ({ name: `${id}.bin`, type: 'application/octet-stream' }),
    loadItems: async (id) => sets[id] ?? [],
    put: async (blob, name) => {
      const id = `new-${name ?? ''}`;
      puts.push(id);
      void blob;
      return id;
    },
  };
}

describe('project zip', () => {
  it('round-trips the document and every asset', async () => {
    const doc = normalizeProject(imagesDoc());
    const store = memoryStore({ src1: 'SRC', set1: '{"kind":"imageSet"}', i1: 'ONE', i2: 'TWO' }, { set1: ['i1', 'i2'] });
    const { blob, missing } = await buildProjectZip(doc, store);
    expect(missing).toEqual([]);

    const opened = readProjectBytes(new Uint8Array(await blob.arrayBuffer()));
    expect(opened.project).toEqual(doc);
    expect(opened.assets.map((a) => a.id)).toEqual(['src1', 'set1', 'i1', 'i2']);
    expect(new TextDecoder().decode(opened.assets[2].bytes)).toBe('ONE');
    expect(opened.assets[0].name).toBe('src1.bin');
  });

  it('reports an asset that is not in the store', async () => {
    const { missing } = await buildProjectZip(normalizeProject(fontDoc()), memoryStore({ src1: 'S' }, {}));
    expect(missing).toEqual(['font1']);
  });

  it('opens a plain json file with no assets, and a zip without project.json fails', () => {
    const doc = normalizeProject(createDefaultProject());
    const opened = readProjectBytes(new TextEncoder().encode(projectToJson(doc)));
    expect(opened).toEqual({ project: doc, assets: [] });
    return createZip([{ name: 'x.txt', data: new Uint8Array(1) }])
      .arrayBuffer()
      .then((buffer) => expect(() => readProjectBytes(new Uint8Array(buffer))).toThrow(/no project\.json/));
  });

  it('writes project.json first', () => {
    const entries = projectZipEntries(createDefaultProject(), [{ id: 'a', bytes: new Uint8Array(1) }]);
    expect(entries.map((e) => e.name)).toEqual(['project.json', 'manifest.json', 'assets/a']);
  });
});

describe('import', () => {
  it('keeps the document when the store gives the saved ids back', async () => {
    const doc = normalizeProject(imagesDoc());
    const opened = {
      project: doc,
      assets: [
        { id: 'src1', bytes: new Uint8Array(1) },
        { id: 'set1', bytes: new TextEncoder().encode('{"kind":"imageSet","items":["i1"]}') },
        { id: 'i1', bytes: new Uint8Array(1) },
      ],
    };
    const result = await importOpenedProject(opened, { put: async () => 'same' });
    // Ids differ here because the fake store returns one id: references are rewritten.
    expect(result.source.assetId).toBe('same');

    const ids = new Map<number, string>();
    let n = 0;
    const echo = await importOpenedProject(opened, {
      put: async (blob) => {
        void blob;
        const id = ['src1', 'i1', 'set1'][n++];
        ids.set(n, id);
        return id;
      },
    });
    expect(echo).toEqual(doc);
  });

  it('remaps source, set and font ids', () => {
    const map = new Map([['src1', 'S'], ['set1', 'T'], ['font1', 'F']]);
    expect(remapAssetIds(imagesDoc(), map).grids[0].contents[0].content).toMatchObject({ setId: 'T' });
    expect(remapAssetIds(fontDoc(), map).grids[0].contents[0].content).toMatchObject({ font: { assetId: 'F' } });
    expect(remapAssetIds(fontDoc(), map).source.assetId).toBe('S');
  });
});
