/**
 * Every tenant master list the phone reads, by the backend seed list key (beatplan_back/prisma/seed-masters.ts,
 * MASTER_LISTS `key`). Screens and repositories use these constants, never a string literal, so a renamed list fails
 * one place: src/__tests__/masterListDrift.test.ts checks each value (and the mock's list keys) against the seed.
 * Review H4 (PHASE7 UI review): the priority list is `priority`, not `customer_priority`.
 */
export const MASTER_LIST = {
  customerCategory: 'customer_category',
  customerType: 'customer_type',
  customerClass: 'customer_class',
  priority: 'priority',
  customerStatus: 'customer_status',
  visitFrequency: 'visit_frequency',
  visitOutcome: 'visit_outcome',
  missedReason: 'missed_reason',
  duplicateOverrideReason: 'duplicate_override_reason',
  department: 'department',
  designation: 'designation',
  grade: 'grade',
  employmentType: 'employment_type',
} as const;

export type MasterListKey = (typeof MASTER_LIST)[keyof typeof MASTER_LIST];
