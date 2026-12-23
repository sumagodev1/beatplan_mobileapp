/**
 * Sim run 2 part 2: the engine tests of moduleResendExactlyOnce.test run again with the real SQLite outbox in place of the memory store
 * (a memory store that ordered differently hid a bug the phone had).
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('../core/sync/memoryStores', () => require('../testing/sqliteBackedStores'));
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(5)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
require('./moduleResendExactlyOnce.test');
