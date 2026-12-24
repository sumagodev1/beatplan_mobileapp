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
import { DEFAULT_YEAR_RANGE, LEARNED_YEAR_RANGE_MS, restoreYearRange, setYearRange, yearRange, yearRangeErrors, yearRangeIn } from '../core/forms/yearRange';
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
  it('second review (2): a hidden date never blocks the form — in a repeat row, in a hidden section, or below a hidden repeat', () => {
    const nested = {
      schemaVersion: 1,
      sections: [{ key: 'extra', labels: { en: 'Extra' }, visibleIf: { '==': [{ var: 'kind' }, 'B'] } }],
      fields: [
        { key: 'kind', type: 'select', labels: { en: 'Kind' }, options: [{ value: 'A' }, { value: 'B' }] },
        { key: 'later', type: 'date', labels: { en: 'Later' }, section: 'extra' },
        {
          key: 'rows', type: 'repeat', labels: { en: 'Rows' }, fields: [
            { key: 'mode', type: 'select', labels: { en: 'Mode' }, options: [{ value: 'X' }, { value: 'Y' }] },
            { key: 'on', type: 'date', labels: { en: 'On' }, visibleIf: { '==': [{ var: 'mode' }, 'Y'] } },
            { key: 'sub', type: 'repeat', labels: { en: 'Sub' }, visibleIf: { '==': [{ var: 'mode' }, 'Y'] }, fields: [{ key: 'at', type: 'date', labels: { en: 'At' } }] },
          ],
        },
      ],
    } as unknown as FormSchema;
    const odd = '0027-01-26';
    const ctx = { today, years: { previous: {} } };
    const hidden = { kind: 'A', later: odd, rows: [{ mode: 'X', on: odd, sub: [{ at: odd }] }] };
    expect(evaluate(nested, hidden, ctx).errors).toEqual([]);
    // the same answers shown: each is checked, at its own path
    const shown = { kind: 'B', later: odd, rows: [{ mode: 'Y', on: odd, sub: [{ at: odd }] }] };
    expect(evaluate(nested, shown, ctx).errors.map((e) => e.path).sort()).toEqual(['later', 'rows.0.on', 'rows.0.sub.0.at']);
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
  it('second review (5): a range learned from a refusal lasts a day, then the default again (a widened range is not held back)', () => {
    const now = Date.now();
    setYearRange({ minYear: 1950, maxYear: 2100 }, now + LEARNED_YEAR_RANGE_MS);
    expect(yearRange(now + LEARNED_YEAR_RANGE_MS - 1)).toEqual({ minYear: 1950, maxYear: 2100 });
    expect(yearRange(now + LEARNED_YEAR_RANGE_MS)).toEqual(DEFAULT_YEAR_RANGE);
    // what the phone stored: still counts within the day, not after it, and not without its time (an earlier build)
    restoreYearRange({ minYear: 1950, maxYear: 2100, learnedAt: now - 3_600_000 }, now);
    expect(yearRange(now)).toEqual({ minYear: 1950, maxYear: 2100 });
    restoreYearRange({ minYear: 1950, maxYear: 2100, learnedAt: now - LEARNED_YEAR_RANGE_MS - 1 }, now);
    expect(yearRange(now)).toEqual(DEFAULT_YEAR_RANGE);
    restoreYearRange({ minYear: 1950, maxYear: 2100 } as never, now);
    expect(yearRange(now)).toEqual(DEFAULT_YEAR_RANGE);
    setYearRange(null);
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

describe('a refused customer CREATE comes free through the real outbox', () => {
  it('refused with two waiting unplanned visits → corrected → the customer and both visits on the server exactly once', async () => {
    const id = await actions.createCustomer(input({ openedOn: '0027-01-26' }));
    const v1 = await actions.createUnplannedVisit(id, null);
    const v2 = await actions.createUnplannedVisit(id, null);
    await sync();
    const create = (await ops()).find((o) => o.entityId === id && o.op === 'CREATE')!;
    expect([create.status, create.lastErrorCode]).toEqual(['FAILED', 'VALIDATION_FAILED']);
    expect((await server()).records.customer[id]).toBeUndefined();
    // the visits wait for the customer (not sent, nothing lost)
    expect((await ops()).filter((o) => [v1, v2].includes(o.entityId)).every((o) => o.status !== 'SYNCED')).toBe(true);
    expect(Object.keys((await server()).records.visit).filter((k) => [v1, v2].includes(k))).toEqual([]);

    const before = (await repos.customers.get(id))!;
    await actions.updateCustomer(id, { ...input({ openedOn: '2027-01-26' }), name: before.name });
    // no UPDATE that would wait on the refused CREATE: one CREATE in the queue, with the corrected answer
    const mine = (await ops()).filter((o) => o.entityId === id && o.status !== 'SYNCED');
    expect(mine.map((o) => o.op)).toEqual(['CREATE']);
    expect((mine[0]!.payload.customData as Record<string, unknown>).openedOn).toBe('2027-01-26');
    expect(mine[0]!.operationId).not.toBe(create.operationId);

    await sync();
    await sync();
    const all = await ops();
    expect(all.filter((o) => o.status !== 'SYNCED')).toEqual([]);
    const s = await server();
    expect((s.records.customer[id]!.customData as Record<string, unknown>).openedOn).toBe('2027-01-26');
    const visits = Object.values(s.records.visit).filter((v) => v.customerId === id);
    expect(visits.map((v) => v.id).sort()).toEqual([v1, v2].sort());
    // exactly once: each applied operation once, and no second customer with the same name
    expect(Object.values(s.records.customer).filter((c) => c.name === 'Year Shop')).toHaveLength(1);
    const applied = all.filter((o) => (o.entityId === id || [v1, v2].includes(o.entityId)) && o.resolution !== 'SUPERSEDED');
    expect(new Set(applied.map((o) => o.operationId)).size).toBe(applied.length);
  });

  it('an UPDATE an older build queued behind the refused CREATE closes into the corrected CREATE (nothing waits for ever)', async () => {
    const id = await actions.createCustomer(input({ openedOn: '0027-01-26' }, 'Old Build Shop'));
    const create = (await ops()).find((o) => o.entityId === id && o.op === 'CREATE')!;
    // what an older build queued: an UPDATE of another field, waiting on the CREATE
    await engine.enqueue({ entity: 'customer', entityId: id, op: 'UPDATE', payload: { city: 'Nashik' }, baseVersion: null, dependsOn: create.operationId });
    await repos.customers.upsert({ ...(await repos.customers.get(id))!, city: 'Nashik' });
    await sync();
    const stuck = (await ops()).filter((o) => o.entityId === id).sort((x, y) => x.seq - y.seq);
    expect(stuck.map((o) => [o.op, o.status, o.lastErrorCode])).toEqual([['CREATE', 'FAILED', 'VALIDATION_FAILED'], ['UPDATE', 'FAILED', 'DEPENDENCY_REFUSED']]);
    const now = (await repos.customers.get(id))!;
    await actions.updateCustomer(id, { ...input({ openedOn: '2027-01-26' }, 'Old Build Shop'), city: now.city });
    await sync();
    expect((await ops()).filter((o) => o.entityId === id && o.status !== 'SYNCED')).toEqual([]);
    const c = (await server()).records.customer[id]!;
    expect([c.city, (c.customData as Record<string, unknown>).openedOn]).toEqual(['Nashik', '2027-01-26']);
  });

  it('a stored odd date the server already holds is sent back unchanged: an edit of another field is not blocked', async () => {
    const id = await actions.createCustomer(input({ openedOn: '2026-01-01' }, 'Kept Shop'));
    await sync();
    // the server holds an odd date from before the rule (an import, an older version)
    const raw = await server();
    raw.records.customer[id]!.customData = { openedOn: '0027-01-26' };
    await AsyncStorage.setItem('mock-server-state-v2', JSON.stringify(raw));
    await repos.customers.upsert({ ...(await repos.customers.get(id))!, customData: { openedOn: '0027-01-26' } });
    const c = (await repos.customers.get(id))!;
    await actions.updateCustomer(id, { ...input(c.customData, 'Kept Shop'), phone: '9800000099' });
    const upd = (await ops()).find((o) => o.entityId === id && o.op === 'UPDATE')!;
    expect(upd.payload).not.toHaveProperty('customData');
    await sync();
    expect((await ops()).find((o) => o.operationId === upd.operationId)!.status).toBe('SYNCED');
  });
});
