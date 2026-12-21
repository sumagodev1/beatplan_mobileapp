/**
 * Phase 8 client / UI review fixes (docs/generated/PHASE8_CODE_REVIEW_CLIENTS.md M10–M15, L7–L9, L12, L13 and
 * PHASE8_UI_REVIEW.md M11, M12, L10–L12, L14), pure and data parts: plan approval snapshot rows (person, stops, day
 * changes), change request never sent with an invented version, issue paging / boxes, my week summary (server nulls
 * kept), the repository queries (one IN query for visits, limited customer search, plans prune by period end), the sync
 * engine's after-pull hook, the "My plan" drawer item, and the mock server's `box` filter.
 */
import { changeRequestBody, PlanVersionUnknownError, planApprovalRows, PLAN_APPROVAL_MAX_LINES } from '../core/plans';
import { mergeIssuePages, parseIssuePage, ISSUE_BOXES } from '../core/issues';
import { parseWeekSummary } from '../core/weekSummary';
import { createRepositories, IN_CHUNK, PLANS_WINDOW_DAYS } from '../core/db/repositories';
import { SyncEngine } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import type { LocalApplier, PullDataset } from '../core/sync/types';
import { describeError } from '../core/api/errorText';
import { ApiError } from '../core/api/types';
import { resolveNavigation } from '../ui/navItems';
import { demoBootstrap, FIELD_EMPLOYEE_PERMISSIONS } from '../core/api/mockData';
import { createMockApi } from '../core/api/mockApi';
import { MOCK_AUTH_STATE_KEY } from '../core/api/mockAuth';
import { SEED_LOCATION_DISCLOSURE_VERSION } from '../core/authz';
import type { Bootstrap } from '../core/api/contracts';

const row = (id: string) => ({ id, title: id, status: 'OPEN', statusCategory: 'OPEN', commentCount: 0, version: 1, createdAt: '', updatedAt: '' });

describe('plan approval summary rows (UI review M11)', () => {
  it('plan: person, kind, period, stops and stops per day (bad day rows dropped)', () => {
    const rows = planApprovalRows('plan', {
      kind: 'WEEK', periodStart: '2026-12-14T00:00:00Z', periodEnd: '2026-12-20', ownerName: 'Rahul Patil', itemCount: 30, visitCount: 28,
      days: [{ date: '2026-12-14', count: 6 }, { date: 'bad', count: 2 }, { date: '2026-12-15', count: 'x' }, { date: '2026-12-16', count: 0 }],
    })!;
    expect(rows.map((r) => r.key)).toEqual(['owner', 'kind', 'period', 'stops', 'days']);
    expect(rows.find((r) => r.key === 'owner')).toMatchObject({ type: 'text', value: 'Rahul Patil' });
    expect(rows.find((r) => r.key === 'period')).toMatchObject({ from: '2026-12-14', to: '2026-12-20' });
    expect(rows.find((r) => r.key === 'stops')).toMatchObject({ type: 'count', value: 28 }); // visits first, else items
    expect(rows.find((r) => r.key === 'days')).toEqual({ key: 'days', labelKey: 'plan.approval.days', type: 'days', days: [{ date: '2026-12-14', count: 6 }, { date: '2026-12-16', count: 0 }], more: 0 });
  });
  it('§11.9 final shape: UPDATE lines (date moved → MOVE, else CHANGE), at most 50 sent + lineCount → "+N more"', () => {
    const sent = Array.from({ length: 50 }, (_, i) => ({ action: 'UPDATE', customerName: `C${i}`, customerCode: null, fromDate: '2026-12-16', toDate: i ? '2026-12-18' : '2026-12-16' }));
    const l = planApprovalRows('plan_change', { planKind: 'WEEK', added: 0, removed: 0, updated: 120, reason: 'r', ownerName: 'R', lines: sent, lineCount: 120 })!.find((r) => r.key === 'lines')!;
    expect(l.type === 'lines' && l.lines.slice(0, 2).map((x) => x.action)).toEqual(['CHANGE', 'MOVE']);
    expect(l.type === 'lines' && l.more).toBe(120 - PLAN_APPROVAL_MAX_LINES);
  });
  it('plan_change: counts, the first diff lines (customer · from → to) and "+N more"; older snapshots still read', () => {
    const lines = Array.from({ length: PLAN_APPROVAL_MAX_LINES + 3 }, (_, i) => ({ action: 'RESCHEDULE', customerName: `C${i}`, fromDate: '2026-12-16', toDate: '2026-12-18' }));
    const rows = planApprovalRows('plan_change', { planKind: 'WEEK', ownerName: 'Rahul', added: 1, removed: 0, updated: 11, reason: 'Market day', lines: [{ action: 'ADD', customerCode: 'OUT-1', toDate: '2026-12-17' }, { action: 'REMOVE', fromDate: '2026-12-16' }, 'junk', ...lines] })!;
    const l = rows.find((r) => r.key === 'lines')!;
    expect(l.type === 'lines' && l.lines.slice(0, 3)).toEqual([
      { action: 'ADD', customer: 'OUT-1', from: null, to: '2026-12-17' },
      { action: 'REMOVE', customer: null, from: '2026-12-16', to: null },
      { action: 'MOVE', customer: 'C0', from: '2026-12-16', to: '2026-12-18' },
    ]);
    expect(l.type === 'lines' && [l.lines.length, l.more]).toEqual([PLAN_APPROVAL_MAX_LINES, 5]);
    expect(rows.map((r) => r.key)).toEqual(['owner', 'planKind', 'added', 'removed', 'updated', 'lines', 'reason']);
    // A snapshot from before §11.9 (no owner / lines) keeps the old rows.
    expect(planApprovalRows('plan_change', { planKind: 'DAY', added: 1, removed: 1, updated: 0, reason: 'x' })!.map((r) => r.key)).toEqual(['planKind', 'added', 'removed', 'updated', 'reason']);
    expect(planApprovalRows('asset', {})).toBeNull();
  });
});

