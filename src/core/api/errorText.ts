import { ApiError, detailNumber, detailString, isAlreadySaved, isResultUnknown } from './types';
import type { PushErrorDetails } from '../sync/types';
import { isTooManyRunning } from './oneMoreTry';
import { approvalErrorReason } from '../approvals';
import { leaveYearLabel } from '../fieldwork/views';
import { isPasswordRule, type PasswordRule } from '../../validation/password';

export type ErrorText = { key: string; params?: Record<string, unknown> };

/** Codes that mean "you cannot use the app with this account/device" → full state screen, not an inline error. */
export const ACCOUNT_STATE_CODES = ['ACCOUNT_INACTIVE', 'TENANT_SUSPENDED', 'DEVICE_LIMIT_REACHED', 'CHANNEL_NOT_ALLOWED', 'DEVICE_REVOKED', 'DEVICE_NOT_ALLOWED'] as const;
export type AccountStateCode = (typeof ACCOUNT_STATE_CODES)[number];
export function isAccountStateError(e: unknown): e is ApiError & { code: AccountStateCode } {
  return e instanceof ApiError && (ACCOUNT_STATE_CODES as readonly string[]).includes(e.code);
}

/** Error → i18n key + params (pure, testable). Unknown codes fall back to errors.UNKNOWN in the hook. */
/** §11.12: the typed attendance-day fields of a refusal (SyncPushResult error.details), strings only. */
export function attendanceDayOf(e: { details?: unknown }): Pick<PushErrorDetails, 'date' | 'recordedDate' | 'recordedAt'> {
  const d = (e.details && typeof e.details === 'object' ? e.details : {}) as PushErrorDetails;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  return { date: str(d.date), recordedDate: str(d.recordedDate), recordedAt: str(d.recordedAt) };
}

/** details { periodStart, periodEnd } (calendar days), or null when the server did not name them (older server). */
function periodOf(e: ApiError): { from: string; to: string } | null {
  const [from, to] = [detailString(e, 'periodStart'), detailString(e, 'periodEnd')];
  const isDay = (v: string | null | undefined): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
  return isDay(from) && isDay(to) ? { from, to } : null;
}

/** Security audit 3 A2: the day events a check-out may not be earlier than, each with its own sentence. */
const BEFORE_LAST_EVENT_KINDS = ['BREAK_START', 'BREAK_END', 'FIELD_WORK_STARTED'] as const;

/**
 * Backend eebae7e: an overloaded server answers 503 INTERNAL_ERROR details.reason SERVER_BUSY with Retry-After —
 * nothing was saved; a temporary fault (never a wrong password / OTP).
 */
export function isServerBusy(e: unknown): boolean {
  return e instanceof ApiError && detailString(e, 'reason') === 'SERVER_BUSY';
}
/**
 * Sign-in: a fault of the connection or the server says nothing about what was typed — the password / OTP stays in its
 * field for the next try (a refusal of the credentials clears it as before).
 */
export function keepsTypedInput(e: unknown): boolean {
  return e instanceof ApiError && (isServerBusy(e) || e.code === 'NETWORK_ERROR' || e.code === 'TIMEOUT' || detailString(e, 'reason') === 'PENDING_WORK_UNKNOWN' || detailString(e, 'reason') === 'QUEUED_ANSWERS_UNKNOWN');
}

