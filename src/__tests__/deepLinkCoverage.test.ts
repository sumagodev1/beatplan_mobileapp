/**
 * PHASE10 §5: every notification the server can send (catalogue generated from the backend by gen:api) opens a phone
 * screen, or is explicitly inbox-only. The target screens exist as route files.
 */
import { NOTIFICATION_CATALOGUE } from '../core/api/notificationCatalogue.generated';
import { INBOX_ONLY, linkOf, WEB_ONLY_ROUTES } from '../core/fieldwork/notifications';

// No @types/node in this app: minimal typings for what is used here.
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs') as { existsSync(p: string): boolean; readFileSync(p: string, enc?: 'utf8'): string };
const path = require('path') as { resolve(...p: string[]): string; join(...p: string[]): string };
const { createHash } = require('crypto') as { createHash(a: 'sha256'): { update(b: string): { digest(e: 'hex'): string } } };
/* eslint-enable @typescript-eslint/no-require-imports */
declare const __dirname: string;
const APP = path.resolve(__dirname, '../app');
/** '/(app)/team/exception/[id]' → src/app/(app)/team/exception/[id].tsx (or …/index.tsx). */
function routeFileExists(pathname: string): boolean {
  const base = path.join(APP, pathname);
  return fs.existsSync(`${base}.tsx`) || fs.existsSync(path.join(base, 'index.tsx'));
}
const entries = NOTIFICATION_CATALOGUE.entries;

