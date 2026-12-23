/**
 * Phase 7 mobile-tester fixes (simulator run 2026-12-17):
 * - an unplanned visit comes back from the server with `sequence: 0` — it has no stop, never "Stop 0";
 * - a customer edit's Sync card is titled with the customer's name (the payload carries only changed fields), also
 *   after the customer left the phone (§11.8.7 tombstone keeps the name with the issue).
 */
import { createRepositories, visitFromRow } from '../core/db/repositories';
import { CUSTOMER_LEFT_SCOPE } from '../core/sync/types';
import { collectParts } from '../core/orgFormat';
import { conflictValue, opTitle, type OpTitleDeps } from '../ui/syncGroups';

const row = (sequence: unknown) => ({ id: 'v-1', customer_id: 'c-1', planned_date: '2026-12-17', sequence, status: 'UNPLANNED' });

describe('visit stop number', () => {
  it('0, negative or missing means no stop; 1 and up are kept', () => {
    expect(visitFromRow(row(0)).sequence).toBeNull();
    expect(visitFromRow(row(-1)).sequence).toBeNull();
    expect(visitFromRow(row(null)).sequence).toBeNull();
    expect(visitFromRow(row(1)).sequence).toBe(1);
    expect(visitFromRow(row('4')).sequence).toBe(4);
  });

  it('a pulled server record with sequence 0 is stored without a stop', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const fake = {
      withTransactionAsync: async (fn: () => Promise<void>) => fn(),
      runAsync: async (sql: string, params: unknown[] = []) => void calls.push({ sql, params }),
      getFirstAsync: async () => ({ n: 0 }),
      getAllAsync: async () => [],
    };
    const repos = createRepositories(async () => fake as never);
    await repos.applier.applyChanges('visits', [
      { entity: 'visit', id: 'v-9', version: 1, deleted: false, record: { id: 'v-9', customerId: 'c-1', plannedDate: '2026-12-17', sequence: 0, status: 'UNPLANNED' } },
    ]);
    const insert = calls.find((c) => c.sql.includes('INSERT INTO visits'));
    expect(insert).toBeDefined();
    expect(insert!.params[3]).toBeNull();
  });
});

const deps: OpTitleDeps = {
  statusLabel: (c) => `state:${String(c)}`,
  opLabel: 'Updated',
  entityLabel: 'Outlet',
  date: '17 Dec',
  t: (k, o) => `${k}|${JSON.stringify(o ?? {})}`,
};

describe('Sync card title of a customer edit', () => {
  const edit = { entity: 'customer' as const, op: 'UPDATE' as const, action: null, payload: { address: 'Shop 5' } };
  it('uses the name stored on the phone', () => {
    expect(opTitle(edit, { ...deps, recordName: 'Laxmi Traders' })).toBe('Laxmi Traders');
  });
  it('uses the name kept with a left-scope issue when the row is gone', () => {
    expect(opTitle({ ...edit, lastErrorDetails: { reason: CUSTOMER_LEFT_SCOPE.reason, name: 'Laxmi Traders' } }, { ...deps, recordName: null })).toBe('Laxmi Traders');
  });
  it('a name in the payload still wins; without any name it falls back to entity and day', () => {
    expect(opTitle({ ...edit, payload: { name: 'New name' } }, { ...deps, recordName: 'Old name' })).toBe('New name');
    expect(opTitle(edit, deps)).toBe('sync.opTitle.record|{"entity":"Outlet","date":"17 Dec"}');
  });
});

describe('§11.8.7 tombstone keeps the customer name with the issue', () => {
  it('reads the name before deleting and stores it in the error details', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const fake = {
      withTransactionAsync: async (fn: () => Promise<void>) => fn(),
      runAsync: async (sql: string, params: unknown[] = []) => void calls.push({ sql, params }),
      getFirstAsync: async (sql: string) => (sql.startsWith('SELECT name FROM customers') ? { name: 'Laxmi Traders' } : sql.includes('sync_cursors') ? null : { n: 1 }),
      getAllAsync: async () => [],
    };
    const repos = createRepositories(async () => fake as never);
    await repos.applier.applyChanges('customers', [{ entity: 'customer', id: 'c-3', version: 4, deleted: true }]);
    expect(calls[0]).toEqual({ sql: 'DELETE FROM customers WHERE id = ?', params: ['c-3'] });
    expect(JSON.parse(String(calls[1]!.params[2]))).toEqual({ reason: CUSTOMER_LEFT_SCOPE.reason, name: 'Laxmi Traders' });
  });
});

