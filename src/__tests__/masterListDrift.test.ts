/**
 * Master list drift guard (PHASE7 UI review H4): every master list key the phone reads must exist in the backend seed
 * (beatplan_back/prisma/seed-masters.ts), and so must every list key of the mock data — otherwise the mock passes while
 * the real API never fills the chooser / label (the `customer_priority` vs `priority` bug).
 *
 * Checked: the MASTER_LIST constants, the mock's demoMasters list keys, and any string literal still passed to a
 * master read (`labelOf / options / values / masters.list('…')`, `listKey === '…'`) anywhere under src/.
 * Skipped with a message when the backend checkout is not next to this repo (same rule as contractDrift.test.ts).
 */
import { MASTER_LIST } from '../core/masterLists';
import { demoMasters } from '../core/api/mockData';

declare const __dirname: string;
declare const process: { env: Record<string, string | undefined> };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('fs') as {
  existsSync(p: string): boolean;
  readFileSync(p: string, enc: 'utf8'): string;
  readdirSync(p: string, o: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
};
const BACK = process.env.BEATPLAN_BACK_DIR ?? `${__dirname}/../../../beatplan_back`;
const SEED = `${BACK}/prisma/seed-masters.ts`;
const available = fs.existsSync(SEED);
const d = available ? describe : describe.skip;
if (!available) console.warn(`[master-drift] SKIPPED: ${SEED} not found (backend checkout missing)`);

/** List keys of the seed: `key: '…'` at the start of a line (the terminology catalogue uses inline `{ key: … }`). */
function seedKeys(): Set<string> {
  const src = fs.readFileSync(SEED, 'utf8');
  return new Set([...src.matchAll(/^\s+key:\s*'([a-z0-9_]+)'/gm)].map((m) => m[1]!));
}

/** Master list keys passed as string literals to master reads anywhere in src/ (should be none — use MASTER_LIST). */
function literalReads(): { file: string; key: string }[] {
  const out: { file: string; key: string }[] = [];
  const re = /(?:\b(?:labelOf|options|values|opt)\(\s*'([a-z_]+)'|masters\.list\(\s*'([a-z_]+)'|listKey\s*===\s*'([a-z_]+)')/g;
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== '__tests__' && e.name !== 'node_modules') walk(p);
      } else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.generated.ts') && e.name !== 'generated.ts') {
        for (const m of fs.readFileSync(p, 'utf8').matchAll(re)) out.push({ file: p, key: (m[1] ?? m[2] ?? m[3])! });
      }
    }
  };
  walk(`${__dirname}/..`);
  return out;
}

d('master list keys match the backend seed', () => {
  it('every MASTER_LIST key exists in seed-masters.ts', () => {
    const keys = seedKeys();
    expect(keys.size).toBeGreaterThan(10);
    expect(Object.values(MASTER_LIST).filter((k) => !keys.has(k))).toEqual([]);
  });

  it('the priority list is `priority` (review H4)', () => {
    expect(seedKeys().has('priority')).toBe(true);
    expect(MASTER_LIST.priority).toBe('priority');
  });

  it('every list key of the mock data exists in the seed', () => {
    const keys = seedKeys();
    expect([...new Set(demoMasters.map((m) => m.listKey))].filter((k) => !keys.has(k))).toEqual([]);
  });

  it('no master read uses an unknown literal key', () => {
    const keys = seedKeys();
    expect(literalReads().filter((r) => !keys.has(r.key))).toEqual([]);
  });
});
