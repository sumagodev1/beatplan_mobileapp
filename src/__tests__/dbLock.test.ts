/** After a device wipe getDb() must not silently re-create the database until the next sign-in (M8). */
jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: jest.fn(async () => ({
    execAsync: jest.fn(async () => undefined),
    getFirstAsync: jest.fn(async () => ({ user_version: 99 })),
    getAllAsync: jest.fn(async () => [{ name: 'outbox' }]),
    withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()),
    closeAsync: jest.fn(async () => undefined),
  })),
  deleteDatabaseAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(3)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

// eslint-disable-next-line import/first
import * as SQLite from 'expo-sqlite';
// eslint-disable-next-line import/first
import { destroyDatabase, getDb, wipeDatabase } from '../core/db/database';
// eslint-disable-next-line import/first
import { DatabaseLockedError, lockDatabaseUntilSignIn, unlockDatabase } from '../core/db/dbLock';

afterEach(() => unlockDatabase());

test('locked: getDb rejects with DatabaseLockedError and opens nothing', async () => {
  await getDb();
  lockDatabaseUntilSignIn();
  await destroyDatabase();
  (SQLite.openDatabaseAsync as jest.Mock).mockClear();
  await expect(getDb()).rejects.toBeInstanceOf(DatabaseLockedError);
  expect(SQLite.openDatabaseAsync).not.toHaveBeenCalled();
});

test('a getDb() waiting on a destroy that locks the DB rejects instead of re-creating it', async () => {
  await getDb();
  const destroy = destroyDatabase();
  const waiting = getDb();
  lockDatabaseUntilSignIn();
  await destroy;
  await expect(waiting).rejects.toBeInstanceOf(DatabaseLockedError);
});

test('unlock (new sign-in) opens a fresh database again; wipeDatabase works while locked (fallback path)', async () => {
  lockDatabaseUntilSignIn();
  await expect(wipeDatabase()).resolves.toBeUndefined();
  unlockDatabase();
  await expect(getDb()).resolves.toBeTruthy();
});
