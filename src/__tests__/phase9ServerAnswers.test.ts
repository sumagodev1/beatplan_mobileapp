/**
 * PHASE9 §11.12 (backend review pass 5d4d376): the new server answers on the phone — attendance DATE_MISMATCH /
 * DAY_CLOSED (needs an attendance correction), DUPLICATE for a reused operation id, files held while their module is
 * off (MODULE_NOT_ENABLED), readable record flags, deviceTime always sent, `productive` never computed or sent.
 */
import { ApiError } from '../core/api/types';
import { attendanceDayOf, describeError, FIELD_REASONS } from '../core/api/errorText';
import { createMockApi } from '../core/api/mockApi';
import { createMockFieldwork } from '../core/api/mockFieldwork';
import { SEED_LOCATION_DISCLOSURE_VERSION } from '../core/authz';
import { alreadyOnServer, canDiscard, correctionNeeded } from '../core/sync/refusals';
import { CUSTOMER_LEFT_SCOPE, type OutboxOperation, type PushRequestItem } from '../core/sync/types';
import { FileUploadQueue, fileCounts, isHeldFile, MemoryFileRefStore, type FileTransport } from '../core/fieldwork/files';
import { flagsOf, isKnownFlag, RECORD_FLAGS } from '../core/fieldwork/flags';
import { VISIT_ACTION_WIRE_KEYS, VISIT_CREATE_WIRE_KEYS } from '../core/fieldwork/visitWire';
import { createLiveApi } from '../core/api/liveApi';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';

const op = (over: Partial<OutboxOperation>): OutboxOperation => ({
  operationId: 'o1', seq: 1, entity: 'attendance', entityId: 'a1', op: 'CREATE', action: null, payload: { date: '2026-12-20' },
  baseVersion: null, dependsOn: null, status: 'FAILED', attempts: 1, nextAttemptAt: 0, clientTime: '2026-12-20T10:00:00Z',
  createdAt: 1, updatedAt: 1, resolution: null, lastErrorCode: null, lastErrorMessage: null, lastErrorDetails: null, ...over,
} as OutboxOperation);

describe('error texts: DATE_MISMATCH / DAY_CLOSED tell the user to file a correction', () => {
  it('maps both reasons (with the day when the server names it)', () => {
    expect(FIELD_REASONS).toEqual(expect.arrayContaining(['DATE_MISMATCH', 'DAY_CLOSED']));
    const mismatch = new ApiError('VALIDATION_FAILED', '', false, { reason: 'DATE_MISMATCH', recordedDate: '2026-12-21', issues: [{ path: 'date', code: 'DATE_MISMATCH' }] });
    expect(describeError(mismatch)).toEqual({ key: 'errors.field.DATE_MISMATCH_date', params: { date: '2026-12-21' } });
    expect(describeError(new ApiError('VALIDATION_FAILED', '', false, { reason: 'DATE_MISMATCH' }))).toEqual({ key: 'errors.field.DATE_MISMATCH' });
    expect(describeError(new ApiError('INVALID_TRANSITION', '', false, { reason: 'DAY_CLOSED', dayId: 'd1', date: '2026-12-19' }))).toEqual({ key: 'errors.field.DAY_CLOSED_date', params: { date: '2026-12-19' } });
    expect(describeError(new ApiError('INVALID_TRANSITION', '', false, { reason: 'DAY_CLOSED' }))).toEqual({ key: 'errors.field.DAY_CLOSED' });
  });
  it('typed details (cf7d310): date / recordedDate / recordedAt read as strings only', () => {
    expect(attendanceDayOf({ details: { date: '2026-12-19', recordedDate: '2026-12-20', recordedAt: '2026-12-20T04:00:00.000Z' } })).toEqual({ date: '2026-12-19', recordedDate: '2026-12-20', recordedAt: '2026-12-20T04:00:00.000Z' });
    expect(attendanceDayOf({ details: { date: 5, recordedDate: '' } })).toEqual({ date: undefined, recordedDate: undefined, recordedAt: undefined });
    expect(attendanceDayOf({ details: null })).toEqual({ date: undefined, recordedDate: undefined, recordedAt: undefined });
  });
  it('every new text exists in en / hi / mr and says "correction"', () => {
    for (const loc of [en, hi, mr] as unknown as Record<string, Record<string, Record<string, string>>>[]) {
      for (const k of ['DATE_MISMATCH', 'DATE_MISMATCH_date', 'DAY_CLOSED', 'DAY_CLOSED_date']) expect(loc.errors!.field![k]).toBeTruthy();
      for (const k of ['correctionHelp', 'correctionHelp_date', 'alreadyOnServer', 'discardUnsendableBody']) expect(loc.sync![k]).toBeTruthy();
    }
    expect((en as { errors: { field: Record<string, string> } }).errors.field.DAY_CLOSED_date).toMatch(/correction/);
  });
});

