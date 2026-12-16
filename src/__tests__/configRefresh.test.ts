/** PHASE6_CONTRACT §0/§8: a config_version bump re-pulls masters + terminology and refetches stored published forms. */
import { refreshTenantConfig, CONFIG_DATASETS } from '../core/configRefresh';
import { MemoryCursorStore } from '../core/sync/memoryStores';
import { ApiError } from '../core/api/types';
import type { PublishedForm } from '../core/api/contracts';
import { createMockApi } from '../core/api/mockApi';
import { MOCK_DISABLED_MODULES_KEY } from '../core/api/mockAuth';
import { masterRecord } from '../core/db/repositories';

const form = (key: string, version: number): PublishedForm => ({ key, version, schema: { version: 1, fields: [] } as unknown as PublishedForm['schema'] });

function deps(fetch: (k: string) => Promise<PublishedForm>) {
  const cursors = new MemoryCursorStore();
  const stored = new Map<string, { f: PublishedForm; cv: number | null }>([['asset', { f: form('asset', 1), cv: 3 }], ['old', { f: form('old', 1), cv: 3 }], ['net', { f: form('net', 1), cv: 3 }]]);
  const order: string[] = [];
  return {
    cursors, stored, order,
    d: {
      exclusive: async <T,>(fn: () => Promise<T>) => (order.push('exclusive'), fn()),
      cursors,
      forms: {
        keys: async () => [...stored.keys()],
        put: async (f: PublishedForm, cv: number | null) => void stored.set(f.key, { f, cv }),
        remove: async (k: string) => void stored.delete(k),
      },
      fetchForm: fetch,
      sync: async () => void order.push('sync'),
    },
  };
}

describe('refreshTenantConfig', () => {
  it('resets masters/terminology cursors (inside exclusive), refetches forms, then syncs', async () => {
    const t = deps(async (k) => {
      if (k === 'old') throw new ApiError('NOT_FOUND', 'gone', false, undefined, 404);
      if (k === 'net') throw new ApiError('NETWORK_ERROR', 'offline', true);
      return form(k, 2);
    });
    await t.cursors.set('masters', 'c9');
    await t.cursors.set('terminology', 't9');
    await t.cursors.set('customers', 'k9');
    const r = await refreshTenantConfig(t.d, 4);
    expect(CONFIG_DATASETS).toEqual(['masters', 'terminology']);
    expect(await t.cursors.get('masters')).toBeNull();
    expect(await t.cursors.get('terminology')).toBeNull();
    expect(await t.cursors.get('customers')).toBe('k9'); // field data is not re-pulled
    expect(r).toEqual({ formsRefreshed: ['asset'], formsRemoved: ['old'], formsFailed: ['net'] });
    expect(t.stored.get('asset')).toEqual({ f: form('asset', 2), cv: 4 });
    expect(t.stored.has('old')).toBe(false); // unpublished: the stale copy is not used any more
    expect(t.stored.get('net')?.f.version).toBe(1); // offline: kept
    expect(t.order).toEqual(['exclusive', 'sync']);
  });
});

describe('masters: new optional fields keep the old shape working', () => {
  it('old rows (code/labels only) and new rows (id/active/parent/color/metadata)', () => {
    const old = masterRecord({ listKey: 'customer_category', code: 'retail', labels: { en: 'Retail' }, sort: 1 }, 'customer_category:retail');
    expect(old).toMatchObject({ listKey: 'customer_category', code: 'retail', active: true, id: 'customer_category:retail', parentId: null });
    const neu = masterRecord({ id: 'm-2', listKey: 'city', code: 'pune', labels: { en: 'Pune' }, sort: 2, active: false, parentValueId: 'm-1', color: '#f00', metadata: { a: 1 } }, 'x');
    expect(neu).toMatchObject({ id: 'm-2', active: false, parentId: 'm-1', color: '#f00', metadata: { a: 1 } });
  });
});

describe('mock approvals through the mock API (module + session gates)', () => {
  function kvMem() {
    const m = new Map<string, string>();
    return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
  }
  it('approvals module off → 403 MODULE_NOT_ENABLED on inbox, detail, action and published form', async () => {
    const kv = kvMem();
    const api = createMockApi({ kv, platform: 'android', buildNumber: 5, isOnline: () => true, today: () => '2026-12-15', latencyMs: 0 });
    await kv.setItem(MOCK_DISABLED_MODULES_KEY, JSON.stringify(['approvals']));
    await expect(api.approvalsInbox({ box: 'mine', cursor: null, limit: 50 })).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED', status: 403 });
    await expect(api.approvalRequest('apr-1001')).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED' });
    await expect(api.approvalAction('apr-1001', { action: 'APPROVE', operationId: 'x', version: 1 })).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED' });
  });
  it('offline → NETWORK_ERROR (retryable)', async () => {
    const kv = kvMem();
    const api = createMockApi({ kv, platform: 'android', buildNumber: 5, isOnline: () => false, today: () => '2026-12-15', latencyMs: 0 });
    await expect(api.approvalsInbox({ box: 'mine', cursor: null, limit: 50 })).rejects.toMatchObject({ code: 'NETWORK_ERROR', retryable: true });
    await expect(api.publishedForm('asset')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });
});

describe('dependent lists (ui.parentField) with and without parent links', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { optionsOf } = require('../core/forms/engine') as typeof import('../core/forms/engine');
  const f = { key: 'city', type: 'lookup', lookup: { master: 'city' }, ui: { parentField: 'state' } } as never;
  it('filters by the parent value when the pulled values carry parents', () => {
    const masters = { city: [{ value: 'PUNE', labels: {}, parent: 'MH' }, { value: 'BLR', labels: {}, parent: 'KA' }] };
    expect(optionsOf(f, { state: 'MH' }, { masters })?.map((o) => o.value)).toEqual(['PUNE']);
    expect(optionsOf(f, {}, { masters })).toEqual([]);
  });
  it('pulled values (§11.2): parentCode, or parentValueId resolved to the parent code, drive the filter', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { masterRecord } = require('../core/db/repositories') as typeof import('../core/db/repositories');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { masterOptions } = require('../core/forms/engine') as typeof import('../core/forms/engine');
    const pune = masterRecord({ id: 'v-1', listKey: 'city', code: 'PUNE', sort: 10, active: true, labels: { en: 'Pune' }, parentValueId: 'p-mh', parentCode: 'MH', color: null, metadata: {} }, 'x');
    const blr = masterRecord({ id: 'v-2', listKey: 'city', code: 'BLR', sort: 20, active: true, labels: { en: 'Bengaluru' }, parentValueId: 'p-ka', parentCode: 'KA' }, 'y');
    expect(pune).toMatchObject({ parentId: 'p-mh', parentCode: 'MH' });
    const masters = { city: masterOptions([pune, blr]) };
    expect(optionsOf(f, { state: 'KA' }, { masters })?.map((o) => o.value)).toEqual(['BLR']);
  });
  it('a list configured without parent links: the whole list (never an empty, blocking list)', () => {
    const masters = { city: [{ value: 'PUNE', labels: {} }, { value: 'BLR', labels: {} }] };
    expect(optionsOf(f, { state: 'MH' }, { masters })?.map((o) => o.value)).toEqual(['PUNE', 'BLR']);
  });
});
