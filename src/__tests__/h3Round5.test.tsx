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

describe('H3.1: an unplanned visit made offline keeps its purpose where a pulled visit has it', () => {
  it('stored with the visit at once; kept through a check-in, a completion and the server\'s copy', async () => {
    const customer = (await repos.customers.list())[0]!;
    const visitId = await actions.createUnplannedVisit(customer.id, 'SURVEY');
    expect(await repos.visits.extras(visitId)).toMatchObject({ purposeCode: 'SURVEY', source: 'UNPLANNED' });
    await actions.checkInVisit(visitId, LOC);
    expect((await repos.visits.extras(visitId)).purposeCode).toBe('SURVEY');
    await checkedInAgo(visitId, 10);
    await actions.completeVisit(visitId, 'ORDER', null, LOC, { photoFileIds: [fakeFile('VISIT_PHOTO').id] });
    expect((await repos.visits.extras(visitId)).purposeCode).toBe('SURVEY');
    const { log } = server();
    await sync();
    expect(log).toEqual(expect.arrayContaining(['visit CREATE -> ACCEPTED', 'visit check_in -> ACCEPTED', 'visit complete -> ACCEPTED']));
    expect((await repos.visits.extras(visitId)).purposeCode).toBe('SURVEY');
  });
  it('no purpose chosen: none stored (the policy\'s rules apply)', async () => {
    const customer = (await repos.customers.list())[0]!;
    const visitId = await actions.createUnplannedVisit(customer.id, null);
    expect((await repos.visits.extras(visitId)).purposeCode).toBeNull();
  });
});

describe('H3.2: visits already on phones without it take it from the waiting CREATE', () => {
  it('repaired from the CREATE (queued or already sent); a server copy that says "no purpose" is left alone', async () => {
    const customer = (await repos.customers.list())[0]!;
    const a = await actions.createUnplannedVisit(customer.id, 'SURVEY');
    const b = await actions.createUnplannedVisit(customer.id, 'ORDER');
    const d = await getDb();
    // as the older build stored them: nothing in the visit's record
    await d.runAsync('UPDATE visits SET data = NULL WHERE id = ?', [a]);
    await d.runAsync("UPDATE visits SET data = '{}' WHERE id = ?", [b]);
    await d.runAsync("UPDATE outbox SET status = 'SYNCED' WHERE entity_id = ? AND op = 'CREATE'", [b]);
    const c = await actions.createUnplannedVisit(customer.id, 'COLLECTION');
    await d.runAsync(`UPDATE visits SET data = '{"purposeCode":null}' WHERE id = ?`, [c]);
    expect(await repos.visits.restorePurposesFromCreates()).toBe(2);
    expect((await repos.visits.extras(a)).purposeCode).toBe('SURVEY');
    expect((await repos.visits.extras(b)).purposeCode).toBe('ORDER');
    expect((await repos.visits.extras(c)).purposeCode).toBeNull();
    // and on every sync, before the visit is sent
    await d.runAsync('UPDATE visits SET data = NULL WHERE id = ?', [a]);
    server();
    await sync();
    expect((await repos.visits.extras(a)).purposeCode).toBe('SURVEY');
  });
});

