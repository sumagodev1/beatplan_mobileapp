/**
 * Phase 9 simulator run (test-results/phase9): H2 upload PUT, H3 visit completion (requirements warning, never "done"
 * before the server took it), M1 refusals (issues object, too-short text, remove instead of retry), M2 no HTTP cache,
 * M3 evidence wipe, L1 approval titles / rows, L3 visit sync titles, L4 org 12 / 24 h.
 */
import { createHttpClient, type HttpContext } from '../core/api/http';
import { ApiError } from '../core/api/types';
import { describeError, validationIssues } from '../core/api/errorText';
import { resolveUploadUrl, verifyPutResponse, type PutResponse } from '../core/fieldwork/uploadPut';
import { FileUploadQueue, MemoryFileRefStore, type FileTransport } from '../core/fieldwork/files';
import { completionWarnings, visitRequirementsFor, visitRequirementsOf, withTransitionForm, type BootstrapVisitRules } from '../core/fieldwork/visitRequirements';
import { CORRECTION_KINDS } from '../core/fieldwork/ops';
import { planFieldChange } from '../core/fieldwork/records';
import { taskRecordSchema } from '../core/fieldwork/contract';
import { availableActions, nextStateFor } from '../core/workflow/workflow';
import { dayProgress, visitPhase } from '../core/visitProgress';
import { canDiscard, retryUseless } from '../core/sync/refusals';
import type { OutboxOperation } from '../core/sync/types';
import { CACHE_TEMP_DIRS, deleteTempSource, isOwnFile, sweepEvidence, wipeEvidenceFiles, type LocalFs } from '../core/fieldwork/localFiles';
import { approvalFactParts, hasFacts, readableApprovalTitle } from '../core/approvals';
import { isIdRow, recordSummary } from '../ui/forms/recordSummary';
import { opTitle } from '../ui/syncGroups';
import { formatDateTime, formatMoney, setOrgFormat } from '../i18n';
import { demoBootstrap } from '../core/api/mockData';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() }, useFocusEffect: jest.fn(), useLocalSearchParams: jest.fn(() => ({})) }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('../config/env', () => ({
  env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 },
}));

const put = (status: number, body = '', headers: Record<string, string> = {}): PutResponse => ({
  status, ok: status >= 200 && status < 300, headers: { get: (n) => headers[n.toLowerCase()] ?? null }, text: async () => body,
});