describe('refusals a retry never fixes', () => {
  it('correctionNeeded: FAILED DATE_MISMATCH / DAY_CLOSED, with the day to correct', () => {
    expect(correctionNeeded(op({ lastErrorCode: 'INVALID_TRANSITION', lastErrorDetails: { reason: 'DAY_CLOSED', date: '2026-12-19' } }))).toEqual({ reason: 'DAY_CLOSED', date: '2026-12-19' });
    expect(correctionNeeded(op({ lastErrorCode: 'VALIDATION_FAILED', lastErrorDetails: { reason: 'DATE_MISMATCH', recordedDate: '2026-12-21' } }))).toEqual({ reason: 'DATE_MISMATCH', date: '2026-12-20' });
    expect(correctionNeeded(op({ status: 'QUEUED', lastErrorDetails: { reason: 'DAY_CLOSED' } }))).toBeNull();
    expect(correctionNeeded(op({ lastErrorCode: 'VALIDATION_FAILED', lastErrorDetails: { reason: 'OTHER' } }))).toBeNull();
  });
  it('alreadyOnServer: FAILED DUPLICATE only; canDiscard covers left-scope, correction and duplicate', () => {
    // Simulator round 4 H1: an attendance check-in refused DUPLICATE is NOT "already on the server" (see
    // sim4CheckInPlaceholder.test.ts); every other record keeps the rule.
    const rec = { entity: 'customer' } as const;
    expect(alreadyOnServer(op({ ...rec, lastErrorCode: 'DUPLICATE' }))).toBe(true);
    expect(alreadyOnServer(op({ ...rec, lastErrorCode: 'DUPLICATE', status: 'QUEUED' }))).toBe(false);
    expect(alreadyOnServer(op({ ...rec, lastErrorCode: 'DUPLICATE_SUSPECTED' }))).toBe(false);
    expect(canDiscard(op({ ...rec, lastErrorCode: 'DUPLICATE' }))).toBe(true);
    expect(alreadyOnServer(op({ lastErrorCode: 'DUPLICATE' }))).toBe(false);
    expect(canDiscard(op({ lastErrorCode: 'DUPLICATE' }))).toBe(false);
    expect(canDiscard(op({ lastErrorCode: 'DUPLICATE', lastErrorDetails: { reason: 'ALREADY_CHECKED_IN', date: '2026-12-20' } }))).toBe(true);
    expect(canDiscard(op({ lastErrorCode: 'INVALID_TRANSITION', lastErrorDetails: { reason: 'DAY_CLOSED' } }))).toBe(true);
    expect(canDiscard(op({ lastErrorCode: CUSTOMER_LEFT_SCOPE.code, lastErrorDetails: { reason: CUSTOMER_LEFT_SCOPE.reason } }))).toBe(true);
    // Simulator run M1: any refused op may be removed, except those with their own flow; never one still queued.
    expect(canDiscard(op({ lastErrorCode: 'VALIDATION_FAILED', lastErrorDetails: { reason: 'X' } }))).toBe(true);
    expect(canDiscard(op({ lastErrorCode: 'DUPLICATE_SUSPECTED' }))).toBe(false);
    expect(canDiscard(op({ lastErrorCode: 'DEPENDENCY_MISSING' }))).toBe(false);
    expect(canDiscard(op({ status: 'QUEUED', lastErrorCode: 'NETWORK_ERROR' }))).toBe(false);
  });
});

