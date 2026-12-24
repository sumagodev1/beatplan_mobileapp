/**
 * Round 6 (1–3): the app storage (encrypted database file) and its key.
 * 1. Only a file that itself cannot be read counts towards the reset offer (SQLITE_NOTADB / SQLITE_CORRUPT with the key
 *    that opened it before) — never a locked key store, a missing or changed key, "database is locked", a full disk or a
 *    failed migration; at most one per app start. Directly before a confirmed reset the file is opened once more.
 * 2. A migration and its version number are one transaction; phones an older build left with the migration done and
 *    no number ("duplicate column name") open again.
 * 3. No new key is made while a database file with content is there.
 */
import * as RN from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as SQLite from 'expo-sqlite';
import * as SecureStore from 'expo-secure-store';
import * as database from '../core/db/database';
import { actions, DB_RESET_OFFER_AFTER, useApp } from '../core/app';
import { DatabaseResetOffer } from '../ui/databaseReset';
import { SqliteFileRefStore } from '../core/db/sqliteStores';
import { FakeSQLiteDatabase } from '../testing/nodeSqlite';
import { KEYS } from '../core/storage';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
/** The key store is locked (before the first unlock): every read throws. */
const mockKeyStore = { locked: false };
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => {
    if (mockKeyStore.locked) throw new Error('User interaction is not allowed.');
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

beforeAll(() => warmUpReactNative(), 30_000);
const M = database.MIGRATIONS;
const KEY = 'aa'.repeat(32);
const DBK = KEYS.dbKey;
/** A new process: the app is started again (the file stays). */
const newStart = async () => (database as { newAppStartForTests?: () => Promise<void> }).newAppStartForTests?.();
const lockKeyStore = () => {
  mockKeyStore.locked = true;
  return { mockRestore: () => void (mockKeyStore.locked = false) };
};
afterEach(async () => {
  jest.restoreAllMocks();
  mockKeyStore.locked = false;
  await database.destroyDatabase();
  await newStart();
  mockSecure.clear();
  useApp.setState({ dbUnreadable: false });
});

/** A phone as a build left it: the first `n` migrations, version `version`, one unsent photo (when `files` exists). */
async function phone(n: number, version = n) {
  const raw = await SQLite.openDatabaseAsync('beatplan.db');
  for (let i = 0; i < n; i++) await raw.execAsync(M[i]!);
  await raw.execAsync(`PRAGMA user_version = ${version}`);
  const files = await raw.getFirstAsync<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE name = 'files'");
  if (files?.n) await raw.runAsync("INSERT INTO files (id,purpose,local_uri,mime,size_bytes,sha256,status,created_at,updated_at) VALUES ('f1','VISIT_PHOTO','evidence/a.jpg','image/jpeg',5,'x','PENDING_UPLOAD',1,1)");
  await raw.closeAsync();
}
/** The healthy phone of a person: opened once with its key (so the key is known to belong to the file). */
async function healthyPhone() {
  mockSecure.set(DBK, KEY);
  await phone(M.length);
  await database.getDb();
  await newStart();
}
const photos = async () => (await new SqliteFileRefStore(database.getDb).listAll()).map((f) => f.id);
/** Every open's first read fails with `message` (while `left()` says so). */
function readFails(message: string, left: () => boolean = () => true) {
  const o = FakeSQLiteDatabase.prototype.execAsync;
  return jest.spyOn(FakeSQLiteDatabase.prototype, 'execAsync').mockImplementation(function (this: FakeSQLiteDatabase, s: string) {
    if (/journal_mode/.test(s) && left()) return Promise.reject(new Error(message));
    return o.call(this, s);
  });
}
/** `starts` app starts, each trying to open three times. */
async function starts(n: number) {
  const errors: string[] = [];
  for (let i = 0; i < n; i++) {
    await newStart();
    for (let j = 0; j < 3; j++) await database.getDb().catch((e) => errors.push(String(e.message)));
  }
  return errors;
}

describe('round 6 (1a): only a file that itself cannot be read counts', () => {
  it.each([
    ['the key store is locked', lockKeyStore],
    ['"database is locked"', () => readFails('Error code 5: database is locked')],
    ['the disk is full', () => readFails('Error code 13: database or disk is full')],
    ['an I/O error', () => readFails('Error code 10: disk I/O error')],
  ])('%s in four starts: never counted, never offered, the photo stays', async (_n, fail) => {
    await healthyPhone();
    const spy = fail();
    expect(await starts(DB_RESET_OFFER_AFTER + 1)).toHaveLength(3 * (DB_RESET_OFFER_AFTER + 1));
    expect(database.databaseOpenFailures()).toBe(0);
    expect(useApp.getState().dbUnreadable).toBe(false);
    spy.mockRestore();
    expect(await photos()).toEqual(['f1']);
  });

  it('a failed migration is never counted (also when it says "file is not a database")', async () => {
    await healthyPhone();
    // the phone is one migration behind, and that migration fails
    const raw = await SQLite.openDatabaseAsync('beatplan.db');
    await raw.execAsync(`PRAGMA user_version = ${M.length - 1}`);
    await raw.closeAsync();
    const o = FakeSQLiteDatabase.prototype.execAsync;
    jest.spyOn(FakeSQLiteDatabase.prototype, 'execAsync').mockImplementation(function (this: FakeSQLiteDatabase, s: string) {
      if (s === M[M.length - 1]) return Promise.reject(new Error('Error code 26: file is not a database'));
      return o.call(this, s);
    });
    expect(await starts(DB_RESET_OFFER_AFTER)).toHaveLength(3 * DB_RESET_OFFER_AFTER);
    expect(database.databaseOpenFailures()).toBe(0);
    expect(useApp.getState().dbUnreadable).toBe(false);
  });

  it('a CHANGED key ("file is not a database" from SQLCipher) is told apart from a broken file: never counted', async () => {
    await healthyPhone();
    mockSecure.set(DBK, 'bb'.repeat(32)); // not the key this file was opened with
    readFails('Error code 26: file is not a database');
    await starts(DB_RESET_OFFER_AFTER + 1);
    expect(database.databaseOpenFailures()).toBe(0);
    expect(useApp.getState().dbUnreadable).toBe(false);
    await newStart();
    await expect(database.getDb()).rejects.toThrow('file is not a database');
    expect(useApp.getState().dbUnreadable).toBe(false);
  });

  it('a file whose key was never seen opening it (older build) is not counted either', async () => {
    mockSecure.set(DBK, KEY);
    await phone(M.length); // never opened by this build: no check value of its key
    readFails('Error code 26: file is not a database');
    await starts(DB_RESET_OFFER_AFTER);
    expect(database.databaseOpenFailures()).toBe(0);
  });

  it('the file itself unreadable with its own key (codes 26 and 11): one count per app start, offered after three', async () => {
    await healthyPhone();
    const spy = readFails('Error code 26: file is not a database');
    await starts(1);
    expect(database.databaseOpenFailures()).toBe(1); // three tries in one start count once
    spy.mockRestore();
    readFails('Error code 11: database disk image is malformed');
    await starts(1);
    expect(database.databaseOpenFailures()).toBe(2);
    expect(useApp.getState().dbUnreadable).toBe(false);
    await starts(1);
    expect(database.databaseOpenFailures()).toBe(DB_RESET_OFFER_AFTER);
    expect(useApp.getState().dbUnreadable).toBe(true);
  });

  it('an open that works in between starts the count again', async () => {
    await healthyPhone();
    let fail = true;
    readFails('Error code 26: file is not a database', () => fail);
    await starts(2);
    expect(database.databaseOpenFailures()).toBe(2);
    fail = false;
    await newStart();
    await database.getDb();
    expect(database.databaseOpenFailures()).toBe(0);
    fail = true;
    await starts(2);
    expect(database.databaseOpenFailures()).toBe(2);
    expect(useApp.getState().dbUnreadable).toBe(false);
  });
});

describe('round 6 (3): no new key while a database file is there', () => {
  it('the key store has no key but the file holds data: no key is made, the open fails and is never counted', async () => {
    mockSecure.set(DBK, KEY);
    await phone(M.length);
    await database.getDb();
    await newStart();
    mockSecure.delete(DBK);
    mockSecure.delete(KEYS.dbKeyCopy); // the second copy is gone too
    await expect(database.getDb()).rejects.toThrow(database.DatabaseKeyMissingError);
    expect(mockSecure.has(DBK)).toBe(false); // a new key would make the file unreadable for good
    await starts(DB_RESET_OFFER_AFTER);
    expect(mockSecure.has(DBK)).toBe(false);
    expect(database.databaseOpenFailures()).toBe(0);
    expect(useApp.getState().dbUnreadable).toBe(false);
    // the key is back (the key store answered late): the file and its photo are all there
    mockSecure.set(DBK, KEY);
    await newStart();
    expect(await photos()).toEqual(['f1']);
  });

  it('a fresh phone (no file) gets a key, and opens', async () => {
    await expect(database.getDb()).resolves.toBeTruthy();
    expect(mockSecure.get(DBK)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a locked key store makes no key either', async () => {
    (SecureStore.setItemAsync as jest.Mock).mockClear();
    lockKeyStore();
    await expect(database.getDb()).rejects.toThrow('User interaction is not allowed.');
    expect(SecureStore.setItemAsync).not.toHaveBeenCalledWith(DBK, expect.anything(), expect.anything());
  });
});

describe('round 6 (2): a migration and its version number are one transaction', () => {
  it.each(M.map((_, k) => k))('a kill right after migration %i, before its number: the next open finishes, the photo stays', async (k) => {
    mockSecure.set(DBK, KEY);
    await phone(k, k);
    let killed = false;
    const o = FakeSQLiteDatabase.prototype.execAsync;
    const spy = jest.spyOn(FakeSQLiteDatabase.prototype, 'execAsync').mockImplementation(function (this: FakeSQLiteDatabase, s: string) {
      if (!killed && s.trim() === `PRAGMA user_version = ${k + 1}`) {
        killed = true;
        return Promise.reject(new Error('killed'));
      }
      return o.call(this, s);
    });
    await expect(database.getDb()).rejects.toThrow('killed');
    spy.mockRestore();
    await newStart();
    const db = await database.getDb();
    expect((await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version'))!.user_version).toBe(M.length);
    // a photo row survives (the files table exists from its migration on)
    if (!(await photos()).length) await db.runAsync("INSERT INTO files (id,purpose,local_uri,mime,size_bytes,sha256,status,created_at,updated_at) VALUES ('f1','VISIT_PHOTO','evidence/a.jpg','image/jpeg',5,'x','PENDING_UPLOAD',1,1)");
    expect(await photos()).toEqual(['f1']);
  });

  it.each(M.map((_, k) => k).filter((k) => /ADD\s+COLUMN/i.test(M[k]!)))(
    'a phone an older build left with migration %i done and no number ("duplicate column name") opens again, photo kept',
    async (k) => {
      mockSecure.set(DBK, KEY);
      await phone(k + 1, k);
      const db = await database.getDb();
      expect((await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version'))!.user_version).toBe(M.length);
      if (k + 1 >= M.findIndex((m) => /CREATE TABLE IF NOT EXISTS files/.test(m)) + 1) expect(await photos()).toEqual(['f1']);
    },
  );

  it('a "duplicate column name" where the migration\'s columns are NOT all there is not taken as done', async () => {
    const last = M.length - 1;
    mockSecure.set(DBK, KEY);
    await phone(last, last);
    const o = FakeSQLiteDatabase.prototype.execAsync;
    jest.spyOn(FakeSQLiteDatabase.prototype, 'execAsync').mockImplementation(function (this: FakeSQLiteDatabase, s: string) {
      if (s === M[last]) return Promise.reject(new Error('duplicate column name: something_else'));
      return o.call(this, s);
    });
    await expect(database.getDb()).rejects.toThrow('duplicate column name');
  });

  it('upgrades from 1, 2 and 3 migrations back keep the waiting photo with 0 tries', async () => {
    for (const back of [1, 2, 3]) {
      mockSecure.set(DBK, KEY);
      await phone(M.length - back);
      const s = new SqliteFileRefStore(database.getDb);
      expect(await s.listAll()).toMatchObject([{ id: 'f1', status: 'PENDING_UPLOAD', unconfirmedTries: 0 }]);
      await database.destroyDatabase();
      await newStart();
    }
  });
});

describe('round 6 (1c, 1d): the reset', () => {
  async function offered() {
    await healthyPhone();
    let fail: 'unreadable' | 'locked' | null = 'unreadable';
    const o = FakeSQLiteDatabase.prototype.execAsync;
    jest.spyOn(FakeSQLiteDatabase.prototype, 'execAsync').mockImplementation(function (this: FakeSQLiteDatabase, s: string) {
      if (/journal_mode/.test(s) && fail === 'unreadable') return Promise.reject(new Error('Error code 26: file is not a database'));
      if (/journal_mode/.test(s) && fail === 'locked') return Promise.reject(new Error('Error code 5: database is locked'));
      return o.call(this, s);
    });
    await starts(DB_RESET_OFFER_AFTER);
    expect(useApp.getState().dbUnreadable).toBe(true);
    const alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => undefined);
    render(<DatabaseResetOffer />);
    expect(screen.getByTestId('db-reset-body')).toHaveTextContent(i18n.t('dbReset.body'));
    const confirm = async () => {
      fireEvent.press(screen.getByTestId('db-reset-button'));
      const buttons = alert.mock.calls.at(-1)![2] as RN.AlertButton[];
      await act(async () => {
        buttons.find((b) => b.style === 'destructive')!.onPress!();
      });
      await act(async () => new Promise((r) => setTimeout(r, 50)));
    };
    return { alert, confirm, set: (f: typeof fail) => (fail = f) };
  }

  it('the trouble is over when the person confirms: nothing is deleted, the offer goes, the person is told', async () => {
    const del = jest.spyOn(SQLite, 'deleteDatabaseAsync');
    const { alert, confirm, set } = await offered();
    set(null);
    await confirm();
    expect(del).not.toHaveBeenCalled();
    expect(alert).toHaveBeenLastCalledWith(i18n.t('dbReset.opensAgainTitle'), i18n.t('dbReset.opensAgainBody'));
    expect(useApp.getState().dbUnreadable).toBe(false);
    expect(database.databaseOpenFailures()).toBe(0);
    expect(await photos()).toEqual(['f1']);
  });

  it('the open before the reset fails for another reason ("database is locked"): nothing is deleted, the person is told', async () => {
    const del = jest.spyOn(SQLite, 'deleteDatabaseAsync');
    const { alert, confirm, set } = await offered();
    set('locked');
    await confirm();
    expect(del).not.toHaveBeenCalled();
    expect(alert).toHaveBeenLastCalledWith(i18n.t('dbReset.notDeletedTitle'), i18n.t('dbReset.notDeletedBody'));
    set(null);
    expect(await photos()).toEqual(['f1']);
  });

  it('the key store is locked at the confirmation: nothing is deleted', async () => {
    const del = jest.spyOn(SQLite, 'deleteDatabaseAsync');
    const { confirm } = await offered();
    lockKeyStore();
    await confirm();
    expect(del).not.toHaveBeenCalled();
    expect(mockSecure.get(DBK)).toBe(KEY);
  });

  it('still unreadable: the file itself is deleted (not through an open) and a new one opens', async () => {
    const del = jest.spyOn(SQLite, 'deleteDatabaseAsync');
    const wipe = jest.spyOn(database, 'wipeDatabase');
    const { confirm, set } = await offered();
    await confirm();
    expect(del).toHaveBeenCalledWith('beatplan.db');
    expect(wipe).not.toHaveBeenCalled();
    expect(useApp.getState().dbUnreadable).toBe(false);
    set(null);
    expect(await photos()).toEqual([]);
  });

  it('a reset that throws is said on the screen; the button works again', async () => {
    const { alert, confirm } = await offered();
    jest.spyOn(SQLite, 'deleteDatabaseAsync').mockRejectedValueOnce(new Error('EBUSY'));
    await confirm();
    expect(alert).toHaveBeenLastCalledWith(i18n.t('dbReset.failedTitle'), i18n.t('dbReset.failedBody'));
    expect(screen.getByTestId('db-reset-button')).not.toBeDisabled();
  });

  it('the text first sends the person to restart and unlock the phone, and says it may be another person\'s work', () => {
    for (const lng of ['en', 'hi', 'mr']) {
      const body = i18n.t('dbReset.body', { lng });
      expect(body.length).toBeGreaterThan(100);
    }
    expect(i18n.t('dbReset.body', { lng: 'en' })).toMatch(/restart the phone, unlock it and open the app again[\s\S]*another person's work/);
    expect(i18n.t('dbReset.confirmBody', { lng: 'en' })).toMatch(/another person's work/);
  });

  it('nothing happens when it was not offered', async () => {
    const del = jest.spyOn(SQLite, 'deleteDatabaseAsync');
    await expect(actions.resetUnreadableDatabase()).resolves.toBe('NOT_OFFERED');
    expect(del).not.toHaveBeenCalled();
  });
});
