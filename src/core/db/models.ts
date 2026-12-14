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
export type MasterValue = { listKey: string; code: string; labels: Labels; sort: number };
export type WithSync<T> = T & { syncStatus: SyncStatus };
