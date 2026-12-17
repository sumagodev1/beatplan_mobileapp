/**
 * Assigned beats on the phone (PHASE7_CONTRACT §11.6, §11.8.6): pulled dataset `beats` (entity `beat`, module
 * beat_planning), read-only in Phase 7. The server sends a record while the user has an assignment window running today
 * or later (directly or through a team) and a tombstone once none remains; `assignments` lists every such window (team
 * periods already clipped to the membership dates, overlapping / touching periods merged). Nothing bumps the record when
 * a window starts or ends, so the phone decides "mine on day D" locally (offline included) from those dates, and by
 * preferred days. Pure (unit-tested).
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
  assignment: BeatAssignmentWire;
  /** §11.8.6: every window (sorted by effectiveFrom, inclusive org-local days, null = open) in which the caller covers it. */
  assignments: BeatAssignmentWire[];
  effectiveFrom: string; effectiveTo: string | null; version: number;
};
export type BeatAssignmentWire = { effectiveFrom: string; effectiveTo: string | null; via: 'EMPLOYEE' | 'TEAM' };

const weekday = z.preprocess((v) => (typeof v === 'string' ? v.slice(0, 3).toUpperCase() : v), z.enum(WEEKDAYS));
const isoDate = z.preprocess((v) => (typeof v === 'string' ? v.slice(0, 10) : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/));
const optStr = z.string().nullish().transform((v) => v ?? null);
const labels = z.object({ en: z.string().optional(), hi: z.string().optional(), mr: z.string().optional() }).partial();

const period = z.object({ effectiveFrom: isoDate.nullish(), effectiveTo: isoDate.nullish(), via: z.enum(['EMPLOYEE', 'TEAM']).nullish().catch(null) });
type Period = { effectiveFrom: string | null; effectiveTo: string | null; via: 'EMPLOYEE' | 'TEAM' | null };
const toPeriod = (p: z.infer<typeof period>): Period => ({ effectiveFrom: p.effectiveFrom ?? null, effectiveTo: p.effectiveTo ?? null, via: p.via ?? null });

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
  assignment: period.nullish().catch(null),
  /** §11.8.6 windows; missing (older server) = `assignment` alone. Unreadable entries are dropped. */
  assignments: z
    .array(z.unknown())
    .nullish()
    .catch(null)
    .transform((a) => (a ? a.map((x) => period.safeParse(x)).filter((r) => r.success).map((r) => r.data) : null)),
  effectiveFrom: isoDate.nullish().catch(null),
  effectiveTo: isoDate.nullish().catch(null),
  version: z.number().int().nullish().transform((v) => v ?? null),
});

/** Review L6: `customerIds` order with each member's sequence — one Map lookup per id (O(n), long beats too). */
export function orderedMembers(ids: readonly string[], members: readonly { customerId: string; sequence: number }[]): { customerId: string; sequence: number }[] {
  const seq = new Map<string, number>();
  for (const m of members) if (!seq.has(m.customerId)) seq.set(m.customerId, m.sequence);
  return ids.map((customerId, i) => ({ customerId, sequence: seq.get(customerId) ?? i + 1 }));
}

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
  customers: b.customerIds.length ? orderedMembers(b.customerIds, b.customers) : [...b.customers].sort((x, y) => x.sequence - y.sequence),
  assignment:
    b.assignment || b.effectiveFrom || b.effectiveTo
      ? {
          effectiveFrom: b.assignment?.effectiveFrom ?? b.effectiveFrom ?? null,
          effectiveTo: b.assignment?.effectiveTo ?? b.effectiveTo ?? null,
          via: b.assignment?.via ?? null,
        }
      : null,
  /**
   * The windows the phone decides by (§11.8.6): the server's `assignments` when sent (an empty list = none left), else
   * the single `assignment` / top-level dates of an older server, else open (no dates known).
   */
  windows: b.assignments
    ? [...b.assignments.map(toPeriod)].sort((x, y) => (x.effectiveFrom ?? '').localeCompare(y.effectiveFrom ?? ''))
    : b.assignment || b.effectiveFrom || b.effectiveTo
      ? [{ effectiveFrom: b.assignment?.effectiveFrom ?? b.effectiveFrom ?? null, effectiveTo: b.assignment?.effectiveTo ?? b.effectiveTo ?? null, via: b.assignment?.via ?? null }]
      : [{ effectiveFrom: null, effectiveTo: null, via: null }],
  version: b.version,
}));
export type Beat = z.infer<typeof beatRecordSchema>;

export function parseBeat(v: unknown): Beat | null {
  const r = beatRecordSchema.safeParse(v);
  return r.success ? r.data : null;
}

/** The window covering `date` (effective dates inclusive), or null. */
export function windowOn(b: Pick<Beat, 'windows'>, date: string): Period | null {
  return b.windows.find((w) => (!w.effectiveFrom || date >= w.effectiveFrom) && (!w.effectiveTo || date <= w.effectiveTo)) ?? null;
}

/** Active, and some assignment window covers `date` (§11.8.6 phone rule: effectiveFrom ≤ D ≤ effectiveTo ?? ∞). */
export function isBeatAssignedOn(b: Beat, date: string): boolean {
  return b.active && windowOn(b, date) !== null;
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
