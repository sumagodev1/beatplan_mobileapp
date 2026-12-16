/**
 * Customer wire mapping (PHASE7_CONTRACT §4) — the ONE place that knows the server's field names, so §11 changes land
 * here only. Pure: no React Native imports (unit-tested).
 *
 * Every Phase 7 field is optional on the wire: rows pulled from an older server, or stored before the upgrade, read as
 * "unknown" (null / empty) and never break a screen.
 */
import type { Labels } from '../api/contracts';
import type { Customer, CustomerContact } from '../db/models';

type R = Record<string, unknown>;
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

/** Server / pulled record (camelCase) → local Customer. Unknown or missing Phase 7 fields → null / []. */
export function customerFromServer(r: R): Customer {
  const addr = obj(r.addressParts);
  const territory = obj(r.territory);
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
    customerClass: str(r.customerClass ?? r.class),
    priority: str(r.priority),
    visitFrequency: str(r.visitFrequency),
    visitEveryDays: num(r.visitEveryDays),
    taxId: str(r.taxId),
    email: str(r.email),
    city: str(r.city ?? addr?.city),
    pincode: str(r.pincode ?? addr?.pincode),
    territoryNodeId: str(r.territoryNodeId ?? territory?.id),
    territoryName: str(r.territoryName ?? territory?.name),
    assignedUserId: str(r.assignedUserId),
    status: str(r.status),
    verificationStatus: str(r.verificationStatus),
    verificationLabels: labelsOf(r.verificationLabels),
    locationAccuracyM: num(r.locationAccuracyM ?? r.locationAccuracy),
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

/** Fields the phone may write (create / update payload). Server-owned fields (code, status, verification, version, assignment) are never sent. */
export const EDITABLE_FIELDS = [
  'name', 'phone', 'email', 'taxId', 'category', 'type', 'customerClass', 'priority', 'visitFrequency', 'visitEveryDays',
  'address', 'city', 'pincode', 'lat', 'lng', 'locationAccuracyM', 'locationCapturedAt', 'contacts', 'customData',
] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];
export type CustomerInput = Pick<Customer, EditableField>;

/** Push payload of a CREATE: every editable field (+ an optional duplicate override chosen by the user). */
export function createPayload(c: CustomerInput, duplicateOverride?: DuplicateOverride | null): R {
  const p: R = {};
  for (const k of EDITABLE_FIELDS) p[k] = k === 'contacts' ? c.contacts.map(contactPayload) : c[k];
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
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) p[k] = k === 'contacts' ? after.contacts.map(contactPayload) : after[k];
  }
  return p;
}

function contactPayload(c: CustomerContact): R {
  return { ...(c.id ? { id: c.id } : {}), name: c.name, phone: c.phone, email: c.email, designation: c.designation, isPrimary: c.isPrimary };
}

/** PHASE7 §4: the reason (master `duplicate_override_reason`) and the candidates the user saw. */
export type DuplicateOverride = { reason: string; candidateIds?: string[] };

/** Inactive customers stay for history but are not offered (lists, duplicate checks, beats). */
export function isActiveCustomer(c: Pick<Customer, 'status'>): boolean {
  return !c.status || c.status.toUpperCase() !== 'INACTIVE';
}

export type VerificationTone = 'pending' | 'verified' | 'rejected' | null;

/**
 * Verification badge. The state is a `customer_verification` workflow state (tenant data): its category decides the
 * tone when the server sends one (`verificationCategory`, workflow categories); otherwise the seeded codes are read
 * (VERIFIED / REJECTED), and any other state is "pending" (DECISIONS 2026-12-16 Phase 7 mobile).
 */
export function verificationTone(c: Pick<Customer, 'verificationStatus'> & { verificationCategory?: string | null }): VerificationTone {
  const code = c.verificationStatus;
  if (!code) return null;
  const cat = c.verificationCategory;
  if (cat === 'DONE') return 'verified';
  if (cat === 'CANCELLED') return 'rejected';
  if (cat === 'OPEN' || cat === 'IN_PROGRESS') return 'pending';
  const u = code.toUpperCase();
  if (u === 'VERIFIED' || u === 'APPROVED' || u === 'ACTIVE') return 'verified';
  if (u === 'REJECTED') return 'rejected';
  return 'pending';
}
