/**
 * PHASE9_CONTRACT §2 on the phone: the own in-app inbox (minimal list + mark read + unread badge) and the mock push
 * token registration. Pure helpers; app.ts does the I/O.
 *
 * Deep links are only routes (§2: the target endpoint re-checks auth / permission / scope when it opens). The phone
 * maps the server's `link.route` to a screen it has; anything else opens nothing (the text is still readable).
 */
import type { NotificationItem, PushTokenRequest } from './contract';

/** Merge a fetched page into the list: newest first, one row per id (the newer copy wins), read state kept. */
/** Review L6: how many notifications are kept offline (the list on screen keeps every page loaded). */
export const NOTIFICATION_CACHE_MAX = 200;

export function mergeNotifications(current: readonly NotificationItem[], page: readonly NotificationItem[], replace: boolean): NotificationItem[] {
  const byId = new Map<string, NotificationItem>();
  for (const n of replace ? [] : current) byId.set(n.id, n);
  for (const n of page) byId.set(n.id, n);
  return [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

/** Mark read locally (optimistic; the server answer / next fetch wins). `ids` null = all. */
export function markReadLocally(list: readonly NotificationItem[], ids: readonly string[] | null, at: string): NotificationItem[] {
  return list.map((n) => (!n.readAt && (ids === null || ids.includes(n.id)) ? { ...n, readAt: at } : n));
}

export const unreadOf = (list: readonly NotificationItem[]) => list.filter((n) => !n.readAt).length;

export const LOCATION_NOTICE_PATH = '/(app)/location-disclosure';

/**
 * Server route (navigation key or path, e.g. `issues`, `/issues/:id`, `my-plan`) + params → an app route, or null
 * when the phone has no such screen. App structure (like navItems SCREEN_ALIASES), not a business rule. PHASE10 §5:
 * every `link.route` of the server catalogue (src/core/api/notificationCatalogue.generated.ts) maps here — checked by
 * deepLinkCoverage.test.ts.
 */
type RouteDef = { list: string; detail?: string; /** detail param name on the phone (default `id`) */ param?: string };
const ROUTES: Record<string, RouteDef> = {
  issues: { list: '/(app)/issues', detail: '/(app)/issues/[id]' },
  issue: { list: '/(app)/issues', detail: '/(app)/issues/[id]' },
  'my-issues': { list: '/(app)/issues', detail: '/(app)/issues/[id]' },
  approvals: { list: '/(app)/approvals', detail: '/(app)/approvals/[id]' },
  approval: { list: '/(app)/approvals', detail: '/(app)/approvals/[id]' },
  plans: { list: '/(app)/plans' },
  'my-plan': { list: '/(app)/plans' },
  targets: { list: '/(app)/targets' },
  'my-targets': { list: '/(app)/targets' },
  attendance: { list: '/(app)/attendance' },
  'attendance-correction': { list: '/(app)/attendance/history' },
  corrections: { list: '/(app)/attendance/history' },
  visit: { list: '/(app)/(tabs)/beat', detail: '/(app)/visit/[id]' },
  visits: { list: '/(app)/(tabs)/beat', detail: '/(app)/visit/[id]' },
  today: { list: '/(app)/(tabs)/beat' },
  customer: { list: '/(app)/(tabs)/customers', detail: '/(app)/customer/[id]' },
  customers: { list: '/(app)/(tabs)/customers', detail: '/(app)/customer/[id]' },
  sync: { list: '/(app)/(tabs)/sync' },
  notifications: { list: '/(app)/notifications' },
  // PHASE10 §5
  tasks: { list: '/(app)/tasks', detail: '/(app)/tasks/[id]' },
  task: { list: '/(app)/tasks', detail: '/(app)/tasks/[id]' },
  'my-tasks': { list: '/(app)/tasks', detail: '/(app)/tasks/[id]' },
  expenses: { list: '/(app)/expenses', detail: '/(app)/expenses/[id]' },
  expense: { list: '/(app)/expenses', detail: '/(app)/expenses/[id]' },
  claim: { list: '/(app)/expenses', detail: '/(app)/expenses/[id]' },
  'my-expenses': { list: '/(app)/expenses', detail: '/(app)/expenses/[id]' },
  leave: { list: '/(app)/leave' },
  'my-leave': { list: '/(app)/leave' },
  exceptions: { list: '/(app)/team/exceptions', detail: '/(app)/team/exception/[id]' },
  exception: { list: '/(app)/team/exceptions', detail: '/(app)/team/exception/[id]' },
  replanning: { list: '/(app)/team/exceptions', detail: '/(app)/team/replanning/[id]' },
  'tracking.alerts': { list: '/(app)/team/map' },
  alerts: { list: '/(app)/team/map' },
  team: { list: '/(app)/(tabs)/team', detail: '/(app)/team/member/[userId]', param: 'userId' },
  forms: { list: '/(app)/forms' },
  permissions: { list: '/(app)/permissions' },
  // the phone's own notice that recording ended for want of consent (tracking/sink.ts); ui/pushLanding.ts decides at the tap
  'location-disclosure': { list: LOCATION_NOTICE_PATH },
  // `record` / `records` (entityKey + id) are handled in linkOf (two params).
  records: { list: '/(app)/records' },
  record: { list: '/(app)/records' },
};

export type AppLink = { pathname: string; params?: Record<string, string> };

/**
 * Notifications whose recipient acts somewhere else than the link's own screen (app structure, not a business rule),
 * keyed by catalogue template key (or event code): the link names the record, the recipient's audience picks the
 * screen. `plan.submitted` → the owner's manager, whose work is the approvals inbox; a submitted / escalated task →
 * its creator's team task screen; tracking alerts → the person's day on the team screens; `plan.cancelled` → my own
 * daily plan, whose screen says why it is gone;
 * when the link names my weekly plan (`weekPlanId`), that week.
 */
const EVENT_SCREENS: Record<string, (params: Record<string, string>) => AppLink> = {
  'plan.submitted': () => ({ pathname: '/(app)/approvals' }),
  'plan.cancelled': (p): AppLink => {
    if (p.weekPlanId) return { pathname: '/(app)/plans', params: { plan: p.weekPlanId } };
    return p.id ? { pathname: '/(app)/day-plan', params: { id: p.id } } : { pathname: '/(app)/plans' };
  },
  'task.submitted': (p) => (p.id ? { pathname: '/(app)/team/task/[id]', params: { id: p.id } } : { pathname: '/(app)/team/tasks' }),
  'task.escalated': (p) => (p.id ? { pathname: '/(app)/team/task/[id]', params: { id: p.id } } : { pathname: '/(app)/team/tasks' }),
  'tracking.offline': (p) => memberOrTeam(p),
  'tracking.gps_off': (p) => memberOrTeam(p),
  'tracking.mock_location': (p) => memberOrTeam(p),
  'attendance.late_check_in': (p) => memberOrTeam(p),
  'visit.missed': () => ({ pathname: '/(app)/team/exceptions' }),
};
function memberOrTeam(p: Record<string, string>): AppLink {
  return p.userId ? { pathname: '/(app)/team/member/[userId]', params: { userId: p.userId } } : { pathname: '/(app)/(tabs)/team' };
}

/**
 * Catalogue entries with a link but no phone screen for their recipient (decided on the web, D-27): the notification
 * is read in the inbox only. Entries without a link are inbox-only too.
 */
export const INBOX_ONLY: readonly string[] = ['leave.requested', 'leave.cancelled', 'expense.submitted', 'attendance.correction_requested', 'role.permissions_not_added'];

/** Route keys of the server whose page exists on the admin web only (roles are managed there): no phone screen. */
export const WEB_ONLY_ROUTES: readonly string[] = ['roles'];

const stringParams = (params: Record<string, unknown> | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(params ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== ''));

/** `eventCode` / `templateKey`: either may carry the catalogue key (older rows send the key as event code). */
export function linkOf(link: NotificationItem['link'], eventCode?: string | null, templateKey?: string | null): AppLink | null {
  const keys = [templateKey, eventCode].filter((k): k is string => !!k);
  if (keys.some((k) => INBOX_ONLY.includes(k))) return null;
  const params = stringParams(link?.params);
  const special = keys.map((k) => EVENT_SCREENS[k]).find(Boolean);
  if (special) return special(params);
  if (!link?.route) return null;
  const parts = link.route.split('/').filter((p) => p && !p.startsWith(':') && !/^\(.*\)$/.test(p));
  const key = parts.find((p) => ROUTES[p]);
  const r = key ? ROUTES[key] : undefined;
  if (!r || !key) return null;
  if (key === 'record' || key === 'records') {
    const entity = params.entityKey ?? params.entity ?? parts[parts.indexOf(key) + 1];
    const id = params.id ?? params.recordId ?? parts[parts.indexOf(key) + 2];
    if (entity && id) return { pathname: '/(app)/records/[entity]/[id]', params: { entity, id } };
    if (entity) return { pathname: '/(app)/records/[entity]', params: { entity } };
    return { pathname: r.list };
  }
  // Simulator round 3: a decided attendance correction (or any attendance link with a day) opens that day.
  if ((key === 'attendance' || key === 'attendance-correction' || key === 'corrections') && /^\d{4}-\d{2}-\d{2}$/.test(params.date ?? '')) {
    return { pathname: '/(app)/attendance/day', params: { date: params.date! } };
  }
  // My plans: the week of the link's day (`date`, backend f7bdeee: a rejected / cancelled plan is shown there with its
  // reason) or one of my weekly plans (`id`).
  if (key === 'plans' || key === 'my-plan') {
    const p = { ...(params.date ? { week: params.date } : {}), ...(params.id ? { plan: params.id } : {}) };
    return Object.keys(p).length ? { pathname: r.list, params: p } : { pathname: r.list };
  }
  // P11-M137: whose target of which period (`target.shortfall`). The phone shows only the person's own targets, so the
  // screen must know when the notice is about somebody else's.
  if (key === 'targets') {
    const p = Object.fromEntries(['periodId', 'subjectKind', 'subjectId'].flatMap((k) => (params[k] ? [[k, params[k]]] : []))) as Record<string, string>;
    return Object.keys(p).length ? { pathname: r.list, params: p } : { pathname: r.list };
  }
  const name = r.param ?? 'id';
  const rawId = params[name] ?? params.id ?? params.recordId ?? parts[parts.indexOf(key) + 1];
  if (rawId && r.detail) return { pathname: r.detail, params: { [name]: rawId } };
  return { pathname: r.list };
}

/**
 * Push token of this install (mock provider until the dev-client build with FCM / APNs, §10.2 + GAPS): stable per
 * device id so re-registering is idempotent on the server.
 */
export function mockPushToken(deviceId: string): PushTokenRequest {
  return { provider: 'MOCK', token: `mock-push-${deviceId}` };
}

/** Stored registration: registered again only when the token or the user changed (or never sent). */
export type StoredPushToken = { id: string; token: string; userId: string };
export function pushTokenNeedsRegistration(stored: StoredPushToken | null | undefined, token: string, userId: string): boolean {
  return !stored || stored.token !== token || stored.userId !== userId;
}

/**
 * §11.14: the title / body in the phone's language (`titleLabels[lang] ?? title`), for the inbox and for a push shown
 * on the phone. The server's own text (the person's language when it was sent) is the fallback.
 */
export function notificationText(n: Pick<NotificationItem, 'title' | 'body'> & Partial<Pick<NotificationItem, 'titleLabels' | 'bodyLabels'>>, lang: string): { title: string; body: string } {
  const pick = (labels: Record<string, string> | undefined, fallback: string) => {
    const base = lang.split('-')[0] ?? lang;
    return (labels && (labels[lang] || labels[base])) || fallback;
  };
  return { title: pick(n.titleLabels, n.title), body: pick(n.bodyLabels, n.body) };
}
