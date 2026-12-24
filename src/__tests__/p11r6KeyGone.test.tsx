/**
 * Round 6b: the key of an existing database file is provably gone — the key store answers normally that it has no
 * such entry (no error, phone unlocked, app in the foreground) and the file holds something — on 3 separate app
 * starts. Any error or doubt sets the count to 0. Then the same reset is offered with its own text, with the same
 * double confirmation and the same open directly before deleting (key there again → nothing deleted).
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
beforeEach(() => database.setForegroundCheckForTests(() => mockForeground.active));
afterEach(async () => {
  jest.restoreAllMocks();
  mockKeyStore.locked = false;
  mockForeground.active = true;
  await database.destroyDatabase();
  await newStart();
  mockSecure.clear();
  useApp.setState({ dbUnreadable: false, dbKeyGone: false });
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


/** A phone whose file holds a waiting photo, opened before with its key; then the key is gone from the key store. */
async function keyGonePhone() {
  await healthyPhone();
  mockSecure.delete(DBK);
}
const gone = () => database.databaseKeyGoneStarts();

describe('round 6b: a key that is provably gone', () => {
  it('three app starts with the key gone: offered (several tries in one start count once); no key is made', async () => {
    await keyGonePhone();
    await starts(1);
    expect(gone()).toBe(1);
    await starts(1);
    expect(useApp.getState().dbKeyGone).toBe(false);
    await starts(1);
    expect(gone()).toBe(DB_RESET_OFFER_AFTER);
    expect(useApp.getState().dbKeyGone).toBe(true);
    expect(mockSecure.has(DBK)).toBe(false);
    expect(database.databaseOpenFailures()).toBe(0); // not an unreadable file
  });

  it.each([
    ['the key store throws (locked)', () => void (mockKeyStore.locked = true)],
    ['the file cannot be looked at without a key (busy)', () => jest.spyOn(FakeSQLiteDatabase.prototype, 'getFirstAsync').mockRejectedValue(new Error('Error code 5: database is locked'))],
    ['the key is there again', () => void mockSecure.set(DBK, KEY)],
  ])('%s on a start in between: the count goes back to 0', async (_n, doubt) => {
    await keyGonePhone();
    await starts(2);
    expect(gone()).toBe(2);
    doubt();
    await starts(1);
    expect(gone()).toBe(0);
    jest.restoreAllMocks();
    mockKeyStore.locked = false;
    mockSecure.delete(DBK);
    await starts(2);
    expect(useApp.getState().dbKeyGone).toBe(false);
  });

  it('a start in the background (a location wake) neither counts nor resets', async () => {
    await keyGonePhone();
    await starts(2);
    mockForeground.active = false;
    await starts(2);
    expect(useApp.getState().dbKeyGone).toBe(false); // not counted
    mockForeground.active = true;
    await starts(1);
    expect(gone()).toBe(DB_RESET_OFFER_AFTER); // 2 kept through the wakes, + this one
    expect(useApp.getState().dbKeyGone).toBe(true);
  });

  async function offered() {
    await keyGonePhone();
    await starts(DB_RESET_OFFER_AFTER);
    const alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => undefined);
    render(<DatabaseResetOffer />);
    const confirm = async () => {
      fireEvent.press(screen.getByTestId('db-reset-button'));
      const [title, text, buttons] = alert.mock.calls.at(-1)! as [string, string, RN.AlertButton[]];
      expect([title, text]).toEqual([i18n.t('dbKeyGone.confirmTitle'), i18n.t('dbKeyGone.confirmBody')]);
      await act(async () => {
        buttons.find((b) => b.style === 'destructive')!.onPress!();
      });
      await act(async () => new Promise((r) => setTimeout(r, 50)));
    };
    return { alert, confirm };
  }

  it('its own text: the key is gone, nobody can read it, restart first; what is on the server stays', async () => {
    await offered();
    expect(screen.getByTestId('db-reset-body')).toHaveTextContent(i18n.t('dbKeyGone.body'));
    for (const lng of ['en', 'hi', 'mr']) {
      expect(i18n.t('dbKeyGone.body', { lng })).not.toBe(i18n.t('dbReset.body', { lng }));
      expect(i18n.t('dbKeyGone.body', { lng })).not.toBe('dbKeyGone.body');
    }
    expect(i18n.t('dbKeyGone.body', { lng: 'en' })).toMatch(/key to open it is gone[\s\S]*restart the phone[\s\S]*cannot be read any more, by anyone[\s\S]*server stays/);
  });

  it('the key is back when the person confirms: it opens, nothing is deleted, the person is told', async () => {
    const del = jest.spyOn(SQLite, 'deleteDatabaseAsync');
    const { alert, confirm } = await offered();
    mockSecure.set(DBK, KEY);
    await confirm();
    expect(del).not.toHaveBeenCalled();
    expect(alert).toHaveBeenLastCalledWith(i18n.t('dbReset.opensAgainTitle'), i18n.t('dbReset.opensAgainBody'));
    expect(useApp.getState().dbKeyGone).toBe(false);
    expect(await photos()).toEqual(['f1']);
  });

  it('the key store throws at the confirmation: nothing is deleted', async () => {
    const del = jest.spyOn(SQLite, 'deleteDatabaseAsync');
    const { alert, confirm } = await offered();
    mockKeyStore.locked = true;
    await confirm();
    expect(del).not.toHaveBeenCalled();
    expect(alert).toHaveBeenLastCalledWith(i18n.t('dbReset.notDeletedTitle'), i18n.t('dbReset.notDeletedBody'));
  });

  it('still gone: the file itself is deleted; a new, empty one opens with a new key', async () => {
    const del = jest.spyOn(SQLite, 'deleteDatabaseAsync');
    const { confirm } = await offered();
    await confirm();
    expect(del).toHaveBeenCalledWith('beatplan.db');
    expect(useApp.getState().dbKeyGone).toBe(false);
    expect(gone()).toBe(0);
    expect(await photos()).toEqual([]);
    expect(mockSecure.get(DBK)).toMatch(/^[0-9a-f]{64}$/);
  });
});