export function describeError(e: unknown): ErrorText {
  if (!(e instanceof ApiError)) return { key: 'errors.UNKNOWN' };
  if (isServerBusy(e)) return { key: 'errors.serverBusy' };
  // P11-K81: calm words, and the screen's own "Try again"
  if (isTooManyRunning(e)) return { key: detailString(e, 'scope') === 'PERSON' ? 'errors.figuresBusyMine' : 'errors.figuresBusy' };
  // third review of 12f7f38 (must 2): the phone could not read whether the previous person's work is all sent
  if (detailString(e, 'reason') === 'PENDING_WORK_UNKNOWN') return { key: 'errors.pendingWorkUnknown' };
  // review of e7b22d3 (5): an answer given before (profile, location notice) could not be read; nothing was changed
  if (detailString(e, 'reason') === 'QUEUED_ANSWERS_UNKNOWN') return { key: 'errors.queuedAnswersUnknown' };
  // backend b2e4d64 / 58f69c9: saved by the first attempt; or not known whether it was saved
  if (isAlreadySaved(e)) return { key: 'errors.alreadySaved' };
  if (isResultUnknown(e)) return { key: e.retryable ? 'errors.resultUnknown' : 'errors.resultUnknownCheck' };
  const retry = detailNumber(e, 'retryAfterSeconds');
  if ((e.code === 'RATE_LIMITED' || e.code === 'ACCOUNT_LOCKED') && retry !== null && retry > 0) {
    return retry >= 120
      ? { key: `errors.${e.code}_minutes`, params: { minutes: Math.ceil(retry / 60) } }
      : { key: `errors.${e.code}_seconds`, params: { seconds: Math.ceil(retry) } };
  }
  if (e.code === 'TENANT_SUSPENDED') {
    const status = detailString(e, 'status');
    if (status === 'EXPIRED' || status === 'ARCHIVED') return { key: `errors.TENANT_${status}` };
  }
  if (e.code === 'DEVICE_LIMIT_REACHED') {
    const max = detailNumber(e, 'maxDevices');
    if (max !== null) return { key: 'errors.DEVICE_LIMIT_REACHED_max', params: { count: max } };
  }
  // PHASE6_CONTRACT §11.6: approvals errors are CONFLICT / FORBIDDEN + details.reason (no approval-specific codes).
  const approval = approvalErrorReason(e);
  if (approval) {
    if (approval === 'NOT_APPROVER' && detailString(e, 'scope') === 'OUT_OF_SCOPE') return { key: 'errors.approval.NOT_APPROVER_OUT_OF_SCOPE' };
    return { key: `errors.approval.${approval}` };
  }
  // PHASE8 §11.1 / §11.5: planning refusals are CONFLICT / FORBIDDEN + details.reason, or VALIDATION_FAILED issue codes.
  const planning = planningErrorKey(e);
  if (planning) return planning;
  // PHASE9 §11.1–§11.4: field-work refusals carry details.reason (any code: BLOCKED_BY_POLICY results, 403, 409).
  const field = detailString(e, 'reason');
  if (field && (FIELD_REASONS as readonly string[]).includes(field)) {
    const distanceM = detailNumber(e, 'distanceM');
    const radiusM = detailNumber(e, 'radiusM');
    if (field === 'OUTSIDE_GEOFENCE' && distanceM !== null && radiusM !== null) return { key: 'errors.field.OUTSIDE_GEOFENCE_m', params: { distance: Math.round(distanceM), radius: Math.round(radiusM) } };
    if (field === 'NO_FIX' && radiusM !== null) return { key: 'errors.field.NO_FIX_m', params: { radius: Math.round(radiusM) } };
    const toName = detailString(e, 'toUserName');
    if (field === 'HANDED_OVER' && toName) return { key: 'errors.field.HANDED_OVER_name', params: { name: toName } };
    if (field === 'OPEN_DAY_EXISTS' && detailString(e, 'date')) return { key: 'errors.field.OPEN_DAY_EXISTS_date', params: { date: detailString(e, 'date') } };
    // §11.12 attendance: the recorded check-in falls on another day / the day is already closed → a correction is needed.
    const day = attendanceDayOf(e);
    if (field === 'DATE_MISMATCH' && day.recordedDate) return { key: 'errors.field.DATE_MISMATCH_date', params: { date: day.recordedDate } };
    if (field === 'DAY_CLOSED' && day.date) return { key: 'errors.field.DAY_CLOSED_date', params: { date: day.date } };
    if (field === 'OUT_OF_RADIUS' && distanceM !== null && radiusM !== null) return { key: 'errors.field.OUT_OF_RADIUS_m', params: { distance: Math.round(distanceM), radius: Math.round(radiusM) } };
    return { key: `errors.field.${field}` };
  }
  if (e.code === 'VALIDATION_FAILED') {
    // Security audit 3 A2 (backend 3c1c93c): a check-out earlier than an event the server already recorded for the day
    // (issue clientTime BEFORE_LAST_EVENT { lastEventAt, lastEventKind, checkOutAt }): both times and what the event was.
    const early = validationIssues(e).find((i) => i.code === 'BEFORE_LAST_EVENT');
    if (early) {
      const kind = typeof early.params?.lastEventKind === 'string' ? early.params.lastEventKind : '';
      const known = (BEFORE_LAST_EVENT_KINDS as readonly string[]).includes(kind);
      return { key: known ? `errors.field.BEFORE_LAST_EVENT_${kind}` : 'errors.field.BEFORE_LAST_EVENT', params: { eventAt: early.params?.lastEventAt, checkOutAt: early.params?.checkOutAt } };
    }
    const hit = validationIssues(e).find((i) => (FIELD_ISSUE_CODES as readonly string[]).includes(i.code));
    if (hit?.code === 'MIN_DURATION') {
      // Issue params { minutes, required }, or details { actualMinutes, minMinutes } (simulator run M1).
      // Backend 115cb33: params { minMinutes, actualMinutes } (minutes / required kept for older builds).
      const minutes = hit.params?.actualMinutes ?? hit.params?.minutes ?? detailNumber(e, 'actualMinutes');
      const required = hit.params?.minMinutes ?? hit.params?.required ?? detailNumber(e, 'minMinutes');
      if (typeof minutes === 'number' && typeof required === 'number') return { key: 'errors.field.MIN_DURATION_n', params: { minutes: Math.floor(minutes), required } };
    }
    if (hit) return { key: `errors.field.${hit.code}` };
    const named = validationIssues(e).map(namedFieldIssue).find((k) => k !== null);
    if (named) return { key: named };
    // §11.10 M3: an extra (custom) field the organization requires — the fields are marked on the form.
    if (validationIssues(e).some((i) => i.path.startsWith('customData.'))) return { key: 'errors.customDataInvalid' };
  }
  if (e.code === 'EXCEEDS_PARENT') {
    // a weekly plan over a month end is held against both months: the server names the one this is about
    const span = periodOf(e);
    if (span) return span.from.slice(0, 7) === span.to.slice(0, 7) ? { key: 'errors.EXCEEDS_PARENT_month', params: { month: span.from.slice(0, 7) } } : { key: 'errors.EXCEEDS_PARENT_period', params: span };
  }
  if (e.code === 'INSUFFICIENT_BALANCE') {
    // PHASE11 13.L1: a leave year that has not begun and gets nothing posted by itself — the admin adds its days.
    const year = detailNumber(e, 'year');
    if (detailString(e, 'reason') === 'YEAR_NOT_OPENED' && year !== null) return { key: 'errors.INSUFFICIENT_BALANCE_yearNotOpened', params: { year: leaveYearLabel(year, detailNumber(e, 'yearStartMonth')) } };
    const available = detailNumber(e, 'available');
    // never a minus: a balance below zero is said without its number
    if (available !== null && available >= 0) return { key: 'errors.INSUFFICIENT_BALANCE_available', params: { available } };
  }
  if (e.code === 'FORBIDDEN') {
    // PHASE4_CONTRACT §7: field action before the location disclosure / a permission the role does not have.
    if (detailString(e, 'reason') === 'LOCATION_DISCLOSURE') return { key: 'errors.FORBIDDEN_LOCATION_DISCLOSURE' };
    if (detailString(e, 'permission') || detailString(e, 'capability')) return { key: 'errors.FORBIDDEN_permission' };
  }
  // PHASE7 §11.8.4: 409 CONFLICT { reason: CONFIG_MISSING, list } — the organization's setup lacks a value (no literal fallback).
  if (e.code === 'CONFLICT' && detailString(e, 'reason') === 'CONFIG_MISSING') return { key: 'errors.CONFIG_MISSING' };
  // §11.8.3: a field refused because its module is off (VALIDATION_FAILED issue code MODULE_DISABLED).
  if (e.code === 'VALIDATION_FAILED' && validationIssues(e).some((i) => i.code === 'MODULE_DISABLED')) return { key: 'errors.MODULE_DISABLED' };
  if (e.code === 'EVIDENCE_REQUIRED') {
    // PHASE7 §11.7.4: details.missing names what the workflow transition needs (gps / comment).
    const missing = (e.details as { missing?: unknown } | undefined)?.missing;
    const list = Array.isArray(missing) ? missing : [];
    // First known kind in the server's order (gps / comment / photo / signature / form / outcome).
    const kind = list.find((k): k is (typeof EVIDENCE_KINDS)[number] => (EVIDENCE_KINDS as readonly unknown[]).includes(k));
    if (kind) return { key: `errors.EVIDENCE_REQUIRED_${kind}` };
  }
  return { key: `errors.${e.code}` };
}

