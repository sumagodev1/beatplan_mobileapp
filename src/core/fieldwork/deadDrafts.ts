/**
 * Review 2 #20 — drafts whose record can no longer take them. A visit's Complete / form draft once the visit is closed
 * on the server (done or cancelled category, nothing of it left to send), and a day-plan edit once the plan is closed
 * for good (no longer an open own day plan, or locked by the clock). Such a draft is never shown again but would still
 * count as unsent work at logout, so the phone removes it after a sync and says so.
 */
export type DraftOwner = { kind: 'visit' | 'plan'; id: string };

/** The record a draft key belongs to (keys from draftKey / visitFormDraftKey); null = not one this rule covers. */
export function draftOwner(key: string): DraftOwner | null {
  const v = /^visit:(?:complete|form):([^:]+)(?::.*)?$/.exec(key);
  if (v) return { kind: 'visit', id: v[1]! };
  const p = /^plan:day:([^:]+)$/.exec(key);
  if (p && p[1] !== 'new') return { kind: 'plan', id: p[1]! };
  return null;
}