describe('H2: upload PUT', () => {
  it('a relative link goes to the API host, an absolute one as given', () => {
    expect(resolveUploadUrl('/api/v1/files/blob/tok', 'http://192.168.1.5:3000/api/v1')).toBe('http://192.168.1.5:3000/api/v1/files/blob/tok');
    expect(resolveUploadUrl('files/blob/tok', 'https://api.example.com/api/v1/')).toBe('https://api.example.com/api/v1/files/blob/tok');
    expect(resolveUploadUrl('https://s3.example.com/b/k?sig=1', 'http://x/api/v1')).toBe('https://s3.example.com/b/k?sig=1');
  });
  it('accepts the documented answers: local blob 200 empty / JSON, object store 2xx + ETag', async () => {
    await expect(verifyPutResponse(put(200))).resolves.toBeUndefined();
    await expect(verifyPutResponse(put(204))).resolves.toBeUndefined();
    await expect(verifyPutResponse(put(200, '{"success":true,"data":null}'))).resolves.toBeUndefined();
    await expect(verifyPutResponse(put(200, '<xml/>', { etag: '"abc"' }))).resolves.toBeUndefined();
  });
  it('a dev-server page or manifest with 200 is a retryable failure, never "uploaded"', async () => {
    await expect(verifyPutResponse(put(200, '<!DOCTYPE html><html></html>', { 'content-type': 'text/html' }))).rejects.toMatchObject({ retryable: true, details: { reason: 'UPLOAD_NOT_STORED' } });
    await expect(verifyPutResponse(put(200, JSON.stringify({ runtimeVersion: '1', launchAsset: {} }), { 'content-type': 'application/json' }))).rejects.toMatchObject({ retryable: true });
    await expect(verifyPutResponse(put(200, 'OK done'))).rejects.toMatchObject({ retryable: true });
    await expect(verifyPutResponse(put(503))).rejects.toMatchObject({ retryable: true });
    await expect(verifyPutResponse(put(403))).rejects.toMatchObject({ code: 'VALIDATION_FAILED', retryable: false });
  });
  it('the queue keeps the file pending (backoff) when the PUT was not stored', async () => {
    const store = new MemoryFileRefStore();
    const t: FileTransport = {
      presign: async (b) => ({ fileId: b.fileId!, method: 'PUT', url: '/api/v1/files/blob/t', headers: {}, expiresAt: '', maxBytes: 1e9, status: 'PENDING_UPLOAD' }),
      put: async () => verifyPutResponse(put(200, '<html></html>', { 'content-type': 'text/html' })),
      complete: jest.fn(async (id) => ({ id, purpose: 'VISIT_PHOTO', status: 'READY', flags: [] })),
      get: async () => ({ status: 'READY' }),
    };
    const q = new FileUploadQueue({ store, transport: t, parentSynced: async () => true, uuid: () => 'u', now: () => 1_000, jitter: () => 1 });
    await q.add({ id: 'f1', purpose: 'VISIT_PHOTO', localUri: 'file:///f1', mime: 'image/jpeg', sizeBytes: 1, sha256: 'a'.repeat(64) });
    expect(await q.run()).toMatchObject({ uploaded: 0, retrying: 1 });
    expect((await store.get('f1'))?.status).toBe('PENDING_UPLOAD');
    expect(t.complete).not.toHaveBeenCalled();
  });
});

describe('H3a: visit completion requirements from the bootstrap', () => {
  it('policy + purpose metadata; nothing invented when the bootstrap has none', () => {
    expect(visitRequirementsOf({ minDurationMin: 5, photoRequired: true, shortDurationAction: 'FLAG' })).toEqual({ minDurationMin: 5, photoMin: 1, signatureRequired: false, shortDurationAction: 'FLAG', evidenceMissingAction: 'BLOCK', form: null, outcomeRequired: false });
    expect(visitRequirementsOf({ minDurationMinutes: 7 }).minDurationMin).toBe(7);
    expect(visitRequirementsOf({ minDurationMin: 5, photoRequired: true }, { photoMin: 2, minDurationMin: 10, signatureRequired: true })).toMatchObject({ minDurationMin: 10, photoMin: 2, signatureRequired: true });
    expect(visitRequirementsOf(undefined)).toEqual({ minDurationMin: null, photoMin: 0, signatureRequired: false, shortDurationAction: 'BLOCK', evidenceMissingAction: 'BLOCK', form: null, outcomeRequired: false });
  });
  it('warns before submitting: too short (BLOCK vs FLAG), photo, signature', () => {
    const now = Date.parse('2026-12-22T10:03:00Z');
    const req = visitRequirementsOf({ minDurationMin: 5, photoRequired: true, signatureRequired: true });
    expect(completionWarnings(req, { checkInAt: '2026-12-22T10:00:00Z', now, photos: 0, signature: false })).toEqual([
      { key: 'visit.warn.short', params: { minutes: 3, required: 5 }, blocking: true },
      { key: 'visit.warn.photo', params: { count: 1 }, blocking: true },
      { key: 'visit.warn.signature', blocking: true },
    ]);
    const flag = visitRequirementsOf({ minDurationMin: 5, shortDurationAction: 'FLAG' });
    expect(completionWarnings(flag, { checkInAt: '2026-12-22T10:00:00Z', now, photos: 0, signature: false })).toEqual([{ key: 'visit.warn.shortFlag', params: { minutes: 3, required: 5 }, blocking: false }]);
    expect(completionWarnings(req, { checkInAt: '2026-12-22T09:00:00Z', now, photos: 1, signature: true })).toEqual([]);
  });
  it('the mock bootstrap carries the visit policy', () => {
    expect(visitRequirementsOf(demoBootstrap.policy?.visit).minDurationMin).toBe(2);
  });
});

