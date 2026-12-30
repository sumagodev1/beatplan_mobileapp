/**
 * PHASE9 §11.6 — the visit sync payloads exactly as the server reads them (beatplan_back src/contracts/records.ts
 * `VisitCreatePayload` / `VisitActionPayload`; the drift test compares the field names). The phone keeps phone-only
 * fields (e.g. its own `checkInAt` / `completedAt` times) in the local row; only these keys go on the wire.
 *
 * Completion may carry everything at once (§6.2, atomic offline): several outcomes, the visit form (key + version +
 * values, validated by the server against that version), evidence file ids (uploaded later, §1), a follow-up, custom
 * data. All optional: older flows keep working.
 */
export type VisitOutcomeWire = { code: string; value?: number | null; note?: string | null };
export type VisitFormWire = { formKey: string; formVersion: number; values: Record<string, unknown> };
export type VisitFollowUpWire = { kind: 'VISIT' | 'TASK'; date: string; note?: string | null; purposeCode?: string | null; taskCategoryCode?: string | null };

export type VisitCreateWire = {
  customerId: string;
  plannedDate: string;
  status?: string;
  sequence?: number;
  notes?: string | null;
  purposeCode?: string | null;
  customData?: Record<string, unknown>;
};

export type VisitActionWire = {
  status?: string;
  outcome?: string | null;
  notes?: string | null;
  missedReason?: string | null;
  checkInLat?: number | null;
  checkInLng?: number | null;
  lat?: number | null;
  lng?: number | null;
  comment?: string | null;
  accuracyM?: number | null;
  isMock?: boolean | null;
  outcomes?: VisitOutcomeWire[];
  form?: VisitFormWire;
  photoFileIds?: string[];
  signatureFileId?: string | null;
  documentFileIds?: string[];
  followUp?: VisitFollowUpWire;
  customData?: Record<string, unknown>;
  /** §11.8 (simulator H8): why a check-in under a radius rule has no position. */
  noFixReason?: 'PERMISSION_DENIED' | 'UNAVAILABLE' | 'SKIPPED' | null;
};

/** Extras a completion may carry (Phase 10 screens fill them; Phase 9 wires them through). */
export type VisitCompletionExtras = Pick<VisitActionWire, 'outcomes' | 'form' | 'photoFileIds' | 'signatureFileId' | 'documentFileIds' | 'followUp' | 'customData'>;

/** Every key, typed (Required<> makes tsc list a new field here too) — the drift test compares these with the server. */
const CREATE_KEYS: Record<keyof VisitCreateWire, true> = {
  customerId: true, plannedDate: true, status: true, sequence: true, notes: true, purposeCode: true, customData: true,
};
const ACTION_KEYS: Record<keyof VisitActionWire, true> = {
  status: true, outcome: true, notes: true, missedReason: true, checkInLat: true, checkInLng: true, lat: true, lng: true, comment: true,
  accuracyM: true, isMock: true, outcomes: true, form: true, photoFileIds: true, signatureFileId: true, documentFileIds: true, followUp: true,
  customData: true, noFixReason: true,
};
export const VISIT_CREATE_WIRE_KEYS = Object.keys(CREATE_KEYS) as (keyof VisitCreateWire)[];
export const VISIT_ACTION_WIRE_KEYS = Object.keys(ACTION_KEYS) as (keyof VisitActionWire)[];

function pick<T>(src: Record<string, unknown>, keys: readonly string[]): T {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (src[k] !== undefined) out[k] = src[k];
  return out as T;
}
/** Only the server's fields (phone-only fields stay in the local row). */
export const visitActionWire = (src: Record<string, unknown>) => pick<VisitActionWire>(src, VISIT_ACTION_WIRE_KEYS);
export const visitCreateWire = (src: Record<string, unknown>) => pick<VisitCreateWire>(src, VISIT_CREATE_WIRE_KEYS);

