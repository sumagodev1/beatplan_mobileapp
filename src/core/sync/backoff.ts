/** Exponential backoff with cap and optional jitter. attempt starts at 1. */
export function backoffDelayMs(attempt: number, opts: { baseMs?: number; maxMs?: number; jitter?: () => number } = {}): number {
  const base = opts.baseMs ?? 2_000;
  const max = opts.maxMs ?? 15 * 60_000;
  const exp = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
  const jitter = opts.jitter ? opts.jitter() : Math.random();
  // Full-jitter between 50% and 100% of the delay to avoid thundering herd after network returns.
  return Math.round(exp * (0.5 + 0.5 * jitter));
}