describe('deep-link coverage (§5)', () => {
  it('the generated catalogue has the 69 events', () => {
    expect(entries.length).toBe(69);
  });

  // P11-C49 (server 1ab8f41): a handed-over visit given back, or work that came after a hand-over. The holder's link
  // opens the visit; the person who sent the work gets the day's plan instead (the server sets it per recipient).
  it.each(['visit.handover_returned', 'visit.handover_conflict'])('%s: the visit, or the plan of that day', (key) => {
    const e = entries.find((x) => x.key === key)!;
    expect(e).toMatchObject({ event: 'REASSIGNMENT', link: { route: 'visit', params: { id: 'visitId' } } });
    const visit = linkOf({ route: 'visit', params: { id: 'v-1' } }, e.event, key)!;
    expect(routeFileExists(visit.pathname)).toBe(true);
    expect(Object.values(visit.params ?? {})).toContain('v-1');
    const plan = linkOf({ route: 'plans', params: { date: '2026-12-29' } }, e.event, key);
    expect(plan).not.toBeNull();
    expect(routeFileExists(plan!.pathname)).toBe(true);
  });

  // Phase 11 (server 6402861 / 0cea94c): four events whose work is done on the web (an export to download, a KPI
  // definition or a productive-day rule to set up). The server sends no link; a tap opens the phone's inbox, where the
  // server's own text says what it is about — no phone screen pretends to handle it.
  it.each([
    ['export.ready', 'EXPORT_READY'],
    ['export.failed', 'EXPORT_READY'],
    ['policy.productive_rule_option', 'PRODUCT_NOTICE'],
    ['kpi.definition_needed', 'PRODUCT_NOTICE'],
  ])('%s (%s): no link from the server, a tap opens the inbox', (key, event) => {
    const e = entries.find((x) => x.key === key)!;
    expect(e).toMatchObject({ event, link: null });
    expect(linkOf(null, event, key)).toBeNull();
    expect(linkOf(null, event, null)).toBeNull();
  });

  it.each(entries.map((e) => [e.key, e] as const))('%s opens a screen or is inbox-only', (_k, e) => {
    // The server fills the template params with ids: any non-empty value stands in for them here.
    const params = Object.fromEntries(Object.keys(e.link?.params ?? {}).map((p) => [p, `x-${p}`]));
    const link = linkOf(e.link ? { route: e.link.route, params } : null, e.event, e.key);
    if (!e.link || INBOX_ONLY.includes(e.key)) {
      expect(link).toBeNull();
      return;
    }
    expect(link).not.toBeNull();
    expect(routeFileExists(link!.pathname)).toBe(true);
    // A link naming a record opens that record (its id travels), not only a list.
    if ('id' in e.link.params && link!.params) expect(Object.values(link!.params)).toContain('x-id');
  });

  it('every route key the server knows maps to an existing screen, or its page is on the web only', () => {
    for (const r of WEB_ONLY_ROUTES) {
      expect(NOTIFICATION_CATALOGUE.routes).toContain(r);
      expect(linkOf({ route: r, params: { id: 'x' } })).toBeNull();
    }
    for (const r of NOTIFICATION_CATALOGUE.routes.filter((x) => !WEB_ONLY_ROUTES.includes(x))) {
      const link = linkOf({ route: r, params: {} });
      expect([r, link && routeFileExists(link.pathname)]).toEqual([r, true]);
    }
  });

  it('§11.9.7 plan.cancelled opens my daily plan, whose screen says why it is gone', () => {
    const link = { route: 'plans', params: { id: 'p1' } };
    expect(linkOf(link, 'WORKFLOW_UPDATE', 'plan.cancelled')).toEqual({ pathname: '/(app)/day-plan', params: { id: 'p1' } });
    expect(linkOf({ route: 'plans', params: { id: 'p1', weekPlanId: 'w1' } }, 'WORKFLOW_UPDATE', 'plan.cancelled')).toEqual({ pathname: '/(app)/plans', params: { plan: 'w1' } });
    expect(linkOf({ route: 'plans', params: {} }, 'WORKFLOW_UPDATE', 'plan.cancelled')).toEqual({ pathname: '/(app)/plans' });
    // a published / approved weekly plan opens its week
    expect(linkOf(link, 'WORKFLOW_UPDATE', 'plan.published')).toEqual({ pathname: '/(app)/plans', params: { plan: (link.params as { id: string }).id } });
  });

  it('simulator part 2 N6: plan.rejected opens the plans of its first day (the closed plan is shown there with its reason)', () => {
    expect(linkOf({ route: 'plans', params: { id: 'w9', date: '2027-01-18' } }, 'PLAN_REJECTED', 'plan.rejected')).toEqual({ pathname: '/(app)/plans', params: { week: '2027-01-18', plan: 'w9' } });
    expect(linkOf({ route: 'plans', params: { date: '2027-01-18' } }, 'PLANNING', 'planning.reschedule')).toEqual({ pathname: '/(app)/plans', params: { week: '2027-01-18' } });
  });

  it('simulator part 2 N3: approval.decided opens the requester\'s own item, never the approvals inbox', () => {
    const decided = (route: string, params: Record<string, string>) => linkOf({ route, params: { requestId: 'apr-1', ...params } }, 'APPROVAL_DECIDED', 'approval.decided');
    expect(decided('leave', { id: 'l1' })).toEqual({ pathname: '/(app)/leave' });
    expect(decided('expenses', { id: 'e1' })).toEqual({ pathname: '/(app)/expenses/[id]', params: { id: 'e1' } });
    // simulator round 3: a decided correction opens its day
    expect(decided('attendance', { date: '2027-01-04' })).toEqual({ pathname: '/(app)/attendance/day', params: { date: '2027-01-04' } });
    expect(decided('plans', { id: 'p1', date: '2027-01-04' })).toEqual({ pathname: '/(app)/plans', params: { week: '2027-01-04', plan: 'p1' } });
    expect(decided('visit', { id: 'v1' })).toEqual({ pathname: '/(app)/visit/[id]', params: { id: 'v1' } });
    expect(decided('tasks', { id: 't1' })).toEqual({ pathname: '/(app)/tasks/[id]', params: { id: 't1' } });
    expect(decided('targets', {})).toEqual({ pathname: '/(app)/targets' });
    expect(decided('customer', { id: 'c1' })).toEqual({ pathname: '/(app)/customer/[id]', params: { id: 'c1' } });
    expect(decided('record', { entityKey: 'shelf_check', id: 'r1' })).toEqual({ pathname: '/(app)/records/[entity]/[id]', params: { entity: 'shelf_check', id: 'r1' } });
    for (const route of ['leave', 'expenses', 'attendance', 'plans', 'visit', 'tasks', 'targets', 'customer', 'record', 'exceptions']) {
      expect(decided(route, { id: 'x', date: '2027-01-04', entityKey: 'k' })?.pathname).not.toMatch(/approvals/);
    }
    // an old notification keeps its approvals link
    expect(linkOf({ route: 'approvals', params: { id: 'apr-1' } }, 'APPROVAL_DECIDED', 'approval.decided')).toEqual({ pathname: '/(app)/approvals/[id]', params: { id: 'apr-1' } });
  });

  it('inbox-only keys are real catalogue keys (no stale names)', () => {
    for (const k of INBOX_ONLY) expect(entries.some((e) => e.key === k)).toBe(true);
  });

  it('records: entity + id → the record screen', () => {
    expect(linkOf({ route: 'record', params: { entityKey: 'asset', id: 'r1' } }, 'WORKFLOW_UPDATE', 'workflow.notify')).toEqual({ pathname: '/(app)/records/[entity]/[id]', params: { entity: 'asset', id: 'r1' } });
    expect(linkOf({ route: 'tasks', params: { id: 't1' } }, 'TASK_UPDATE', 'task.submitted')).toEqual({ pathname: '/(app)/team/task/[id]', params: { id: 't1' } });
    expect(linkOf({ route: 'attendance', params: { userId: 'u-1' } }, 'EMPLOYEE_OFFLINE', 'tracking.offline')).toEqual({ pathname: '/(app)/team/member/[userId]', params: { userId: 'u-1' } });
    expect(linkOf({ route: 'leave', params: { id: 'l1' } }, 'LEAVE_REQUEST', 'leave.requested')).toBeNull();
  });

  const back = process.env.BEATPLAN_BACK_DIR;
  (back ? it : it.skip)('generated catalogue matches the backend (re-run gen:api when this fails)', () => {
    const src = path.join(path.resolve(back!), 'src/notifications/catalogue.ts');
    const committed = fs.readFileSync(path.resolve(__dirname, '../core/api/notificationCatalogue.generated.ts'), 'utf8').split('\n')[0];
    expect(committed).toBe(`// notification-catalogue-sha256: ${createHash('sha256').update(fs.readFileSync(src, 'utf8')).digest('hex')}`);
  });
});
