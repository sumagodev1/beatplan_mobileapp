/**
 * The employee's separate yes or no: may recorded points go to Google, so that the travelled route can be drawn on
 * roads (MAP_SETTINGS_CONTRACT §2)? Location tracking never depends on it. A yes needs the server's answer. A no counts
 * from the moment it is given: offline it waits in the encrypted storage and goes out BEFORE any further point, also
 * from the background upload.
 */
import { z } from 'zod';
import type { BeatplanApi } from '../api/contracts';
import { ApiError, isAlreadySaved, isResultUnknown } from '../api/types';
import { readQueued, removeQueued, writeQueued } from '../queuedAcceptances';
import { KEYS } from '../storage';
import { uuid } from './uuid';

export const routeSharingSchema = z.object({
  /** false = the organization does not draw routes on roads: there is nothing to ask */
  available: z.boolean(),
  textVersion: z.string(),
  accepted: z.boolean().nullable(),
  at: z.string().nullable(),
});
export type RouteSharing = z.infer<typeof routeSharingSchema>;
export type RouteSharingAnswer = { textVersion: string; accepted: boolean; /** phone time; only a no uses it */ answeredAt?: string };
/** The text this app shows. With another version on the server the app cannot ask (an update brings the new text). */
export const ROUTE_TEXT_VERSION = '2026-12-roads-v1';

type Api = Pick<BeatplanApi, 'routeSharing' | 'answerRouteSharing'>;
type QueuedNo = RouteSharingAnswer & { idempotencyKey: string };

export const queuedNo = (userId: string | null | undefined) => readQueued<QueuedNo>(KEYS.pendingRouteNo, userId);
export const queueNo = (userId: string, textVersion: string, answeredAt: string, idempotencyKey: string) =>
  writeQueued(KEYS.pendingRouteNo, userId, { textVersion, accepted: false, answeredAt, idempotencyKey } satisfies QueuedNo);

/** There is a question this app can ask and that was not answered. */
export const asksRouteSharing = (s: RouteSharing | null): boolean => !!s?.available && s.accepted === null && s.textVersion === ROUTE_TEXT_VERSION;
/** The answer can be read and changed. A given yes can always be taken back, also after the organization switched it off. */
export const showsRouteSharing = (s: RouteSharing | null): boolean => !!s && ((s.available && s.textVersion === ROUTE_TEXT_VERSION) || s.accepted === true);

/** Nothing can be shared there: no tracking, or a server without the question. */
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

/** Sends a waiting no. LATER = it still waits: no point may go out before it. */
export async function flushNo(api: Api, userId: string | null | undefined): Promise<'NONE' | 'SENT' | 'LATER'> {
  const q = await queuedNo(userId);
  if (!q) return 'NONE';
  try {
    await api.answerRouteSharing({ textVersion: q.textVersion, accepted: false, answeredAt: q.answeredAt }, q.idempotencyKey);
  } catch (e) {
    const done =
      isAlreadySaved(e) ||
      (e instanceof ApiError && NO_QUESTION.has(e.code)) ||
      ((isResultUnknown(e) || (e instanceof ApiError && e.code === 'VALIDATION_FAILED')) && (await settleNo(api)));
    if (!done) return 'LATER';
  }
  // given again meanwhile (another key): that one still has to go
  if ((await queuedNo(userId))?.idempotencyKey === q.idempotencyKey) await removeQueued(KEYS.pendingRouteNo);
  return 'SENT';
}

/** Around the upload of points: a waiting no first. */
export const afterNo =
  <B, R>(api: Api, userId: () => Promise<string | null> | string | null, send: (b: B) => Promise<R>) =>
  async (b: B): Promise<R> => {
    if ((await flushNo(api, await userId())) === 'LATER') throw new ApiError('NETWORK_ERROR', 'A waiting answer goes first', true);
    return send(b);
  };
