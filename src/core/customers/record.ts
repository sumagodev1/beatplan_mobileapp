/**
 * Customer wire mapping (PHASE7_CONTRACT §11.0 / §11.5) — the ONE place that knows the server's field names, so
 * contract changes land here only. Pure: no React Native imports (unit-tested).
 *
 * Every Phase 7 field is optional when read: rows pulled from an older server, or stored before the upgrade, read as
 * "unknown" (null / empty) and never break a screen.
 */
import type { Labels } from '../api/contracts';
import type { Customer, CustomerContact, MasterValue } from '../db/models';
import { MASTER_LIST } from '../masterLists';

type R = Record<string, unknown>;

// ── Wire shapes (src/__tests__/contractDrift.test.ts compares every field with docs/openapi.json) ──
/** CustomerContact as the server sends it. */
export type CustomerContactWire = { id: string; name: string; designation: string | null; phone: string | null; email: string | null; isPrimary: boolean };
/** Pull dataset `customers` record (CustomerRecord = CustomerRow fields + contacts, customData, verification labels / category). */
export type CustomerRecordWire = {
  id: string; code: string | null; name: string; phone: string | null; category: string | null; address: string | null;
  lat: number | null; lng: number | null; customData: Record<string, unknown>; version: number;
  type: string | null; customerClass: string | null; priority: string | null; visitFrequency: string | null; visitEveryDays: number | null;
  parentCustomerId: string | null; territoryNodeId: string | null; territoryName: string | null; assignedUserId: string | null;
  status: string; verificationStatus: string | null; verificationLabels: Record<string, string> | null; verificationCategory: string | null;
  taxId: string | null; email: string | null; addressLine2: string | null; city: string | null; district: string | null; state: string | null;
  pinCode: string | null; /** alias of pinCode */ pincode: string | null;
  locationAccuracyM: number | null; locationCapturedAt: string | null; contacts: CustomerContactWire[];
};
/** "Create / save anyway" after DUPLICATE_SUSPECTED (DuplicateOverride): reason = master `duplicate_override_reason`. */
export type DuplicateOverride = { reason: string; remark?: string | null; candidateIds?: string[] };

const str = (v: unknown): string | null => (v === undefined || v === null || v === '' ? null : String(v));
const num = (v: unknown): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const obj = (v: unknown): R | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as R) : null);

export function contactFromServer(v: unknown): CustomerContact | null {
  const r = obj(v);
  const name = str(r?.name);
  if (!r || !name) return null;
  return { id: str(r.id), name, phone: str(r.phone), email: str(r.email), designation: str(r.designation), isPrimary: r.isPrimary === true };
}

function labelsOf(v: unknown): Labels | null {
  const r = obj(v);
  if (!r) return null;
  const out: Labels = {};
  for (const k of ['en', 'hi', 'mr'] as const) if (typeof r[k] === 'string' && r[k]) out[k] = r[k] as string;
  return Object.keys(out).length ? out : null;
}

/** Server / pulled record (CustomerRecordWire) or a stored row → local Customer. Missing fields → null / []. */
export function customerFromServer(r: R): Customer {
  return {
    id: String(r.id),
    code: str(r.code),
    name: String(r.name ?? ''),
    phone: str(r.phone),
    category: str(r.category),
    address: str(r.address),
    lat: num(r.lat),
    lng: num(r.lng),
    version: num(r.version),
    type: str(r.type),
    customerClass: str(r.customerClass),
    priority: str(r.priority),
    visitFrequency: str(r.visitFrequency),
    visitEveryDays: num(r.visitEveryDays),
    taxId: str(r.taxId),
    email: str(r.email),
    addressLine2: str(r.addressLine2),
    city: str(r.city),
    district: str(r.district),
    state: str(r.state),
    pincode: str(r.pinCode ?? r.pincode),
    territoryNodeId: str(r.territoryNodeId),
    territoryName: str(r.territoryName),
    assignedUserId: str(r.assignedUserId),
    status: str(r.status),
    active: typeof r.active === 'boolean' ? r.active : null,
    verificationStatus: str(r.verificationStatus),
    verificationLabels: labelsOf(r.verificationLabels),
    verificationCategory: str(r.verificationCategory),
    locationAccuracyM: num(r.locationAccuracyM),
    locationCapturedAt: str(r.locationCapturedAt),
    parentCustomerId: str(r.parentCustomerId),
    contacts: Array.isArray(r.contacts) ? r.contacts.map(contactFromServer).filter((c): c is CustomerContact => !!c) : [],
    customData: obj(r.customData) ?? {},
  };
}

