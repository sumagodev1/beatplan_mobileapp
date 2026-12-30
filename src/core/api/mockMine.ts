/**
 * PHASE10 §11.9 mock of the customer page, task thread and my-submissions routes. Same rules as the server where the
 * phone can see them: module + permission gates, 404 for a record that is not mine, links that run out after five
 * minutes, idempotent comments, keyset pages.
 */
import { holdsKey, PERMISSION_GATES } from '../authz';
import { SUBMISSIONS_PAGE, TIMELINE_PAGE, type MineApi } from '../mine/api';
import { mySubmissionsSchema, type CustomerTimelineItem } from '../mine/reads';
import { teamTaskDetailSchema } from '../team/reads';
import type { KeyValue } from './mockApi';
import { ApiError } from './types';

type Rec = Record<string, unknown> & { id: string };
type Comment = { id: string; body: string; actorName: string; at: string; actorUserId?: string; source?: string; clientId?: string };
type State = { comments: Record<string, Comment[]>; keys: Record<string, true> };
const KEY = 'mock-mine-v1';
export const MOCK_LINK_MS = 5 * 60_000;
/** One-pixel pictures (blue, green): the mock has no file storage to serve real ones from. */
const PIXELS = [
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==',
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
];

export function createMockMine(deps: {
  kv: KeyValue;
  now: () => number;
  user: () => Promise<{ id: string; name: string; permissions: string[] }>;
  modules: () => Promise<readonly string[]>;
  customers: () => Promise<Rec[]>;
  visits: () => Promise<Rec[]>;
  tasks: () => Promise<Rec[]>;
  submissions: () => Promise<Rec[]>;
  formLabels: (key: string) => Record<string, string> | null;
}): MineApi {
  let state: State | null = null;
  const load = async (): Promise<State> => {
    const raw = state ? null : await deps.kv.getItem(KEY);
    return (state ??= raw ? (JSON.parse(raw) as State) : { comments: {}, keys: {} });
  };
  const notFound = () => new ApiError('NOT_FOUND', 'Not found', false, undefined, 404);
  async function guard(module: string, anyOf: readonly string[]) {
    if (!(await deps.modules()).includes(module)) throw new ApiError('MODULE_NOT_ENABLED', 'Module not enabled', false, { key: module }, 403);
    const u = await deps.user();
    if (!anyOf.some((k) => holdsKey(u.permissions, k))) throw new ApiError('FORBIDDEN', 'Missing permission', false, { permission: anyOf[0] }, 403);
    return u;
  }
  async function customer(id: string) {
    const c = (await deps.customers()).find((x) => x.id === id);
    if (!c) throw notFound();
    return c;
  }
  /** Keyset page over a newest-first list; the cursor is the last id of the page before. */
  function page<T>(all: readonly T[], idOf: (x: T) => string, cursor: string | null | undefined, size: number) {
    const from = cursor ? all.findIndex((x) => idOf(x) === cursor) + 1 : 0;
    if (cursor && !from) throw new ApiError('VALIDATION_FAILED', 'cursor: INVALID', false, [{ path: 'cursor', code: 'INVALID' }], 400);
    const items = all.slice(from, from + size);
    return { items, nextCursor: from + size < all.length ? idOf(items[items.length - 1]!) : null };
  }
  async function task(id: string) {
    const t = (await deps.tasks()).find((x) => x.id === id);
    if (!t) throw notFound();
    return t;
  }

  return {
    async customerPhotos(id) {
      await guard('customers', PERMISSION_GATES['mobile.customers']);
      await customer(id);
      const at = deps.now();
      return PIXELS.map((downloadUrl, i) => ({
        fileId: `mock-photo-${id}-${i}`, purpose: 'CUSTOMER_PHOTO', contentType: 'image/png', createdAt: new Date(at - (i + 1) * 86_400_000).toISOString(),
        downloadUrl, expiresAt: new Date(at + MOCK_LINK_MS).toISOString(),
      }));
    },
    async customerTimeline(id, cursor) {
      const u = await guard('customers', ['customer.record.view']);
      await customer(id);
      const all: CustomerTimelineItem[] = (await deps.visits())
        .filter((v) => v.customerId === id)
        .map((v) => ({ kind: 'VISIT', at: String(v.checkInAt ?? `${String(v.plannedDate)}T04:30:00.000Z`), dateOnly: !v.checkInAt, date: v.checkInAt ? null : String(v.plannedDate), title: String(v.purposeCode ?? v.status ?? ''), statusCode: String(v.status ?? ''), actorName: u.name, refId: v.id }));
      all.push({ kind: 'VERIFICATION', at: '2026-01-05T06:00:00.000Z', dateOnly: false, date: null, title: 'VERIFIED', statusCode: null, actorName: 'Sneha Kulkarni', refId: `${id}-verified` });
      all.sort((a, b) => b.at.localeCompare(a.at));
      return page(all, (x) => x.refId, cursor, TIMELINE_PAGE);
    },
    async taskThread(id) {
      await guard('tasks', PERMISSION_GATES['mobile.tasks']);
      const t = await task(id);
      const u = await deps.user();
      const first: Comment[] = typeof t.lastComment === 'string' && t.lastComment ? [{ id: `${id}-c0`, body: t.lastComment, actorName: 'Sneha Kulkarni', at: '2026-01-05T06:00:00.000Z' }] : [];
      const comments = [...first, ...((await load()).comments[id] ?? [])];
      return teamTaskDetailSchema.parse({
        ...t, assignee: { id: u.id, name: u.name }, actions: [],
        history: comments.map((c) => ({ id: c.id, kind: 'COMMENT', action: null, fromState: null, toState: null, comment: c.body, actorName: c.actorName, actorUserId: c.actorUserId ?? null, source: c.source ?? 'WEB', clientId: c.clientId ?? null, at: c.at })),
      });
    },
    async taskComment(id, body, idempotencyKey, clientId, forUserId) {
      const u = await guard('tasks', PERMISSION_GATES['mobile.tasks']);
      if (forUserId !== undefined && forUserId !== u.id) throw new ApiError('PERSON_MISMATCH', 'This work belongs to another person', false, undefined, 409);
      await task(id);
      const s = await load();
      if (s.keys[idempotencyKey]) return;
      if (!body.trim()) throw new ApiError('VALIDATION_FAILED', 'body: REQUIRED', false, [{ path: 'body', code: 'REQUIRED' }], 400);
      (s.comments[id] ??= []).push({ id: `h-${idempotencyKey}`, body: body.trim(), actorName: u.name, actorUserId: u.id, source: 'MOBILE', ...(clientId ? { clientId } : {}), at: new Date(deps.now()).toISOString() });
      s.keys[idempotencyKey] = true;
      await deps.kv.setItem(KEY, JSON.stringify(s));
    },
    async mySubmissions(cursor) {
      await guard('dynamic_entities', PERMISSION_GATES['mobile.forms']);
      const all = mySubmissionsSchema.parse((await deps.submissions()).map((r) => ({ ...r, data: r.values, formLabels: deps.formLabels(String(r.formKey)) })));
      all.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      return page(all, (x) => x.id, cursor, SUBMISSIONS_PAGE);
    },
  };
}
