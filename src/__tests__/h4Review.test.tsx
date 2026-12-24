/**
 * Review of 3bcfab4 (PHASE10_CODE_REVIEW3 "Simulator round 5 fixes, phone", points 1–10), on the real store, engine,
 * file queue and the mock with the server's rules:
 *  1 a refused completion sent again keeps the recorded position (lat, lng, accuracy, fake-location flag) and does not
 *    locate — a new position only when GPS was missing or the visit ends now (minimum time), else none;
 *  2 the tracking window starts on the phone's clock and never later for the same person and day;
 *  3 "Put the visit back in progress": drafts, files, op discarded, server copy, Missed works; offline; a kill midway;
 *  4 nothing sent → not reported as sent;  5 a typed reason comes back;  6 form / outcome values fixed on the visit;
 *  7 the minimum measured at the completion's time;  8 Cancel says what is kept;  9 a claim's first state as the
 *  server's;  10 the purpose repair never overwrites a pull.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { actions, api, engine, repos, setGpsStoreForTests, todayStr, useApp, uuid, visitFormDraftKey } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';
import { getDb } from '../core/db/database';
import { orgTimeZone, zonedInstant } from '../core/orgTime';
import type { OutboxOperation, PushRequestItem, PushResult } from '../core/sync/types';
import type { NewFileRef } from '../core/fieldwork/files';
import type { BootstrapVisitRules } from '../core/fieldwork/visitRequirements';
import { MemorySampleStore } from '../core/tracking/buffer';
import { decideWindowStart, splitByWindow } from '../core/tracking/sink';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
import i18n from '../i18n';
import SyncCentre from '../app/(app)/(tabs)/sync';
import VisitScreen from '../app/(app)/visit/[id]';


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
const mockGetLocation = jest.fn();
jest.mock('../core/location', () => ({ ...jest.requireActual('../core/location'), getLocation: (ask: boolean) => mockGetLocation(ask) }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);


const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
const ops = () => engine.listOperations();
const LOC = { lat: 19.9975, lng: 73.7898, accuracyM: 10, isMock: false };
/** Where the person completed — a fake position, flagged (evidence that must survive a resend unchanged). */
const SHOP = { lat: 19.1111, lng: 73.2222, accuracyM: 37, isMock: true };
const HERE = { lat: 18.5, lng: 73.9, accuracyM: 5, isMock: false };
const MIN = 60_000;
const zone = () => orgTimeZone(useApp.getState().bootstrap, useApp.getState().me);
const tr = (k: string, o?: Record<string, unknown>) => i18n.t(k, o);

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
  mockGetLocation.mockReset();
  mockGetLocation.mockResolvedValue(HERE);
  await actions.attendanceCheckIn(LOC);
  const early = new Date(Math.max(Date.now() - 120 * MIN, Date.parse(zonedInstant(todayStr(), '00:00', zone())))).toISOString();
  await d.runAsync('UPDATE attendance SET check_in_at = ?', [early]);
  await d.runAsync("UPDATE outbox SET client_time = ?, payload = json_set(payload, '$.checkInAt', ?) WHERE entity = 'attendance' AND op = 'CREATE' AND json_valid(payload)", [early, early]);
});
afterEach(() => {
  jest.restoreAllMocks();
  setGpsStoreForTests(null);
});
afterAll(() => setRules({}));

/** A completion made offline at the shop (a flagged fake position), refused by the server with `code` / `details`. */
async function refused(code: string, details: Record<string, unknown>, payload: Record<string, unknown> = {}) {
  const visitId = await newVisit('COLLECTION');
  await checkedInAgo(visitId, 10);
  const photo = fakeFile('VISIT_PHOTO');
  await actions.completeVisit(visitId, 'ORDER', 'Met the owner', SHOP, { photoFileIds: [photo.id] }, [photo]);
  const op = (await ops()).find((o) => o.entityId === visitId && o.action === 'complete')!;
  const d = await getDb();
  await d.runAsync('UPDATE outbox SET status = ?, last_error_code = ?, last_error_details = ?, payload = ? WHERE operation_id = ?', [
    'FAILED', code, JSON.stringify(details), JSON.stringify({ ...op.payload, ...payload }), op.operationId,
  ]);
  return { visitId, op: (await ops()).find((o) => o.operationId === op.operationId)!, photo };
}
const queuedCompletion = async (visitId: string) => (await ops()).find((o) => o.entityId === visitId && o.action === 'complete' && o.status === 'QUEUED')!;
const position = (o: OutboxOperation) => {
  const p = o.payload as Record<string, unknown>;
  return { lat: p.lat, lng: p.lng, accuracyM: p.accuracyM, isMock: p.isMock };
};
const rowOf = async (operationId: string) => (await getDb()).getFirstAsync<{ status: string; resolution: string | null }>('SELECT status, resolution FROM outbox WHERE operation_id = ?', [operationId]);

