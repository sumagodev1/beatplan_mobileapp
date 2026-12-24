/**
 * Sim run 2 H1: the server sent role JOINT for every visit that was not the viewer's, so a manager's phone counted all
 * team visits as joined. Only my own and really joined (active JOINT participant) visits are mine now — also for rows
 * stored by the earlier build (read from the stored copy). Real SQLite (node:sqlite stand-in), records as pulled.
 */
import { getDb } from '../core/db/database';
import { createRepositories } from '../core/db/repositories';
import { joinedByMe } from '../core/fieldwork/visitWire';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(7)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

const D = '2026-12-23';
const visit = (id: string, userId: string, participants: { userId: string; role: string }[] | undefined, role: string | null) => ({
  entity: 'visit', id, version: 1, deleted: false,
  record: { id, userId, customerId: `c-${id}`, plannedDate: D, sequence: 1, status: 'PLANNED', version: 1, role, ...(participants ? { participants } : {}) },
});

test("a manager's list holds her own and really joined visits; leaving takes the joined one away", async () => {
  await getDb();
  const repos = createRepositories(getDb);
  await repos.applier.applyChanges('visits', [
    visit('own', 'sneha', [{ userId: 'sneha', role: 'PRIMARY' }], 'OWNER'),
    visit('team-1', 'rahul', [{ userId: 'rahul', role: 'PRIMARY' }], 'JOINT'), // what the server sent for every team visit
    visit('team-2', 'amit', [], 'JOINT'),
    visit('joined', 'amit', [{ userId: 'amit', role: 'PRIMARY' }, { userId: 'sneha', role: 'JOINT' }], 'JOINT'),
  ] as never);
  const mine = await repos.visits.listForDate(D, { mine: 'sneha' });
  expect(mine.map((v) => [v.id, v.joint]).sort()).toEqual([['joined', true], ['own', false]]);
  const team = await repos.visits.listForDate(D, { team: 'sneha' });
  expect(team.map((v) => v.id).sort()).toEqual(['team-1', 'team-2']);

  await repos.applier.onAccepted({ operationId: 'l', entity: 'visit', entityId: 'joined', op: 'ACTION', action: 'leave_joint', payload: {} } as never, { operationId: 'l', status: 'ACCEPTED' } as never);
  expect((await repos.visits.listForDate(D, { mine: 'sneha' })).map((v) => v.id)).toEqual(['own']);
});

test('joinedByMe: participants decide; without them the role', () => {
  expect(joinedByMe({ role: 'JOINT', participants: [] }, 'me')).toBe(false);
  expect(joinedByMe({ role: 'JOINT', participants: [{ userId: 'me', name: 'Me', role: 'JOINT' }] }, 'me')).toBe(true);
  expect(joinedByMe({ role: 'JOINT' }, 'me')).toBe(true);
  expect(joinedByMe({ role: 'OWNER' }, 'me')).toBe(false);
});

test("sim run 2 L8: a team visit whose customer is not on this phone uses the name the visit carries; none → null (the screen says so)", async () => {
  const repos = createRepositories(getDb);
  const v = (id: string, extra: Record<string, unknown>) => ({ entity: 'visit', id, version: 1, deleted: false, record: { id, userId: 'amit', customerId: `nowhere-${id}`, plannedDate: D, sequence: 2, status: 'PLANNED', version: 1, ...extra } });
  await repos.applier.applyChanges('visits', [v('named', { customerName: 'Up2 Kirana' }), v('nested', { customer: { name: 'T2 Alpha' } }), v('bare', {})] as never);
  const rows = await repos.visits.listForDate(D, { team: 'sneha' });
  const byId = Object.fromEntries(rows.map((r) => [r.id, r.customerName]));
  expect(byId).toMatchObject({ named: 'Up2 Kirana', nested: 'T2 Alpha', bare: null });
});
