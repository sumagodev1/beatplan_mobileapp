/**
 * Review of 5f6e767: the reviewer's kill table for the second copy of the database key, with expectations. The app is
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
type After = { starts: string[]; photos: unknown; first: string | null; copy: string | null; gone: number; offered: boolean };
/** Up to three starts until one opens: what each said, what the file holds, the two entries. */
async function afterwards(): Promise<After> {
  const starts: string[] = [];
  let p: unknown = null;
  for (let i = 1; i <= 3; i++) {
    const r = await start(1);
    starts.push(r.errors[0] ?? 'ok');
    if (!r.errors.length) {
      p = await photos();
      break;
    }
  }
  return { starts, photos: p, first: mockSecure.get(DBK) ?? null, copy: mockSecure.get(COPY) ?? null, gone: gone(), offered: useApp.getState().dbKeyGone };
}
/** Runs `run` once to learn its writes, then once per write with the process killed right before it. */
async function matrix(prepare: () => Promise<void>, run: () => Promise<unknown>, check: () => Promise<After>) {
  await clean();
  await prepare();
  arm(Infinity);
  await run().catch(() => undefined);
  const steps = [...mockKill.log];
  disarm();
  const out: { step: string; after: After }[] = [];
  for (let i = 0; i < steps.length; i++) {
    await clean();
    await prepare();
    arm(i);
    await run().catch(() => undefined);
    disarm();
    await database.newAppStartForTests(); // the process is gone
    out.push({ step: steps[i]!, after: await check() });
  }
  expect(steps.length).toBeGreaterThan(0);
  return out;
}
/** Opened within `maxStarts` starts, the expected rows, both entries the same key, nothing counted or offered. */
function healthy(a: After, rows: string[], maxStarts = 2) {
  expect(a.starts.at(-1)).toBe('ok');
  expect(a.starts.length).toBeLessThanOrEqual(maxStarts);
  expect(a.photos).toEqual(rows);
  expect(a.first).not.toBeNull();
  expect(a.copy).toBe(a.first);
  expect([a.gone, a.offered]).toEqual([0, false]);
}

describe('killed before every write', () => {
  it('upgrade (an older build\'s phone, its first open): the work is there, the copy is made', async () => {
    for (const r of await matrix(() => phone(false), () => start(1), afterwards)) {
      healthy(r.after, ['f1'], 1);
      expect(r.after.first).toBe(KEY);
    }
  });
  it('the start that finds the first entry missing', async () => {
    const out = await matrix(async () => {
      await phone();
      mockSecure.delete(DBK);
    }, () => start(1), afterwards);
    for (const r of out) {
      healthy(r.after, ['f1']);
      expect(r.after.first).toBe(KEY);
    }
  });
  it('the restore from the copy (the key store test included)', async () => {
    const out = await matrix(async () => {
      await phone();
      mockSecure.delete(DBK);
      await start(1);
    }, () => start(1), afterwards);
    expect(out.map((r) => r.step)).toEqual(expect.arrayContaining(['secure.set key_store_probe', 'secure.remove key_store_probe', 'secure.set db_encryption_key']));
    for (const r of out) {
      healthy(r.after, ['f1']);
      expect(r.after.first).toBe(KEY);
    }
    expect(mockSecure.has(KEYS.keyStoreProbe)).toBe(false);
  });
  it('destroy, then a sign-in opens: the old work never comes back, a new file opens', async () => {
    for (const r of await matrix(() => phone(), () => database.destroyDatabase(), afterwards)) {
      healthy(r.after, r.step === 'delete file' ? ['f1'] : [], 1);
    }
  });
  it('destroy, then two starts without a session, then a sign-in opens', async () => {
    const out = await matrix(() => phone(), () => database.destroyDatabase(), async () => {
      for (let i = 0; i < 2; i++) {
        await database.newAppStartForTests();
        await database.checkDatabaseKeyWithoutOpening();
      }
      return afterwards();
    });
    for (const r of out) healthy(r.after, r.step === 'delete file' ? ['f1'] : [], 1);
  });
  it('new install, its first open', async () => {
    for (const r of await matrix(async () => undefined, () => start(1), afterwards)) healthy(r.after, [], 1);
  });
});

