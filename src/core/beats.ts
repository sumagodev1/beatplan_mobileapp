/**
 * Assigned beats on the phone (PHASE7_CONTRACT §5 / §8): pulled dataset `beats` (records of entity `beat`), read-only
 * in Phase 7. The server sends the beats assigned to the signed-in user (directly or through a team) with the customer
 * sequence; the phone filters by day (preferred days) and by the assignment's effective dates. Pure (unit-tested).
 */
import { z } from 'zod';
import { WEEKDAYS, weekdayOf, type Weekday } from './calendar';

const weekday = z.preprocess((v) => (typeof v === 'string' ? v.slice(0, 3).toUpperCase() : v), z.enum(WEEKDAYS));
const isoDate = z.preprocess((v) => (typeof v === 'string' ? v.slice(0, 10) : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/));

export const beatRecordSchema = z.object({
  id: z.string(),
  code: z.string().nullish().transform((v) => v ?? null),
  name: z.string(),
  territoryNodeId: z.string().nullish().transform((v) => v ?? null),
  territoryName: z.string().nullish().transform((v) => v ?? null),
  /** Empty = any day. Unknown day codes are dropped. */
  preferredDays: z
    .array(z.unknown())
    .catch([])
    .transform((a) => a.map((d) => weekday.safeParse(d)).filter((r) => r.success).map((r) => r.data as Weekday)),
  frequency: z.string().nullish().transform((v) => v ?? null),
  priority: z.string().nullish().transform((v) => v ?? null),
  active: z.boolean().catch(true),
  customers: z
    .array(z.object({ customerId: z.string(), sequence: z.number().int() }))
    .catch([])
    .transform((a) => [...a].sort((x, y) => x.sequence - y.sequence)),
  /** The user's assignment period (beat_assignments, effective-dated); missing = open. */
  assignment: z
    .object({ effectiveFrom: isoDate.nullish(), effectiveTo: isoDate.nullish(), via: z.enum(['EMPLOYEE', 'TEAM']).nullish() })
    .nullish()
    .transform((v) => v ?? null),
  version: z.number().int().nullish().transform((v) => v ?? null),
});
export type Beat = z.infer<typeof beatRecordSchema>;

export function parseBeat(v: unknown): Beat | null {
  const r = beatRecordSchema.safeParse(v);
  return r.success ? r.data : null;
}

/** Active, assigned on `date` (effective dates inclusive). */
export function isBeatAssignedOn(b: Beat, date: string): boolean {
  if (!b.active) return false;
  const a = b.assignment;
  if (a?.effectiveFrom && date < a.effectiveFrom) return false;
  if (a?.effectiveTo && date > a.effectiveTo) return false;
  return true;
}

/** Beats for one day: assigned that day and the day is a preferred day (no preferred days = any day). */
export function beatsForDay(beats: readonly Beat[], date: string): Beat[] {
  const wd = weekdayOf(date);
  return beats.filter((b) => isBeatAssignedOn(b, date) && (b.preferredDays.length === 0 || b.preferredDays.includes(wd)));
}

/** Beats for a week (list of days): each beat once, with the days of that week it is planned for. */
export function beatsForWeek(beats: readonly Beat[], days: readonly string[]): { beat: Beat; days: string[] }[] {
  const out: { beat: Beat; days: string[] }[] = [];
  for (const b of beats) {
    const on = days.filter((d) => beatsForDay([b], d).length > 0);
    if (on.length) out.push({ beat: b, days: on });
  }
  return out;
}
