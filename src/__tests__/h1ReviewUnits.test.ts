/**
 * Code review H1 — the rules on their own: what waits for the day's check-in and what goes again after it (#1,
 * core/sync/dayCheckIn.ts), the engine's waits and "once" bookkeeping on the memory store, which days' points stay on
 * the phone (#6, core/tracking/holds.ts) and a check-in refused MARKED_BY_CORRECTION (#5, core/sync/refusals.ts).
 */
import { attendanceRefused, checkInToken, checkInWaitedFor, dayCovering, needsDayCheckIn, NO_ATTENDANCE_RULE, requeueAfterCheckIn, type ServerDay } from '../core/sync/dayCheckIn';
import { canDiscard, checkInFinal, correctionPrefill, isFinalRefusal, rekeyableCheckIn, retryUseless } from '../core/sync/refusals';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import { SyncEngine } from '../core/sync/syncEngine';
import type { OutboxOperation, PushRequestItem, PushResult } from '../core/sync/types';
import { correctionState, trackingHolds } from '../core/tracking/holds';

const IN = '2026-12-24T04:00:00.000Z';
const later = (min: number) => new Date(Date.parse(IN) + min * 60_000).toISOString();
let seq = 0;
const op = (o: Partial<OutboxOperation>): OutboxOperation => ({
  operationId: `op-${++seq}`, seq, entity: 'visit', entityId: 'v', op: 'ACTION', action: null, payload: {}, baseVersion: null, dependsOn: null, status: 'QUEUED',
  attempts: 0, nextAttemptAt: 0, clientTime: later(10), createdAt: 0, updatedAt: 0, resolution: null, lastErrorCode: null, lastErrorDetails: null, ...o,
} as OutboxOperation);
const checkIn = (o: Partial<OutboxOperation> = {}) => op({ entity: 'attendance', entityId: 'day', op: 'CREATE', payload: { id: 'day', date: '2026-12-24', checkInAt: IN }, clientTime: IN, ...o });
const refusedAR = (o: Partial<OutboxOperation> = {}) => op({ status: 'FAILED', lastErrorCode: 'FORBIDDEN', lastErrorDetails: { reason: 'ATTENDANCE_REQUIRED', permanent: true }, payload: { status: 'IN_PROGRESS' }, action: 'check_in', ...o });
const SERVER_DAY: ServerDay = { id: 'srv', checkInAt: IN, checkOutAt: null };

