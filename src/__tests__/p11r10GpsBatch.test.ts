/**
 * Round 10 (coordinator, read in the code of phase-10): a batch's answer is lost and the person checks out before the
 * next try. The check-out deleted the batch's own points recorded after it; the same batchId went out with fewer
 * samples, the server answered 409 (other content) and every newer point waited until the key expired (24 h).
 */
import { ApiError } from '../core/api/types';
import { GpsBuffer, MemorySampleStore, type BatchWire } from '../core/tracking/buffer';
import type { BackgroundSample } from '../core/native/types';

const T0 = Date.parse('2026-12-24T04:00:00Z');
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const sample = (sec: number): BackgroundSample => ({ t: at(sec), lat: 19.99, lng: 73.78, acc: 12, speed: 1, heading: 90, isMock: false, battery: 80, provider: 'mock' });
const otherContent = () => new ApiError('CONFLICT', 'Idempotency-Key was already used for a different request', false, undefined, 409);

/** The server's idempotency by batch id (content = the samples; the deviceTime case is fixed on the server). */
function server() {
  const seen = new Map<string, string>();
  const calls: { batchId: string; n: number }[] = [];
  let loseNext = false;
  const send = async (b: BatchWire) => {
    calls.push({ batchId: b.batchId, n: b.samples.length });
    const h = JSON.stringify(b.samples);
    const prev = seen.get(b.batchId);
    if (prev !== undefined && prev !== h) throw otherContent();
    seen.set(b.batchId, h);
    if (loseNext) {
      loseNext = false;
      throw new ApiError('NETWORK_ERROR', 'answer lost', true);
    }
    return { received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null };
  };
  return { seen, calls, send, lose: () => (loseNext = true) };
}

const mk = () => {
  const store = new MemorySampleStore();
  let n = 0;
  let clock = T0 + 3600_000;
  const buf = new GpsBuffer(store, { uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, now: () => (clock += 1000) });
  return { store, buf };
};

describe('a batch whose answer was lost, then a check-out', () => {
  it('the batch under way is left unchanged by the check-out: it goes again with the same id and content, and the newer points follow', async () => {
    const { buf } = mk();
    const srv = server();
    await buf.add([sample(1), sample(2), sample(3), sample(4)]);
    srv.lose();
    await buf.upload(srv.send, 'mock');
    // check-out at second 2.5 (still on the phone); a check-in next morning
    await buf.setOffDuty([{ from: at(2.5), until: at(20_000) }]);
    await buf.add([sample(30_000), sample(30_001)]);
    await buf.clearPause();
    const r = await buf.upload(srv.send, 'mock');
    expect(r.stoppedBy).toBeNull();
    expect(srv.calls[1]).toEqual({ batchId: srv.calls[0]!.batchId, n: 4 });
    expect((await buf.counts()).waiting).toBe(0);
  });
  it('points after the check-out that were NOT under way are still deleted', async () => {
    const { buf } = mk();
    await buf.add([sample(1), sample(2), sample(3)]);
    expect(await buf.setOffDuty([{ from: at(1.5), until: null }])).toBe(2);
    expect((await buf.counts()).waiting).toBe(1);
  });
});

describe('409 for other content never holds up the newer points', () => {
  it('new id, one try, then on', async () => {
    const { buf } = mk();
    const srv = server();
    srv.seen.set('00000000-0000-4000-8000-000000000001', 'something else');
    await buf.add([sample(1), sample(2)]);
    const r = await buf.upload(srv.send, 'mock');
    expect(r.stoppedBy).toBeNull();
    expect(srv.calls.map((c) => c.batchId)).toEqual(['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002']);
    expect((await buf.counts()).waiting).toBe(0);
  });
  it('the new id refused again: the upload stops, and the next one does not reuse a refused id', async () => {
    const { buf } = mk();
    const srv = server();
    for (const i of [1, 2]) srv.seen.set(`00000000-0000-4000-8000-00000000000${i}`, 'something else');
    await buf.add([sample(1)]);
    const r1 = await buf.upload(srv.send, 'mock');
    expect(r1.stoppedBy).toBeInstanceOf(ApiError);
    expect(srv.calls).toHaveLength(2);
    expect((await buf.counts()).waiting).toBe(1);
    await buf.clearPause();
    const r2 = await buf.upload(srv.send, 'mock');
    expect(r2.stoppedBy).toBeNull();
    expect(srv.calls[2]!.batchId).toBe('00000000-0000-4000-8000-000000000003');
    expect((await buf.counts()).waiting).toBe(0);
  });
  it('a batch whose points changed on the phone goes under a new id', async () => {
    const { buf, store } = mk();
    const srv = server();
    await buf.add([sample(1), sample(2), sample(3)]);
    srv.lose();
    await buf.upload(srv.send, 'mock');
    await store.remove([store.rows[2]!.id]);
    await buf.clearPause();
    const r = await buf.upload(srv.send, 'mock');
    expect(r.stoppedBy).toBeNull();
    expect(srv.calls).toHaveLength(2);
    expect(srv.calls[1]!.batchId).not.toBe(srv.calls[0]!.batchId);
    expect(srv.calls[1]!.n).toBe(2);
  });
});
