/**
 * PHASE10 §2.2 / §2.7 — what the heartbeat reports about the device (the manager's compliance view reads it):
 * `locationPermission` always / whenInUse / reduced / denied and `batteryLevel` (0–100). Never throws.
 */
import { native } from './registry';
import { heartbeatLocation } from './permissionState';

export async function devicePermissionReport(): Promise<{ locationPermission?: string; batteryLevel?: number }> {
  const n = native();
  const out: { locationPermission?: string; batteryLevel?: number } = {};
  try {
    const fg = await n.permissions.status('location');
    const bg = await n.permissions.status('backgroundLocation').catch(() => null);
    out.locationPermission = heartbeatLocation(fg, bg);
  } catch {
    // unknown: left out
  }
  const battery = await n.device.batteryPct().catch(() => null);
  if (typeof battery === 'number') out.batteryLevel = battery;
  return out;
}
