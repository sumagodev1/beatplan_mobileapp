/**
 * PHASE10 §2.7 — the Permission centre's state: one status per capability, "revoked" derived from the last usable
 * set (kept on the device), re-checked on AppState `active` and before every gated use. "Allow once" is never cached:
 * every gate asks the adapter again.
 */
import { create } from 'zustand';
import { Platform } from 'react-native';
import { KEYS, kv } from '../storage';
import { native } from './registry';
import { capabilitiesToShow, displayState, isUsable, type DisplayState } from './permissionState';
import { CAPABILITY_KEYS, type DeviceCapability, type PermissionStatus } from './types';

export type CapabilityRow = { cap: DeviceCapability; status: PermissionStatus; display: DisplayState };

type State = {
  rows: Partial<Record<DeviceCapability, CapabilityRow>>;
  checkedAt: number | null;
  /** Capabilities that became unusable while working (banner on Home). */
  revoked: DeviceCapability[];
};

export const usePermissions = create<State>(() => ({ rows: {}, checkedAt: null, revoked: [] }));

async function lastUsable(): Promise<Set<DeviceCapability>> {
  return new Set((await kv.getJSON<DeviceCapability[]>(KEYS.permissionsLastUsable)) ?? []);
}

/** Re-check every capability (cheap: no prompts). Returns the rows. */
export async function refreshPermissions(): Promise<Partial<Record<DeviceCapability, CapabilityRow>>> {
  const prev = await lastUsable();
  const asked = new Set((await kv.getJSON<DeviceCapability[]>(KEYS.permissionsRationaleSeen).catch(() => null)) ?? []);
  const rows: Partial<Record<DeviceCapability, CapabilityRow>> = {};
  const usable: DeviceCapability[] = [];
  for (const cap of CAPABILITY_KEYS) {
    const status = await native().permissions.status(cap).catch((): PermissionStatus => ({ state: 'unavailable', canAskAgain: false }));
    const display = notAskedYet(status, asked.has(cap)) ? 'undetermined' : displayState(prev.has(cap) ? 'granted' : null, status.state);
    rows[cap] = { cap, status, display };
    if (isUsable(status.state)) usable.push(cap);
  }
  await kv.setJSON(KEYS.permissionsLastUsable, usable);
  // "revoked" stays visible until it is usable again (the person sees it even after a second check).
  const stillRevoked = usePermissions.getState().revoked.filter((c) => !isUsable(rows[c]!.status.state) && rows[c]!.status.state !== 'undetermined');
  const newly = CAPABILITY_KEYS.filter((c) => rows[c]!.display === 'revoked');
  const revoked = [...new Set([...stillRevoked, ...newly])];
  for (const c of revoked) rows[c] = { ...rows[c]!, display: 'revoked' };
  usePermissions.setState({ rows, checkedAt: Date.now(), revoked });
  return rows;
}

/**
 * Android report 1 K5: Android 13 answers "denied" for notifications (and other runtime permissions) the app has never
 * asked for — shown as "Not asked yet", not "Not allowed", until this app has asked (requestPermission remembers it).
 * The gate is the same either way (explain first, then the OS prompt).
 */
export function notAskedYet(status: PermissionStatus, askedBefore: boolean): boolean {
  return !askedBefore && status.state === 'denied' && status.canAskAgain;
}

/** Shows the OS prompt (after the rationale) and refreshes. */
export async function requestPermission(cap: DeviceCapability): Promise<PermissionStatus> {
  const seen = new Set((await kv.getJSON<DeviceCapability[]>(KEYS.permissionsRationaleSeen)) ?? []);
  seen.add(cap);
  await kv.setJSON(KEYS.permissionsRationaleSeen, [...seen]);
  const st = await native().permissions.request(cap);
  await refreshPermissions();
  return st;
}

export async function openPermissionSettings(cap?: DeviceCapability): Promise<void> {
  await native().permissions.openSettings(cap);
}

/** Rows the Permission centre shows (background only when the policy needs it; battery on Android). */
export function visibleCapabilities(backgroundNeeded: boolean, platform: string = Platform.OS): DeviceCapability[] {
  return capabilitiesToShow({ platform, backgroundNeeded });
}

/**
 * Does the organization's tracking need "Always" location? (mode PERIODIC / LIVE / GEOFENCE.)
 * Android report 1 K9: by the policy's mode, not by `active` (false until the check-in): the Permission centre shows
 * the row before the day starts too, so a "Not now" can be found again there.
 */
export function backgroundNeeded(tracking: { mode?: string | null } | null | undefined): boolean {
  return !!tracking && ['PERIODIC', 'LIVE', 'GEOFENCE'].includes(String(tracking.mode ?? '').toUpperCase());
}

/**
 * Android report 1 K9: offer background location by itself — once per person, right after a check-in — when the policy
 * needs tracking, location is allowed while using the app, and background location is not (and can still be given).
 */
export function shouldOfferBackground(opts: {
  tracking: { mode?: string | null } | null | undefined;
  location: PermissionStatus | null;
  background: PermissionStatus | null;
  offeredBefore: boolean;
}): boolean {
  if (opts.offeredBefore || !backgroundNeeded(opts.tracking) || !opts.location || !opts.background) return false;
  if (!isUsable(opts.location.state)) return false;
  return !isUsable(opts.background.state) && opts.background.state !== 'unavailable';
}
/**
 * Phase 11 (Android 13+): the notice "your work route is being recorded" needs the notification permission. Asked before
 * a check-in starts the recording, while the phone has never asked; a refusal is final (tracking goes on without it).
 */
export async function claimTrackingNoticeAsk(tracking: { mode?: string | null } | null | undefined, os: string = Platform.OS): Promise<boolean> {
  if (os !== 'android' || !backgroundNeeded(tracking)) return false;
  if (await kv.getItem(KEYS.trackingNoticeAsked).catch(() => '1')) return false;
  const row = (await refreshPermissions().catch(() => null))?.notifications;
  if (!row || row.display !== 'undetermined') return false;
  await kv.setItem(KEYS.trackingNoticeAsked, '1').catch(() => undefined);
  return true;
}
/** Remembers the offer BEFORE it is shown (a kill while it is open never asks a second time). */
export async function claimBackgroundOffer(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false;
  const done = new Set((await kv.getJSON<string[]>(KEYS.backgroundOffered).catch(() => null)) ?? []);
  if (done.has(userId)) return false;
  done.add(userId);
  await kv.setJSON(KEYS.backgroundOffered, [...done]).catch(() => undefined);
  return true;
}
export async function backgroundOfferedTo(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return true;
  return ((await kv.getJSON<string[]>(KEYS.backgroundOffered).catch(() => null)) ?? []).includes(userId);
}

/** Logout / wipe: forget the device permission memory of this user session. */
export async function resetPermissionMemory() {
  await kv.removeItem(KEYS.permissionsLastUsable).catch(() => undefined);
  usePermissions.setState({ rows: {}, checkedAt: null, revoked: [] });
}
