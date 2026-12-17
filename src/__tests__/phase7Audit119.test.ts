/**
 * PHASE7_CONTRACT §11.9 (audit additions) on the phone: class default visit frequency (§11.9.4), customer
 * deactivation effects on beats and planned visits (§11.9.5), organization module switches vs. subscription wording
 * (§11.9.2). The mock server mirrors the backend rules.
 */
import { createMockApi } from '../core/api/mockApi';
import { MOCK_DEACTIVATED_CUSTOMERS_KEY } from '../core/api/mockAuth';
import { demoMasters } from '../core/api/mockData';
import { SEED_LOCATION_DISCLOSURE_VERSION } from '../core/authz';
import { parseBeat } from '../core/beats';
import { classDefaultFrequency, frequencyAfterClassChange } from '../core/customers/record';
import { createRepositories } from '../core/db/repositories';
import type { MasterValue } from '../core/db/models';
import { MASTER_LIST } from '../core/masterLists';
import { showsSubscriptionInactive } from '../core/modules';
import type { PushRequestItem } from '../core/sync/types';
import { heldReason } from '../ui/syncGroups';

const mv = (listKey: string, code: string, extra: Partial<MasterValue> = {}): MasterValue => ({ listKey, code, labels: { en: code }, sort: 1, ...extra });
const classes = [
  mv('customer_class', 'A', { metadata: { visitFrequency: 'WEEKLY' } }),
  mv('customer_class', 'B', { metadata: { visitFrequency: 'GONE' } }),
  mv('customer_class', 'C', { metadata: { visitFrequency: 'MONTHLY' }, active: false }),
  mv('customer_class', 'D'),
];
const freqs = [mv('visit_frequency', 'WEEKLY'), mv('visit_frequency', 'MONTHLY'), mv('visit_frequency', 'OLD', { active: false })];

describe('§11.9.4 default visit frequency by class (cached masters, offline)', () => {
  it('reads the class metadata, only when it names a live visit_frequency code', () => {
    expect(classDefaultFrequency(classes, freqs, 'A')).toBe('WEEKLY');
    expect(classDefaultFrequency(classes, freqs, 'B')).toBeNull(); // not a visit_frequency value
    expect(classDefaultFrequency(classes, freqs, 'C')).toBeNull(); // inactive class
    expect(classDefaultFrequency(classes, freqs, 'D')).toBeNull(); // no metadata
    expect(classDefaultFrequency(classes, freqs, null)).toBeNull();
    expect(classDefaultFrequency([mv('customer_class', 'X', { metadata: { visitFrequency: 'OLD' } })], freqs, 'X')).toBeNull();
  });
  it('prefills while the user has not chosen; a chosen frequency is kept', () => {
    expect(frequencyAfterClassChange('', false, 'WEEKLY')).toBe('WEEKLY');
    expect(frequencyAfterClassChange('WEEKLY', false, 'MONTHLY')).toBe('MONTHLY');
    expect(frequencyAfterClassChange('WEEKLY', false, null)).toBe('');
    expect(frequencyAfterClassChange('FORTNIGHTLY', true, 'WEEKLY')).toBe('FORTNIGHTLY');
  });
  it('the mock masters carry the seeded A / B / C defaults', () => {
    const cls = demoMasters.filter((m) => m.listKey === MASTER_LIST.customerClass);
    const fr = demoMasters.filter((m) => m.listKey === MASTER_LIST.visitFrequency);
    expect(['A', 'B', 'C'].map((c) => classDefaultFrequency(cls, fr, c))).toEqual(['WEEKLY', 'FORTNIGHTLY', 'MONTHLY']);
  });
});

function kvMem() {
  const m = new Map<string, string>();
  return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
}
async function mock() {
  const kv = kvMem();
  const api = createMockApi({ kv, platform: 'android', buildNumber: 5, isOnline: () => true, today: () => '2026-12-16', latencyMs: 0 });
  await api.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? 't1' });
  let n = 0;
  const push = async (item: Omit<PushRequestItem, 'operationId' | 'clientTime'>) =>
    (await api.syncPush([{ ...item, operationId: `op-${++n}`, clientTime: new Date().toISOString() }])).results[0]!;
  return { kv, api, push };
}