describe('1: a refused completion sent again keeps where it was recorded', () => {
  const KEEP: [string, string, Record<string, unknown>][] = [
    ['photo', 'EVIDENCE_REQUIRED', { missing: ['photo'] }],
    ['signature', 'EVIDENCE_REQUIRED', { missing: ['signature'] }],
    ['form', 'EVIDENCE_REQUIRED', { missing: ['form'] }],
    ['outcome', 'EVIDENCE_REQUIRED', { missing: ['outcome'] }],
    ['photo + comment', 'EVIDENCE_REQUIRED', { missing: ['photo', 'comment'] }],
    ['form answers', 'VALIDATION_FAILED', { issues: [{ path: 'payload.form.values.qty', code: 'MIN' }] }],
    ['outcome value', 'VALIDATION_FAILED', { issues: [{ path: 'payload.outcomes', code: 'OPTION' }] }],
  ];
  it.each(KEEP)('%s: lat, lng, accuracy and the fake-location flag go again unchanged; no new position is taken', async (_n, code, details) => {
    const { visitId, op, photo } = await refused(code, details);
    expect(position(op)).toEqual(SHOP);
    const fix = (await actions.refusedCompletion(visitId))!;
    expect(fix).toMatchObject({ place: false, gps: false, retimed: false, at: op.clientTime });
    // even when a position is handed in, the recorded one goes
    await actions.resendCompletion(fix.operationId, 'ORDER', 'Met the owner', HERE, { photoFileIds: [photo.id] }, [photo]);
    const again = await queuedCompletion(visitId);
    expect(position(again)).toEqual(SHOP);
    expect(again.clientTime).toBe(op.clientTime);
    const v = (await repos.visits.get(visitId))!;
    expect([v.checkOutLat, v.checkOutLng]).toEqual([SHOP.lat, SHOP.lng]);
  });
  it('GPS was missing: a new position (with its own accuracy and flag); none → refused on the phone', async () => {
    const { visitId, photo } = await refused('EVIDENCE_REQUIRED', { missing: ['photo', 'gps'] }, { lat: undefined, lng: undefined, accuracyM: undefined, isMock: undefined });
    const fix = (await actions.refusedCompletion(visitId))!;
    expect(fix).toMatchObject({ place: true, gps: true });
    await expect(actions.resendCompletion(fix.operationId, 'ORDER', 'Met the owner', null, { photoFileIds: [photo.id] }, [photo])).rejects.toMatchObject({ code: 'EVIDENCE_REQUIRED' });
    await actions.resendCompletion(fix.operationId, 'ORDER', 'Met the owner', HERE, { photoFileIds: [photo.id] }, [photo]);
    expect(position(await queuedCompletion(visitId))).toEqual(HERE);
  });
  it('minimum time: the visit ends now — at a new place; with no fix, no position at all (never the old place with the new time)', async () => {
    const issues = { issues: [{ path: 'payload', code: 'MIN_DURATION', params: { minMinutes: 5, actualMinutes: 2 } }] };
    const a = await refused('VALIDATION_FAILED', issues);
    const fixA = (await actions.refusedCompletion(a.visitId))!;
    expect(fixA).toMatchObject({ place: true, retimed: true });
    await actions.resendCompletion(fixA.operationId, 'ORDER', 'Met the owner', HERE, { photoFileIds: [a.photo.id] }, [a.photo]);
    const sentA = await queuedCompletion(a.visitId);
    expect(position(sentA)).toEqual(HERE);
    expect(sentA.clientTime > a.op.clientTime).toBe(true);
    const b = await refused('VALIDATION_FAILED', issues);
    const fixB = (await actions.refusedCompletion(b.visitId))!;
    await actions.resendCompletion(fixB.operationId, 'ORDER', 'Met the owner', null, { photoFileIds: [b.photo.id] }, [b.photo]);
    const sentB = await queuedCompletion(b.visitId);
    expect(position(sentB)).toEqual({ lat: undefined, lng: undefined, accuracyM: undefined, isMock: undefined });
    const v = (await repos.visits.get(b.visitId))!;
    expect([v.checkOutLat, v.checkOutLng, v.checkOutAt]).toEqual([null, null, null]);
  });
  it('the visit screen does not look for a position when the place stays; it does when the visit ends now ("The visit will end now.")', async () => {
    const keep = await refused('EVIDENCE_REQUIRED', { missing: ['signature'] });
    useLocalSearchParams.mockReturnValue({ id: keep.visitId });
    const resend = jest.spyOn(actions, 'resendCompletion');
    let view = render(<VisitScreen />);
    expect(await screen.findByTestId('visit-fix', {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByTestId('visit-fix-ends-now')).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId('visit-fix-open')));
    await screen.findByTestId('visit-draft-restored');
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    expect(resend).toHaveBeenCalled();
    expect(resend.mock.calls[0]![3]).toBeNull();
    expect(mockGetLocation).not.toHaveBeenCalled();
    expect(position(await queuedCompletion(keep.visitId))).toEqual(SHOP);
    view.unmount();
    resend.mockClear();
    const short = await refused('VALIDATION_FAILED', { issues: [{ path: 'payload', code: 'MIN_DURATION', params: { minMinutes: 5, actualMinutes: 2 } }] });
    useLocalSearchParams.mockReturnValue({ id: short.visitId });
    view = render(<VisitScreen />);
    expect(await screen.findByTestId('visit-fix-ends-now')).toHaveTextContent(tr('visit.fix.endsNow'));
    await act(async () => fireEvent.press(screen.getByTestId('visit-fix-open')));
    await screen.findByTestId('visit-draft-restored');
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    expect(mockGetLocation).toHaveBeenCalled();
    expect(position(await queuedCompletion(short.visitId))).toEqual(HERE);
    view.unmount();
  });
});

