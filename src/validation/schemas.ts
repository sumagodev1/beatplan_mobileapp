import { stripDialCode } from '../config/phone';
import { z } from 'zod';
import type { PasswordPolicy } from '../core/api/contracts';
import { DEFAULT_PASSWORD_POLICY, failedRules } from './password';

/**
 * Client-side validation (the server validates again — never trust the client).
 * Messages are i18n KEYS, translated at render time so errors appear in en / hi / mr.
 */
const digitsOnly = (s: string) => s.replace(/[\s-]/g, '');
const INDIAN_MOBILE = /^[6-9]\d{9}$/;

export const orgCodeSchema = z.object({
  orgCode: z
    .string()
    .trim()
    .min(1, 'validation.required')
    .transform((s) => s.toUpperCase())
    .pipe(z.string().regex(/^[A-Z0-9-]{3,20}$/, 'validation.orgCode')),
});

export const mobileSchema = z.object({
  mobile: z
    .string()
    .min(1, 'validation.required')
    .transform(digitsOnly)
    .transform(stripDialCode)
    .pipe(z.string().regex(INDIAN_MOBILE, 'validation.mobile')),
});

export const otpSchema = z.object({
  otp: z.string().trim().regex(/^\d{6}$/, 'validation.otp'),
});

/** Password login: identifier = mobile, employee code or e-mail (PHASE2_CONTRACT §3). */
export const passwordLoginSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(1, 'validation.identifier')
    .max(120, 'validation.identifier')
    // A phone number typed with spaces/dashes/+91 is normalised; anything else is sent as typed.
    .transform((s) => {
      const d = digitsOnly(s);
      const m = stripDialCode(d);
      return INDIAN_MOBILE.test(m) ? m : s;
    }),
  // Never trimmed: spaces may be part of a password.
  password: z.string().min(1, 'validation.passwordRequired').max(128, 'validation.passwordRequired'),
});

/** Forgot password step 2: OTP + new password under the tenant policy (server re-validates). */
export function makeResetPasswordSchema(policy: PasswordPolicy = DEFAULT_PASSWORD_POLICY) {
  return z
    .object({
      otp: z.string().trim().regex(/^\d{6}$/, 'validation.otp'),
      newPassword: z
        .string()
        .min(1, 'validation.passwordRequired')
        .max(128, 'validation.passwordPolicy')
        .refine((pw) => failedRules(pw, policy).length === 0, 'validation.passwordPolicy'),
      confirmPassword: z.string(),
    })
    .refine((v) => v.newPassword === v.confirmPassword, { path: ['confirmPassword'], message: 'validation.passwordMismatch' });
}

/** MB-05 one-time profile confirmation. */
export const profileConfirmSchema = z.object({
  name: z.string().trim().min(2, 'validation.nameLength').max(100, 'validation.nameLength'),
  email: z
    .string()
    .trim()
    .max(254, 'validation.email')
    .refine((s) => s === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s), 'validation.email')
    .transform((s) => (s === '' ? null : s.toLowerCase())),
});

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, 'validation.maxLength')
    .transform((s) => (s === '' ? null : s))
    .nullable()
    .optional()
    .transform((v) => v ?? null);

export const customerSchema = z.object({
  name: z.string().trim().min(1, 'validation.required').min(2, 'validation.nameLength').max(100, 'validation.nameLength'),
  phone: z
    .string()
    .optional()
    .transform((s) => (s ? digitsOnly(s) : ''))
    .pipe(z.union([z.literal(''), z.string().regex(INDIAN_MOBILE, 'validation.phone')]))
    .transform((s) => (s === '' ? null : s)),
  category: z.string().min(1, 'validation.required'),
  address: optionalText(250),
  lat: z.number().min(-90).max(90).nullable().default(null),
  lng: z.number().min(-180).max(180).nullable().default(null),
  // PHASE7 §4 (all optional; the server validates again)
  email: z
    .string()
    .optional()
    .transform((s) => (s ?? '').trim())
    .pipe(z.union([z.literal(''), z.string().email('validation.email').max(120, 'validation.email')]))
    .transform((s) => (s === '' ? null : s)),
  taxId: z
    .string()
    .optional()
    .transform((s) => (s ?? '').trim().toUpperCase())
    .pipe(z.union([z.literal(''), z.string().regex(/^[0-9A-Z-]{5,20}$/, 'validation.taxId')]))
    .transform((s) => (s === '' ? null : s)),
  city: optionalText(60),
  pincode: z
    .string()
    .optional()
    .transform((s) => (s ?? '').replace(/\s/g, ''))
    .pipe(z.union([z.literal(''), z.string().regex(/^[0-9A-Za-z]{3,10}$/, 'validation.pincode')]))
    .transform((s) => (s === '' ? null : s)),
});