describe('change request version (client review L8)', () => {
  it('never sends version 0: a plan without a version is refused', () => {
    expect(() => changeRequestBody({ version: null }, 'r', [{ action: 'REMOVE', itemId: 'a' }])).toThrow(PlanVersionUnknownError);
    expect(changeRequestBody({ version: 0 }, 'r', [{ action: 'REMOVE', itemId: 'a' }]).version).toBe(0); // a real 0 is the server's
  });
  it('the refusal reads as its own message', () => {
    expect(describeError(new ApiError('CONFLICT', 'x', true, { reason: 'PLAN_VERSION_UNKNOWN' }))).toEqual({ key: 'errors.planning.PLAN_VERSION_UNKNOWN' });
  });
});

describe('issues paging and boxes (client review M13)', () => {
  it('boxes are all / raised / assigned', () => expect(ISSUE_BOXES).toEqual(['all', 'raised', 'assigned']));
  it('reads one page from the envelope; no pagination → last page', () => {
    expect(parseIssuePage([row('a'), { bad: 1 }], { hasMore: true, page: 2, pageSize: 25, total: 60 }, 2)).toMatchObject({ page: 2, hasMore: true, total: 60, items: [{ id: 'a' }] });
    expect(parseIssuePage([row('a')], null, 1)).toMatchObject({ page: 1, hasMore: false, total: null });
  });
  it('pages are appended once (a row that moved to the next page is not shown twice)', () => {
    const p1 = parseIssuePage([row('a'), row('b')], null, 1).items;
    const p2 = parseIssuePage([row('b'), row('c')], null, 2).items;
    expect(mergeIssuePages(p1, p2).map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });
  it('mock server: `assigned` shows issues routed to me, `raised` only mine, `all` both; pages of 25', async () => {
    const m = new Map<string, string>();
    const kv = { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
    const mk = () => createMockApi({ kv, platform: 'android', buildNumber: 5, isOnline: () => true, today: () => '2026-12-16', latencyMs: 0, now: () => Date.parse('2026-12-16T06:00:00Z') });
    const api = mk();
    await api.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? 't1' });
    for (let i = 1; i <= 27; i++) await api.createIssue({ operationId: `i${i}`, title: `Issue ${i}`, description: null });
    const first = await api.myIssues('all', 1);
    expect([first.items.length, first.hasMore, first.total]).toEqual([25, true, 27]);
    expect((await api.issue('iss-1')).canComment).toBe(true);
    expect((await api.myIssues('all', 2)).items).toHaveLength(2);
    expect((await api.myIssues('assigned', 1)).items).toHaveLength(0);
    // The manager (owner) sees them under "With me" and "All", not under "Raised by me".
    const raw = JSON.parse(m.get(MOCK_AUTH_STATE_KEY) ?? '{}') as Record<string, unknown>;
    m.set(MOCK_AUTH_STATE_KEY, JSON.stringify({ ...raw, currentUserId: 'u-2' }));
    const mgr = mk();
    expect((await mgr.myIssues('assigned', 1)).total).toBe(27);
    expect((await mgr.myIssues('all', 1)).total).toBe(27);
    expect((await mgr.myIssues('raised', 1)).total).toBe(0);
  });
});

