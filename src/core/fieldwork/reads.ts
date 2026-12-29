/**
 * PHASE10 N.11 — online reads of the field screens (PHASE9_CONTRACT §11 final shapes, docs/openapi.json):
 * `GET /mobile/leave` (MobileLeave), `GET /mobile/leave/preview` (LeavePreview), `GET /mobile/expenses/policy`
 * (MyExpensePolicy), `GET /mobile/expenses/distance` (ExpenseDistance), `GET /mobile/attendance/day-summary`
 * (DaySummary), `GET /mobile/attendance/history` (AttendanceRecord[]), `GET /mobile/attendance/corrections`
 * (AttendanceCorrectionRow[]), `GET /files/purposes` (FilePurposeView[]).
 *
 * Tolerant zod readers: extra fields are ignored, a broken row is dropped (never the whole list), labels / codes are
 * tenant data shown as sent. The screens keep the last good copy (cached reads) so they work offline.
 */
import { z } from 'zod';

const labels = z.record(z.string(), z.string()).catch({});
const str = z.string().catch('');
const strOrNull = z.string().nullable().catch(null);
const num = z.number().catch(0);
const numOrNull = z.number().nullable().catch(null);
const bool = (d: boolean) => z.boolean().catch(d);

/** Rows that parse; the others are dropped (one bad row never hides the list). */
function rows<T>(schema: z.ZodType<T>, raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  for (const r of raw) {
    const p = schema.safeParse(r);
    if (p.success) out.push(p.data);
  }
  return out;
}

// ---- Leave ----------------------------------------------------------------------------------------------------
export const leaveBalanceRowSchema = z.object({
  typeCode: z.string().min(1),
  typeLabels: labels,
  year: num,
  /** 82ebd02: the month (1–12) the leave year begins in (optional) */
  yearStartMonth: z.number().int().min(1).max(12).optional().catch(undefined),
  opening: num,
  accrued: num,
  used: num,
  pending: num,
  adjusted: num,
  available: num,
});
export type LeaveBalanceRow = z.infer<typeof leaveBalanceRowSchema>;

export const leaveTypeSchema = z.object({
  code: z.string().min(1),
  labels,
  halfDayAllowed: bool(true),
  documentAfterDays: numOrNull,
  allowNegative: bool(false),
  paid: bool(true),
});
export type LeaveTypeView = z.infer<typeof leaveTypeSchema>;

export type MobileLeave = {
  year: number;
  balances: LeaveBalanceRow[];
  /** LeaveRequestRow as sent (the screen reads it with leaveRequestSchema; stored records come from the pull). */
  requests: Record<string, unknown>[];
  types: LeaveTypeView[];
  policy: { allowNegative: boolean; backdateDays: number; yearStartMonth: number };
};
export function parseMobileLeave(raw: unknown): MobileLeave | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const policy = z
    .object({ allowNegative: bool(false), backdateDays: z.number().catch(7), yearStartMonth: z.number().catch(1) })
    .catch({ allowNegative: false, backdateDays: 7, yearStartMonth: 1 })
    .parse(r.policy ?? {});
  return {
    year: typeof r.year === 'number' ? r.year : new Date().getFullYear(),
    balances: rows(leaveBalanceRowSchema, r.balances),
    requests: Array.isArray(r.requests) ? (r.requests.filter((x) => x && typeof x === 'object') as Record<string, unknown>[]) : [],
    types: rows(leaveTypeSchema, r.types),
    policy,
  };
}

/**
 * PHASE11 13.L1: one leave year of a request — `available = posted + accrual + carryForward`; `accrual` / `carryForward`
 * are days the server still expects to post (the year has not begun or is just beginning). `posted` may be below zero
 * (days held by other requests).
 */
export const leaveBalancePartSchema = z.object({ year: z.number(), requested: z.number(), posted: z.number(), accrual: z.number(), carryForward: z.number(), available: z.number() });
export type LeaveBalancePart = z.infer<typeof leaveBalancePartSchema>;
/** Absent on older servers / when every day is posted. A part that cannot be read drops the list (never half shown). */
const leaveParts = z.array(leaveBalancePartSchema).optional().catch(undefined);

export const leavePreviewSchema = z.object({
  days: num,
  dayList: z.array(z.object({ date: z.string(), amount: num })).catch([]),
  available: num,
  afterApproval: num,
  plannedVisits: num,
  documentRequired: bool(false),
  overlapping: strOrNull,
  /** 13.L1: `available` / `afterApproval` include days that are not posted yet. */
  expected: z.boolean().optional().catch(undefined),
  parts: leaveParts,
});
export type LeavePreview = z.infer<typeof leavePreviewSchema>;
export type LeavePreviewQuery = { typeCode: string; fromDate: string; toDate: string; fromHalf?: 'FIRST' | 'SECOND' | null; toHalf?: 'FIRST' | 'SECOND' | null };