/** PHASE9 §11.1–§11.4 details.reason values with their own text (technical codes; texts in en / hi / mr). */
export const FIELD_REASONS = [
  'OFFLINE_NOT_ALLOWED', 'MOCK_LOCATION', 'OUTSIDE_GEOFENCE', 'OPEN_DAY_EXISTS', 'LEAVE_STARTED', 'OVERLAPPING_LEAVE', 'CORRECTION_PENDING',
  'FILE_NOT_OWNED', 'FILE_EXISTS', 'HASH_MISMATCH',
  // §11.6 visits, §11.7 tasks, §11.8 expenses (SELF_APPROVAL_FORBIDDEN keeps its approvals text, errors.approval.*)
  'UNPLANNED_NOT_ALLOWED', 'ATTENDANCE_REQUIRED', 'OUT_OF_RADIUS', 'NOT_JOINABLE', 'NOT_ASSIGNEE', 'NOT_DRAFT',
  // §11.12 attendance check-in: the day of the recorded time ≠ payload.date / a past day the server already closed.
  'DATE_MISMATCH', 'DAY_CLOSED',
  // simulator re-test (1): phone check before a visit check-in — the day's attendance is already checked out.
  'DAY_CHECKED_OUT',
  // PHASE10 §11.8 / review M11: the day's "Start field work" is missing (lifted once it is accepted).
  'FIELD_WORK_NOT_STARTED',
  // PHASE10 §11.8 / simulator H8: radius rule BLOCK and the check-in had no position.
  'NO_FIX',
  // P10-S1: phone checks of check-in / check-out (never a silent no-op).
  'ALREADY_CHECKED_IN', 'ALREADY_CHECKED_OUT', 'NOT_CHECKED_IN',
  // Code review H1 #5: the day was marked present by a correction without times (a correction with times, not a check-in).
  'MARKED_BY_CORRECTION',
  // PHASE9 §3.3 breaks: phone checks, and the server's break refusals in words (src/core/fieldwork/breaks.ts).
  'BREAKS_OFF', 'ALREADY_ON_BREAK', 'NOT_ON_BREAK', 'BREAK_DAY_NOT_OPEN',
  // P11-C49: the visit was handed to someone else; the work was kept for the office
  'HANDED_OVER',
  // PHASE11 §4.2d: a photo whose position the server could not take out, for somebody who may not see positions
  'POSITION_NOT_REMOVABLE',
] as const;
/** §11.12: field reasons the user fixes only with an attendance correction (the op itself can never be sent). */
export const CORRECTION_REASONS = ['DATE_MISMATCH', 'DAY_CLOSED'] as const;
/** §11.6–§11.8 VALIDATION_FAILED issue codes of field work with their own text. */
export const FIELD_ISSUE_CODES = ['MIN_DURATION', 'OPTION', 'EMPTY'] as const;
/** EVIDENCE_REQUIRED details.missing entries with their own text (§11.6 visit completion, §11.7 task submit). */
export const EVIDENCE_KINDS = ['gps', 'comment', 'photo', 'signature', 'form', 'outcome'] as const;

