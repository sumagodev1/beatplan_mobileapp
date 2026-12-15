/**
 * Tenant configuration changed (PHASE6_CONTRACT §0: publishing a definition, editing masters or terminology bumps
 * `config_version`; the heartbeat / bootstrap carry it as `tenantConfigVersion` / `tenant.configVersion`).
 * The phone then re-pulls masters and terminology from the start (cursor reset — the stored rows stay usable offline
 * until the new copy arrives; nothing is emptied first) and refetches every published form it holds. Pure: unit-tested.
 */
import type { PublishedForm } from './api/contracts';
import { ApiError } from './api/types';
import type { CursorStore, PullDataset } from './sync/types';

export const CONFIG_DATASETS: readonly PullDataset[] = ['masters', 'terminology'];

export type ConfigRefreshDeps = {
  /** Runs `fn` while no push / pull is in flight (engine.exclusive), so a run does not write an old cursor back. */
  exclusive: <T>(fn: () => Promise<T>) => Promise<T>;
  cursors: CursorStore;
  forms: { keys(): Promise<string[]>; put(f: PublishedForm, configVersion: number | null): Promise<void>; remove(key: string): Promise<void> };
  fetchForm: (key: string) => Promise<PublishedForm>;
  sync: () => Promise<unknown>;
};

export type ConfigRefreshResult = { formsRefreshed: string[]; formsRemoved: string[]; formsFailed: string[] };

export async function refreshTenantConfig(deps: ConfigRefreshDeps, configVersion: number | null): Promise<ConfigRefreshResult> {
  await deps.exclusive(async () => {
    for (const ds of CONFIG_DATASETS) await deps.cursors.set(ds, null);
  });
  const out: ConfigRefreshResult = { formsRefreshed: [], formsRemoved: [], formsFailed: [] };
  for (const key of await deps.forms.keys()) {
    try {
      await deps.forms.put(await deps.fetchForm(key), configVersion);
      out.formsRefreshed.push(key);
    } catch (e) {
      // Unpublished / deleted / no longer allowed: the stale copy must not be used any more.
      if (e instanceof ApiError && (e.code === 'NOT_FOUND' || e.code === 'FORBIDDEN' || e.code === 'MODULE_NOT_ENABLED')) {
        await deps.forms.remove(key);
        out.formsRemoved.push(key);
      } else out.formsFailed.push(key); // offline / server error: keep the stored copy, next bump or open retries
    }
  }
  await deps.sync();
  return out;
}
