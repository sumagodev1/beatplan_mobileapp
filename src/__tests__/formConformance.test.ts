/**
 * PHASE6_CONTRACT §0/§9: shared form-engine conformance fixtures. Runs every fixture vendored by `npm run gen:api`
 * (src/generated/form-engine/fixtures/*.json, copied verbatim from beatplan_back/packages/form-engine/fixtures) through
 * the engine's own `runFixture` AND through the phone's adapter (core/forms/engine: offline masters → optionsFor).
 */
import { clean, evaluate, runFixture, type Fixture } from '../core/forms/engine';
import type { MasterOption } from '../core/forms/types';

// Node built-ins (jest runs in node; the app has no @types/node).
type NodeFs = { readdirSync(p: string): string[]; readFileSync(p: string, enc: 'utf8'): string; existsSync(p: string): boolean };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { readdirSync, readFileSync, existsSync } = require('fs') as NodeFs;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require('path') as { join(...p: string[]): string };
declare const __dirname: string;

const dir = path.join(__dirname, '../generated/form-engine/fixtures');
const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];
const cases: [string, Fixture][] = files.flatMap((f) => {
  const raw = JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as Fixture | Fixture[];
  return (Array.isArray(raw) ? raw : [raw]).map((fx) => [`${f} — ${fx.name}`, fx] as [string, Fixture]);
});

it('the vendored fixtures are present (npm run gen:api)', () => {
  expect(files.length).toBeGreaterThan(0);
  expect(cases.length).toBeGreaterThan(10);
});

describe.each(cases)('%s', (_name, fx) => {
  it('passes the shared runFixture', () => {
    expect(runFixture(fx)).toEqual([]);
  });

  it('gives the same result through the phone adapter (masters as offline option lists)', () => {
    if (fx.expected.schemaIssues) return;
    const masters: Record<string, MasterOption[]> = Object.fromEntries(
      Object.entries(fx.ctx?.options ?? {})
        .filter(([src]) => src.startsWith('master:'))
        .map(([src, values]) => [src.slice('master:'.length), values.map((v) => ({ value: v, labels: { en: v } }))]),
    );
    // Non-master option sources (if any) cannot be expressed offline: compare only fixtures without them.
    if (Object.keys(fx.ctx?.options ?? {}).some((src) => !src.startsWith('master:'))) return;
    const ctx = { today: fx.ctx?.today, data: fx.ctx?.data, masters };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const schema = (require('../generated/form-engine') as typeof import('../generated/form-engine')).migrate(fx.schema);
    const ev = evaluate(schema, fx.values, ctx);
    if (fx.expected.errors) {
      expect(ev.errors.map((e) => `${e.path}:${e.code}`).sort()).toEqual(fx.expected.errors.map((e) => `${e.path}:${e.code}`).sort());
    }
    if (fx.expected.cleaned) expect(clean(schema, fx.values, ctx)).toEqual(fx.expected.cleaned);
    // Invariant (§3): hidden fields never produce errors.
    for (const e of ev.errors) if (e.path in ev.visible) expect(ev.visible[e.path]).toBe(true);
  });
});

/**
 * §11.8.1: the server injects RE2 (`ctx.regex`); the phone keeps the default RegExp (Hermes). The vendored engine must
 * stay runnable on the phone: no imports at all (no Node-only module such as re2), and the adapter passes no `regex`.
 */
describe('engine 1.1.0+ on the phone (no RE2)', () => {
  const src = readFileSync(path.join(__dirname, '../generated/form-engine/index.ts'), 'utf8');
  it('the vendored engine imports nothing and needs no Node built-ins', () => {
    expect(src).not.toMatch(/^\s*import\s[^;]*\sfrom\s/m);
    expect(src).not.toMatch(/\brequire\(/);
    expect(src).not.toMatch(/\b(?:process|Buffer|__dirname)\b\./);
  });
  it('patterns: an unsafe stored pattern is skipped (no hang, no PATTERN); safe ones run with RegExp; values over 1000 chars → MAX', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const shared = require('../generated/form-engine') as typeof import('../generated/form-engine');
    const schema = shared.migrate({
      schemaVersion: 1,
      fields: [
        { key: 'evil', type: 'text', regex: '(a+)+b' },
        { key: 'code', type: 'text', regex: '[A-Z]{3}-\\d{2}' },
      ],
    });
    const started = Date.now();
    const errs = evaluate(schema, { evil: `${'a'.repeat(40)}!`, code: 'abc' }).errors.map((e) => `${e.path}:${e.code}`);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(errs).toEqual(['code:PATTERN']);
    expect(evaluate(schema, { code: 'ABC-12' }).errors).toEqual([]);
    const long = evaluate(schema, { code: 'A'.repeat(1001) }).errors.find((e) => e.path === 'code');
    expect(long).toMatchObject({ code: 'MAX', params: { kind: 'length', limit: shared.REGEX_MAX_INPUT } });
  });
});

