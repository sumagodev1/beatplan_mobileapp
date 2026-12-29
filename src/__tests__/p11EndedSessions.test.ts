import { ApiError } from '../core/api/types';
import { ENDED_SESSION_KEEP_MS, ENDED_SESSIONS_MAX, EndedSessions } from '../core/security/endedSessions';

function setup(tell: (t: string) => Promise<unknown>) {
  const s = { value: null as string | null, now: 1_000, online: true, reads: 0 };
  const list = new EndedSessions({ load: async () => (s.reads++, s.value), save: async (v) => void (s.value = v), tell, online: () => s.online, now: () => s.now });
  return { s, list };
}

it('a session that ended while an earlier one is being told goes with the same round', async () => {
  const told: string[] = [];
  const { s, list } = setup(async (t) => {
    told.push(t);
    if (t === 'a') await list.add('b');
  });
  await list.add('a');
  await Promise.all([list.flush(), list.flush()]);
  expect(told).toEqual(['a', 'b']);
  expect(s.value).toBeNull();
  const reads = s.reads;
  await list.flush();
  expect(s.reads).toBe(reads); // known to be empty: the key store is left alone
});

it.each([[429, 'RATE_LIMITED', true], [503, 'INTERNAL_ERROR', true], [426, 'FORCE_UPDATE_REQUIRED', true], [401, 'UNAUTHENTICATED', false], [400, 'VALIDATION_FAILED', false]] as const)(
  'answer %s %s: kept = %s', async (status, code, kept) => {
    const { s, list } = setup(async () => { throw new ApiError(code, 'x', false, undefined, status); });
    await list.add('a');
    await list.flush();
    expect(s.value !== null).toBe(kept);
  });

it('bounded: the newest are kept; one older than any server session is dropped unsent; a damaged entry is no obstacle', async () => {
  const told: string[] = [];
  const { s, list } = setup(async (t) => void told.push(t));
  s.value = '{broken';
  for (let i = 0; i < ENDED_SESSIONS_MAX + 2; i++) await list.add(`t${i}`);
  expect((JSON.parse(s.value!) as { token: string }[]).map((e) => e.token)).toEqual(Array.from({ length: ENDED_SESSIONS_MAX }, (_, i) => `t${i + 2}`));
  s.now += ENDED_SESSION_KEEP_MS;
  await list.flush();
  expect(told).toEqual([]);
  expect(s.value).toBeNull();
});
