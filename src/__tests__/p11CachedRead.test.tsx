/**
 * Review of 9365505: useCachedRead (about 25 places) counts its questions instead of comparing the key, and a reload kept
 * from an earlier render asks what is on screen now.
 */
import { act, renderHook } from '@testing-library/react-native';
import { useApp } from '../core/app';
import { useCachedRead } from '../ui/fieldwork';
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
function setup() {
  const calls: { q: string; done: (v: string) => void }[] = [];
  const load = (q: string) => new Promise<{ cached: { data: string; fetchedAt: number } }>((r) => calls.push({ q, done: (v) => r({ cached: { data: v, fetchedAt: 1 } }) }));
  return { calls, load };
}
beforeEach(() => act(() => useApp.setState({ online: true })));
it('H1 a reload kept from before the period changed (after a save) does not leave the new period loading', async () => {
  const { calls, load } = setup();
  const h = await renderHook(({ q }: { q: string }) => useCachedRead(() => load(q), [q]), { initialProps: { q: 'week' } });
  await tick(); await act(async () => calls[0]!.done('week-1'));
  const old = h.result.current.reload;
  await h.rerender({ q: 'month' }); await tick();
  await act(async () => { void old(); });
  await act(async () => { calls.filter((c) => c.q === 'month').forEach((c) => c.done('month-1')); });
  await act(async () => { calls.filter((c) => c.q === 'week').forEach((c) => c.done('week-2')); });
  await tick();
  expect(h.result.current.data).toBe('month-1');
  expect(h.result.current.loading).toBe(false);
});
it('H2 connection comes back while a reload of the offline time still runs', async () => {
  const { calls, load } = setup();
  await act(async () => useApp.setState({ online: false }));
  const h = await renderHook(() => useCachedRead(() => load('x'), []));
  await tick(); await act(async () => calls[0]!.done('cached'));
  const old = h.result.current.reload;
  await act(async () => useApp.setState({ online: true })); await tick();
  await act(async () => { void old(); });
  await act(async () => { calls.slice(1).forEach((c, i) => c.done(`fresh-${i}`)); }); await tick();
  expect(h.result.current.loading).toBe(false);
  expect(h.result.current.data).toMatch(/^fresh/);
});
it('H3 two reads of the same key: the later question wins', async () => {
  const { calls, load } = setup();
  const h = await renderHook(() => useCachedRead(() => load('x'), []));
  await tick();
  await act(async () => { void h.result.current.reload(); });
  await act(async () => calls[1]!.done('new'));
  await act(async () => calls[0]!.done('old'));
  expect(h.result.current.data).toBe('new');
});
