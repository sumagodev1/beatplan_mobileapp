/**
 * Review of 0588066: the note a wipe leaves when its file cannot be deleted never deletes a new person's work. It is
 * acted on by ANY open (also in the same app run, before anyone works in the cleared file), a note a later wipe could
 * not remove makes the next open delete again (nothing there) instead of deleting a healthy new file at the next
 * start, the file or the note that cannot be removed opens nothing, and a note that cannot be read decides nothing.
 * Harness of the review of 5f6e767: the reviewer's kill table for the second copy of the database key, with expectations. The app is
 * killed before every single write of an upgrade, a fault start, a restore, a destroy and a new install; after that
 * the next starts must open the file with all its work (or, after a destroy, a new empty file), with the first entry
 * and the copy holding the same key. Plus: a key store fault that lasts over two starts (the key store is tested
 * before the copy is read, so the copy is never touched), a copy that is opened before it becomes the first entry,
 * removals that fail, reinstalls and restored iPhones. Real SQLite (node).
 */
import * as SQLite from 'expo-sqlite';
import * as SecureStore from 'expo-secure-store';
import * as database from '../core/db/database';
import { actions, useApp } from '../core/app';
import { SqliteFileRefStore } from '../core/db/sqliteStores';
import * as storage from '../core/storage';
import { stopApp } from '../testing/stopApp';
import { warmUpReactNative } from '../testing/warmUp';

const { KEYS, kv } = storage;
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
/** Entries whose read throws (a key store fault on that entry only). */
const mockFaulty = new Set<string>();
const mockForeground = { active: true };
const mockFault = { on: false };
/** process death: from the n-th write on nothing happens any more */
const mockKill = { at: Infinity, n: 0, dead: false, log: [] as string[] };
const mockStep = (what: string) => {
  if (mockKill.dead) throw new Error('DEAD');
  if (mockKill.n + 1 > mockKill.at) { mockKill.dead = true; throw new Error('DEAD'); }
  mockKill.n++; mockKill.log.push(what);
};
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => {
    if (mockKill.dead) throw new Error('DEAD');
    if (mockFaulty.has(k)) throw new Error('Could not decrypt the value');
    if (mockFault.on) { mockSecure.delete(k); return null; } // containsAlias "false" -> the library deletes the entry
    return mockSecure.get(k) ?? null;
  }),
  setItemAsync: jest.fn(async (k: string, v: string) => { mockStep('secure.set ' + k); if (mockFault.on) throw new Error('KeyStoreException'); mockSecure.set(k, v); }),
  deleteItemAsync: jest.fn(async (k: string) => { mockStep('secure.remove ' + k); mockSecure.delete(k); }),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: false, isInternetReachable: false })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() }, useRouter: () => ({}), useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.setTimeout(60_000);

const M = database.MIGRATIONS;
const KEY = 'aa'.repeat(32);
const DBK = KEYS.dbKey;
const COPY = (KEYS as Record<string, string>).dbKeyCopy ?? 'db_encryption_key_copy';
const db = database as typeof database & { setUptimeForTests?: (r: () => Promise<number | null>) => void };
const uptime = { ms: 3_600_000 };
const getItem = SecureStore.getItemAsync as jest.Mock;
const gone = () => database.databaseKeyGoneStarts();

beforeAll(() => warmUpReactNative(), 30_000);
afterAll(stopApp);
beforeEach(() => {
  database.setForegroundCheckForTests(() => mockForeground.active);
  uptime.ms = 3_600_000;
  db.setUptimeForTests?.(async () => uptime.ms);
});
afterEach(async () => {
  jest.restoreAllMocks();
  actions.dispose();
  mockFaulty.clear();
  mockForeground.active = true;
  await database.destroyDatabase();
  await database.newAppStartForTests();
  mockSecure.clear();
  useApp.setState({ dbUnreadable: false, dbKeyGone: false, storageUnavailable: false, session: 'unknown' });
});

