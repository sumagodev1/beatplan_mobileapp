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

/**
 * Server route (navigation key or path, e.g. `issues`, `/issues/:id`, `my-plan`) + params → an app route, or null
 * when the phone has no such screen. App structure (like navItems SCREEN_ALIASES), not a business rule.
 */
const ROUTES: Record<string, { list: string; detail?: string }> = {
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
  visit: { list: '/(app)/(tabs)/beat', detail: '/(app)/visit/[id]' },
  visits: { list: '/(app)/(tabs)/beat', detail: '/(app)/visit/[id]' },
  today: { list: '/(app)/(tabs)/beat' },
  customer: { list: '/(app)/(tabs)/customers', detail: '/(app)/customer/[id]' },
  customers: { list: '/(app)/(tabs)/customers', detail: '/(app)/customer/[id]' },
  sync: { list: '/(app)/(tabs)/sync' },
  notifications: { list: '/(app)/notifications' },
  // §11.2 also names exceptions, tasks, expenses, leave and tracking.alerts: no phone screen yet (Phase 10) → nothing opens.
};

export type AppLink = { pathname: string; params?: Record<string, string> };

/**
 * Events whose recipient acts somewhere else than the link's own screen (app structure, not a business rule):
 * `plan.submitted` goes to the owner's MANAGER, whose work is the approvals inbox (the `plans` link names the
 * owner's plan, which the phone's "My plan" screen does not show to someone else).
 */
const EVENT_SCREENS: Record<string, AppLink> = {
  'plan.submitted': { pathname: '/(app)/approvals' },
};

export function linkOf(link: NotificationItem['link'], eventCode?: string | null): AppLink | null {
  const byEvent = eventCode ? EVENT_SCREENS[eventCode] : undefined;
  if (byEvent) return byEvent;
  if (!link?.route) return null;
  const parts = link.route.split('/').filter((p) => p && !p.startsWith(':') && !/^\(.*\)$/.test(p));
  const key = parts.find((p) => ROUTES[p]);
  const r = key ? ROUTES[key] : undefined;
  if (!r) return null;
  const rawId = link.params?.id ?? link.params?.recordId ?? (key ? parts[parts.indexOf(key) + 1] : undefined);
  const id = typeof rawId === 'string' && rawId ? rawId : null;
  if (id && r.detail) return { pathname: r.detail, params: { id } };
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
