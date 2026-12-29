/**
 * The employee's separate yes or no: may recorded points go to Google, so that the travelled route can be drawn on
 * roads (MAP_SETTINGS_CONTRACT §2)? Location tracking never depends on it. A yes needs the server's answer. A no counts
 * from the moment it is given: offline it waits in the encrypted storage and goes WITH every upload of points, also in
 * the background, until the server has it.
 */
import { z } from 'zod';
import type { BeatplanApi } from '../api/contracts';
import { ApiError, isAlreadySaved, isResultUnknown } from '../api/types';
import { readQueued, removeQueued, writeQueued } from '../queuedAcceptances';
import { sessionVault } from '../db/sessionVault';
import { KEYS, kv } from '../storage';
import type { BatchWire } from './buffer';
import { uuid } from './uuid';

export const routeSharingSchema = z.object({
  /** false = the organization does not draw routes on roads: there is nothing to ask */
  available: z.boolean(),
  textVersion: z.string(),
  accepted: z.boolean().nullable(),
  at: z.string().nullable(),
});
export type RouteSharing = z.infer<typeof routeSharingSchema>;
export type RouteSharingAnswer = { textVersion: string; accepted: boolean; /** phone time: the server keeps the order in which the answers were given */ answeredAt?: string };
/** The text this app shows. With another version on the server the app cannot ask (an update brings the new text). */
export const ROUTE_TEXT_VERSION = '2026-12-roads-v1';

type Api = Pick<BeatplanApi, 'routeSharing' | 'answerRouteSharing'>;
type QueuedNo = RouteSharingAnswer & { idempotencyKey: string; /** the server does not know the question (yet) */ parked?: true };

export const queuedNo = (userId: string | null | undefined) => readQueued<QueuedNo>(KEYS.pendingRouteNo, userId);
export const queueNo = (userId: string, textVersion: string, answeredAt: string, idempotencyKey: string) =>
  writeQueued(KEYS.pendingRouteNo, userId, { textVersion, accepted: false, answeredAt, idempotencyKey } satisfies QueuedNo);

/** There is a question this app can ask and that was not answered. */
export const asksRouteSharing = (s: RouteSharing | null): boolean => !!s?.available && s.accepted === null && s.textVersion === ROUTE_TEXT_VERSION;
/** The answer can be read and changed. A given yes can always be taken back, also after the organization switched it off. */
export const showsRouteSharing = (s: RouteSharing | null): boolean => !!s && ((s.available && s.textVersion === ROUTE_TEXT_VERSION) || s.accepted === true);

/** An older server: it cannot take the no now. The no is kept (nobody can say that no yes stands) and tried again. */
const NO_QUESTION = new Set(['NOT_FOUND', 'MODULE_NOT_ENABLED']);

/**
 * The no could not be confirmed as sent. Done when the server shows no yes; a yes that still stands is taken back with
 * the server's own text version and time. A no is never dropped while a yes stands.
 */
async function settleNo(api: Api): Promise<boolean> {
  try {
    const s = await api.routeSharing();
    if (s.accepted !== true) return true;
    return (await api.answerRouteSharing({ textVersion: s.textVersion, accepted: false }, uuid())).accepted !== true;
  } catch {
    return false;
  }
}

/** Sends a waiting no. LATER = it still waits; the points carry it meanwhile (withNo). */
export async function flushNo(api: Api, userId: string | null | undefined): Promise<'NONE' | 'SENT' | 'LATER'> {
  const q = await queuedNo(userId);
  if (!q) return 'NONE';
  try {
    await api.answerRouteSharing({ textVersion: q.textVersion, accepted: false, answeredAt: q.answeredAt }, q.idempotencyKey);
  } catch (e) {
    const done =
      isAlreadySaved(e) ||
      e instanceof z.ZodError || // taken by the server; only its answer has a shape this app does not know
      ((isResultUnknown(e) || (e instanceof ApiError && e.code === 'VALIDATION_FAILED')) && (await settleNo(api)));
    if (!done) {
      const park = e instanceof ApiError && NO_QUESTION.has(e.code) && !q.parked;
      if (park && (await queuedNo(userId))?.idempotencyKey === q.idempotencyKey) await writeQueued(KEYS.pendingRouteNo, userId!, { ...q, parked: true });
      return 'LATER';
    }
  }
  // given again meanwhile (another key): that one still has to go
  if ((await queuedNo(userId))?.idempotencyKey === q.idempotencyKey) await removeQueued(KEYS.pendingRouteNo);
  return 'SENT';
}

/** Is a no waiting, whoever gave it? A parked one does not count for the sign-out: it stays on the phone anyway. */
export async function routeNoWaiting(parkedToo: boolean): Promise<boolean> {
  const q = await sessionVault.getJSONStrict<QueuedNo>(KEYS.pendingRouteNo);
  return !!q && (parkedToo || !q.parked);
}

/** "Later" on the Home card: asked again after some days. */
export const LATER_MS = 3 * 86_400_000;
export const askLater = () => kv.setItem(KEYS.routeSharingLater, String(Date.now()));
export async function mayAskNow(): Promise<boolean> {
  const at = Number(await kv.getItem(KEYS.routeSharingLater).catch(() => null)) || 0;
  return Date.now() - at >= LATER_MS || at > Date.now();
}

/**
 * Around the upload of points: a no that still waits goes with them and the server writes both together. Points never
 * wait for it, whatever becomes of the answer itself: refusing must not harm tracking or attendance.
 */
export const withNo =
  <R>(userId: () => Promise<string | null> | string | null, send: (b: BatchWire) => Promise<R>) =>
  async (b: BatchWire): Promise<R> => {
    const no = await Promise.resolve()
      .then(userId)
      .then(queuedNo)
      .catch(() => null);
    return send(no ? { ...b, routeSharingNo: { textVersion: no.textVersion, answeredAt: no.answeredAt } } : b);
  };