/** A customer with every Phase 7 field empty (new records, tests). */
export function emptyCustomer(id: string): Customer {
  return customerFromServer({ id, name: '' });
}

/**
 * Fields the phone may write (create / update payload, local names). Server-owned on mobile pushes (§11.5): code,
 * status, verification, version, assignee and territory (the caller / the caller's primary node).
 */
export const EDITABLE_FIELDS = [
  'name', 'phone', 'email', 'taxId', 'category', 'type', 'customerClass', 'priority', 'visitFrequency', 'visitEveryDays',
  'address', 'city', 'pincode', 'lat', 'lng', 'locationAccuracyM', 'locationCapturedAt', 'contacts', 'customData',
] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];
export type CustomerInput = Pick<Customer, EditableField>;

/** Local field → push payload (CustomerCreatePayload) name; the same name when absent. */
const WIRE_NAME: Partial<Record<EditableField, string>> = { pincode: 'pinCode' };
const wire = (k: EditableField) => WIRE_NAME[k] ?? k;

/** Push payload of a CREATE: every editable field (+ an optional duplicate override chosen by the user). */
export function createPayload(c: CustomerInput, duplicateOverride?: DuplicateOverride | null): R {
  const p: R = {};
  for (const k of EDITABLE_FIELDS) p[wire(k)] = k === 'contacts' ? c.contacts.map(contactPayload) : c[k];
  if (duplicateOverride) p.duplicateOverride = duplicateOverride;
  return p;
}

/** Push payload of an UPDATE: only what changed (the server merges; customData merges per key). */
export function updatePayload(before: CustomerInput, after: CustomerInput): R {
  const p: R = {};
  for (const k of EDITABLE_FIELDS) {
    if (k === 'customData') {
      const changed: R = {};
      const keys = new Set([...Object.keys(before.customData), ...Object.keys(after.customData)]);
      for (const key of keys) {
        if (JSON.stringify(before.customData[key] ?? null) !== JSON.stringify(after.customData[key] ?? null)) changed[key] = after.customData[key] ?? null;
      }
      if (Object.keys(changed).length) p.customData = changed;
      continue;
    }
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) p[wire(k)] = k === 'contacts' ? after.contacts.map(contactPayload) : after[k];
  }
  return p;
}

function contactPayload(c: CustomerContact): R {
  return { ...(c.id ? { id: c.id } : {}), name: c.name, phone: c.phone, email: c.email, designation: c.designation, isPrimary: c.isPrimary };
}

/** Master list whose values say whether a customer status counts as active (`metadata.active`, PHASE7 §11.5). */
export const CUSTOMER_STATUS_LIST = MASTER_LIST.customerStatus;

/**
 * Does a `customer_status` code count as active? PHASE7 §11.5: the offline master value's `metadata.active` decides
 * (tenant data — e.g. seed CLOSED is inactive too). No list on the phone yet, the code not in it, or no
 * `metadata.active` on it → the seeded code INACTIVE is the only inactive one (older servers). No status = active.
 */
export function isActiveStatus(code: string | null | undefined, statuses?: readonly Pick<MasterValue, 'code' | 'metadata'>[] | null): boolean {
  if (!code) return true;
  const active = statuses?.find((m) => m.code === code)?.metadata?.active;
  if (typeof active === 'boolean') return active;
  return code.toUpperCase() !== 'INACTIVE';
}

/**
 * Inactive customers stay for history but are not offered (lists, duplicate checks, beats). The server's `active`
 * (§11.8.4, computed from the same metadata) wins when the record carries it; else the offline master list decides.
 */
export function isActiveCustomer(c: { status?: string | null; active?: boolean | null }, statuses?: readonly Pick<MasterValue, 'code' | 'metadata'>[] | null): boolean {
  if (typeof c.active === 'boolean') return c.active;
  return isActiveStatus(c.status, statuses);
}

export type VerificationTone = 'pending' | 'verified' | 'rejected' | null;

/**
 * Verification badge. The state is a `customer_verification` workflow state (tenant data): its category decides the
 * tone when the server sends one (`verificationCategory`, workflow categories); otherwise the seeded codes are read
 * (VERIFIED / REJECTED), and any other state is "pending" (DECISIONS 2026-12-16 Phase 7 mobile).
 */
