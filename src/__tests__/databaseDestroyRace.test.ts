/**
 * destroyDatabase() races not covered by databaseDestroy.test.ts: an open() still in flight when the wipe starts,
 * wipeDatabase() (row delete) called during a destroy, and a failing file delete (the gate must not stay shut).
 */
const mockOrder: string[] = [];
let mockKey: string | null = 'old-key';
let mockOpenDelay = 0;
let mockDeleteFails = false;
let mockHandle = 0;

jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: jest.fn(async () => {
    const id = ++mockHandle;
    const key = mockKey ?? 'none';
    if (mockOpenDelay) await new Promise((r) => setTimeout(r, mockOpenDelay));
    mockOrder.push(`open#${id}:${key}`);
    let closed = false;
    return {
      execAsync: jest.fn(async (sql: string) => {
        if (closed) throw new Error(`exec on closed handle #${id}`);
        if (sql.startsWith('DELETE')) mockOrder.push(`rows-deleted#${id}`);
      }),
      getFirstAsync: jest.fn(async () => ({ user_version: 99 })),
      getAllAsync: jest.fn(async () => [{ name: 'outbox' }, { name: 'gps_samples' }]),
      withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()),
      closeAsync: jest.fn(async () => {
        closed = true;
        mockOrder.push(`close#${id}`);
      }),
    };
  }),
  deleteDatabaseAsync: jest.fn(async () => {
    await new Promise((r) => setTimeout(r, 5));
    if (mockDeleteFails) throw new Error('database is locked');
    mockOrder.push('delete');
  }),
}));
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(2)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey', dbKeyCopy: 'db_encryption_key_copy' },
  secure: {
    // the second copy of the key (its own entry) is not part of these tests: never there, its removal named apart
    get: jest.fn(async (k: string) => (k === 'db_encryption_key_copy' ? null : mockKey)),
    set: jest.fn(async (k: string, v: string) => {
      if (k !== 'db_encryption_key_copy') mockKey = v;
    }),
    remove: jest.fn(async (k: string) => {
      if (k === 'db_encryption_key_copy') return void mockOrder.push('removeCopy');
      mockOrder.push('removeKey');
      mockKey = null;
    }),
  },
}));

import { destroyDatabase, getDb, wipeDatabase } from '../core/db/database';

const NEW_KEY = '02'.repeat(32);

beforeEach(async () => {
  mockOpenDelay = 0;
  mockDeleteFails = false;
  await destroyDatabase().catch(() => undefined);
  mockOrder.length = 0;
  mockKey = 'old-key';
});

test('an open() still in flight when the wipe starts is closed before the file is deleted', async () => {
  mockOpenDelay = 20;
  const first = getDb(); // e.g. app start opening the DB
  const destroy = destroyDatabase(); // DEVICE_REVOKED arrives before open() finished
  await Promise.all([first.catch(() => undefined), destroy]);
  expect(mockOrder.slice(0, 4)).toEqual(['open#' + mockHandle + ':old-key', `close#${mockHandle}`, 'delete', 'removeKey']);
  mockOpenDelay = 0;
  await getDb();
  expect(mockOrder[mockOrder.length - 1]).toBe(`open#${mockHandle}:${NEW_KEY}`);
});

test('wipeDatabase() during a destroy runs on the NEW database, never on the closed handle', async () => {
  await getDb();
  const destroy = destroyDatabase();
  const wipe = wipeDatabase();
  await expect(Promise.all([destroy, wipe])).resolves.toBeDefined();
  const reopened = mockOrder.findIndex((o) => o.startsWith('open#') && o.endsWith(NEW_KEY));
  const rows = mockOrder.findIndex((o) => o.startsWith('rows-deleted#'));
  expect(mockOrder.indexOf('delete')).toBeLessThan(reopened);
  expect(rows).toBeGreaterThan(reopened);
});

test('a failing file delete rejects, keeps the key, and does not leave getDb() blocked', async () => {
  await getDb();
  mockDeleteFails = true;
  await expect(destroyDatabase()).rejects.toThrow('database is locked');
  expect(mockKey).toBe('old-key'); // key kept: the (still existing) file stays readable for the clearDatabase fallback
  mockDeleteFails = false;
  const db = await Promise.race([getDb(), new Promise((_, rej) => setTimeout(() => rej(new Error('getDb blocked')), 500))]);
  expect(db).toBeTruthy();
  expect(mockOrder[mockOrder.length - 1]).toBe(`open#${mockHandle}:old-key`);
});

test('a destroy requested while another is running joins it (one delete, one key removal)', async () => {
  await getDb();
  const a = destroyDatabase();
  const b = destroyDatabase();
  await Promise.all([a, b]);
  expect(mockOrder.filter((o) => o === 'delete')).toHaveLength(1);
  expect(mockOrder.filter((o) => o === 'removeKey')).toHaveLength(1);
});