describe('H3.5: for each purpose rule — offline create, check in, complete — the phone asks for what the server requires', () => {
  const CASES: { name: string; patch?: Partial<BootstrapVisitRules>; purpose: Partial<BootstrapVisitRules['purposes'][number]> & { code: string }; complete: (visitId: string) => Promise<void> }[] = [
    { name: 'photos (purpose photoMin 2)', purpose: { code: 'SURVEY', photoMin: 2 }, complete: (id) => actions.completeVisit(id, 'ORDER', null, LOC, { photoFileIds: [fakeFile('VISIT_PHOTO').id, fakeFile('VISIT_PHOTO').id] }) },
    { name: 'signature (purpose)', purpose: { code: 'SERVICE', signatureRequired: true }, complete: (id) => actions.completeVisit(id, 'ORDER', null, LOC, { signatureFileId: fakeFile('VISIT_SIGNATURE').id }) },
    { name: 'form required (purpose)', purpose: { code: 'ORDER', formKey: 'visit_order', formRequired: true }, complete: (id) => actions.completeVisit(id, 'ORDER', null, LOC, { form: { formKey: 'visit_order', formVersion: 1, values: { orderValue: 100 } } }) },
    { name: 'outcome required (purpose)', purpose: { code: 'COMPLAINT', outcomeRequired: true }, complete: (id) => actions.completeVisit(id, 'ORDER', null, LOC) },
    { name: 'minimum time (purpose, BLOCK)', patch: { shortDurationAction: 'BLOCK' }, purpose: { code: 'MERCHANDISING', minDurationMin: 5 }, complete: async (id) => { await checkedInAgo(id, 6); await actions.completeVisit(id, 'ORDER', null, LOC); } },
    { name: 'photo by the policy (no purpose rule)', patch: { photoRequired: true }, purpose: { code: 'RELATIONSHIP' }, complete: (id) => actions.completeVisit(id, 'ORDER', null, LOC, { photoFileIds: [fakeFile('VISIT_PHOTO').id] }) },
    { name: 'nothing extra (COLLECTION)', purpose: { code: 'COLLECTION' }, complete: (id) => actions.completeVisit(id, 'ORDER', null, LOC) },
  ];
  for (const c of CASES) {
    it(c.name, async () => {
      setRules(c.patch ?? {}, c.purpose);
      // 1) completed with only an outcome: the server's refusal names exactly what the phone asked for
      const bare = await newVisit(c.purpose.code);
      const asked = await phoneAsks(bare);
      await actions.completeVisit(bare, 'ORDER', null, LOC);
      let { log } = server();
      await sync();
      const required = serverRequires(log);
      // the phone always sends an outcome; it asks for it whenever the purpose needs one
      expect(asked.filter((k) => k !== 'outcome')).toEqual(required);
      if (c.purpose.outcomeRequired) expect(asked).toContain('outcome');
      jest.restoreAllMocks();
      // 2) completed with what the phone asked for: taken
      const full = await newVisit(c.purpose.code);
      await c.complete(full);
      ({ log } = server());
      await sync();
      expect(log).toContain('visit complete -> ACCEPTED');
    });
  }
});

