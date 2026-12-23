/**
 * PHASE9 §3.3 / PHASE10 #13 breaks: the day's break state (server values + this phone's unsent actions), the server's
 * refusals in words, the "day already closed" check-out (automatic check-out), and the mock server's break rules
 * (same as attendance.service breakAction / checkOut at backend da0d2bb).
 */
import { breakMinutesOf, breakRefusalReason, breakState, closedDayOp, trackBreaks, type BreakOp } from '../core/fieldwork/breaks';
import { createMockApi } from '../core/api/mockApi';
import { demoBootstrap } from '../core/api/mockData';
import { SEED_LOCATION_DISCLOSURE_VERSION } from '../core/authz';
import { describeError, FIELD_REASONS } from '../core/api/errorText';
import { ApiError } from '../core/api/types';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';

let seq = 0;
const op = (action: 'break_start' | 'break_end', clientTime: string, over: Partial<BreakOp> = {}): BreakOp => ({
  operationId: `op-${++seq}`, seq, entity: 'attendance', entityId: 'day-1', op: 'ACTION', action, status: 'QUEUED', clientTime,
  resolution: null, lastErrorCode: null, lastErrorDetails: null, payload: {}, ...over,
});
const DAY = { id: 'day-1', checkOutAt: null };

describe('break state', () => {
  it('policy: shown only when attendance.trackBreaks is true (server default off)', () => {
    expect(trackBreaks({ policy: { attendance: { trackBreaks: true } } } as never)).toBe(true);
    expect(trackBreaks({ policy: { attendance: {} } } as never)).toBe(false);
    expect(trackBreaks(null)).toBe(false);
  });

  it('server values alone (nothing waiting): server wins', () => {
    const s = breakState({ onBreakSince: '2026-12-23T08:00:00.000Z', breakMinutes: 25 }, [], DAY);
    expect(s).toMatchObject({ onBreakSince: '2026-12-23T08:00:00.000Z', minutes: 25, pending: false });
    expect(s.history).toEqual([{ start: '2026-12-23T08:00:00.000Z', end: null, endedByCheckOut: false, pending: false }]);
  });

  it('offline: a start then an end fold on top of the server total; history in order', () => {
    const ops = [op('break_start', '2026-12-23T07:00:00.000Z'), op('break_end', '2026-12-23T07:20:30.000Z'), op('break_start', '2026-12-23T09:00:00.000Z')];
    const s = breakState({ onBreakSince: null, breakMinutes: 10 }, ops, DAY);
    expect(s).toMatchObject({ onBreakSince: '2026-12-23T09:00:00.000Z', minutes: 30, pending: true });
    expect(s.history.map((h) => [h.start.slice(11, 16), h.end?.slice(11, 16) ?? null])).toEqual([['07:00', '07:20'], ['09:00', null]]);
  });

  it('synced actions are in the server values (not counted twice); other days and other actions are ignored', () => {
    const ops = [
      op('break_start', '2026-12-23T07:00:00.000Z', { status: 'SYNCED' }),
      op('break_end', '2026-12-23T07:15:00.000Z', { status: 'SYNCED' }),
      op('break_start', '2026-12-23T08:00:00.000Z', { entityId: 'other-day' }),
      { ...op('break_start', '2026-12-23T08:00:00.000Z'), action: 'start_field_work' },
    ];
    const s = breakState({ onBreakSince: null, breakMinutes: 15 }, ops, DAY);
    expect(s).toMatchObject({ onBreakSince: null, minutes: 15, pending: false });
    expect(s.history).toHaveLength(1);
  });

  it('refused for good / discarded actions are left out; a retryable failure still counts', () => {
    const ops = [
      op('break_start', '2026-12-23T07:00:00.000Z', { status: 'FAILED', lastErrorCode: 'VALIDATION_FAILED', lastErrorDetails: { issues: [{ code: 'NOT_ALLOWED' }] } }),
      op('break_start', '2026-12-23T07:30:00.000Z', { status: 'SYNCED', resolution: 'DISCARDED' }),
    ];
    expect(breakState({ breakMinutes: 0 }, ops, DAY)).toMatchObject({ onBreakSince: null, minutes: 0, pending: false, history: [] });
    const retry = [op('break_start', '2026-12-23T07:00:00.000Z', { status: 'FAILED', lastErrorCode: 'NETWORK_ERROR' })];
    expect(breakState({ breakMinutes: 0 }, retry, DAY)).toMatchObject({ onBreakSince: '2026-12-23T07:00:00.000Z', pending: true });
  });

  it('a check-out during a break ends it there (as the server does) and adds its minutes', () => {
    const ops = [op('break_start', '2026-12-23T12:00:00.000Z')];
    const s = breakState({ breakMinutes: 5 }, ops, { id: 'day-1', checkOutAt: '2026-12-23T12:40:00.000Z' });
    expect(s).toMatchObject({ onBreakSince: null, minutes: 45 });
    expect(s.history[0]).toMatchObject({ end: '2026-12-23T12:40:00.000Z', endedByCheckOut: true });
  });

  it('a break running past midnight keeps counting on the open day', () => {
    const s = breakState({ onBreakSince: '2026-12-22T18:20:00.000Z', breakMinutes: 0 }, [], DAY);
    expect(s.onBreakSince).toBe('2026-12-22T18:20:00.000Z');
    expect(breakMinutesOf({ start: s.onBreakSince!, end: null }, Date.parse('2026-12-22T19:05:00.000Z'))).toBe(45);
  });

  it('double start / end in the queue (older build) fold like the server: a second start or a lone end changes nothing', () => {
    const ops = [op('break_end', '2026-12-23T06:00:00.000Z'), op('break_start', '2026-12-23T07:00:00.000Z'), op('break_start', '2026-12-23T07:05:00.000Z')];
    expect(breakState({ breakMinutes: 0 }, ops, DAY)).toMatchObject({ onBreakSince: '2026-12-23T07:00:00.000Z', minutes: 0 });
  });
});

