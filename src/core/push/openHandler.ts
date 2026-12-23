/**
 * PHASE10 §5 open handling — cold start, background and foreground taps all come here, in this order:
 *  1. session: not signed in → sign-in; the link waits and is applied after sign-in only for the same person (uid);
 *     signed in as someone else → nothing opens (the push was for another account on this phone);
 *  2. app lock and gates (force update / maintenance / account state) win: the link waits until they clear;
 *  3. `GET /me/notifications/:id` (own only, marks read, returns the current link); offline → the payload's route and
 *     "mark read" later; 404 → the inbox (the notification is not this person's / gone);
 *  4. navigate: the target screen loads through its normal endpoint / local store and re-checks access.
 * Pure orchestration over injected dependencies (Jest drives every branch).
 */
import type { NotificationItem } from '../fieldwork/contract';
import { linkOf, type AppLink } from '../fieldwork/notifications';
import { isPushHint, parsePushData, samePushUser, type PushHint, type PushPayload } from './payload';

export const INBOX_LINK: AppLink = { pathname: '/(app)/notifications' };

export type OpenSession = {
  signedIn: boolean;
  /** pushUid(tenantId, userId) of the signed-in person, null when signed out. */
  uid: string | null;
  /** biometric lock or a gate (force update, maintenance, account state) is in front. */
  blocked: boolean;
  online: boolean;
};

export type OpenDeps = {
  session(): OpenSession;
  fetchNotification(id: string): Promise<NotificationItem>;
  savePending(p: PushPayload | null): Promise<void>;
  loadPending(): Promise<PushPayload | null>;
  markReadLater(id: string): Promise<void>;
  navigate(link: AppLink): void;
  openSignIn(): void;
  hint(code: PushHint): Promise<void>;
};

export type OpenOutcome =
  | { kind: 'IGNORED' }
  | { kind: 'HINT'; code: PushHint }
  | { kind: 'SIGN_IN' }
  | { kind: 'OTHER_USER' }
  | { kind: 'WAITING' }
  | { kind: 'OPENED'; link: AppLink; source: 'server' | 'payload' }
  | { kind: 'INBOX'; reason: 'NO_SCREEN' | 'GONE' };

const statusOf = (e: unknown) => (e && typeof e === 'object' ? ((e as { status?: number }).status ?? null) : null);
const codeOf = (e: unknown) => (e && typeof e === 'object' ? ((e as { code?: string }).code ?? null) : null);

/** A push arrived or was opened. `opened` = the person tapped it (a receipt only reacts to hints). */
export async function handlePush(raw: unknown, deps: OpenDeps, opened = true): Promise<OpenOutcome> {
  const p = parsePushData(raw);
  if (!p) return { kind: 'IGNORED' };
  if (p.kind === 'hint') {
    if (!isPushHint(p.eventCode)) return { kind: 'IGNORED' };
    const s = deps.session();
    if (!s.signedIn || !samePushUser(p.uid, s.uid)) return { kind: 'IGNORED' };
    await deps.hint(p.eventCode);
    return { kind: 'HINT', code: p.eventCode };
  }
  if (!opened) return { kind: 'IGNORED' };
  return openPayload(p, deps);
}

async function openPayload(p: PushPayload, deps: OpenDeps): Promise<OpenOutcome> {
  const s = deps.session();
  if (!s.signedIn) {
    await deps.savePending(p);
    deps.openSignIn();
    return { kind: 'SIGN_IN' };
  }
  if (!samePushUser(p.uid, s.uid)) return { kind: 'OTHER_USER' };
  if (s.blocked) {
    await deps.savePending(p);
    return { kind: 'WAITING' };
  }
  // Security audit 3 P1: the person may sign out (or another one sign in) while this waits; after every wait the
  // session is read again, and nothing is opened or marked for anyone but the person the push was for.
  const still = () => {
    const now = deps.session();
    return now.signedIn && !now.blocked && samePushUser(p.uid, now.uid);
  };
  await deps.savePending(null);
  if (!still()) return { kind: 'IGNORED' };
  const fromPayload = (): AppLink | null => linkOf(p.route ? { route: p.route, params: p.params } : null, p.eventCode, null);
  if (p.notificationId && s.online) {
    try {
      const item = await deps.fetchNotification(p.notificationId);
      if (!still()) return { kind: 'IGNORED' };
      const link = linkOf(item.link, item.eventCode, item.templateKey);
      return go(link, 'server', deps);
    } catch (e) {
      if (!still()) return { kind: 'IGNORED' };
      if (statusOf(e) === 404 || codeOf(e) === 'NOT_FOUND') {
        deps.navigate(INBOX_LINK);
        return { kind: 'INBOX', reason: 'GONE' };
      }
      // offline / server error: the payload's link, read later
      await deps.markReadLater(p.notificationId);
      if (!still()) return { kind: 'IGNORED' };
      return go(fromPayload(), 'payload', deps);
    }
  }
  if (p.notificationId) await deps.markReadLater(p.notificationId);
  if (!still()) return { kind: 'IGNORED' };
  return go(fromPayload(), 'payload', deps);
}

function go(link: AppLink | null, source: 'server' | 'payload', deps: OpenDeps): OpenOutcome {
  if (!link) {
    deps.navigate(INBOX_LINK);
    return { kind: 'INBOX', reason: 'NO_SCREEN' };
  }
  deps.navigate(link);
  return { kind: 'OPENED', link, source };
}

/**
 * After sign-in / unlock / a gate cleared: the link that waited, applied only for the same person (a different
 * person signing in drops it).
 */
export async function resumePendingOpen(deps: OpenDeps): Promise<OpenOutcome | null> {
  const p = await deps.loadPending();
  if (!p) return null;
  const s = deps.session();
  if (!s.signedIn || s.blocked) return null;
  if (!samePushUser(p.uid, s.uid)) {
    await deps.savePending(null);
    return { kind: 'OTHER_USER' };
  }
  return openPayload(p, deps);
}
