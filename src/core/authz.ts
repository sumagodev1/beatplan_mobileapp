/**
 * Authorization on the phone (PHASE4_CONTRACT §2, §6–8). Pure functions, unit-tested without React Native.
 *
 * The permission SET, channels, data scope, effective policy and navigation always come from the server (bootstrap,
 * stored offline). The any-of sets (gates) come from the generated platform seed; this file only knows which app
 * capability uses which gate — app structure, like SCREEN_MODULE in modules.ts — so buttons and screens stay honest. The server stays authoritative (403 FORBIDDEN /
 * push BLOCKED_BY_POLICY with error FORBIDDEN { permission } / { reason: 'LOCATION_DISCLOSURE' }).
 */
import type { Channel, EffectivePolicy } from './api/contracts';
import type { OutboxOperation } from './sync/types';
import { AUTHZ_SEED } from './api/authzSeed.generated';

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

/**
 * PHASE10 §11.1: a navigation key may hold `*` for exactly one key segment (`entity.*.view` ⇒ any
 * `entity.<key>.view`) — same rule as the server's `holdsKey()` (src/rbac/navigation.ts).
 */
export function holdsKey(held: readonly string[], key: string): boolean {
  if (!key.includes('*')) return held.includes(key);
  const want = key.split('.');
  return held.some((h) => {
    const got = h.split('.');
    return got.length === want.length && want.every((w, i) => w === '*' ? !!got[i] : w === got[i]);
  });
}

/** Any of `keys` granted. No keys = no permission needed. Unknown permission set = allowed (server enforces). */
export function hasAnyPermission(a: AuthzLike, keys: readonly string[] | null | undefined): boolean {
  if (!keys || keys.length === 0) return true;
  if (!permissionsKnown(a)) return true;
  return keys.some((k) => holdsKey(a!.permissions!, k));
}

/**
 * Platform authorization data generated from beatplan_back/docs/authz-seed.json (`npm run gen:api`). The any-of sets
 * are the server's `permission_gates` (PHASE4_CONTRACT §11): sync pull / push and the navigation seed use exactly
 * these, so the phone and the server can never disagree. Nothing here is a hand copy.
 */
export type GateKey = keyof typeof AUTHZ_SEED.gates;
export const PERMISSION_GATES: Readonly<Record<GateKey, readonly string[]>> = AUTHZ_SEED.gates;

/**
 * App capability → server gate (by key, review M7). Which screen / action uses which gate is app structure, like
 * SCREEN_MODULE in modules.ts; the permission keys behind a gate are platform data.
 */
export const CAPABILITY_GATE = {
  /** Today / visit list and visit detail. */
  'visits.view': 'mobile.visits',
  /** Outlets (customers) list. */
  'customers.view': 'mobile.customers',
  /** Add outlet from the field. */
  'customers.create': 'mobile.customer.create',
  /** Edit an outlet from the field (PHASE7 §8; push UPDATE gate). */
  'customers.edit': 'mobile.customer.edit',
  /** Check in / outcome / complete a visit. */
  'visit.execute': 'mobile.visit.edit',
  'attendance.view': 'mobile.attendance',
  'attendance.mark': 'mobile.attendance.mark',
} as const satisfies Record<string, GateKey>;
export type Capability = keyof typeof CAPABILITY_GATE;

/** Capability → permission keys (any of), resolved through the generated gates. */
export const CAPABILITIES = Object.fromEntries(
  Object.entries(CAPABILITY_GATE).map(([cap, gate]) => [cap, PERMISSION_GATES[gate]]),
) as Readonly<Record<Capability, readonly string[]>>;

/**
 * Gated checks fail closed (PHASE4_CONTRACT fix round 2): a gate whose any-of set is empty (or unknown) allows nobody,
 * the same as the server's sync push / pull and navigation. Unknown permission set (older server) → allowed.
 */
export function gateAllows(a: AuthzLike, keys: readonly string[]): boolean {
  if (!permissionsKnown(a)) return true;
  return keys.some((k) => holdsKey(a!.permissions!, k));
}

