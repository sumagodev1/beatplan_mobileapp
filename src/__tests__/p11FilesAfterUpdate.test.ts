/**
 * Android test 1fd44bb: a refused file says "is tried again after an app update", but nothing did it. Real storage
 * (node:sqlite) and the app's own start; the mock server.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, fileQueue, useApp } from '../core/app';
import { getDb } from '../core/db/database';
import { KEYS, kv } from '../core/storage';
import { FileUploadQueue, MemoryFileRefStore, newFileRef, type LocalFileRef } from '../core/fieldwork/files';
import { stopApp } from '../testing/stopApp';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: false, isInternetReachable: false })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: 'none' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'android', appVersion: '1.0.0', buildNumber: 6, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.setTimeout(60_000);
const { env } = jest.requireMock('../config/env') as { env: { buildNumber: number } };

it('only what another build can put right goes again: a request the server did not accept', async () => {
  const store = new MemoryFileRefStore();
  const file = (id: string, p: Partial<LocalFileRef>) => store.insert({ ...newFileRef({ id, purpose: 'VISIT_PHOTO', localUri: id, mime: 'image/jpeg', sizeBytes: 1, sha256: id }, 1), attempts: 2, ...p });
  await file('validation', { status: 'FAILED', lastError: 'VALIDATION_FAILED' });
  for (const code of ['CONFLICT', 'FORBIDDEN', 'NOT_FOUND', 'STORAGE_LIMIT_EXCEEDED', 'REJECTED', 'QUARANTINED']) await file(code, { status: 'FAILED', lastError: code });
  await file('missing', { status: 'LOCAL_MISSING', lastError: 'LOCAL_MISSING' });
  const queue = new FileUploadQueue({ store, transport: {} as never, parentSynced: async () => true, uuid: () => 'x' });
  expect(await queue.retryAfterUpdate()).toBe(1);
  // the attempts stay: a new presign key, never the stored answer of the refused one
  expect(await store.get('validation')).toMatchObject({ status: 'PENDING_UPLOAD', lastError: null, nextAttemptAt: 0, attempts: 2 });
  expect((await store.listAll()).filter((f) => f.status === 'PENDING_UPLOAD')).toHaveLength(1);
});

describe('the start of the app', () => {
  const add = async (id: string) =>
    (await getDb()).runAsync("INSERT INTO files (id,purpose,local_uri,mime,size_bytes,sha256,status,last_error,attempts,created_at,updated_at) VALUES (?,'VISIT_PHOTO','evidence/x.jpg','image/jpeg',5,'x','FAILED','VALIDATION_FAILED',1,1,1)", [id]);
  const status = async (id: string) => (await (await getDb()).getFirstAsync<{ status: string }>('SELECT status FROM files WHERE id = ?', [id]))?.status;
  const again = async () => { actions.dispose(); await actions.start(); };
  beforeAll(async () => {
    await AsyncStorage.clear();
    await actions.start();
    useApp.setState({ online: true });
    await actions.discover('DEMO');
    await actions.passwordLogin('9876543210', 'Demo@1234');
    useApp.setState({ online: false });
  });
  afterAll(stopApp);

  it('once per build number; coming from a build that noted none counts as an update', async () => {
    await kv.removeItem(KEYS.filesTriedBuild);
    await add('f1');
    await again();
    expect(await status('f1')).toBe('PENDING_UPLOAD');
    await add('f2');
    await again();
    expect(await status('f2')).toBe('FAILED'); // the same build: refused is refused
    env.buildNumber = 7;
    await again();
    expect(await status('f2')).toBe('PENDING_UPLOAD');
  });
  it('it did not work: the next start tries it again', async () => {
    env.buildNumber = 8;
    await add('f3');
    const broken = jest.spyOn(fileQueue, 'retryAfterUpdate').mockRejectedValueOnce(new Error('locked'));
    await again();
    expect(await status('f3')).toBe('FAILED');
    broken.mockRestore();
    await again();
    expect(await status('f3')).toBe('PENDING_UPLOAD');
  });
});
