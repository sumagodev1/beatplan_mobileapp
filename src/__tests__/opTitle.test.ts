import { opTitle, type OpTitleDeps } from '../ui/syncGroups';

const deps: OpTitleDeps = {
  statusLabel: (c) => `state:${String(c)}`,
  opLabel: 'Check-in',
  entityLabel: 'Visit',
  date: '14 Dec',
  t: (k, o) => `${k}|${JSON.stringify(o ?? {})}`,
};

describe('sync item title (never a raw id)', () => {
  it('uses check-in / check-out with the day for attendance', () => {
    expect(opTitle({ entity: 'attendance', op: 'CREATE', action: null, payload: { checkInAt: 'x' } }, deps)).toBe('sync.opTitle.attendanceIn|{"date":"14 Dec"}');
    expect(opTitle({ entity: 'attendance', op: 'UPDATE', action: null, payload: { checkOut: true } }, deps)).toBe('sync.opTitle.attendanceOut|{"date":"14 Dec"}');
  });
  it('prefers a name, then a workflow state, then the action label', () => {
    expect(opTitle({ entity: 'customer', op: 'CREATE', action: null, payload: { name: 'Shree Ganesh Kirana' } }, deps)).toBe('Shree Ganesh Kirana');
    expect(opTitle({ entity: 'visit', op: 'UPDATE', action: null, payload: { status: 'DONE' } }, deps)).toBe('state:DONE');
    expect(opTitle({ entity: 'visit', op: 'ACTION', action: 'check_in', payload: {} }, deps)).toBe('Check-in');
  });
  it('falls back to entity and day, not the record id', () => {
    const out = opTitle({ entity: 'visit', op: 'UPDATE', action: null, payload: { notes: '' } }, deps);
    expect(out).toBe('sync.opTitle.record|{"entity":"Visit","date":"14 Dec"}');
  });
});
