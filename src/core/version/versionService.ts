import { evaluateVersionPolicy, parsePolicy, type GateDecision, type PlatformVersionPolicy } from './versionPolicy';

export type CachedPolicy = { policy: PlatformVersionPolicy; fetchedAt: number };

export type VersionServiceDeps = {
  fetchPolicy: () => Promise<PlatformVersionPolicy>;
  readCache: () => Promise<CachedPolicy | null>;
  writeCache: (c: CachedPolicy) => Promise<void>;
  buildNumber: number;
  now?: () => number;
};

export type VersionCheck = { decision: GateDecision; source: 'network' | 'cache' | 'none'; policy: PlatformVersionPolicy | null };

/**
 * Network first, cache fallback. A cached FORCE_UPDATE keeps blocking while offline
 * (a user cannot bypass force update by turning on airplane mode). With no network
 * and no cache the app starts (offline-first) and re-checks when the network returns.
 */
export async function checkVersion(deps: VersionServiceDeps): Promise<VersionCheck> {
  try {
    const policy = await deps.fetchPolicy();
    await deps.writeCache({ policy, fetchedAt: (deps.now ?? Date.now)() });
    return { decision: evaluateVersionPolicy(deps.buildNumber, policy), source: 'network', policy };
  } catch {
    const cached = await deps.readCache();
    const policy = cached ? parsePolicy(cached.policy) : null;
    if (policy) {
      const decision = evaluateVersionPolicy(deps.buildNumber, policy);
      // Maintenance is time-bound; don't block offline users on a stale maintenance flag.
      return { decision: decision.kind === 'MAINTENANCE' ? { kind: 'OK' } : decision, source: 'cache', policy };
    }
    return { decision: { kind: 'OK' }, source: 'none', policy: null };
  }
}