describe('key store faults', () => {
  it('a fault that lasts over two starts: the key store test fails, the copy is never read; after the fault the work is there', async () => {
    await clean();
    await phone();
    mockFault.on = true; // every read deletes the entry and answers "none"; writes throw
    await start(1);
    expect([mockSecure.has(DBK), mockSecure.get(COPY)]).toEqual([false, KEY]);
    const second = await start(1);
    expect(second.copyRead).toBe(0);
    expect(mockSecure.get(COPY)).toBe(KEY); // not touched
    expect(gone()).toBe(0);
    await start(1);
    expect(mockSecure.get(COPY)).toBe(KEY);
    mockFault.on = false;
    const a = await afterwards();
    healthy(a, ['f1'], 1);
    expect(a.first).toBe(KEY);
    expect(mockSecure.has(KEYS.keyStoreProbe)).toBe(false);
  });
  it('a fault of one start only', async () => {
    await clean();
    await phone();
    mockFault.on = true;
    await start(1);
    mockFault.on = false;
    healthy(await afterwards(), ['f1']);
  });
  it('several tries inside the first start after the fault: the copy waits for the next start', async () => {
    await clean();
    await phone();
    mockFault.on = true;
    await start(1);
    mockFault.on = false;
    const e: string[] = [];
    for (let i = 0; i < 3; i++) await database.getDb().catch((x) => e.push((x as Error).name));
    expect(e).toEqual(['DatabaseKeyMissingError', 'DatabaseKeyMissingError', 'DatabaseKeyMissingError']);
    expect(mockSecure.get(COPY)).toBe(KEY);
  });
  it('the test entry reads back something else: nothing is decided, the copy is not read', async () => {
    await clean();
    await phone();
    mockSecure.delete(DBK);
    await start(1);
    const real = getItem.getMockImplementation()!;
    getItem.mockImplementation(async (k: string, o?: unknown) => (k === KEYS.keyStoreProbe ? 'something else' : real(k, o)));
    const r = await start(1);
    expect([r.errors, r.copyRead, gone()]).toEqual([['KeyStoreFaultError'], 0, 0]);
    getItem.mockImplementation(real);
    healthy(await afterwards(), ['f1'], 1);
  });
});

