/**
 * Review L4: the bootstrap (permissions, roles, data scope, policy, navigation) and the profile are kept in the
 * encrypted database, never in plain AsyncStorage; copies written by older builds are moved on first read.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { removeStored, sessionVault, VAULT_KEYS } from '../core/db/sessionVault';
import { KEYS } from '../core/storage';

const mockRows = new Map<string, string>();
let mockAvailable = true;
const mockFakeDb = {
  getFirstAsync: jest.fn(async (_sql: string, [k]: string[]) => (mockRows.has(k!) ? { value: mockRows.get(k!)! } : null)),
  runAsync: jest.fn(async (sql: string, args: string[]) => {
    if (sql.startsWith('INSERT')) mockRows.set(args[0]!, args[1]!);
    else if (sql.startsWith('DELETE')) mockRows.delete(args[0]!);
    return { changes: 1, lastInsertRowId: 0 };
  }),
};
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('../core/db/database', () => ({
  getDb: jest.fn(async () => {
    if (!mockAvailable) throw new Error('locked');
    return mockFakeDb;
  }),
}));

beforeEach(async () => {
  mockRows.clear();
  mockAvailable = true;
  await AsyncStorage.clear();
});

describe('session vault (encrypted database)', () => {
  it('bootstrap and profile are vault keys; values round-trip through the database only', async () => {
    expect(VAULT_KEYS.has(KEYS.bootstrap)).toBe(true);
    expect(VAULT_KEYS.has(KEYS.me)).toBe(true);
    await sessionVault.setJSON(KEYS.bootstrap, { permissions: ['a'] });
    expect(await sessionVault.getJSON(KEYS.bootstrap)).toEqual({ permissions: ['a'] });
    expect(await AsyncStorage.getItem(KEYS.bootstrap)).toBeNull();
  });

  it('a plain copy written by an older build is moved into the vault and removed from AsyncStorage', async () => {
    await AsyncStorage.setItem(KEYS.bootstrap, JSON.stringify({ authzVersion: 3 }));
    expect(await sessionVault.getJSON(KEYS.bootstrap)).toEqual({ authzVersion: 3 });
    expect(await AsyncStorage.getItem(KEYS.bootstrap)).toBeNull();
    expect(JSON.parse(mockRows.get(KEYS.bootstrap)!)).toEqual({ authzVersion: 3 });
  });

  it('remove clears the vault row and any legacy copy; never throws when the database is gone', async () => {
    await sessionVault.setJSON(KEYS.me, { user: { id: 'u' } });
    await AsyncStorage.setItem(KEYS.me, '{}');
    await removeStored(KEYS.me);
    expect(mockRows.has(KEYS.me)).toBe(false);
    expect(await AsyncStorage.getItem(KEYS.me)).toBeNull();
    mockAvailable = false;
    await expect(removeStored(KEYS.bootstrap)).resolves.toBeUndefined();
  });

  it('other keys stay in AsyncStorage (removeStored passes them through)', async () => {
    await AsyncStorage.setItem(KEYS.lastSyncAt, '1');
    await removeStored(KEYS.lastSyncAt);
    expect(await AsyncStorage.getItem(KEYS.lastSyncAt)).toBeNull();
    expect(mockFakeDb.runAsync).not.toHaveBeenCalledWith(expect.anything(), [KEYS.lastSyncAt]);
  });

  it('unreadable database → null (treated as no stored session)', async () => {
    mockAvailable = false;
    expect(await sessionVault.getJSON(KEYS.bootstrap)).toBeNull();
  });
});
