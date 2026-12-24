/**
 * The second copy of the database key. On Android one short key store fault can make expo-secure-store delete the
 * entry it could not decrypt; with one copy the key, and with it all unsent work, would be gone. The copy is its own
 * entry under its own keychainService, with the same protection; it is read only at a LATER start than the one that
 * found the first entry missing (one fault cannot destroy both), restores the first entry, goes with the database and
 * with a wipe; a phone of an older build gets it at its first open that works. Real SQLite (node).
 */
import * as SQLite from 'expo-sqlite';
import * as SecureStore from 'expo-secure-store';
import * as database from '../core/db/database';
import { actions, DB_RESET_OFFER_AFTER, useApp } from '../core/app';
import { SqliteFileRefStore } from '../core/db/sqliteStores';
import { FakeSQLiteDatabase } from '../testing/nodeSqlite';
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
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => {
    if (mockFaulty.has(k)) throw new Error('Could not decrypt the value');
    return mockSecure.get(k) ?? null;
  }),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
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
const SERVICE = (storage as Record<string, unknown>).DB_KEY_COPY_SERVICE ?? 'beatplan.dbKeyCopy';
const db = database as typeof database & { setUptimeForTests?: (r: () => Promise<number | null>) => void };
const uptime = { ms: 3_600_000 };
const getItem = SecureStore.getItemAsync as jest.Mock;
const setItem = SecureStore.setItemAsync as jest.Mock;
const deleteItem = SecureStore.deleteItemAsync as jest.Mock;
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