describe('2: the tracking window starts on the phone\'s clock and never later for the same person and day', () => {
  // H5: a start is never later than the phone's now — the check-in of these cases lies 6 hours back.
  const START = Math.floor(Date.now() / MIN) * MIN - 6 * 60 * MIN;
  beforeEach(() => AsyncStorage.removeItem('tracking.windowStart'));
  it('a phone 5 minutes behind starts 5 minutes earlier; after a restart (offset unknown) it stays there', async () => {
    expect(await decideWindowStart('u-1', '2026-12-24', START, -5 * MIN)).toBe(START - 5 * MIN);
    expect(await decideWindowStart('u-1', '2026-12-24', START, null)).toBe(START - 5 * MIN);
    // a later start (field work began later) does not move it later either
    expect(await decideWindowStart('u-1', '2026-12-24', START + 30 * MIN, 0)).toBe(START - 5 * MIN);
  });
  it('a phone ahead keeps the check-in: a point from before it is not kept; another day or person starts afresh', async () => {
    const from = await decideWindowStart('u-1', '2026-12-24', START, 7 * MIN);
    expect(from).toBe(START);
    const s = (t: number) => ({ t: new Date(t).toISOString(), lat: 1, lng: 2, acc: 5, speed: null, heading: null, isMock: false, battery: null, provider: 'mock' as never });
    expect(splitByWindow([s(START - 1000), s(START + 1000)], { active: true, until: null, from }).inside).toHaveLength(1);
    await decideWindowStart('u-1', '2026-12-24', START, -60 * MIN);
    // one day's start never reaches into another day, nor another person's (H5: days before, since a start is never
    // later than the phone's now)
    expect(await decideWindowStart('u-1', '2026-12-23', START - 24 * 60 * MIN + 90 * MIN, null)).toBe(START - 24 * 60 * MIN + 90 * MIN);
    expect(await decideWindowStart('u-2', '2026-12-23', START - 24 * 60 * MIN + 120 * MIN, null)).toBe(START - 24 * 60 * MIN + 120 * MIN);
  });
  it('the app saves the window from the day\'s check-in minus the offset of a slow phone', async () => {
    useApp.setState({ clockOffsetMs: -4 * MIN, trackingConfig: { ...(useApp.getState().trackingConfig ?? {}) } as never });
    await AsyncStorage.removeItem('tracking.windowStart');
    const day = (await repos.attendance.forDate(todayStr(), useApp.getState().bootstrap!.user.id))!;
    const from = await decideWindowStart(useApp.getState().bootstrap!.user.id, day.date, Date.parse(day.checkInAt!), useApp.getState().clockOffsetMs);
    expect(from).toBe(Date.parse(day.checkInAt!) - 4 * MIN);
    useApp.setState({ clockOffsetMs: null });
  });
});