describe('server refusals of breaks, in words', () => {
  const failed = (action: 'break_start' | 'break_end', code: string, message: string, details: Record<string, unknown> | null = null) =>
    ({ ...op(action, ''), status: 'FAILED' as const, lastErrorCode: code, lastErrorMessage: message, lastErrorDetails: details });
  it('NOT_ALLOWED → breaks off; already / not on a break; day not open', () => {
    expect(breakRefusalReason(failed('break_start', 'VALIDATION_FAILED', 'Breaks are not tracked by your organization', { issues: [{ path: 'action', code: 'NOT_ALLOWED' }] }))).toBe('BREAKS_OFF');
    expect(breakRefusalReason(failed('break_start', 'INVALID_TRANSITION', 'Already on a break'))).toBe('ALREADY_ON_BREAK');
    expect(breakRefusalReason(failed('break_end', 'INVALID_TRANSITION', 'Not on a break'))).toBe('NOT_ON_BREAK');
    expect(breakRefusalReason(failed('break_end', 'INVALID_TRANSITION', 'Not checked in'))).toBe('BREAK_DAY_NOT_OPEN');
    expect(breakRefusalReason({ ...failed('break_end', 'INVALID_TRANSITION', ''), status: 'QUEUED' })).toBeNull();
    expect(breakRefusalReason({ ...failed('break_end', 'INVALID_TRANSITION', ''), action: 'start_field_work' })).toBeNull();
  });
  it('every break reason has a text in en / hi / mr and the phone checks map to them', () => {
    for (const r of ['BREAKS_OFF', 'ALREADY_ON_BREAK', 'NOT_ON_BREAK', 'BREAK_DAY_NOT_OPEN']) {
      expect(FIELD_REASONS).toContain(r);
      for (const l of [en, hi, mr]) expect((l.errors.field as Record<string, string>)[r]).toBeTruthy();
    }
    expect(describeError(new ApiError('INVALID_TRANSITION', 'x', false, { reason: 'ALREADY_ON_BREAK' }))).toEqual({ key: 'errors.field.ALREADY_ON_BREAK' });
  });
});

