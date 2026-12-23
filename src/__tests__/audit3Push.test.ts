import { handlePush, resumePendingOpen, type OpenDeps, type OpenSession } from '../core/push/openHandler';
import { pushUid, type PushPayload } from '../core/push/payload';
import type { AppLink } from '../core/fieldwork/notifications';

const A = pushUid('t', 'a');
const B = pushUid('t', 'b');
const data = { v: 1, kind: 'notification', notificationId: 'n1', eventCode: 'TASK_ASSIGNED', route: 'task', params: { id: 'x' }, uid: A };
function world(s: OpenSession) {
  const w = { s, pending: null as PushPayload | null, nav: [] as AppLink[], later: [] as string[], fetch: async (): Promise<never> => { throw { status: 500 }; } };
  const deps: OpenDeps = {
    session: () => w.s, fetchNotification: () => w.fetch(), savePending: async (p) => { w.pending = p; }, loadPending: async () => w.pending,
    markReadLater: async (id) => { w.later.push(id); }, navigate: (l) => { w.nav.push(l); }, openSignIn: () => undefined, hint: async () => undefined,
  };
  return { w, deps };
}
const signed = (uid: string): OpenSession => ({ signedIn: true, uid, blocked: false, online: true });
const out: OpenSession = { signedIn: false, uid: null, blocked: false, online: true };

test('safe: a link kept while signed out opens for the same person and is dropped for another one', async () => {
  const { w, deps } = world(out);
  await handlePush(data, deps);
  expect(w.pending?.uid).toBe(A);
  w.s = signed(B);
  expect(await resumePendingOpen(deps)).toEqual({ kind: 'OTHER_USER' });
  expect(w.nav).toEqual([]);
  expect(w.pending).toBeNull();
  w.s = out;
  await handlePush(data, deps);
  w.s = signed(A);
  await resumePendingOpen(deps);
  expect(w.nav).toHaveLength(1);
});
test('safe: a hint for another person does nothing', async () => {
  const { deps } = world(signed(B));
  expect(await handlePush({ ...data, kind: 'hint', eventCode: 'authz.changed' }, deps)).toEqual({ kind: 'IGNORED' });
});
test('SEC10-3 P1: the person signs out while the notification loads: nothing is navigated for the next person', async () => {
  const { w, deps } = world(signed(A));
  w.fetch = async () => { w.s = out; throw { status: 401 }; };
  await handlePush(data, deps);
  expect(w.nav).toEqual([]);
  expect(w.later).toEqual([]);
});
