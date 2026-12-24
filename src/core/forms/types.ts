/**
 * Form engine contract types (PHASE6_CONTRACT §3) — re-exported from the shared engine vendored by `npm run gen:api`
 * (src/generated/form-engine, verbatim copy of beatplan_back/packages/form-engine). Phone-only shapes live below.
 */
import type { Field, FieldError, FormSchema as EngineFormSchema, Labels } from '../../generated/form-engine';

export type {
  EngineContext as SharedEngineContext, Evaluation as EvaluateResult, Field as FormField, FieldError as FormError, FieldOption, FieldType,
  FormRule, Labels as FormLabels, Logic, Section,
} from '../../generated/form-engine';
export type FormSchema = EngineFormSchema;
export type FormValues = Record<string, unknown>;
export type FormErrorCode = FieldError['code'];

/** One option of a master list as the phone resolved it from the offline `masters` dataset (value = master code). */
export type MasterOption = { value: string; labels: Labels; parent?: string | null };

/**
 * What the app passes to the engine adapter: `masters` (list key → options) becomes the engine's
 * `optionsFor('master:<listKey>')`; `data` is exposed to expressions as `$ctx`.
 */
export type EngineContext = {
  today?: string; masters?: Record<string, MasterOption[]>; data?: Record<string, unknown>;
  /**
   * Phase 11: check the years of date / date-time answers (forms/yearRange) — only answers new or changed against
   * `previous` (the stored copy of the record; none for a new one). Not given: not checked (the mock server's own run).
   */
  years?: { previous?: FormValues; range?: { minYear: number; maxYear: number } } | null;
};

/** Renderer hint: dependent list — options filtered by the value of this parent field (`ui.parentField`). */
export function parentFieldOf(f: Field): string | null {
  const p = f.ui?.parentField;
  return typeof p === 'string' && p ? p : null;
}