describe('3: "Put the visit back in progress" — nothing lost, nothing stuck', () => {
  const WF = JSON.parse(JSON.stringify(demoBootstrap.workflows.visit));
  /** A tenant whose workflow lets an in-progress visit be marked missed (the demo's does not). */
  function missedFromInProgress(on: boolean) {
    const wf = on ? { ...WF, transitions: [...WF.transitions, { from: 'IN_PROGRESS', to: 'MISSED', action: 'mark_missed' }] } : WF;
    (demoBootstrap.workflows as { visit: unknown }).visit = wf;
    useApp.setState((s) => ({ bootstrap: s.bootstrap ? ({ ...s.bootstrap, workflows: { ...s.bootstrap.workflows, visit: wf } } as never) : s.bootstrap }));
  }
  afterEach(() => missedFromInProgress(false));

  it('offline: drafts keep everything, files the drafts name stay (no upload row), the op is closed, the visit is back; Missed works and is accepted', async () => {
    missedFromInProgress(true);
    const { visitId, op, photo } = await refused('EVIDENCE_REQUIRED', { missing: ['signature'] }, { comment: undefined });
    expect(await actions.withdrawRefusedCompletion(op.operationId)).toBe(true);
    expect(await rowOf(op.operationId)).toEqual({ status: 'SYNCED', resolution: 'DISCARDED' });
    const v = (await repos.visits.get(visitId))!;
    expect(v).toMatchObject({ status: 'IN_PROGRESS', outcome: null, completedAt: null, checkOutLat: null });
    expect(await actions.refusedCompletion(visitId)).toBeNull();
    const draft = (await actions.loadDraft(`visit:complete:${visitId}`))!;
    expect(draft.values).toMatchObject({ choice: 'ORDER', notes: 'Met the owner' });
    expect(draft.files.map((f) => f.id)).toEqual([photo.id]);
    expect(await (await getDb()).getFirstAsync('SELECT id FROM files WHERE id = ?', [photo.id])).toBeNull();
    // Missed works again (offline), and goes
    const reason = (await repos.masters.list('missed_reason'))[0]!.code;
    await actions.markVisitMissed(visitId, reason, 'shop closed', LOC);
    const { log } = server();
    await sync();
    expect(log).toEqual(expect.arrayContaining(['visit mark_missed -> ACCEPTED']));
    expect(log.some((l) => l.startsWith('visit complete'))).toBe(false);
  });
  it('an app stopped midway (after the drafts, or inside the change) leaves the refusal as it was; doing it again works', async () => {
    const { visitId, op } = await refused('EVIDENCE_REQUIRED', { missing: ['signature'] });
    jest.spyOn(engine, 'discard').mockRejectedValueOnce(new Error('killed'));
    await expect(actions.withdrawRefusedCompletion(op.operationId)).rejects.toThrow('killed');
    expect(await rowOf(op.operationId)).toEqual({ status: 'FAILED', resolution: null });
    expect((await actions.loadDraft(`visit:complete:${visitId}`))!.values).toMatchObject({ choice: 'ORDER' });
    // stopped inside the transaction: everything rolls back
    jest.spyOn(repos.visits, 'setExtras').mockRejectedValueOnce(new Error('killed'));
    await expect(actions.withdrawRefusedCompletion(op.operationId)).rejects.toThrow('killed');
    expect(await rowOf(op.operationId)).toEqual({ status: 'FAILED', resolution: null });
    expect((await repos.visits.get(visitId))!.status).toBe('COMPLETED');
    jest.restoreAllMocks();
    expect(await actions.withdrawRefusedCompletion(op.operationId)).toBe(true);
    expect((await repos.visits.get(visitId))!.status).toBe('IN_PROGRESS');
  });
  it('on the visit: a confirmed second action that says what is kept; afterwards Complete brings it all back', async () => {
    const { visitId } = await refused('EVIDENCE_REQUIRED', { missing: ['signature'] });
    useLocalSearchParams.mockReturnValue({ id: visitId });
    const alert = jest.spyOn(Alert, 'alert');
    render(<VisitScreen />);
    fireEvent.press(await screen.findByTestId('visit-fix-withdraw', {}, { timeout: 8000 }));
    expect(alert.mock.calls[0]![0]).toBe(tr('visit.fix.withdrawTitle'));
    expect(alert.mock.calls[0]![1]).toBe(tr('visit.fix.withdrawBody'));
    const buttons = alert.mock.calls[0]![2]!;
    await act(async () => {
      buttons[1]!.onPress!();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(await screen.findByTestId('visit-complete')).toBeTruthy();
    expect(screen.queryByTestId('visit-fix')).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId('visit-complete')));
    expect(await screen.findByTestId('visit-notes')).toHaveProp('value', 'Met the owner');
  });
});