export function verificationTone(c: Pick<Customer, 'verificationStatus'> & { verificationCategory?: string | null }): VerificationTone {
  const code = c.verificationStatus;
  const cat = c.verificationCategory;
  // Review M4: a customer saved on the phone whose verification state the server has not named yet (no code known on
  // this phone): pending, shown as "waiting for the server" (see VerificationBadge).
  if (!code) return cat === 'OPEN' || cat === 'IN_PROGRESS' ? 'pending' : null;
  if (cat === 'DONE') return 'verified';
  if (cat === 'CANCELLED') return 'rejected';
  if (cat === 'OPEN' || cat === 'IN_PROGRESS') return 'pending';
  const u = code.toUpperCase();
  if (u === 'VERIFIED' || u === 'APPROVED' || u === 'ACTIVE') return 'verified';
  if (u === 'REJECTED') return 'rejected';
  return 'pending';
}

/** A customer_verification state as the phone has seen it on pulled customers (repos.customers.verificationStates). */
export type SeenVerificationState = { code: string; category: string | null; labels: Record<string, string> | null; count: number };

/**
 * Review M4 — the verification state a customer created on the phone starts in, until the server answers. Never a
 * hard-coded code: the bootstrap sends no customer_verification workflow, so it is derived from the published states
 * the phone has seen on pulled customers — the OPEN-category state most customers are in (else IN_PROGRESS). Nothing
 * seen → no code, category OPEN: the badge says "waiting for the server" (DECISIONS_LOG 2026-12-17).
 */
export function initialVerificationState(seen: readonly SeenVerificationState[]): {
  verificationStatus: string | null; verificationCategory: string; verificationLabels: Record<string, string> | null;
} {
  for (const cat of ['OPEN', 'IN_PROGRESS']) {
    const best = seen.filter((s) => s.category === cat).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))[0];
    if (best) return { verificationStatus: best.code, verificationCategory: cat, verificationLabels: best.labels };
  }
  return { verificationStatus: null, verificationCategory: 'OPEN', verificationLabels: null };
}

/** L2: exactly one main contact when there are contacts: the stored / chosen one, else the first. */
export function withOnePrimary<T extends { isPrimary: boolean }>(list: readonly T[]): T[] {
  const at = list.findIndex((c) => c.isPrimary);
  const primary = at >= 0 ? at : 0;
  return list.map((c, i) => (c.isPrimary === (i === primary) ? c : { ...c, isPrimary: i === primary }));
}

/**
 * Review L1 — customer form limits from the effective policy `customer` section, with the values this build used as
 * the fallback: `weakAccuracyM` (a GPS fix worse than this is shown as weak, never blocks saving; default 100 m) and
 * `maxContacts` (an integer 1..20 as the server requires, default 5).
 */
export const CONTACTS_CONTRACT_MAX = 20;
export const DEFAULT_CUSTOMER_FORM_RULES = { weakAccuracyM: 100, maxContacts: 5 } as const;
export function customerFormRules(customerPolicy: Record<string, unknown> | null | undefined): { weakAccuracyM: number; maxContacts: number } {
  const p = customerPolicy ?? {};
  const n = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : d);
  return {
    weakAccuracyM: n(p.weakAccuracyM, 1, 5000, DEFAULT_CUSTOMER_FORM_RULES.weakAccuracyM),
    // Same rule as the server (`maxContacts`, customers/duplicates.ts): an integer 1..20, anything else → default.
    maxContacts:
      typeof p.maxContacts === 'number' && Number.isInteger(p.maxContacts) && p.maxContacts >= 1 && p.maxContacts <= CONTACTS_CONTRACT_MAX
        ? p.maxContacts
        : DEFAULT_CUSTOMER_FORM_RULES.maxContacts,
  };
}

/**
 * §11.9.4 default visit frequency of a customer class: the class value's master `metadata.visitFrequency` (data,
 * editable in masters), only when it names a live `visit_frequency` value. Reads the cached masters, so it works offline.
 */
export function classDefaultFrequency(
  classValues: readonly Pick<MasterValue, 'code' | 'active' | 'metadata'>[],
  frequencyValues: readonly Pick<MasterValue, 'code' | 'active'>[],
  classCode: string | null | undefined,
): string | null {
  if (!classCode) return null;
  const cls = classValues.find((v) => v.code === classCode && v.active !== false);
  const freq = cls?.metadata?.visitFrequency;
  if (typeof freq !== 'string' || !freq) return null;
  return frequencyValues.some((v) => v.code === freq && v.active !== false) ? freq : null;
}

/**
 * Form rule (§11.9.4): picking a class prefills the visit frequency from the class default while the user has not
 * chosen a frequency themselves; a frequency the user picked is kept. A prefilled value that the new class has no
 * default for is cleared (it was never the user's choice).
 */
export function frequencyAfterClassChange(current: string, userChose: boolean, classDefault: string | null): string {
  if (userChose) return current;
  return classDefault ?? '';
}