export function can(a: AuthzLike, cap: Capability): boolean {
  return gateAllows(a, CAPABILITIES[cap]);
}

/** Screens (route names) that need a capability to be opened. Home, Sync, Profile, Language … need none. */
export const SCREEN_CAPABILITY: Record<string, Capability> = {
  beat: 'visits.view', // the Beat tab is "Today" (the day's visits): server tab `today`
  visit: 'visits.view',
  customers: 'customers.view',
  'customer-new': 'customers.create',
  customer: 'customers.view',
  attendance: 'attendance.view',
};

export function isScreenAllowed(a: AuthzLike, screen: string): boolean {
  const cap = SCREEN_CAPABILITY[screen];
  return cap ? can(a, cap) : true;
}

type SyncEntity = 'customer' | 'visit' | 'attendance';
type SyncOpKind = 'CREATE' | 'UPDATE' | 'DELETE' | 'ACTION';
const SYNC_ENTITIES: readonly SyncEntity[] = ['customer', 'visit', 'attendance'];
const SYNC_OPS: readonly SyncOpKind[] = ['CREATE', 'UPDATE', 'DELETE', 'ACTION'];
const pushGates: Readonly<Record<string, GateKey>> = AUTHZ_SEED.syncPushGates;
const pullGates: Readonly<Record<string, GateKey>> = AUTHZ_SEED.syncPullGates;

/** Push permissions per entity + op (any of) — the server's SYNC_PUSH_GATES resolved through the gates. */
export const SYNC_PUSH_PERMISSIONS = Object.fromEntries(
  SYNC_ENTITIES.map((e) => [e, Object.fromEntries(SYNC_OPS.map((o) => [o, gateSet(pushGates[`${e}/${o}`])]))]),
) as Readonly<Record<SyncEntity, Readonly<Record<SyncOpKind, readonly string[]>>>>;

/** Pull datasets that need a permission (any of); masters and terminology need only the mobile access key. */
export const SYNC_PULL_PERMISSIONS: Readonly<Partial<Record<string, readonly string[]>>> = Object.fromEntries(
  Object.entries(pullGates).map(([ds, gate]) => [ds, gateSet(gate)]),
);

function gateSet(gate: GateKey | undefined): readonly string[] {
  // An op the server names no gate for: nothing the phone can check (the server decides).
  return gate ? PERMISSION_GATES[gate] : [];
}

/** Permissions (any of) the server checks for a push of this op. */
export function pushPermissionsFor(op: Pick<OutboxOperation, 'entity' | 'op'>): readonly string[] {
  const p9 = PHASE9_PUSH_GATE[op.entity];
  if (p9) return gateSet(pushGates[`${op.entity}/${op.op}`]).length ? gateSet(pushGates[`${op.entity}/${op.op}`]) : phase9GateSet(p9);
  return SYNC_PUSH_PERMISSIONS[op.entity as SyncEntity]?.[op.op as SyncOpKind] ?? [];
}

// PHASE9_CONTRACT §10.5 (review M11): the mobile gates come from the generated seed only — no hand-copied sets. A gate
// the seed does not have is an EMPTY set, i.e. denied once the permissions are known (never silently granted).
export const PHASE9_GATE_KEYS = [
  'mobile.attendance.correction', 'mobile.leave', 'mobile.tasks', 'mobile.task.execute', 'mobile.expenses', 'mobile.expense.submit', 'mobile.tracking',
  // PHASE10 §11.2.
  'mobile.records', 'mobile.forms',
] as const;
export type Phase9Gate = (typeof PHASE9_GATE_KEYS)[number];
/** Any-of permission set of a Phase 9 gate (seed; [] when missing → denied). */
export function phase9GateSet(gate: Phase9Gate): readonly string[] {
  return (PERMISSION_GATES as Readonly<Record<string, readonly string[] | undefined>>)[gate] ?? [];
}