describe('#1 dayCheckIn rules', () => {
  it('needsDayCheckIn: a visit op into a state of work only', () => {
    const work = (s: string) => s === 'IN_PROGRESS';
    expect(needsDayCheckIn({ entity: 'visit', payload: { status: 'IN_PROGRESS' } }, work)).toBe(true);
    expect(needsDayCheckIn({ entity: 'visit', payload: { status: 'DONE' } }, work)).toBe(false);
    expect(needsDayCheckIn({ entity: 'task', payload: { status: 'IN_PROGRESS' } }, work)).toBe(false);
  });
  it('checkInWaitedFor: the latest unsent check-in recorded before the op; none once sent or when later', () => {
    const a = checkIn();
    const v = op({ payload: { status: 'IN_PROGRESS' } });
    expect(checkInWaitedFor(v, [a, v])).toBe(a.operationId);
    expect(checkInWaitedFor(v, [{ ...a, status: 'SYNCED' }, v])).toBeNull();
    expect(checkInWaitedFor({ ...v, clientTime: later(-5) }, [a])).toBeNull();
    const b = checkIn({ entityId: 'day2', payload: { id: 'day2', date: '2026-12-24', checkInAt: later(5) } });
    expect(checkInWaitedFor(v, [a, b])).toBe(b.operationId);
  });
  it('dayCovering: the server rule (checked in before, not checked out before)', () => {
    expect(dayCovering([SERVER_DAY], later(1))).toBe(SERVER_DAY);
    expect(dayCovering([SERVER_DAY], later(-1))).toBeNull();
    expect(dayCovering([{ ...SERVER_DAY, checkOutAt: later(5) }], later(6))).toBeNull();
  });
  it('requeue: the refused op and the ops that followed it, in a chain, with the check-in named', () => {
    const ci = refusedAR();
    const done = op({ action: 'complete', status: 'FAILED', lastErrorCode: 'INVALID_TRANSITION' });
    const other = op({ entityId: 'w', action: 'complete', status: 'FAILED', lastErrorCode: 'INVALID_TRANSITION' }); // another visit: not a follower
    const plan = requeueAfterCheckIn([ci, done, other], [SERVER_DAY], true);
    expect(plan.map((p) => p.operationId)).toEqual([ci.operationId, done.operationId]);
    expect(plan[0]!.patch).toMatchObject({ status: 'QUEUED', lastErrorCode: null, lastErrorDetails: { retriedFor: checkInToken(SERVER_DAY) } });
    expect(plan[1]!.patch).toMatchObject({ status: 'QUEUED', dependsOn: ci.operationId });
  });
  it('requeue: never without a day covering the op; never twice for the same check-in; again for a corrected time', () => {
    const ci = refusedAR();
    expect(requeueAfterCheckIn([ci], [], true)).toEqual([]);
    expect(requeueAfterCheckIn([ci], [{ ...SERVER_DAY, checkInAt: later(20) }], true)).toEqual([]);
    const once = refusedAR({ lastErrorDetails: { reason: 'ATTENDANCE_REQUIRED', retriedFor: checkInToken(SERVER_DAY) } });
    expect(requeueAfterCheckIn([once], [SERVER_DAY], true)).toEqual([]);
    expect(requeueAfterCheckIn([once], [{ ...SERVER_DAY, checkInAt: later(-30) }], true)).toHaveLength(1);
    // re-check P4: a corrected check-out is a new day too
    const onceOut = refusedAR({ lastErrorDetails: { reason: 'DAY_CHECKED_OUT', retriedFor: checkInToken({ ...SERVER_DAY, checkOutAt: later(5) }) } });
    expect(requeueAfterCheckIn([onceOut], [{ ...SERVER_DAY, checkOutAt: later(5) }], true)).toEqual([]);
    expect(requeueAfterCheckIn([onceOut], [{ ...SERVER_DAY, checkOutAt: later(60) }], true)).toHaveLength(1);
  });
  it('requeue: a follower refused for another reason ends the chain', () => {
    const ci = refusedAR();
    const odd = op({ action: 'complete', status: 'FAILED', lastErrorCode: 'EVIDENCE_REQUIRED' });
    expect(requeueAfterCheckIn([ci, odd], [SERVER_DAY], true).map((p) => p.operationId)).toEqual([ci.operationId]);
  });
  it('requeue: a visit op an older build held on a check-in refused for good — with the day, or at once without the rule', () => {
    const dead = checkIn({ status: 'FAILED', lastErrorCode: 'INVALID_TRANSITION', lastErrorDetails: { reason: 'DAY_CLOSED' } });
    const held = op({ status: 'FAILED', lastErrorCode: 'DEPENDENCY_REFUSED', dependsOn: dead.operationId, payload: { status: 'IN_PROGRESS' } });
    expect(requeueAfterCheckIn([dead, held], [], true)).toEqual([]);
    expect(requeueAfterCheckIn([dead, held], [SERVER_DAY], true)[0]!.patch).toMatchObject({ status: 'QUEUED', dependsOn: null });
    expect(requeueAfterCheckIn([dead, held], [], false)[0]!.patch.lastErrorDetails).toEqual({ retriedFor: NO_ATTENDANCE_RULE });
  });
});

