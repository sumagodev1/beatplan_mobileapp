/**
 * @jest-environment ./src/testing/deviceZoneEnvironment.js
 * @jest-environment-options {"deviceTimeZone": "America/New_York"}
 *
 * Phase 11 (GAPS "Phone datetime points", review of the date-time fix): every time on the phone is on the
 * ORGANIZATION's clock, whatever the device's zone. This file fixes the device to New York (the organization is in
 * Kolkata, 10 h 30 min ahead) and the moment to 20:00 UTC — the organization's 01:30 of the NEXT day, the device's 15:00:
 * formatTime / formatDateTime / formatDate of an instant, a time picker's "Now" and a date picker's "today" fallback.
 */
import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import i18n, { formatDate, formatDateTime, formatTime } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { shiftClockTo } from '../testing/fixedClock';
import { FormRenderer } from '../ui/forms/FormRenderer';
import type { FormSchema, FormValues } from '../core/forms/types';
import { orgClockNow, orgToday, useApp } from '../core/app';
import type { Bootstrap } from '../core/api/contracts';
import { demoOrgSettings } from '../core/api/mockData';
import { createMockApi } from '../core/api/mockApi';
import { SEED_LOCATION_DISCLOSURE_VERSION } from '../core/authz';

jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return {
    router: mockRouter,
    useRouter: () => mockRouter,
    useLocalSearchParams: jest.fn(() => ({})),
    useFocusEffect: jest.fn(),
  };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('../core/db/database', () => ({
  getDb: jest.fn(async () => ({
    execAsync: jest.fn(), getFirstAsync: jest.fn(async () => null), getAllAsync: jest.fn(async () => []),
    runAsync: jest.fn(async () => ({ changes: 0, lastInsertRowId: 0 })), withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()),
  })),
  wipeDatabase: jest.fn(async () => undefined),
  destroyDatabase: jest.fn(async () => undefined),
}));
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn(),
}));
jest.mock('@react-native-community/netinfo', () => ({
  fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })),
  addEventListener: jest.fn(() => () => undefined),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({
  getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })),
  authenticateBiometric: jest.fn(async () => 'success'),
}));
jest.mock('../config/env', () => ({
  env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 },
}));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('../core/location', () => ({ locationPermission: jest.fn(async () => 'granted') }));



const NOW = '2026-12-24T20:00:00.000Z';
const boot = (timeFormat: string) => ({ user: { id: 'u-1' }, roles: [], tenant: { timezone: 'Asia/Kolkata' }, orgSettings: { ...demoOrgSettings, timeFormat } }) as unknown as Bootstrap;
const L = (en: string) => ({ en, hi: en, mr: en });
const schema: FormSchema = {
  schemaVersion: 1,
  fields: [
    { key: 'on', type: 'date', labels: L('Date') },
    { key: 'at', type: 'time', labels: L('Time') },
  ],
};
function Harness({ onValues }: { onValues: (v: FormValues) => void }) {
  const [values, setValues] = useState<FormValues>({});
  return <FormRenderer schema={schema} values={values} masters={{}} showErrors={false} onChange={(k, v) => setValues((s) => { const next = { ...s, [k]: v }; onValues(next); return next; })} />;
}

beforeAll(async () => {
  await warmUpReactNative();
  shiftClockTo(NOW);
  await act(async () => {
    await i18n.changeLanguage('en');
  });
  // the organization: Kolkata, 24-hour clock (the format and zone come with the bootstrap)
  useApp.setState({ bootstrap: boot('HH:mm') });
}, 30_000);

describe('Phase 11: times on the organization\'s clock, the device in another zone', () => {
  it('the device really is elsewhere (the test\'s premise)', () => {
    expect(new Date(NOW).getHours()).toBe(15);
    expect(new Date().toTimeString().slice(0, 2)).not.toBe('01');
  });

  it('formatTime / formatDateTime / formatDate of an instant: the organization\'s time and date', () => {
    expect(formatTime(NOW, 'en')).toBe('01:30');
    expect(formatDateTime(NOW, 'en')).toBe('25/12/2026, 01:30');
    expect(formatDate(NOW, 'en')).toBe('25/12/2026');
    // a calendar date stays the same date
    expect(formatDate('2026-12-24', 'en')).toBe('24/12/2026');
  });

  it('12-hour clock: the period is the organization\'s (AM there, PM on the device)', () => {
    useApp.setState({ bootstrap: boot('hh:mm A') });
    expect(formatTime(NOW, 'en').replace(/\s+/g, ' ')).toMatch(/^01:30 AM$/i);
    expect(formatTime(NOW, 'hi')).toBe('01:30 पूर्वाह्न');
    useApp.setState({ bootstrap: boot('HH:mm') });
  });

  it('the helpers: the organization\'s today and "now"', () => {
    expect(orgToday()).toBe('2026-12-25');
    expect(orgClockNow()).toMatch(/^01:3\d$/);
  });

  it('a form\'s time picker starts at the organization\'s "now"; its date picker\'s Today is the organization\'s day', () => {
    let last: FormValues = {};
    render(<Harness onValues={(v) => (last = v)} />);
    fireEvent.press(screen.getByTestId('form-at'));
    expect(screen.getByTestId('form-at-picker-hour-1')).toHaveProp('accessibilityState', { checked: true });
    fireEvent.press(screen.getByTestId('form-at-picker-set'));
    expect(String(last.at)).toMatch(/^01:3\d$/);
    fireEvent.press(screen.getByTestId('form-on'));
    fireEvent.press(screen.getByTestId('form-on-picker-today'));
    expect(last.on).toBe('2026-12-25');
  });
});

/**
 * The cause of the New York failures of h3Round5 / h5Round6 / h7Round7 (review of Phase 10): the MOCK server read the
 * organization's day on the device's clock — a check-in's date (DATE_MISMATCH) and a correction's day (OUTSIDE_DAY).
 */
describe('Phase 11: the mock server reads days on the organization\'s clock, as the server does', () => {
  async function mock() {
    const m = new Map<string, string>();
    const kv = { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
    const api = createMockApi({ kv, platform: 'ios', buildNumber: 5, isOnline: () => true, today: () => '2026-12-25', latencyMs: 0 });
    await api.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? 't1' });
    return api;
  }
  it('a check-in at the organization\'s 01:30 belongs to the organization\'s day (the device is still on the day before)', async () => {
    const api = await mock();
    const r = (await api.syncPush([{ operationId: 'o-in', entity: 'attendance', entityId: 'd-1', op: 'CREATE', payload: { date: '2026-12-25', checkInAt: NOW }, baseVersion: null, clientTime: NOW }])).results[0];
    expect(r).toMatchObject({ status: 'ACCEPTED' });
  });
  it('a correction\'s time just after the organization\'s midnight is inside its day', async () => {
    const api = await mock();
    const at = '2026-12-24T19:00:00.000Z'; // 00:30 in Kolkata on the 25th; 14:00 of the 24th in New York
    const r = (await api.syncPush([{ operationId: 'o-c', entity: 'attendance_correction', entityId: 'c-1', op: 'CREATE', payload: { date: '2026-12-25', kind: 'MISSED_CHECK_IN', requestedCheckInAt: at, reasonCode: 'FORGOT_CHECK_IN' }, baseVersion: null, clientTime: NOW }])).results[0];
    expect([r?.status, JSON.stringify(r?.error ?? null)]).toEqual(['ACCEPTED', 'null']);
  });
});
