import type { HeartbeatResponse } from '../api/contracts';

/** Minimum gap between heartbeats (launch + every resume would otherwise spam on quick app switches). */
export const HEARTBEAT_MIN_INTERVAL_MS = 30_000;

export type HeartbeatOutcome =
  | { kind: 'REVOKED'; wipe: boolean }
  | { kind: 'ACTIVE'; configChanged: boolean; configurationVersion: number };

/**
 * Pure interpretation of a heartbeat response.
 * configChanged = the server's configurationVersion differs from the one we stored → re-check version policy.
 * A first-ever heartbeat (stored null) also counts as changed so the policy is re-validated once.
 */
export function processHeartbeat(res: HeartbeatResponse, storedConfigVersion: number | null): HeartbeatOutcome {
  if (res.status === 'REVOKED') return { kind: 'REVOKED', wipe: !!res.wipe };
  return { kind: 'ACTIVE', configurationVersion: res.configurationVersion, configChanged: storedConfigVersion !== res.configurationVersion };
}

export function heartbeatDue(lastAt: number | null, now: number, minIntervalMs = HEARTBEAT_MIN_INTERVAL_MS): boolean {
  return lastAt === null || now - lastAt >= minIntervalMs || now < lastAt;
}
