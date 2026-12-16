/**
 * Text of tenant-defined forms: labels are tenant data { en, hi, mr } (fallback en → first non-empty), with tenant
 * terminology tokens ({{customer}}, {{visit}} …) filled from the same i18n variables as the app's own strings.
 * Error text comes from the engine's stable codes (forms.error.<CODE>), never English from the engine.
 */
import type { TFunction } from 'i18next';
import i18n from '../../i18n';
import type { ValidationIssue } from '../../core/api/errorText';
import type { FormError, FormLabels } from '../../core/forms/types';

export function pickLabel(labels: FormLabels | null | undefined, lang: string): string {
  if (!labels) return '';
  const l = labels as Record<string, string | undefined>;
  return l[lang] || l.en || Object.values(l).find((v) => !!v) || '';
}

/** Tenant label in the user's language with terminology tokens replaced. Unknown tokens stay as written. */
export function localize(labels: FormLabels | null | undefined, lang: string): string {
  const text = pickLabel(labels, lang);
  if (!text.includes('{{')) return text;
  const vars = (i18n.options.interpolation?.defaultVariables ?? {}) as Record<string, string>;
  return text.replace(/\{\{\s*([a-zA-Z_]+)\s*\}\}/g, (m, k: string) => vars[k] ?? m);
}

/**
 * Engine error (or a server VALIDATION_FAILED issue, same `{ path, code, params? }` shape) → user text (en / hi / mr).
 * Unknown codes fall back to a generic "check this value".
 */
export function errorText(t: TFunction, e: FormError | ValidationIssue): string {
  const p = e.params ?? {};
  // A tenant cross-field rule may carry its own message as labels { en, hi, mr }.
  if (e.code === 'RULE' && p.message && typeof p.message === 'object') {
    const own = localize(p.message as FormLabels, i18n.language);
    if (own) return own;
  }
  // MIN / MAX carry { kind: value | length | count | rows | files | date | time | datetime, limit }.
  const kind = typeof p.kind === 'string' ? p.kind : null;
  // READ_ONLY carries { reason } when the server locked the field (APPROVED = approved values stay approved, §11.8.2;
  // AUTO_NUMBER = the entity's auto-numbered field, written by the server, §11.9.3).
  const reason = typeof p.reason === 'string' ? p.reason : null;
  const base = `forms.error.${e.code}`;
  const key =
    kind && (e.code === 'MIN' || e.code === 'MAX') ? `${base}_${kind}` : reason && e.code === 'READ_ONLY' ? `${base}_${reason}` : base;
  const values: Record<string, unknown> = { ...p };
  if (e.code === 'TYPE') values.expected = t(`forms.type.${String(p.expected ?? 'value')}`, { defaultValue: t('forms.type.value') });
  let text = t(key, values as Record<string, string>);
  if (text === key && key !== base) text = t(base, values as Record<string, string>);
  return text === key || text === base ? t('forms.error.UNKNOWN') : text;
}
