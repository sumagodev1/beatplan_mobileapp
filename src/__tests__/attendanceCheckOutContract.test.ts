import { wirePayload } from '../core/sync/syncEngine';
import type { components } from '../core/api/generated';

type ServerCheckOut = components['schemas'] extends { AttendanceUpdatePayload: infer P } ? P : Record<string, unknown>;

describe('attendance check-out payload (server contract)', () => {
  it('sends checkOut: true and no client checkOutAt', () => {
    const out = wirePayload({ entity: 'attendance', op: 'UPDATE', payload: { checkOut: true, checkOutLat: 19.99, checkOutLng: 73.78 } });
    const typed: ServerCheckOut = out as ServerCheckOut;
    expect(typed).toEqual({ checkOut: true, checkOutLat: 19.99, checkOutLng: 73.78 });
  });

  it('upgrades a check-out queued by an older build (checkOutAt without checkOut)', () => {
    const out = wirePayload({
      entity: 'attendance',
      op: 'UPDATE',
      payload: { checkOutAt: '2026-12-14T11:01:00.000Z', checkOutLat: null, checkOutLng: null },
    });
    expect(out).toEqual({ checkOut: true, checkOutLat: null, checkOutLng: null });
  });

  it('leaves other entities and ops untouched', () => {
    const visit = { status: 'DONE', notes: 'x' };
    expect(wirePayload({ entity: 'visit', op: 'UPDATE', payload: visit })).toBe(visit);
    const create = { checkInAt: 'x' };
    expect(wirePayload({ entity: 'attendance', op: 'CREATE', payload: create })).toBe(create);
  });
});
