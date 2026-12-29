/**
 * Simulator run H3a — what completing a visit needs, read from the bootstrap's effective policy (`visit.*`) and the
 * visit purpose's master metadata (which overrides the policy for that purpose, PHASE9 §6.2). The phone only WARNS
 * before submitting; the server decides (server wins). A value missing from the bootstrap is not invented here.
 */
import { distanceM } from '../customers/duplicates';
type Scalar = boolean | number | string;
export type VisitPolicySection = Record<string, Scalar> | null | undefined;

export type VisitRequirements = {
  /** Minimum visit length in minutes (check-in → completion); null = none known. */
  minDurationMin: number | null;
  /** Photos needed (0 = none). */
  photoMin: number;
  signatureRequired: boolean;
  /** BLOCK = the server refuses; FLAG = it completes with a flag (SHORT_DURATION / EVIDENCE_MISSING). */
  shortDurationAction: 'BLOCK' | 'FLAG';
  evidenceMissingAction: 'BLOCK' | 'FLAG';
  /**
   * P10-B1: the purpose's visit form (master metadata `formKey` / `formRequired`, or the completing transition's
   * `evidence.form`). Required = the server refuses EVIDENCE_REQUIRED { missing: ['form'] } without it.
   */
  form: { key: string; required: boolean } | null;
  /** The purpose needs at least one outcome (server: hard miss `outcome`). */
  outcomeRequired: boolean;
};

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const action = (v: unknown): 'BLOCK' | 'FLAG' => (v === 'FLAG' ? 'FLAG' : 'BLOCK');

/**
 * Most evidence files one visit action may name (server VisitActionPayload: photoFileIds / documentFileIds maxItems;
 * contractDrift checks them). A rule asking for more photos than this is capped here: the server refuses an action
 * with more, so the phone never asks for what cannot be sent.
 */
export const VISIT_ACTION_MAX_PHOTOS = 10;
export const VISIT_ACTION_MAX_DOCUMENTS = 5;

export function visitRequirementsOf(policy: VisitPolicySection, purposeMetadata?: Record<string, unknown> | null): VisitRequirements {
  const p = policy ?? {};
  const m = purposeMetadata ?? {};
  // Policy field name is `minDurationMin` (backend visit-rules); `minDurationMinutes` accepted too.
  const minDur = num(m.minDurationMin) ?? num(p.minDurationMin) ?? num(p.minDurationMinutes);
  const photoMin = num(m.photoMin) ?? (bool(p.photoRequired) ? 1 : 0);
  return {
    minDurationMin: minDur && minDur > 0 ? minDur : null,
    photoMin: Math.min(VISIT_ACTION_MAX_PHOTOS, Math.floor(photoMin)),
    signatureRequired: bool(m.signatureRequired) ?? bool(p.signatureRequired) ?? false,
    shortDurationAction: action(p.shortDurationAction),
    evidenceMissingAction: action(p.evidenceMissingAction),
    form: typeof m.formKey === 'string' && m.formKey.trim() ? { key: m.formKey.trim(), required: m.formRequired === true } : null,
    outcomeRequired: m.outcomeRequired === true,
  };
}

/**
 * The completing transition's own `evidence.form` (P9-B4): the server needs a submission then (hard miss `form`). The
 * purpose's form key wins when both are set (the server accepts only the purpose's key); either makes it required.
 */
export function withTransitionForm(req: VisitRequirements, transitionForm: string | null | undefined): VisitRequirements {
  const key = typeof transitionForm === 'string' && transitionForm.trim() ? transitionForm.trim() : null;
  if (!key) return req;
  return { ...req, form: req.form ? { ...req.form, required: true } : { key, required: true } };
}

/** Backend 115cb33 `BootstrapVisitRules` (bootstrap `visitRules`): policy values + per-purpose overrides. */
export type VisitPurposeRule = { code: string; photoMin: number | null; signatureRequired: boolean | null; minDurationMin: number | null; formRequired?: boolean; formKey?: string | null; outcomeRequired?: boolean };
export type BootstrapVisitRules = {
  minDurationMin: number;
  shortDurationAction: 'BLOCK' | 'FLAG';
  photoRequired: boolean;
  signatureRequired: boolean;
  evidenceMissingAction: 'BLOCK' | 'FLAG';
  purposes: VisitPurposeRule[];
};

/**
 * What Complete will ask for: the server's `visitRules` when the bootstrap has them (purpose rule by code; its null
 * fields fall back to the policy values), else the older reading (policy `visit.*` + purpose master metadata).
 */
export function visitRequirementsFor(
  rules: BootstrapVisitRules | null | undefined,
  purposeCode: string | null,
  fallback: { policy: VisitPolicySection; purposeMetadata?: Record<string, unknown> | null },
): VisitRequirements {
  if (!rules || typeof rules !== 'object') return visitRequirementsOf(fallback.policy, fallback.purposeMetadata);
  const pr = purposeCode && Array.isArray(rules.purposes) ? rules.purposes.find((x) => x?.code === purposeCode) : undefined;
  return visitRequirementsOf(
    { minDurationMin: rules.minDurationMin, photoRequired: rules.photoRequired, signatureRequired: rules.signatureRequired, shortDurationAction: rules.shortDurationAction, evidenceMissingAction: rules.evidenceMissingAction },
    pr ? { photoMin: pr.photoMin, signatureRequired: pr.signatureRequired, minDurationMin: pr.minDurationMin, formKey: pr.formKey ?? null, formRequired: pr.formRequired === true, outcomeRequired: pr.outcomeRequired === true } : null,
  );
}

