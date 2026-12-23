/**
 * PHASE10 N.9 / N.11 — pure logic of the evidence pipeline and the field screens: capture (mime / size / selfie /
 * storage refusals, EXIF-free re-encode, hash), read parsers (tolerant of extra / bad rows), task buckets + evidence
 * mirror of the server, expense hints / totals / actions, leave days / cancel, months, zoned instants, activity.
 */
import type { WorkflowDef } from '../core/api/contracts';
import { leaveDayList } from '../core/api/mockFieldwork';
import { CaptureRefused, captureMedia, checkAgainstPurpose, extOf, mimeAllowed } from '../core/media/capture';
import { createMockAdapters } from '../core/native/mocks';
import { DevicePermissionError } from '../core/native/types';
import { zonedInstant } from '../core/orgTime';
import { parseAttendanceHistory, parseCorrections, parseFilePurposes, parseMobileLeave, daySummarySchema, expenseItemsOf } from '../core/fieldwork/reads';
import {
  activityRows, calendarDays, canCancelLeave, claimActions, claimTotal, distanceAmount, earliestLeaveDay, itemHints, missingTaskEvidence,
  shiftMonth, sortTasks, syncInfoById, syncInfoOf, taskActionNeedsEvidence, taskActions, taskBucket,
} from '../core/fieldwork/views';
import type { OutboxOperation } from '../core/sync/types';

const op = (o: Partial<OutboxOperation>): OutboxOperation => ({
  operationId: 'o', seq: 1, entity: 'task', entityId: 't1', op: 'ACTION', action: null, payload: {}, baseVersion: 1, status: 'QUEUED', attempts: 0,
  nextAttemptAt: 0, clientTime: '2026-12-22T00:00:00.000Z', createdAt: 0, updatedAt: 0, ...o,
});

