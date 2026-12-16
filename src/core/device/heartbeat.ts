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

/** PHASE7 §11.7.8: the bootstrap (holidays window today ± 1 year, …) is re-fetched at least once a day. */
export const BOOTSTRAP_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Is the stored bootstrap due for a refresh regardless of version changes? Yes when it was never stamped (stored by an
 * older build), is 24 h old, was fetched on an earlier local day (first heartbeat of the morning), or the clock went
 * back. configVersion / authzVersion changes refresh it anyway (heartbeat).
 */
export function bootstrapStale(fetchedAt: number | null, now: number, maxAgeMs = BOOTSTRAP_MAX_AGE_MS): boolean {
  if (fetchedAt === null || !Number.isFinite(fetchedAt) || now < fetchedAt) return true;
  if (now - fetchedAt >= maxAgeMs) return true;
  return new Date(fetchedAt).toDateString() !== new Date(now).toDateString();
}