describe('files: MODULE_NOT_ENABLED holds the file (never FAILED)', () => {
  it('held in PENDING_UPLOAD with backoff, counted as waiting / held; uploads once the module is back', async () => {
    const store = new MemoryFileRefStore();
    let off = true;
    const t: FileTransport = {
      async presign(body) {
        if (off) throw new ApiError('MODULE_NOT_ENABLED', 'off', false, { module: 'visits' }, 403);
        return { fileId: body.fileId!, method: 'PUT', url: 'mock://x', headers: {}, expiresAt: '', maxBytes: 1e9, status: 'PENDING_UPLOAD' };
      },
      async put() {},
      async complete(id) {
        return { id, purpose: 'VISIT_PHOTO', status: 'READY', flags: [] };
      },
      async get() {
        return { status: 'READY' };
      },
    };
    const q = new FileUploadQueue({ store, transport: t, parentSynced: async () => true, uuid: () => 'u', now: () => 1_000, jitter: () => 1 });
    await q.add({ id: 'f1', purpose: 'VISIT_PHOTO', localUri: 'file:///f1', mime: 'image/jpeg', sizeBytes: 1, sha256: 'a'.repeat(64), parentType: 'visit', parentId: 'v1' });
    const r = await q.run();
    expect(r).toMatchObject({ waiting: 1, failed: 0, retrying: 0 });
    const f = (await store.get('f1'))!;
    expect(f.status).toBe('PENDING_UPLOAD');
    expect(isHeldFile(f)).toBe(true);
    expect(f.nextAttemptAt).toBeGreaterThan(1_000);
    expect(fileCounts(await store.listAll())).toEqual({ pending: 1, failed: 0, missing: 0, held: 1 });
    off = false;
    expect((await q.run({ force: true })).uploaded).toBe(1);
    expect(fileCounts(await store.listAll())).toEqual({ pending: 0, failed: 0, missing: 0, held: 0 });
  });
  it('held text in every language (plural)', () => {
    for (const loc of [en, hi, mr] as unknown as { files: Record<string, string> }[]) {
      expect(loc.files.heldModule_one).toBeTruthy();
      expect(loc.files.heldModule_other).toContain('{{count}}');
    }
  });
});

describe('record flags: readable labels, shown only', () => {
  it('§11.12 flags are known and labelled in en / hi / mr', () => {
    for (const f of ['SHORT_DURATION', 'EVIDENCE_MISSING', 'FOLLOW_UP_DATE_ADJUSTED', 'CLOCK_SKEW', 'AUTO_CHECKOUT_CAPPED', 'NO_DEVICE_TIME']) expect(isKnownFlag(f)).toBe(true);
    for (const loc of [en, hi, mr] as { flags: Record<string, string> }[]) {
      for (const f of RECORD_FLAGS) expect(loc.flags[f]).toBeTruthy();
      expect(Object.keys(loc.flags).sort()).toEqual([...RECORD_FLAGS, 'OTHER'].sort());
    }
  });
  it('flagsOf: strings only, unique, server order', () => {
    expect(flagsOf({ flags: ['CLOCK_SKEW', 3, 'CLOCK_SKEW', '', 'NEW_FLAG'] })).toEqual(['CLOCK_SKEW', 'NEW_FLAG']);
    expect(flagsOf(null)).toEqual([]);
    expect(flagsOf({ flags: 'x' })).toEqual([]);
  });
});

describe('server wins: productive is never computed or sent (OUTCOME_OR_TASK is the server\'s rule)', () => {
  it('no visit wire key carries productive', () => {
    expect(VISIT_ACTION_WIRE_KEYS as string[]).not.toContain('productive');
    expect(VISIT_CREATE_WIRE_KEYS as string[]).not.toContain('productive');
  });
});

describe('NO_DEVICE_TIME: the live push always carries deviceTime', () => {
  it('POST /mobile/sync/push body has deviceTime', async () => {
    const bodies: Record<string, unknown>[] = [];
    const http = { request: jest.fn(async (_p: string, o: { body?: Record<string, unknown> }) => { if (o?.body) bodies.push(o.body); return { results: [] }; }) };
    const api = createLiveApi(http as never, () => 'k');
    await api.syncPush([], { deviceTime: '2026-12-22T10:00:00.000Z' });
    expect(bodies[0]).toMatchObject({ operations: [], deviceTime: '2026-12-22T10:00:00.000Z' });
  });
});

function kvMem(seed: Record<string, string> = {}) {
  const m = new Map<string, string>(Object.entries(seed));
  return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v), removeItem: async (k: string) => void m.delete(k) };
}
const localIso = (y: number, mo: number, d: number, h = 10) => new Date(y, mo - 1, d, h).toISOString();

