/**
 * Authorization on the phone (PHASE4_CONTRACT §2, §6–8). Pure functions, unit-tested without React Native.
 *
 * The permission SET, channels, data scope, effective policy and navigation always come from the server (bootstrap,
 * stored offline). This file only knows which app capability needs which catalogue permission — app structure, like
 * SCREEN_MODULE in modules.ts — so buttons and screens stay honest. The server stays authoritative (403 FORBIDDEN /
 * push BLOCKED_BY_POLICY FORBIDDEN).
 */
import type { Channel, EffectivePolicy } from './api/contracts';
import type { OutboxOperation } from './sync/types';

export type AuthzLike =
  | {
      permissions?: readonly string[] | null;
      authzVersion?: number | null;
      channels?: readonly Channel[] | null;
      mustAcceptLocationDisclosure?: boolean | null;
    }
  | null
  | undefined;

/**
 * Is the permission set authoritative? A bootstrap without `authzVersion` comes from a pre-Phase-4 server (or was
 * cached by an older build) and carries legacy keys: nothing is hidden then (the server still enforces), like an
 * unknown module set. Hiding everything on an upgrade would strand users offline.
 */
export function permissionsKnown(a: AuthzLike): boolean {
  return !!a && Array.isArray(a.permissions) && typeof a.authzVersion === 'number';
}

/** Any of `keys` granted. No keys = no permission needed. Unknown permission set = allowed (server enforces). */
export function hasAnyPermission(a: AuthzLike, keys: readonly string[] | null | undefined): boolean {
  if (!keys || keys.length === 0) return true;
  if (!permissionsKnown(a)) return true;
  return keys.some((k) => a!.permissions!.includes(k));
}

/**
 * App capability → catalogue permission keys (any of). Keys are the permission catalogue's (`module.entity.action`,
 * beatplan_front/src/data/permissions.ts adopted by the backend, PHASE4_CONTRACT §1).
 */
export const CAPABILITIES = {
  'customers.view': ['customer.record.view'],
  'customers.create': ['customer.record.create'],
  'beat.view': ['bpl.plan.view', 'visit.record.view'],
  'visit.execute': ['visit.record.create'],
  'attendance.view': ['att.record.view', 'att.record.mark'],
  'attendance.mark': ['att.record.mark'],
} as const satisfies Record<string, readonly string[]>;
export type Capability = keyof typeof CAPABILITIES;

export function can(a: AuthzLike, cap: Capability): boolean {
  return hasAnyPermission(a, CAPABILITIES[cap]);
}

/** Screens (route names) that need a capability to be opened. Home, Sync, Profile, Language … need none. */
export const SCREEN_CAPABILITY: Record<string, Capability> = {
  beat: 'beat.view',
  visit: 'beat.view',
  customers: 'customers.view',
  'customer-new': 'customers.create',
  attendance: 'attendance.view',
};

export function isScreenAllowed(a: AuthzLike, screen: string): boolean {
  const cap = SCREEN_CAPABILITY[screen];
  return cap ? can(a, cap) : true;
}

/** Sync entity → permission the server checks for a push of that entity (mirrors the mock server). */
export function capabilityForOp(op: Pick<OutboxOperation, 'entity'>): Capability {
  if (op.entity === 'customer') return 'customers.create'; // the phone only creates customers so far
  if (op.entity === 'attendance') return 'attendance.mark';
  return 'visit.execute';
}

/**
 * Field actions collect location (attendance, visit check-in / outcome, new customer with GPS). They need the
 * accepted location disclosure (PHASE4_CONTRACT §7). Viewing and syncing already-saved work never do.
 */
export const FIELD_CAPABILITIES: readonly Capability[] = ['attendance.mark', 'visit.execute', 'customers.create'];

/** Must the location disclosure be accepted before field actions? */
export function needsLocationDisclosure(a: AuthzLike): boolean {
  return a?.mustAcceptLocationDisclosure === true;
}

/**
 * May this user use the mobile app? Unknown channels (older server) → yes; the server checks at sign-in / refresh
 * (403 CHANNEL_NOT_ALLOWED).
 */
export function mobileChannelAllowed(a: AuthzLike): boolean {
  if (!a || !Array.isArray(a.channels)) return true;
  return a.channels.includes('MOBILE');
}

// ---------------------------------------------------------------------------------------------------------------
// Effective policy (Organization → Role → Employee, resolved by the server)
// ---------------------------------------------------------------------------------------------------------------

type PolicyHolder = { policy?: EffectivePolicy | null; policies?: { allowOfflineAttendance?: boolean } | null } | null | undefined;

/** Value at `section.field` of the caller's effective policy (undefined when the server did not send it). */
export function policyValue(boot: PolicyHolder, path: `${string}.${string}`): unknown {
  const [section, ...rest] = path.split('.');
  let cur: unknown = boot?.policy?.[section!];
  for (const p of rest) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

/**
 * Offline attendance allowed? Effective policy `attendance.offlineAllowed` (Phase 4); else the Phase 1–3 tenant
 * flag `policies.allowOfflineAttendance`; else the BUILD_GUIDE default (off).
 */
export function attendanceOfflineAllowed(boot: PolicyHolder): boolean {
  const v = policyValue(boot, 'attendance.offlineAllowed');
  if (typeof v === 'boolean') return v;
  return boot?.policies?.allowOfflineAttendance ?? false;
}

// ---------------------------------------------------------------------------------------------------------------
// Sync ops the server refused for authorization (push result FORBIDDEN)
// ---------------------------------------------------------------------------------------------------------------

export const LOCATION_DISCLOSURE_REASON = 'LOCATION_DISCLOSURE';

type ForbiddenInfo = { permission: string | null; reason: string | null };

/** FORBIDDEN details of an op (permission / reason), or null when the op was not refused for authorization. */
export function forbiddenInfo(op: Pick<OutboxOperation, 'lastErrorCode' | 'lastErrorDetails'>): ForbiddenInfo | null {
  if (op.lastErrorCode !== 'FORBIDDEN') return null;
  const d = (op.lastErrorDetails ?? {}) as Record<string, unknown>;
  return {
    permission: typeof d.permission === 'string' ? d.permission : null,
    reason: typeof d.reason === 'string' ? d.reason : null,
  };
}

/**
 * Ops refused with FORBIDDEN that may be sent again (same operationId; the server is idempotent) because the
 * bootstrap now allows them: the disclosure was accepted, or the missing permission was granted.
 * A FORBIDDEN without a known permission is left for the user's manual Retry.
 */
export function releasableForbiddenOps<T extends Pick<OutboxOperation, 'operationId' | 'status' | 'lastErrorCode' | 'lastErrorDetails'>>(
  ops: readonly T[],
  a: AuthzLike,
): T[] {
  return ops.filter((op) => {
    if (op.status !== 'BLOCKED_BY_POLICY' && op.status !== 'FAILED') return false;
    const info = forbiddenInfo(op);
    if (!info) return false;
    if (info.reason === LOCATION_DISCLOSURE_REASON) return !needsLocationDisclosure(a);
    if (info.permission) return permissionsKnown(a) && hasAnyPermission(a, [info.permission]);
    return false;
  });
}
