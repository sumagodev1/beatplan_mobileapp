/**
 * Review 2 #11: the server auto-closed a day while the phone held only dead work on it (a refused break, a check-out
 * the server answered with its closed day). The pulled closed copy replaces the local open one, so the next check-in
 * is not refused OPEN_DAY_EXISTS. Work the server may still take keeps the local copy. Real SQLite (node:sqlite).
 */
import { getDb } from '../core/db/database';
import { createRepositories } from '../core/db/repositories';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(7)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

const closed = (id: string) => ({
  entity: 'attendance', id, version: 3, deleted: false,
  record: { id, userId: 'me', date: '2026-12-22', checkInAt: '2026-12-22T03:00:00.000Z', checkOutAt: '2026-12-22T18:29:00.000Z', autoCheckedOut: true, version: 3 },
});

test('a closed server day replaces the open local one when only final refusals / closed-day answers wait on it', async () => {
  const db = await getDb();
  const repos = createRepositories(getDb);
  let seq = 0;
  const day = async (id: string) =>
    db.runAsync("INSERT INTO attendance (id, user_id, date, check_in_at, version, updated_at, data) VALUES (?, 'me', '2026-12-22', '2026-12-22T03:00:00.000Z', 1, 1, '{}')", [id]);
  const op = async (entityId: string, o: { op: string; action?: string; status: string; code?: string; message?: string; server?: object }) =>
    db.runAsync(
      'INSERT INTO outbox (operation_id, seq, entity, entity_id, op, action, payload, status, last_error_code, last_error_message, server_record, client_time, created_at, updated_at) VALUES (?, ?, \'attendance\', ?, ?, ?, \'{}\', ?, ?, ?, ?, \'x\', 1, 1)',
      [`op-${++seq}`, seq, entityId, o.op, o.action ?? null, o.status, o.code ?? null, o.message ?? null, o.server ? JSON.stringify(o.server) : null],
    );
  const checkOut = async (id: string) => (await db.getFirstAsync<{ check_out_at: string | null }>('SELECT check_out_at FROM attendance WHERE id = ?', [id]))!.check_out_at;

  await day('refused-break');
  await op('refused-break', { op: 'ACTION', action: 'break_start', status: 'FAILED', code: 'VALIDATION_FAILED' });
  await day('closed-answer');
  await op('closed-answer', { op: 'UPDATE', status: 'CONFLICT', server: { id: 'closed-answer', checkOutAt: '2026-12-22T18:29:00.000Z', autoCheckedOut: true, version: 3 } });
  await day('still-sendable');
  await op('still-sendable', { op: 'ACTION', action: 'break_end', status: 'QUEUED' });
  await day('retryable');
  await op('retryable', { op: 'ACTION', action: 'break_end', status: 'FAILED', code: 'NETWORK_ERROR' });

  await repos.applier.applyChanges('attendance', [closed('refused-break'), closed('closed-answer'), closed('still-sendable'), closed('retryable')] as never);

  expect(await checkOut('refused-break')).toBe('2026-12-22T18:29:00.000Z');
  expect(await checkOut('closed-answer')).toBe('2026-12-22T18:29:00.000Z');
  // work the server may still take: the local copy stays (the push decides)
  expect(await checkOut('still-sendable')).toBeNull();
  expect(await checkOut('retryable')).toBeNull();
  // the refusals stay visible under Sync
  expect((await db.getAllAsync('SELECT operation_id FROM outbox')).length).toBe(4);
  expect((await repos.attendance.openDay('2026-12-23', 'me'))?.id).not.toBe('refused-break');
});
