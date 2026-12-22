/**
 * PHASE10 §3.4 / §11.2 / §9 — custom records and standalone forms on the phone: the Asset entity (Phase 6 exit test)
 * end to end through the mock server (validation with the shared engine, calculated total, title template, workflow
 * submit, approval above 50 000 → pending + CONFLICT on edit), op builders, tolerant readers and engine conformance.
 */
import { createMockFieldwork } from '../core/api/mockFieldwork';
import { fillTitle } from '../core/api/mockEntities';
import { evaluate, migrate } from '../core/forms/engine';
import { changedKeys, entityRecordCreateOp, entityRecordTransitionOp, entityRecordUpdateOp, FieldOpError, formSubmissionOp } from '../core/fieldwork/ops';
import { FIELD_ENTITY_DATASET, LOCAL_SUBMISSIONS } from '../core/fieldwork/records';
import { entityRecordSchema, offlineTransitions, parseEntityRecords, parsePublishedEntities, publishedFormSchema, recordTitle, recordWorkflowSchema } from '../core/records/reads';
import type { PushRequestItem } from '../core/sync/types';
import { ASSET_MOBILE_SCHEMA, MOCK_ASSET_ENTITY, MOCK_SURVEY_FORM, VALID_ASSET } from '../testing/assetEntity';

function mock() {
  const mem = new Map<string, string>();
  const kv = { getItem: async (k: string) => mem.get(k) ?? null, setItem: async (k: string, v: string) => void mem.set(k, v), removeItem: async (k: string) => void mem.delete(k) };
  return createMockFieldwork({
    kv: kv as never, now: () => Date.parse('2026-12-21T10:00:00Z'), today: () => '2026-12-21',
    user: async () => ({ id: 'u-1', name: 'Demo', permissions: [] }), modules: async () => ['dynamic_entities'],
    disclosureVersion: async () => 'v1', acceptPhase4Disclosure: async () => undefined, gpsPolicy: () => ({ mode: 'PERIODIC' }),
  });
}
let n = 0;
const push = (m: ReturnType<typeof mock>, over: Partial<PushRequestItem>) =>
  m.applyOp({ operationId: `op-${++n}`, entity: 'entity_record', entityId: 'r1', op: 'CREATE', payload: {}, baseVersion: null, clientTime: '2026-12-21T10:00:00Z', ...over } as PushRequestItem);
type Rec = { version: number; stateKey: string | null; title: string; data: Record<string, unknown>; pendingApprovalRequestId: string | null };