describe('H3.4: a refused completion is fixed on the visit — everything entered kept, never only Remove', () => {
  /** Completed offline under the rules of the day; the organization asks for more before it arrives. */
  async function refused(stricter: () => void, extras: Parameters<typeof actions.completeVisit>[4] = {}, files: NewFileRef[] = []) {
    const visitId = await newVisit('SURVEY');
    await checkedInAgo(visitId, 10);
    await actions.completeVisit(visitId, 'ORDER', 'Met the owner', LOC, extras, files);
    stricter();
    const { log } = server();
    await sync();
    const op = (await ops()).find((o) => o.entityId === visitId && o.action === 'complete')!;
    return { visitId, op, log };
  }

  it('photo missing: named in words on the Sync card, the visit opens with outcome, notes and photos; adding a photo sends it again', async () => {
    const first = fakeFile('VISIT_PHOTO');
    const { visitId, op, log } = await refused(() => setRules({}, { code: 'SURVEY', photoMin: 2 }), { photoFileIds: [first.id] }, [first]);
    expect(log).toContain('visit complete -> REJECTED EVIDENCE_REQUIRED photo');
    expect(await actions.refusedCompletion(visitId)).toMatchObject({ operationId: op.operationId, missing: ['photo'] });
    // the Sync card: the missing item in words, the visit to open — no Remove, no Retry
    useApp.setState({ online: true });
    const view = render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    const card = (await screen.findAllByTestId('op-FAILED')).find((c) => within(c).queryByTestId('op-completion-fix'))!;
    expect(within(card).getByText(`• ${tr('sync.evidence.kind.photo')}`)).toBeTruthy();
    expect(within(card).queryByTestId('discard-op')).toBeNull();
    expect(within(card).queryByTestId('retry-op')).toBeNull();
    fireEvent.press(within(card).getByTestId('op-completion-open'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/visit/[id]', params: { id: visitId } });
    view.unmount();
    useApp.setState({ online: false });
    // the visit: what is missing, and Complete again with all that was entered
    useLocalSearchParams.mockReturnValue({ id: visitId });
    const v = render(<VisitScreen />);
    expect(await screen.findByTestId('visit-fix')).toBeTruthy();
    expect(screen.getByTestId('visit-fix-kind-photo')).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('visit-fix-open')));
    expect(await screen.findByTestId('visit-notes')).toHaveProp('value', 'Met the owner');
    expect(screen.getByTestId('visit-draft-restored')).toBeTruthy();
    v.unmount();
    const draft = (await actions.loadDraft(`visit:complete:${visitId}`))!;
    expect(draft.values).toMatchObject({ choice: 'ORDER', notes: 'Met the owner' });
    expect(draft.files.map((f) => f.id)).toEqual([first.id]);
    // sent again with a second photo: taken; the first photo is still queued, nothing was removed
    const second = fakeFile('VISIT_PHOTO');
    await actions.resendCompletion(op.operationId, 'ORDER', 'Met the owner', LOC, { photoFileIds: [first.id, second.id] }, [{ ...first }, second]);
    const { log: again } = server();
    await sync();
    expect(again).toContain('visit complete -> ACCEPTED');
    expect(await actions.refusedCompletion(visitId)).toBeNull();
    const files = (await actions.evidenceFiles()).map((f) => f.id);
    expect(files).toEqual(expect.arrayContaining([first.id, second.id]));
    expect((await repos.visits.get(visitId))!.notes).toBe('Met the owner');
  });

  it('signature and form: the form\'s answers come back into its draft; sent again with a signature', async () => {
    const form = { formKey: 'visit_order', formVersion: 1, values: { orderValue: 250 } };
    const { visitId, op, log } = await refused(() => setRules({}, { code: 'SURVEY', photoMin: 0, signatureRequired: true }), { form });
    expect(log).toContain('visit complete -> REJECTED EVIDENCE_REQUIRED signature');
    expect(await actions.reopenRefusedCompletion(op.operationId)).toBe(true);
    expect((await actions.loadDraft(visitFormDraftKey(visitId, 'visit_order')))!.values).toEqual({ orderValue: 250 });
    const sig = fakeFile('VISIT_SIGNATURE');
    await actions.resendCompletion(op.operationId, 'ORDER', 'Met the owner', LOC, { form, signatureFileId: sig.id }, [sig]);
    const { log: again } = server();
    await sync();
    expect(again).toContain('visit complete -> ACCEPTED');
  });

  it('too short: refused MIN_DURATION — sent again later, at the new time', async () => {
    setRules({ shortDurationAction: 'BLOCK' }, { code: 'SURVEY', photoMin: 0, minDurationMin: 5 });
    const visitId = await newVisit('SURVEY');
    // checked in 6 minutes ago, completed one minute after the check-in (offline, sent now)
    await checkedInAgo(visitId, 6);
    await actions.completeVisit(visitId, 'ORDER', 'quick', LOC);
    const d = await getDb();
    await d.runAsync("UPDATE outbox SET client_time = ? WHERE entity_id = ? AND action = 'complete'", [new Date(Date.now() - 5 * MIN).toISOString(), visitId]);
    const { log } = server();
    await sync();
    expect(log).toContain('visit complete -> REJECTED VALIDATION_FAILED MIN_DURATION');
    const fix = (await actions.refusedCompletion(visitId))!;
    expect(fix.missing).toEqual(['minimum_time']);
    // sent again now: six minutes after the check-in
    const before = (await ops()).find((o) => o.operationId === fix.operationId)!.clientTime;
    await new Promise((r) => setTimeout(r, 5));
    await actions.resendCompletion(fix.operationId, 'ORDER', 'quick', LOC);
    const resent = (await ops()).find((o) => o.entityId === visitId && o.action === 'complete' && o.status === 'QUEUED')!;
    expect(resent.clientTime > before).toBe(true);
    const { log: again } = server();
    await sync();
    expect(again).toEqual(['visit complete -> ACCEPTED']);
    expect(await actions.refusedCompletion(visitId)).toBeNull();
  });
});