/** The phone as a build left it (all migrations, one waiting photo); `open` = opened once with its key. */
async function phone(open = true) {
  mockSecure.set(DBK, KEY);
  const raw = await SQLite.openDatabaseAsync('beatplan.db');
  for (const m of M) await raw.execAsync(m);
  await raw.execAsync(`PRAGMA user_version = ${M.length}`);
  await raw.runAsync("INSERT INTO files (id,purpose,local_uri,mime,size_bytes,sha256,status,created_at,updated_at) VALUES ('f1','VISIT_PHOTO','evidence/a.jpg','image/jpeg',5,'x','PENDING_UPLOAD',1,1)");
  await raw.closeAsync();
  if (open) {
    await database.getDb();
    await database.newAppStartForTests();
  }
}
const photos = async () => (await new SqliteFileRefStore(database.getDb).listAll()).map((f) => f.id);
/** One app start (a new process) that tries to open `tries` times; what it read from the key store. */
async function start(tries = 3) {
  uptime.ms += 60_000;
  await database.newAppStartForTests();
  getItem.mockClear();
  const errors: string[] = [];
  for (let i = 0; i < tries; i++) await database.getDb().catch((e) => errors.push(String((e as Error).name)));
  return { errors, copyRead: getItem.mock.calls.filter((c) => c[0] === COPY).length };
}



const realSet = kv.setItem.bind(kv);
const realRemove = kv.removeItem.bind(kv);
const realGet = kv.getItem.bind(kv);
const realDel = SQLite.deleteDatabaseAsync;
/** The process dies before the `at`-th write (key store, the db.* hints, the file's deletion); later calls fail. */
function arm(at: number) {
  Object.assign(mockKill, { at, n: 0, dead: false, log: [] });
  kv.setItem = async (k, v) => {
    if (k.startsWith('db.')) mockStep('kv.set ' + k);
    else if (mockKill.dead) throw new Error('DEAD');
    return realSet(k, v);
  };
  kv.removeItem = async (k) => {
    if (k.startsWith('db.')) mockStep('kv.remove ' + k);
    else if (mockKill.dead) throw new Error('DEAD');
    return realRemove(k);
  };
  kv.getItem = async (k) => {
    if (mockKill.dead) throw new Error('DEAD');
    return realGet(k);
  };
  jest.spyOn(SQLite, 'deleteDatabaseAsync').mockImplementation(async (n) => {
    mockStep('delete file');
    return realDel(n);
  });
}
function disarm() {
  Object.assign(mockKill, { at: Infinity, dead: false });
  kv.setItem = realSet;
  kv.removeItem = realRemove;
  kv.getItem = realGet;
  (SQLite.deleteDatabaseAsync as jest.Mock).mockRestore?.();
}
afterEach(() => {
  disarm();
  mockFault.on = false;
});
async function clean() {
  disarm();
  mockFault.on = false;
  await database.destroyDatabase().catch(() => undefined);
  await database.newAppStartForTests();
  mockSecure.clear();
  for (const k of ['db.keyCopy', 'db.keyMissingAt', 'db.keyCheck', 'db.keyGoneStarts']) await kv.removeItem(k);
  useApp.setState({ dbKeyGone: false });
}
const add = async (id: string) => (await database.getDb()).runAsync("INSERT INTO files (id,purpose,local_uri,mime,size_bytes,sha256,status,created_at,updated_at) VALUES (?,'VISIT_PHOTO','evidence/b.jpg','image/jpeg',5,'x','PENDING_UPLOAD',1,1)", [id]);
const note = () => kv.getItem('db.deleteAtStart');
const nextStarts = async () => {
  const r: unknown[] = [];
  for (let i = 0; i < 3; i++) {
    const x = await start(1);
    r.push(x.errors.length ? x.errors : await photos());
  }
  return r;
};
const NEW = [['NEW-PERSON'], ['NEW-PERSON'], ['NEW-PERSON']];
/** the wipe as clearLocalData does it; the file cannot be deleted `fails` times in a row */
async function wipe(fails: number) {
  const del = jest.spyOn(SQLite, 'deleteDatabaseAsync');
  for (let i = 0; i < fails; i++) del.mockRejectedValueOnce(new Error('Unable to delete the database file'));
  await database.destroyDatabase().catch(async () => {
    await database.wipeDatabase();
  });
  await storage.secure.remove(DBK);
  await storage.secure.remove(COPY);
  return del;
}
const failRemovingNote = () => {
  const rm = kv.removeItem;
  kv.removeItem = async (k: string) => {
    if (k === 'db.deleteAtStart') throw new Error('disk full');
    return rm(k);
  };
  return () => (kv.removeItem = rm);
};

