/** Review H8: evidence references survive the app container moving (iOS update), in the DB and in drafts. */
import { getDb, wipeDatabase } from '../core/db/database';
import { migrateStoredFileUris, needsMigration, resolveUri, setDocumentRootForTests, toStoredUri } from '../core/fieldwork/fileUri';
import { captureMedia } from '../core/media/capture';
import { createMockAdapters } from '../core/native/mocks';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(7)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

const OLD = 'file:///var/mobile/Containers/Data/Application/OLD-UUID/Documents/';
const NEW = 'file:///var/mobile/Containers/Data/Application/NEW-UUID/Documents/';
afterEach(() => setDocumentRootForTests(null));

describe('stored vs resolved URIs', () => {
  it('own evidence becomes bp-doc:// and resolves against the documents folder of the day', () => {
    setDocumentRootForTests(() => OLD);
    const stored = toStoredUri(`${OLD}evidence/f1.jpg`);
    expect(stored).toBe('bp-doc://evidence/f1.jpg');
    setDocumentRootForTests(() => NEW); // the app was updated, the container moved
    expect(resolveUri(stored)).toBe(`${NEW}evidence/f1.jpg`);
  });
  it('an old absolute path from ANOTHER container is still recognised; other URIs are untouched', () => {
    setDocumentRootForTests(() => NEW);
    expect(toStoredUri(`${OLD}evidence/f2.png`)).toBe('bp-doc://evidence/f2.png');
    for (const u of ['mock://x', 'content://media/1', 'file:///tmp/picker/a.jpg', `${OLD}evidence/../etc`]) expect(toStoredUri(u)).toBe(u);
    expect(needsMigration(`${OLD}evidence/f2.png`)).toBe(true);
    expect(needsMigration('bp-doc://evidence/f2.png')).toBe(false);
  });
  it('capture stores the portable form', async () => {
    const n = createMockAdapters({});
    const ref = await captureMedia({ purpose: 'VISIT_PHOTO', source: 'camera' }, { native: n, uuid: () => 'id-1' });
    expect(ref!.localUri).toBe('bp-doc://evidence/id-1.jpg');
  });
});

describe('upgrade of stored references (real SQLite)', () => {
  it('files rows and form drafts with absolute paths are rewritten once; others kept', async () => {
    setDocumentRootForTests(() => NEW);
    await getDb();
    await wipeDatabase();
    const db = await getDb();
    const ins = (id: string, uri: string) =>
      db.runAsync("INSERT INTO files (id, purpose, local_uri, mime, size_bytes, sha256, status, created_at, updated_at) VALUES (?, 'VISIT_PHOTO', ?, 'image/jpeg', 1, 'x', 'PENDING_UPLOAD', 1, 1)", [id, uri]);
    await ins('a', `${OLD}evidence/a.jpg`);
    await ins('b', 'bp-doc://evidence/b.jpg');
    await ins('c', 'content://media/9');
    const draft = { values: { note: 'x' }, files: [{ id: 'd1', localUri: `${OLD}evidence/d1.jpg` }, { id: 'd2', localUri: 'mock://d2' }], savedAt: 1 };
    await db.runAsync("INSERT INTO field_records (entity, id, dataset, version, record, updated_at) VALUES ('form_draft', 'k1', 'form_draft', NULL, ?, 1)", [JSON.stringify(draft)]);
    expect(await migrateStoredFileUris(db, 'form_draft')).toBe(2);
    const rows = await db.getAllAsync<{ id: string; local_uri: string }>('SELECT id, local_uri FROM files ORDER BY id');
    expect(rows.map((r) => r.local_uri)).toEqual(['bp-doc://evidence/a.jpg', 'bp-doc://evidence/b.jpg', 'content://media/9']);
    const rec = JSON.parse((await db.getFirstAsync<{ record: string }>("SELECT record FROM field_records WHERE id = 'k1'"))!.record);
    expect(rec).toEqual({ ...draft, files: [{ id: 'd1', localUri: 'bp-doc://evidence/d1.jpg' }, { id: 'd2', localUri: 'mock://d2' }] });
    expect(resolveUri(rows[0]!.local_uri)).toBe(`${NEW}evidence/a.jpg`);
    expect(await migrateStoredFileUris(db, 'form_draft')).toBe(0);
  });
});