describe('4 / 5: nothing sent is never reported as sent; a typed reason comes back', () => {
  it('the op was no longer refused: an error, and nothing cleaned up (form draft and files stay)', async () => {
    const form = { formKey: 'visit_order', formVersion: 1, values: { orderValue: 9 } };
    const { visitId, op, photo } = await refused('EVIDENCE_REQUIRED', { missing: ['signature'] }, { form });
    await actions.reopenRefusedCompletion(op.operationId);
    jest.spyOn(engine, 'resubmitWithPayload').mockResolvedValueOnce(null);
    await expect(actions.resendCompletion(op.operationId, 'ORDER', 'x', null, { form, photoFileIds: [] }, [])).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await actions.loadDraft(visitFormDraftKey(visitId, 'visit_order'))).not.toBeNull();
    expect(await (await getDb()).getFirstAsync('SELECT id FROM files WHERE id = ?', [photo.id])).not.toBeNull();
  });
  it('a reason that went as `comment` (no notes) is back in the notes', async () => {
    const { visitId, op } = await refused('EVIDENCE_REQUIRED', { missing: ['signature'] }, { notes: undefined, comment: 'Owner asked to come back' });
    await actions.reopenRefusedCompletion(op.operationId);
    expect((await actions.loadDraft(`visit:complete:${visitId}`))!.values.notes).toBe('Owner asked to come back');
  });
});

describe('6: refused form answers or outcome are fixed on the visit too', () => {
  it.each([
    ['form_values', { issues: [{ path: 'payload.form.values.qty', code: 'MIN' }] }],
    ['outcome_value', { issues: [{ path: 'payload.outcomes', code: 'OPTION' }] }],
  ])('%s: named in words, opens the visit, no Remove', async (kind, details) => {
    const { visitId } = await refused('VALIDATION_FAILED', details);
    expect((await actions.refusedCompletion(visitId))!.missing).toEqual([kind]);
    useApp.setState({ online: true });
    render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    const card = (await screen.findAllByTestId('op-FAILED')).find((c) => within(c).queryByTestId('op-completion-fix'))!;
    expect(within(card).getByText(`• ${tr(`sync.evidence.kind.${kind}`)}`)).toBeTruthy();
    expect(within(card).queryByTestId('discard-op')).toBeNull();
    expect(within(card).getByTestId('op-completion-open')).toBeTruthy();
    useApp.setState({ online: false });
  });
  it('an issue of another field keeps the general card', async () => {
    const { visitId } = await refused('VALIDATION_FAILED', { issues: [{ path: 'payload.customData.x', code: 'INVALID' }] });
    expect(await actions.refusedCompletion(visitId)).toBeNull();
  });
  it('minimum time: the Sync card says the visit will end now', async () => {
    await refused('VALIDATION_FAILED', { issues: [{ path: 'payload', code: 'MIN_DURATION', params: { minMinutes: 5, actualMinutes: 2 } }] });
    useApp.setState({ online: true });
    render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    expect(await screen.findByTestId('op-completion-ends-now')).toHaveTextContent(tr('visit.fix.endsNow'));
    useApp.setState({ online: false });
  });
});

