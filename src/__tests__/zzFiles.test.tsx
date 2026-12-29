/**
 * Simulator round 5 (PHASE10_TEST_REPORT2 Part 5) on the real migrations (node:sqlite stand-in), the real sync engine,
 * outbox and file queue, and the mock server with the server's visit rules (visit-rules.ts missingEvidence + the
 * duration rule) — no repository read is stubbed:
 *  H3.1 an unplanned visit made offline keeps its purpose where a pulled visit has it (through later local writes and pulls);
 *  H3.2 visits made by the older build take it from their waiting CREATE;
 *  H3.5 for each purpose rule: offline create, check in, complete — what the phone asks for is what the server requires;
 *  H3.4 a completion refused for a missing photo / signature / form / minimum time opens the visit with everything
 *       entered before; adding what is missing sends it again (never only Remove);
 *  H3.3 records created offline show what the server's copy will say (claim state + currency, task labels);
 *  M1 / L3 the check-out of a day marked by a correction: right text with its time, no Remove, the same correction request;
 *  L1 a record refused for a field names it and opens the record;  L2 the badge counts grouped edits once;
 *  L4 the correction screen drops a message when its value changes;  L5 a point from before the check-in is not kept;
 *  L6 a claim's amounts by type and a period in words;  team cards of an earlier day say the day.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { actions, api, engine, repos, setGpsStoreForTests, todayStr, useApp, uuid, visitFormDraftKey } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';
import { getDb } from '../core/db/database';
import { orgDayOf, orgTimeZone, zonedInstant, zonedParts } from '../core/orgTime';
import { initialRecordState } from '../core/records/reads';
import { CtaBar } from '../ui/components';
import { useSeenText } from '../ui/team';
import type { PushRequestItem, PushResult } from '../core/sync/types';
import { CUSTOMER_LEFT_SCOPE } from '../core/sync/types';
import type { NewFileRef } from '../core/fieldwork/files';
import { completionWarnings, visitRequirementsFor, type BootstrapVisitRules } from '../core/fieldwork/visitRequirements';
import { MemorySampleStore } from '../core/tracking/buffer';
import { splitByWindow } from '../core/tracking/sink';
import { recordSummary } from '../ui/forms/recordSummary';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
import i18n, { formatDate, formatTime } from '../i18n';
import SyncCentre from '../app/(app)/(tabs)/sync';
import VisitScreen from '../app/(app)/visit/[id]';
import CorrectionNew from '../app/(app)/attendance/correction/new';
import { router } from 'expo-router';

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
/** The system text size the window reports (null: Jest's own). */
const mockFontScale: { value: number | null } = { value: null };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => {
  const actual = jest.requireActual('react-native/Libraries/Utilities/useWindowDimensions');
  return {
    __esModule: true,
    default: () => {
      const d = actual.default();
      return mockFontScale.value === null ? d : { ...d, fontScale: mockFontScale.value };
    },
  };
});

const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
const ops = () => engine.listOperations();
const LOC = { lat: 19.9975, lng: 73.7898, accuracyM: 10, isMock: false };
const MIN = 60_000;
const zone = () => orgTimeZone(useApp.getState().bootstrap, useApp.getState().me);
const tr = (k: string, o?: Record<string, unknown>) => i18n.t(k, o);

/** The real mock behind a spy; `log` = its answers ("visit complete -> REJECTED EVIDENCE_REQUIRED photo"). */
function server(answer: (op: PushRequestItem) => PushResult | null = () => null) {
  if (jest.isMockFunction(api.syncPush)) (api.syncPush as unknown as jest.SpyInstance).mockRestore();
  const real = api.syncPush.bind(api);
  const log: string[] = [];
  jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[], meta?: unknown) => {
    const results: PushResult[] = [];
    for (const op of operations) {
      const r = answer(op) ?? (await real([op] as never, meta as never)).results[0]!;
      const d = r.error?.details as { reason?: string; missing?: string[]; issues?: { code: string }[] } | undefined;
      const why = d?.missing ? ` ${d.missing.join(',')}` : d?.reason ? `/${d.reason}` : d?.issues ? ` ${d.issues.map((i) => i.code).join(',')}` : '';
      log.push(`${op.entity} ${op.action ?? op.op} -> ${r.status}${r.error && r.status !== 'RETRYABLE_FAILURE' ? ` ${r.error.code}${why}` : ''}`);
      results.push(r);
    }
    return { results };
  }) as never);
  return { log };
}
async function sync() {
  useApp.setState({ online: true });
  await actions.syncNow(true);
  useApp.setState({ online: false });
}

