import { describe, it, expect } from 'vitest';
import {
  parseRegistry, openDemos, markDeleted, updateRegistry,
} from '../registry.js';

const row = (site, extra = {}) => ({ date: '2026-12-01T00:00:00.000Z', site, requester: `${site}@adobe.com`, ...extra });

/** A DA file read with a version and written only if that version is still current. */
function fakePlatform(text) {
  const file = { text, version: 1, writes: 0 };
  return {
    file,
    async readContentVersion() { return { text: file.text, version: `"v${file.version}"` }; },
    async writeContentIf(site, path, next, version) {
      if (version !== `"v${file.version}"`) return false;
      Object.assign(file, { text: next, version: file.version + 1, writes: file.writes + 1 });
      return true;
    },
  };
}

describe('demo registry', () => {
  it('reads a single sheet and the first sheet of a multi-sheet file', () => {
    expect(parseRegistry(JSON.stringify({ data: [row('a')] })).data).toEqual([row('a')]);
    expect(parseRegistry(JSON.stringify({ ':names': ['demos'], demos: { data: [row('b')] } })).data).toEqual([row('b')]);
    expect(parseRegistry(null).data).toEqual([]);
  });

  it('has each site open until a row of it is dated deleted, and open again when cloned again', () => {
    const sheet = { data: [row('a'), row('b'), row('a', { deleted: '2026-12-02' }), row('b', { date: '2026-12-03' })] };
    expect([...openDemos(sheet).keys()]).toEqual(['b']);
    expect(openDemos(sheet).get('b').date).toBe('2026-12-03');
    expect(markDeleted(sheet, 'b', 'now')).toBe(true);
    expect(markDeleted(sheet, 'b', 'later')).toBe(false);
    expect(openDemos(sheet).size).toBe(0);
  });

  it('keeps a multi-sheet file as it is when it adds to it', async () => {
    const p = fakePlatform(JSON.stringify({ ':names': ['demos'], ':version': 3, demos: { data: [row('a')] } }));
    await updateRegistry(p, (sheet) => { sheet.data.push(row('b')); return true; });
    const doc = JSON.parse(p.file.text);
    expect(doc[':names']).toEqual(['demos']);
    expect(doc[':version']).toBe(3);
    expect(doc.demos.data.map((r) => r.site)).toEqual(['a', 'b']);
    expect(doc.demos.total).toBe(2);
  });

  it('never writes over a file that is not a sheet', async () => {
    const p = fakePlatform('<html>not a sheet</html>');
    await expect(updateRegistry(p, () => true)).rejects.toThrow('registry_not_a_sheet');
    expect(p.file.writes).toBe(0);
  });

  it('never writes without a version to check against', async () => {
    const p = fakePlatform(JSON.stringify({ data: [row('a')] }));
    p.readContentVersion = async () => ({ text: p.file.text, version: '' });
    await expect(updateRegistry(p, () => true)).rejects.toThrow('registry_unversioned');
    expect(p.file.writes).toBe(0);
  });

  it("doesn't write when nothing changed", async () => {
    const p = fakePlatform(JSON.stringify({ data: [row('a')] }));
    expect(await updateRegistry(p, () => false)).toBe(false);
    expect(p.file.writes).toBe(0);
  });
});
