import { HEARTBEAT_MIN_INTERVAL_MS, heartbeatDue, processHeartbeat } from '../core/device/heartbeat';

const res = (over: Partial<Parameters<typeof processHeartbeat>[0]> = {}) => ({
  status: 'ACTIVE' as const, wipe: false, configurationVersion: 3, tenantConfigVersion: 1, authzVersion: 1, serverTime: '2026-12-14T10:00:00Z', ...over,
});

describe('device heartbeat', () => {
  it('ACTIVE with the same configurationVersion → nothing to re-check', () => {
    expect(processHeartbeat(res(), 3)).toEqual({ kind: 'ACTIVE', configurationVersion: 3, configChanged: false });
  });
  it('a new configurationVersion → re-check version policy', () => {
    expect(processHeartbeat(res({ configurationVersion: 4 }), 3)).toMatchObject({ configChanged: true, configurationVersion: 4 });
  });
  it('first heartbeat (nothing stored) counts as changed', () => {
    expect(processHeartbeat(res(), null)).toMatchObject({ configChanged: true });
  });
  it('REVOKED carries the wipe flag', () => {
    expect(processHeartbeat(res({ status: 'REVOKED', wipe: true }), 3)).toEqual({ kind: 'REVOKED', wipe: true });
    expect(processHeartbeat(res({ status: 'REVOKED', wipe: false }), 3)).toEqual({ kind: 'REVOKED', wipe: false });
  });
  it('is throttled between quick resumes but runs on first launch', () => {
    expect(heartbeatDue(null, 1000)).toBe(true);
    expect(heartbeatDue(1000, 1000 + HEARTBEAT_MIN_INTERVAL_MS - 1)).toBe(false);
    expect(heartbeatDue(1000, 1000 + HEARTBEAT_MIN_INTERVAL_MS)).toBe(true);
    expect(heartbeatDue(5000, 1000)).toBe(true); // clock moved back
  });
});
