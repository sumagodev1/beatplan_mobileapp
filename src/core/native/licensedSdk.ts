/**
 * PHASE10 §2.2 / D-1 — the licensed background-location SDK behind the same interface. The owner binds a licence and a
 * package (docs/GAPS.md); until then every call refuses with NOT_CONFIGURED and the registry never selects it unless
 * `EXPO_PUBLIC_BG_LOCATION=licensed`.
 *
 * Config mapping the binding must implement (from `BackgroundConfig`):
 * - intervalSec → SDK `locationUpdateInterval` (ms) / `heartbeatInterval` (s, PERIODIC)
 * - distanceFilterM → `distanceFilter`
 * - accuracy HIGH → `desiredAccuracy: HIGH`, BALANCED → `MEDIUM` (P11-C58: follows the policy's limit, LIVE always HIGH);
 *   GEOFENCE → geofence-only mode; a changed config is applied with `setConfig` on the running service (held points stay)
 * - stop detection → `stopTimeout` 5 min, `stopOnStationary: false`
 * - `preventSuspend: true` (iOS), `foregroundService: true` + notification title / body (Android)
 * - motion activity → `disableMotionActivityUpdates: false` (asks Motion & Fitness on iOS)
 * Samples go to `deliverSamples` (backgroundHub) with provider 'licensed'.
 */
import type { BackgroundLocationAdapter } from './types';
import { onBackgroundError, onBackgroundSamples } from './backgroundHub';

export class NotConfiguredError extends Error {
  readonly code = 'NOT_CONFIGURED';
  constructor() {
    super('Licensed background-location SDK is not configured (owner item)');
    this.name = 'NotConfiguredError';
  }
}

export const licensedSdkLocation: BackgroundLocationAdapter = {
  provider: 'licensed',
  async start() {
    throw new NotConfiguredError();
  },
  async stop() {
    // nothing running
  },
  async status() {
    return { running: false, provider: 'licensed', lastError: 'NOT_CONFIGURED' };
  },
  onSamples: onBackgroundSamples,
  onError: onBackgroundError,
};
