/**
 * Test-only stand-in for `expo-sqlite` backed by Node's built-in SQLite (`node:sqlite`, Node ≥ 22.13). It runs the
 * app's real SQL (migrations, stores, transactions) in Jest:
 *   jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
 * Every call yields to the event loop first (like the native bridge), so two async flows interleave as they do on a
 * phone. `withTransactionAsync` is copied from expo-sqlite (BEGIN / task / COMMIT, ROLLBACK on error) — it is NOT
 * exclusive, which is what the app's transaction mutex (review H6) has to cover.
 */
type Row = Record<string, unknown>;
type Bindable = string | number | null | bigint | Uint8Array;
interface Statement {
  run(...p: Bindable[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...p: Bindable[]): Row | undefined;
  all(...p: Bindable[]): Row[];
}
interface NodeDb {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  close(): void;
}

function norm(v: unknown): Bindable {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'bigint' || v instanceof Uint8Array) return v;
  return String(v);
}
function params(args: unknown[]): Bindable[] {
  if (args.length === 1 && Array.isArray(args[0])) return (args[0] as unknown[]).map(norm);
  return args.map(norm);
}
const tick = () => new Promise<void>((r) => setImmediate(r));
const plain = (r: Row | undefined) => (r ? { ...r } : null);

export class FakeSQLiteDatabase {
  closed = false;
  /** Every statement in order (tests can assert on BEGIN / COMMIT / ROLLBACK). */
  readonly log: string[] = [];
  constructor(readonly name: string, readonly raw: NodeDb) {}
  private check() {
    if (this.closed) throw new Error('database closed');
  }
  async execAsync(sql: string): Promise<void> {
    await tick();
    this.check();
    this.log.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
    this.raw.exec(sql);
  }
  async runAsync(sql: string, ...args: unknown[]) {
    await tick();
    this.check();
    this.log.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
    const r = this.raw.prepare(sql).run(...params(args));
    return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
  }
  async getFirstAsync<T>(sql: string, ...args: unknown[]): Promise<T | null> {
    await tick();
    this.check();
    return plain(this.raw.prepare(sql).get(...params(args))) as T | null;
  }
  async getAllAsync<T>(sql: string, ...args: unknown[]): Promise<T[]> {
    await tick();
    this.check();
    return this.raw.prepare(sql).all(...params(args)).map((r) => ({ ...r })) as T[];
  }
  // Same body as expo-sqlite's SQLiteDatabase.withTransactionAsync.
  async withTransactionAsync(task: () => Promise<void>): Promise<void> {
    try {
      await this.execAsync('BEGIN');
      await task();
      await this.execAsync('COMMIT');
    } catch (e) {
      try {
        await this.execAsync('ROLLBACK');
      } catch {
        // already rolled back
      }
      throw e;
    }
  }
  async closeAsync(): Promise<void> {
    // The data stays (a file on the phone); only this handle stops working.
    this.closed = true;
  }
}

export interface NodeSqliteModule {
  openDatabaseAsync: (name: string) => Promise<FakeSQLiteDatabase>;
  deleteDatabaseAsync: (name: string) => Promise<void>;
  /** Test helpers. */
  __opened: FakeSQLiteDatabase[];
  __reset: () => void;
}

/** One in-memory database per name, kept until deleteDatabaseAsync / __reset (like a file on the phone). */
export function createNodeSqliteModule(): NodeSqliteModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (path: string) => NodeDb };
  const files = new Map<string, NodeDb>();
  const mod: NodeSqliteModule = {
    __opened: [],
    async openDatabaseAsync(name: string) {
      await tick();
      let raw = files.get(name);
      if (!raw) {
        raw = new DatabaseSync(':memory:');
        files.set(name, raw);
      }
      const db = new FakeSQLiteDatabase(name, raw);
      mod.__opened.push(db);
      return db;
    },
    async deleteDatabaseAsync(name: string) {
      await tick();
      const raw = files.get(name);
      files.delete(name);
      try {
        raw?.close();
      } catch {
        // closed already
      }
    },
    __reset() {
      for (const raw of files.values()) {
        try {
          raw.close();
        } catch {
          // closed already
        }
      }
      files.clear();
      mod.__opened.length = 0;
    },
  };
  return mod;
}