/** §10.3: push entity → gate (every op kind), pull dataset → gate. */
export const PHASE9_PUSH_GATE: Readonly<Record<string, Phase9Gate>> = {
  attendance_correction: 'mobile.attendance.correction',
  leave_request: 'mobile.leave',
  task: 'mobile.task.execute',
  expense_claim: 'mobile.expense.submit',
  entity_record: 'mobile.records',
  form_submission: 'mobile.forms',
};
export const PHASE9_PULL_GATE: Readonly<Record<string, Phase9Gate>> = { tasks: 'mobile.tasks', expenses: 'mobile.expenses', leave: 'mobile.leave', entity_records: 'mobile.records' };

export const canRequestCorrection = (a: AuthzLike) => gateAllows(a, phase9GateSet('mobile.attendance.correction'));
export const canUseLeave = (a: AuthzLike) => gateAllows(a, phase9GateSet('mobile.leave'));
export const canViewTasks = (a: AuthzLike) => gateAllows(a, phase9GateSet('mobile.tasks'));
export const canExecuteTasks = (a: AuthzLike) => gateAllows(a, phase9GateSet('mobile.task.execute'));
export const canViewExpenses = (a: AuthzLike) => gateAllows(a, phase9GateSet('mobile.expenses'));
export const canSubmitExpenses = (a: AuthzLike) => gateAllows(a, phase9GateSet('mobile.expense.submit'));
export const canUseRecords = (a: AuthzLike) => gateAllows(a, phase9GateSet('mobile.records'));
export const canFillForms = (a: AuthzLike) => gateAllows(a, phase9GateSet('mobile.forms'));
export const canBeTracked = (a: AuthzLike) => gateAllows(a, phase9GateSet('mobile.tracking'));

/**
 * Approvals (PHASE6_CONTRACT §6/§8). The inbox needs `approval.inbox.view`, a decision `approval.request.act`
 * (catalogue keys named by the contract). A seeded gate (`mobile.approvals` / `mobile.approvals.act`) wins when the
 * platform seed defines one, so the phone and the server never disagree.
 */
const seedGate = (key: string): readonly string[] | undefined => (PERMISSION_GATES as Readonly<Record<string, readonly string[]>>)[key];
export const APPROVAL_INBOX_PERMISSIONS: readonly string[] = seedGate('mobile.approvals') ?? ['approval.inbox.view'];
export const APPROVAL_ACT_PERMISSIONS: readonly string[] = seedGate('mobile.approvals.act') ?? ['approval.request.act'];
export function canViewApprovals(a: AuthzLike): boolean {
  return gateAllows(a, APPROVAL_INBOX_PERMISSIONS);
}
export function canActOnApprovals(a: AuthzLike): boolean {
  return gateAllows(a, APPROVAL_ACT_PERMISSIONS);
}

/**
 * Phase 8 (PHASE8_CONTRACT §11.0): field users do not hold the BOTH manager keys; the mobile routes use the platform's
 * permission gates (seed data, `docs/authz-seed.json`): `mobile.plans` (plans + pull dataset `plans`), `mobile.targets`,
 * `mobile.issues` (list, read, raise, reply) and `mobile.plan.change` (change requests). Typed gate keys: a gate the
 * seed drops fails tsc after `npm run gen:api`.
 */