describe('H3b: a visit is done only once the server took it', () => {
  it('completed locally: waiting while queued, refused when FAILED / CONFLICT, done when synced', () => {
    expect(visitPhase(demoBootstrap, { status: 'COMPLETED', syncStatus: 'QUEUED' })).toBe('waiting');
    expect(visitPhase(demoBootstrap, { status: 'COMPLETED', syncStatus: 'SYNCING' })).toBe('waiting');
    expect(visitPhase(demoBootstrap, { status: 'COMPLETED', syncStatus: 'FAILED' })).toBe('refused');
    expect(visitPhase(demoBootstrap, { status: 'COMPLETED', syncStatus: 'CONFLICT' })).toBe('refused');
    expect(visitPhase(demoBootstrap, { status: 'COMPLETED', syncStatus: 'SYNCED' })).toBe('done');
    expect(visitPhase(demoBootstrap, { status: 'IN_PROGRESS', syncStatus: 'FAILED' })).toBe('open');
    expect(dayProgress(demoBootstrap, [{ status: 'COMPLETED', syncStatus: 'SYNCED' }, { status: 'COMPLETED', syncStatus: 'QUEUED' }, { status: 'COMPLETED', syncStatus: 'FAILED' }])).toEqual({ done: 1, closed: 0, waiting: 1, refused: 1, open: 0, total: 3 });
  });
});

const op = (over: Partial<OutboxOperation>): OutboxOperation => ({
  operationId: 'o1', seq: 1, entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'complete', payload: { status: 'COMPLETED' },
  baseVersion: 1, dependsOn: null, status: 'FAILED', attempts: 1, nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1,
  resolution: null, lastErrorCode: null, lastErrorMessage: null, lastErrorDetails: null, ...over,
} as OutboxOperation);

describe('M1: refusals', () => {
  it('validationIssues reads a list and an { issues } object (push results)', () => {
    const list = [{ path: 'payload', code: 'MIN_DURATION', params: { minutes: 3, required: 5 } }];
    expect(validationIssues(new ApiError('VALIDATION_FAILED', '', false, list))).toEqual(list);
    expect(validationIssues(new ApiError('VALIDATION_FAILED', '', false, { issues: list }))).toEqual(list);
    expect(validationIssues(new ApiError('VALIDATION_FAILED', '', false, { issues: 'x' }))).toEqual([]);
  });
  it('too short: "lasted X min; minimum Y min" from issue params or details.actualMinutes / minMinutes', () => {
    expect(describeError(new ApiError('VALIDATION_FAILED', '', false, { issues: [{ path: 'payload', code: 'MIN_DURATION', params: { minutes: 3.6, required: 5 } }] }))).toEqual({ key: 'errors.field.MIN_DURATION_n', params: { minutes: 3, required: 5 } });
    expect(describeError(new ApiError('VALIDATION_FAILED', '', false, { actualMinutes: 2, minMinutes: 10, issues: [{ path: 'payload', code: 'MIN_DURATION' }] }))).toEqual({ key: 'errors.field.MIN_DURATION_n', params: { minutes: 2, required: 10 } });
    expect((en as { errors: { field: Record<string, string> } }).errors.field.MIN_DURATION_n).toMatch(/minimum is \{\{required\}\} min/);
  });
  it('permanent refusals: no Retry, Remove offered; own flows keep their buttons', () => {
    for (const code of ['VALIDATION_FAILED', 'INVALID_TRANSITION', 'DUPLICATE', 'EVIDENCE_REQUIRED']) {
      expect(retryUseless(op({ lastErrorCode: code }))).toBe(true);
      expect(canDiscard(op({ lastErrorCode: code }))).toBe(true);
    }
    expect(retryUseless(op({ lastErrorCode: 'FORBIDDEN' }))).toBe(false);
    expect(canDiscard(op({ lastErrorCode: 'DUPLICATE_SUSPECTED' }))).toBe(false);
    expect(retryUseless(op({ status: 'QUEUED', lastErrorCode: 'VALIDATION_FAILED' }))).toBe(false);
  });
});