describe('the second copy of the database key', () => {
  it('written at the first open, as its own entry with its own keychainService and the same protection; not again', async () => {
    setItem.mockClear();
    await phone();
    expect(mockSecure.get(COPY)).toBe(KEY);
    const writes = setItem.mock.calls.filter((c) => c[0] === COPY);
    expect(writes).toEqual([[COPY, KEY, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, keychainService: SERVICE }]]);
    setItem.mockClear();
    const r = await start();
    expect(r.errors).toEqual([]);
    expect(r.copyRead).toBe(0); // never read while the first entry is there
    expect(setItem.mock.calls.filter((c) => c[0] === COPY)).toEqual([]);
  });

  it('a phone of an older build (no copy) gets it at its first open that works', async () => {
    await phone(false); // the file and the first entry, never opened by this build
    expect(mockSecure.has(COPY)).toBe(false);
    await start(1);
    expect(mockSecure.get(COPY)).toBe(KEY);
  });

  it('one fault removes the first entry: this start does not read the copy; the next start restores the first entry from it', async () => {
    await phone();
    mockSecure.delete(DBK); // e.g. a decrypt fault: expo-secure-store deleted it
    const first = await start(3);
    expect(first.errors).toEqual(['DatabaseKeyMissingError', 'DatabaseKeyMissingError', 'DatabaseKeyMissingError']);
    expect(first.copyRead).toBe(0);
    expect(mockSecure.get(COPY)).toBe(KEY);
    expect(gone()).toBe(0); // not counted: the copy is not read yet
    const next = await start(1);
    expect(next.errors).toEqual([]);
    expect(next.copyRead).toBe(1);
    expect(mockSecure.get(DBK)).toBe(KEY);
    expect(await photos()).toEqual(['f1']);
    expect(gone()).toBe(0);
    // and after that the copy is not read again
    expect((await start(1)).copyRead).toBe(0);
  });

  it('a new phone (key made at its first open): a later fault still waits a start before the copy is read', async () => {
    expect((await start(1)).errors).toEqual([]); // fresh: no file, the key is made, its copy written
    const key = mockSecure.get(DBK)!;
    expect(mockSecure.get(COPY)).toBe(key);
    await (await database.getDb()).runAsync("INSERT INTO files (id,purpose,local_uri,mime,size_bytes,sha256,status,created_at,updated_at) VALUES ('f2','VISIT_PHOTO','evidence/b.jpg','image/jpeg',5,'x','PENDING_UPLOAD',1,1)");
    mockSecure.delete(DBK);
    expect((await start(1)).copyRead).toBe(0);
    const next = await start(1);
    expect([next.errors, next.copyRead, mockSecure.get(DBK)]).toEqual([[], 1, key]);
    expect(await photos()).toEqual(['f2']);
  });

  it('the copy cannot be read at the later start: nothing is decided or changed; the start after restores', async () => {
    await phone();
    mockSecure.delete(DBK);
    await start(1);
    mockFaulty.add(COPY);
    const r = await start(1);
    expect(r.errors).toEqual(['Error']);
    expect(mockSecure.get(COPY)).toBe(KEY);
    expect(mockSecure.has(DBK)).toBe(false);
    expect(gone()).toBe(0);
    mockFaulty.clear();
    expect((await start(1)).errors).toEqual([]);
    expect(mockSecure.get(DBK)).toBe(KEY);
  });

  it('a copy that is not this file\'s key is not used: the key counts as gone', async () => {
    await phone();
    mockSecure.delete(DBK);
    mockSecure.set(COPY, 'bb'.repeat(32));
    await start(1);
    await start(1);
    expect(mockSecure.has(DBK)).toBe(false);
    expect(gone()).toBe(1);
  });

  it('both entries gone: counted from the start that read the copy; offered after 3 such starts and a restart', async () => {
    await phone();
    mockSecure.delete(DBK);
    mockSecure.delete(COPY);
    await start(1);
    expect(gone()).toBe(0);
    await start(1);
    expect(gone()).toBe(1);
    uptime.ms = 5_000; // the phone was restarted
    await start(1);
    await start(1);
    expect(gone()).toBe(DB_RESET_OFFER_AFTER);
    expect(useApp.getState().dbKeyGone).toBe(true);
    expect(mockSecure.has(DBK)).toBe(false); // no key was made
  });

  it('a start without a session: the copy restores the first entry at the later start, without opening the database', async () => {
    await phone();
    mockSecure.delete(DBK);
    const keyed = () => jest.spyOn(SQLite, 'openDatabaseAsync');
    for (const expectRestored of [false, true]) {
      uptime.ms += 60_000;
      await database.newAppStartForTests();
      const opens = keyed();
      const exec = jest.spyOn(FakeSQLiteDatabase.prototype, 'execAsync');
      await actions.start();
      actions.dispose();
      expect(opens.mock.calls.filter((c) => !(c[1] as { useNewConnection?: boolean } | undefined)?.useNewConnection)).toEqual([]);
      expect(exec.mock.calls.filter((c) => /PRAGMA key/.test(String(c[0])))).toEqual([]);
      opens.mockRestore();
      exec.mockRestore();
      expect(mockSecure.get(DBK) ?? null).toBe(expectRestored ? KEY : null);
      expect(gone()).toBe(0);
    }
  });

  it('removed with the database: the entry (with its keychainService) and what was known about it', async () => {
    await phone();
    deleteItem.mockClear();
    await database.destroyDatabase();
    expect(mockSecure.has(COPY)).toBe(false);
    expect(deleteItem.mock.calls).toContainEqual([COPY, { keychainService: SERVICE }]);
    expect(await kv.getItem('db.keyCopy')).toBeNull();
    expect(await kv.getItem('db.keyMissingAt')).toBeNull();
    // the next file gets its own key (default keychainService) and its copy
    setItem.mockClear();
    await database.getDb();
    expect(setItem.mock.calls.find((c) => c[0] === DBK)?.[2]).toEqual({ keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
    expect(mockSecure.get(COPY)).toBe(mockSecure.get(DBK));
    expect(mockSecure.get(DBK)).not.toBe(KEY);
  });

  it('the key store is asked for the copy under its own keychainService', async () => {
    await phone();
    mockSecure.delete(DBK);
    await start(1);
    await start(1);
    expect(getItem.mock.calls).toContainEqual([COPY, { keychainService: SERVICE }]);
    expect(getItem.mock.calls.filter((c) => c[0] === DBK)).toEqual([[DBK]]);
  });
});