describe('the copy is opened before it becomes the first entry', () => {
  it('the copy opens the file but the first entry cannot be written: the mark stays, the next start opens at once', async () => {
    await clean();
    await phone();
    mockSecure.delete(DBK);
    await start(1);
    const real = (SecureStore.setItemAsync as jest.Mock).getMockImplementation()!;
    (SecureStore.setItemAsync as jest.Mock).mockImplementation(async (k: string, v: string, o?: unknown) => {
      if (k === DBK) throw new Error('KeyStoreException');
      return real(k, v, o);
    });
    try {
      for (let i = 0; i < 3; i++) {
        const r = await start(1);
        expect([r.errors, r.copyRead]).toEqual([[], 1]); // every start opens (none waits for a later one)
      }
      expect(await kv.getItem('db.keyMissingAt')).not.toBeNull();
    } finally {
      (SecureStore.setItemAsync as jest.Mock).mockImplementation(real);
    }
    const r = await start(1);
    expect([r.errors, mockSecure.get(DBK)]).toEqual([[], KEY]);
    expect(await kv.getItem('db.keyMissingAt')).toBeNull();
    expect(await photos()).toEqual(['f1']);
  });
  it('the same at a start without a session: the mark goes only with a first entry that was written', async () => {
    await clean();
    await phone();
    mockSecure.delete(DBK);
    await database.newAppStartForTests();
    await database.checkDatabaseKeyWithoutOpening(); // marks
    const real = (SecureStore.setItemAsync as jest.Mock).getMockImplementation()!;
    (SecureStore.setItemAsync as jest.Mock).mockImplementation(async (k: string, v: string, o?: unknown) => {
      if (k === DBK) throw new Error('KeyStoreException');
      return real(k, v, o);
    });
    try {
      await database.newAppStartForTests();
      await database.checkDatabaseKeyWithoutOpening();
      expect(await kv.getItem('db.keyMissingAt')).not.toBeNull();
    } finally {
      (SecureStore.setItemAsync as jest.Mock).mockImplementation(real);
    }
    await database.newAppStartForTests();
    await database.checkDatabaseKeyWithoutOpening();
    expect([mockSecure.get(DBK), await kv.getItem('db.keyMissingAt')]).toEqual([KEY, null]);
  });

  it('db.keyCheck unknown and the copy is not the file\'s key: the open fails, the first entry is not written', async () => {
    await clean();
    await phone(false);
    mockSecure.delete(DBK);
    const foreign = 'cc'.repeat(32);
    mockSecure.set(COPY, foreign);
    await kv.removeItem('db.keyCheck');
    // SQLCipher refuses a wrong key ("file is not a database"); node's SQLite ignores keys, so that is simulated
    const o = FakeSQLiteDatabase.prototype.execAsync;
    const wrong = new WeakSet<object>();
    jest.spyOn(FakeSQLiteDatabase.prototype, 'execAsync').mockImplementation(function (this: FakeSQLiteDatabase, s: string) {
      if (s.includes(`PRAGMA key = "x'${foreign}'"`)) wrong.add(this);
      if (/journal_mode/.test(s) && wrong.has(this)) return Promise.reject(new Error('file is not a database'));
      return o.call(this, s);
    });
    await start(1);
    const r = await start(1);
    expect(r.copyRead).toBe(1);
    expect(r.errors).toHaveLength(1);
    expect(mockSecure.has(DBK)).toBe(false); // never written untested
    expect(mockSecure.get(COPY)).toBe(foreign);
  });
  it('db.keyCheck unknown and the copy opens the file: then it is the first entry again', async () => {
    await clean();
    await phone(false);
    mockSecure.delete(DBK);
    mockSecure.set(COPY, KEY);
    await kv.removeItem('db.keyCheck');
    await start(1);
    const r = await start(1);
    expect(r.errors).toEqual([]);
    expect(mockSecure.get(DBK)).toBe(KEY);
    expect(await photos()).toEqual(['f1']);
  });
});