export const PLAN_VIEW_PERMISSIONS: readonly string[] = PERMISSION_GATES['mobile.plans'];
export const PLAN_CHANGE_PERMISSIONS: readonly string[] = PERMISSION_GATES['mobile.plan.change'];
export const TARGET_VIEW_PERMISSIONS: readonly string[] = PERMISSION_GATES['mobile.targets'];
export const ISSUE_PERMISSIONS: readonly string[] = PERMISSION_GATES['mobile.issues'];
export const canViewPlans = (a: AuthzLike) => gateAllows(a, PLAN_VIEW_PERMISSIONS);
/** My own daily plan (PHASE10 §11.9.1): create, edit, send, take back. */
export const PLAN_OWN_PERMISSIONS: readonly string[] = PERMISSION_GATES['mobile.plan.own'];
export const canPlanOwnDay = (a: AuthzLike) => gateAllows(a, PLAN_OWN_PERMISSIONS);
export const canViewTargets = (a: AuthzLike) => gateAllows(a, TARGET_VIEW_PERMISSIONS);
/** Activity of a customer (PHASE10 §11.9.2): visits of colleagues are in it, so it needs the record permission itself. */
export const canViewCustomerActivity = (a: AuthzLike) => gateAllows(a, ['customer.record.view']);
/** Issues: one gate for list / read / raise / reply (the server checks every route against `mobile.issues`). */
export const canUseIssues = (a: AuthzLike) => gateAllows(a, ISSUE_PERMISSIONS);
/** Effective policy that lets field users propose plan changes (seed default true; PHASE8 §11.0). */
export const FIELD_CHANGE_POLICY = 'planning.fieldCanProposeChanges' as const;
/**
 * May the user propose a plan change (PHASE8 §3: "only if policy allows")? Needs the gate AND the effective policy
 * `planning.fieldCanProposeChanges` not false (not sent = the seed default true; the server enforces the policy:
 * 403 FORBIDDEN { reason: POLICY_FIELD_CHANGES_OFF }).
 */
export function canRequestPlanChange(a: AuthzLike & PolicyHolder): boolean {
  return gateAllows(a, PLAN_CHANGE_PERMISSIONS) && policyValue(a, FIELD_CHANGE_POLICY) !== false;
}

/**
 * §11.10 (B1): sending my own weekly plan for approval from the phone (`POST /mobile/plans/:id/transitions`). The server
 * checks the plan workflow transition's permission — `plan.record.submit` by default, not in the default field role
 * (organizations grant it). No navigation gate exists for it: the permission itself decides whether the button shows.
 */
export const PLAN_SUBMIT_PERMISSION = 'plan.record.submit' as const;
export function canSubmitOwnPlan(a: AuthzLike): boolean {
  return gateAllows(a, PLAN_VIEW_PERMISSIONS) && gateAllows(a, [PLAN_SUBMIT_PERMISSION]);
}

/** May the bootstrap read this pull dataset? (no gate → yes; empty gate → no; unknown permission set → yes) */
export function canPullDataset(a: AuthzLike, dataset: string): boolean {
  const p9 = PHASE9_PULL_GATE[dataset];
  const set = SYNC_PULL_PERMISSIONS[dataset] ?? (p9 ? phase9GateSet(p9) : undefined);
  return set ? gateAllows(a, set) : true; // masters / terminology have no gate (mobile access only)
}

/**
 * The permission every `/mobile/*` route needs (navigation surface MOBILE_TAB access key, platform data). A role can
 * keep the MOBILE channel without it (review M5): the app is then treated like CHANNEL_NOT_ALLOWED.
 */
export const MOBILE_ACCESS_PERMISSION: string =
  AUTHZ_SEED.surfaces.find((s) => s.key === 'MOBILE_TAB')?.accessPermissionKey ?? 'portal.mobile.access';

/** A 403 FORBIDDEN about the app itself (missing mobile access), not about one dataset or action. */
export function isMobileAccessForbidden(code: string | undefined, details: unknown): boolean {
  if (code !== 'FORBIDDEN' || !details || typeof details !== 'object') return false;
  return (details as { permission?: unknown }).permission === MOBILE_ACCESS_PERMISSION;
}

/** Location-disclosure text version of the platform seed (used only when the bootstrap does not name one). */
export const SEED_LOCATION_DISCLOSURE_VERSION: string | null = AUTHZ_SEED.locationDisclosure.currentVersion ?? null;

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

/**
 * May this user sign in on the web? Only then may a text send them there (review of 76ad882). Unknown channels (older
 * server) → yes, as before.
 */
