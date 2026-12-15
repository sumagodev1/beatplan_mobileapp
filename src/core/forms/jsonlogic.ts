/**
 * Safe JSONLogic subset (PHASE6_CONTRACT §0). Interim client implementation used until the shared engine from
 * beatplan_back/packages/form-engine is vendored by `npm run gen:api`. No eval, no prototype access, depth and node
 * limits; unknown operators throw UnsupportedOperatorError (the server rejects them at save time, so a published
 * schema never contains one — the renderer treats a throw as "condition false").
 */
export const MAX_DEPTH = 20;
export const MAX_NODES = 500;

export const OPERATORS = [
  'var', 'missing', '==', '!=', '===', '!==', '>', '>=', '<', '<=', 'and', 'or', '!', '!!', 'if', 'in', '+', '-', '*', '/',
  '%', 'min', 'max', 'cat', 'substr', 'merge', 'some', 'all', 'none', 'today', 'daysBetween',
] as const;

export class UnsupportedOperatorError extends Error {
  readonly code = 'UNSUPPORTED_OPERATOR';
  constructor(public readonly operator: string, public readonly path: string) {
    super(`Unsupported operator ${operator} at ${path}`);
  }
}
export class LogicLimitError extends Error {
  readonly code = 'LOGIC_LIMIT';
}

type Data = Record<string, unknown>;
type Ctx = { today?: string; nodes: number };

const isLogic = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 1;

export function truthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  return !!v;
}

function getVar(data: unknown, path: unknown, fallback: unknown): unknown {
  if (path === null || path === undefined || path === '') return data;
  const parts = String(path).split('.');
  let cur: unknown = data;
  for (const p of parts) {
    if (p === '__proto__' || p === 'constructor' || p === 'prototype') return fallback;
    if (cur === null || cur === undefined || typeof cur !== 'object') return fallback;
    if (!Object.prototype.hasOwnProperty.call(cur, p)) return fallback;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur === undefined ? fallback : cur;
}

const num = (v: unknown) => (typeof v === 'number' ? v : Number(v));
/** Loose equality as in JSONLogic (== / !=), without object coercion surprises. */
function looseEq(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return (a ?? null) === (b ?? null);
  if (typeof a === 'boolean' || typeof b === 'boolean') return num(a) === num(b);
  if (typeof a === 'number' || typeof b === 'number') return num(a) === num(b);
  return String(a) === String(b);
}

function dayNumber(v: unknown): number | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  const t = Date.UTC(Number(v.slice(0, 4)), Number(v.slice(5, 7)) - 1, Number(v.slice(8, 10)));
  return Number.isNaN(t) ? null : Math.round(t / 86_400_000);
}

