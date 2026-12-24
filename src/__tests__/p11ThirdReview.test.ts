/**
 * Third review of 12f7f38 — pure cases.
 * (6) The background location explanations say that location is also recorded when the app is closed or not in use.
 * (3) offDutyRanges: a server check-in of a later day than the check-out's own day, but not later than the check-out's
 *     time, makes the range unsure: the points are kept (unsent) or sent as before (accepted with CLOCK_SKEW).
 */
import { offDutyRanges } from '../core/app';
import i18n from '../i18n';
import { getDb } from '../core/db/database';
import { SqliteFileRefStore } from '../core/db/sqliteStores';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(async () => undefined), deleteItemAsync: jest.fn(async () => undefined) }));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));

describe('(3) off duty: the next day began on the server before this check-out\'s time', () => {
  const inn = { operationId: 'o1', entity: 'attendance', entityId: 'd1', op: 'CREATE', seq: 1, status: 'SYNCED', payload: { date: '2026-12-23', checkInAt: '2026-12-23T16:00:00.000Z' }, clientTime: '2026-12-23T16:00:00.000Z' };
  const out = { operationId: 'o2', entity: 'attendance', entityId: 'd1', op: 'UPDATE', seq: 2, status: 'SYNCED', resolution: null, payload: { checkOut: true }, localChange: { checkOutAt: '2026-12-24T04:00:00.000Z', lastPointId: 50 }, clientTime: '2026-12-24T04:00:00.000Z' };
  const nextDay = [{ id: 'd2', date: '2026-12-24', checkInAt: '2026-12-24T03:30:00.000Z' }];

  it('unsent check-out → the points are kept, not deleted', () => {
    const ranges = offDutyRanges([inn, { ...out, status: 'FAILED', lastErrorCode: 'X' }] as never, nextDay);
    expect(ranges).toHaveLength(1);
    expect(ranges[0]!.keep).toBe(true);
  });
  it('accepted with CLOCK_SKEW → no range: the points go up as before and the server decides', () => {
    expect(offDutyRanges([inn, out] as never, nextDay, new Set(['o2']))).toEqual([]);
  });
  it('controls: the same day on the server, or no server check-in → sure as before', () => {
    expect(offDutyRanges([inn, { ...out, status: 'FAILED', lastErrorCode: 'X' }] as never, [])[0]!.keep).toBeUndefined();
    expect(offDutyRanges([inn, { ...out, status: 'FAILED', lastErrorCode: 'X' }] as never, [{ id: 'd0', date: '2026-12-23', checkInAt: '2026-12-23T03:30:00.000Z' }])[0]!.keep).toBeUndefined();
  });
});

describe('(6) background location: recorded also when the app is closed or not in use', () => {
  const closed: Record<string, RegExp> = { en: /also when the app is closed or not in use/, hi: /ऐप बंद होने या इस्तेमाल न होने पर भी/, mr: /ॲप बंद असतानाही किंवा वापरात नसतानाही/ };
  it.each(['en', 'hi', 'mr'])('%s: periodic, live and geofence', (lng) => {
    const t = i18n.getFixedT(lng);
    for (const key of ['backgroundPeriodic', 'backgroundLive', 'backgroundGeofence']) {
      expect(t(`perm.why.${key}`, { minutes: 10, manager: 'M', manager_obl: 'M' })).toMatch(closed[lng]!);
    }
  });
});

describe('round 5 (8): the unconfirmed tries of an upload are kept in the database', () => {
  it('stored, read back, and 0 for a new file', async () => {
    const store = new SqliteFileRefStore(getDb);
    const now = 1_000;
    await store.insert({ id: 'fz', purpose: 'VISIT_PHOTO', parentType: null, parentId: null, ownerEntityId: null, localUri: 'file:///fz.jpg', mime: 'image/jpeg', sizeBytes: 1, sha256: 'a'.repeat(64), fileName: null, capturedAt: null, lat: null, lng: null, status: 'PENDING_UPLOAD', attempts: 0, lastError: null, nextAttemptAt: 0, serverStatus: null, unconfirmedTries: 0, createdAt: now, updatedAt: now });
    expect((await store.get('fz'))?.unconfirmedTries).toBe(0);
    await store.update('fz', { unconfirmedTries: 6 });
    expect((await store.get('fz'))?.unconfirmedTries).toBe(6);
  });
});