// ---- Expenses -------------------------------------------------------------------------------------------------
export const expenseTypePolicySchema = z.object({
  typeCode: z.string().min(1),
  labels,
  distanceBased: bool(false),
  receiptRequired: bool(false),
  policyCode: strOrNull,
  period: strOrNull,
  capAmount: numOrNull,
  ratePerKm: numOrNull,
  receiptRequiredAbove: numOrNull,
  distanceTolerancePct: numOrNull,
});
export type ExpenseTypePolicy = z.infer<typeof expenseTypePolicySchema>;
export type MyExpensePolicy = { date: string; currency: string; submitWithinDays: number; types: ExpenseTypePolicy[] };
export function parseExpensePolicy(raw: unknown): MyExpensePolicy | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.date !== 'string') return null;
  return { date: r.date, currency: typeof r.currency === 'string' ? r.currency : 'INR', submitWithinDays: typeof r.submitWithinDays === 'number' ? r.submitWithinDays : 0, types: rows(expenseTypePolicySchema, r.types) };
}

export const expenseDistanceSchema = z.object({
  date: z.string(),
  distanceKm: numOrNull,
  source: z.enum(['SUMMARY', 'LIVE', 'NONE']).catch('NONE'),
  ratePerKm: numOrNull,
  suggestedAmount: numOrNull,
});
export type ExpenseDistance = z.infer<typeof expenseDistanceSchema>;

/** §11.8 ExpenseItem as kept on the claim record (what the editor reads back). */
export const expenseItemSchema = z.object({
  id: z.string().min(1),
  typeCode: str,
  date: str,
  amount: num,
  description: strOrNull,
  distanceKm: numOrNull,
  autoDistanceKm: numOrNull,
  receiptFileIds: z.array(z.string()).catch([]),
  customerId: strOrNull,
  visitId: strOrNull,
  violations: z.array(z.unknown()).catch([]),
  approvedAmount: numOrNull,
  comment: strOrNull,
});
export type ExpenseItemView = z.infer<typeof expenseItemSchema>;
export const expenseItemsOf = (record: Record<string, unknown> | null | undefined) => rows(expenseItemSchema, record?.items);

/** §11.8 `actions` of a claim (server-calculated; offline the bootstrap workflow decides). */
export const claimActionSchema = z.object({ action: z.string().min(1), to: str, labels, reasonRequired: bool(false) });
export const claimActionsOf = (record: Record<string, unknown> | null | undefined) => rows(claimActionSchema, record?.actions);

// ---- Attendance -----------------------------------------------------------------------------------------------
export const daySummarySchema = z.object({
  date: z.string(),
  checkInAt: strOrNull,
  /** Simulator round 4 L3: the day's check-out when the server sends it (else the phone uses the day's history row). */
  checkOutAt: z.string().nullable().optional().catch(null),
  workedMinutes: numOrNull,
  visits: z
    .object({
      planned: num, completed: num, missed: num, pending: num, unplanned: num, productive: num,
      // backend 3e8f562 (decision on sim run 2 "8 of 13"): completed split; null from an older server.
      plannedDone: z.number().nullable().optional().catch(null), unplannedDone: z.number().nullable().optional().catch(null),
    })
    .catch({ planned: 0, completed: 0, missed: 0, pending: 0, unplanned: 0, productive: 0, plannedDone: null, unplannedDone: null }),
  tasks: z.object({ due: num, done: num, overdue: num }).nullable().catch(null),
  distanceKm: numOrNull,
  openExceptions: num,
  draftExpenseAmount: numOrNull,
});
export type DaySummary = z.infer<typeof daySummarySchema>;

export const attendanceDaySchema = z.object({
  id: z.string().min(1),
  date: z.string().min(1),
  checkInAt: strOrNull,
  checkOutAt: strOrNull,
  statusCode: strOrNull,
  statusLabels: labels.nullable().catch(null),
  workTypeCode: strOrNull,
  lateMinutes: numOrNull,
  earlyExitMinutes: numOrNull,
  workedMinutes: numOrNull,
  flags: z.array(z.string()).catch([]),
  autoCheckedOut: bool(false),
  leaveTypeCode: strOrNull,
  version: num,
});
export type AttendanceDay = z.infer<typeof attendanceDaySchema>;
export const parseAttendanceHistory = (raw: unknown) => rows(attendanceDaySchema, raw).sort((a, b) => (a.date < b.date ? 1 : -1));

export const correctionRowSchema = z.object({
  id: z.string().min(1),
  date: z.string(),
  kind: str,
  requested: z.object({ checkInAt: strOrNull, checkOutAt: strOrNull, workTypeCode: strOrNull }).partial().catch({}),
  reasonCode: str,
  reasonLabels: labels.nullable().catch(null),
  remark: strOrNull,
  status: str,
  statusLabels: labels.nullable().catch(null),
  decidedByName: strOrNull,
  decidedAt: strOrNull,
  decisionComment: strOrNull,
  version: num,
  createdAt: strOrNull,
});
export type CorrectionRow = z.infer<typeof correctionRowSchema>;
export const parseCorrections = (raw: unknown) => rows(correctionRowSchema, raw);

// ---- Files ----------------------------------------------------------------------------------------------------
export const filePurposeSchema = z.object({ key: z.string().min(1), allowedMime: z.array(z.string()).catch([]), maxBytes: num, systemOnly: bool(false) });
export const parseFilePurposes = (raw: unknown) => rows(filePurposeSchema, raw).filter((p) => !p.systemOnly);
