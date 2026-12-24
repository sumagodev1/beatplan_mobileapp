/**
 * Code review 3 D: after `resetRequired` the phone no longer wipes a collection before pulling it again. The rows stay
 * and are overwritten by the pull; after its LAST page the rows the server did not send go — never a row with unsent
 * work. A pull cut short keeps everything (also across a restart: the reset is noted in the database). Every collection
 * with a reset: customers, visits, attendance, masters, terminology, beats, plans and the field collections.
 * Real migrations (node:sqlite stand-in), the real repositories and the mock server's full pulls.
 */
import { createMockApi } from '../core/api/mockApi';
import { getDb, wipeDatabase } from '../core/db/database';
import { createRepositories } from '../core/db/repositories';
import { SqliteCursorStore, SqliteOutboxStore } from '../core/db/sqliteStores';
import { DEFAULT_DATASETS, SyncEngine, TransportError } from '../core/sync/syncEngine';
import type { PullDataset, PullResponse } from '../core/sync/types';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(6)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

const kv = () => {
  const m = new Map<string, string>();
  return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
};
const api = createMockApi({ kv: kv(), platform: 'android', buildNumber: 5, isOnline: () => true, today: () => '2026-12-23', latencyMs: 0 });

/** Where a stale row of each collection lives, and whether that collection protects rows with unsent work. */
const STALE: Record<string, { insert: string; count: string; protects: boolean }> = {
  customers: { insert: "INSERT INTO customers (id, name, version, updated_at) VALUES (?, 'Gone', 1, 1)", count: 'SELECT COUNT(*) AS n FROM customers WHERE id = ?', protects: true },
  visits: { insert: "INSERT INTO visits (id, customer_id, planned_date, sequence, status, version, updated_at) VALUES (?, 'c-x', '2026-12-23', 9, 'PLANNED', 1, 1)", count: 'SELECT COUNT(*) AS n FROM visits WHERE id = ?', protects: true },
  attendance: { insert: "INSERT INTO attendance (id, date, version, updated_at) VALUES (?1, ?1, 1, 1)", count: 'SELECT COUNT(*) AS n FROM attendance WHERE id = ?', protects: true },
  masters: { insert: "INSERT INTO masters (list_key, code, labels, sort, id, active) VALUES ('gone_list', ?, '{}', 1, 'gone-id', 1)", count: "SELECT COUNT(*) AS n FROM masters WHERE code = ?", protects: false },
  terminology: { insert: "INSERT INTO terminology (key, labels) VALUES (?, '{}')", count: 'SELECT COUNT(*) AS n FROM terminology WHERE key = ?', protects: false },
  beats: { insert: "INSERT INTO beats (id, name, data, version, updated_at) VALUES (?, 'Gone', '{}', 1, 1)", count: 'SELECT COUNT(*) AS n FROM beats WHERE id = ?', protects: false },
  plans: { insert: "INSERT INTO plans (id, kind, period_start, period_end, data, version, updated_at) VALUES (?, 'DAY', '2026-12-23', '2026-12-23', '{}', 1, 1)", count: 'SELECT COUNT(*) AS n FROM plans WHERE id = ?', protects: false },
};
const field = (ds: string) => ({
  insert: `INSERT INTO field_records (entity, id, dataset, version, record, updated_at) VALUES ('x', ?, '${ds}', 1, '{}', 1)`,
  count: 'SELECT COUNT(*) AS n FROM field_records WHERE id = ?',
  protects: true,
});