describe('mock server mirrors §11.12', () => {
  async function mock(seedState?: unknown) {
    const kv = kvMem(seedState ? { 'mock-server-state-v2': JSON.stringify(seedState) } : {});
    const api = createMockApi({ kv, platform: 'android', buildNumber: 5, isOnline: () => true, today: () => '2026-12-22', latencyMs: 0 });
    await api.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? 't1' });
    let n = 0;
    const push = async (item: Omit<PushRequestItem, 'operationId' | 'clientTime'> & { operationId?: string }, deviceTime: string | null = '2026-12-22T10:00:00.000Z') =>
      (await api.syncPush([{ operationId: `op-${++n}`, clientTime: new Date().toISOString(), ...item }], deviceTime ? { deviceTime } : undefined)).results[0]!;
    return { api, push };
  }
  const checkIn = (id: string, date: string, at: string) => ({ entity: 'attendance' as const, entityId: id, op: 'CREATE' as const, payload: { id, date, checkInAt: at }, baseVersion: null });

  it('DATE_MISMATCH: the check-in time is on another day', async () => {
    const { push } = await mock();
    const r = await push(checkIn('a1', '2026-12-20', localIso(2026, 12, 21)));
    expect(r).toMatchObject({ status: 'REJECTED', error: { code: 'VALIDATION_FAILED', details: { reason: 'DATE_MISMATCH', recordedDate: '2026-12-21' } } });
  });
  it('DAY_CLOSED: a past day the server closed (day close / leave) is never replaced', async () => {
    const state = { seq: 1, records: { customer: {}, visit: {}, attendance: { closed: { id: 'closed', date: '2026-12-19', source: 'JOB', statusCode: 'ABSENT', version: 1, _seq: 1 } } }, processed: {} };
    const { push } = await mock(state);
    const r = await push(checkIn('a2', '2026-12-19', localIso(2026, 12, 19)));
    expect(r).toMatchObject({ status: 'REJECTED', error: { code: 'INVALID_TRANSITION', details: { reason: 'DAY_CLOSED', dayId: 'closed', date: '2026-12-19' } } });
  });
  it('NO_DEVICE_TIME flag when the push has no deviceTime', async () => {
    const { push } = await mock();
    const ok = await push(checkIn('a3', '2026-12-21', localIso(2026, 12, 21)));
    expect(ok.status).toBe('ACCEPTED');
    expect((ok.serverRecord as { flags?: string[] }).flags).toBeUndefined();
    const flagged = await push(checkIn('a4', '2026-12-20', localIso(2026, 12, 20)), null);
    expect((flagged.serverRecord as { flags?: string[] }).flags).toEqual(['NO_DEVICE_TIME']);
  });
  it('DUPLICATE: an operation id another user already used; own repeat stays DUPLICATE_ALREADY_PROCESSED', async () => {
    const prior = { operationId: 'used', status: 'ACCEPTED', serverVersion: 1 };
    const state = { seq: 0, records: { customer: {}, visit: {}, attendance: {} }, processed: { used: prior, mine: { ...prior, operationId: 'mine' } }, processedBy: { used: 'someone-else' } };
    const { push } = await mock(state);
    expect(await push({ ...checkIn('a5', '2026-12-21', localIso(2026, 12, 21)), operationId: 'used' })).toEqual({ operationId: 'used', status: 'REJECTED', error: { code: 'DUPLICATE', message: 'Record already exists' } });
    expect((await push({ ...checkIn('a6', '2026-12-21', localIso(2026, 12, 21)), operationId: 'mine' })).status).toBe('DUPLICATE_ALREADY_PROCESSED');
  });
  it('files: presign for a parent whose module is off → 403 MODULE_NOT_ENABLED', async () => {
    const kv = kvMem();
    const m = createMockFieldwork({
      kv: kv as never, now: () => Date.parse('2026-12-22T10:00:00Z'), today: () => '2026-12-22',
      user: async () => ({ id: 'u-1', name: 'Demo', permissions: [] }), modules: async () => ['attendance'],
      disclosureVersion: async () => 'v1', acceptPhase4Disclosure: async () => undefined, gpsPolicy: () => ({}),
    });
    const body = { fileId: 'f1', purpose: 'VISIT_PHOTO' as const, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64), parent: { type: 'visit' as const, id: 'v1' } };
    await expect(m.presignUpload(body)).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED' });
  });
});