describe('case 1: the wipe cannot delete the file; another person signs in WITHOUT a restart', () => {
  it('the wipe deletes it at its second try: the new person works in a new file, kept at every later start', async () => {
    await clean();
    await phone();
    await database.getDb();
    await wipe(1);
    await add('NEW-PERSON');
    expect([await photos(), await note()]).toEqual([['NEW-PERSON'], null]);
    expect(await nextStarts()).toEqual(NEW);
  });
  it('still not deletable in the wipe: rows cleared, the connection closed; the next open deletes the file before the new person works', async () => {
    await clean();
    await phone();
    await database.getDb();
    await wipe(2);
    expect(await note()).not.toBeNull();
    await add('NEW-PERSON');
    expect([await photos(), await note()]).toEqual([['NEW-PERSON'], null]);
    expect(await nextStarts()).toEqual(NEW);
  });
  it('not deletable at all in this run: nothing is opened (no work goes into the cleared file); later it is deleted and the new file kept', async () => {
    await clean();
    await phone();
    await database.getDb();
    const del = await wipe(2);
    del.mockRejectedValue(new Error('Unable to delete the database file'));
    await expect(add('X')).rejects.toThrow('Unable to delete');
    expect(gone()).toBe(0);
    del.mockRestore();
    await add('NEW-PERSON');
    expect(await nextStarts()).toEqual(NEW);
  });
});

describe('case 2: a later wipe deletes the file but cannot remove the note', () => {
  it('the new person\'s file (made after it) is never deleted at the next start', async () => {
    await clean();
    await phone();
    await wipe(1 + 1); // the note stays (file not deletable in the wipe and its fallback)
    const restore = failRemovingNote();
    await wipe(0);
    restore();
    expect(await note()).not.toBeNull();
    await add('NEW-PERSON');
    expect([await photos(), await note()]).toEqual([['NEW-PERSON'], null]);
    expect(await nextStarts()).toEqual(NEW);
  });
  it('the note still cannot be removed at the open: nothing opens (the next start would delete the new file); then it works', async () => {
    await clean();
    await phone();
    await wipe(2);
    const restore = failRemovingNote();
    await wipe(0);
    await expect(add('X')).rejects.toThrow('disk full');
    restore();
    await add('NEW-PERSON');
    expect(await nextStarts()).toEqual(NEW);
  });
});

describe('the next start', () => {
  it('the file goes but the note cannot be removed: nothing opens; then the new person\'s file is kept', async () => {
    await clean();
    await phone();
    await wipe(2);
    await database.newAppStartForTests();
    const restore = failRemovingNote();
    await expect(add('X')).rejects.toThrow('disk full');
    restore();
    await add('NEW-PERSON');
    expect(await nextStarts()).toEqual(NEW);
  });
  it('the note cannot be read once: nothing opens and nothing is decided about the key at that start', async () => {
    await clean();
    await phone();
    await wipe(2);
    await database.newAppStartForTests();
    const g = kv.getItem;
    let n = 0;
    kv.getItem = async (k: string) => {
      if (k === 'db.deleteAtStart' && !n++) throw new Error('io');
      return g(k);
    };
    await expect(add('X')).rejects.toThrow('io');
    await database.checkDatabaseKeyWithoutOpening();
    kv.getItem = g;
    expect([gone(), useApp.getState().dbKeyGone]).toEqual([0, false]);
    await add('NEW-PERSON');
    expect(await nextStarts()).toEqual(NEW);
  });
  it('killed before any write of the next start: the new person\'s work is never deleted later', async () => {
    await clean();
    await phone();
    await wipe(2);
    await database.newAppStartForTests();
    arm(Infinity);
    await database.getDb();
    const steps = [...mockKill.log];
    disarm();
    expect(steps.length).toBeGreaterThan(0);
    const bad: string[] = [];
    for (let i = 0; i < steps.length; i++) {
      await clean();
      await phone();
      await wipe(2);
      await database.newAppStartForTests();
      arm(i);
      await database.getDb().catch(() => undefined);
      disarm();
      await database.newAppStartForTests();
      await start(1);
      const a = await add('NEW-PERSON').then(() => 'ok', (x) => String(x));
      const after = a === 'ok' ? await nextStarts() : a;
      if (JSON.stringify(after) !== JSON.stringify(NEW)) bad.push(`${steps[i]}: ${JSON.stringify(after)}`);
    }
    expect(bad).toEqual([]);
  });
});