describe('a customer back in scope after a tombstone (unsent edits kept as Sync issues)', () => {
  const record = { id: 'c-3', name: 'Gurukrupa Bakers', version: 6, customData: {}, contacts: [] };
  const run = async (onPhone: boolean) => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const fake = {
      withTransactionAsync: async (fn: () => Promise<void>) => fn(),
      runAsync: async (sql: string, params: unknown[] = []) => void calls.push({ sql, params }),
      getFirstAsync: async (sql: string) => (sql.startsWith('SELECT 1 AS x FROM customers') ? (onPhone ? { x: 1 } : null) : { n: 1 }),
      getAllAsync: async () => [],
    };
    const repos = createRepositories(async () => fake as never);
    await repos.applier.applyChanges('customers', [{ entity: 'customer', id: 'c-3', version: 6, deleted: false, record }]);
    return calls.some((c) => c.sql.includes('INSERT INTO customers'));
  };
  it('is stored again when the phone has no copy, even with failed ops on it', async () => {
    expect(await run(false)).toBe(true);
  });
  it('a local copy with pending edits is still protected (the push decides)', async () => {
    expect(await run(true)).toBe(false);
  });
});

describe('Conflict Manager values', () => {
  const label = (c: unknown) => `state:${String(c)}`;
  it('a customer edit shows the changed fields of each copy, not the status code', () => {
    const mine = { address: 'Shop 21 (edit)' };
    expect(conflictValue('customer', mine, { address: 'Shop 21', status: 'ACTIVE' }, label)).toBe('Shop 21');
    expect(conflictValue('customer', mine, mine, label)).toBe('Shop 21 (edit)');
    expect(conflictValue('customer', { phone: '98', city: null, contacts: [] }, { phone: '97' }, label)).toBe('97 · —');
  });
  it('visits keep notes, then the workflow state', () => {
    expect(conflictValue('visit', { notes: 'x' }, { notes: 'server note', status: 'DONE' }, label)).toBe('server note');
    expect(conflictValue('visit', { status: 'DONE' }, { status: 'PLANNED' }, label)).toBe('state:PLANNED');
  });
});

describe('Hindi dates on Hermes (year labelled as a second month)', () => {
  const hermesHi = [
    { type: 'weekday', value: 'गुरु' }, { type: 'literal', value: ',' }, { type: 'literal', value: ' ' }, { type: 'day', value: '17' },
    { type: 'literal', value: ' ' }, { type: 'month', value: 'दिस' }, { type: 'literal', value: '॰' }, { type: 'literal', value: ' ' }, { type: 'month', value: '2026' },
  ];
  it('keeps the month name (with its abbreviation mark) and reads the trailing number as the year', () => {
    expect(collectParts(hermesHi)).toMatchObject({ weekday: 'गुरु', day: '17', month: 'दिस॰', year: '2026' });
  });
  it('a trailing empty month part never wipes the month', () => {
    expect(collectParts([{ type: 'day', value: '17' }, { type: 'month', value: 'दिस' }, { type: 'literal', value: '॰' }, { type: 'month', value: '' }]).month).toBe('दिस॰');
  });
  it('well-formed parts (Marathi, English) are unchanged', () => {
    expect(collectParts([{ type: 'weekday', value: 'गुरु' }, { type: 'literal', value: ', ' }, { type: 'day', value: '१७' }, { type: 'literal', value: ', ' }, { type: 'month', value: 'डिसें' }, { type: 'literal', value: ' ' }, { type: 'year', value: '२०२६' }]))
      .toMatchObject({ day: '१७', month: 'डिसें', year: '२०२६' });
    expect(collectParts([{ type: 'weekday', value: 'Thu' }, { type: 'literal', value: ', ' }, { type: 'day', value: '17' }, { type: 'literal', value: ' ' }, { type: 'month', value: 'Dec' }]))
      .toMatchObject({ weekday: 'Thu', day: '17', month: 'Dec', year: '' });
  });
});