export function webChannelAllowed(a: AuthzLike): boolean {
  if (!a || !Array.isArray(a.channels)) return true;
  return a.channels.includes('WEB');
}

/** Channel MOBILE and the mobile access permission (review M5). Unknown sets → yes (the server decides). */
export function mobileAccessAllowed(a: AuthzLike): boolean {
  return mobileChannelAllowed(a) && hasAnyPermission(a, [MOBILE_ACCESS_PERMISSION]);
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

/** `anyOf` (PHASE7 §11.7.4): a workflow transition's permissions — any one of them would have allowed the op. */
type ForbiddenInfo = { permission: string | null; reason: string | null; anyOf: string[] };

/** FORBIDDEN details of an op (permission / reason), or null when the op was not refused for authorization. */
export function forbiddenInfo(op: Pick<OutboxOperation, 'lastErrorCode' | 'lastErrorDetails'>): ForbiddenInfo | null {
  if (op.lastErrorCode !== 'FORBIDDEN') return null;
  const d = (op.lastErrorDetails ?? {}) as Record<string, unknown>;
  return {
    permission: typeof d.permission === 'string' ? d.permission : null,
    reason: typeof d.reason === 'string' ? d.reason : null,
    anyOf: Array.isArray(d.anyOf) ? d.anyOf.filter((k): k is string => typeof k === 'string') : [],
  };
}

/**
 * Ops refused for authorization (push BLOCKED_BY_POLICY / FORBIDDEN { permission } or { reason: LOCATION_DISCLOSURE },
 * not recorded by the server) that may be sent again (same operationId; the server is idempotent) because the
 * bootstrap now allows them: the disclosure was accepted, or the missing permission was granted.
 * A FORBIDDEN without a known permission is left for the user's manual Retry.
 */
export const FIELD_WORK_NOT_STARTED_REASON = 'FIELD_WORK_NOT_STARTED';
export function releasableForbiddenOps<
  T extends Pick<OutboxOperation, 'operationId' | 'entity' | 'op' | 'status' | 'lastErrorCode' | 'lastErrorDetails'>,
>(
  ops: readonly T[],
  a: AuthzLike,
  ctx: { fieldWorkConfirmedOn?: ReadonlySet<string> } = {},
): T[] {
  const started = ctx.fieldWorkConfirmedOn ?? new Set<string>();
  return ops.filter((op) => {
    if (op.status !== 'BLOCKED_BY_POLICY' && op.status !== 'FAILED') return false;
    const info = forbiddenInfo(op);
    if (!info) return false;
    if (info.reason === LOCATION_DISCLOSURE_REASON) return !needsLocationDisclosure(a);
    // Review M11: lifted once the day's "Start field work" is accepted (details.dayId; any confirmed day when absent).
    if (info.reason === FIELD_WORK_NOT_STARTED_REASON) {
      const dayId = typeof (op.lastErrorDetails as Record<string, unknown> | null)?.dayId === 'string' ? ((op.lastErrorDetails as Record<string, unknown>).dayId as string) : null;
      return dayId ? started.has(dayId) : started.size > 0;
    }
    // details.permission is the first key of the server's any-of set: holding ANY key of that set is enough.
    if (info.permission) return permissionsKnown(a) && hasAnyPermission(a, [info.permission, ...pushPermissionsFor(op)]);
    return false;
  });
}

/**
 * PHASE7 §11.7.4: an unplanned visit (sync push visit CREATE with `payload.status` = an entry state such as UNPLANNED)
 * needs `visit.unplanned.create` itself — the `mobile.visit.create` gate alone (record.create OR unplanned.create) is
 * not enough. Without it the phone hides the action (the server answers FORBIDDEN { permission }).
 */
export const VISIT_UNPLANNED_PERMISSION = 'visit.unplanned.create';
export function canCreateUnplannedVisit(a: AuthzLike): boolean {
  return gateAllows(a, PERMISSION_GATES['mobile.visit.create']) && gateAllows(a, [VISIT_UNPLANNED_PERMISSION]);
}