describe('capture pipeline (§2.3)', () => {
  const uuid = () => 'f-1';
  const now = () => new Date('2026-12-22T05:00:00.000Z');
  it('photo: re-encoded within the profile, stored under evidence/, hashed, parent + position kept', async () => {
    const n = createMockAdapters();
    const ref = await captureMedia({ purpose: 'TASK_EVIDENCE', source: 'camera', parentType: 'task', parentId: 't1', position: { lat: 1, lng: 2 } }, { native: n, uuid, now });
    expect(ref).toMatchObject({ id: 'f-1', purpose: 'TASK_EVIDENCE', mime: 'image/jpeg', localUri: 'bp-doc://evidence/f-1.jpg', parentType: 'task', parentId: 't1', lat: 1, lng: 2, capturedAt: '2026-12-22T05:00:00.000Z' });
    expect(ref!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(n.camera.calls[0]).toEqual({ source: 'camera', facing: 'back' });
    // Review M8: the camera / picker original (may carry EXIF GPS) is discarded once re-encoded and stored.
    expect(n.files.discarded).toHaveLength(1);
    expect(n.files.discarded[0]).not.toBe([...n.files.stored.values()][0]!.uri);
  });
  it('selfie: front camera; library refused (anti-spoof)', async () => {
    const n = createMockAdapters();
    await captureMedia({ purpose: 'ATTENDANCE_SELFIE', source: 'camera' }, { native: n, uuid });
    expect(n.camera.calls[0]!.facing).toBe('front');
    await expect(captureMedia({ purpose: 'ATTENDANCE_SELFIE', source: 'library' }, { native: n, uuid })).rejects.toMatchObject({ reason: 'SELFIE_CAMERA_ONLY' });
  });
  it('cancel → null; denied camera → DevicePermissionError', async () => {
    const n = createMockAdapters();
    n.camera.cancelNext();
    expect(await captureMedia({ purpose: 'VISIT_PHOTO', source: 'camera' }, { native: n, uuid })).toBeNull();
    n.permissions.set('camera', { state: 'blocked', canAskAgain: false });
    await expect(captureMedia({ purpose: 'VISIT_PHOTO', source: 'camera' }, { native: n, uuid })).rejects.toBeInstanceOf(DevicePermissionError);
  });
  it('documents keep their mime; refused by the cached purpose table (mime, size)', async () => {
    const n = createMockAdapters();
    const ref = await captureMedia({ purpose: 'EXPENSE_RECEIPT', source: 'document' }, { native: n, uuid, purposes: [{ key: 'EXPENSE_RECEIPT', allowedMime: ['image/*', 'application/pdf'], maxBytes: 1_000_000 }] });
    expect(ref).toMatchObject({ mime: 'application/pdf', localUri: expect.stringMatching(/\.pdf$/), fileName: 'receipt.pdf' });
    await expect(captureMedia({ purpose: 'EXPENSE_RECEIPT', source: 'document' }, { native: n, uuid, purposes: [{ key: 'EXPENSE_RECEIPT', allowedMime: ['image/*'], maxBytes: 0 }] })).rejects.toMatchObject({ reason: 'MIME_NOT_ALLOWED' });
    await expect(captureMedia({ purpose: 'EXPENSE_RECEIPT', source: 'document' }, { native: n, uuid, purposes: [{ key: 'EXPENSE_RECEIPT', allowedMime: [], maxBytes: 10 }] })).rejects.toMatchObject({ reason: 'TOO_LARGE' });
  });
  it('signature is a PNG, not re-encoded; storage failure → STORAGE', async () => {
    const n = createMockAdapters();
    expect(await captureMedia({ purpose: 'VISIT_SIGNATURE', source: 'signature' }, { native: n, uuid })).toMatchObject({ mime: 'image/png', localUri: expect.stringMatching(/\.png$/) });
    n.files.failNext = true;
    await expect(captureMedia({ purpose: 'VISIT_PHOTO', source: 'camera' }, { native: n, uuid })).rejects.toBeInstanceOf(CaptureRefused);
  });
  it('helpers', () => {
    expect(extOf('image/jpg')).toBe('jpg');
    expect(extOf('application/octet-stream', 'scan.TIFF')).toBe('tiff');
    expect(extOf('x/y')).toBe('bin');
    expect(mimeAllowed('image/png', ['image/*'])).toBe(true);
    expect(mimeAllowed('application/pdf', ['image/*'])).toBe(false);
    expect(mimeAllowed('anything', [])).toBe(true);
    expect(() => checkAgainstPurpose('VISIT_PHOTO', 'image/jpeg', 5, null)).not.toThrow();
  });
});

describe('read parsers (tolerant)', () => {
  it('drops bad rows, defaults missing fields, sorts history newest first', () => {
    expect(parseAttendanceHistory([{ id: 'a', date: '2026-12-01', version: 1 }, { id: 'b', date: '2026-12-03' }, { nope: 1 }, null]).map((d) => d.id)).toEqual(['b', 'a']);
    expect(parseCorrections([{ id: 'c', date: '2026-12-02', kind: 'WRONG_TIME', status: 'PENDING', extra: 1 }])[0]).toMatchObject({ id: 'c', remark: null, decidedByName: null });
    expect(parseFilePurposes([{ key: 'A', allowedMime: ['image/*'], maxBytes: 5 }, { key: 'S', systemOnly: true }, { key: '' }]).map((p) => p.key)).toEqual(['A']);
    expect(daySummarySchema.parse({ date: 'x', visits: 'bad' }).visits.planned).toBe(0);
    expect(expenseItemsOf({ items: [{ bad: true }] })).toEqual([]);
    expect(parseMobileLeave('nope')).toBeNull();
  });
});

describe('tasks', () => {
  const wf: WorkflowDef = {
    key: 'task', name: 'Task', states: [], transitions: [
      { from: 'OPEN', to: 'ACCEPTED', action: 'accept', permissions: ['task.record.execute'] },
      { from: 'ACCEPTED', to: 'IN_PROGRESS', action: 'start' },
      { from: 'IN_PROGRESS', to: 'SUBMITTED', action: 'submit', permissions: ['task.record.execute'] },
      { from: 'SUBMITTED', to: 'CLOSED', action: 'close', permissions: ['task.record.verify'] },
    ],
  } as unknown as WorkflowDef;
  const authz = { permissions: ['task.record.execute'], authzVersion: 2 } as never;
  it('buckets by the org day; done by category', () => {
    const dayOf = (iso: string) => iso.slice(0, 10);
    expect(taskBucket({ statusCategory: 'DONE', dueAt: null, overdue: false }, '2026-12-22', dayOf)).toBe('done');
    expect(taskBucket({ statusCategory: 'OPEN', dueAt: null, overdue: false }, '2026-12-22', dayOf)).toBe('noDue');
    expect(taskBucket({ statusCategory: 'OPEN', dueAt: '2026-12-21T10:00:00Z', overdue: false }, '2026-12-22', dayOf)).toBe('overdue');
    expect(taskBucket({ statusCategory: 'OPEN', dueAt: '2026-12-22T10:00:00Z', overdue: false }, '2026-12-22', dayOf)).toBe('today');
    expect(taskBucket({ statusCategory: 'OPEN', dueAt: '2026-12-30T10:00:00Z', overdue: true }, '2026-12-22', dayOf)).toBe('overdue');
    expect(taskBucket({ statusCategory: 'OPEN', dueAt: '2026-12-30T10:00:00Z', overdue: false }, '2026-12-22', dayOf)).toBe('upcoming');
    expect(sortTasks([{ dueAt: null, title: 'a' }, { dueAt: '2026-12-01', title: 'b' }]).map((t) => t.title)).toEqual(['b', 'a']);
  });
  it('actions from the workflow and the held permissions; manager decisions never shown', () => {
    expect(taskActions(wf, 'OPEN', authz).map((t) => t.action)).toEqual(['accept']);
    expect(taskActions(wf, 'ACCEPTED', authz).map((t) => t.action)).toEqual(['start']);
    expect(taskActions(wf, 'SUBMITTED', authz)).toEqual([]);
    expect(taskActions(undefined, 'OPEN', authz)).toEqual([]);
  });
  it('evidence: checked on submit (server default) or a transition that declares it', () => {
    expect(taskActionNeedsEvidence(wf, wf.transitions[2]!)).toBe(true);
    expect(taskActionNeedsEvidence(wf, wf.transitions[0]!)).toBe(false);
    expect(taskActionNeedsEvidence(wf, wf.transitions[3]!)).toBe(false);
    expect(taskActionNeedsEvidence(wf, { ...wf.transitions[3]!, evidence: { gps: true } } as never)).toBe(true);
  });
  it('missing evidence mirrors the server', () => {
    const rule = { photo: true, gps: true, comment: false, minPhotos: 2 };
    expect(missingTaskEvidence(rule, null, { photos: 1, gps: false, comment: '' })).toEqual(['photo', 'gps']);
    expect(missingTaskEvidence(rule, { reasonRequired: true } as never, { photos: 2, gps: true, comment: '  ' })).toEqual(['comment']);
    expect(missingTaskEvidence(null, null, { photos: 0, gps: false, comment: '' })).toEqual([]);
    expect(missingTaskEvidence({ photo: true, gps: false, comment: false, minPhotos: 0 }, null, { photos: 0, gps: false, comment: '' })).toEqual(['photo']);
  });
});

describe('sync state of a record', () => {
  it('worst status wins; pending action + local-only; synced ops ignored', () => {
    const info = syncInfoOf([op({ op: 'CREATE', status: 'QUEUED' }), op({ action: 'accept', status: 'FAILED', lastErrorCode: 'FORBIDDEN' }), op({ status: 'SYNCED', action: 'x' })]);
    expect(info).toMatchObject({ status: 'FAILED', pendingAction: 'accept', localOnly: true, lastErrorCode: 'FORBIDDEN', count: 2 });
    expect(syncInfoOf([])).toMatchObject({ status: null, count: 0, localOnly: false });
    const by = syncInfoById([op({ entityId: 'a' }), op({ entityId: 'b', status: 'CONFLICT' }), op({ entityId: 'c', status: 'SYNCED' })]);
    expect([...by.keys()].sort()).toEqual(['a', 'b']);
    expect(by.get('b')!.status).toBe('CONFLICT');
  });
});

describe('expenses', () => {
  const ta = { typeCode: 'TA_DA', labels: {}, distanceBased: true, receiptRequired: false, policyCode: 'T', period: 'PER_DAY', capAmount: 600, ratePerKm: 4, receiptRequiredAbove: null, distanceTolerancePct: 10 } as never;
  const meals = { typeCode: 'M', labels: {}, distanceBased: false, receiptRequired: false, policyCode: 'M', period: 'PER_MONTH', capAmount: 100, ratePerKm: null, receiptRequiredAbove: 200, distanceTolerancePct: null } as never;
  it('hints: over cap (item / day only), receipt above a threshold, distance', () => {
    expect(itemHints({ amount: 700, distanceKm: null, receiptFileIds: [] }, ta)).toEqual(['OVER_CAP', 'DISTANCE_REQUIRED']);
    expect(itemHints({ amount: 250, distanceKm: null, receiptFileIds: [] }, meals)).toEqual(['RECEIPT_NEEDED']);
    expect(itemHints({ amount: 250, distanceKm: null, receiptFileIds: ['r'] }, meals)).toEqual([]);
    expect(itemHints({ amount: 1, distanceKm: null, receiptFileIds: [] }, undefined)).toEqual([]);
  });
  it('distance amount, totals, actions (server list first, phone entity limits)', () => {
    expect(distanceAmount(18.4, 4)).toBe(73.6);
    expect(distanceAmount(-1, 4)).toBeNull();
    expect(distanceAmount(5, null)).toBeNull();
    expect(claimTotal([{ amount: 0.1 }, { amount: 0.2 }, { amount: Number.NaN }])).toBe(0.3);
    const wf = { transitions: [{ from: 'DRAFT', action: 'submit' }, { from: 'DRAFT', action: 'withdraw' }, { from: 'SUBMITTED', action: 'approve' }] } as never;
    expect(claimActions([], wf, 'DRAFT', ['submit', 'withdraw'])).toEqual(['submit', 'withdraw']);
    expect(claimActions([{ action: 'withdraw' }, { action: 'approve' }], wf, 'DRAFT', ['submit', 'withdraw'])).toEqual(['withdraw']);
    expect(claimActions([], wf, 'SUBMITTED', ['submit', 'withdraw'])).toEqual([]);
  });
});

describe('leave + attendance', () => {
  it('calendar days, backdate, cancel rule', () => {
    expect(calendarDays('2026-12-30', '2027-01-02')).toBe(4);
    expect(calendarDays('2026-12-30', '2026-12-29')).toBe(0);
    expect(earliestLeaveDay('2027-01-02', 3)).toBe('2026-12-30');
    expect(earliestLeaveDay('2027-01-02', -1)).toBe('2027-01-02');
    expect(canCancelLeave({ status: 'PENDING', fromDate: '2026-12-01' }, '2026-12-22', ['PENDING'], ['APPROVED'])).toBe(true);
    expect(canCancelLeave({ status: 'APPROVED', fromDate: '2026-12-23' }, '2026-12-22', ['PENDING'], ['APPROVED'])).toBe(true);
    expect(canCancelLeave({ status: 'APPROVED', fromDate: '2026-12-22' }, '2026-12-22', ['PENDING'], ['APPROVED'])).toBe(false);
    expect(canCancelLeave({ status: 'REJECTED', fromDate: '2027-01-01' }, '2026-12-22', ['PENDING'], ['APPROVED'])).toBe(false);
  });
  it('mock leave days: Sunday off, halves (preview and CREATE share it)', () => {
    // 2026-12-26 Sat, 27 Sun, 28 Mon
    expect(leaveDayList({ fromDate: '2026-12-26', toDate: '2026-12-28', fromHalf: 'SECOND', toHalf: null })).toEqual([{ date: '2026-12-26', amount: 0.5 }, { date: '2026-12-28', amount: 1 }]);
  });
  it('months and org-zone instants', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
    expect(zonedInstant('2026-12-22', '09:30', 'Asia/Kolkata')).toBe('2026-12-22T04:00:00.000Z');
    expect(zonedInstant('2026-12-22', '09:30', 'UTC')).toBe('2026-12-22T09:30:00.000Z');
  });
});

describe('activity history', () => {
  it('last 30 days, newest first', () => {
    const now = 100 * 86_400_000;
    const rows = activityRows([op({ operationId: 'old', createdAt: now - 31 * 86_400_000 }), op({ operationId: 'a', createdAt: now - 1000, status: 'SYNCED' }), op({ operationId: 'b', createdAt: now - 10, entity: 'leave_request', op: 'CREATE' })], now);
    expect(rows.map((r) => r.id)).toEqual(['b', 'a']);
    expect(rows[0]).toMatchObject({ entity: 'leave_request', op: 'CREATE', action: null });
  });
});
