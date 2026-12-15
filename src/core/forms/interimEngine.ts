/**
 * Interim form engine (PHASE6_CONTRACT §3) — used only until `npm run gen:api` vendors the shared engine from
 * beatplan_back/packages/form-engine into src/generated/form-engine (see ./engine.ts, the only import the app uses).
 * evaluate → { visible, required, readOnly, calculated, errors }; validate → errors[] { path, code, params } with
 * the stable codes. Hidden fields are not validated and are stripped on submit.
 */
import { safeLogic, truthy } from './jsonlogic';
import type { EngineContext, EvaluateResult, FormError, FormField, FormSchema, FormValues, MasterOption } from './types';

/** Types that carry no value of their own. */
const NO_VALUE = new Set(['section']);

export function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

export function masterKeyOf(f: FormField): string | null {
  if (typeof f.options === 'string' && f.options.startsWith('master:')) return f.options.slice('master:'.length);
  if (f.type === 'lookup' && f.lookup?.source === 'master') return f.lookup.key;
  return null;
}

export function isMultiValue(f: FormField): boolean {
  return f.type === 'multiselect' || (f.type === 'lookup' && !!f.lookup?.multiple);
}

/** Options of a field (static or from ctx.masters), filtered by the parent field's value for dependent lists. */
export function optionsOf(f: FormField, values: FormValues, ctx: EngineContext): MasterOption[] | null {
  let opts: MasterOption[] | null = null;
  if (Array.isArray(f.options)) opts = f.options.map((o) => ({ value: String(o.value), labels: o.labels ?? {} }));
  else {
    const key = masterKeyOf(f);
    if (key && ctx.masters?.[key]) opts = ctx.masters[key]!;
  }
  if (opts && f.parentField) {
    const parent = values[f.parentField];
    opts = isEmpty(parent) ? [] : opts.filter((o) => o.parent === String(parent));
  }
  return opts;
}

function flatFields(schema: FormSchema): FormField[] {
  return Array.isArray(schema?.fields) ? schema.fields : [];
}

export function evaluate(schema: FormSchema, values: FormValues, ctx: EngineContext = {}): EvaluateResult {
  const fields = flatFields(schema);
  const opts = { today: ctx.today };
  const calculated: Record<string, unknown> = {};
  const data: FormValues = { ...values };
  // Calculated fields in schema order: a later one may use an earlier result.
  for (const f of fields) {
    if (f.type !== 'calculated') continue;
    const v = safeLogic(f.expression, data, null, opts);
    const out = typeof v === 'number' && !Number.isFinite(v) ? null : v;
    calculated[f.key] = out;
    data[f.key] = out;
  }
  const visible: Record<string, boolean> = {};
  const required: Record<string, boolean> = {};
  const readOnly: Record<string, boolean> = {};
  let sectionVisible = true;
  for (const f of fields) {
    let vis = !f.hidden && (f.visibleIf === undefined || truthy(safeLogic(f.visibleIf, data, false, opts)));
    // A hidden section hides the fields that follow it, up to the next section.
    if (f.type === 'section') sectionVisible = vis;
    else vis = vis && sectionVisible;
    visible[f.key] = vis;
    required[f.key] =
      vis && !NO_VALUE.has(f.type) && f.type !== 'calculated' &&
      (!!f.required || (f.requiredIf !== undefined && truthy(safeLogic(f.requiredIf, data, false, opts))));
    readOnly[f.key] =
      f.type === 'calculated' || !!f.readOnly || (f.readOnlyIf !== undefined && truthy(safeLogic(f.readOnlyIf, data, false, opts)));
  }
  const errors = collectErrors(schema, fields, data, ctx, visible, required);
  return { visible, required, readOnly, calculated, errors };
}

export function validate(schema: FormSchema, values: FormValues, ctx: EngineContext = {}): FormError[] {
  return evaluate(schema, values, ctx).errors;
}

/** Submit payload: visible fields only (hidden ones stripped), calculated values as the engine computed them. */
export function stripHidden(schema: FormSchema, values: FormValues, ctx: EngineContext = {}): FormValues {
  const r = evaluate(schema, values, ctx);
  const out: FormValues = {};
  for (const f of flatFields(schema)) {
    if (!r.visible[f.key] || NO_VALUE.has(f.type)) continue;
    const v = f.type === 'calculated' ? r.calculated[f.key] : values[f.key];
    if (v !== undefined) out[f.key] = v;
  }
  return out;
}