/**
 * §11.9.4 (engine 1.2.0): one `$ctx` — the phone builds it with the engine's own `buildContextData` from the bootstrap
 * role keys and channel MOBILE (`phoneContextData`), so role / channel conditions behave exactly as on the server.
 */
describe('engine 1.2.0 $ctx on the phone (roles + channel MOBILE)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const shared = require('../generated/form-engine') as typeof import('../generated/form-engine');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { phoneContextData, PHONE_CHANNEL, ENGINE_VERSION } = require('../core/forms/engine') as typeof import('../core/forms/engine');
  const fx14 = cases.filter(([n]) => n.startsWith('14-context.json')).map(([, fx]) => fx);

  it('vendored engine is 1.2.1 with fixtures 14, 15 and 17 (bounds order, §11.10.5)', () => {
    expect(ENGINE_VERSION).toBe('1.2.1');
    expect(files).toEqual(expect.arrayContaining(['14-context.json', '15-checklist-scoring.json', '17-bounds-order.json']));
    expect(fx14.length).toBeGreaterThan(0);
  });

  it('phoneContextData = buildContextData(bootstrap roles, MOBILE): documented keys only, roles deduped + sorted', () => {
    const data = phoneContextData({ userId: 'u1', roles: [{ key: 'MANAGER' }, { key: 'FIELD_EMPLOYEE' }, { key: 'MANAGER' }] }, { entityKey: 'asset' });
    expect(PHONE_CHANNEL).toBe('MOBILE');
    expect(data).toEqual({ user: { id: 'u1' }, userId: 'u1', state: null, entityKey: 'asset', recordId: null, roles: ['FIELD_EMPLOYEE', 'MANAGER'], channel: 'MOBILE' });
    expect(Object.keys(data).sort()).toEqual([...shared.CTX_KEYS].sort());
    expect(phoneContextData(null)).toEqual(shared.buildContextData({ channel: 'MOBILE' }));
  });

  it('fixture 14: every MOBILE case gets the same $ctx from phoneContextData and passes through the phone adapter', () => {
    let mobile = 0;
    for (const fx of fx14) {
      const d = fx.ctx?.data as { userId: string | null; roles: string[]; channel: string | null; entityKey: string | null; recordId: string | null; state: string | null } | undefined;
      if (!d || d.channel !== 'MOBILE') continue;
      mobile += 1;
      const built = phoneContextData({ userId: d.userId, roles: d.roles.map((key) => ({ key })) }, { entityKey: d.entityKey, recordId: d.recordId, state: d.state });
      expect(built).toEqual(d);
      expect(runFixture({ ...fx, ctx: { ...fx.ctx, data: built } })).toEqual([]);
    }
    expect(mobile).toBeGreaterThan(0);
  });

  it('fixture 14 WEB cases evaluated as the phone (MOBILE) differ only through channel-bound fields', () => {
    for (const fx of fx14) {
      const d = fx.ctx?.data as { roles: string[]; channel: string | null } | undefined;
      if (!d || d.channel !== 'WEB') continue;
      const schema = shared.migrate(fx.schema);
      const asPhone = evaluate(schema, fx.values, { today: fx.ctx?.today, data: phoneContextData({ userId: 'u1', roles: d.roles }, { entityKey: 'asset' }) });
      const asWeb = evaluate(schema, fx.values, { today: fx.ctx?.today, data: fx.ctx?.data });
      // Role-bound visibility is the same on both channels; only fields that read $ctx.channel may change.
      const channelBound = new Set(
        (schema.fields ?? []).filter((f) => JSON.stringify([f.visibleIf, f.requiredIf, f.readOnlyIf]).includes('$ctx.channel')).map((f) => f.key),
      );
      for (const k of Object.keys(asWeb.visible)) if (!channelBound.has(k)) expect([k, asPhone.visible[k]]).toEqual([k, asWeb.visible[k]]);
    }
  });
});
