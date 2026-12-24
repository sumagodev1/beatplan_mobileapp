/**
 * Review of b55c2cf (A, B): a restored iPhone — the database file came back, its key and the tokens did not. A start
 * without a session never opens the database, so the key that is gone must still be seen: only "the key store has no
 * entry, the app is in the foreground and the file holds something" is checked and counted; nothing is opened with a
 * key and no key is made. A start in the background leaves the check for when the app comes to the front. Whole app
 * starts (actions.start()), real SQLite (node).
 */
import * as SQLite from 'expo-sqlite';
import * as database from '../core/db/database';
import { actions, DB_RESET_OFFER_AFTER, useApp } from '../core/app';
import { FakeSQLiteDatabase } from '../testing/nodeSqlite';
import { KEYS, kv } from '../core/storage';
import { stopApp } from '../testing/stopApp';
import { warmUpReactNative } from '../testing/warmUp';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
const mockKeyStore = { locked: false };
const mockForeground = { active: true };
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
jest.setTimeout(60_000);

const M = database.MIGRATIONS;
const KEY = 'aa'.repeat(32);
const DBK = KEYS.dbKey;
const db = database as typeof database & { newAppStartForTests?: () => Promise<void>; setUptimeForTests?: (r: () => Promise<number | null>) => void };
const uptime = { ms: 3_600_000 };
const rebootPhone = () => void (uptime.ms = 5_000);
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
  mockKeyStore.locked = false;
  mockForeground.active = true;
  await database.destroyDatabase();
  await db.newAppStartForTests?.();
  mockSecure.clear();
  useApp.setState({ dbUnreadable: false, dbKeyGone: false, storageUnavailable: false, session: 'unknown' });
});

/** The phone of a person: every migration, one waiting photo, opened once with its key (db.keyCheck written). */
async function healthyPhone() {
  mockSecure.set(DBK, KEY);
  const raw = await SQLite.openDatabaseAsync('beatplan.db');
  for (const m of M) await raw.execAsync(m);
  await raw.execAsync(`PRAGMA user_version = ${M.length}`);
  await raw.runAsync("INSERT INTO files (id,purpose,local_uri,mime,size_bytes,sha256,status,created_at,updated_at) VALUES ('f1','VISIT_PHOTO','evidence/a.jpg','image/jpeg',5,'x','PENDING_UPLOAD',1,1)");
  await raw.closeAsync();
  await database.getDb();
  await db.newAppStartForTests?.();
}
/** A whole app start (a new process): the opens of the database it made, and whether a key was given to one. */
async function appStart() {
  uptime.ms += 60_000;
  await db.newAppStartForTests?.();
  const opens = jest.spyOn(SQLite, 'openDatabaseAsync');
  const exec = jest.spyOn(FakeSQLiteDatabase.prototype, 'execAsync');
  await actions.start();
  await new Promise((r) => setTimeout(r, 50));
  actions.dispose();
  const r = {
    keyed: opens.mock.calls.filter((c) => !(c[1] as { useNewConnection?: boolean } | undefined)?.useNewConnection).length,
    keyGiven: exec.mock.calls.filter((c) => /PRAGMA key/.test(String(c[0]))).length,
  };
  opens.mockRestore();
  exec.mockRestore();
  return r;
}

describe('review of b55c2cf (A): a start without a session still sees a key that is gone', () => {
  it('restored iPhone (file there, key and tokens gone): counted at every start, offered after a restart; nothing opened with a key, no key made', async () => {
    await healthyPhone();
    mockSecure.clear();
    const seen: { keyed: number; keyGiven: number }[] = [];
    seen.push(await appStart()); // finds the key missing: its copy is read only at a later start
    expect(gone()).toBe(0);
    seen.push(await appStart());
    expect(useApp.getState().session).toBe('signedOut');
    expect(useApp.getState().storageUnavailable).toBe(false);
    expect(gone()).toBe(1);
    rebootPhone();
    seen.push(await appStart());
    expect(gone()).toBe(2);
    expect(useApp.getState().dbKeyGone).toBe(false);
    seen.push(await appStart());
    expect(gone()).toBe(DB_RESET_OFFER_AFTER);
    expect(useApp.getState().dbKeyGone).toBe(true);
    seen.push(await appStart());
    expect(gone()).toBe(DB_RESET_OFFER_AFTER + 1);
    expect(seen).toEqual(Array(5).fill({ keyed: 0, keyGiven: 0 }));
    expect(mockSecure.has(DBK)).toBe(false);
    expect(database.databaseOpenFailures()).toBe(0);
  });

  it('a start in the background decides nothing; the check is done when the app comes to the front', async () => {
    await healthyPhone();
    mockSecure.clear();
    await appStart(); // the copy waits for a later start
    await appStart();
    mockForeground.active = false;
    await appStart();
    expect(await kv.getItem('db.keyGoneStarts')).toBe('1'); // neither counted nor reset
    mockForeground.active = true;
    await actions.onResume();
    await new Promise((r) => setTimeout(r, 50));
    expect(gone()).toBe(2);
    await actions.onResume(); // once per start
    await new Promise((r) => setTimeout(r, 50));
    expect(gone()).toBe(2);
  });

  it('a doubt or a key that is there sets the count to 0', async () => {
    await healthyPhone();
    mockSecure.clear();
    await appStart(); // the copy waits for a later start
    await appStart();
    await appStart();
    expect(gone()).toBe(2);
    jest.spyOn(FakeSQLiteDatabase.prototype, 'getFirstAsync').mockRejectedValue(new Error('Error code 5: database is locked'));
    await appStart();
    expect(gone()).toBe(0);
    jest.restoreAllMocks();
    await appStart();
    expect(gone()).toBe(1);
    mockSecure.set(DBK, KEY);
    const r = await appStart();
    expect(gone()).toBe(0);
    expect(r).toEqual({ keyed: 0, keyGiven: 0 }); // still not opened without a session
  });

  it('never opened with a key (a new install): nothing is looked at, nothing counted', async () => {
    await kv.removeItem('db.keyCheck');
    const r = await appStart();
    expect(gone()).toBe(0);
    expect(r).toEqual({ keyed: 0, keyGiven: 0 });
  });

  it('signed in before (token still there), key gone: counted at whole app starts too', async () => {
    await healthyPhone();
    mockSecure.clear();
    mockSecure.set(KEYS.accessToken, 'tok');
    mockSecure.set(KEYS.refreshToken, 'ref');
    await appStart(); // the copy waits for a later start
    await appStart();
    rebootPhone();
    await appStart();
    await appStart();
    expect(gone()).toBe(DB_RESET_OFFER_AFTER);
    expect(useApp.getState().dbKeyGone).toBe(true);
    expect(mockSecure.has(DBK)).toBe(false);
  });
});