describe('H3.3: records made offline show what the server\'s copy will say', () => {
  it('a claim saved offline has the workflow\'s first state (Submit offered) and the policy\'s currency', async () => {
    useApp.setState({ online: true });
    await actions.expensePolicy(todayStr()).catch(() => null);
    useApp.setState({ online: false });
    const id = await actions.saveExpenseDraft(null, { periodFrom: todayStr(), periodTo: todayStr(), items: [] });
    const rec = (await repos.fieldRecords.get('expense_claim', id))!.record;
    const first = useApp.getState().bootstrap!.workflows.expense_claim!.states.find((s) => s.category === 'OPEN')!;
    expect(rec).toMatchObject({ status: first.code, statusCategory: 'OPEN' });
    expect(typeof rec.currency).toBe('string');
  });
  it('a task moved offline shows the new state\'s own label, never the old one under the new code', async () => {
    const wf = useApp.getState().bootstrap!.workflows.task!;
    const t = wf.transitions[0]!;
    const from = wf.states.find((s) => s.code === t.from)!;
    await repos.fieldRecords.put({ entity: 'task', id: 'task-h3', dataset: 'tasks', version: 1, record: { id: 'task-h3', title: 'x', status: from.code, statusCategory: from.category, statusLabels: from.labels } });
    await actions.taskAction('task-h3', t.action).catch(() => undefined);
    const rec = (await repos.fieldRecords.get('task', 'task-h3'))!.record;
    const to = wf.states.find((s) => s.code === t.to)!;
    expect(rec).toMatchObject({ status: to.code, statusLabels: to.labels });
  });
});

describe('M1 / L3: the check-out of a day marked by a correction', () => {
  const marked = (op: PushRequestItem): PushResult | null =>
    op.entity === 'attendance' && op.op === 'CREATE'
      ? { operationId: op.operationId, status: 'REJECTED', error: { code: 'DUPLICATE', message: 'marked', details: { reason: 'MARKED_BY_CORRECTION', date: (op.payload as { date?: string }).date } } }
      : null;
  it('says why with its time, keeps it (no Remove), and leads to the same correction request with the check-out time; once asked, says it waits', async () => {
    await actions.attendanceCheckOut(LOC);
    const date = todayStr();
    const day = (await repos.attendance.forDate(date, useApp.getState().bootstrap!.user.id))!;
    server(marked);
    await sync();
    const out = (await ops()).find((o) => o.entity === 'attendance' && o.op === 'UPDATE')!;
    expect(out).toMatchObject({ status: 'FAILED', lastErrorCode: 'DEPENDENCY_REFUSED' });
    useApp.setState({ online: true });
    const view = render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    const card = (await screen.findAllByTestId('op-FAILED')).find((c) => within(c).queryByTestId('op-check-out-marked-by-correction'))!;
    expect(within(card).getByTestId('op-check-out-marked-by-correction')).toHaveTextContent(
      tr('sync.checkOutMarkedByCorrection', { date: formatDate(date, i18n.language), time: formatTime(day.checkOutAt!, i18n.language) }),
    );
    expect(within(card).queryByTestId('op-dependency-refused')).toBeNull();
    expect(within(card).queryByTestId('discard-op')).toBeNull();
    expect(within(card).queryByTestId('retry-op')).toBeNull();
    fireEvent.press(within(card).getByTestId('op-request-correction'));
    const clock = (iso: string) => zonedParts(iso, zone())!.time;
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/attendance/correction/new', params: { date, kind: 'WRONG_TIME', in: clock(day.checkInAt!), inAt: day.checkInAt!, out: clock(day.checkOutAt!), outAt: day.checkOutAt! } });
    view.unmount();
    // L3: the correction is asked for — both cards say it waits, and do not offer a second one
    useApp.setState({ online: false });
    await actions.requestCorrection({ date, kind: 'WRONG_TIME', reasonCode: 'FORGOT_CHECK_IN', requestedCheckInAt: day.checkInAt!, requestedCheckOutAt: day.checkOutAt! });
    const again = render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    await waitFor(() => expect(screen.getAllByTestId('op-correction-waiting').length).toBeGreaterThanOrEqual(2));
    expect(screen.getAllByTestId('op-correction-waiting')[0]).toHaveTextContent(tr('sync.correctionWaitingSend', { date: formatDate(date, i18n.language) }));
    expect(screen.queryByTestId('op-request-correction')).toBeNull();
    again.unmount();
  });
  it('a check-out offered for removal says its time in the dialog, never "Check-out: Yes"', async () => {
    await actions.attendanceCheckOut(LOC);
    server((op) => (op.entity === 'attendance' && op.op === 'UPDATE' ? { operationId: op.operationId, status: 'REJECTED', error: { code: 'VALIDATION_FAILED', message: 'x', details: { issues: [{ path: 'payload.checkOut', code: 'INVALID' }] } } } : null));
    await sync();
    const out = (await ops()).find((o) => o.entity === 'attendance' && o.op === 'UPDATE')!;
    useApp.setState({ online: true });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const view = render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    const card = (await screen.findAllByTestId('op-FAILED')).find((c) => within(c).queryByText(new RegExp(tr('sync.op.UPDATE'))) && within(c).queryByTestId('discard-op'))!;
    fireEvent.press(within(card).getByTestId('discard-op'));
    const body = String(alert.mock.calls[0]![1]);
    expect(body).toContain(`${tr('sync.field.checkOut')}: `);
    expect(body).not.toContain(`${tr('sync.field.checkOut')}: ${tr('common.yes')}`);
    expect(body).toContain(formatTime(out.localChange!.checkOutAt as string, i18n.language));
    view.unmount();
  });
});