function run(logic: unknown, data: Data, ctx: Ctx, depth: number, path: string): unknown {
  if (++ctx.nodes > MAX_NODES) throw new LogicLimitError('Too many nodes');
  if (depth > MAX_DEPTH) throw new LogicLimitError('Too deep');
  if (Array.isArray(logic)) return logic.map((l, i) => run(l, data, ctx, depth + 1, `${path}/${i}`));
  if (!isLogic(logic)) return logic;
  const op = Object.keys(logic)[0]!;
  const rawArgs = (logic as Record<string, unknown>)[op];
  const args: unknown[] = Array.isArray(rawArgs) ? rawArgs : [rawArgs];
  const p = `${path}/${op}`;
  const ev = (i: number) => run(args[i], data, ctx, depth + 1, `${p}/${i}`);
  const all = () => args.map((_, i) => ev(i));
  switch (op) {
    case 'var': {
      const [name, fallback] = all();
      return getVar(data, name, fallback ?? null);
    }
    case 'missing': {
      const keys = all().flat();
      return keys.filter((k) => {
        const v = getVar(data, k, null);
        return v === null || v === '' || (Array.isArray(v) && v.length === 0);
      });
    }
    case '==': return looseEq(ev(0), ev(1));
    case '!=': return !looseEq(ev(0), ev(1));
    case '===': return ev(0) === ev(1);
    case '!==': return ev(0) !== ev(1);
    case '>': return num(ev(0)) > num(ev(1));
    case '>=': return num(ev(0)) >= num(ev(1));
    case '<': {
      const a = num(ev(0));
      const b = num(ev(1));
      return args.length === 3 ? a < b && b < num(ev(2)) : a < b;
    }
    case '<=': {
      const a = num(ev(0));
      const b = num(ev(1));
      return args.length === 3 ? a <= b && b <= num(ev(2)) : a <= b;
    }
    case 'and': {
      let last: unknown = true;
      for (let i = 0; i < args.length; i++) {
        last = ev(i);
        if (!truthy(last)) return last;
      }
      return last;
    }
    case 'or': {
      let last: unknown = false;
      for (let i = 0; i < args.length; i++) {
        last = ev(i);
        if (truthy(last)) return last;
      }
      return last;
    }
    case '!': return !truthy(ev(0));
    case '!!': return truthy(ev(0));
    case 'if': {
      let i = 0;
      for (; i + 1 < args.length; i += 2) if (truthy(ev(i))) return ev(i + 1);
      return i < args.length ? ev(i) : null;
    }
    case 'in': {
      const [needle, hay] = all();
      if (Array.isArray(hay)) return hay.some((h) => looseEq(h, needle));
      if (typeof hay === 'string') return hay.includes(String(needle));
      return false;
    }
    case '+': return all().reduce<number>((s, v) => s + num(v), 0);
    case '*': return all().reduce<number>((s, v) => s * num(v), 1);
    case '-': {
      const v = all();
      return v.length === 1 ? -num(v[0]) : num(v[0]) - num(v[1]);
    }
    case '/': return num(ev(0)) / num(ev(1));
    case '%': return num(ev(0)) % num(ev(1));
    case 'min': {
      const v = all().map(num);
      return v.length ? Math.min(...v) : null;
    }
    case 'max': {
      const v = all().map(num);
      return v.length ? Math.max(...v) : null;
    }
    case 'cat': return all().map((v) => (v === null || v === undefined ? '' : String(v))).join('');
    case 'substr': {
      const [s, start, len] = all();
      const str = String(s ?? '');
      const st = num(start);
      const from = st < 0 ? Math.max(0, str.length + st) : st;
      if (len === undefined) return str.slice(from);
      const l = num(len);
      return l < 0 ? str.slice(from, str.length + l) : str.slice(from, from + l);
    }
    case 'merge': return all().flatMap((v) => (Array.isArray(v) ? v : [v]));
    case 'some':
    case 'all':
    case 'none': {
      const arr = ev(0);
      const list = Array.isArray(arr) ? arr : [];
      const test = (item: unknown) => truthy(run(args[1], (item && typeof item === 'object' ? item : { '': item }) as Data, ctx, depth + 1, `${p}/1`));
      if (op === 'all') return list.length > 0 && list.every(test);
      if (op === 'some') return list.some(test);
      return !list.some(test);
    }
    case 'today': return ctx.today ?? new Date().toISOString().slice(0, 10);
    case 'daysBetween': {
      const a = dayNumber(ev(0));
      const b = dayNumber(ev(1));
      return a === null || b === null ? null : b - a;
    }
    default:
      throw new UnsupportedOperatorError(op, p);
  }
}

/** Evaluates `logic` over `data`. Throws on unsupported operators / limits. */
export function applyLogic(logic: unknown, data: Data, opts: { today?: string } = {}): unknown {
  return run(logic, data, { today: opts.today, nodes: 0 }, 0, '');
}

/** Same as applyLogic but a failing expression counts as `fallback` (renderer conditions). */
export function safeLogic(logic: unknown, data: Data, fallback: unknown, opts: { today?: string } = {}): unknown {
  try {
    return applyLogic(logic, data, opts);
  } catch {
    return fallback;
  }
}
