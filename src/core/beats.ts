/**
 * Assigned beats on the phone (PHASE7_CONTRACT §11.6): pulled dataset `beats` (entity `beat`, module beat_planning),
 * read-only in Phase 7. The server sends a record while the user has an assignment running today or later (directly
 * or through a team) and a tombstone once it ended; the phone filters by day (preferred days) and by the assignment's
 * effective dates. Pure (unit-tested).
 */
import { z } from 'zod';
import { WEEKDAYS, weekdayOf, type Weekday } from './calendar';
import type { Labels } from './api/contracts';

// ── Wire shape (src/__tests__/contractDrift.test.ts compares every field with docs/openapi.json) ──
/** Pull dataset `beats` record (BeatRecord). Dates YYYY-MM-DD, inclusive; effectiveTo null = open. */
export type BeatRecordWire = {
  id: string; code: string; name: string; labels: Labels; territoryNodeId: string | null; territoryName: string | null;
  preferredDays: Weekday[];
  /** master visit_frequency; `frequency` is the alias */ frequency: string | null; frequencyCode: string | null;
  /** master priority; `priority` is the alias */ priority: string | null; priorityCode: string | null;
  active: boolean;
  customers: { customerId: string; sequence: number }[];
  /** sequence order; deleted customers dropped */ customerIds: string[];
  assignment: { effectiveFrom: string; effectiveTo: string | null; via: 'EMPLOYEE' | 'TEAM' };
  effectiveFrom: string; effectiveTo: string | null; version: number;
};

const weekday = z.preprocess((v) => (typeof v === 'string' ? v.slice(0, 3).toUpperCase() : v), z.enum(WEEKDAYS));
const isoDate = z.preprocess((v) => (typeof v === 'string' ? v.slice(0, 10) : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/));
const optStr = z.string().nullish().transform((v) => v ?? null);
const labels = z.object({ en: z.string().optional(), hi: z.string().optional(), mr: z.string().optional() }).partial();

const rawBeat = z.object({
  id: z.string(),
  code: optStr,
  name: z.string(),
  labels: labels.nullish().catch(null).transform((v) => v ?? null),
  territoryNodeId: optStr,
  territoryName: optStr,
  /** Empty = any day. Unknown day codes are dropped. */
  preferredDays: z
    .array(z.unknown())
    .catch([])
    .transform((a) => a.map((d) => weekday.safeParse(d)).filter((r) => r.success).map((r) => r.data as Weekday)),
  frequencyCode: optStr,
  frequency: optStr,
  priorityCode: optStr,
  priority: optStr,
  active: z.boolean().catch(true),
  customers: z.array(z.object({ customerId: z.string(), sequence: z.number().int() })).catch([]),
  customerIds: z.array(z.string()).catch([]),
  /** The user's assignment period (direct or via a team), effective-dated; missing = open. */
  assignment: z
    .object({ effectiveFrom: isoDate.nullish(), effectiveTo: isoDate.nullish(), via: z.enum(['EMPLOYEE', 'TEAM']).nullish() })
    .nullish()
    .catch(null),
  effectiveFrom: isoDate.nullish().catch(null),
  effectiveTo: isoDate.nullish().catch(null),
  version: z.number().int().nullish().transform((v) => v ?? null),
});

export const beatRecordSchema = rawBeat.transform((b) => ({
  id: b.id,
  code: b.code,
  name: b.name,
  labels: b.labels,
  territoryNodeId: b.territoryNodeId,
  territoryName: b.territoryName,
  preferredDays: b.preferredDays,
  /** Master code (visit_frequency / priority); labels from the `masters` dataset. */
  frequency: b.frequencyCode ?? b.frequency,
  priority: b.priorityCode ?? b.priority,
  active: b.active,
  /** Sequence order. `customerIds` (already ordered, deleted customers dropped) wins when sent. */
  customers: b.customerIds.length
    ? b.customerIds.map((customerId, i) => ({ customerId, sequence: b.customers.find((c) => c.customerId === customerId)?.sequence ?? i + 1 }))
    : [...b.customers].sort((x, y) => x.sequence - y.sequence),
  assignment:
    b.assignment || b.effectiveFrom || b.effectiveTo
      ? {
          effectiveFrom: b.assignment?.effectiveFrom ?? b.effectiveFrom ?? null,
          effectiveTo: b.assignment?.effectiveTo ?? b.effectiveTo ?? null,
          via: b.assignment?.via ?? null,
        }
      : null,
  version: b.version,
}));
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