/** The purpose rules of the organization, on the server (mock) and on the phone (bootstrap), as the server sends them. */
const BASE_RULES = JSON.parse(JSON.stringify(demoBootstrap.visitRules)) as BootstrapVisitRules;
function setRules(patch: Partial<BootstrapVisitRules>, purpose?: Partial<BootstrapVisitRules['purposes'][number]> & { code: string }) {
  const rules: BootstrapVisitRules = JSON.parse(JSON.stringify({ ...BASE_RULES, ...patch }));
  if (purpose) {
    const i = rules.purposes.findIndex((p) => p.code === purpose.code);
    const full = { photoMin: null, signatureRequired: null, minDurationMin: null, formRequired: false, formKey: null, outcomeRequired: false, ...purpose };
    if (i >= 0) rules.purposes[i] = { ...rules.purposes[i]!, ...purpose };
    else rules.purposes.push(full);
  }
  (demoBootstrap as { visitRules?: unknown }).visitRules = rules;
  useApp.setState((s) => ({ bootstrap: s.bootstrap ? ({ ...s.bootstrap, visitRules: rules } as never) : s.bootstrap }));
  return rules;
}

let fileN = 0;
const fakeFile = (purpose: string): NewFileRef => ({ id: uuid(), purpose: purpose as never, localUri: `file:///evidence/h3-${++fileN}.jpg`, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64) });

async function newVisit(purposeCode: string | null) {
  const customer = (await repos.customers.list())[0]!;
  const visitId = await actions.createUnplannedVisit(customer.id, purposeCode);
  await actions.checkInVisit(visitId, { ...LOC, lat: customer.lat ?? LOC.lat, lng: customer.lng ?? LOC.lng });
  return visitId;
}
/** The visit's check-in recorded `minutes` ago (on the phone and in its queued op), as if the person stayed that long. */
async function checkedInAgo(visitId: string, minutes: number) {
  const at = new Date(Date.now() - minutes * MIN).toISOString();
  const d = await getDb();
  await d.runAsync('UPDATE visits SET check_in_at = ? WHERE id = ?', [at, visitId]);
  await d.runAsync("UPDATE outbox SET client_time = ? WHERE entity_id = ? AND action = 'check_in'", [at, visitId]);
}

/** What the phone asks for before Complete (the visit screen's own reading: stored purpose → bootstrap rules). */
async function phoneAsks(visitId: string): Promise<string[]> {
  const boot = useApp.getState().bootstrap!;
  const extras = await repos.visits.extras(visitId);
  const purpose = typeof extras.purposeCode === 'string' ? extras.purposeCode : null;
  const req = visitRequirementsFor(boot.visitRules as never, purpose, { policy: boot.policy?.visit as never });
  const v = (await repos.visits.get(visitId))!;
  const out: string[] = [];
  if (req.form?.required) out.push('form');
  if (req.outcomeRequired) out.push('outcome');
  for (const w of completionWarnings(req, { checkInAt: v.checkInAt, now: Date.now(), photos: 0, signature: false })) {
    if (!w.blocking) continue;
    out.push(w.key.startsWith('visit.warn.short') ? 'minimum_time' : w.key === 'visit.warn.photo' ? 'photo' : 'signature');
  }
  return out.sort();
}
/** What the server requires: its refusal (missing items, or minimum_time), [] when it took the completion. */
function serverRequires(log: string[]): string[] {
  const line = log.find((l) => l.startsWith('visit complete'))!;
  if (line.includes('ACCEPTED')) return [];
  if (line.includes('MIN_DURATION')) return ['minimum_time'];
  return line.split('EVIDENCE_REQUIRED ')[1]!.split(',').sort();
}

