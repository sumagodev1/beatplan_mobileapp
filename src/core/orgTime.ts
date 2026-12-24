/**
 * The organization's calendar day (PHASE6_CONTRACT §11.8.1 / §11.9.4): the server evaluates form `today`,
 * `daysBetween`, date bounds and `today`-based conditions in the TENANT time zone, so the phone must too — never the
 * device date (travel, a phone set to another zone, an org outside IST, the 00:00–05:30 IST window against UTC).
 *
 * The time zone is read through one adapter (`orgTimeZone`): bootstrap `tenant.timezone` (also accepted as
 * `timeZone`), else `/auth/me` `tenant.timezone`, else DEFAULT_ORG_TIME_ZONE (the server's Tenant.timezone default,
 * DECISIONS_LOG 2026-12-16). An unknown / invalid zone also falls back to the default. Pure module: unit-tested.
 */

/** Server default of Tenant.timezone (prisma schema) and the documented fallback when a payload lacks the field. */
export const DEFAULT_ORG_TIME_ZONE = 'Asia/Kolkata';

type WithTenantZone = { tenant?: { timezone?: unknown; timeZone?: unknown } | null } | null | undefined;

function zoneOf(src: WithTenantZone): string | null {
  const v = src?.tenant?.timezone ?? src?.tenant?.timeZone;
  return typeof v === 'string' && v.trim() && isValidTimeZone(v.trim()) ? v.trim() : null;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0);
    return true;
  } catch {
    return false;
  }
}

/** The tenant time zone: bootstrap first, then /auth/me, then the documented default. */
export function orgTimeZone(bootstrap: WithTenantZone, me?: WithTenantZone): string {
  return zoneOf(bootstrap) ?? zoneOf(me) ?? DEFAULT_ORG_TIME_ZONE;
}

/** Fixed offsets (minutes) used only when the runtime has no time-zone data for Intl (never for other zones). */
const FIXED_OFFSETS: Record<string, number> = { 'Asia/Kolkata': 330, 'Asia/Calcutta': 330, UTC: 0, 'Etc/UTC': 0 };

const pad = (n: number) => String(n).padStart(2, '0');

/** `YYYY-MM-DD` of `now` in the organization's time zone. */
export function orgDayOf(timeZone: string, now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    const day = `${get('year')}-${get('month')}-${get('day')}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  } catch {
    // runtime without time-zone data: fixed offset below
  }
  const offset = FIXED_OFFSETS[timeZone] ?? FIXED_OFFSETS[DEFAULT_ORG_TIME_ZONE]!;
  const d = new Date(now.getTime() + offset * 60_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** `date` + `HH:MM` in the organization's time zone → ISO instant (what the server stores). */
export function zonedInstant(date: string, hhmm: string, timeZone: string): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  const guess = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), h, m);
  // Offset of the zone at a moment (Intl; no tz database of our own).
  try {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    const offsetAt = (ms: number) => {
      const parts = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
      return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute)) - ms;
    };
    // Review of 7eb7d14 (9): the offset in force at the wall time itself, not at the guess — they differ on a
    // daylight-saving day (New York 2026-03-08 03:00 was 04:00). The offsets a day before and after are the only two
    // candidates (a zone changes at most once in two days): one that gives the wall time back is taken (the earlier
    // instant for the hour autumn repeats); a wall time the change skips (02:30 that spring morning) moves forward.
    const times = [...new Set([offsetAt(guess - 86_400_000), offsetAt(guess + 86_400_000)])].map((o) => ({ o, at: guess - o }));
    const exact = times.filter((c) => offsetAt(c.at) === c.o).map((c) => c.at);
    const at = exact.length ? Math.min(...exact) : Math.max(...times.map((c) => c.at));
    return new Date(at).toISOString();
  } catch {
    return new Date(guess).toISOString();
  }
}

/** ISO instant → `{ date: YYYY-MM-DD, time: HH:MM }` on the organization's clock (inverse of zonedInstant). */
export function zonedParts(iso: string, timeZone: string): { date: string; time: string } | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  try {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
        .formatToParts(new Date(ms))
        .map((x) => [x.type, x.value]),
    );
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${String(Number(p.hour) % 24).padStart(2, '0')}:${p.minute}` };
  } catch {
    const d = new Date(ms).toISOString();
    return { date: d.slice(0, 10), time: d.slice(11, 16) };
  }
}
