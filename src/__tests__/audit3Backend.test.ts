/**
 * Backend changes of security audit 3, on the phone:
 *  - V1 (backend a0aae49): a conflict on a customer / visit / attendance day comes without the record when the person
 *    may no longer read it; a replay may too. Settled quietly: no conflict card, no failure, the copy goes.
 *  - A2 (backend 3c1c93c): a check-out earlier than an event already recorded for the day is refused VALIDATION_FAILED
 *    clientTime BEFORE_LAST_EVENT { lastEventAt, lastEventKind, checkOutAt }: said in plain words, en / hi / mr.
 */
import { renderHook } from '@testing-library/react-native';
import { describeError } from '../core/api/errorText';
import { ApiError } from '../core/api/types';
import { getDb, wipeDatabase } from '../core/db/database';
import { createRepositories } from '../core/db/repositories';
import { SqliteCursorStore, SqliteOutboxStore } from '../core/db/sqliteStores';
import { SyncEngine } from '../core/sync/syncEngine';
import type { PushResult, SyncTransport } from '../core/sync/types';
import i18n from '../i18n';
import { useErrorText } from '../ui/hooks';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(8)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

describe('V1: an answer without the record (the person may not read it any more) is settled quietly', () => {
  async function setup(answer: (op: { operationId: string }) => PushResult) {
    await wipeDatabase();
    const repos = createRepositories(getDb);
    const store = new SqliteOutboxStore(getDb);
    const transport: SyncTransport = { push: async (ops) => ops.map(answer), pull: async () => ({ changes: [], nextCursor: 'x', hasMore: false, resetRequired: false }) };
    let n = 0;
    const engine = new SyncEngine({ store, transport, cursors: new SqliteCursorStore(getDb), applier: repos.applier, uuid: () => `v1-${++n}` });
    await repos.applier.applyServerRecord('customer', { id: 'c1', name: 'Moved away', phone: '1', version: 3 });
    return { repos, store, engine };
  }

  it('a conflict without the record: no conflict card, no failure, the copy goes', async () => {
    const { repos, store, engine } = await setup((op) => ({ operationId: op.operationId, status: 'CONFLICT', serverVersion: 5, error: { code: 'CONFLICT', message: 'changed' } }));
    const op = await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { phone: '2' }, baseVersion: 3 });
    const report = await engine.syncNow({ force: true, pull: false });
    expect(report).toMatchObject({ conflicts: 0, failed: 0 });
    expect(await store.get(op.operationId)).toMatchObject({ status: 'SYNCED', resolution: 'SERVER_WON' });
    expect(await engine.counts()).toMatchObject({ pending: 0, failed: 0, conflicts: 0 });
    expect(await repos.customers.get('c1')).toBeNull();
  });

  it('a conflict WITH the record still asks the person', async () => {
    const { store, engine } = await setup((op) => ({ operationId: op.operationId, status: 'CONFLICT', serverVersion: 5, serverRecord: { id: 'c1', name: 'x', version: 5 }, error: { code: 'CONFLICT', message: 'changed' } }));
    const op = await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { phone: '2' }, baseVersion: 3 });
    await engine.syncNow({ force: true, pull: false });
    expect((await store.get(op.operationId))!.status).toBe('CONFLICT');
  });

  it('a replay without the record is done, quietly', async () => {
    const { repos, store, engine } = await setup((op) => ({ operationId: op.operationId, status: 'DUPLICATE_ALREADY_PROCESSED', serverVersion: 4 }));
    const op = await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { phone: '2' }, baseVersion: 3 });
    const report = await engine.syncNow({ force: true, pull: false });
    expect(report).toMatchObject({ conflicts: 0, failed: 0, accepted: 1 });
    expect((await store.get(op.operationId))!.status).toBe('SYNCED');
    expect((await repos.customers.get('c1'))!.version).toBe(4);
  });
});

describe('A2: a check-out earlier than an event already recorded for the day', () => {
  const refusal = (kind: string) =>
    new ApiError('VALIDATION_FAILED', 'The check-out is earlier than an event already recorded for the day', false, {
      issues: [{ path: 'clientTime', code: 'BEFORE_LAST_EVENT', params: { lastEventAt: '2026-12-23T12:30:00.000Z', lastEventKind: kind, checkOutAt: '2026-12-23T12:00:00.000Z' } }],
    } as never);

  it('names the event and both times', () => {
    expect(describeError(refusal('BREAK_START'))).toEqual({ key: 'errors.field.BEFORE_LAST_EVENT_BREAK_START', params: { eventAt: '2026-12-23T12:30:00.000Z', checkOutAt: '2026-12-23T12:00:00.000Z' } });
    expect(describeError(refusal('FIELD_WORK_STARTED')).key).toBe('errors.field.BEFORE_LAST_EVENT_FIELD_WORK_STARTED');
    expect(describeError(refusal('SOMETHING_NEW')).key).toBe('errors.field.BEFORE_LAST_EVENT');
  });

  it.each(['en', 'hi', 'mr'])('%s: plain words with the clock times, never the raw code or an ISO time', async (lang) => {
    await i18n.changeLanguage(lang);
    const { result } = renderHook(() => useErrorText());
    for (const kind of ['BREAK_START', 'BREAK_END', 'FIELD_WORK_STARTED', 'OTHER']) {
      const text = result.current(refusal(kind));
      expect(text).not.toMatch(/BEFORE_LAST_EVENT|T12:|errors\./);
      expect(text).not.toBe(i18n.t('errors.UNKNOWN'));
      expect(text).toMatch(/\d{1,2}:\d{2}/);
    }
    await i18n.changeLanguage('en');
  });
});