/** The reviewer's proof (scratchpad/proof4/run.mjs) on the engine with the app's rules for #1. */
describe('#1 the engine with the app\'s rules (memory store)', () => {
  function world(firstAnswer: 'RETRY' | 'DUP' | null) {
    const day = { in: null as string | null };
    const visits: Record<string, string> = {};
    let first = true;
    const log: string[] = [];
    const store = new MemoryOutboxStore();
    let n = 0;
    let clock = Date.parse(IN);
    const one = (o: PushRequestItem): PushResult => {
      const ok = (v = 1): PushResult => ({ operationId: o.operationId, status: 'ACCEPTED', serverVersion: v, serverRecord: { id: o.entityId, version: v } });
      const no = (code: string, details?: Record<string, unknown>, status: PushResult['status'] = 'REJECTED'): PushResult => ({ operationId: o.operationId, status, error: { code, message: code, details } });
      if (o.entity === 'attendance' && o.op === 'CREATE') {
        if (first && firstAnswer) {
          first = false;
          return firstAnswer === 'RETRY' ? no('INTERNAL_ERROR', undefined, 'RETRYABLE_FAILURE') : no('DUPLICATE');
        }
        day.in = o.entityId;
        return ok();
      }
      if (o.op === 'CREATE') return (visits[o.entityId] = 'UNPLANNED'), ok();
      if (o.action === 'check_in') return day.in ? ((visits[o.entityId] = 'IN_PROGRESS'), ok(2)) : no('FORBIDDEN', { reason: 'ATTENDANCE_REQUIRED', permanent: true });
      return visits[o.entityId] === 'IN_PROGRESS' ? ((visits[o.entityId] = 'DONE'), ok(3)) : no('INVALID_TRANSITION');
    };
    const e = new SyncEngine({
      store, uuid: () => `id${++n}`, now: () => clock, jitter: () => 0.5, cursors: new MemoryCursorStore(),
      applier: { async onAccepted() {}, async applyServerRecord() {}, async applyChanges() {}, async resetDataset() {} },
      isFinalRefusal, rekeyOnDuplicate: rekeyableCheckIn,
      alsoWaitsFor: (o, all) => (needsDayCheckIn(o, (s) => s === 'IN_PROGRESS') ? checkInWaitedFor(o, all) : null),
      holdsFollowers: (o) => attendanceRefused(o),
      transport: {
        async push(ops) {
          return ops.map((o) => {
            const r = one(o);
            log.push(`${o.entity} ${o.action ?? o.op} -> ${r.status}`);
            return r;
          });
        },
        async pull() {
          return { changes: [], nextCursor: '', hasMore: false, resetRequired: false };
        },
      },
    });
    return { e, store, visits, log, tick: () => (clock += 3_600_000) };
  }
  async function visitCase(answer: 'RETRY' | 'DUP' | null) {
    const w = world(answer);
    await w.e.enqueue({ entity: 'attendance', entityId: 'A', op: 'CREATE', payload: { id: 'A', date: '2026-12-24', checkInAt: IN }, baseVersion: null, clientTime: IN });
    const c = await w.e.enqueue({ entity: 'visit', entityId: 'V', op: 'CREATE', payload: { customerId: 'c1', status: 'UNPLANNED' }, baseVersion: null, clientTime: later(5) });
    await w.e.enqueue({ entity: 'visit', entityId: 'V', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS' }, baseVersion: null, dependsOn: c.operationId, clientTime: later(10) });
    await w.e.enqueue({ entity: 'visit', entityId: 'V', op: 'ACTION', action: 'complete', payload: { status: 'DONE' }, baseVersion: null, dependsOn: c.operationId, clientTime: later(20) });
    for (let i = 0; i < 4; i++) {
      await w.e.syncNow({ pull: false });
      w.tick();
    }
    return w;
  }
  it.each([['RETRYABLE_FAILURE once', 'RETRY'], ['DUPLICATE once, then a new id', 'DUP'], ['no problem', null]] as const)('check-in answered %s: the visit is completed', async (_n, a) => {
    const w = await visitCase(a);
    expect(w.visits.V).toBe('DONE');
    expect((await w.store.listAll()).every((o) => o.status === 'SYNCED')).toBe(true);
    expect(w.log.filter((l) => l.includes('REJECTED'))).toEqual(a === 'DUP' ? ['attendance CREATE -> REJECTED'] : []);
  });
  it('without the rules (the reviewer\'s run): the visit is refused for good — the case the fix closes', async () => {
    const w = world('RETRY');
    (w.e as unknown as { deps: Record<string, unknown> }).deps.alsoWaitsFor = undefined;
    await w.e.enqueue({ entity: 'attendance', entityId: 'A', op: 'CREATE', payload: { id: 'A', date: '2026-12-24', checkInAt: IN }, baseVersion: null, clientTime: IN });
    const c = await w.e.enqueue({ entity: 'visit', entityId: 'V', op: 'CREATE', payload: { status: 'UNPLANNED' }, baseVersion: null });
    await w.e.enqueue({ entity: 'visit', entityId: 'V', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS' }, baseVersion: null, dependsOn: c.operationId, clientTime: later(10) });
    await w.e.enqueue({ entity: 'visit', entityId: 'V', op: 'ACTION', action: 'complete', payload: { status: 'DONE' }, baseVersion: null, dependsOn: c.operationId, clientTime: later(20) });
    await w.e.syncNow({ pull: false });
    expect(w.log).toContain('visit check_in -> REJECTED');
    // …but even then the completion is held on it (never sent to be refused INVALID_TRANSITION)
    expect(w.log).not.toContain('visit complete -> REJECTED');
    const done = (await w.store.listAll()).find((o) => o.action === 'complete')!;
    expect(done).toMatchObject({ status: 'FAILED', lastErrorCode: 'DEPENDENCY_REFUSED' });
  });
  it('requeue gives NEW operation ids, keeps the chain, and keeps `retriedFor` across a refusal and a temporary error', async () => {
    const w = world(null);
    const a = await w.e.enqueue({ entity: 'visit', entityId: 'V', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS' }, baseVersion: null });
    const b = await w.e.enqueue({ entity: 'visit', entityId: 'V', op: 'ACTION', action: 'complete', payload: { status: 'DONE' }, baseVersion: null });
    await w.store.update(a.operationId, { status: 'FAILED', lastErrorCode: 'FORBIDDEN', lastErrorDetails: { reason: 'ATTENDANCE_REQUIRED' } });
    await w.store.update(b.operationId, { status: 'FAILED', lastErrorCode: 'INVALID_TRANSITION' });
    const plan = requeueAfterCheckIn(await w.store.listAll(), [{ ...SERVER_DAY, checkInAt: later(-60) }], true);
    expect(await w.e.requeue(plan)).toBe(2);
    const [x, y] = (await w.store.listAll()).sort((p, q) => p.seq - q.seq);
    expect([x!.operationId, y!.operationId]).not.toContain(a.operationId);
    expect(y!.dependsOn).toBe(x!.operationId);
    expect(x!.lastErrorDetails).toEqual({ retriedFor: checkInToken({ ...SERVER_DAY, checkInAt: later(-60) }) });
    // the server still says no (this world's day has no check-in): refused again, still naming the check-in it was
    // retried for — so the same check-in never queues it again (no loop); the completion is held on it
    await w.e.syncNow({ pull: false });
    const after = (await w.store.listAll()).sort((p, q) => p.seq - q.seq);
    expect(after[0]).toMatchObject({ status: 'FAILED', lastErrorCode: 'FORBIDDEN', lastErrorDetails: { reason: 'ATTENDANCE_REQUIRED', retriedFor: checkInToken({ ...SERVER_DAY, checkInAt: later(-60) }) } });
    expect(after[1]).toMatchObject({ status: 'FAILED', lastErrorCode: 'DEPENDENCY_REFUSED', dependsOn: after[0]!.operationId });
    expect(w.log).toEqual(['visit check_in -> REJECTED']);
    expect(requeueAfterCheckIn(after, [{ ...SERVER_DAY, checkInAt: later(-60) }], true)).toEqual([]);
  });
  it('a temporary error on a re-sent op keeps `retriedFor`', async () => {
    const w = world(null);
    const a = await w.e.enqueue({ entity: 'attendance', entityId: 'A', op: 'CREATE', payload: { id: 'A', checkInAt: IN }, baseVersion: null });
    await w.store.update(a.operationId, { lastErrorDetails: { retriedFor: 'x' } });
    (w.e as unknown as { deps: { transport: { push: () => Promise<PushResult[]> } } }).deps.transport.push = async () => [{ operationId: a.operationId, status: 'RETRYABLE_FAILURE', error: { code: 'INTERNAL_ERROR', message: 'x' } }];
    await w.e.syncNow({ pull: false });
    expect((await w.store.get(a.operationId))!.lastErrorDetails).toEqual({ retriedFor: 'x' });
  });
});

describe('#5 a check-in refused MARKED_BY_CORRECTION', () => {
  const marked = checkIn({ status: 'FAILED', lastErrorCode: 'DUPLICATE', lastErrorDetails: { reason: 'MARKED_BY_CORRECTION', date: '2026-12-24', dayId: 'srv' } });
  it('final (no Retry, no re-key), never removable', () => {
    expect(checkInFinal(marked)).toBe(true);
    expect(retryUseless(marked)).toBe(true);
    expect(rekeyableCheckIn(marked)).toBe(false);
    expect(canDiscard(marked)).toBe(false);
  });
  it('correctionPrefill: the date, the kind and the phone\'s times', () => {
    const clock = (iso: string) => iso.slice(11, 16);
    expect(correctionPrefill(marked, null, clock)).toEqual({ date: '2026-12-24', kind: 'MISSED_CHECK_IN', in: '04:00', out: null });
    expect(correctionPrefill(marked, later(480), clock)).toEqual({ date: '2026-12-24', kind: 'WRONG_TIME', in: '04:00', out: '12:00' });
    expect(correctionPrefill({ payload: {}, lastErrorDetails: null }, null, clock)).toBeNull();
  });
});

describe('#6 which days\' points stay on the phone', () => {
  const NONE: ReadonlySet<string> = new Set();
  const c = (status: string | null, date = '2026-12-24', givesCheckIn = true) => ({ date, status, givesCheckIn });
  const NOW = Date.parse(later(60));
  const closed = (o: Partial<OutboxOperation> = {}) => checkIn({ status: 'FAILED', lastErrorCode: 'INVALID_TRANSITION', lastErrorDetails: { reason: 'DAY_CLOSED', date: '2026-12-24' }, ...o });
  it('a check-in still on the phone: held from its check-in, open-ended, up to the retention', () => {
    expect(trackingHolds([checkIn()], [], NONE, 90, NOW)).toEqual([{ date: '2026-12-24', from: IN, until: null, reason: 'CHECK_IN', expiresAt: Date.parse(IN) + 90 * 86_400_000 }]);
    expect(trackingHolds([checkIn()], [], NONE, null, NOW)[0]!.expiresAt).toBe(Date.parse(IN) + 90 * 86_400_000);
    expect(trackingHolds([checkIn()], [], NONE, 1, Date.parse(IN) + 86_400_000)).toEqual([]);
  });
  it('accepted, or refused for good with the server\'s own check-in: not held', () => {
    expect(trackingHolds([checkIn({ status: 'SYNCED' })], [], NONE, 90, NOW)).toEqual([]);
    expect(trackingHolds([checkIn({ status: 'FAILED', lastErrorCode: 'DUPLICATE', lastErrorDetails: { reason: 'ALREADY_CHECKED_IN' } })], [], NONE, 90, NOW)).toEqual([]);
  });
  // third column: a new request still allowed (H5 R1: a rejection releases nothing then); fourth: the window is over
  // (review of f098e13 (2): held only while a request with a time is on its way)
  it.each([
    ['no correction yet (possible)', [], 'CORRECTION', null],
    ['a correction pending', [c('PENDING')], 'CORRECTION', 'CORRECTION'],
    ['a correction not sent yet (no status)', [c(null)], 'CORRECTION', 'CORRECTION'],
    ['a correction approved, its day not pulled yet (re-check P2: APPROVED alone proves nothing)', [c('APPROVED')], 'CORRECTION', 'CORRECTION'],
    ['only an approved correction WITHOUT times (a day marked present: no interval)', [c('APPROVED', '2026-12-24', false)], 'CORRECTION', null],
    ['the correction rejected', [c('REJECTED')], 'CORRECTION', null],
    ['the correction cancelled', [c('CANCELLED')], 'CORRECTION', null],
    ['one rejected, another pending', [c('REJECTED'), c('PENDING')], 'CORRECTION', 'CORRECTION'],
    ['a correction for another day', [c('REJECTED', '2026-12-23')], 'CORRECTION', null],
  ] as const)('refused for good, needs a correction — %s', (_n, corrections, open, over) => {
    expect(trackingHolds([closed()], corrections, NONE, 90, NOW).map((x) => x.reason)).toEqual(open ? [open] : []);
    expect(trackingHolds([closed()], corrections, NONE, 90, NOW, () => true).map((x) => x.reason)).toEqual(open ? [open] : []);
    expect(trackingHolds([closed()], corrections, NONE, 90, NOW, () => false).map((x) => x.reason)).toEqual(over ? [over] : []);
  });
  it('re-check P2: released once the server has the day with a check-in (the attendance pull brings it), whatever the corrections say', () => {
    const day = new Set(['2026-12-24']);
    expect(trackingHolds([closed()], [c('PENDING')], day, 90, NOW)).toEqual([]);
    expect(trackingHolds([closed()], [], day, 90, NOW)).toEqual([]);
    expect(trackingHolds([checkIn()], [], day, 90, NOW)).toEqual([]);
    expect(trackingHolds([closed()], [], new Set(['2026-12-23']), 90, NOW)).toHaveLength(1);
  });
  it('correctionState reads the server row (requested.checkInAt), a push result and the phone\'s own request', () => {
    const no = { givesCheckOut: false };
    expect(correctionState({ date: '2026-12-24', status: 'PENDING', requested: { checkInAt: IN, checkOutAt: null } })).toEqual({ ...c('PENDING'), ...no });
    expect(correctionState({ date: '2026-12-24', requestedCheckInAt: IN })).toEqual({ ...c(null), ...no });
    expect(correctionState({ date: '2026-12-24', status: 'APPROVED', kind: 'MARK_PRESENT', requested: {} })).toEqual({ ...c('APPROVED', '2026-12-24', false), ...no });
    // round 7 S3: a check-out time carried (server row or the phone's own request)
    expect(correctionState({ date: '2026-12-24', status: 'APPROVED', requested: { checkInAt: IN, checkOutAt: IN } }).givesCheckOut).toBe(true);
    expect(correctionState({ date: '2026-12-24', kind: 'MISSED_CHECK_OUT', requestedCheckOutAt: IN })).toEqual({ ...c(null, '2026-12-24', false), givesCheckOut: true });
  });
  it('marked by a correction / refused twice: held for the correction as well', () => {
    expect(trackingHolds([checkIn({ status: 'FAILED', lastErrorCode: 'DUPLICATE', lastErrorDetails: { reason: 'MARKED_BY_CORRECTION', date: '2026-12-24' } })], [], NONE, 90, NOW)[0]!.reason).toBe('CORRECTION');
    expect(trackingHolds([checkIn({ status: 'FAILED', lastErrorCode: 'DUPLICATE', lastErrorDetails: { repeated: true } })], [], NONE, 90, NOW)[0]!.reason).toBe('CORRECTION');
  });
  it('per day: a day ends at its check-out on the phone, else where the next check-in begins', () => {
    const d1 = closed();
    const out = op({ entity: 'attendance', entityId: 'day', op: 'UPDATE', payload: { checkOut: true }, localChange: { checkOutAt: later(480) }, clientTime: later(480) });
    const d2 = checkIn({ entityId: 'day2', payload: { id: 'day2', date: '2026-12-25', checkInAt: later(1440) } });
    expect(trackingHolds([d1, out, d2], [], NONE, 90, NOW).map((h) => [h.date, h.until, h.reason])).toEqual([['2026-12-24', later(480), 'CORRECTION'], ['2026-12-25', null, 'CHECK_IN']]);
    expect(trackingHolds([d1, d2], [], NONE, 90, NOW)[0]!.until).toBe(later(1440));
  });
});

/** Code review H1 re-check (PHASE10_CODE_REVIEW3 "H1 fix, re-check"; the reviewer's scratchpad/r5/run.ts, parts A–C). */
describe('re-check P1: an old stuck check-in never holds a later day\'s visits', () => {
  const MON = checkIn({ entityId: 'MON', payload: { id: 'MON', date: '2026-12-21', checkInAt: '2026-12-21T04:00:00.000Z' }, clientTime: '2026-12-21T04:00:00.000Z', status: 'FAILED', lastErrorCode: 'CONFLICT' });
  const TUE = checkIn({ entityId: 'TUE', payload: { id: 'TUE', date: '2026-12-22', checkInAt: '2026-12-22T04:00:00.000Z' }, clientTime: '2026-12-22T04:00:00.000Z' });
  const visitTue = op({ payload: { status: 'IN_PROGRESS' }, clientTime: '2026-12-22T05:00:00.000Z' });
  it('the latest check-in at or before the visit decides, sent ones included: waits only while that one is unsent', () => {
    expect(checkInWaitedFor(visitTue, [MON, { ...TUE, status: 'SYNCED' }])).toBeNull();
    expect(checkInWaitedFor(visitTue, [MON, TUE])).toBe(TUE.operationId);
    expect(checkInWaitedFor({ ...visitTue, clientTime: '2026-12-21T06:00:00.000Z' }, [MON, { ...TUE, status: 'SYNCED' }])).toBe(MON.operationId);
  });
  it('never when the server has a day covering the visit, or a day of its own that began after the stuck check-in', () => {
    const tueOnServer: ServerDay = { id: 'srv-tue', checkInAt: '2026-12-22T04:00:00.000Z', checkOutAt: null };
    expect(checkInWaitedFor(visitTue, [MON], [tueOnServer])).toBeNull();
    expect(checkInWaitedFor(visitTue, [MON], [{ ...tueOnServer, checkOutAt: '2026-12-22T04:30:00.000Z' }])).toBeNull();
    expect(checkInWaitedFor(visitTue, [MON], [])).toBe(MON.operationId);
  });
  it.each(['RETRYABLE', 'CONFLICT_OPEN_DAY'] as const)('engine (r5 B): Monday\'s check-in %s, Tuesday\'s accepted → Tuesday\'s visit is sent', async (old) => {
    const store = new MemoryOutboxStore();
    let n = 0;
    let clock = Date.parse('2026-12-21T04:00:00Z');
    const sent: string[] = [];
    const e = new SyncEngine({
      store, uuid: () => `id${++n}`, now: () => clock, jitter: () => 0.5, cursors: new MemoryCursorStore(),
      applier: { async onAccepted() {}, async applyServerRecord() {}, async applyChanges() {}, async resetDataset() {} },
      isFinalRefusal, rekeyOnDuplicate: rekeyableCheckIn, holdsFollowers: (o) => attendanceRefused(o),
      alsoWaitsFor: (o, all) => (needsDayCheckIn(o, (s) => s === 'IN_PROGRESS') ? checkInWaitedFor(o, all) : null),
      transport: {
        async push(ops) {
          return ops.map((o): PushResult => {
            sent.push(o.entityId);
            if (o.entityId !== 'MON') return { operationId: o.operationId, status: 'ACCEPTED', serverVersion: 1, serverRecord: { id: o.entityId, version: 1 } };
            return old === 'RETRYABLE'
              ? { operationId: o.operationId, status: 'RETRYABLE_FAILURE', error: { code: 'INTERNAL_ERROR', message: '' } }
              : { operationId: o.operationId, status: 'REJECTED', error: { code: 'CONFLICT', message: '', details: { reason: 'OPEN_DAY_EXISTS' } } };
          });
        },
        async pull() {
          return { changes: [], nextCursor: '', hasMore: false, resetRequired: false };
        },
      },
    });
    const ci = (id: string, t: number) => e.enqueue({ entity: 'attendance', entityId: id, op: 'CREATE', payload: { id, date: new Date(t).toISOString().slice(0, 10), checkInAt: new Date(t).toISOString() }, baseVersion: null, clientTime: new Date(t).toISOString() });
    await ci('MON', clock);
    await e.syncNow({ pull: false });
    clock += 24 * 3_600_000;
    await ci('TUE', clock);
    await e.enqueue({ entity: 'visit', entityId: 'V-TUE', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS' }, baseVersion: 1, clientTime: new Date(clock + 3_600_000).toISOString() });
    for (let i = 0; i < 3; i++) {
      clock += 3_600_000;
      await e.syncNow({ pull: false });
    }
    expect(sent).toContain('V-TUE');
    expect((await store.listAll()).find((o) => o.entityId === 'V-TUE')!.status).toBe('SYNCED');
  });
});

describe('re-check P4: DAY_CHECKED_OUT, the check-out in the token, the rule turned off', () => {
  const v = (reason: string, extra: Record<string, unknown> = {}) => refusedAR({ clientTime: later(60), lastErrorDetails: { reason, ...extra } });
  it('a visit refused DAY_CHECKED_OUT holds its followers and goes again once a day covers it (a corrected check-out)', () => {
    expect(attendanceRefused(v('DAY_CHECKED_OUT'))).toBe(true);
    expect(requeueAfterCheckIn([v('DAY_CHECKED_OUT')], [{ ...SERVER_DAY, checkOutAt: later(30) }], true)).toEqual([]);
    const plan = requeueAfterCheckIn([v('DAY_CHECKED_OUT')], [{ ...SERVER_DAY, checkOutAt: later(120) }], true);
    expect(plan).toHaveLength(1);
    expect(plan[0]!.patch.lastErrorDetails).toEqual({ retriedFor: checkInToken({ ...SERVER_DAY, checkOutAt: later(120) }) });
  });
  it.each(['ATTENDANCE_REQUIRED', 'DAY_CHECKED_OUT'])('%s, then the organization turns the rule off: goes again once, without a day', (reason) => {
    const plan = requeueAfterCheckIn([v(reason)], [], false);
    expect(plan).toHaveLength(1);
    expect(plan[0]!.patch.lastErrorDetails).toEqual({ retriedFor: NO_ATTENDANCE_RULE });
    expect(requeueAfterCheckIn([v(reason, { retriedFor: NO_ATTENDANCE_RULE })], [], false)).toEqual([]);
  });
});