/** Planning reasons the phone can meet (change requests, issues): CONFLICT / FORBIDDEN details.reason. */
export const PLANNING_REASONS = [
  'PLAN_EDITABLE', 'PLAN_CLOSED', 'SAME_DAY_CHANGE_BLOCKED', 'CHANGE_PENDING', 'PLAN_CHANGED', 'VERSION_CONFLICT', 'POLICY_FIELD_CHANGES_OFF', 'NO_MANAGER',
  // client-side (review L8): the plan copy on the phone has no version → refused before sending, sync started.
  'PLAN_VERSION_UNKNOWN',
  // §11.10: a move / change already waiting for approval.
  'APPROVAL_PENDING',
  // backend e1311b2: a weekly plan without any live item (visit or activity) is not sent (409; it stays a draft).
  'PLAN_EMPTY',
] as const;
/** VALIDATION_FAILED issue codes of a change request / missed visit with their own text. */
export const PLANNING_ISSUE_CODES = [
  'EMPTY_CHANGE', 'PAST_DAY', 'ITEM_EXECUTED', 'REMARK_REQUIRED', 'CAPACITY_EXCEEDED', 'DUPLICATE_VISIT',
  // §11.10: planning horizon (params { daysAhead, lastStartDate }) and level responsibility (params { responsibility }).
  'BEYOND_HORIZON', 'LEVEL_NOT_RESPONSIBLE',
] as const;