describe('a check-out for a day the server already closed (automatic check-out)', () => {
  const out = { entity: 'attendance', op: 'UPDATE', action: null, status: 'CONFLICT' as const, lastErrorCode: 'CONFLICT', lastErrorDetails: null };
  it('CONFLICT with the closed server day: automatic, with its time', () => {
    expect(closedDayOp({ ...out, serverRecord: { checkOutAt: '2026-12-22T16:30:00.000Z', autoCheckedOut: true, version: 3 } } as never)).toEqual({ auto: true, at: '2026-12-22T16:30:00.000Z' });
    expect(closedDayOp({ ...out, serverRecord: { checkOutAt: '2026-12-22T16:30:00.000Z', flags: ['AUTO_CHECKOUT'] } } as never)).toMatchObject({ auto: true });
    // a break queued for that day too
    expect(closedDayOp({ ...out, op: 'ACTION', action: 'break_end', serverRecord: { checkOutAt: '2026-12-22T16:30:00.000Z', autoCheckedOut: true } } as never)).toMatchObject({ auto: true });
  });
  it('refused "Already checked out" (after keep mine / mock) → closed, time unknown; other refusals and open days are not', () => {
    expect(closedDayOp({ ...out, status: 'FAILED', lastErrorCode: 'INVALID_TRANSITION', lastErrorMessage: 'Already checked out', serverRecord: null } as never)).toEqual({ auto: false, at: null });
    expect(closedDayOp({ ...out, status: 'FAILED', lastErrorCode: 'INVALID_TRANSITION', lastErrorMessage: 'Not checked in', serverRecord: null } as never)).toBeNull();
    expect(closedDayOp({ ...out, serverRecord: { checkOutAt: null, version: 3 } } as never)).toBeNull();
    expect(closedDayOp({ ...out, entity: 'visit', serverRecord: { checkOutAt: '2026-12-22T16:30:00.000Z' } } as never)).toBeNull();
  });
  it('texts in en / hi / mr', () => {
    for (const l of [en, hi, mr]) for (const k of ['dayClosedAuto', 'dayClosed', 'dayClosedHelp', 'clearClosed']) expect((l.sync as Record<string, unknown>)[k]).toBeTruthy();
  });
});

describe('mock server breaks (same rules as attendance.service)', () => {
  function kvMem() {
    const m = new Map<string, string>();
    return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
  }
  let now = Date.parse('2026-12-23T04:00:00.000Z');
  async function mk() {
    const api = createMockApi({ kv: kvMem(), platform: 'android', buildNumber: 5, isOnline: () => true, today: () => '2026-12-23', latencyMs: 0, now: () => now } as never);
    await api.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? 't1' });
    return api;
  }
  let n = 0;
  const push = async (api: Awaited<ReturnType<typeof mk>>, o: Record<string, unknown>) =>
    (await api.syncPush([{ operationId: `m-${++n}`, entity: 'attendance', entityId: 'att-b', payload: {}, clientTime: '', ...o } as never])).results[0]!;

  it('start → end adds the minutes; a second start / a lone end are refused; check-out during a break ends it', async () => {
    const api = await mk();
    expect(await push(api, { op: 'CREATE', payload: { checkInAt: '2026-12-23T03:00:00.000Z' }, baseVersion: null })).toMatchObject({ status: 'ACCEPTED', serverRecord: { breakMinutes: 0, onBreakSince: null } });
    let r = await push(api, { op: 'ACTION', action: 'break_start', baseVersion: 1 });
    expect(r).toMatchObject({ status: 'ACCEPTED', serverRecord: { onBreakSince: new Date(now).toISOString() } });
    expect(await push(api, { op: 'ACTION', action: 'break_start', baseVersion: r.serverVersion })).toMatchObject({ status: 'REJECTED', error: { code: 'INVALID_TRANSITION', message: 'Already on a break' } });
    now += 20 * 60_000;
    r = await push(api, { op: 'ACTION', action: 'break_end', baseVersion: r.serverVersion });
    expect(r).toMatchObject({ status: 'ACCEPTED', serverRecord: { onBreakSince: null, breakMinutes: 20 } });
    expect(await push(api, { op: 'ACTION', action: 'break_end', baseVersion: r.serverVersion })).toMatchObject({ status: 'REJECTED', error: { message: 'Not on a break' } });
    r = await push(api, { op: 'ACTION', action: 'break_start', baseVersion: r.serverVersion });
    now += 10 * 60_000;
    r = await push(api, { op: 'UPDATE', payload: { checkOut: true }, baseVersion: r.serverVersion });
    expect(r).toMatchObject({ status: 'ACCEPTED', serverRecord: { onBreakSince: null, breakMinutes: 30 } });
    expect(await push(api, { op: 'ACTION', action: 'break_start', baseVersion: r.serverVersion })).toMatchObject({ status: 'REJECTED', error: { message: 'Not checked in' } });
  });

  it('policy off → VALIDATION_FAILED issue NOT_ALLOWED', async () => {
    const pol = demoBootstrap.policy!.attendance as Record<string, unknown>;
    const was = pol.trackBreaks;
    pol.trackBreaks = false;
    try {
      const api = await mk();
      await push(api, { op: 'CREATE', payload: { checkInAt: '2026-12-23T03:00:00.000Z' }, baseVersion: null });
      expect(await push(api, { op: 'ACTION', action: 'break_start', baseVersion: 1 })).toMatchObject({ status: 'REJECTED', error: { code: 'VALIDATION_FAILED', details: { issues: [{ code: 'NOT_ALLOWED' }] } } });
    } finally {
      pol.trackBreaks = was;
    }
  });
});
