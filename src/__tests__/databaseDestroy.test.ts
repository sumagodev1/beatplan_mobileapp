/** A wipe must never race a reader: getDb() waits for destroyDatabase(), and the reopened DB uses a new key. */
const mockOrder: string[] = [];
let mockKey: string | null = 'old-key';

jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: jest.fn(async () => {
    mockOrder.push(`open:${mockKey ?? 'none'}`);
    return {
      execAsync: jest.fn(async () => undefined),
      getFirstAsync: jest.fn(async () => ({ user_version: 99 })),
      getAllAsync: jest.fn(async () => [{ name: 'outbox' }, { name: 'gps_samples' }]),
      withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()),
      closeAsync: jest.fn(async () => {
        mockOrder.push('close');
      }),
    };
  }),
  deleteDatabaseAsync: jest.fn(async () => {
    await new Promise((r) => setTimeout(r, 5));
    mockOrder.push('delete');
  }),
}));
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(1)) }));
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

import { destroyDatabase, getDb } from '../core/db/database';

test('getDb during destroy waits, then opens a fresh DB with a new key', async () => {
  await getDb();
  const destroy = destroyDatabase();
  const reopened = getDb(); // e.g. the Sync screen loading while the wipe runs
  await Promise.all([destroy, reopened]);
  // round 6 (3): no key → first a key-less look whether the file holds anything ('open:none', 'close'): it is empty
  expect(mockOrder).toEqual(['open:old-key', 'close', 'delete', 'removeKey', 'removeCopy', 'open:none', 'close', 'open:' + '01'.repeat(32)]);
  expect(mockKey).not.toBe('old-key');
});

test('concurrent destroy calls are single-flight', async () => {
  mockOrder.length = 0;
  await getDb();
  await Promise.all([destroyDatabase(), destroyDatabase()]);
  expect(mockOrder.filter((o) => o === 'delete')).toHaveLength(1);
});