describe('M2: API answers never go to the OS HTTP cache', () => {
  it('every request says no-store', async () => {
    const f = jest.fn(async () => ({ status: 200, json: async () => ({ success: true, data: 1, meta: {} }) }) as unknown as Response);
    const ctx: HttpContext = {
      baseUrl: 'https://api', platform: 'ios', appVersion: '1', buildNumber: 1, getOrgCode: () => null, getDeviceId: () => null, getAccessToken: () => 't',
      refresh: async () => ({ rejected: true, code: 'UNAUTHENTICATED' }), onBlocked: jest.fn(), uuid: () => 'r', fetchImpl: f as unknown as typeof fetch,
    };
    await createHttpClient(ctx).request('/auth/x', { method: 'POST', body: {} });
    const init = (f.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.cache).toBe('no-store');
    expect((init.headers as Record<string, string>)['Cache-Control']).toBe('no-store');
    expect((init.headers as Record<string, string>).Pragma).toBe('no-cache');
  });
});

describe('M3: evidence wipe', () => {
  it('own files + both evidence folders; never outside the app; failures counted, never thrown', () => {
    const calls: string[] = [];
    const fs: LocalFs = {
      roots: () => ['file:///D/', 'file:///C/'],
      deleteDirectory: (r, n) => void calls.push(`${r}/${n}`),
      emptyDirectory: (r, n) => void calls.push(`empty ${r}${n ? `/${n}` : ''}`),
      deleteFile: (u) => {
        if (u.endsWith('bad.jpg')) throw new Error('locked');
        calls.push(u);
      },
    };
    expect(wipeEvidenceFiles(fs, ['file:///D/evidence/a.jpg', 'file:///C/x/b.jpg', 'file:///D/bad.jpg', 'content://media/1', 'file:///other/c.jpg', 'file:///D/../etc'])).toBe(1);
    // Review M8: the cache folders other modules write temporary copies to go too.
    expect(calls).toEqual(['file:///D/evidence/a.jpg', 'file:///C/x/b.jpg', 'document/evidence', ...CACHE_TEMP_DIRS.map((d) => `empty cache/${d}`), 'empty cache', 'cache/map-tiles', 'empty tmp']);
    expect(CACHE_TEMP_DIRS).toEqual(expect.arrayContaining(['ImagePicker', 'ImageManipulator', 'DocumentPicker', 'evidence']));
    expect(isOwnFile('file:///D/a', ['file:///D'])).toBe(true);
    expect(isOwnFile('file:///Dx/a', ['file:///D'])).toBe(false);
  });
});

describe('review M8: evidence bytes are cleaned up', () => {
  const fsWith = (files: string[]) => {
    const gone: string[] = [];
    const fs: LocalFs = {
      roots: () => ['file:///D/', 'file:///C/'],
      deleteDirectory: () => undefined,
      emptyDirectory: () => undefined,
      deleteFile: (u) => void gone.push(u),
      listDirectory: (r, n) => (r === 'document' && n === 'evidence' ? files : []),
    };
    return { fs, gone };
  };
  it('sweep: files nothing refers to are removed; referenced ones stay', () => {
    const { fs, gone } = fsWith(['file:///D/evidence/a.jpg', 'file:///D/evidence/b.jpg', 'file:///D/evidence/c.png']);
    expect(sweepEvidence(fs, ['file:///D/evidence/b.jpg'])).toBe(2);
    expect(gone).toEqual(['file:///D/evidence/a.jpg', 'file:///D/evidence/c.png']);
  });
  it('a capture\'s temporary source is deleted only when it is in our cache', () => {
    const { fs, gone } = fsWith([]);
    expect(deleteTempSource(fs, 'file:///C/ImageManipulator/x.jpg', 'file:///D/evidence/x.jpg')).toBe(true);
    expect(deleteTempSource(fs, 'content://media/external/1', 'file:///D/evidence/y.jpg')).toBe(false);
    expect(deleteTempSource(fs, 'file:///D/evidence/z.jpg', 'file:///D/evidence/z.jpg')).toBe(false);
    expect(deleteTempSource(fs, 'file:///D/other/z.jpg', '')).toBe(false); // documents are never a temp source
    expect(gone).toEqual(['file:///C/ImageManipulator/x.jpg']);
  });
});

