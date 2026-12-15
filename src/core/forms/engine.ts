/**
 * The ONE form engine the app uses (PHASE6_CONTRACT §0/§3/§8): renderer, approvals record summary and the conformance
 * fixtures all go through this adapter. Source: the shared engine vendored by `npm run gen:api` into
 * src/generated/form-engine; until the backend publishes beatplan_back/packages/form-engine this adapter is backed by
 * the interim implementation (./interimEngine.ts, built to the contract text — DECISIONS_LOG 2026-12-15).
 * Swap the import below (and nothing else) when the vendored engine lands.
 */
import * as impl from './interimEngine';
import type { EngineContext, EvaluateResult, FormError, FormSchema, FormValues } from './types';

export const ENGINE_SOURCE: 'interim' | 'vendored' = 'interim';

export function evaluate(schema: FormSchema, values: FormValues, ctx: EngineContext = {}): EvaluateResult {
  return impl.evaluate(schema, values, ctx);
}
export function validate(schema: FormSchema, values: FormValues, ctx: EngineContext = {}): FormError[] {
  return impl.validate(schema, values, ctx);
}
export function stripHidden(schema: FormSchema, values: FormValues, ctx: EngineContext = {}): FormValues {
  return impl.stripHidden(schema, values, ctx);
}
export { isEmpty, isMultiValue, masterKeyOf, optionsOf } from './interimEngine';
export type * from './types';
