/**
 * PHASE6_CONTRACT §0/§9: shared form-engine conformance fixtures. Runs every fixture vendored by `npm run gen:api`
 * (src/generated/form-engine/fixtures/*.json, copied verbatim from beatplan_back/packages/form-engine/fixtures) plus
 * the phone's own contract fixtures (src/core/forms/fixtures), through the ONE engine the app uses (core/forms/engine).
 */
import { evaluate, stripHidden, validate } from '../core/forms/engine';
import type { EngineContext, FormSchema } from '../core/forms/types';

// Node built-ins (jest runs in node; the app has no @types/node).
type NodeFs = { readdirSync(p: string): string[]; readFileSync(p: string, enc: 'utf8'): string; existsSync(p: string): boolean };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { readdirSync, readFileSync, existsSync } = require('fs') as NodeFs;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require('path') as { join(...p: string[]): string };
declare const __dirname: string;

type Expected = {
  visible?: Record<string, boolean>;
  required?: Record<string, boolean>;
  readOnly?: Record<string, boolean>;
  calculated?: Record<string, unknown>;
  errors?: { path: string; code: string; params?: Record<string, unknown> }[];
};
type Fixture = { name: string; schema: FormSchema; context?: EngineContext; cases: { values: Record<string, unknown>; context?: EngineContext; expected: Expected }[] };

function load(dir: string): [string, Fixture][] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => [f, JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as Fixture]);
}

const vendored = load(path.join(__dirname, '../generated/form-engine/fixtures'));
const local = load(path.join(__dirname, '../core/forms/fixtures'));

const pick = (obj: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.map((k) => [k, obj[k]]));

describe.each([...vendored.map(([f, x]) => [`vendored/${f}`, x] as const), ...local.map(([f, x]) => [`local/${f}`, x] as const)])('%s', (_file, fx) => {
  it.each(fx.cases.map((c, i) => [i, c] as const))(`${fx.name} — case %i`, (_i, c) => {
    const ctx = { ...(fx.context ?? {}), ...(c.context ?? {}) };
    const r = evaluate(fx.schema, c.values, ctx);
    const e = c.expected;
    if (e.visible) expect(pick(r.visible, Object.keys(e.visible))).toEqual(e.visible);
    if (e.required) expect(pick(r.required, Object.keys(e.required))).toEqual(e.required);
    if (e.readOnly) expect(pick(r.readOnly, Object.keys(e.readOnly))).toEqual(e.readOnly);
    if (e.calculated) expect(pick(r.calculated, Object.keys(e.calculated))).toEqual(e.calculated);
    if (e.errors) {
      expect(r.errors).toEqual(e.errors);
      expect(validate(fx.schema, c.values, ctx)).toEqual(e.errors);
    }
    // Invariant (§3): hidden fields are stripped on submit and never produce errors.
    const sent = stripHidden(fx.schema, c.values, ctx);
    for (const [k, vis] of Object.entries(r.visible)) if (!vis) expect(sent).not.toHaveProperty(k);
    for (const err of r.errors) if (err.path && err.path in r.visible) expect(r.visible[err.path]).toBe(true);
  });
});

it('has fixtures to run', () => {
  expect(vendored.length + local.length).toBeGreaterThan(0);
});
