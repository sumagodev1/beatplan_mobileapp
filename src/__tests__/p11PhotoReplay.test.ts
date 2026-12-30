/**
 * P11-M107 (review of cd0f838): an interrupted photo goes again under a new presign key. The stand-in answers a used key
 * as the server does (idempotency.interceptor.ts, 24 h): with the stored ticket, whose link is over after 5 minutes.
 */
import { raiseSessionNumber } from '../core/api/refreshTurn';
import { FileUploadQueue, MemoryFileRefStore, type FileTransport } from '../core/fieldwork/files';
import { verifyPutResponse } from '../core/fieldwork/uploadPut';

const MIN = 60_000;
const answer = (status: number) => ({ status, ok: status < 300, headers: { get: () => null }, text: async () => '' });
function setup() {
  const store = new MemoryFileRefStore();
  const clock = { t: 1_000_000 };
  const row = { status: 'PENDING_UPLOAD' };
  const stored = new Map<string, { fileId: string; status: string; until: number }>();
  const hook: { put?: () => void; complete?: () => void } = {};
  const keys: string[] = [];
  const t: FileTransport = {
    async presign(body, key) {
      keys.push(key);
      const again = stored.get(key);
      const ticket = again ?? { fileId: body.fileId!, status: row.status, until: clock.t + 5 * MIN };
      stored.set(key, ticket);
      return { fileId: ticket.fileId, method: 'PUT', url: `blob/${ticket.until}`, headers: {}, expiresAt: new Date(ticket.until).toISOString(), maxBytes: 1e9, status: ticket.status } as never;
    },
    async put(ticket) {
      // verifyBlobToken: an expired link is refused; blobPut: 409 NOT_PENDING once the file is READY
      await verifyPutResponse(answer(Number(ticket.url.split('/')[1]) < clock.t ? 404 : row.status !== 'PENDING_UPLOAD' ? 409 : 200));
      hook.put?.();
    },
    async complete() { row.status = 'READY'; hook.complete?.(); return { status: 'READY' }; },
    async get() { return { status: row.status }; },
  };
  const q = new FileUploadQueue({ store, transport: t, parentSynced: async () => true, uuid: () => 'u', now: () => clock.t, jitter: () => 1 });
  return { store, q, clock, hook, keys };
}
const file = { id: 'f1', purpose: 'VISIT_PHOTO' as const, localUri: 'file:///f1', mime: 'image/jpeg', sizeBytes: 1, sha256: 'a'.repeat(64), parentType: 'visit', parentId: 'v1' } as never;

async function backAfter(minutes: number, at: 'put' | 'complete') {
  const s = setup();
  await s.q.add(file);
  s.hook[at] = () => { raiseSessionNumber(); if (at === 'complete') throw new Error('answer lost'); };
  await s.q.run();
  expect((await s.store.get('f1'))!.status).toBe('PENDING_UPLOAD');
  s.hook[at] = undefined;
  raiseSessionNumber();
  s.clock.t += minutes * MIN;
  await s.q.run();
  const f = (await s.store.get('f1'))!;
  return { status: f.status, lastError: f.lastError, keys: s.keys };
}
it('control: signed out during the PUT, back after 1 minute: it goes', async () => {
  expect(await backAfter(1, 'put')).toMatchObject({ status: 'UPLOADED' });
});
it('R1 signed out during the PUT, back after 10 minutes: it goes', async () => {
  expect(await backAfter(10, 'put')).toMatchObject({ status: 'UPLOADED' });
});
it('R2 signed out while complete was on its way (the server has it), back after 1 minute: known as uploaded', async () => {
  expect(await backAfter(1, 'complete')).toMatchObject({ status: 'UPLOADED' });
});
it('R3 the app was ended during the PUT, opened again after 10 minutes (older code, same cause)', async () => {
  const s = setup();
  await s.q.add(file);
  await s.store.update('f1', { status: 'UPLOADING' });
  await (s.q as unknown as { deps: { transport: FileTransport } }).deps.transport.presign({ fileId: 'f1' } as never, 'file-f1-0');
  await s.store.resetInFlight();
  s.clock.t += 10 * MIN;
  await s.q.run();
  expect((await s.store.get('f1'))!.status).toBe('UPLOADED');
});
it('no number of interruptions ends a photo: seven sign-outs and seven ended apps, then it goes', async () => {
  const s = setup();
  await s.q.add(file);
  for (let i = 0; i < 7; i++) {
    s.hook.put = () => { raiseSessionNumber(); };
    await s.q.run();
    s.clock.t += 10 * MIN;
    await s.store.update('f1', { status: 'UPLOADING' });
    await s.store.resetInFlight();
  }
  expect(await s.store.get('f1')).toMatchObject({ status: 'PENDING_UPLOAD', attempts: 14, lastError: null, nextAttemptAt: 0, unconfirmedTries: 0 });
  s.hook.put = undefined;
  await s.q.run();
  expect((await s.store.get('f1'))!.status).toBe('UPLOADED');
  expect(new Set(s.keys).size).toBe(s.keys.length);
});
