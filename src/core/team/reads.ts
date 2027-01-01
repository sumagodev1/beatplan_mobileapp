/**
 * PHASE10 §4 / §11.3 — manager mirrors on the phone: team live, member day, live positions + timeline, exceptions,
 * replanning events and team tasks. Wire shapes are the server's (`/mobile/*`, the web services' shapes); parsed
 * defensively (`.catch` defaults) so a newer server never crashes a screen. Blocks the caller may not see come as
 * `null` and are hidden (the server filters by permission, module and scope). Pure module: unit-tested.
 */
import { z } from 'zod';

const str = z.string().catch('');
const nStr = z.string().nullable().catch(null);
const nNum = z.number().nullable().catch(null);
const int = z.number().int().catch(0);
/** Decision on sim run 2 "8 of 13" (additive): done split by planned / unplanned; null from an older server. */
const splitDone = { plannedDone: z.number().int().nullable().optional().catch(null), unplannedDone: z.number().int().nullable().optional().catch(null) };
const strArr = z.array(z.string()).catch([]);
const labels = z.record(z.string(), z.string()).catch({});

export const ATTENDANCE_STATES = ['NOT_CHECKED_IN', 'CHECKED_IN', 'ON_BREAK', 'CHECKED_OUT'] as const;
export const TRACKING_STATUSES = ['LIVE', 'STALE', 'OFFLINE', 'GPS_OFF', 'NOT_TRACKING'] as const;
const attState = z.enum(ATTENDANCE_STATES).catch('NOT_CHECKED_IN');
const trackStatus = z.enum(TRACKING_STATUSES).catch('NOT_TRACKING');

// ---- Team live ------------------------------------------------------------------------------------------------
export const teamPersonSchema = z.object({
  userId: z.string(),
  name: str,
  employeeCode: nStr,
  levelName: nStr,
  managerUserId: nStr,
  depth: int,
  directReports: int,
  attendance: z.object({ state: attState, checkInAt: nStr, lateMinutes: nNum }).nullable().catch(null),
  tracking: z.object({ status: trackStatus, lastSeenAt: nStr, batteryPct: nNum }).nullable().catch(null),
  visits: z.object({ planned: int, done: int, ...splitDone, missed: int, inProgress: int }).nullable().catch(null),
  tasks: z.object({ overdue: int }).nullable().catch(null),
  exceptions: z.object({ open: int }).nullable().catch(null),
  flags: strArr,
});
export type TeamPerson = z.infer<typeof teamPersonSchema>;
export const teamLiveSchema = z.object({
  generatedAt: str,
  root: z.object({ id: str, name: str }).catch({ id: '', name: '' }),
  people: z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => { const r = teamPersonSchema.safeParse(x); return r.success ? [r.data] : []; })),
  total: int,
  page: z.number().int().catch(1),
  pageSize: z.number().int().catch(50),
  /** Review M16: not every page could be read (the screen says so). */
  truncated: z.boolean().optional().catch(undefined),
});
export type TeamLive = z.infer<typeof teamLiveSchema>;

/** §11.9.2 `GET /mobile/team/summary`: counts of the whole team below me; a block I may not see is null. */
export const teamSummarySchema = z.object({
  generatedAt: str,
  total: int,
  attendance: z.object({ checkedIn: int, onBreak: int, checkedOut: int, notCheckedIn: int, late: int }).nullable().catch(null),
  tracking: z.object({ live: int, stale: int, offline: int, gpsOff: int, notTracking: int }).nullable().catch(null),
  visits: z.object({ planned: int, done: int, ...splitDone, missed: int, inProgress: int }).nullable().catch(null),
  tasks: z.object({ overdue: int }).nullable().catch(null),
  exceptions: z.object({ open: int }).nullable().catch(null),
});
export type TeamSummary = z.infer<typeof teamSummarySchema>;