let mem: MemorySampleStore;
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
  useApp.setState({ online: false });
  const d = await getDb();
  await d.runAsync('DELETE FROM outbox', []);
  await d.runAsync('DELETE FROM attendance', []);
  await d.runAsync("DELETE FROM field_records WHERE entity IN ('attendance_correction', 'draft')", []);
  await AsyncStorage.setItem(MOCK_RESET_ATTENDANCE_KEY, '1');
  setRules({});
  mem = new MemorySampleStore();
  setGpsStoreForTests(mem);
  // the day's check-in, two hours ago (a visit's check-in moved back below stays inside the day)
  await actions.attendanceCheckIn(LOC);
  // never before the start of today (at 00:30 two hours back is yesterday — the date matrix runs then)
  const early = new Date(Math.max(Date.now() - 120 * MIN, Date.parse(zonedInstant(todayStr(), '00:00', zone())))).toISOString();
  await d.runAsync('UPDATE attendance SET check_in_at = ?', [early]);
  await d.runAsync("UPDATE outbox SET client_time = ?, payload = json_set(payload, '$.checkInAt', ?) WHERE entity = 'attendance' AND op = 'CREATE' AND json_valid(payload)", [early, early]);
});
afterEach(() => {
  jest.restoreAllMocks();
  setGpsStoreForTests(null);
  (router.push as jest.Mock).mockClear();
});
afterAll(() => setRules({}));


import { completionRefusal } from '../core/sync/refusals';
const DKEY = (id: string) => `visit:complete:${id}`;
const SUBMIT = 'visit-submit';
describe('review 11e9d8e', () => {
  it('F1 a restored draft with 11 photos: said, nothing queued; after removing one it is sent with 10', async () => {
    setRules({});
    const visitId = await newVisit(null);
    const files = Array.from({ length: 11 }, () => ({ ...fakeFile('VISIT_PHOTO'), slot: 'photo' }));
    await actions.saveDraft(DKEY(visitId), { choice: 'ORDER', notes: 'ok' }, files as never);
    useLocalSearchParams.mockReturnValue({ id: visitId });
    render(<VisitScreen />);
    const count = async () => (await ops()).filter((o) => o.entityId === visitId && o.action === 'complete').length;
    await screen.findByTestId('visit-photos-file-10', {}, { timeout: 5000 });
    await act(async () => void fireEvent.press(await screen.findByTestId(SUBMIT)));
    expect(await screen.findByTestId('visit-evidence-error', {}, { timeout: 5000 })).toHaveTextContent(tr('visit.tooManyFiles', { photos: 10, documents: 5 }));
    expect(await count()).toBe(0);
    expect((await actions.loadDraft(DKEY(visitId)))?.files.length).toBe(11);
    await act(async () => void fireEvent.press(screen.getByTestId('visit-photos-remove-10')));
    await act(async () => void fireEvent.press(await screen.findByTestId(SUBMIT)));
    await waitFor(async () => expect(await count()).toBe(1), { timeout: 5000 });
    const op = (await ops()).find((o) => o.entityId === visitId && o.action === 'complete')!;
    expect((op.payload as { photoFileIds: string[] }).photoFileIds.length).toBe(10);
  });
  it('F2 the refusal as the server really sends it (a payload that does not fit: message only, no issues)', () => {
    const op = { operationId: 'o', entity: 'visit', entityId: 'v', op: 'ACTION', action: 'complete', status: 'FAILED', payload: { photoFileIds: Array.from({ length: 12 }, (_, i) => `p${i}`) }, lastErrorCode: 'VALIDATION_FAILED', lastErrorMessage: 'payload.photoFileIds: Too big: expected array to have <=10 items', lastErrorDetails: null } as never;
    expect(completionRefusal(op, true)?.missing).toEqual(['photos_too_many']);
  });
});