describe('mock server mirrors §11.9.4 / §11.9.5', () => {
  it('create without a frequency takes the class default; an explicit one is kept', async () => {
    const { push } = await mock();
    const a = await push({ entity: 'customer', entityId: 'c-n1', op: 'CREATE', payload: { name: 'New A shop', category: 'A', customerClass: 'B' }, baseVersion: null });
    expect(a.serverRecord).toMatchObject({ visitFrequency: 'FORTNIGHTLY' });
    const b = await push({ entity: 'customer', entityId: 'c-n2', op: 'CREATE', payload: { name: 'New B shop', category: 'A', customerClass: 'B', visitFrequency: 'MONTHLY' }, baseVersion: null });
    expect(b.serverRecord).toMatchObject({ visitFrequency: 'MONTHLY' });
  });

  it('deactivation: beats listing the customer come again without it; its planned visits arrive cancelled through the delta', async () => {
    const { kv, api } = await mock();
    const beats0 = await api.syncPull('beats', null);
    const visits0 = await api.syncPull('visits', null);
    expect(visits0.changes.find((c) => c.record && (c.record as { customerId: string }).customerId === 'c-1')).toMatchObject({ record: { status: 'PLANNED' } });
    expect((await api.syncPull('beats', beats0.nextCursor)).changes).toEqual([]);

    await kv.setItem(MOCK_DEACTIVATED_CUSTOMERS_KEY, JSON.stringify(['c-1']));
    const beats1 = await api.syncPull('beats', beats0.nextCursor);
    expect(beats1.changes.map((c) => c.id).sort()).toEqual(['b-1', 'b-3']); // only the beats that listed c-1
    for (const ch of beats1.changes) expect(parseBeat(ch.record)!.customers.map((c) => c.customerId)).not.toContain('c-1');
    expect((await api.syncPull('beats', beats1.nextCursor)).changes).toEqual([]);

    const visits1 = await api.syncPull('visits', visits0.nextCursor);
    const v = visits1.changes.find((c) => (c.record as { customerId: string } | undefined)?.customerId === 'c-1');
    expect(v).toMatchObject({ deleted: false, record: { status: 'CANCELLED', version: 2 } });
    expect(visits1.changes.every((c) => (c.record as { customerId: string }).customerId === 'c-1')).toBe(true);
    const customers = await api.syncPull('customers', null);
    expect(customers.changes.find((c) => c.id === 'c-1')).toMatchObject({ record: { status: 'INACTIVE', active: false } });

    // Activating again brings it back on the beats but does not reopen the cancelled visit.
    await kv.setItem(MOCK_DEACTIVATED_CUSTOMERS_KEY, '[]');
    const beats2 = await api.syncPull('beats', beats1.nextCursor);
    expect(beats2.changes.map((c) => c.id).sort()).toEqual(['b-1', 'b-3']);
    expect(parseBeat(beats2.changes.find((c) => c.id === 'b-1')!.record)!.customers.map((c) => c.customerId)).toContain('c-1');
    const visits2 = await api.syncPull('visits', visits1.nextCursor);
    expect(visits2.changes.some((c) => (c.record as { status: string } | undefined)?.status === 'PLANNED' && (c.record as { customerId: string }).customerId === 'c-1')).toBe(false);
  });
});

describe('§11.9.5 local applier: a beat record without a member replaces the stored one', () => {
  it('stores the new record whole (the dropped customer is gone from the local beat)', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const fake = {
      withTransactionAsync: async (fn: () => Promise<void>) => fn(),
      runAsync: async (sql: string, params: unknown[] = []) => void calls.push({ sql, params }),
      getFirstAsync: async () => ({ n: 1 }),
      getAllAsync: async () => [],
    };
    const repos = createRepositories(async () => fake as never);
    const record = { id: 'b-1', name: 'Beat', customers: [{ customerId: 'c-2', sequence: 2 }], customerIds: ['c-2'], active: true, version: 2 };
    await repos.applier.applyChanges('beats', [{ entity: 'beat', id: 'b-1', version: 2, deleted: false, record }]);
    const write = calls.find((c) => c.sql.startsWith('INSERT OR REPLACE INTO beats'))!;
    expect(parseBeat(JSON.parse(String(write.params[2])))!.customers).toEqual([{ customerId: 'c-2', sequence: 2 }]);
  });
  it('a beat whose every member was deactivated keeps no customers', () => {
    expect(parseBeat({ id: 'b', name: 'B', customers: [], customerIds: [] })!.customers).toEqual([]);
  });
});

describe('§11.9.2 module switched off by the organization (not the subscription)', () => {
  const boot = (modules: string[], subscriptionActive: boolean) => ({ modules, tenant: { subscriptionActive } });
  it('held items name the module, never the subscription, while the subscription is active', () => {
    expect(heldReason(boot(['attendance'], true), ['visits'])).toEqual({ kind: 'modules', keys: ['visits'] });
    expect(heldReason(boot([], true), ['visits'])).toEqual({ kind: 'modules', keys: ['visits'] });
    expect(showsSubscriptionInactive(boot([], true))).toBe(false);
  });
  it('subscription inactive still reads as subscription', () => {
    expect(heldReason(boot([], false), ['visits'])).toEqual({ kind: 'subscription' });
  });
});
