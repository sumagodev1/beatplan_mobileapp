/**
 * PHASE10 §5: every notification the server can send (catalogue generated from the backend by gen:api) opens a phone
 * screen, or is explicitly inbox-only. The target screens exist as route files.
 */
import { NOTIFICATION_CATALOGUE } from '../core/api/notificationCatalogue.generated';
import { INBOX_ONLY, linkOf } from '../core/fieldwork/notifications';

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
  it('the generated catalogue has the 62 events', () => {
    expect(entries.length).toBe(62);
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

  it('every route key the server knows maps to an existing screen', () => {
    for (const r of NOTIFICATION_CATALOGUE.routes) {
      const link = linkOf({ route: r, params: {} });
      expect([r, link && routeFileExists(link.pathname)]).toEqual([r, true]);
    }
  });

  it('§11.9.7 plan.cancelled opens my daily plan, whose screen says why it is gone', () => {
    const link = { route: 'plans', params: { id: 'p1' } };
    expect(linkOf(link, 'WORKFLOW_UPDATE', 'plan.cancelled')).toEqual({ pathname: '/(app)/day-plan', params: { id: 'p1' } });
    expect(linkOf({ route: 'plans', params: { id: 'p1', weekPlanId: 'w1' } }, 'WORKFLOW_UPDATE', 'plan.cancelled')).toEqual({ pathname: '/(app)/plans', params: { plan: 'w1' } });
    expect(linkOf({ route: 'plans', params: {} }, 'WORKFLOW_UPDATE', 'plan.cancelled')).toEqual({ pathname: '/(app)/plans' });
    expect(linkOf(link, 'WORKFLOW_UPDATE', 'plan.published')).toEqual({ pathname: '/(app)/plans' });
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
