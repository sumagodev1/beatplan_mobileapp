/**
 * Module gating (PHASE3_CONTRACT §4). `/mobile/bootstrap.modules` lists the module keys the organization's
 * entitlements enable; the app hides screens, tabs, drawer items and Home tiles of the others.
 * The server stays authoritative (403 MODULE_NOT_ENABLED / push BLOCKED_BY_POLICY); this only keeps the UI honest.
 *
 * Which screen / sync entity / pull dataset belongs to which module is app structure (the same mapping the backend
 * uses in `moduleOfDataset`), not a business rule: the module SET itself always comes from the server.
 */
import type { PullDataset, SyncEntity } from './sync/types';

/** Module keys the mobile app knows about (feature catalogue keys, beatplan_back/prisma/seed-catalogue.ts). */
export type ModuleKey =
  | 'visits' | 'attendance' | 'customers' | 'approvals' | 'beat_planning' | 'targets'
  // PHASE9_CONTRACT §0: field execution modules (catalogue keys, beatplan_back prisma/seed-catalogue.ts).
  | 'tasks' | 'expenses' | 'gps_tracking' | 'notifications'
  // PHASE10 §11.1: custom entities (Records) and standalone forms.
  | 'dynamic_entities';

/** Enabled modules as received; `null`/`undefined` = not known yet (bootstrap cached by an older build). */
export type ModuleSet = readonly string[] | null | undefined;

/** Screens (route names) that need a module. Home, Sync, Profile, Language … need none and are always shown. */
export const SCREEN_MODULE: Record<string, ModuleKey> = {
  beat: 'visits',
  visit: 'visits',
  customers: 'customers',
  'customer-new': 'customers',
  customer: 'customers',
  attendance: 'attendance',
  approvals: 'approvals',
  approval: 'approvals',
  // PHASE8 §3/§7: plans, change requests and issues belong to beat_planning; my targets to targets.
  'plan-change': 'beat_planning',
  'day-plan': 'beat_planning',
  issues: 'beat_planning',
  issue: 'beat_planning',
  targets: 'targets',
  // PHASE9 §2 / §10.2: the in-app notification list (own inbox) belongs to the notifications module.
  notifications: 'notifications',
};

export const ENTITY_MODULE: Record<SyncEntity, ModuleKey> = {
  customer: 'customers', visit: 'visits', attendance: 'attendance',
  // PHASE9 §10.3: corrections and leave belong to attendance, tasks to tasks, claims to expenses.
  attendance_correction: 'attendance', leave_request: 'attendance', task: 'tasks', expense_claim: 'expenses',
  // PHASE10 §11.2.
  entity_record: 'dynamic_entities', form_submission: 'dynamic_entities',
};

/** Pull datasets → module (masters and terminology need none). Mirrors the backend's moduleOfDataset. */
export const DATASET_MODULE: Partial<Record<PullDataset, ModuleKey>> = {
  customers: 'customers', visits: 'visits', attendance: 'attendance', beats: 'beat_planning', plans: 'beat_planning',
  // PHASE9 §10.3.
  tasks: 'tasks', expenses: 'expenses', leave: 'attendance',
  // PHASE10 §11.2.
  entity_records: 'dynamic_entities',
};

/**
 * Unknown module set (older cached bootstrap without `modules`) → treated as enabled: the server still enforces,
 * and hiding everything on an upgrade would strand users offline. An EMPTY list means "nothing enabled"
 * (the contract sends [] while the subscription is not active).
 */
export function isModuleEnabled(modules: ModuleSet, key: string | null | undefined): boolean {
  if (!key) return true;
  if (!Array.isArray(modules)) return true;
  return modules.includes(key);
}

export function isScreenEnabled(modules: ModuleSet, screen: string): boolean {
  return isModuleEnabled(modules, SCREEN_MODULE[screen]);
}

/** Filters any list of items that may declare a `module`. */
export function filterByModules<T extends { module?: string | null }>(items: readonly T[], modules: ModuleSet): T[] {
  return items.filter((i) => isModuleEnabled(modules, i.module));
}

/** Modules that were enabled before and are not any more (bootstrap refresh). Unknown → nothing lost. */
export function lostModules(before: ModuleSet, after: ModuleSet): string[] {
  if (!Array.isArray(before) || !Array.isArray(after)) return [];
  return before.filter((m) => !after.includes(m));
}

/** Modules that were turned (back) on. Unknown before → nothing "gained" (nothing was hidden). */
export function gainedModules(before: ModuleSet, after: ModuleSet): string[] {
  if (!Array.isArray(before) || !Array.isArray(after)) return [];
  return after.filter((m) => !before.includes(m));
}

/**
 * Organization subscription active? Decision (a): bootstrap `tenant.subscriptionActive`; a missing flag (older
 * server / older cached bootstrap) counts as active.
 */
export function isSubscriptionActive(boot: { tenant?: { subscriptionActive?: boolean | null } | null } | null | undefined): boolean {
  return boot?.tenant?.subscriptionActive !== false;
}

/**
 * Home shows the "subscription not active" state when the server says so. `modules: []` alone counts only when the
 * flag is missing (older server): with `subscriptionActive: true` an empty set means the organization switched its
 * modules off itself (PHASE7 §11.9.2 module settings), which is explained as "off for your organization", never as a
 * subscription problem. Unknown modules → not shown.
 */
export function showsSubscriptionInactive(boot: { modules?: ModuleSet; tenant?: { subscriptionActive?: boolean | null } | null } | null | undefined): boolean {
  if (!boot) return false;
  if (!isSubscriptionActive(boot)) return true;
  return typeof boot.tenant?.subscriptionActive !== 'boolean' && Array.isArray(boot.modules) && boot.modules.length === 0;
}