/** Limits of §11.6 checked before queueing (the server checks again). */
export function completionExtrasIssues(x: VisitCompletionExtras): { path: string; code: string }[] {
  const out: { path: string; code: string }[] = [];
  if ((x.outcomes?.length ?? 0) > 20) out.push({ path: 'outcomes', code: 'TOO_MANY' });
  if ((x.photoFileIds?.length ?? 0) > 10) out.push({ path: 'photoFileIds', code: 'TOO_MANY' });
  if ((x.documentFileIds?.length ?? 0) > 5) out.push({ path: 'documentFileIds', code: 'TOO_MANY' });
  if (x.form && (!x.form.formKey || !(x.form.formVersion >= 1))) out.push({ path: 'form', code: 'INVALID' });
  if (x.followUp && !/^\d{4}-\d{2}-\d{2}$/.test(x.followUp.date)) out.push({ path: 'followUp.date', code: 'INVALID' });
  return out;
}

/**
 * §11.6 `VisitRecord` fields beyond the Phase 7 visit row: kept as sent in the visit's `data` column (repositories
 * `visits.extras`), read by the Phase 10 visit screens. Typed here so the drift test lists every one.
 */
export type VisitRecordExtras = {
  purposeCode?: string | null;
  source?: string | null;
  planItemId?: string | null;
  radiusResult?: string | null;
  checkInDistanceM?: number | null;
  checkInAccuracyM?: number | null;
  durationMin?: number | null;
  productive?: boolean | null;
  outcomes?: VisitOutcomeWire[];
  formSubmissionId?: string | null;
  photoFileIds?: string[];
  signatureFileId?: string | null;
  documentFileIds?: string[];
  participants?: { userId: string; name: string; role: 'PRIMARY' | 'JOINT' }[];
  flags?: string[];
  customData?: Record<string, unknown>;
  role?: 'OWNER' | 'JOINT' | null;
  noFixReason?: string | null;
  /** Backend 4fcf1a7 (§11.10.x): the customer's name, null when the customer no longer exists. */
  customerName?: string | null;
  /** P11-M103: the version of the visit workflow this visit runs in, and the category of its state there. */
  workflowVersion?: number;
  statusCategory?: 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';
  /** PHASE11 §4.2d: sent only when true, to whoever may not see this person's positions (checkInPlace.ts). */
  checkInDistanceOver?: true;
  checkInDistanceRounded?: true;
  positionsHidden?: true;
};
const RECORD_EXTRA_KEYS: Record<keyof VisitRecordExtras, true> = {
  purposeCode: true, source: true, planItemId: true, radiusResult: true, checkInDistanceM: true, checkInAccuracyM: true, durationMin: true,
  productive: true, outcomes: true, formSubmissionId: true, photoFileIds: true, signatureFileId: true, documentFileIds: true, participants: true,
  flags: true, customData: true, role: true, noFixReason: true, customerName: true, workflowVersion: true, statusCategory: true,
  checkInDistanceOver: true, checkInDistanceRounded: true, positionsHidden: true,
};
export const VISIT_RECORD_EXTRA_KEYS = Object.keys(RECORD_EXTRA_KEYS) as (keyof VisitRecordExtras)[];
/**
 * Sim run 2 H1: a visit I really joined. The server's `participants` (active ones) decide when present: `role` JOINT
 * was sent for every visit not the viewer's (a manager's team), so alone it never makes a visit mine. Without
 * participants (an older copy) the role is all there is.
 */
export function joinedByMe(extras: Pick<VisitRecordExtras, 'participants' | 'role'> | null | undefined, me: string | null): boolean {
  const parts = extras?.participants as { userId?: string; role?: string; leftAt?: string | null }[] | undefined;
  if (Array.isArray(parts)) return !!me && parts.some((p) => p.userId === me && p.role === 'JOINT' && !p.leftAt);
  return extras?.role === 'JOINT';
}
/** SQL twin of joinedByMe over a visits row `v` (bind the user id once). */
export const JOINED_BY_ME_SQL = `(CASE WHEN NOT json_valid(v.data) THEN 0
  WHEN json_type(v.data, '$.participants') = 'array' THEN EXISTS (SELECT 1 FROM json_each(v.data, '$.participants') p
    WHERE json_extract(p.value, '$.userId') = ? AND json_extract(p.value, '$.role') = 'JOINT' AND json_extract(p.value, '$.leftAt') IS NULL)
  ELSE COALESCE(json_extract(v.data, '$.role') = 'JOINT', 0) END)`;
