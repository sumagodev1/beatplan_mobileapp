/**
 * Authorization on the phone (PHASE4_CONTRACT §2, §6–8). Pure functions, unit-tested without React Native.
 *
 * The permission SET, channels, data scope, effective policy and navigation always come from the server (bootstrap,
 * stored offline). This file only knows which app capability needs which catalogue permission — app structure, like
 * SCREEN_MODULE in modules.ts — so buttons and screens stay honest. The server stays authoritative (403 FORBIDDEN /
 * push BLOCKED_BY_POLICY with error FORBIDDEN { permission } / { reason: 'LOCATION_DISCLOSURE' }).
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
 * PHASE4_CONTRACT §1). The any-of sets are PHASE4_CONTRACT §11 (binding): the server uses exactly these for sync pull /
 * push and the navigation seed. The Field Employee role is Mobile-only, so it holds only MOBILE keys
 * (`visit.record.create`, `customer.field.create`, `att.record.mark` …) and never the BOTH view keys — every view
 * capability therefore also accepts the matching field key.
 */
export const CAPABILITIES = {
  /** Today / visit list and visit detail. */
  'visits.view': ['visit.record.create', 'visit.record.view'],
  /** Outlets (customers) list. */
  'customers.view': ['customer.record.view', 'customer.field.create', 'visit.record.create'],
  /** Add outlet from the field. */
  'customers.create': ['customer.field.create', 'customer.record.create'],
  /** Beat plan view (plan calendar; the day's visits are `visits.view`). */
  'beat.view': ['bpl.plan.view', 'visit.record.create'],
  /** Check in / outcome / complete a visit. */
  'visit.execute': ['visit.record.create'],
  'attendance.view': ['att.record.mark', 'att.record.view'],
  'attendance.mark': ['att.record.mark'],
} as const satisfies Record<string, readonly string[]>;
export type Capability = keyof typeof CAPABILITIES;

export function can(a: AuthzLike, cap: Capability): boolean {
  return hasAnyPermission(a, CAPABILITIES[cap]);
}

/** Screens (route names) that need a capability to be opened. Home, Sync, Profile, Language … need none. */
export const SCREEN_CAPABILITY: Record<string, Capability> = {
  beat: 'visits.view', // the Beat tab is "Today" (the day's visits): server tab `today`
  visit: 'visits.view',
  customers: 'customers.view',
  'customer-new': 'customers.create',
  attendance: 'attendance.view',
};

export function isScreenAllowed(a: AuthzLike, screen: string): boolean {
  const cap = SCREEN_CAPABILITY[screen];
  return cap ? can(a, cap) : true;
}

type SyncEntity = 'customer' | 'visit' | 'attendance';
type SyncOpKind = 'CREATE' | 'UPDATE' | 'DELETE' | 'ACTION';

/** Push permissions per entity + op (any of) — the server's SYNC_PUSH_PERMISSIONS (PHASE4_CONTRACT §11). */
export const SYNC_PUSH_PERMISSIONS: Record<SyncEntity, Record<SyncOpKind, readonly string[]>> = {
  customer: {
    CREATE: ['customer.field.create', 'customer.record.create'],
    UPDATE: ['customer.record.edit', 'customer.field.create'],
    DELETE: ['customer.record.edit', 'customer.field.create'],
    ACTION: ['customer.record.edit', 'customer.field.create'],
  },
  visit: {
    CREATE: ['visit.record.create', 'visit.unplanned.create'],
    UPDATE: ['visit.record.create'],
    DELETE: ['visit.record.create'],
    ACTION: ['visit.record.create'],
  },
  attendance: {
    CREATE: ['att.record.mark'],
    UPDATE: ['att.record.mark'],
    DELETE: ['att.record.mark'],
    ACTION: ['att.record.mark'],
  },
};

/** Pull datasets that need a permission (any of); masters and terminology need only portal.mobile.access. */
export const SYNC_PULL_PERMISSIONS: Partial<Record<string, readonly string[]>> = {
  customers: CAPABILITIES['customers.view'],
  visits: CAPABILITIES['visits.view'],
  attendance: CAPABILITIES['attendance.view'],
};

/** Permissions (any of) the server checks for a push of this op. */
export function pushPermissionsFor(op: Pick<OutboxOperation, 'entity' | 'op'>): readonly string[] {
  return SYNC_PUSH_PERMISSIONS[op.entity as SyncEntity]?.[op.op as SyncOpKind] ?? [];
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
 * Ops refused for authorization (push BLOCKED_BY_POLICY / FORBIDDEN { permission } or { reason: LOCATION_DISCLOSURE },
 * not recorded by the server) that may be sent again (same operationId; the server is idempotent) because the
 * bootstrap now allows them: the disclosure was accepted, or the missing permission was granted.
 * A FORBIDDEN without a known permission is left for the user's manual Retry.
 */
export function releasableForbiddenOps<
  T extends Pick<OutboxOperation, 'operationId' | 'entity' | 'op' | 'status' | 'lastErrorCode' | 'lastErrorDetails'>,
>(
  ops: readonly T[],
  a: AuthzLike,
): T[] {
  return ops.filter((op) => {
    if (op.status !== 'BLOCKED_BY_POLICY' && op.status !== 'FAILED') return false;
    const info = forbiddenInfo(op);
    if (!info) return false;
    if (info.reason === LOCATION_DISCLOSURE_REASON) return !needsLocationDisclosure(a);
    // details.permission is the first key of the server's any-of set: holding ANY key of that set is enough.
    if (info.permission) return permissionsKnown(a) && hasAnyPermission(a, [info.permission, ...pushPermissionsFor(op)]);
    return false;
  });
}