describe('removals', () => {
  it('the copy cannot be removed in a destroy: the destroy still ends, the next sign-in opens a new file at once', async () => {
    await clean();
    await phone();
    const real = deleteItem.getMockImplementation()!;
    deleteItem.mockImplementation(async (k: string, o?: unknown) => {
      if (k === COPY) throw new Error('KeyChainException');
      return real(k, o);
    });
    await expect(database.destroyDatabase()).resolves.toBeUndefined();
    await storage.secure.remove(DBK); // wipeSecure
    await storage.secure.remove(COPY).catch(() => undefined);
    deleteItem.mockImplementation(real);
    await database.newAppStartForTests();
    const a = await afterwards();
    healthy(a, [], 1);
    expect(a.first).not.toBe(KEY);
  });
  it('the first entry cannot be removed in a destroy: the rest is still done; the next file opens', async () => {
    await clean();
    await phone();
    const real = deleteItem.getMockImplementation()!;
    deleteItem.mockImplementation(async (k: string, o?: unknown) => {
      if (k === DBK) throw new Error('KeyChainException');
      return real(k, o);
    });
    await expect(database.destroyDatabase()).resolves.toBeUndefined();
    expect(mockSecure.has(COPY)).toBe(false);
    expect(await kv.getItem('db.keyCheck')).toBeNull();
    deleteItem.mockImplementation(real);
    await database.newAppStartForTests();
    healthy(await afterwards(), [], 1);
  });
  it('the file cannot be deleted in a wipe: rows cleared and keys removed now; the next start deletes the file first and the sign-in goes on', async () => {
    await clean();
    await phone();
    // review of 0588066: the wipe's fallback tries the deletion once more; still not deletable → its rows go
    jest.spyOn(SQLite, 'deleteDatabaseAsync').mockRejectedValueOnce(new Error('Unable to delete the database file')).mockRejectedValueOnce(new Error('Unable to delete the database file'));
    await expect(database.destroyDatabase()).rejects.toThrow('Unable to delete');
    expect(await kv.getItem('db.deleteAtStart')).not.toBeNull();
    await database.wipeDatabase();
    await storage.secure.remove(DBK); // wipeSecure: strict
    await storage.secure.remove(COPY);
    await database.newAppStartForTests();
    const a = await afterwards();
    healthy(a, [], 1);
    expect(await kv.getItem('db.deleteAtStart')).toBeNull();
  });
  it('the leftover file cannot be deleted at the next start either: nothing opens it, nothing is counted; the start after deletes it', async () => {
    await clean();
    await phone();
    jest.spyOn(SQLite, 'deleteDatabaseAsync').mockRejectedValueOnce(new Error('Unable to delete the database file')).mockRejectedValueOnce(new Error('Unable to delete the database file'));
    await database.destroyDatabase().catch(() => undefined);
    await database.wipeDatabase();
    await storage.secure.remove(DBK);
    await storage.secure.remove(COPY);
    const del = jest.spyOn(SQLite, 'deleteDatabaseAsync').mockRejectedValueOnce(new Error('Unable to delete the database file'));
    const opens = jest.spyOn(SQLite, 'openDatabaseAsync');
    const r = await start(1);
    expect(r.errors).toEqual(['Error']);
    expect(opens).not.toHaveBeenCalled();
    expect([gone(), useApp.getState().dbKeyGone]).toEqual([0, false]);
    expect(await kv.getItem('db.deleteAtStart')).not.toBeNull();
    del.mockRestore();
    opens.mockRestore();
    healthy(await afterwards(), [], 1);
  });
  it('a start without a session after such a wipe: the leftover file is deleted, nothing is counted', async () => {
    await clean();
    await phone();
    jest.spyOn(SQLite, 'deleteDatabaseAsync').mockRejectedValueOnce(new Error('Unable to delete the database file')).mockRejectedValueOnce(new Error('Unable to delete the database file'));
    await database.destroyDatabase().catch(() => undefined);
    await database.wipeDatabase();
    await storage.secure.remove(DBK);
    await storage.secure.remove(COPY);
    for (let i = 0; i < 3; i++) {
      await database.newAppStartForTests();
      await database.checkDatabaseKeyWithoutOpening();
    }
    expect(gone()).toBe(0);
    expect(await kv.getItem('db.deleteAtStart')).toBeNull();
    expect(await kv.getItem('db.keyCheck')).toBeNull();
    healthy(await afterwards(), [], 1);
  });
});

describe('reinstalls and restores', () => {
  it('iPhone: app deleted and installed again, the old entries still in the keychain', async () => {
    for (const both of [true, false]) {
      await clean();
      mockSecure.set(COPY, 'cc'.repeat(32));
      if (both) mockSecure.set(DBK, 'cc'.repeat(32));
      const a = await afterwards();
      healthy(a, [], 1);
      if (both) expect(a.first).toBe('cc'.repeat(32));
    }
  });
  it('restored iPhone, whole starts: counted from the second, offered after 3 and a restart', async () => {
    await clean();
    await phone();
    mockSecure.clear();
    const seen: [number, boolean][] = [];
    for (let i = 1; i <= 5; i++) {
      uptime.ms = i === 3 ? 5000 : uptime.ms + 60_000;
      await database.newAppStartForTests();
      await actions.start();
      await new Promise((r) => setTimeout(r, 50));
      actions.dispose();
      seen.push([gone(), useApp.getState().dbKeyGone]);
    }
    expect(seen).toEqual([[0, false], [1, false], [2, false], [3, true], [4, true]]);
    expect([mockSecure.has(DBK), mockSecure.has(COPY)]).toEqual([false, false]);
  });
  it('restored to an iPhone with another installation\'s copy: not used, counted as gone', async () => {
    await clean();
    await phone();
    mockSecure.clear();
    mockSecure.set(COPY, 'cc'.repeat(32));
    for (let i = 1; i <= 4; i++) {
      uptime.ms = i === 3 ? 5000 : uptime.ms + 60_000;
      await database.newAppStartForTests();
      await actions.start();
      await new Promise((r) => setTimeout(r, 50));
      actions.dispose();
    }
    expect([gone(), useApp.getState().dbKeyGone, mockSecure.has(DBK)]).toEqual([3, true, false]);
  });
});
