/** M-M1 / M-M2: Sync centre grouping (held work = own neutral group) and the message next to held items. */
import { ALERT_TABS, groupOperations, heldReason } from '../ui/syncGroups';
import { attentionTotal, issueTotal, unsyncedTotal, type OutboxOperation } from '../core/sync/types';

let n = 0;
const op = (status: OutboxOperation['status'], lastErrorCode: string | null = null, entity: OutboxOperation['entity'] = 'visit'): OutboxOperation => ({
  operationId: `o${++n}`, seq: n, entity, entityId: `e${n}`, op: 'CREATE', payload: {}, baseVersion: null, status, attempts: 1,
  lastErrorCode, nextAttemptAt: 0, clientTime: '', createdAt: 0, updatedAt: 0,
});

describe('groupOperations', () => {
  it('held ops (MODULE_NOT_ENABLED / SUBSCRIPTION_EXPIRED) go to "hold", other policy blocks stay issues', () => {
    const ops = [
      op('QUEUED'), op('SYNCING'), op('CONFLICT'), op('FAILED', 'VALIDATION_FAILED'),
      op('BLOCKED_BY_POLICY', 'MODULE_NOT_ENABLED'), op('BLOCKED_BY_POLICY', 'SUBSCRIPTION_EXPIRED'), op('BLOCKED_BY_POLICY', 'SOME_POLICY'),
      op('SYNCED'),
    ];
    const g = groupOperations(ops);
    expect(g.queue.map((o) => o.status)).toEqual(['QUEUED', 'SYNCING']);
    expect(g.conflicts).toHaveLength(1);
    expect(g.failed.map((o) => o.lastErrorCode)).toEqual(['VALIDATION_FAILED', 'SOME_POLICY']);
    expect(g.hold.map((o) => o.lastErrorCode)).toEqual(['MODULE_NOT_ENABLED', 'SUBSCRIPTION_EXPIRED']);
  });
  it('only conflicts and issues are alert (red) tabs', () => {
    expect([...ALERT_TABS].sort()).toEqual(['conflicts', 'failed']);
  });
});

describe('counts: held is unsynced work but not an issue or an alert', () => {
  const c = { pending: 1, failed: 1, conflicts: 1, blocked: 1, held: 3 };
  it('logout / previous-user warnings include held work', () => expect(unsyncedTotal(c)).toBe(7));
  it('alert badges leave held work out', () => expect(attentionTotal(c)).toBe(4));
  it('red issue count leaves held work out', () => expect(issueTotal(c)).toBe(2));
});

describe('heldReason (message next to held items)', () => {
  const boot = (modules: string[] | undefined, subscriptionActive?: boolean) => ({ modules, tenant: { subscriptionActive } });
  it('subscription not active (flag false or modules []) → subscription message', () => {
    expect(heldReason(boot(['visits'], false), ['visits'])).toEqual({ kind: 'subscription' });
    expect(heldReason(boot([]), ['visits'])).toEqual({ kind: 'subscription' });
  });
  it('modules still off → those modules only, once each', () => {
    expect(heldReason(boot(['visits']), ['attendance', 'visits', 'attendance', 'customers'])).toEqual({ kind: 'modules', keys: ['attendance', 'customers'] });
  });
  it('everything back on → nothing to say', () => {
    expect(heldReason(boot(['visits', 'attendance']), ['attendance'])).toBeNull();
  });
});