/** One contact person of a customer (PHASE7 §4). */
export const contactSchema = z.object({
  name: z.string().trim().min(2, 'validation.nameLength').max(100, 'validation.nameLength'),
  phone: z
    .string()
    .optional()
    .transform((s) => (s ? digitsOnly(s) : ''))
    .pipe(z.union([z.literal(''), z.string().regex(INDIAN_MOBILE, 'validation.phone')]))
    .transform((s) => (s === '' ? null : s)),
  designation: optionalText(60),
});

/** "Every N days" of a custom visit frequency (PHASE7 §4). */
export const everyDaysSchema = z.coerce.number().int('validation.everyDays').min(1, 'validation.everyDays').max(365, 'validation.everyDays');

/** A correction request on the first-login profile confirmation (PHASE7 §2): what is wrong, in the user's words. */
export const correctionSchema = z.object({
  fields: z.array(z.string()).min(1, 'validation.correctionPickField'),
  note: z.string().trim().min(3, 'validation.correctionNoteShort').max(500, 'validation.maxLength'),
});

/** "Other" outcome / reason codes require notes. The code itself comes from tenant masters. */
export const OTHER_CODE = 'OTHER';

export const visitCompleteSchema = z
  .object({
    outcome: z.string().min(1, 'validation.required'),
    notes: optionalText(500),
  })
  .refine((v) => v.outcome !== OTHER_CODE || !!v.notes, { path: ['notes'], message: 'validation.notesRequiredForOther' });

/**
 * Missed visit (PHASE8 §3): reason from master `missed_reason`; a remark is required when the chosen reason's metadata
 * says so (`requiresRemark` / `remarkRequired`, tenant data — seed: Other). `remarkRequired(code)` answers from the
 * offline master list.
 */
export function visitMissedSchemaFor(remarkRequired: (code: string) => boolean) {
  return z
    .object({
      reason: z.string().min(1, 'validation.required'),
      notes: optionalText(500),
    })
    .refine((v) => !v.reason || !remarkRequired(v.reason) || !!v.notes, { path: ['notes'], message: 'validation.remarkRequired' });
}
/** Older callers: without master metadata the seed rule (Other needs a remark) applies. */
export const visitMissedSchema = visitMissedSchemaFor((code) => code === OTHER_CODE);

export type FieldErrors = Record<string, { key: string; params?: Record<string, unknown> }>;

/** Release test 230ef76: a field's message goes as soon as that field changes (the same object when it has none). */
export function withoutField(errors: FieldErrors, ...fields: string[]): FieldErrors {
  if (!fields.some((f) => f in errors)) return errors;
  const next = { ...errors };
  for (const f of fields) delete next[f];
  return next;
}

/** Flatten zod issues to { field: { key, params } } for inline errors. */
export function validate<T extends z.ZodType>(schema: T, input: unknown): { ok: true; data: z.output<T> } | { ok: false; errors: FieldErrors } {
  const res = schema.safeParse(input);
  if (res.success) return { ok: true, data: res.data };
  const errors: FieldErrors = {};
  for (const issue of res.error.issues) {
    const field = String(issue.path[0] ?? '_');
    if (errors[field]) continue;
    const params: Record<string, unknown> = {};
    if (issue.code === 'too_big' && 'maximum' in issue) params.max = Number(issue.maximum);
    errors[field] = { key: issue.message.startsWith('validation.') ? issue.message : 'validation.required', params };
  }
  return { ok: false, errors };
}