/** Status chips of the team list (§4 "Filters"). */
export const TEAM_FILTERS = ['ALL', 'NOT_CHECKED_IN', 'IN_FIELD', 'OFFLINE', 'EXCEPTIONS'] as const;
export type TeamFilter = (typeof TEAM_FILTERS)[number];
export function matchesTeamFilter(p: TeamPerson, f: TeamFilter): boolean {
  switch (f) {
    case 'ALL':
      return true;
    case 'NOT_CHECKED_IN':
      return p.flags.includes('NOT_CHECKED_IN') || p.attendance?.state === 'NOT_CHECKED_IN';
    case 'IN_FIELD':
      return p.attendance?.state === 'CHECKED_IN' || p.attendance?.state === 'ON_BREAK';
    case 'OFFLINE':
      return p.flags.includes('OFFLINE') || p.flags.includes('GPS_OFF') || p.tracking?.status === 'OFFLINE' || p.tracking?.status === 'GPS_OFF';
    case 'EXCEPTIONS':
      return p.flags.includes('EXCEPTIONS_OPEN') || (p.exceptions?.open ?? 0) > 0;
  }
}

// ---- Member day -----------------------------------------------------------------------------------------------
export const memberVisitSchema = z.object({
  visitId: z.string(), customerId: str, customerName: nStr, statusCode: str, plannedSequence: nNum,
  checkInAt: nStr, checkOutAt: nStr, flags: strArr, joinable: z.boolean().catch(false),
});
export type MemberVisit = z.infer<typeof memberVisitSchema>;
const list = <T extends z.ZodTypeAny>(item: T) =>
  z.array(z.unknown()).nullable().catch(null).transform((xs) => (xs == null ? null : xs.flatMap((x) => { const r = item.safeParse(x); return r.success ? [r.data as z.infer<T>] : []; })));
export const memberDaySchema = z.object({
  user: z.object({ id: z.string(), name: str, employeeCode: nStr }),
  date: str,
  attendance: z.object({ state: attState, statusCode: nStr, checkInAt: nStr, checkOutAt: nStr, flags: strArr, selfieFileId: nStr }).nullable().catch(null),
  visits: list(memberVisitSchema),
  tasks: list(z.object({ id: z.string(), title: str, statusCode: str, dueAt: str, overdue: z.boolean().catch(false) })),
  exceptions: list(z.object({ id: z.string(), kind: str, statusCode: str, date: str, customerName: nStr })),
});
export type MemberDay = z.infer<typeof memberDaySchema>;

// ---- Live positions + timeline ----------------------------------------------------------------------------------
export const livePositionSchema = z.object({
  userId: z.string(), userName: str, employeeCode: nStr, nodeName: nStr, lat: nNum, lng: nNum, accuracyM: nNum, recordedAt: nStr,
  status: trackStatus, notTrackingReason: nStr, attendanceState: attState, batteryPct: nNum, isMock: z.boolean().catch(false),
  currentVisit: z.object({ visitId: str, customerId: str, customerName: str }).nullable().catch(null),
  visits: z.object({ done: int, planned: int, ...splitDone }).catch({ done: 0, planned: 0 }),
  speedKmh: nNum,
});
export type LivePosition = z.infer<typeof livePositionSchema>;
export const livePositionsSchema = z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => { const r = livePositionSchema.safeParse(x); return r.success ? [r.data] : []; }));

