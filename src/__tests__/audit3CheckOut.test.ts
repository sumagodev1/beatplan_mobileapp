/**
 * Security audit 3 A2 (backend 3c1c93c) on the real migrations, the real sync engine and the mock server (which refuses
 * like the server): a check-out earlier than an event already recorded for the day is explained, the day opens again on
 * the phone, and checking out again replaces the refused change.
 */
import { actions, engine, repos, useApp } from '../core/app';
import { getDb } from '../core/db/database';
import { SqliteOutboxStore } from '../core/db/sqliteStores';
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
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('../core/location', () => ({ ...jest.requireActual('../core/location'), locationPermission: jest.fn(async () => 'granted') }));
jest.setTimeout(30_000);

const here = { lat: 18.52, lng: 73.85, accuracyM: 8, isMock: false };

beforeAll(async () => {
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
  await actions.syncNow(true);
});
afterAll(stopApp);

describe('security audit 3 A2: a check-out earlier than an event already recorded for the day', () => {
  it('is explained, the day opens again, and checking out again replaces it (what waited on it follows the new one)', async () => {
    {
      useApp.setState({ online: true });
      if (!(await actions.workingDay()).day?.checkInAt) await actions.attendanceCheckIn(null);
      await actions.syncNow(true);
      await actions.attendanceBreak('start', here);
      await actions.syncNow(true); // the server recorded the break now
      const day = (await actions.workingDay()).day!;
      useApp.setState({ online: false });
      await actions.attendanceCheckOut(here);
      // the check-out was made before the break (a phone clock / an offline order) — the server refuses it
      const out = (await engine.unsyncedOpsFor(day.id)).find((o) => o.op === 'UPDATE')!;
      await new SqliteOutboxStore(getDb).update(out.operationId, { clientTime: new Date(Date.now() - 3_600_000).toISOString() });
      const waiting = await engine.enqueue({ entity: 'attendance', entityId: 'next-day', op: 'CREATE', payload: {}, baseVersion: null, dependsOn: out.operationId });
      await new SqliteOutboxStore(getDb).update(waiting.operationId, { status: 'BLOCKED_BY_POLICY', lastErrorCode: 'TEST_HOLD' }); // not sent in this test
      useApp.setState({ online: true });
      await actions.syncNow(true);
      const refused = await new SqliteOutboxStore(getDb).get(out.operationId);
      expect(refused).toMatchObject({ status: 'FAILED', lastErrorCode: 'VALIDATION_FAILED' });
      const { describeError } = jest.requireActual('../core/api/errorText') as typeof import('../core/api/errorText');
      const { ApiError } = jest.requireActual('../core/api/types') as typeof import('../core/api/types');
      expect(describeError(new ApiError('VALIDATION_FAILED', '', false, refused!.lastErrorDetails as never)).key).toBe('errors.field.BEFORE_LAST_EVENT_BREAK_START');
      // the day is open again on the phone: the person can check out again
      expect((await actions.workingDay()).day).toMatchObject({ id: day.id, checkOutAt: null });
      await actions.attendanceCheckOut(here);
      expect(await new SqliteOutboxStore(getDb).get(out.operationId)).toMatchObject({ status: 'SYNCED', resolution: 'SUPERSEDED' });
      const again = (await engine.unsyncedOpsFor(day.id)).find((o) => o.op === 'UPDATE')!;
      expect((await new SqliteOutboxStore(getDb).get(waiting.operationId))!.dependsOn).toBe(again.operationId);
      await new SqliteOutboxStore(getDb).update(waiting.operationId, { status: 'SYNCED', resolution: 'DISCARDED' });
      await actions.syncNow(true);
      expect(await engine.unsyncedOpsFor(day.id)).toEqual([]);
      expect((await actions.workingDay()).day?.checkOutAt ?? (await repos.attendance.forDate(day.date, useApp.getState().bootstrap!.user.id))?.checkOutAt).toBeTruthy();
    }
  });
});
