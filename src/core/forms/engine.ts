/**
 * The ONE form engine the app uses (PHASE6_CONTRACT §0/§3/§8): the renderer, the approvals record summary and the
 * conformance fixtures all go through this adapter. Source: the shared engine vendored VERBATIM by `npm run gen:api`
 * from beatplan_back/packages/form-engine into src/generated/form-engine (never edited here). This file only adapts the
 * phone's offline masters to the engine's `optionsFor` and adds renderer helpers (option lists, dependent lists).
 */
import * as shared from '../../generated/form-engine';
import { yearRange, yearRangeErrors } from './yearRange';
import { parentFieldOf, type EngineContext, type EvaluateResult, type FormError, type FormField, type FormSchema, type FormValues, type MasterOption } from './types';

/** The phone's login channel in `$ctx.channel` (PHASE6_CONTRACT §11.9.4). */
export const PHONE_CHANNEL = 'MOBILE' as const;
export const ENGINE_VERSION = shared.ENGINE_VERSION;

/**
 * `$ctx` for the signed-in person on the phone (§11.9.4): the engine's own `buildContextData` with the bootstrap's role
 * keys and channel MOBILE, so role / channel conditions behave exactly as on the server (which builds it the same way
 * from the verified session). Record parts (entityKey, recordId, state) when a record is shown.
 */
export function phoneContextData(
  session: { userId?: string | null; roles?: readonly ({ key: string } | string)[] | null } | null,
  record: { entityKey?: string | null; recordId?: string | null; state?: string | null } = {},
): shared.ExprContextData {
  return shared.buildContextData({
    userId: session?.userId ?? null,
    roles: (session?.roles ?? []).map((r) => (typeof r === 'string' ? r : r.key)),
    channel: PHONE_CHANNEL,
    entityKey: record.entityKey ?? null,
    recordId: record.recordId ?? null,
    state: record.state ?? null,
  });
}

export function toEngineContext(ctx: EngineContext = {}): shared.EngineContext {
  const masters = ctx.masters ?? {};
  return {
    today: ctx.today,
    // Screens pass `phoneContextData(...)` (engine buildContextData); passed through as given (fixtures carry their own).
    data: ctx.data,
    // Unknown list (not pulled yet) → undefined = not checked on the phone; the server always checks.
    optionsFor: (source) => (source.startsWith('master:') ? masters[source.slice('master:'.length)]?.map((o) => o.value) : undefined),
  };
}

/** Schema as received (older schemaVersion migrated); a broken payload throws (callers show the error state). */
export function migrate(input: unknown): FormSchema {
  return shared.migrate(input);
}
export function evaluate(schema: FormSchema, values: FormValues, ctx: EngineContext = {}): EvaluateResult {
  const r = shared.evaluate(schema, values, toEngineContext(ctx));
  return ctx.years ? { ...r, errors: [...r.errors, ...yearErrorsOf(schema, values, ctx.years, r.visible)] } : r;
}
export function validate(schema: FormSchema, values: FormValues, ctx: EngineContext = {}): FormError[] {
  const errors = shared.validate(schema, values, toEngineContext(ctx));
  return ctx.years ? [...errors, ...yearErrorsOf(schema, values, ctx.years, shared.evaluate(schema, values, toEngineContext(ctx)).visible)] : errors;
}
/** Phase 11: year errors of visible answers not already refused by the engine at the same path. */
function yearErrorsOf(schema: FormSchema, values: FormValues, years: NonNullable<EngineContext['years']>, visible: Record<string, boolean>): FormError[] {
  return yearRangeErrors(schema.fields, values, years.previous ?? {}, years.range ?? yearRange()).filter((e) => shownAtPath(e.path, visible));
}
/**
 * Second review of 7eb7d14..db2af86 (2): visibility is keyed by the full path (`rows.0.date`); a hidden answer must
 * not block the form at any depth — the field itself, its repeat row's field, or any repeat above it (a hidden
 * section hides its fields at their own paths; the engine does not even walk into a hidden repeat).
 */
export function shownAtPath(path: string, visible: Record<string, boolean>): boolean {
  const parts = path.split('.');
  // keys sit at the even places: key, row, key, row, key
  for (let i = 0; i < parts.length; i += 2) if (visible[parts.slice(0, i + 1).join('.')] === false) return false;
  return true;
}
/** Submit payload: hidden fields stripped, calculated recomputed, unanswered values dropped (engine `clean`). */
export function clean(schema: FormSchema, values: FormValues, ctx: EngineContext = {}): FormValues {
  return shared.clean(schema, values, toEngineContext(ctx));
}
export function defaults(schema: FormSchema): FormValues {
  return shared.defaults(schema);
}
export const isEmpty = shared.isEmpty;
export const runFixture = shared.runFixture;
export type Fixture = shared.Fixture;

/** Master list key of a field: `options: "master:<listKey>"` or `lookup.master`. */
export function masterKeyOf(f: FormField): string | null {
  if (typeof f.options === 'string' && f.options.startsWith('master:')) return f.options.slice('master:'.length);
  if (f.type === 'lookup' && f.lookup?.master) return f.lookup.master;
  return null;
}

export function isMultiValue(f: FormField): boolean {
  return f.type === 'multiselect' || (f.type === 'lookup' && !!f.lookup?.multiple);
}

/**
 * Pulled master values → renderer options. `parent` = the parent value's CODE (what a parent field stores): the pull's
 * `parentCode`, else the code of `parentValueId` (resolved by repos.masters.list). Which values (active only, or
 * also inactive ones for showing a stored record) is the caller's choice.
 */
export function masterOptions(values: readonly { code: string; labels: Record<string, string | undefined>; parentCode?: string | null }[]): MasterOption[] {
  return values.map((m) => ({ value: m.code, labels: m.labels as MasterOption['labels'], parent: m.parentCode ?? null }));
}

/** Options of a field (static or offline master list), filtered by the parent field's value for dependent lists. */
export function optionsOf(f: FormField, values: FormValues, ctx: EngineContext): MasterOption[] | null {
  let opts: MasterOption[] | null = null;
  if (Array.isArray(f.options)) opts = f.options.map((o) => ({ value: String(o.value), labels: o.labels ?? {} }));
  else {
    const key = masterKeyOf(f);
    if (key) opts = ctx.masters?.[key] ?? [];
  }
  const parentKey = parentFieldOf(f);
  if (opts && parentKey) {
    const parent = values[parentKey];
    // Parent links come from the masters pull (PHASE6_CONTRACT §11.2: `parentCode`, or `parentValueId` resolved to the
    // parent's code on the phone). A list whose values carry no parent at all (configured without links) is not
    // filtered: an empty dependent list would block the form.
    const linked = opts.some((o) => o.parent != null);
    opts = shared.isEmpty(parent) ? [] : linked ? opts.filter((o) => o.parent === String(parent)) : opts;
  }
  return opts;
}
