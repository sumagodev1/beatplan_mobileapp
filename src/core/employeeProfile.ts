/**
 * Employee profile shown for the one-time confirmation on the first mobile sign-in (PHASE7_CONTRACT §2 / §11.2, MB-05).
 * `/auth/me` carries `employeeProfile` (MeEmployeeProfile) from Phase 7 (optional on the phone: older servers and
 * copies cached by older builds lack it). Department, designation, grade and employment type are master codes
 * (labels from the offline `masters` dataset).
 */
import { z } from 'zod';
import { MASTER_LIST } from './masterLists';

// ── Wire shapes (§11.2; src/__tests__/contractDrift.test.ts compares every field with docs/openapi.json) ──
/** ProfileCorrection: an employee's "something is wrong" request, OPEN until an admin resolves it. */
export type ProfileCorrection = {
  fields: string[]; note: string | null; requestedAt: string; status: 'OPEN' | 'RESOLVED';
  resolvedAt: string | null; resolvedBy: string | null; resolution: string | null;
  /** 13.B7a-2: the clientId of the confirmation that made it (null: none; absent on older servers). */
  clientId?: string | null;
};
/** `/auth/me` → employeeProfile (MeEmployeeProfile). */
export type MeEmployeeProfile = {
  departmentCode: string | null; designationCode: string | null; gradeCode: string | null; employmentTypeCode: string | null;
  /** YYYY-MM-DD */ joiningDate: string | null;
  team: { id: string; name: string } | null;
  territory: { nodeId: string; code: string; name: string } | null;
  manager: { id: string; name: string } | null;
  correctionRequest: ProfileCorrection | null;
  /** Server c976a0d (joint head): not shown on the phone yet (GAPS); optional for older servers. */
  offices?: { id: string; code: string; name: string }[];
  shift?: { id: string; code: string; name: string; labels: Record<string, string>; start: string; end: string } | null;
  status?: 'ACTIVE' | 'INACTIVE' | 'LOCKED' | 'SUSPENDED' | 'EXITED';
};
/** PATCH /mobile/profile/confirm body (ProfileConfirmRequest): confirm (name / e-mail), optionally + a correction request. */
export type ProfileConfirmInput = {
  name?: string;
  email?: string;
  correction?: { fields: CorrectableField[]; note?: string | null };
  /** 13.B7a-2: the moment on the phone's clock when the person confirmed (kept in the queue with the rest). */
  deviceConfirmedAt?: string;
  /** 13.B7a-2: one id per confirmation, the same on every repetition — the server never makes a second request of it. */
  clientId?: string;
  /** P11-C82: the person who confirmed; only to a server with FOR_USER_ID, never kept in the queue's copy. */
  forUserId?: string;
};
/** PATCH /mobile/profile/confirm response (ProfileConfirmResponse). */
export type ProfileConfirmResult = { profileConfirmedAt: string; correctionRequest: ProfileCorrection | null; /** 13.B7a-2 (absent on older servers) */ deviceConfirmedAt?: string | null };

const code = z.string().nullish().transform((v) => v ?? null);
const nullable = <T extends z.ZodTypeAny>(t: T) => t.nullish().transform((v) => v ?? null);

export const profileCorrectionSchema = z.object({
  fields: z.array(z.string()).catch([]),
  note: code,
  requestedAt: z.string(),
  status: z.enum(['OPEN', 'RESOLVED']),
  resolvedAt: code,
  resolvedBy: code,
  resolution: code,
  /** 13.B7a-2: the confirmation's clientId (null when it came without one). */
  clientId: code.optional().transform((v) => v ?? null),
});

export const employeeProfileSchema = z.object({
  departmentCode: code,
  designationCode: code,
  gradeCode: code,
  employmentTypeCode: code,
  joiningDate: code,
  team: nullable(z.object({ id: z.string(), name: z.string() })),
  territory: nullable(z.object({ nodeId: z.string(), code: z.string().nullish().transform((v) => v ?? null), name: z.string() })),
  manager: nullable(z.object({ id: z.string(), name: z.string() })),
  correctionRequest: nullable(profileCorrectionSchema),
});
export type EmployeeProfile = z.infer<typeof employeeProfileSchema>;

export function parseEmployeeProfile(v: unknown): EmployeeProfile | null {
  if (!v || typeof v !== 'object') return null;
  const r = employeeProfileSchema.safeParse(v);
  return r.success ? r.data : null;
}

/** Master list of each coded profile field (seed list keys, PHASE7 §11.1). */
export const PROFILE_MASTER_LIST = {
  departmentCode: MASTER_LIST.department,
  designationCode: MASTER_LIST.designation,
  gradeCode: MASTER_LIST.grade,
  employmentTypeCode: MASTER_LIST.employmentType,
} as const;

/**
 * Fields the employee may flag as wrong in a correction request (name / e-mail are edited directly). The values are
 * sent as `correction.fields` and shown to the admin, so they are the wire names of `/auth/me`.
 */
export const CORRECTABLE_FIELDS = [
  'mobile', 'employeeCode', 'departmentCode', 'designationCode', 'gradeCode', 'employmentTypeCode', 'joiningDate', 'team', 'territory', 'manager',
] as const;
export type CorrectableField = (typeof CORRECTABLE_FIELDS)[number];

/** The correction request as the phone knows it before the server answered (queued offline). */
export function localCorrection(input: ProfileConfirmInput, now: string): ProfileCorrection | null {
  if (!input.correction) return null;
  return { fields: [...input.correction.fields], note: input.correction.note ?? null, requestedAt: now, status: 'OPEN', resolvedAt: null, resolvedBy: null, resolution: null };
}
