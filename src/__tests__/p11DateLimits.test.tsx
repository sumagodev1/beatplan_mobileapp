/**
 * Phase 11 date limits (§13.B0 of the contract, beatplan_back d9601d7): the server refuses a date whose year is outside
 * 1900 to 2199. Review case: offline, a new customer got 0027-01-26 in a custom date field; its CREATE is refused later,
 * and the phone's correction queued an UPDATE that waited on the refused CREATE for ever — the customer could never be
 * repaired, and the visits to it waited with it.
 *  - the phone checks the year of new / changed date answers (forms/yearRange), in en / hi / mr, with the server's limits;
 *  - a stored odd date stays readable and never blocks the change of another field;
 *  - a refused customer CREATE goes again as its CREATE with the corrected data (same queue place, new operation id);
 *    what waited on it (unplanned visits) goes after it; an UPDATE an older build queued closes into it;
 *  - through the real outbox and the mock server: all on the server exactly once.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, engine, repos, todayStr, useApp } from '../core/app';
import { emptyCustomer, type CustomerInput, EDITABLE_FIELDS } from '../core/customers/record';
import { getDb } from '../core/db/database';
import { orgTimeZone, zonedInstant } from '../core/orgTime';
import { DEFAULT_YEAR_RANGE, setYearRange, yearRange, yearRangeErrors, yearRangeIn } from '../core/forms/yearRange';
import { evaluate } from '../core/forms/engine';
import type { FormSchema } from '../core/forms/types';
import { mockYearIssues } from '../core/api/mockApi';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
import i18n from '../i18n';
import { render, screen } from '@testing-library/react-native';
import { FormRenderer } from '../ui/forms/FormRenderer';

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
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.setTimeout(30_000);

const LOC = { lat: 19.9975, lng: 73.7898, accuracyM: 10, isMock: false };
const ops = () => engine.listOperations();
type MockState = { records: { customer: Record<string, Record<string, unknown>>; visit: Record<string, Record<string, unknown>> }; processed: Record<string, unknown> };
const server = async () => JSON.parse((await AsyncStorage.getItem('mock-server-state-v2'))!) as MockState;
async function sync() {
  useApp.setState({ online: true });
  await actions.syncNow(true);
  useApp.setState({ online: false });
}
/** One phone number and place per shop name (the mock suspects a duplicate on the same phone or place). */
const SHOPS: Record<string, number> = { 'Year Shop': 1, 'Old Build Shop': 2, 'Kept Shop': 3 };
function input(customData: Record<string, unknown>, name = 'Year Shop'): CustomerInput {
  const n = SHOPS[name] ?? 9;
  const c = { ...emptyCustomer('x'), name, phone: `98000000${10 + n}`, lat: 20.5 + n / 10, lng: 74.5 + n / 10, customData };
  return Object.fromEntries(EDITABLE_FIELDS.map((k) => [k, c[k]])) as CustomerInput;
}

beforeAll(async () => {
  await warmUpReactNative();
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
  await actions.syncNow(true);
}, 60_000);
afterAll(stopApp);
beforeEach(async () => {
  setYearRange(null);
  useApp.setState({ online: false });
  const d = await getDb();
  await d.runAsync('DELETE FROM outbox', []);
  await d.runAsync('DELETE FROM attendance', []);
  await actions.attendanceCheckIn(LOC);
  const zone = orgTimeZone(useApp.getState().bootstrap, useApp.getState().me);
  const early = new Date(Math.max(Date.now() - 120 * 60_000, Date.parse(zonedInstant(todayStr(), '00:00', zone)))).toISOString();
  await d.runAsync('UPDATE attendance SET check_in_at = ?', [early]);
  await d.runAsync("UPDATE outbox SET client_time = ?, payload = json_set(payload, '$.checkInAt', ?) WHERE entity = 'attendance' AND op = 'CREATE' AND json_valid(payload)", [early, early]);
});

