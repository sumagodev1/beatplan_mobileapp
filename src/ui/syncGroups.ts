/**
 * Sync centre grouping and the "why on hold" message (pure, unit-tested; no React Native imports).
 * M-M1: work held until the organization turns a feature / the subscription back on is its own neutral group,
 * never an issue (red) and never in alert badges.
 */
import { isModuleEnabled, showsSubscriptionInactive, type ModuleSet } from '../core/modules';
import { isHeldOp, type OutboxOperation } from '../core/sync/types';

export type SyncTab = 'queue' | 'conflicts' | 'failed' | 'hold';
export const SYNC_TABS: readonly SyncTab[] = ['queue', 'conflicts', 'failed', 'hold'];
/** Tabs whose count is an alert (red). Queue and On hold are neutral. */
export const ALERT_TABS: ReadonlySet<SyncTab> = new Set<SyncTab>(['conflicts', 'failed']);

export function groupOperations(ops: readonly OutboxOperation[]): Record<SyncTab, OutboxOperation[]> {
  return {
    queue: ops.filter((o) => o.status === 'QUEUED' || o.status === 'SYNCING'),
    conflicts: ops.filter((o) => o.status === 'CONFLICT'),
    failed: ops.filter((o) => o.status === 'FAILED' || (o.status === 'BLOCKED_BY_POLICY' && !isHeldOp(o))),
    hold: ops.filter(isHeldOp),
  };
}

type BootLike = { modules?: ModuleSet; tenant?: { subscriptionActive?: boolean | null } | null } | null | undefined;

/**
 * Message next to the held items (M-M2): the subscription message while it is not active, else the same
 * "turned off" message as Home for the held items' modules that are still off; null when nothing is off.
 */
export function heldReason(boot: BootLike, heldModules: readonly string[]): { kind: 'subscription' } | { kind: 'modules'; keys: string[] } | null {
  if (showsSubscriptionInactive(boot)) return { kind: 'subscription' };
  const keys = [...new Set(heldModules)].filter((k) => !isModuleEnabled(boot?.modules, k));
  return keys.length ? { kind: 'modules', keys } : null;
}
