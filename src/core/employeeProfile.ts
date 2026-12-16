/**
 * Employee profile shown for the one-time confirmation on the first mobile sign-in (PHASE7_CONTRACT §2, MB-05).
 * `/auth/me` carries `employeeProfile` from Phase 7 (optional: older servers / cached copies lack it). Department,
 * designation, grade and employment type are master codes (labels from the offline `masters` dataset).
 */
import { z } from 'zod';

const ref = z.object({ id: z.string(), name: z.string() }).nullish().transform((v) => v ?? null);
const code = z.string().nullish().transform((v) => v ?? null);

export const employeeProfileSchema = z.object({
  department: code,
  designation: code,
  grade: code,
  employmentType: code,
  joiningDate: code,
  team: ref,
  primaryTerritory: ref,
  managerName: code,
});
export type EmployeeProfile = z.infer<typeof employeeProfileSchema>;

export function parseEmployeeProfile(v: unknown): EmployeeProfile | null {
  if (!v || typeof v !== 'object') return null;
  const r = employeeProfileSchema.safeParse(v);
  return r.success ? r.data : null;
}

/** Master list of each coded profile field (seed list keys, PHASE7 §0). */
export const PROFILE_MASTER_LIST = {
  department: 'department',
  designation: 'designation',
  grade: 'grade',
  employmentType: 'employment_type',
} as const;

/** Fields the employee may flag as wrong in a correction request (name / e-mail are edited directly). */
export const CORRECTABLE_FIELDS = ['mobile', 'employeeCode', 'department', 'designation', 'grade', 'employmentType', 'joiningDate', 'team', 'primaryTerritory', 'managerName'] as const;
export type CorrectableField = (typeof CORRECTABLE_FIELDS)[number];

/** PATCH /mobile/profile/confirm body: confirm (name / e-mail) or confirm + ask the admin to correct fields. */
export type ProfileConfirmInput = { name?: string; email?: string; correction?: { fields: CorrectableField[]; note: string } };
