/**
 * Phase 11, the last review of the time rule (tracking/sink.ts): the phone's clock is set back, or runs ahead, between a
 * sign-out and the first positions afterwards. The limits that stay are S1 (docs/GAPS.md) and the first delivery of
 * satellite times on a phone that is ahead.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MemorySampleStore } from '../core/tracking/buffer';
import type * as Sink from '../core/tracking/sink';
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 29, 10, 0, 0);
let wall = T0; let mono = 1e6; let sink: typeof Sink; let store: MemorySampleStore;
const pass = (ms: number) => { wall += ms; mono += ms; };
const iso = (ms: number) => new Date(ms).toISOString();
const point = (ms: number) => ({ t: iso(ms), lat: 1, lng: 1, acc: 5, speed: null, heading: null, isMock: false, battery: null, provider: 'expo' as const });
const deliver = (...ms: number[]) => sink.persistSamples(ms.map(point));
const kept = async () => (await store.since('2000-01-01T00:00:00.000Z', 100)).map((s) => s.t);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const load = () => { jest.isolateModules(() => { sink = require('../core/tracking/sink'); }); sink.configureTrackingSink({ store }); };
const open = (ahead = 0) => sink.openTrackingWindow({ until: null, userId: 'u', from: T0 - 60 * MIN, clockOffsetMs: ahead });
beforeEach(async () => {
  wall = T0; mono += 1e6; await AsyncStorage.clear(); store = new MemorySampleStore();
  jest.spyOn(Date, 'now').mockImplementation(() => wall); jest.spyOn(performance, 'now').mockImplementation(() => mono); load();
});
afterEach(() => jest.restoreAllMocks());
it('S0 control: from before refused, own kept', async () => {
  await open(); const before = wall - 68_000; pass(MIN); await deliver(before, wall);
  expect(await kept()).toEqual([iso(wall)]);
});
it('S3 opened 10 min ago by this run, clock set back 12 min: the batch of the last 40 s is kept', async () => {
  await open(); pass(10 * MIN); wall -= 12 * MIN;
  const b = [wall - 40_000, wall - 25_000, wall - 10_000, wall]; await deliver(...b);
  expect(await kept()).toEqual(b.map(iso));
});
it.each([['same run', false], ['app started again', true]])('S5 clock set back 10 min after the opening, then the held position from the signed-out time: refused (%s)', async (_n, again) => {
  const between = wall - 68_000; await open(); pass(20_000); wall -= 10 * MIN; if (again) load();
  await deliver(between); pass(MIN); await deliver(between, wall);
  expect(await kept()).toEqual([iso(wall)]);
});
it('S2 phone 2 min ahead: the asked start point came first, then the held phone-time position of 68 s before the opening', async () => {
  const between = wall - 68_000; await open(2 * MIN); pass(10_000);
  await (sink.persistSamples as (s: unknown[], n?: number, asked?: boolean) => Promise<unknown>)([point(wall - 2 * MIN)], wall, true);
  pass(50_000 + 5000); await deliver(between);
  expect(await kept()).not.toContain(iso(between));
});
it('S7 phone 10 min ahead, satellite time: from the second delivery on kept', async () => {
  await open(10 * MIN); pass(MIN); await deliver(wall - 10 * MIN); pass(MIN); await deliver(wall - 10 * MIN);
  expect(await kept()).toContain(iso(wall - 10 * MIN));
});
it('S8 held points of the recording itself, taken before the clock was set back: kept', async () => {
  await open(); pass(10 * MIN); const mine = wall - 20_000; wall -= 10 * MIN; await deliver(mine);
  expect(await kept()).toEqual([iso(mine)]);
});
it('S1 known limit (GAPS): clock corrected 10 min back while signed out; a last position with the old time is still kept', async () => {
  const between = wall; pass(MIN); wall -= 10 * MIN; await open(); await deliver(between);
  expect(await kept()).toEqual([iso(between)]);
});
it('S9 phone 10 min ahead: the asked start point (satellite time) is kept', async () => {
  await open(10 * MIN); pass(8000);
  await (sink.persistSamples as (s: unknown[], n?: number, asked?: boolean) => Promise<unknown>)([point(wall - 10 * MIN)], wall, true);
  expect(await kept()).toHaveLength(1);
});
it('set back twice after the opening: the held position from the signed-out time stays refused', async () => {
  const between = wall - 68_000;
  await open();
  pass(20_000);
  wall -= 5 * MIN;
  await deliver(wall);
  pass(20_000);
  wall -= 5 * MIN;
  await deliver(wall);
  await deliver(between);
  expect(await kept()).not.toContain(iso(between));
});