describe.each(DEFAULT_DATASETS.map((ds) => [ds]))('%s: reset keeps rows until the full pull completed', (ds) => {
  const spec = STALE[ds] ?? field(ds);
  it('keeps everything while the pull is under way; afterwards only what the server sent (and unsent work) stays', async () => {
    await wipeDatabase();
    const d = await getDb();
    const repos = createRepositories(getDb);
    // the demo role may not read every collection (custom records): two server records of its own then
    const own = (id: string) => ({ entity: 'entity_record', id, version: 1, deleted: false, record: { id, entityKey: 'asset', data: { name: id }, version: 1 } });
    const full = await api.syncPull(ds as PullDataset, null).catch(() => ({ changes: [own('r-1'), own('r-2')] }) as unknown as PullResponse);
    if (!full.changes.length) return; // nothing to pull for this demo user (attendance)
    // the phone's copy before the reset: what the server still sends, plus rows it does not send any more
    await repos.applier.applyChanges(ds as PullDataset, full.changes);
    await d.runAsync(spec.insert, ['stale-1']);
    if (spec.protects) {
      await d.runAsync(spec.insert, ['stale-2']);
      await new SqliteOutboxStore(getDb).insert({
        operationId: 'op-unsent', seq: 1, entity: 'customer', entityId: 'stale-2', op: 'UPDATE', action: null, payload: {}, baseVersion: 1, dependsOn: null, status: 'QUEUED',
        attempts: 0, nextAttemptAt: 0, clientTime: '2026-12-23T09:00:00.000Z', createdAt: 1, updatedAt: 1, resolution: null, localChange: null,
      });
    }
    const count = async (id: string) => (await d.getFirstAsync<{ n: number }>(spec.count, [id]))!.n;

    await repos.applier.beginReset!(ds as PullDataset);
    // the first page of the new full pull arrived; the pull is cut short here (or the app is killed)
    await repos.applier.applyChanges(ds as PullDataset, full.changes.slice(0, 1));
    expect(await count('stale-1')).toBe(1);
    // a restart: a new repositories object (the reset is noted in the database), the pull completes
    const again = createRepositories(getDb);
    await again.applier.applyChanges(ds as PullDataset, full.changes.slice(1));
    await again.applier.finishReset!(ds as PullDataset);
    expect(await count('stale-1')).toBe(0);
    if (spec.protects) expect(await count('stale-2')).toBe(1);
    // what the server sent is all there
    const live = full.changes.filter((c) => !c.deleted);
    for (const c of live.slice(0, 3)) {
      const key = ds === 'masters' ? 'SELECT COUNT(*) AS n FROM masters WHERE id = ? OR list_key || \':\' || code = ?' : null;
      const n = key ? (await d.getFirstAsync<{ n: number }>(key, [c.id, c.id]))!.n : await count(c.id);
      expect(n).toBeGreaterThan(0);
    }
    // the next ordinary page sweeps nothing
    await again.applier.finishReset!(ds as PullDataset);
    if (spec.protects) expect(await count('stale-2')).toBe(1);
  });
});

describe('visits through the real engine', () => {
  async function setup() {
    await wipeDatabase();
    const repos = createRepositories(getDb);
    const cursors = new SqliteCursorStore(getDb);
    let cut = false;
    const transport = {
      push: async () => [],
      pull: async (ds: PullDataset, c: string | null): Promise<PullResponse> => {
        if (ds === 'visits' && c === 'legacy') return { changes: [], nextCursor: '0', hasMore: false, resetRequired: true };
        if (cut && ds === 'visits') throw new TransportError('NETWORK_ERROR', 'offline', true);
        return api.syncPull(ds, c);
      },
    };
    const engine = new SyncEngine({ store: new SqliteOutboxStore(getDb), transport, cursors, applier: repos.applier, uuid: () => 'u', datasets: ['visits'] as never });
    await engine.syncNow({ force: true });
    return { repos, cursors, engine, cut: (v: boolean) => void (cut = v) };
  }

  it('a reset whose pull is cut short leaves today\'s visits on the phone; the next complete pull tidies up', async () => {
    const { repos, cursors, engine, cut } = await setup();
    const today = (await repos.visits.listForDate('2026-12-23')).map((v) => v.id).sort();
    expect(today.length).toBeGreaterThan(0);
    const d = await getDb();
    await d.runAsync("INSERT INTO visits (id, customer_id, planned_date, sequence, status, version, updated_at) VALUES ('gone', 'c-x', '2026-12-23', 9, 'PLANNED', 1, 1)");
    await cursors.set('visits', 'legacy');
    cut(true);
    const r = await engine.syncNow({ force: true });
    expect(r.error).toBe('NETWORK_ERROR');
    expect((await repos.visits.listForDate('2026-12-23')).map((v) => v.id).sort()).toEqual([...today, 'gone'].sort());
    cut(false);
    await engine.syncNow({ force: true });
    expect((await repos.visits.listForDate('2026-12-23')).map((v) => v.id).sort()).toEqual(today);
  });

  it('the follow-up the person asked for on a visit survives the reset', async () => {
    const { repos, cursors, engine } = await setup();
    const [v] = await repos.visits.listForDate('2026-12-23');
    const asked = { kind: 'TASK', at: '2026-12-23T10:00:00.000Z' };
    await repos.visits.setExtras(v!.id, { ...(await repos.visits.extras(v!.id)), _followUpRequested: asked });
    await cursors.set('visits', 'legacy');
    await engine.syncNow({ force: true });
    expect((await repos.visits.extras(v!.id))._followUpRequested).toEqual(asked);
  });
});
