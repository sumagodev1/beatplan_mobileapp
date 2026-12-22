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
  visitPurpose: 'visit_purpose',
  leaveType: 'leave_type',
  // PHASE9 §11 masters read by the Phase 10 field screens.
  expenseType: 'expense_type',
  attendanceCorrectionReason: 'attendance_correction_reason',
  workType: 'work_type',
  taskCategory: 'task_category',
  targetType: 'target_type',
  issueType: 'issue_type',
  duplicateOverrideReason: 'duplicate_override_reason',
  department: 'department',
  designation: 'designation',
  grade: 'grade',
  employmentType: 'employment_type',
} as const;

export type MasterListKey = (typeof MASTER_LIST)[keyof typeof MASTER_LIST];

/**
 * Does this master value need a remark? PHASE8 §11.0: master `missed_reason` value metadata **`remarkRequired: true`**
 * (seed: OTHER) — the server refuses the queued transition without notes (VALIDATION_FAILED payload.notes
 * REMARK_REQUIRED). Anything else = no.
 */
export function remarkRequired(value: { metadata?: Record<string, unknown> | null } | null | undefined): boolean {
  return value?.metadata?.remarkRequired === true;
}