describe('L1: approvals', () => {
  const f = { date: (d: string) => d.split('-').reverse().join('/'), leaveType: (c: string) => (c === 'CASUAL' ? 'Casual' : null) };
  it('title: leave type label and days in the org format', () => {
    // sim run 2 L8: a one-day range is one day; a code without a master on the phone is a word, never raw
    expect(readableApprovalTitle('Rahul Patil · CASUAL · 2026-12-29–2026-12-29', 'leave_request', f)).toBe('Rahul Patil · Casual · 29/12/2026');
    expect(readableApprovalTitle('CASUAL · 2026-12-30–2026-12-31', 'leave_request', f)).toBe('Casual · 30/12/2026–31/12/2026');
    expect(readableApprovalTitle('CLM-2026-DEMO01 · Rahul Patil', 'expense_claim', f)).toBe('CLM-2026-DEMO01 · Rahul Patil');
    expect(readableApprovalTitle('X · SICK_LEAVE · 2026-01-02', 'leave_request', f)).toBe('X · Sick leave · 02/01/2026');
  });
  it('record rows: no user ids; the caller hides / relabels / reformats', () => {
    const t = ((k: string) => k) as never;
    const rows = recordSummary({ userId: 'u-1', ownerUserId: 'x', approverId: 'a', ref: '3f2b8c1e-1111-4222-8333-944445555666', typeCode: 'CASUAL', amount: 1, days: 1 }, null, 'en', t, {
      hide: (k) => k === 'amount', label: (k) => (k === 'typeCode' ? 'Leave type' : null), value: (k, v) => (k === 'typeCode' ? `L:${String(v)}` : null),
    });
    expect(rows.map((r) => [r.key, r.label, r.value])).toEqual([['days', 'Days', '1'], ['typeCode', 'Leave type', 'L:CASUAL']]);
    expect(isIdRow('customerId', 'x')).toBe(true);
    expect(isIdRow('name', 'Shree')).toBe(false);
  });
  it('core record types have their own words in every language; money in its currency', () => {
    for (const loc of [en, hi, mr] as unknown as { approvals: { coreEntity: Record<string, string>; field: Record<string, string> } }[]) {
      for (const k of ['leave_request', 'expense_claim', 'attendance_correction']) expect(loc.approvals.coreEntity[k]).toBeTruthy();
      expect(loc.approvals.field.typeCode).toBeTruthy();
    }
    expect(formatMoney(5400, 'INR', 'en')).toMatch(/5,400/);
    expect(formatMoney(12, 'XXQ', 'en')).toMatch(/12/);
  });
});

describe('L3: visit sync cards name the outlet', () => {
  it('"Outlet · what happened"', () => {
    const d = { statusLabel: (s: unknown) => (s === 'COMPLETED' ? 'Completed' : String(s)), opLabel: 'Check in', entityLabel: 'Visit', date: '22 Dec', t: (k: string) => k };
    expect(opTitle(op({}), { ...d, recordName: 'Shree Stores' })).toBe('Shree Stores · Completed');
    expect(opTitle(op({ payload: {}, action: 'check_in' }), { ...d, recordName: 'Shree Stores' })).toBe('Shree Stores · Check in');
    expect(opTitle(op({}), { ...d, recordName: null })).toBe('Completed');
  });
});