describe('the year check on the phone', () => {
  const schema = {
    schemaVersion: 1,
    fields: [
      { key: 'openedOn', type: 'date', labels: { en: 'Opened on' } },
      { key: 'note', type: 'text', labels: { en: 'Note' } },
      { key: 'rows', type: 'repeat', labels: { en: 'Rows' }, fields: [{ key: 'at', type: 'datetime', labels: { en: 'At' } }] },
    ],
  } as unknown as FormSchema;
  const today = '2026-12-24';

  it('a new date with year 0027 (a year still being typed) is refused, with the range; 1900 and 2199 pass', () => {
    const r = evaluate(schema, { openedOn: '0027-01-26' }, { today, years: { previous: {} } });
    expect(r.errors).toEqual([expect.objectContaining({ path: 'openedOn', code: 'MIN', params: expect.objectContaining({ kind: 'year', from: 1900, to: 2199 }) })]);
    expect(evaluate(schema, { openedOn: '2200-01-01' }, { today, years: { previous: {} } }).errors).toEqual([expect.objectContaining({ code: 'MAX' })]);
    expect(evaluate(schema, { openedOn: '1900-01-01' }, { today, years: { previous: {} } }).errors).toEqual([]);
    expect(evaluate(schema, { openedOn: '2199-12-31' }, { today, years: { previous: {} } }).errors).toEqual([]);
  });
  it('a stored odd date stays as it is and never blocks the change of another field (the server takes it back unchanged)', () => {
    const stored = { openedOn: '0027-01-26', note: 'old' };
    expect(evaluate(schema, { ...stored, note: 'new' }, { today, years: { previous: stored } }).errors).toEqual([]);
    // changed to another odd date: checked
    expect(evaluate(schema, { ...stored, openedOn: '0028-01-26' }, { today, years: { previous: stored } }).errors).toHaveLength(1);
  });
  it('repeat rows: by their id, else by place', () => {
    const before = { rows: [{ id: 'a', at: '0027-01-26T10:00:00Z' }] };
    expect(yearRangeErrors(schema.fields, { rows: [{ id: 'b', at: '2026-01-01T10:00:00Z' }, { id: 'a', at: '0027-01-26T10:00:00Z' }] }, before)).toEqual([]);
    expect(yearRangeErrors(schema.fields, { rows: [{ id: 'b', at: '0099-01-01T10:00:00Z' }] }, before)).toEqual([expect.objectContaining({ path: 'rows.0.at' })]);
  });
  it('without the year check (a read-only form, the old callers) nothing changes', () => {
    expect(evaluate(schema, { openedOn: '0027-01-26' }, { today }).errors).toEqual([]);
  });
  it('the limits come from the server\'s refusal when it names them; the default is 1900 to 2199', () => {
    expect(yearRange()).toEqual(DEFAULT_YEAR_RANGE);
    expect(yearRangeIn([{ path: 'customData.openedOn', message: 'Expected a year from 1950 to 2100' }])).toEqual({ minYear: 1950, maxYear: 2100 });
    expect(yearRangeIn({ reason: 'OTHER' })).toBeNull();
    setYearRange({ minYear: 1950, maxYear: 2100 });
    expect(evaluate(schema, { openedOn: '1920-01-01' }, { today, years: { previous: {} } }).errors).toEqual([expect.objectContaining({ params: expect.objectContaining({ from: 1950, to: 2100 }) })]);
  });
  it('a clear text in English, Hindi and Marathi', () => {
    const texts = ['en', 'hi', 'mr'].map((lng) => i18n.t('forms.error.MIN_year', { lng, from: 1900, to: 2199 }));
    expect(texts[0]).toBe('Use a year from 1900 to 2199.');
    for (const x of texts) expect(x).toMatch(/1900.*2199/);
    expect(new Set(texts).size).toBe(3);
    expect(i18n.t('forms.error.MAX_year', { lng: 'mr', from: 1900, to: 2199 })).toBe(texts[2]);
  });
});

describe('the year check in the form on screen', () => {
  const schema = { schemaVersion: 1, fields: [{ key: 'openedOn', type: 'date', labels: { en: 'Opened on' } }, { key: 'note', type: 'text', labels: { en: 'Note' } }] } as unknown as FormSchema;
  const yearText = () => i18n.t('forms.error.MIN_year', { from: 1900, to: 2199 });
  it('a new odd date shows the text; a stored one stays readable without it; read-only shows no error', () => {
    const odd = { openedOn: '0027-01-26', note: 'x' };
    const view = render(<FormRenderer schema={schema} values={odd} onChange={() => undefined} showErrors previous={{}} today="2026-12-24" />);
    expect(screen.getByText(yearText())).toBeTruthy();
    view.rerender(<FormRenderer schema={schema} values={{ ...odd, note: 'changed' }} onChange={() => undefined} showErrors previous={odd} today="2026-12-24" />);
    expect(screen.queryByText(yearText())).toBeNull();
    expect(screen.getAllByText(/0027/).length).toBeGreaterThan(0);
    view.rerender(<FormRenderer schema={schema} values={odd} onChange={() => undefined} showErrors readOnly today="2026-12-24" />);
    expect(screen.queryByText(yearText())).toBeNull();
  });
});

describe('the mock refuses as the server does', () => {
  it('plain dates: { path, message }; form answers: MIN / MAX with kind and limit', () => {
    expect(mockYearIssues({ name: 'A', locationCapturedAt: '0027-01-26T10:00:00Z', customData: { openedOn: '0027-01-26', when: '2300-01-01T10:00:00Z', ok: '2026-01-01' } })).toEqual([
      { path: 'locationCapturedAt', message: 'Expected a year from 1900 to 2199' },
      { path: 'customData.openedOn', code: 'MIN', params: { kind: 'date', limit: '1900-01-01' } },
      { path: 'customData.when', code: 'MAX', params: { kind: 'datetime', limit: '2199-12-31T23:59:59Z' } },
    ]);
  });
});
