/**
 * Review L13: a pull's `resetRequired` asks for a bootstrap refresh in the middle of a sync run. That refresh may
 * forget datasets (engine.forgetDataset), so it must never run beside a pull in flight nor beside another refresh:
 * SyncEngine.exclusive + createScopeRefresh (single flight, one trailing refresh for a change reported mid-fetch).
 */
import { SyncEngine } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import { createScopeRefresh } from '../core/sync/scopeRefresh';

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
const deferred = <T>(): Deferred<T> => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const page = (over: object = {}) => ({ changes: [], nextCursor: 'c', hasMore: false, resetRequired: false, ...over });

function makeEngine(pull: jest.Mock, onResetRequired?: () => void) {
  const log: string[] = [];
  const engine = new SyncEngine({
    store: new MemoryOutboxStore(),
    cursors: new MemoryCursorStore(),
    applier: {
      onAccepted: async () => undefined,
      applyChanges: async () => undefined,
      resetDataset: async (ds: string) => void log.push(`reset:${ds}`),
      applyServerRecord: async () => undefined,
    } as never,
    uuid: () => 'op',
    datasets: ['customers', 'visits'],
    transport: { push: async () => [], pull },
    onResetRequired,
  });
  return { engine, log };
}

describe('SyncEngine.exclusive', () => {
  it('waits for the pull in flight, and a sync requested meanwhile starts only after the section', async () => {
    const gate = deferred<ReturnType<typeof page>>();
    const pull = jest.fn().mockImplementationOnce(() => gate.promise).mockResolvedValue(page());
    const { engine } = makeEngine(pull);
    const events: string[] = [];

    const run1 = engine.syncNow();
    await flush();
    expect(pull).toHaveBeenCalledTimes(1);
    const section = engine.exclusive(async () => {
      events.push(`section-start pulls=${pull.mock.calls.length}`);
      await flush();
      events.push('section-end');
      return 'done';
    });
    await flush();
    expect(events).toEqual([]); // the pull is still in flight

    gate.resolve(page());
    await run1;
    const run2 = engine.syncNow(); // requested while the section runs / is pending
    const callsBefore = pull.mock.calls.length;
    await expect(section).resolves.toBe('done');
    expect(events[0]).toBe(`section-start pulls=${callsBefore}`);
    expect(events).toContain('section-end');
    await run2;
    expect(pull.mock.calls.length).toBeGreaterThan(callsBefore); // the deferred run was not dropped
  });

  it('two sections never overlap and run in call order', async () => {
    const { engine } = makeEngine(jest.fn().mockResolvedValue(page()));
    const events: string[] = [];
    const section = (name: string) =>
      engine.exclusive(async () => {
        events.push(`${name}:start`);
        await flush();
        events.push(`${name}:end`);
      });
    await Promise.all([section('a'), section('b')]);
    expect(events).toEqual(['a:start', 'a:end', 'b:start', 'b:end']);
  });

  it('a failing section releases the engine', async () => {
    const pull = jest.fn().mockResolvedValue(page());
    const { engine } = makeEngine(pull);
    await expect(engine.exclusive(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await engine.syncNow();
    expect(pull).toHaveBeenCalled();
  });
});

describe('resetRequired → bootstrap refresh (single flight, never beside a pull)', () => {
  it('the refresh (and the dataset it forgets) waits until the run that reported the reset is over', async () => {
    const order: string[] = [];
    let refresh!: () => Promise<boolean>;
    const secondPage = deferred<ReturnType<typeof page>>();
    const pull = jest.fn()
      .mockResolvedValueOnce(page({ resetRequired: true })) // customers: reset
      .mockResolvedValueOnce(page()) // customers: re-pull from scratch
      .mockImplementationOnce(() => {
        order.push('visits-pull-start');
        return secondPage.promise.then((p) => {
          order.push('visits-pull-end');
          return p;
        });
      })
      .mockResolvedValue(page());
    const { engine } = makeEngine(pull, () => void refresh());
    refresh = createScopeRefresh({
      exclusive: (fn) => engine.exclusive(fn),
      refresh: async () => {
        order.push('refresh');
        await engine.forgetDataset('visits');
        return true;
      },
    });

    const run = engine.syncNow();
    await flush();
    expect(order).toEqual(['visits-pull-start']); // reset reported, refresh held back
    secondPage.resolve(page());
    await run;
    await flush();
    expect(order).toEqual(['visits-pull-start', 'visits-pull-end', 'refresh']);
  });

  it('several resets in one run share one refresh; a reset during the fetch gets exactly one more', async () => {
    const { engine } = makeEngine(jest.fn().mockResolvedValue(page()));
    const fetches: Deferred<boolean>[] = [];
    let active = 0;
    let maxActive = 0;
    const request = createScopeRefresh({
      exclusive: (fn) => engine.exclusive(fn),
      refresh: () => {
        active++;
        maxActive = Math.max(maxActive, active);
        const d = deferred<boolean>();
        fetches.push(d);
        return d.promise.finally(() => active--);
      },
    });

    const a = request();
    const b = request(); // same run, before the fetch started: joins
    expect(b).toBe(a);
    await flush();
    expect(fetches).toHaveLength(1);
    request(); // arrives while fetching: one trailing refresh
    request();
    fetches[0]!.resolve(true);
    await flush();
    expect(fetches).toHaveLength(2);
    fetches[1]!.resolve(true);
    await expect(a).resolves.toBe(true);
    expect(fetches).toHaveLength(2);
    expect(maxActive).toBe(1);
  });

  it('a refresh that throws resolves false and the next request starts a new one', async () => {
    const { engine } = makeEngine(jest.fn().mockResolvedValue(page()));
    const refresh = jest.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(true);
    const request = createScopeRefresh({ exclusive: (fn) => engine.exclusive(fn), refresh });
    await expect(request()).resolves.toBe(false);
    await expect(request()).resolves.toBe(true);
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