describe('my week summary (client review L13)', () => {
  const fig = { planned: 20, completed: 12, missed: 1, pending: 2, carriedForward: 3, adherencePct: 55.5, coveragePct: null, achievementPct: null };
  it('my row (employees[0]) with server nulls kept; totals as fallback; unreadable → null', () => {
    const s = parseWeekSummary({ periodStart: '2026-12-14', periodEnd: '2026-12-20', periodLabel: 'W51', frozen: false, totals: { ...fig, planned: 999 }, employees: [{ ...fig, userId: 'u-1' }] })!;
    expect(s.figures).toEqual(fig);
    expect(parseWeekSummary({ periodStart: '2026-12-14', periodEnd: '2026-12-20', totals: fig, employees: [] })!.figures.planned).toBe(20);
    expect(parseWeekSummary({ periodStart: '2026-12-14', periodEnd: '2026-12-20', employees: [] })).toBeNull();
    expect(parseWeekSummary({ nope: 1 })).toBeNull();
  });
});

type Call = { sql: string; params: unknown[] };
function fakeDb(rows: (sql: string, params: unknown[]) => unknown[] = () => []) {
  const calls: Call[] = [];
  const fake = {
    withTransactionAsync: async (fn: () => Promise<void>) => fn(),
    runAsync: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return { changes: sql.startsWith('DELETE FROM plans') ? 2 : 0 };
    },
    getFirstAsync: async () => null,
    getAllAsync: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return rows(sql, params);
    },
  };
  return { calls, fake };
}

