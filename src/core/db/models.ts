import type { SyncStatus } from '../sync/types';
import type { Labels } from '../api/contracts';

export type Customer = {
  id: string; code: string | null; name: string; phone: string | null; category: string | null;
  address: string | null; lat: number | null; lng: number | null; version: number | null;
};
export type Visit = {
  id: string; customerId: string; plannedDate: string; sequence: number | null; status: string;
  outcome: string | null; notes: string | null; missedReason: string | null; checkInAt: string | null;
  checkInLat: number | null; checkInLng: number | null; completedAt: string | null; version: number | null;
};
export type Attendance = {
  id: string; date: string; checkInAt: string | null; checkInLat: number | null; checkInLng: number | null;
  checkOutAt: string | null; checkOutLat: number | null; checkOutLng: number | null; version: number | null;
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
