/**
 * Round 5 (6): an app storage (database file) that cannot be opened. After repeated failed opens the person is offered
 * a reset that says what will be lost; it runs only after their confirmation and deletes the file itself
 * (destroyDatabase — wipeDatabase would have to open it first). Never by itself.
 */
import * as RN from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as SQLite from 'expo-sqlite';
import * as database from '../core/db/database';
import { actions, DB_RESET_OFFER_AFTER, useApp } from '../core/app';
import { DatabaseResetOffer } from '../ui/databaseReset';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(async () => undefined), deleteItemAsync: jest.fn(async () => undefined) }));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() }, useRouter: () => ({}), useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));

beforeAll(() => warmUpReactNative(), 30_000);
afterEach(() => jest.restoreAllMocks());

/** The file opens, but nothing can be read from it (wrong key / damaged): every open fails. */
function unreadableFile() {
  const closed = jest.fn(async () => undefined);
  const open = jest.spyOn(SQLite, 'openDatabaseAsync').mockImplementation(async () => ({ execAsync: jest.fn(async () => Promise.reject(new Error('file is not a database'))), withTransactionAsync: jest.fn(), closeAsync: closed }) as never);
  return { open, closed };
}

describe('round 5 (6): an app storage that cannot be opened', () => {
  it('failed opens are counted in a row, the file is closed each time; after a few the reset is offered — nothing deleted', async () => {
    const { closed } = unreadableFile();
    const destroy = jest.spyOn(database, 'destroyDatabase');
    for (let i = 1; i <= DB_RESET_OFFER_AFTER; i++) {
      await expect(database.getDb()).rejects.toThrow('file is not a database');
      expect(database.databaseOpenFailures()).toBe(i);
    }
    expect(closed).toHaveBeenCalledTimes(DB_RESET_OFFER_AFTER);
    expect(useApp.getState().dbUnreadable).toBe(true);
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(destroy).not.toHaveBeenCalled(); // never by itself
  });

  it('the offer says what is lost; Cancel keeps everything; the confirmed reset deletes the file itself, not through an open', async () => {
    unreadableFile();
    while (database.databaseOpenFailures() < DB_RESET_OFFER_AFTER) await database.getDb().catch(() => undefined);
    const del = jest.spyOn(SQLite, 'deleteDatabaseAsync');
    const wipe = jest.spyOn(database, 'wipeDatabase');
    const alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => undefined);
    render(<DatabaseResetOffer />);
    expect(screen.getByTestId('db-reset-body')).toHaveTextContent(i18n.t('dbReset.body'));
    fireEvent.press(screen.getByTestId('db-reset-button'));
    const [title, body, buttons] = alert.mock.calls[0] as [string, string, RN.AlertButton[]];
    expect([title, body]).toEqual([i18n.t('dbReset.confirmTitle'), i18n.t('dbReset.confirmBody')]);
    buttons.find((b) => b.style === 'cancel')?.onPress?.();
    expect(del).not.toHaveBeenCalled();
    (SQLite.openDatabaseAsync as jest.Mock).mockRestore(); // the new file can be opened
    await act(async () => buttons.find((b) => b.style === 'destructive')!.onPress!());
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(del).toHaveBeenCalledWith('beatplan.db');
    expect(wipe).not.toHaveBeenCalled();
    expect(useApp.getState().dbUnreadable).toBe(false);
    expect(database.databaseOpenFailures()).toBe(0);
    expect(screen.queryByTestId('db-reset')).toBeNull();
    await expect(database.getDb()).resolves.toBeTruthy(); // a fresh, empty file
  });

  it('the reset does nothing when it was not offered', async () => {
    const del = jest.spyOn(SQLite, 'deleteDatabaseAsync');
    expect(useApp.getState().dbUnreadable).toBe(false);
    await expect(actions.resetUnreadableDatabase()).resolves.toBe(false);
    expect(del).not.toHaveBeenCalled();
  });
});
