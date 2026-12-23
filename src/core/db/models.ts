import type { SyncStatus } from '../sync/types';
import type { Labels } from '../api/contracts';

/** PHASE7_CONTRACT §4: one contact person of a customer (customer_contacts). */
export type CustomerContact = { id: string | null; name: string; phone: string | null; email: string | null; designation: string | null; isPrimary: boolean };

/**
 * A customer (pulled `customers` dataset / pushed `customer` ops). The Phase 1–6 fields are the original columns; the
 * PHASE7_CONTRACT §4 fields are optional on the wire (older servers and rows pulled before the upgrade lack them) and
 * read through core/customers/record.ts `customerFromServer` — the only place that knows the wire names.
 * Master-list codes (type, category, class, priority, visit frequency) are tenant data; labels come from `masters`.
 */
export type Customer = {
  id: string; code: string | null; name: string; phone: string | null; category: string | null;
  address: string | null; lat: number | null; lng: number | null; version: number | null;
  type: string | null; customerClass: string | null; priority: string | null;
  /** Master code of `visit_frequency`; a value whose metadata says `custom` uses visitEveryDays. */
  visitFrequency: string | null; visitEveryDays: number | null;
  taxId: string | null; email: string | null;
  /** Flat address (§11.5): `address` is line 1. `pincode` = wire `pinCode` (alias `pincode`). */
  addressLine2: string | null; city: string | null; district: string | null; state: string | null; pincode: string | null;
  territoryNodeId: string | null; territoryName: string | null; assignedUserId: string | null;
  /** Customer status master code (ACTIVE / INACTIVE by seed); null = active (older server). */
  status: string | null;
  /**
   * §11.8.4 `CustomerRow.active`: the server's own "the status counts as active" (customer_status metadata.active), when
   * a record carries it; null = not sent (the offline master list decides, isActiveCustomer).
   */
  active?: boolean | null;
  /** `customer_verification` workflow state code; null = no verification (policy off / older server). */
  verificationStatus: string | null;
  /** Workflow state labels when the server sends them (display only). */
  verificationLabels: Labels | null;
  /** Workflow category of the verification state (OPEN | IN_PROGRESS | DONE | CANCELLED) — decides the badge tone. */
  verificationCategory: string | null;
  locationAccuracyM: number | null; locationCapturedAt: string | null;
  parentCustomerId: string | null;
  contacts: CustomerContact[];
  customData: Record<string, unknown>;
};
export type Visit = {
  id: string; customerId: string; plannedDate: string; sequence: number | null; status: string;
  outcome: string | null; notes: string | null; missedReason: string | null; checkInAt: string | null;
  checkInLat: number | null; checkInLng: number | null; completedAt: string | null; version: number | null;
  /** §11.8.7 VisitRecord: position at the transition out of IN_PROGRESS (server time); absent = none known. */
  checkOutAt?: string | null; checkOutLat?: number | null; checkOutLng?: number | null;
  /** Whose visit (the pull's `record.userId`; a manager also pulls the team's). Null = created on this phone / unknown = mine. */
  userId?: string | null;
};
export type Attendance = {
  id: string; date: string; checkInAt: string | null; checkInLat: number | null; checkInLng: number | null;
  checkOutAt: string | null; checkOutLat: number | null; checkOutLng: number | null; version: number | null;
  /** Whose day (review 2 #1: a manager's phone holds the team's days too); null = created on this phone (mine). */
  userId?: string | null;
};
/**
 * A tenant master value (pulled `masters` dataset). Phase 6 fields are optional: rows pulled before the upgrade and
 * older servers lack them (active defaults to true).
 */
export type MasterValue = {
  listKey: string; code: string; labels: Labels; sort: number;
  id?: string | null; active?: boolean; parentId?: string | null; parentCode?: string | null; color?: string | null;
  metadata?: Record<string, unknown> | null;
};
export type WithSync<T> = T & { syncStatus: SyncStatus };
