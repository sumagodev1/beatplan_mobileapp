import { z } from 'zod';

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
    .transform((s) => (s.startsWith('+91') ? s.slice(3) : s.length === 12 && s.startsWith('91') ? s.slice(2) : s))
    .pipe(z.string().regex(INDIAN_MOBILE, 'validation.mobile')),
});

export const otpSchema = z.object({
  otp: z.string().trim().regex(/^\d{6}$/, 'validation.otp'),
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
});

/** "Other" outcome / reason codes require notes. The code itself comes from tenant masters. */
export const OTHER_CODE = 'OTHER';

export const visitCompleteSchema = z
  .object({
    outcome: z.string().min(1, 'validation.required'),
    notes: optionalText(500),
  })
  .refine((v) => v.outcome !== OTHER_CODE || !!v.notes, { path: ['notes'], message: 'validation.notesRequiredForOther' });

export const visitMissedSchema = z
  .object({
    reason: z.string().min(1, 'validation.required'),
    notes: optionalText(500),
  })
  .refine((v) => v.reason !== OTHER_CODE || !!v.notes, { path: ['notes'], message: 'validation.notesRequiredForOther' });

export type FieldErrors = Record<string, { key: string; params?: Record<string, unknown> }>;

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