describe('L4: times follow the organization 12 / 24 h setting', () => {
  afterAll(() => setOrgFormat(null));
  it('24 h org → no AM / PM; 12 h org → AM / PM', () => {
    setOrgFormat({ dateFormat: 'DD/MM/YYYY', timeFormat: 'HH:mm' });
    expect(formatDateTime('2026-12-22T13:24:00', 'en')).not.toMatch(/[AP]M/i);
    setOrgFormat({ dateFormat: 'DD/MM/YYYY', timeFormat: 'hh:mm A' });
    expect(formatDateTime('2026-12-22T13:24:00', 'en')).toMatch(/PM/i);
  });
});

describe('backend 115cb33 alignment', () => {
  const rules: BootstrapVisitRules = {
    minDurationMin: 5, shortDurationAction: 'FLAG', photoRequired: false, signatureRequired: true, evidenceMissingAction: 'FLAG',
    purposes: [{ code: 'SURVEY', photoMin: 2, signatureRequired: false, formRequired: false, formKey: null, outcomeRequired: false, minDurationMin: 15 }, { code: 'ORDER', photoMin: null, signatureRequired: null, formRequired: false, formKey: null, outcomeRequired: true, minDurationMin: null }],
  };
  it('bootstrap visitRules win over policy visit.* / master metadata; purpose rule nulls fall back to the policy values', () => {
    const fallback = { policy: { minDurationMin: 99, photoRequired: true }, purposeMetadata: { photoMin: 9 } };
    expect(visitRequirementsFor(rules, 'SURVEY', fallback)).toEqual({ minDurationMin: 15, photoMin: 2, signatureRequired: false, shortDurationAction: 'FLAG', evidenceMissingAction: 'FLAG', form: null, outcomeRequired: false });
    expect(visitRequirementsFor(rules, 'ORDER', fallback)).toEqual({ minDurationMin: 5, photoMin: 0, signatureRequired: true, shortDurationAction: 'FLAG', evidenceMissingAction: 'FLAG', form: null, outcomeRequired: true });
    expect(visitRequirementsFor(rules, null, fallback).minDurationMin).toBe(5);
    // older server / cached bootstrap: the previous reading
    expect(visitRequirementsFor(undefined, 'SURVEY', fallback)).toMatchObject({ minDurationMin: 99, photoMin: 9 });
    expect(visitRequirementsFor(demoBootstrap.visitRules, 'SURVEY', { policy: undefined }).photoMin).toBe(1);
  });
  it('P10-B1: the purpose form (key + required) comes from visitRules, else the purpose metadata; a transition evidence.form makes it required', () => {
    const withForm: BootstrapVisitRules = { ...rules, purposes: [{ code: 'SURVEY', photoMin: null, signatureRequired: null, formRequired: true, formKey: 'shop_audit', outcomeRequired: false, minDurationMin: null }, { code: 'ORDER', photoMin: null, signatureRequired: null, formRequired: false, formKey: 'visit_order', outcomeRequired: false, minDurationMin: null }] };
    expect(visitRequirementsFor(withForm, 'SURVEY', { policy: undefined }).form).toEqual({ key: 'shop_audit', required: true });
    expect(visitRequirementsFor(withForm, 'ORDER', { policy: undefined }).form).toEqual({ key: 'visit_order', required: false });
    expect(visitRequirementsFor(withForm, 'COLLECTION', { policy: undefined }).form).toBeNull();
    // older server: master metadata (as visit-execution's purposeRuleOf reads it)
    expect(visitRequirementsFor(undefined, 'SURVEY', { policy: {}, purposeMetadata: { formKey: 'shop_audit', formRequired: true } }).form).toEqual({ key: 'shop_audit', required: true });
    expect(visitRequirementsFor(undefined, 'SURVEY', { policy: {}, purposeMetadata: { formKey: '  ' } }).form).toBeNull();
    const optional = visitRequirementsFor(withForm, 'ORDER', { policy: undefined });
    expect(withTransitionForm(optional, 'other_form').form).toEqual({ key: 'visit_order', required: true });
    expect(withTransitionForm(visitRequirementsFor(withForm, 'COLLECTION', { policy: undefined }), 'site_check').form).toEqual({ key: 'site_check', required: true });
    expect(withTransitionForm(optional, null)).toBe(optional);
  });
  it('MIN_DURATION params { minMinutes, actualMinutes } (older { minutes, required } still read)', () => {
    const e = new ApiError('VALIDATION_FAILED', '', false, { issues: [{ path: 'payload', code: 'MIN_DURATION', params: { minMinutes: 10, actualMinutes: 4.2 } }] });
    expect(describeError(e)).toEqual({ key: 'errors.field.MIN_DURATION_n', params: { minutes: 4, required: 10 } });
  });
  it('approval facts: master labels, org dates, days, correction kind words; none → null', () => {
    const fmt = {
      date: (d: string) => d.split('-').reverse().join('/'), dateTime: (d: string) => `@${d}`, t: (k: string, o?: Record<string, unknown>) => `${k}${o ? JSON.stringify(o) : ''}`,
      master: (l: string, c: string) => (l === 'leave_type' && c === 'CASUAL' ? 'Casual' : null),
    };
    const none = { leaveTypeCode: null, from: null, to: null, date: null, days: null, kindCode: null, reasonCode: null, categoryCode: null, purposeCode: null, dueAt: null, number: null };
    expect(approvalFactParts({ ...none, leaveTypeCode: 'CASUAL', from: '2026-12-29', to: '2026-12-29', days: 1 }, fmt)).toEqual(['Casual', '29/12/2026', 'approvals.facts.days{"count":1}']);
    expect(approvalFactParts({ ...none, number: 'CLM-1', categoryCode: 'NEW_CAT' }, fmt)).toEqual(['CLM-1', 'common.unknownCode']);
    expect(approvalFactParts({ ...none, from: '2026-12-01', to: '2026-12-03' }, fmt)).toEqual(['approvals.facts.range{"from":"01/12/2026","to":"03/12/2026"}']);
    expect(approvalFactParts({ ...none, kindCode: 'WRONG_TIME', date: '2026-12-20' }, fmt)[0]).toMatch(/^approvals\.facts\.kind\.WRONG_TIME/);
    expect(hasFacts(none)).toBe(false);
    expect(hasFacts(null)).toBe(false);
    for (const loc of [en, hi, mr] as unknown as { approvals: { facts: { kind: Record<string, string> } } }[]) expect(Object.keys(loc.approvals.facts.kind).sort()).toEqual([...CORRECTION_KINDS].sort());
  });
  it('task escalate: a self transition in the workflow; a pulled task with escalation history is stored as sent', () => {
    const wf = { states: [{ code: 'OPEN', category: 'OPEN', labels: {} }], transitions: [{ from: 'OPEN', to: 'OPEN', action: 'escalate', labels: { en: 'Escalate' } }] } as never;
    expect(availableActions(wf, 'OPEN')).toContain('escalate');
    expect(nextStateFor(wf, 'OPEN', 'escalate')).toBe('OPEN');
    const record = { id: 't1', version: 3, status: 'OPEN', history: [{ kind: 'TRANSITION', action: 'escalate', fromState: 'OPEN', toState: 'OPEN', data: { escalatedTo: 'u-9', level: 2 } }] };
    expect(planFieldChange('tasks', { id: 't1', entity: 'task', version: 3, record } as never, false)).toEqual({ kind: 'upsert', row: { entity: 'task', id: 't1', dataset: 'tasks', version: 3, record } });
    expect(taskRecordSchema.parse(record)).toMatchObject({ id: 't1', status: 'OPEN', version: 3 });
  });
});