const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function collectErrors(
  schema: FormSchema, fields: FormField[], data: FormValues, ctx: EngineContext,
  visible: Record<string, boolean>, required: Record<string, boolean>,
): FormError[] {
  const errors: FormError[] = [];
  const push = (path: string, code: string, params?: Record<string, unknown>) => errors.push(params ? { path, code, params } : { path, code });
  for (const f of fields) {
    if (!visible[f.key] || NO_VALUE.has(f.type) || f.type === 'calculated') continue;
    const v = data[f.key];
    if (isEmpty(v) || (f.type === 'checkbox' && required[f.key] && v !== true)) {
      if (required[f.key]) push(f.key, 'REQUIRED');
      continue;
    }
    checkValue(f, v, data, ctx, push);
  }
  for (const rule of schema.rules ?? []) {
    if (!truthy(safeLogic(rule.expression, data, true, { today: ctx.today }))) {
      push(rule.path ?? '', 'RULE', { rule: rule.key, ...(rule.message ? { message: rule.message } : {}) });
    }
  }
  return errors;
}

function checkValue(f: FormField, v: unknown, data: FormValues, ctx: EngineContext, push: (p: string, c: string, params?: Record<string, unknown>) => void) {
  const k = f.key;
  switch (f.type) {
    case 'text':
    case 'longtext': {
      if (typeof v !== 'string') return push(k, 'TYPE', { expected: 'string' });
      if (f.minLength !== undefined && v.length < f.minLength) push(k, 'MIN', { min: f.minLength, unit: 'length' });
      if (f.maxLength !== undefined && v.length > f.maxLength) push(k, 'MAX', { max: f.maxLength, unit: 'length' });
      if (f.regex) {
        let ok = true;
        try {
          ok = new RegExp(f.regex).test(v);
        } catch {
          ok = true; // the server rejects invalid patterns at save time
        }
        if (!ok) push(k, 'PATTERN');
      }
      return;
    }
    case 'number':
    case 'decimal':
    case 'currency':
    case 'rating': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return push(k, 'TYPE', { expected: 'number' });
      if ((f.type === 'number' || f.type === 'rating') && !Number.isInteger(v)) return push(k, 'TYPE', { expected: 'integer' });
      const min = f.type === 'rating' ? 1 : f.min;
      const max = f.type === 'rating' ? (f.maxItems ?? (typeof f.max === 'number' ? f.max : 5)) : f.max;
      if (typeof min === 'number' && v < min) push(k, 'MIN', { min });
      if (typeof max === 'number' && v > max) push(k, 'MAX', { max });
      return;
    }
    case 'date':
    case 'time': {
      const re = f.type === 'date' ? DATE_RE : TIME_RE;
      if (typeof v !== 'string' || !re.test(v)) return push(k, 'TYPE', { expected: f.type });
      if (typeof f.min === 'string' && v < f.min) push(k, 'MIN', { min: f.min });
      if (typeof f.max === 'string' && v > f.max) push(k, 'MAX', { max: f.max });
      return;
    }
    case 'checkbox':
      if (typeof v !== 'boolean') push(k, 'TYPE', { expected: 'boolean' });
      return;
    case 'dropdown':
    case 'radio':
    case 'multiselect':
    case 'lookup': {
      if (f.type === 'lookup' && f.lookup?.source === 'entity') return; // records are checked by the server
      const multi = isMultiValue(f);
      if (multi && !Array.isArray(v)) return push(k, 'TYPE', { expected: 'array' });
      if (!multi && typeof v !== 'string') return push(k, 'TYPE', { expected: 'string' });
      const list = multi ? (v as unknown[]) : [v];
      const opts = optionsOf(f, data, ctx);
      if (opts && list.some((x) => !opts.some((o) => o.value === String(x)))) push(k, 'OPTION');
      if (multi && typeof f.maxItems === 'number' && list.length > f.maxItems) push(k, 'MAX', { max: f.maxItems, unit: 'items' });
      if (multi && typeof f.min === 'number' && list.length < f.min) push(k, 'MIN', { min: f.min, unit: 'items' });
      return;
    }
    default:
      return; // other types are validated by the server (and rendered as "use web / update app" on the phone)
  }
}