export type CompletionWarning = { key: string; params?: Record<string, number>; blocking: boolean };

/** Warnings for the Complete form: too short so far, photo / signature the phone has not attached. */
export function completionWarnings(
  req: VisitRequirements,
  v: { checkInAt: string | null; now: number; photos: number; signature: boolean },
): CompletionWarning[] {
  const out: CompletionWarning[] = [];
  if (req.minDurationMin !== null && v.checkInAt) {
    const lasted = Math.max(0, Math.floor((v.now - Date.parse(v.checkInAt)) / 60_000));
    if (Number.isFinite(lasted) && lasted < req.minDurationMin) {
      out.push({ key: req.shortDurationAction === 'FLAG' ? 'visit.warn.shortFlag' : 'visit.warn.short', params: { minutes: lasted, required: req.minDurationMin }, blocking: req.shortDurationAction === 'BLOCK' });
    }
  }
  const blockEvidence = req.evidenceMissingAction === 'BLOCK';
  if (req.photoMin > v.photos) out.push({ key: blockEvidence ? 'visit.warn.photo' : 'visit.warn.photoFlag', params: { count: req.photoMin }, blocking: blockEvidence });
  if (req.signatureRequired && !v.signature) out.push({ key: blockEvidence ? 'visit.warn.signature' : 'visit.warn.signatureFlag', blocking: blockEvidence });
  return out;
}

/**
 * Simulator re-test (1): attendance first — a visit entering IN_PROGRESS needs an open attendance day when policy
 * `visit.requireAttendance` is true (the server refuses FORBIDDEN ATTENDANCE_REQUIRED otherwise; the server's default
 * is true, so only an explicit `false` lets the phone skip it). DAY_CHECKED_OUT = the day is already closed (phone text).
 */
export function attendanceGate(
  policy: VisitPolicySection,
  day: { checkInAt: string | null; checkOutAt: string | null } | null | undefined,
  fieldWork: { step: boolean; startedAt: string | null } = { step: false, startedAt: null },
): 'ATTENDANCE_REQUIRED' | 'DAY_CHECKED_OUT' | 'FIELD_WORK_NOT_STARTED' | null {
  if (policy?.requireAttendance === false) return null;
  if (!day?.checkInAt) return 'ATTENDANCE_REQUIRED';
  if (day.checkOutAt) return 'DAY_CHECKED_OUT';
  // Review M11 / PHASE10 §11.8: with the "Start field work" step on, the day must also have field work started.
  if (fieldWork.step && !fieldWork.startedAt) return 'FIELD_WORK_NOT_STARTED';
  return null;
}

/**
 * Simulator H8 — the radius check at visit check-in. It applies when the organization has a radius (policy
 * `visit.radiusM`, else bootstrap `policies.visitRadiusMeters`) and the customer has a position. Without a position from
 * the phone (permission refused, never asked, no fix) the check cannot be made, so the phone follows
 * `visit.outOfRadiusAction`: BLOCK = no check-in without a position; FLAG = check in after a visible warning, with
 * `noFixReason` in the payload so the server flags NO_FIX (PHASE10 §11.8, simulator H8). The server's default action is
 * FLAG (visit-rules.ts), so a missing value reads as FLAG.
 */
export type RadiusRule = { radiusM: number; action: 'BLOCK' | 'FLAG' };
export function radiusRuleOf(
  policy: VisitPolicySection,
  fallbackRadiusM: number | null | undefined,
  customer: { lat?: number | null; lng?: number | null } | null | undefined,
): RadiusRule | null {
  const radiusM = num(policy?.radiusM) ?? (typeof fallbackRadiusM === 'number' && Number.isFinite(fallbackRadiusM) ? fallbackRadiusM : null);
  if (radiusM === null || radiusM <= 0) return null;
  if (typeof customer?.lat !== 'number' || typeof customer?.lng !== 'number') return null;
  return { radiusM, action: policy?.outOfRadiusAction === 'BLOCK' ? 'BLOCK' : 'FLAG' };
}
/**
 * Sim run 2 M1: the server's radius verdict (visit-rules radiusResult): the distance to the customer, rounded to whole
 * metres, inside when ≤ the radius. The server does not widen it by the fix's accuracy, so neither does the phone.
 */
export function radiusVerdict(rule: RadiusRule, here: { lat: number; lng: number }, customer: { lat?: number | null; lng?: number | null } | null | undefined): { inside: boolean; distanceM: number } | null {
  if (typeof customer?.lat !== 'number' || typeof customer?.lng !== 'number') return null;
  const d = Math.round(distanceM(here, { lat: customer.lat, lng: customer.lng }));
  return { inside: d <= rule.radiusM, distanceM: d };
}
export type NoFixReason = 'PERMISSION_DENIED' | 'UNAVAILABLE' | 'SKIPPED';