describe('repository queries', () => {
  it('visits.existing: one IN query per 900 ids (UI review L10 / client review M12)', async () => {
    const ids = Array.from({ length: IN_CHUNK + 5 }, (_, i) => `v${i}`);
    const { calls, fake } = fakeDb((_sql, params) => (params as string[]).filter((p) => p.endsWith('1')).map((id) => ({ id })));
    const repos = createRepositories(async () => fake as never);
    const have = await repos.visits.existing([...ids, 'v1']);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.sql).toMatch(/^SELECT id FROM visits WHERE id IN \(/);
    expect(calls[0]!.params).toHaveLength(IN_CHUNK);
    expect(have.has('v1') && have.has('v901') && !have.has('v2')).toBe(true);
    expect(await createRepositories(async () => fake as never).visits.existing([])).toEqual(new Set());
  });
  it('customers.search: limited, escaped LIKE, added customers excluded, empty needle asks nothing (client review M15)', async () => {
    const { calls, fake } = fakeDb(() => [{ id: 'c1', name: 'Shree 50% Store', code: null }]);
    const repos = createRepositories(async () => fake as never);
    expect(await repos.customers.search('  ')).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(await repos.customers.search('50%', 5, ['c9'])).toEqual([{ id: 'c1', name: 'Shree 50% Store', code: null }]);
    expect(calls[0]!.sql).toMatch(/LIMIT \?$/);
    expect(calls[0]!.sql).toMatch(/NOT IN \(\?\)/);
    expect(calls[0]!.params).toEqual(['%50\\%%', '%50\\%%', 'c9', 5]);
  });
  it('plans prune by period end, items first, in one transaction; after the plans pull with the org day − 35 (client review M11)', async () => {
    const { calls, fake } = fakeDb();
    const repos = createRepositories(async () => fake as never, { today: () => '2026-12-21' });
    expect(PLANS_WINDOW_DAYS).toBe(35);
    expect(await repos.plans.pruneEndedBefore('2026-11-16')).toBe(2);
    expect(calls.map((c) => [c.sql.split(' WHERE')[0], c.params])).toEqual([['DELETE FROM plan_items', ['2026-11-16']], ['DELETE FROM plans', ['2026-11-16']]]);
    calls.length = 0;
    await repos.applier.afterPull!('plans');
    expect(calls.map((c) => c.params[0])).toEqual(['2026-11-16', '2026-11-16']);
    calls.length = 0;
    await repos.applier.afterPull!('customers');
    expect(calls).toEqual([]);
  });
  it('the prune window follows policy planning.syncPullWindowDays (§11.10 P8-S4); absent / invalid → 35', async () => {
    const { calls, fake } = fakeDb();
    let windowDays: unknown = 14;
    const repos = createRepositories(async () => fake as never, { today: () => '2026-12-21', plansWindowDays: () => windowDays as number });
    await repos.applier.afterPull!('plans');
    expect(calls.map((c) => c.params[0])).toEqual(['2026-12-07', '2026-12-07']);
    calls.length = 0;
    windowDays = undefined;
    await repos.applier.afterPull!('plans');
    expect(calls.map((c) => c.params[0])).toEqual(['2026-11-16', '2026-11-16']);
    calls.length = 0;
    windowDays = -3;
    await repos.applier.afterPull!('plans');
    expect(calls.map((c) => c.params[0])).toEqual(['2026-11-16', '2026-11-16']);
  });
});

describe('sync engine: afterPull runs once the dataset reached its last page', () => {
  it('called after the last page only, not on a skipped dataset', async () => {
    const after: PullDataset[] = [];
    const applier: LocalApplier = { onAccepted: async () => {}, applyChanges: async () => {}, resetDataset: async () => {}, applyServerRecord: async () => {}, afterPull: async (ds) => void after.push(ds) };
    let page = 0;
    const transport = {
      push: async () => ({ results: [] }),
      pull: async (ds: PullDataset) => {
        if (ds === 'beats') throw Object.assign(new Error('x'), { code: 'MODULE_NOT_ENABLED' });
        page++;
        return { changes: [], nextCursor: `c${page}`, hasMore: ds === 'plans' && page < 3, resetRequired: false };
      },
    };
    const engine = new SyncEngine({ store: new MemoryOutboxStore(), applier, cursors: new MemoryCursorStore(), transport: transport as never, uuid: () => 'op', jitter: () => 1, datasets: ['plans', 'beats'] });
    await engine.syncNow();
    expect(after).toEqual(['plans']);
    expect(page).toBe(3);
  });
});

describe('"My plan" drawer item (client review M14)', () => {
  it('the server item `plans` opens its own screen for a field user (gate mobile.plans)', () => {
    const boot = { ...demoBootstrap, permissions: [...FIELD_EMPLOYEE_PERMISSIONS], navigation: null } as unknown as Bootstrap;
    const nav = resolveNavigation(boot);
    expect(nav.drawer.find((e) => e.key === 'plans')).toMatchObject({ href: '/(app)/plans', labelKey: 'plan.viewWeek' });
    const without = resolveNavigation({ ...boot, modules: boot.modules.filter((m) => m !== 'beat_planning') } as Bootstrap);
    expect(without.drawer.some((e) => e.key === 'plans')).toBe(false);
  });
});
