/**
 * Force-update decision based on BUILD NUMBER (not the marketing version string).
 * Android: versionCode. iOS: CFBundleVersion. Both are positive integers set from version.json.
 *
 * Server contract (GET /app-config, headers X-App-Platform / X-App-Build):
 *   { platform, latestBuild, minimumSupportedBuild, blockedBuilds, latestVersionName,
 *     storeUrl, maintenanceMode, message, configurationVersion }
 */
export type PlatformVersionPolicy = {
  platform: 'android' | 'ios';
  latestBuild: number;
  minimumSupportedBuild: number;
  /** Specific builds pulled from use (e.g. a broken release) even if >= minimum. */
  blockedBuilds: number[];
  latestVersionName: string;
  storeUrl: string;
  maintenanceMode: boolean;
  /** Optional localized message: { en, hi, mr }. */
  message?: Partial<Record<string, string>>;
  configurationVersion: number;
};

export type GateDecision =
  | { kind: 'OK' }
  | { kind: 'RECOMMENDED_UPDATE'; latestBuild: number; storeUrl: string; latestVersionName: string }
  | { kind: 'FORCE_UPDATE'; reason: 'BELOW_MINIMUM' | 'BLOCKED_BUILD' | 'SERVER_REJECTED'; storeUrl: string; latestVersionName: string }
  | { kind: 'MAINTENANCE'; message?: Partial<Record<string, string>> };

/** True only for gates that stop the app (force update, maintenance); OK and RECOMMENDED_UPDATE never block. */
export function gateBlocks(gate: GateDecision | null | undefined): boolean {
  return !!gate && (gate.kind === 'FORCE_UPDATE' || gate.kind === 'MAINTENANCE');
}

export function evaluateVersionPolicy(currentBuild: number, policy: PlatformVersionPolicy): GateDecision {
  // Force update outranks maintenance: an unsupported binary must never run, even after maintenance ends.
  if (currentBuild < policy.minimumSupportedBuild) {
    return { kind: 'FORCE_UPDATE', reason: 'BELOW_MINIMUM', storeUrl: policy.storeUrl, latestVersionName: policy.latestVersionName };
  }
  if (policy.blockedBuilds.includes(currentBuild)) {
    return { kind: 'FORCE_UPDATE', reason: 'BLOCKED_BUILD', storeUrl: policy.storeUrl, latestVersionName: policy.latestVersionName };
  }
  if (policy.maintenanceMode) {
    return { kind: 'MAINTENANCE', message: policy.message };
  }
  if (currentBuild < policy.latestBuild) {
    return {
      kind: 'RECOMMENDED_UPDATE',
      latestBuild: policy.latestBuild,
      storeUrl: policy.storeUrl,
      latestVersionName: policy.latestVersionName,
    };
  }
  return { kind: 'OK' };
}

/** Defensive validation of what the server sent (a bad payload must not brick the app). */
export function parsePolicy(input: unknown): PlatformVersionPolicy | null {
  if (!input || typeof input !== 'object') return null;
  const o = input as Record<string, unknown>;
  const int = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
  const latestBuild = int(o.latestBuild);
  const minimumSupportedBuild = int(o.minimumSupportedBuild);
  if (latestBuild === null || minimumSupportedBuild === null) return null;
  if (o.platform !== 'android' && o.platform !== 'ios') return null;
  const blocked = Array.isArray(o.blockedBuilds) ? o.blockedBuilds.filter((b): b is number => int(b) !== null) : [];
  return {
    platform: o.platform,
    latestBuild: Math.max(latestBuild, minimumSupportedBuild),
    minimumSupportedBuild,
    blockedBuilds: blocked,
    latestVersionName: typeof o.latestVersionName === 'string' ? o.latestVersionName : '',
    storeUrl: typeof o.storeUrl === 'string' ? o.storeUrl : '',
    maintenanceMode: o.maintenanceMode === true,
    message: o.message && typeof o.message === 'object' ? (o.message as Record<string, string>) : undefined,
    configurationVersion: int(o.configurationVersion) ?? 0,
  };
}

export function localizedMessage(message: Partial<Record<string, string>> | undefined, lang: string): string | undefined {
  if (!message) return undefined;
  return message[lang] || message.en || undefined;
}