function planningErrorKey(e: ApiError): ErrorText | null {
  const reason = detailString(e, 'reason');
  if ((e.code === 'CONFLICT' || e.code === 'FORBIDDEN') && reason && (PLANNING_REASONS as readonly string[]).includes(reason)) return { key: `errors.planning.${reason}` };
  if (e.code === 'VALIDATION_FAILED') {
    const hit = validationIssues(e).find((i) => (PLANNING_ISSUE_CODES as readonly string[]).includes(i.code));
    if (hit) {
      const daysAhead = hit.params?.daysAhead;
      return hit.code === 'BEYOND_HORIZON' && typeof daysAhead === 'number'
        ? { key: 'errors.planning.BEYOND_HORIZON', params: { daysAhead } }
        : { key: `errors.planning.${hit.code}` };
    }
  }
  return null;
}

/** PASSWORD_POLICY_FAILED details.rules[] → known rule keys (unknown rule names are ignored). */
export function policyFailures(e: unknown): PasswordRule[] {
  if (!(e instanceof ApiError) || e.code !== 'PASSWORD_POLICY_FAILED') return [];
  const rules = (e.details as { rules?: unknown } | undefined)?.rules;
  return Array.isArray(rules) ? rules.filter(isPasswordRule) : [];
}

/** Issues whose text depends on the field (§11.9.8: what a refused task action names): a missing comment, a file that may not be attached. */
function namedFieldIssue(i: ValidationIssue): string | null {
  const field = i.path.split('.').at(-1);
  if (field === 'comment' && i.code === 'REQUIRED') return 'errors.EVIDENCE_REQUIRED_comment';
  if (/^(fileIds|evidenceFileIds)(\.|$)/.test(i.path.replace(/^payload\./, '')) && i.code === 'NOT_ALLOWED') return 'errors.field.FILE_NOT_ALLOWED';
  return null;
}

/**
 * Simulator round 3: the fields a VALIDATION_FAILED names, by their label (`label(key)` → null for unknown keys), in
 * the server's order, each once. The path's first segment after `payload.` / `data.` / `customData.` is the field key.
 */
export function refusedFieldLabels(e: unknown, label: (key: string) => string | null): string[] {
  const out: string[] = [];
  for (const i of validationIssues(e)) {
    const key = i.path.replace(/^payload\./, '').replace(/^(data|customData)\./, '').split('.')[0] ?? '';
    const l = key ? label(key) : null;
    if (l && !out.includes(l)) out.push(l);
  }
  return out;
}

/** One field-level problem of a 400 VALIDATION_FAILED (PHASE6_CONTRACT §11.8.5: details are always this list). */
export type ValidationIssue = { path: string; code: string; params?: Record<string, unknown> };

/**
 * VALIDATION_FAILED `details` → `[{ path, code, params? }]`. `details` is the list itself (HTTP errors) or an object with
 * `issues` (sync push results, simulator run M1; task operations since backend §11.9.8 — older servers sent the bare list,
 * and such refusals may still be stored on the phone). Entries without a string path / code are skipped; any other error (or
 * another details shape) gives []. Clients translate `code`, never the server's English text.
 */
export function validationIssues(e: unknown): ValidationIssue[] {
  if (!(e instanceof ApiError) || e.code !== 'VALIDATION_FAILED') return [];
  const d = e.details;
  const list = Array.isArray(d) ? d : d && typeof d === 'object' && Array.isArray((d as { issues?: unknown }).issues) ? ((d as { issues: unknown[] }).issues) : null;
  if (!list) return [];
  const out: ValidationIssue[] = [];
  for (const raw of list as unknown[]) {
    const i = raw as { path?: unknown; code?: unknown; params?: unknown } | null;
    if (!i || typeof i.path !== 'string' || typeof i.code !== 'string' || !i.code) continue;
    const params = i.params && typeof i.params === 'object' && !Array.isArray(i.params) ? (i.params as Record<string, unknown>) : undefined;
    out.push(params ? { path: i.path, code: i.code, params } : { path: i.path, code: i.code });
  }
  return out;
}
