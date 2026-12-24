/**
 * PHASE10 §2.7 — the permission state machine, pure (no native imports) so every state is unit-tested.
 *
 * Normalises raw OS answers (expo-modules-core `PermissionResponse` shape) into `PermissionStatus`, derives "revoked"
 * (was granted, now not) and decides the next step of a feature gate.
 */
import type { DeviceCapability, PermissionState, PermissionStatus } from './types';

/** expo-modules-core PermissionResponse (+ the platform extras the location / photos modules add). */
export type RawPermission = {
  status?: 'granted' | 'denied' | 'undetermined' | string;
  granted?: boolean;
  canAskAgain?: boolean;
  /** expo-image-picker media library: 'all' | 'limited' | 'none'. */
  accessPrivileges?: 'all' | 'limited' | 'none' | string;
  ios?: { scope?: 'whenInUse' | 'always' | 'none' | string; accuracy?: 'full' | 'reduced' | string };
  android?: { accuracy?: 'fine' | 'coarse' | 'none' | string; scoped?: string };
};

export function normalizePermission(raw: RawPermission | null | undefined): PermissionStatus {
  if (!raw) return { state: 'unavailable', canAskAgain: false };
  const canAskAgain = raw.canAskAgain !== false;
  const granted = raw.granted === true || raw.status === 'granted';
  const rawScope = raw.ios?.scope;
  const scope: PermissionStatus['scope'] = rawScope === 'always' || rawScope === 'whenInUse' || rawScope === 'none' ? rawScope : undefined;
  const reduced = raw.ios?.accuracy === 'reduced' || raw.android?.accuracy === 'coarse';
  const precise = raw.ios?.accuracy || raw.android?.accuracy ? !reduced : undefined;
  const extra = { ...(scope ? { scope } : {}), ...(precise !== undefined ? { precise } : {}) };
  if (granted) {
    if (raw.accessPrivileges === 'limited') return { state: 'limited', canAskAgain, ...extra };
    if (reduced) return { state: 'reduced', canAskAgain, ...extra };
    return { state: 'granted', canAskAgain, ...extra };
  }
  if (raw.status === 'undetermined') return { state: 'undetermined', canAskAgain: true, ...extra };
  return { state: canAskAgain ? 'denied' : 'blocked', canAskAgain, ...extra };
}

/** May the feature run? (granted, limited photos, approximate location — the last two with a notice). */
export function isUsable(s: PermissionState): boolean {
  return s === 'granted' || s === 'limited' || s === 'reduced';
}

/** The state shown to the person: "revoked" when it was usable on the last check and is not any more. */
export type DisplayState = PermissionState | 'revoked';
export function displayState(prev: PermissionState | null | undefined, now: PermissionState): DisplayState {
  // Simulator low: a permission the phone can ask for again ("not asked yet", e.g. after a privacy reset or a
  // reinstall) is never shown as "Turned off".
  if (prev && isUsable(prev) && !isUsable(now) && now !== 'unavailable' && now !== 'undetermined') return 'revoked';
  return now;
}

/**
 * Next step of `<PermissionGate>` (§2.7):
 * - proceed: allowed;
 * - proceed-flagged: allowed with a notice (approximate location → "Precise location is off"; limited photos);
 * - rationale: explain first, then the OS prompt (never asked, or refused but may ask again);
 * - open-settings: blocked or revoked — only the settings app can change it;
 * - unavailable: no such hardware (the feature hides or degrades).
 * "Allow once" is not cached: the gate re-checks on every use (the OS reports undetermined again next launch).
 */
export type GateStep = 'proceed' | 'proceed-flagged' | 'rationale' | 'open-settings' | 'unavailable';
export function gateStep(status: PermissionStatus, revoked = false): GateStep {
  switch (status.state) {
    case 'granted':
      return 'proceed';
    case 'limited':
    case 'reduced':
      return 'proceed-flagged';
    case 'undetermined':
      return 'rationale';
    case 'denied':
      return revoked || !status.canAskAgain ? 'open-settings' : 'rationale';
    case 'blocked':
      return 'open-settings';
    default:
      return 'unavailable';
  }
}

/** Heartbeat `locationPermission` (§2.2): always / whenInUse / reduced / denied. */
export function heartbeatLocation(fg: PermissionStatus, bg: PermissionStatus | null): 'always' | 'whenInUse' | 'reduced' | 'denied' {
  if (!isUsable(fg.state)) return 'denied';
  if (fg.state === 'reduced') return 'reduced';
  if (bg && isUsable(bg.state)) return 'always';
  if (fg.scope === 'always') return 'always';
  return 'whenInUse';
}

/** Which capabilities the Permission centre lists, given what the organization needs. */
export function capabilitiesToShow(opts: { platform: string; backgroundNeeded: boolean }): DeviceCapability[] {
  const list: DeviceCapability[] = ['location'];
  if (opts.backgroundNeeded) list.push('backgroundLocation');
  list.push('camera', 'photos', 'notifications');
  if (opts.platform === 'android') list.push('batteryOptimization');
  return list;
}
