/**
 * PHASE10 §5: push data v1 parsing, the uid hash, the open handler (session, lock / gates, server check, offline,
 * 404, no screen, pending link for the same person only) and hints.
 */
import { parsePushData, pushUid, samePushUser, sha256Hex, type PushPayload } from '../core/push/payload';
import { handlePush, INBOX_LINK, resumePendingOpen, type OpenDeps, type OpenSession } from '../core/push/openHandler';
import type { NotificationItem } from '../core/fieldwork/contract';
import { ApiError } from '../core/api/types';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createHash } = require('crypto') as { createHash(a: 'sha256'): { update(b: string, enc?: 'utf8'): { digest(e: 'hex'): string } } };

const UID = pushUid('t-1', 'u-1');
const item = (over: Partial<NotificationItem> = {}): NotificationItem => ({
  id: 'n1', eventCode: 'TASK_ASSIGNED', eventLabels: null, templateKey: 'task.assigned', title: 't', body: 'b', titleLabels: {}, bodyLabels: {},
  link: { route: 'tasks', params: { id: 'tk-9' } }, urgent: false, mandatory: false, readAt: null, createdAt: '2026-12-23T08:00:00Z', ...over,
});
const data = (over: Record<string, unknown> = {}) => ({ v: 1, kind: 'notification', notificationId: 'n1', eventCode: 'TASK_ASSIGNED', route: 'tasks', params: { id: 'tk-1' }, uid: UID, ...over });

function deps(session: Partial<OpenSession> = {}, fetch: (id: string) => Promise<NotificationItem> = async () => item()) {
  let pending: PushPayload | null = null;
  const d = {
    nav: [] as unknown[], readLater: [] as string[], hints: [] as string[], signIn: 0,
    get pending() {
      return pending;
    },
    session: () => ({ signedIn: true, uid: UID, blocked: false, online: true, ...session }),
    fetchNotification: jest.fn(fetch),
    savePending: async (p: PushPayload | null) => void (pending = p),
    loadPending: async () => pending,
    markReadLater: async (id: string) => void d.readLater.push(id),
    navigate: (l: unknown) => void d.nav.push(l),
    openSignIn: () => void d.signIn++,
    hint: async (c: string) => void d.hints.push(c),
  };
  return d as typeof d & OpenDeps;
}

describe('push data v1', () => {
  it('Expo object and FCM / APNs flattened strings parse the same', () => {
    const a = parsePushData(data());
    const b = parsePushData({ ...data(), v: '1', params: JSON.stringify({ id: 'tk-1', n: 3 }) });
    expect(a).toEqual({ v: 1, kind: 'notification', notificationId: 'n1', eventCode: 'TASK_ASSIGNED', route: 'tasks', params: { id: 'tk-1' }, uid: UID });
    expect(b?.params).toEqual({ id: 'tk-1', n: '3' });
  });
  it.each([[null], [{}], [{ v: 2, eventCode: 'X' }], [{ v: 1 }], ['text']])('not ours → null (%p)', (raw) => {
    expect(parsePushData(raw)).toBeNull();
  });
  it('hints carry no route / params / id; broken params JSON → {}', () => {
    expect(parsePushData({ v: 1, kind: 'hint', eventCode: 'team.changed', notificationId: 'x', route: 'tasks', params: { a: 'b' }, uid: UID })).toMatchObject({ kind: 'hint', notificationId: null, route: null, params: {} });
    expect(parsePushData({ ...data(), params: '{bad' })?.params).toEqual({});
  });
  it('sha256 matches Node (ASCII, Devanagari, long input); uid = first 16 hex of sha256("tenant:user")', () => {
    for (const s of ['', 'abc', 't-1:u-1', 'राहुल पाटील', 'x'.repeat(1000)]) expect(sha256Hex(s)).toBe(createHash('sha256').update(s, 'utf8').digest('hex'));
    expect(UID).toBe(createHash('sha256').update('t-1:u-1').digest('hex').slice(0, 16));
    expect(samePushUser(null, UID)).toBe(true);
    expect(samePushUser(UID, UID.toUpperCase())).toBe(true);
    expect(samePushUser(UID, null)).toBe(false);
    expect(samePushUser(UID, pushUid('t-1', 'u-2'))).toBe(false);
  });
});

