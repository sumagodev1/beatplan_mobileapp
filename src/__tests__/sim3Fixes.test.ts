/**
 * Simulator round 3 (docs/generated/PHASE10_TEST_REPORT2.md part 3): T3's break rule and the low items in units —
 * correction link to its day, refused fields by name, customer conflict field names, week titles, one number only,
 * one issue per customer that left the list.
 */
import { linkOf } from '../core/fieldwork/notifications';
import { obsoleteBreakFollowers } from '../core/fieldwork/breaks';
import { refusedFieldLabels } from '../core/api/errorText';
import { ApiError } from '../core/api/types';
import { approvalFactParts, isoWeekMonday, readableApprovalTitle } from '../core/approvals';
import { collapseLeftScope, customerConflictLines } from '../ui/syncGroups';
import { CUSTOMER_LEFT_SCOPE, type OutboxOperation } from '../core/sync/types';

const op = (o: Partial<OutboxOperation> & Pick<OutboxOperation, 'operationId'>): OutboxOperation => ({
  seq: 1, entity: 'attendance', entityId: 'a1', op: 'ACTION', action: null, payload: {}, baseVersion: 1, status: 'QUEUED', attempts: 0,
  nextAttemptAt: 0, clientTime: '2027-01-04T10:00:00.000Z', createdAt: 0, updatedAt: 0, ...o,
});

describe('T3: break actions judged against the server day kept', () => {
  const start = (id: string) => op({ operationId: id, action: 'break_start' });
  const end = (id: string) => op({ operationId: id, action: 'break_end' });
  const out = (id: string) => op({ operationId: id, op: 'UPDATE', payload: { checkOut: true } });

  it('the simulator case: the server has no open break → the break end closes; the check-out stays', () => {
    expect(obsoleteBreakFollowers({ onBreakSince: null, checkOutAt: null }, [end('e'), out('o')])).toEqual(['e']);
  });
  it('a break the server has open: its end still fits; a second start does not', () => {
    expect(obsoleteBreakFollowers({ onBreakSince: '2027-01-04T09:00:00Z' }, [end('e'), start('s'), end('e2')])).toEqual([]);
    expect(obsoleteBreakFollowers({ onBreakSince: '2027-01-04T09:00:00Z' }, [start('s'), end('e')])).toEqual(['s']);
  });
  it('a day the server closed: no break action fits; a check-out ends an open break', () => {
    expect(obsoleteBreakFollowers({ checkOutAt: '2027-01-04T18:00:00Z' }, [start('s'), end('e')])).toEqual(['s', 'e']);
    expect(obsoleteBreakFollowers({ onBreakSince: '2027-01-04T09:00:00Z' }, [out('o'), end('e')])).toEqual(['e']);
  });
  it('other records and other changes are never closed', () => {
    expect(obsoleteBreakFollowers({}, [op({ operationId: 'c', entity: 'attendance', op: 'CREATE' }), op({ operationId: 'v', entity: 'visit', action: 'break_end' })])).toEqual([]);
  });
});

describe('low items', () => {
  it('a decided correction opens its day (backend c18625c link { date, id }); without a date the list as before', () => {
    expect(linkOf({ route: 'attendance', params: { date: '2026-12-21', id: 'c1' } }, 'WORKFLOW_UPDATE', 'attendance.correction_decided')).toEqual({ pathname: '/(app)/attendance/day', params: { date: '2026-12-21' } });
    expect(linkOf({ route: 'attendance', params: { id: 'c1' } })).toEqual({ pathname: '/(app)/attendance' });
    expect(linkOf({ route: 'attendance', params: { date: 'soon' } })).toEqual({ pathname: '/(app)/attendance' });
  });

  it('a refused record names its fields (labels, each once, server order); unknown keys are left out', () => {
    const e = new ApiError('VALIDATION_FAILED', '', false, { issues: [{ path: 'data.facings', code: 'MIN' }, { path: 'payload.data.shelf.0', code: 'REQUIRED' }, { path: 'data.facings', code: 'MAX' }, { path: 'data.zzz', code: 'X' }] });
    const labels: Record<string, string> = { facings: 'Facings', shelf: 'Shelf' };
    expect(refusedFieldLabels(e, (k) => labels[k] ?? null)).toEqual(['Facings', 'Shelf']);
    expect(refusedFieldLabels(new ApiError('CONFLICT', '', false), () => 'x')).toEqual([]);
  });

  it('a customer conflict names each field with both values; the position is one line', () => {
    const t = (k: string) => `<${k}>`;
    const lines = customerConflictLines({ address: '12 MG Road', lat: 19.9, lng: 73.7, pinCode: '422001', duplicateOverride: null }, { address: '14 MG Road', lat: 19.8, lng: 73.7, pincode: '422002' }, t);
    expect(lines).toEqual([
      { key: 'address', label: '<customers.address>', mine: '12 MG Road', server: '14 MG Road' },
      { key: 'location', label: '<customers.location>', mine: '19.90000, 73.70000', server: '19.80000, 73.70000' },
      { key: 'pincode', label: '<customers.pincode>', mine: '422001', server: '422002' },
    ]);
    expect(customerConflictLines({ contacts: [] }, null, t)).toBeNull();
  });

  it('a week plan title reads as its week, not "2027-W04"', () => {
    expect(isoWeekMonday('2027-W04')).toBe('2027-01-25');
    expect(isoWeekMonday('2026-W01')).toBe('2025-12-29');
    expect(isoWeekMonday('2026-W53')).toBe('2026-12-28');
    expect(isoWeekMonday('2027-01')).toBeNull();
    const f = { date: (d: string) => d.split('-').reverse().join('/'), leaveType: () => null, week: (m: string) => `week of ${m.split('-').reverse().join('/')}` };
    expect(readableApprovalTitle('Rahul Patil · 2027-W04', 'plan', f)).toBe('Rahul Patil · week of 25/01/2027');
  });

  it('the claim number is not repeated under a title that has it', () => {
    const parts = approvalFactParts(
      { number: 'CLM-2026-00008', leaveTypeCode: null, from: '2026-12-01', to: '2026-12-31', date: null, days: null, kindCode: null, reasonCode: null, categoryCode: null, purposeCode: null, dueAt: null },
      { date: (d) => d, dateTime: (d) => d, master: () => null, t: (k, o) => `${k}:${JSON.stringify(o)}` },
    );
    const title = 'Rahul Patil · CLM-2026-00008';
    expect(parts.filter((p) => !title.includes(p))).not.toContain('CLM-2026-00008');
    expect(parts[0]).toBe('CLM-2026-00008');
  });

  it('a customer that left the list with three edits waiting is one issue; Retry / Remove carry the others', () => {
    const left = (id: string, seq: number, customer = 'c1') =>
      op({ operationId: id, seq, entity: 'customer', entityId: customer, op: 'UPDATE', status: 'FAILED', lastErrorCode: CUSTOMER_LEFT_SCOPE.code, lastErrorDetails: { reason: CUSTOMER_LEFT_SCOPE.reason } });
    const other = op({ operationId: 'x', seq: 2, entity: 'visit', entityId: 'v1', status: 'FAILED', lastErrorCode: 'VALIDATION_FAILED' });
    const { shown, also } = collapseLeftScope([left('b', 5), other, left('a', 3), left('c', 9), left('d', 4, 'c2')]);
    expect(shown.map((o) => o.operationId)).toEqual(['x', 'a', 'd']);
    expect(also.get('a')!.map((o) => o.operationId)).toEqual(['b', 'c']);
    expect(also.has('d')).toBe(false);
  });
});