export const timelineSchema = z.object({
  userId: str, userName: str, date: str,
  attendance: z.object({ checkInAt: nStr, checkOutAt: nStr, statusCode: nStr }).nullable().catch(null),
  points: z.array(z.object({ t: z.string(), lat: z.number(), lng: z.number(), acc: nNum, mock: z.boolean().catch(false) })).catch([]),
  stops: z.array(z.object({ from: z.string(), to: z.string(), lat: z.number(), lng: z.number(), durationMin: z.number().catch(0), visitId: nStr, customerName: nStr })).catch([]),
  visits: z.array(z.object({ visitId: z.string(), customerName: nStr, checkInAt: nStr, checkOutAt: nStr, lat: nNum, lng: nNum, distanceFromCustomerM: nNum, statusCode: nStr })).catch([]),
  geofenceEvents: z.array(z.object({ kind: z.enum(['ENTER', 'EXIT']).catch('ENTER'), at: z.string(), name: str })).catch([]),
  distanceKm: z.number().catch(0),
  rawCount: int,
  filteredCount: int,
  gaps: z.array(z.object({ from: z.string(), to: z.string(), reason: str })).catch([]),
});
export type Timeline = z.infer<typeof timelineSchema>;

/** One time-ordered list for the timeline screen (list mode without a map key): stops, visits, gaps, geofences. */
export type TimelineEntry =
  | { kind: 'stop'; at: string; to: string; durationMin: number; customerName: string | null }
  | { kind: 'visit'; at: string; to: string | null; customerName: string | null; distanceM: number | null; statusCode: string | null }
  | { kind: 'gap'; at: string; to: string; reason: string }
  | { kind: 'geofence'; at: string; event: 'ENTER' | 'EXIT'; name: string };
export function timelineEntries(t: Timeline): TimelineEntry[] {
  const out: TimelineEntry[] = [
    ...t.stops.filter((s) => !s.visitId).map((s) => ({ kind: 'stop' as const, at: s.from, to: s.to, durationMin: s.durationMin, customerName: s.customerName })),
    ...t.visits.filter((v) => v.checkInAt).map((v) => ({ kind: 'visit' as const, at: v.checkInAt!, to: v.checkOutAt, customerName: v.customerName, distanceM: v.distanceFromCustomerM, statusCode: v.statusCode })),
    ...t.gaps.map((g) => ({ kind: 'gap' as const, at: g.from, to: g.to, reason: g.reason })),
    ...t.geofenceEvents.map((g) => ({ kind: 'geofence' as const, at: g.at, event: g.kind, name: g.name })),
  ];
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

// ---- Exceptions + replanning ------------------------------------------------------------------------------------
export const EXCEPTION_KINDS = ['MISSED', 'PENDING', 'ABSENCE', 'PRESENT_NO_VISIT', 'PLANNED_MOVE'] as const;
export const EXCEPTION_STATUSES = ['OPEN', 'ACTIONED', 'CLOSED'] as const;
export const exceptionOptionSchema = z.object({
  action: z.string(), labels, reasonRequired: z.boolean().catch(false), dateRequired: z.boolean().catch(false), userRequired: z.boolean().catch(false),
});
export type ExceptionOption = z.infer<typeof exceptionOptionSchema>;
const exceptionRowShape = {
  availableActions: z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => { const r = exceptionOptionSchema.safeParse(x); return r.success ? [r.data] : []; })),
  id: z.string(), kind: str, status: str, userId: str, userName: nStr, customerId: nStr, customerName: nStr, visitId: nStr,
  date: str, reasonCode: nStr, remark: nStr, ownerName: nStr, escalationLevel: int, replanningEventId: nStr, carryForwardCount: int,
  approvalRequestId: nStr, lastAction: nStr, version: int,
};
export const exceptionRowSchema = z.object(exceptionRowShape);
export type ExceptionRow = z.infer<typeof exceptionRowSchema>;
export const exceptionListSchema = z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => { const r = exceptionRowSchema.safeParse(x); return r.success ? [r.data] : []; }));
export const exceptionDetailSchema = z.object({
  ...exceptionRowShape,
  actions: z.array(z.object({ id: str, action: str, newDate: nStr, newUserId: nStr, reason: nStr, remark: nStr, actorName: nStr, at: str })).catch([]),
  chain: z.array(z.object({ id: str, decision: str, customerName: nStr, originalUserName: nStr, originalDate: str, newUserName: nStr, newDate: str, reasonCode: nStr, at: str })).catch([]),
});
export type ExceptionDetail = z.infer<typeof exceptionDetailSchema>;

