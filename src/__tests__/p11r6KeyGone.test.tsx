/**
 * Round 6b: the key of an existing database file is provably gone — the key store answers normally that it has no
 * such entry (no error, phone unlocked, app in the foreground) and the file holds something — on 3 separate app
 * starts. Any error or doubt sets the count to 0. Then the same reset is offered with its own text, with the same
 * double confirmation and the same open directly before deleting (key there again → nothing deleted).
 */
import * as RN from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as SQLite from 'expo-sqlite';
import * as database from '../core/db/database';
import { DB_RESET_OFFER_AFTER, useApp } from '../core/app';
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
/** Review of b55c2cf (B): the phone's uptime; it grows with every start and falls back with a restart. */
const uptime = { ms: 3_600_000 as number | null };
const rebootPhone = () => void (uptime.ms = 5_000);
beforeEach(() => {
  database.setForegroundCheckForTests(() => mockForeground.active);
  uptime.ms = 3_600_000;
  database.setUptimeForTests(async () => uptime.ms);
});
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
/** `starts` app starts, each trying to open three times. */
async function starts(n: number) {
  const errors: string[] = [];
  for (let i = 0; i < n; i++) {
    if (uptime.ms !== null) uptime.ms += 60_000;
    await newStart();
    for (let j = 0; j < 3; j++) await database.getDb().catch((e) => errors.push(String(e.message)));
  }
  return errors;
}


/** A phone whose file holds a waiting photo, opened before with its key; then the key is gone from the key store. */
async function keyGonePhone() {
  await healthyPhone();
  mockSecure.delete(DBK);
  mockSecure.delete(KEYS.dbKeyCopy); // the second copy too (else it restores the key)
  await starts(1); // the start that finds the first entry missing reads the copy only at a later start: not counted
  expect(gone()).toBe(0);
}
const gone = () => database.databaseKeyGoneStarts();

describe('review of b55c2cf (B): only after a restart of the phone since the first counted start', () => {
  it('three, four starts without a restart: counted, not offered; the next start after a restart: offered', async () => {
    await keyGonePhone();
    await starts(4);
    expect(gone()).toBe(4);
    expect(database.databaseKeyGoneRestartSeen()).toBe(false);
    expect(useApp.getState().dbKeyGone).toBe(false);
    rebootPhone();
    await starts(1);
    expect(gone()).toBe(5);
    expect(database.databaseKeyGoneRestartSeen()).toBe(true);
    expect(useApp.getState().dbKeyGone).toBe(true);
  });
  it('a restart before the first counted start does not count; uptime that cannot be read proves nothing', async () => {
    await keyGonePhone();
    rebootPhone();
    await starts(3);
    expect(useApp.getState().dbKeyGone).toBe(false);
    uptime.ms = null; // cannot be read from here on
    await starts(2);
    expect(gone()).toBe(5);
    expect(useApp.getState().dbKeyGone).toBe(false);
  });
  it('the restart is remembered across starts; a doubt (count back to 0) forgets it', async () => {
    await keyGonePhone();
    await starts(1);
    rebootPhone();
    await starts(1);
    expect(database.databaseKeyGoneRestartSeen()).toBe(true);
    expect(useApp.getState().dbKeyGone).toBe(false); // 2 starts
    await starts(1);
    expect(useApp.getState().dbKeyGone).toBe(true); // kept through the new start
    mockSecure.set(DBK, KEY);
    await starts(1);
    expect(gone()).toBe(0);
    expect(useApp.getState().dbKeyGone).toBe(false);
    mockSecure.delete(DBK);
    await starts(1); // missing again: the copy (gone too) is read at the next start
    await starts(3);
    expect(gone()).toBe(3);
    expect(useApp.getState().dbKeyGone).toBe(false); // the old restart is not used again
  });
});

describe('round 6b: a key that is provably gone', () => {
  it('three app starts with the key gone: offered (several tries in one start count once); no key is made', async () => {
    await keyGonePhone();
    await starts(1);
    expect(gone()).toBe(1);
    rebootPhone();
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
    await starts(1);
    rebootPhone();
    await starts(1);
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
    await starts(1);
    rebootPhone();
    await starts(DB_RESET_OFFER_AFTER - 1);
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
