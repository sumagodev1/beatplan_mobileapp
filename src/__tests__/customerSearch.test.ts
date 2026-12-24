/**
 * Requirements audit: the customer list search (repos.customers.list) on the real migrations — name, code, address and
 * phone (as typed, with spaces, +91, dashes), special characters taken literally (% _ \ ' " and Devanagari), and
 * 10,000 customers (answer capped at 500, in name order, quickly).
 */
import { getDb, wipeDatabase } from '../core/db/database';
import { createRepositories } from '../core/db/repositories';
import type { Customer } from '../core/db/models';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(5)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

const repos = createRepositories(getDb);
const cust = (id: string, name: string, more: Partial<Customer> = {}): Customer =>
  ({ id, code: null, name, phone: null, category: null, address: null, lat: null, lng: null, version: 1, ...more }) as Customer;
const names = async (q: string) => (await repos.customers.list(q)).map((c) => c.name);

describe('customer search', () => {
  beforeAll(async () => {
    await wipeDatabase();
    const all = [
      cust('1', 'Ganesh Kirana', { code: 'C-001', phone: '+91 98765 43210', address: 'Shop 4, College Road, Nashik' }),
      cust('2', 'Om Sai Traders', { code: 'C-002', phone: '9822012345', address: 'MG Road, Pune 411001' }),
      cust('3', '50% Discount Store', { code: 'C_003', phone: '020-2567-8901', address: 'Lane 5_B, Camp' }),
      cust('4', "D'Souza & Sons", { code: 'C-004', address: 'Flat "A", Bandra\\West' }),
      cust('5', 'श्री गणेश किराणा', { code: 'C-005', phone: '07588012345', address: 'गंगापूर रोड, नाशिक' }),
      cust('6', 'Five Percent Mart', { code: 'C-006', address: 'Near 50 Bus Stop' }),
    ];
    for (const c of all) await repos.customers.upsert(c);
  });

  it('finds by name, code and address, any case', async () => {
    expect(await names('ganesh')).toEqual(['Ganesh Kirana']);
    expect(await names('c-002')).toEqual(['Om Sai Traders']);
    expect(await names('college road')).toEqual(['Ganesh Kirana']);
    expect(await names('411001')).toEqual(['Om Sai Traders']);
    expect(await names('  pune  ')).toEqual(['Om Sai Traders']);
  });

  it('finds by phone as it is typed: digits, spaces, +91, dashes, part of the number', async () => {
    expect(await names('9876543210')).toEqual(['Ganesh Kirana']);
    expect(await names('98765 43210')).toEqual(['Ganesh Kirana']);
    expect(await names('+91 9876543210')).toEqual(['Ganesh Kirana']);
    expect(await names('43210')).toEqual(['Ganesh Kirana']);
    expect(await names('020 2567 8901')).toEqual(['50% Discount Store']);
    expect(await names('2567-8901')).toEqual(['50% Discount Store']);
    expect(await names('7588012345')).toEqual(['श्री गणेश किराणा']);
  });

  it('takes special characters literally (% _ \\ quotes) and finds Devanagari', async () => {
    expect(await names('50%')).toEqual(['50% Discount Store']);
    expect(await names('%')).toEqual(['50% Discount Store']);
    expect(await names('C_0')).toEqual(['50% Discount Store']);
    expect(await names('5_b')).toEqual(['50% Discount Store']);
    expect(await names("d'souza")).toEqual(["D'Souza & Sons"]);
    expect(await names('"a"')).toEqual(["D'Souza & Sons"]);
    expect(await names('bandra\\west')).toEqual(["D'Souza & Sons"]);
    expect(await names('गणेश')).toEqual(['श्री गणेश किराणा']);
    expect(await names('नाशिक')).toEqual(['श्री गणेश किराणा']);
    expect(await names('&')).toEqual(["D'Souza & Sons"]);
  });

  it('an empty search lists everyone in name order; nothing found is an empty list', async () => {
    expect(await names('')).toHaveLength(6);
    expect(await names('zzz-not-there')).toEqual([]);
  });

  it('10,000 customers: capped at 500 in name order, a phone part and an address found quickly', async () => {
    await wipeDatabase();
    const db = await getDb();
    await db.withTransactionAsync(async () => {
      for (let i = 0; i < 10_000; i++) {
        const n = String(i).padStart(5, '0');
        await repos.customers.upsert(cust(`k${n}`, `Shop ${n}`, { code: `K${n}`, phone: `98${String(i).padStart(8, '0')}`, address: `Road ${i % 97}, Ward ${n}` }));
      }
    });
    const t0 = Date.now();
    const all = await repos.customers.list('');
    expect(all).toHaveLength(500);
    expect(all[0]!.name).toBe('Shop 00000');
    expect(await names('98 0000 4321')).toEqual(['Shop 04321']);
    expect(await names('ward 09999')).toEqual(['Shop 09999']);
    expect(await repos.customers.list('road 13,')).toHaveLength(Array.from({ length: 10_000 }, (_, i) => i).filter((i) => i % 97 === 13).length);
    expect(Date.now() - t0).toBeLessThan(3000);
  }, 60_000);
});