/** What an exception action needs before it is sent (§11.8 ExceptionActionOption). */
export function exceptionActionIssues(o: ExceptionOption, input: { date?: string | null; userId?: string | null; reason?: string | null }): string[] {
  const miss: string[] = [];
  if (o.dateRequired && !input.date) miss.push('date');
  if (o.userRequired && !input.userId) miss.push('userId');
  if (o.reasonRequired && !input.reason?.trim()) miss.push('reason');
  return miss;
}

const replanRowShape = {
  id: z.string(), userId: str, userName: nStr, fromDate: str, toDate: str, trigger: str, reason: nStr, remark: nStr,
  status: str, ownerName: nStr, affectedCount: int, openCount: int, version: int,
};
export const replanRowSchema = z.object(replanRowShape);
export type ReplanRow = z.infer<typeof replanRowSchema>;
export const replanListSchema = z.array(z.unknown()).catch([]).transform((xs) => xs.flatMap((x) => { const r = replanRowSchema.safeParse(x); return r.success ? [r.data] : []; }));
export const replanDetailSchema = z.object({
  ...replanRowShape,
  affected: exceptionListSchema,
  affectedTotal: int,
  affectedHasMore: z.boolean().catch(false),
  availability: z.array(z.object({ userId: str, userName: str, days: z.array(z.object({ date: str, planned: int, capacity: int, free: int, available: z.boolean().catch(false) })).catch([]) })).catch([]),
  suggestions: z.array(z.object({ exceptionId: str, customerId: nStr.optional().catch(null), customerName: nStr.optional().catch(null), userId: str, userName: str, date: str, basis: str, distanceKm: nNum, free: int })).catch([]),
});
export type ReplanDetail = z.infer<typeof replanDetailSchema>;

// ---- Team tasks -------------------------------------------------------------------------------------------------
const person = z.object({ id: str, name: nStr }).nullable().catch(null);
const taskRowShape = {
  id: z.string(), title: str, categoryCode: str, priorityCode: nStr, dueAt: str, overdue: z.boolean().catch(false),
  status: str, statusLabels: labels, statusCategory: nStr, assignee: person, assignedBy: person,
  customer: z.object({ id: str, name: str }).nullable().catch(null), attachmentCount: int, commentCount: int, version: int,
};
export const teamTaskRowSchema = z.object(taskRowShape);
export type TeamTaskRow = z.infer<typeof teamTaskRowSchema>;
/** A list (a single row from an older openapi description is read as a list of one). */
export const teamTaskListSchema = z.preprocess((x) => (Array.isArray(x) ? x : x && typeof x === 'object' ? [x] : []), z.array(z.unknown())).transform((xs) => xs.flatMap((x) => { const r = teamTaskRowSchema.safeParse(x); return r.success ? [r.data] : []; }));
export const teamTaskDetailSchema = z.object({
  ...taskRowShape,
  description: nStr,
  actions: z.array(z.object({ action: z.string(), to: str, labels, reasonRequired: z.boolean().catch(false) })).catch([]),
  /** P11-B179: a place somebody else filled in was left out */
  positionsHidden: z.literal(true).optional().catch(undefined),
  history: z.array(z.object({ id: str, kind: str, action: nStr, fromState: nStr, toState: nStr, comment: nStr, actorName: nStr, actorUserId: nStr.optional().catch(null), source: nStr.optional().catch(null), clientId: nStr.optional().catch(null), at: str })).catch([]),
});
export type TeamTaskDetail = z.infer<typeof teamTaskDetailSchema>;

/** Parse or null (never throws). */
export function parseOr<T>(schema: z.ZodType<T>, raw: unknown): T | null {
  const r = schema.safeParse(raw);
  return r.success ? r.data : null;
}