describe('open handler', () => {
  it('signed in, online: the server copy decides the screen (current link, template key)', async () => {
    const d = deps({}, async () => item({ templateKey: 'task.submitted', link: { route: 'tasks', params: { id: 'tk-9' } } }));
    expect(await handlePush(data(), d)).toEqual({ kind: 'OPENED', link: { pathname: '/(app)/team/task/[id]', params: { id: 'tk-9' } }, source: 'server' });
    expect(d.fetchNotification).toHaveBeenCalledWith('n1');
    expect(d.readLater).toEqual([]);
  });

  it('offline: the payload route; marked read later', async () => {
    const d = deps({ online: false });
    expect(await handlePush(data(), d)).toEqual({ kind: 'OPENED', link: { pathname: '/(app)/tasks/[id]', params: { id: 'tk-1' } }, source: 'payload' });
    expect(d.fetchNotification).not.toHaveBeenCalled();
    expect(d.readLater).toEqual(['n1']);
  });

  it('server error (no answer): payload route, read later; 404: inbox, nothing else opens', async () => {
    const d1 = deps({}, async () => Promise.reject(new ApiError('NETWORK_ERROR', 'x', true)));
    expect((await handlePush(data(), d1)).kind).toBe('OPENED');
    expect(d1.readLater).toEqual(['n1']);
    const d2 = deps({}, async () => Promise.reject(new ApiError('NOT_FOUND', 'x', false, undefined, 404)));
    expect(await handlePush(data(), d2)).toEqual({ kind: 'INBOX', reason: 'GONE' });
    expect(d2.nav).toEqual([INBOX_LINK]);
  });

  it('no phone screen for the link → the inbox', async () => {
    const d = deps({}, async () => item({ link: null, templateKey: 'security.alert' }));
    expect(await handlePush(data(), d)).toEqual({ kind: 'INBOX', reason: 'NO_SCREEN' });
    expect(d.nav).toEqual([INBOX_LINK]);
  });

  it('signed out: sign-in first, the link waits and opens after the SAME person signs in', async () => {
    const d = deps({ signedIn: false, uid: null });
    expect(await handlePush(data(), d)).toEqual({ kind: 'SIGN_IN' });
    expect(d.signIn).toBe(1);
    expect(d.pending?.notificationId).toBe('n1');
    d.session = () => ({ signedIn: true, uid: UID, blocked: false, online: true });
    expect((await resumePendingOpen(d))?.kind).toBe('OPENED');
    expect(d.pending).toBeNull();
    expect(await resumePendingOpen(d)).toBeNull();
  });

  it('a different person signs in: the waiting link is dropped', async () => {
    const d = deps({ signedIn: false, uid: null });
    await handlePush(data(), d);
    d.session = () => ({ signedIn: true, uid: pushUid('t-1', 'u-2'), blocked: false, online: true });
    expect(await resumePendingOpen(d)).toEqual({ kind: 'OTHER_USER' });
    expect(d.pending).toBeNull();
    expect(d.nav).toEqual([]);
  });

  it('signed in as someone else: nothing opens; lock / gate: the link waits until clear', async () => {
    const other = deps({ uid: pushUid('t-2', 'u-1') });
    expect(await handlePush(data(), other)).toEqual({ kind: 'OTHER_USER' });
    expect(other.nav).toEqual([]);
    const locked = deps({ blocked: true });
    expect(await handlePush(data(), locked)).toEqual({ kind: 'WAITING' });
    expect(await resumePendingOpen(locked)).toBeNull(); // still blocked
    locked.session = () => ({ signedIn: true, uid: UID, blocked: false, online: true });
    expect((await resumePendingOpen(locked))?.kind).toBe('OPENED');
  });

  it('hints refresh only for the signed-in person; unknown hints and receipts of notifications do nothing', async () => {
    const d = deps();
    expect(await handlePush({ v: 1, kind: 'hint', eventCode: 'team.changed', uid: UID }, d, false)).toEqual({ kind: 'HINT', code: 'team.changed' });
    expect(await handlePush({ v: 1, kind: 'hint', eventCode: 'weird.thing', uid: UID }, d, false)).toEqual({ kind: 'IGNORED' });
    expect(await handlePush({ v: 1, kind: 'hint', eventCode: 'authz.changed', uid: pushUid('x', 'y') }, d, false)).toEqual({ kind: 'IGNORED' });
    expect(await handlePush(data(), d, false)).toEqual({ kind: 'IGNORED' });
    expect(d.hints).toEqual(['team.changed']);
    expect(await handlePush({ v: 1, kind: 'hint', eventCode: 'approvals.changed', uid: UID }, deps({ signedIn: false, uid: null }), false)).toEqual({ kind: 'IGNORED' });
  });
});
