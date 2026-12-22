import { createMockApi, MOCK_POLICY_KEY } from '../core/api/mockApi';
import { MOCK_DISABLED_MODULES_KEY } from '../core/api/mockAuth';
import { evaluateVersionPolicy } from '../core/version/versionPolicy';
import { SEED_LOCATION_DISCLOSURE_VERSION } from '../core/authz';

function kvMem() {
  const m = new Map<string, string>();
  return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
}
const mk = (online = true, kv = kvMem()) =>
  ({ kv, api: createMockApi({ kv, platform: 'android', buildNumber: 5, isOnline: () => online, today: () => '2026-12-14', latencyMs: 0 }) });
/** Field ops need the accepted location disclosure (PHASE4_CONTRACT §7); these tests are about the sync contract. */
async function mkAccepted() {
  const m = mk();
  await m.api.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? 't1' });
  return m;
}

describe('mock server (same contract as beatplan_back)', () => {
  it('disabled module: push → BLOCKED_BY_POLICY and NOT recorded; pull → 403 MODULE_NOT_ENABLED; bootstrap omits it', async () => {
    const { api, kv } = await mkAccepted();
    await kv.setItem(MOCK_DISABLED_MODULES_KEY, JSON.stringify(['customers']));
    const op = { operationId: 'om1', entity: 'customer' as const, entityId: 'cm', op: 'CREATE' as const, payload: { name: 'M' }, baseVersion: null, clientTime: '' };
    expect((await api.syncPush([op])).results[0]).toMatchObject({ status: 'BLOCKED_BY_POLICY', error: { code: 'MODULE_NOT_ENABLED' } });
    await expect(api.syncPull('customers', null)).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED', status: 403 });
    expect((await api.syncPull('masters', null)).changes.length).toBeGreaterThan(0);
    await kv.setItem(MOCK_DISABLED_MODULES_KEY, '[]');
    // Not recorded while blocked → the same operation is accepted (not a duplicate) after re-enabling.
    expect((await api.syncPush([op])).results[0]?.status).toBe('ACCEPTED');
  });

  it('is idempotent by operationId', async () => {
    const { api } = await mkAccepted();
    const op = { operationId: 'o1', entity: 'customer' as const, entityId: 'cx', op: 'CREATE' as const, payload: { name: 'X' }, baseVersion: null, clientTime: '' };
    expect((await api.syncPush([op])).results[0]?.status).toBe('ACCEPTED');
    expect((await api.syncPush([op])).results[0]?.status).toBe('DUPLICATE_ALREADY_PROCESSED');
  });
  it('validates visit workflow transitions', async () => {
    const { api } = await mkAccepted();
    // attendance first (backend 9a47ef3): an open attendance day before a visit check-in
    expect((await api.syncPush([{ operationId: 'o-att', entity: 'attendance', entityId: 'att-open', op: 'CREATE', payload: { checkInAt: '2000-01-01T00:00:00.000Z' }, baseVersion: null, clientTime: '' }])).results[0]).toMatchObject({ status: 'ACCEPTED' });
    const bad = await api.syncPush([{ operationId: 'o2', entity: 'visit', entityId: 'v-2026-12-14-1', op: 'ACTION', action: 'complete', payload: { status: 'COMPLETED' }, baseVersion: 1, clientTime: '' }]);
    expect(bad.results[0]).toMatchObject({ status: 'REJECTED', error: { code: 'INVALID_TRANSITION' } });
    const ok = await api.syncPush([{ operationId: 'o3', entity: 'visit', entityId: 'v-2026-12-14-1', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS' }, baseVersion: 1, clientTime: '' }]);
    expect(ok.results[0]).toMatchObject({ status: 'ACCEPTED', serverVersion: 2 });
  });
  it('detects stale baseVersion as CONFLICT', async () => {
    const { api } = await mkAccepted();
    const r = await api.syncPush([{ operationId: 'o4', entity: 'customer', entityId: 'c-1', op: 'UPDATE', payload: { name: 'Y' }, baseVersion: 0, clientTime: '' }]);
    expect(r.results[0]).toMatchObject({ status: 'CONFLICT', serverRecord: { id: 'c-1', version: 1 } });
  });
  it('pulls customers with an incremental cursor', async () => {
    const { api } = mk();
    const p1 = await api.syncPull('customers', null);
    expect(p1.changes.length).toBe(6);
    const p2 = await api.syncPull('customers', p1.nextCursor);
    expect(p2.changes).toHaveLength(0);
    expect((await api.syncPull('customers', 'garbage')).resetRequired).toBe(true);
  });
  it('throws NETWORK_ERROR when offline', async () => {
    await expect(mk(false).api.appConfig()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });
  it('dev policy override drives force update', async () => {
    const kv = kvMem();
    const { api } = mk(true, kv);
    expect(evaluateVersionPolicy(5, await api.appConfig()).kind).toBe('OK');
    await kv.setItem(MOCK_POLICY_KEY, JSON.stringify({ minimumSupportedBuild: 6 }));
    expect(evaluateVersionPolicy(5, await api.appConfig()).kind).toBe('FORCE_UPDATE');
  });
});
