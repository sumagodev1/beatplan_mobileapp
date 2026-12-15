/**
 * Review L13: the bootstrap refresh a sync `resetRequired` asks for (PHASE5: the user's scope changed — moved in the
 * hierarchy, role / scope changed). The pull calls back in the middle of a run, so the refresh must not run beside it:
 *  - it runs inside `exclusive` (SyncEngine.exclusive: after the run in flight, before the next one), because the
 *    refresh may forget datasets the user cannot read any more;
 *  - single flight: several datasets saying resetRequired in the same run share one refresh;
 *  - a request that arrives while the refresh is already fetching gets one more refresh afterwards (the fetched copy
 *    may predate the change it reports), never a parallel one.
 */
export function createScopeRefresh(deps: {
  exclusive: <T>(fn: () => Promise<T>) => Promise<T>;
  refresh: () => Promise<boolean>;
}): () => Promise<boolean> {
  let pending: Promise<boolean> | null = null;
  let fetching = false;
  let again = false;
  const once = () =>
    deps.exclusive(async () => {
      fetching = true;
      try {
        return await deps.refresh();
      } finally {
        fetching = false;
      }
    });
  return function request(): Promise<boolean> {
    if (pending) {
      if (fetching) again = true;
      return pending;
    }
    pending = (async () => {
      let ok = false;
      do {
        again = false;
        ok = await once().catch(() => false);
      } while (again);
      return ok;
    })().finally(() => {
      pending = null;
    });
    return pending;
  };
}