describe('Asset entity through the mock server (§11.2)', () => {
  it('CREATE: engine-validated; calculated total + title template; initial workflow state', async () => {
    const m = mock();
    const r = await push(m, { payload: { entityKey: 'asset', data: VALID_ASSET } });
    expect(r.status).toBe('ACCEPTED');
    const rec = r.serverRecord as unknown as Rec;
    expect(rec).toMatchObject({ version: 1, stateKey: 'DRAFT', title: 'SN-1 – Drill', pendingApprovalRequestId: null });
    expect(rec.data.total).toBe(3000);
    expect(entityRecordSchema.safeParse(r.serverRecord).success).toBe(true);
    // the same id again is a duplicate
    expect((await push(m, { payload: { entityKey: 'asset', data: VALID_ASSET } })).error?.code).toBe('DUPLICATE');
  });

  it('CREATE refusals: missing required / below min → VALIDATION_FAILED with issue paths; unknown entity', async () => {
    const m = mock();
    const bad = await push(m, { payload: { entityKey: 'asset', data: { ...VALID_ASSET, serial: undefined, quantity: 0 } } });
    expect(bad.status).toBe('REJECTED');
    expect(bad.error?.code).toBe('VALIDATION_FAILED');
    const paths = ((bad.error?.details as { issues: { path: string }[] }).issues ?? []).map((i) => i.path);
    expect(paths).toEqual(expect.arrayContaining(['serial', 'quantity']));
    expect((await push(m, { entityId: 'r2', payload: { entityKey: 'nope', data: {} } })).error?.code).toBe('NOT_FOUND');
  });

  it('UPDATE against the version; a stale version is a visible CONFLICT carrying the server copy', async () => {
    const m = mock();
    await push(m, { payload: { entityKey: 'asset', data: VALID_ASSET } });
    const ok = await push(m, { op: 'UPDATE', baseVersion: 1, payload: { data: { name: 'Big drill' } } });
    expect(ok.status).toBe('ACCEPTED');
    expect((ok.serverRecord as unknown as Rec).title).toBe('SN-1 – Big drill');
    const stale = await push(m, { op: 'UPDATE', baseVersion: 1, payload: { data: { name: 'Old' } } });
    expect(stale.status).toBe('CONFLICT');
    expect((stale.serverRecord as unknown as Rec).data.name).toBe('Big drill');
    expect((await push(m, { op: 'DELETE', baseVersion: 2, payload: {} })).status).toBe('REJECTED');
  });

  it('submit ≤ 50 000 moves to SUBMITTED; > 50 000 waits for approval and then blocks edits (CONFLICT PENDING_APPROVAL)', async () => {
    const m = mock();
    await push(m, { payload: { entityKey: 'asset', data: VALID_ASSET } });
    const sub = await push(m, { op: 'ACTION', action: 'transition', baseVersion: 1, payload: { transitionKey: 'submit' } });
    expect((sub.serverRecord as unknown as Rec).stateKey).toBe('SUBMITTED');
    expect((await push(m, { op: 'ACTION', action: 'transition', baseVersion: 2, payload: { transitionKey: 'submit' } })).error?.code).toBe('INVALID_TRANSITION');

    await push(m, { entityId: 'big', payload: { entityKey: 'asset', data: { ...VALID_ASSET, serial: 'SN-2', purchaseValue: 60_000 } } });
    const big = await push(m, { entityId: 'big', op: 'ACTION', action: 'transition', baseVersion: 1, payload: { transitionKey: 'submit' } });
    expect(big.status).toBe('ACCEPTED');
    const rec = big.serverRecord as unknown as Rec;
    expect(rec.stateKey).toBe('DRAFT');
    expect(rec.pendingApprovalRequestId).toMatch(/^[0-9a-f-]{36}$/);
    const edit = await push(m, { entityId: 'big', op: 'UPDATE', baseVersion: rec.version, payload: { data: { name: 'x' } } });
    expect(edit.status).toBe('CONFLICT');
    expect(edit.error?.details).toEqual({ reason: 'PENDING_APPROVAL' });
    const wf = recordWorkflowSchema.parse(await m.recordWorkflow('asset', 'big'));
    expect(wf.pendingApprovalRequestId).toBe(rec.pendingApprovalRequestId);
    expect(wf.available).toEqual([]);
  });

  it('pull entity_records: my records; search + workflow view online', async () => {
    const m = mock();
    await push(m, { payload: { entityKey: 'asset', data: VALID_ASSET } });
    const pulled = await m.pull('entity_records', null);
    expect(pulled.changes.map((c) => [c.entity, c.id])).toEqual([['entity_record', 'r1']]);
    expect(parseEntityRecords(await m.entityRecords('asset', { search: 'drill' }))).toHaveLength(1);
    expect(parseEntityRecords(await m.entityRecords('asset', { search: 'zzz' }))).toHaveLength(0);
    const wf = recordWorkflowSchema.parse(await m.recordWorkflow('asset', 'r1'));
    expect(wf.state?.code).toBe('DRAFT');
    expect(wf.available.map((a) => [a.action, a.needsApproval])).toEqual([['submit', false]]);
    await expect(m.recordWorkflow('asset', 'none')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('form_submission: create-only, validated by the form schema', async () => {
    const m = mock();
    const values = { visitedAt: '2026-12-21T09:30:00+05:30', shelf: ['00000000-0000-4000-8000-000000000003'] };
    const ok = await push(m, { entity: 'form_submission', entityId: 's1', payload: { formKey: 'site_survey', values } });
    expect(ok.status).toBe('ACCEPTED');
    const bad = await push(m, { entity: 'form_submission', entityId: 's2', payload: { formKey: 'site_survey', values: {} } });
    expect(bad.error?.code).toBe('VALIDATION_FAILED');
    expect((await push(m, { entity: 'form_submission', entityId: 's3', payload: { formKey: 'gone', values } })).error?.details).toMatchObject({ reason: 'STALE_VERSION' });
    expect((await push(m, { entity: 'form_submission', entityId: 's1', op: 'UPDATE', payload: {} })).status).toBe('REJECTED');
  });
});

describe('op builders (§11.2 payloads)', () => {
  it('create / update / transition / submission', () => {
    const c = entityRecordCreateOp('r1', 'asset', { name: 'A' }, '2026-12-21T10:00:00Z');
    expect(c.op).toMatchObject({ entity: 'entity_record', entityId: 'r1', op: 'CREATE', payload: { entityKey: 'asset', data: { name: 'A' } } });
    expect(c.local?.dataset).toBe(FIELD_ENTITY_DATASET.entity_record);
    expect(() => entityRecordCreateOp('r1', 'Bad Key', {}, '')).toThrow(FieldOpError);
    expect(entityRecordUpdateOp('r1', 3, { name: 'B' }, { name: 'A' }).op).toMatchObject({ op: 'UPDATE', baseVersion: 3, payload: { data: { name: 'B' } } });
    expect(() => entityRecordUpdateOp('r1', 3, {}, {})).toThrow(FieldOpError);
    expect(entityRecordTransitionOp('r1', 2, 'submit', '  ok ').op).toMatchObject({ op: 'ACTION', action: 'transition', payload: { transitionKey: 'submit', comment: 'ok' }, baseVersion: 2 });
    const s = formSubmissionOp('s1', 'site_survey', 1, { a: 1 }, { customerId: 'c1' }, '2026-12-21T10:00:00Z');
    expect(s.op).toMatchObject({ entity: 'form_submission', op: 'CREATE', payload: { formKey: 'site_survey', formVersion: 1, values: { a: 1 }, context: { customerId: 'c1' } } });
    expect(s.local?.dataset).toBe(LOCAL_SUBMISSIONS);
  });
  it('changedKeys sends only what changed (removed → null)', () => {
    expect(changedKeys({ a: 1, b: [1], c: 'x' }, { a: 1, b: [1, 2] })).toEqual({ b: [1, 2], c: null });
    expect(changedKeys({ a: { x: 1 } }, { a: { x: 1 } })).toEqual({});
  });
});

describe('readers + renderer coverage', () => {
  it('published entity / form parse; offline transitions; titles', () => {
    const [ent] = parsePublishedEntities([MOCK_ASSET_ENTITY, { junk: true }])!;
    expect(ent!.key).toBe('asset');
    expect(ent!.definition.mobileOffline).toBe(true);
    expect(offlineTransitions(ent!.workflow, 'DRAFT').map((t) => t.action)).toEqual(['submit']);
    expect(offlineTransitions(ent!.workflow, null)).toEqual([]);
    expect(publishedFormSchema.parse(MOCK_SURVEY_FORM).purpose).toBe('custom');
    expect(recordTitle({ title: '', data: { name: 'X' } }, ['name'])).toBe('X');
    expect(recordTitle({ title: '', data: {} }, ['name'])).toBeNull();
    expect(fillTitle('{serial} – {name}', { serial: 'S', name: 'N' })).toBe('S – N');
  });
  it('engine conformance on the Asset schema: valid / calculated / repeat row errors / geo shape', () => {
    const schema = migrate(ASSET_MOBILE_SCHEMA);
    const ok = evaluate(schema, VALID_ASSET, { today: '2026-12-21' });
    expect(ok.errors).toEqual([]);
    expect(ok.calculated.total).toBe(3000);
    const bad = evaluate(schema, { ...VALID_ASSET, parts: [{ cost: -1 }] }, { today: '2026-12-21' });
    expect(bad.errors.map((e) => e.path)).toEqual(expect.arrayContaining([expect.stringMatching(/^parts/)]));
    const tooMany = evaluate(schema, { ...VALID_ASSET, photo: ['a', 'b', 'c'] }, { today: '2026-12-21' });
    expect(tooMany.errors.map((e) => e.path)).toContain('photo');
  });
});