describe('L1 / L2: a refused record names its field and opens; grouped edits count once', () => {
  it('a customer refused for a field: "Check this field: Phone" and Open', async () => {
    const c = (await repos.customers.list())[0]!;
    await engine.enqueue({ entity: 'customer', entityId: c.id, op: 'UPDATE', payload: { phone: '12' }, baseVersion: c.version });
    const d = await getDb();
    await d.runAsync("UPDATE outbox SET status = 'FAILED', last_error_code = 'VALIDATION_FAILED', last_error_details = ? WHERE entity_id = ?", [JSON.stringify({ issues: [{ path: 'payload.phone', code: 'INVALID' }] }), c.id]);
    useApp.setState({ online: true });
    const view = render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    expect(await screen.findByTestId('op-refused-fields')).toHaveTextContent(tr('field.refusedFields', { count: 1, fields: tr('sync.field.phone') }));
    fireEvent.press(screen.getByTestId('op-open-record'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/customer/[id]', params: { id: c.id } });
    view.unmount();
  });
  it('three edits of a customer that left the list: one issue on the badge, as on the Issues tab', async () => {
    const c = (await repos.customers.list())[0]!;
    for (const name of ['a', 'b', 'c']) await engine.enqueue({ entity: 'customer', entityId: c.id, op: 'UPDATE', payload: { name }, baseVersion: c.version });
    const d = await getDb();
    await d.runAsync("UPDATE outbox SET status = 'FAILED', last_error_code = ?, last_error_details = ? WHERE entity_id = ?", [CUSTOMER_LEFT_SCOPE.code, JSON.stringify({ reason: CUSTOMER_LEFT_SCOPE.reason }), c.id]);
    // any outbox change recounts (the engine's own notice)
    await engine.enqueue({ entity: 'customer', entityId: 'nobody', op: 'UPDATE', payload: {}, baseVersion: 1 });
    await waitFor(() => expect(useApp.getState().counts.failed).toBe(1));
  });
});

describe('L4: the correction screen drops a message once its value changes', () => {
  it('a time message goes when a time is chosen, a reason message when a reason is chosen (checked again on Send)', async () => {
    useLocalSearchParams.mockReturnValue({ date: todayStr(), kind: 'MISSED_CHECK_IN' });
    const view = render(<CorrectionNew />);
    await act(async () => fireEvent.press(await screen.findByTestId('correction-submit')));
    expect(await screen.findByText(tr('correction.err.time'))).toBeTruthy();
    expect(screen.getByText(tr('correction.err.reason'))).toBeTruthy();
    fireEvent.press(screen.getByTestId('correction-in'));
    await act(async () => fireEvent.press(await screen.findByTestId('correction-time-picker-set')));
    expect(screen.queryByText(tr('correction.err.time'))).toBeNull();
    expect(screen.getByText(tr('correction.err.reason'))).toBeTruthy();
    const reasons = await screen.findAllByTestId(/^correction-reason-/);
    fireEvent.press(reasons[0]!);
    expect(screen.queryByText(tr('correction.err.reason'))).toBeNull();
    view.unmount();
  });
});

describe('L5: a point from before the day\'s check-in is not kept (the server would always drop it)', () => {
  it('the window starts at the check-in', () => {
    const from = Date.parse('2026-12-24T04:00:00Z');
    const s = (t: string) => ({ t, lat: 1, lng: 2, acc: 5, speed: null, heading: null, isMock: false, battery: null, provider: 'mock' as never });
    const { inside, outside } = splitByWindow([s('2026-12-24T03:59:30Z'), s('2026-12-24T04:00:00Z'), s('2026-12-24T04:05:00Z')], { active: true, until: null, from });
    expect(inside.map((x) => x.t)).toEqual(['2026-12-24T04:00:00Z', '2026-12-24T04:05:00Z']);
    expect(outside).toBe(1);
  });
});

describe('L6: an approval\'s record in words', () => {
  it('a period "from..to" reads as two dates; amounts by type are said when the caller can', () => {
    const t = ((k: string) => k) as never;
    const rows = recordSummary({ period: '2026-12-01..2026-12-23', byType: { TA_DA: 1200 } }, null, 'en', t, { entry: (_k, code, v) => `${code}=${String(v)}` });
    const by = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    expect(by.period).not.toContain('..');
    expect(by.period).toContain('–');
    expect(by.byType).toBe('TA_DA=1200');
  });
});

describe('H3.3: an entity record made offline is checked in the state the server will give it', () => {
  it('the state marked initial, else the first (as initialStateOf on the server)', () => {
    const st = (code: string, initial?: boolean) => ({ code, labels: { en: code }, category: 'OPEN', ...(initial ? { initial } : {}) });
    const wf = (states: ReturnType<typeof st>[]) => ({ key: 'w', version: 1, states, transitions: [] }) as never;
    expect(initialRecordState(wf([st('DRAFT'), st('NEW', true)]))).toBe('NEW');
    expect(initialRecordState(wf([st('DRAFT'), st('NEW')]))).toBe('DRAFT');
    expect(initialRecordState(null)).toBeNull();
  });
});

describe('L7 and team cards', () => {
  it('a call-to-action title may take two lines (never "New C…" at the largest text)', () => {
    render(<CtaBar icon="add" title="New claim" testID="cta" onPress={() => undefined} />);
    // H5 L5: two lines at normal sizes, four (and no icon) at the largest (Jest's window reports a large font scale)
    expect(screen.getByText('New claim').props.numberOfLines).toBeGreaterThanOrEqual(2);
  });
  it('at the normal text size the title has two lines and the icon stays', () => {
    mockFontScale.value = 1;
    try {
      const { UNSAFE_root } = render(<CtaBar icon="add" title="New claim" testID="cta-normal" onPress={() => undefined} />);
      expect(screen.getByTestId('cta-normal-title').props.numberOfLines).toBe(2);
      expect(UNSAFE_root.findAll((n) => n.props?.name === 'add' && n.props?.tone === 'hero').length).toBeGreaterThan(0);
    } finally {
      mockFontScale.value = null;
    }
  });
  it('"Last seen" and "Fake location" of an earlier day say the day; today\'s only the time', () => {
    const seen: { current: ReturnType<typeof useSeenText> | null } = { current: null };
    function Probe() {
      seen.current = useSeenText();
      return null;
    }
    render(<Probe />);
    const now = new Date().toISOString();
    const yesterday = new Date(Date.now() - 26 * 3_600_000).toISOString();
    const lang = i18n.language;
    expect(seen.current!.lastSeen(now)).toBe(tr('team.lastSeen', { time: formatTime(now, lang) }));
    expect(seen.current!.mock(now)).toBe(tr('team.mockLocation'));
    const day = formatDate(orgDayOf(zone(), new Date(yesterday)), lang);
    expect(seen.current!.lastSeen(yesterday)).toBe(tr('team.lastSeenOn', { date: day, time: formatTime(yesterday, lang) }));
    expect(seen.current!.mock(yesterday)).toBe(tr('team.mockLocationOn', { date: day }));
  });
});