describe('7 / 8: measured at the completion\'s time; Cancel says what is kept', () => {
  it('too short at its recorded time (refused for a signature): the phone says so instead of a second refusal', async () => {
    setRules({ shortDurationAction: 'BLOCK' }, { code: 'COLLECTION', minDurationMin: 5 });
    const { visitId } = await refused('EVIDENCE_REQUIRED', { missing: ['signature'] });
    // recorded 2 minutes after the check-in (the check-in was 10 minutes ago)
    const d = await getDb();
    await d.runAsync("UPDATE outbox SET client_time = ? WHERE entity_id = ? AND action = 'complete'", [new Date(Date.now() - 8 * MIN).toISOString(), visitId]);
    useLocalSearchParams.mockReturnValue({ id: visitId });
    const resend = jest.spyOn(actions, 'resendCompletion');
    render(<VisitScreen />);
    const open = await screen.findByTestId('visit-fix-open', {}, { timeout: 8000 });
    await act(async () => fireEvent.press(open));
    await screen.findByTestId('visit-draft-restored');
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    expect(resend).not.toHaveBeenCalled();
    expect(await screen.findByTestId('visit-evidence-error')).toHaveTextContent(tr('visit.tooShort'));
  });
  it('Cancel while fixing: its own words (nothing sent, the refused one keeps everything)', async () => {
    const { visitId } = await refused('EVIDENCE_REQUIRED', { missing: ['signature'] });
    useLocalSearchParams.mockReturnValue({ id: visitId });
    const alert = jest.spyOn(Alert, 'alert');
    render(<VisitScreen />);
    const open = await screen.findByTestId('visit-fix-open', {}, { timeout: 8000 });
    await act(async () => fireEvent.press(open));
    await screen.findByTestId('visit-draft-restored');
    fireEvent.press(screen.getByTestId('visit-cancel'));
    expect(alert.mock.calls[0]!.slice(0, 2)).toEqual([tr('visit.fix.cancelTitle'), tr('visit.fix.cancelBody')]);
  });
});

describe('9: a claim made offline starts in the server\'s first state', () => {
  it('the state marked initial, else the first — not the first OPEN one', async () => {
    const real = useApp.getState().bootstrap!.workflows.expense_claim!;
    const st = (code: string, category: string, initial?: boolean) => ({ code, category, labels: { en: code }, ...(initial ? { initial } : {}) });
    const run = async (states: ReturnType<typeof st>[]) => {
      useApp.setState((s) => ({ bootstrap: { ...s.bootstrap!, workflows: { ...s.bootstrap!.workflows, expense_claim: { ...real, states } } } as never }));
      const id = await actions.saveExpenseDraft(null, { periodFrom: todayStr(), periodTo: todayStr(), items: [] });
      return (await repos.fieldRecords.get('expense_claim', id))!.record.status;
    };
    try {
      expect(await run([st('NEW', 'OPEN'), st('DRAFT', 'OPEN', true)])).toBe('DRAFT');
      expect(await run([st('INTAKE', 'IN_PROGRESS'), st('DRAFT', 'OPEN')])).toBe('INTAKE');
    } finally {
      useApp.setState((s) => ({ bootstrap: { ...s.bootstrap!, workflows: { ...s.bootstrap!.workflows, expense_claim: real } } as never }));
    }
  });
});

describe('10: the purpose repair never writes over a pull', () => {
  it('a pull that lands while the repair runs is kept', async () => {
    const customer = (await repos.customers.list())[0]!;
    const id = await actions.createUnplannedVisit(customer.id, 'SURVEY');
    const d = await getDb();
    await d.runAsync('UPDATE visits SET data = NULL WHERE id = ?', [id]);
    const pulled = JSON.stringify({ purposeCode: 'ORDER', fromServer: true });
    const pull = () => d.runAsync('UPDATE visits SET data = ? WHERE id = ?', [pulled, id]);
    // the pull lands between a read and a write of the repair, if it has one
    const realAll = d.getAllAsync.bind(d);
    let landed = false;
    jest.spyOn(d, 'getAllAsync').mockImplementation((async (...args: Parameters<typeof d.getAllAsync>) => {
      const rows = await realAll(...args);
      if (!landed && String(args[0]).includes('purposeCode')) {
        landed = true;
        await pull();
      }
      return rows;
    }) as never);
    await repos.visits.restorePurposesFromCreates();
    if (!landed) await pull();
    expect(await repos.visits.extras(id)).toEqual({ purposeCode: 'ORDER', fromServer: true });
  });
});
