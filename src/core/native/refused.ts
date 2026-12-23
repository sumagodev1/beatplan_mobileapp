/**
 * P10-MS22 — made-up evidence never reaches a real server. Where configuration (`EXPO_PUBLIC_BG_LOCATION=mock`) or the
 * device (a simulator has no camera) would give simulated positions or photos to a live API, the registry uses
 * these instead (when not: simulationPolicy.ts): the capability says it is not available, and nothing else quietly takes its place.
 */
import { DevicePermissionError, type BackgroundLocationAdapter, type CameraAdapter, type DeviceCapability, type PermissionAdapter, type PermissionStatus } from './types';

const REFUSED: PermissionStatus = { state: 'unavailable', canAskAgain: false, simulationRefused: true };

export const refusedBackgroundLocation: BackgroundLocationAdapter = {
  provider: 'mock',
  unavailable: 'SIMULATION_REFUSED',
  async start() {
    throw new DevicePermissionError('backgroundLocation', 'unavailable');
  },
  async stop() {
    // nothing running
  },
  async status() {
    return { running: false, provider: 'mock', lastError: 'SIMULATION_REFUSED' };
  },
  onSamples: () => () => undefined,
  onError: () => () => undefined,
};

/** The photo library is real on a simulator too; only the camera is refused. */
export function withoutCamera(real: CameraAdapter): CameraAdapter {
  return {
    async capture(o) {
      if (o.source === 'camera') throw new DevicePermissionError('camera', 'unavailable');
      return real.capture(o);
    },
  };
}

/** The Permission centre and every permission gate see the refused capabilities as not available (never an OS prompt). */
export function withoutCapabilities(real: PermissionAdapter, refused: readonly DeviceCapability[]): PermissionAdapter {
  if (!refused.length) return real;
  return {
    status: async (cap) => (refused.includes(cap) ? { ...REFUSED } : real.status(cap)),
    request: async (cap) => (refused.includes(cap) ? { ...REFUSED } : real.request(cap)),
    openSettings: (cap) => real.openSettings(cap),
  };
}
