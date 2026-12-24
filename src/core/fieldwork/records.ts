/**
 * PHASE9_CONTRACT §10.2 / §10.3: Phase 9 sync records (tasks, expense claims, leave requests / balances, attendance
 * corrections) on the phone. Screens are Phase 10; Phase 9 stores them so those screens build on real local data.
 *
 * One local table `field_records` (entity, id, dataset, version, record JSON) keeps every pulled record AS SENT —
 * including entity names this build does not know yet (never dropped, F.7) — and the records the phone creates
 * offline. Rules (same as the Phase 4–8 datasets):
 *  - a pulled change never overwrites a record with unsynced local work (the push decides; conflicts stay visible);
 *  - tombstones remove the local copy (again: unless local work waits on it);
 *  - an accepted push writes the server's record (server wins) unless newer local ops follow.
 */
import type { PullChange, PullDataset, SyncEntity } from '../sync/types';
import { PHASE9_PULL_DATASETS, PHASE9_SYNC_ENTITIES } from '../sync/types';

type R = Record<string, unknown>;

/** Local group of attendance corrections (not a pull dataset). */
export const LOCAL_CORRECTIONS = 'corrections';
/** Review L7: a push result of an entity this build does not know — kept under a group no dataset reset clears. */
export const LOCAL_UNKNOWN = 'unknown';
/** PHASE10 §11.2: my form submissions (push results; no pull dataset). */
export const LOCAL_SUBMISSIONS = 'submissions';

/** Push entity → the pull dataset that brings it back (records of one dataset are reset together). */
export const FIELD_ENTITY_DATASET: Record<string, string> = {
  task: 'tasks',
  expense_claim: 'expenses',
  leave_request: 'leave',
  // §11.4 (changed): the `leave` dataset carries leave requests only; corrections come from
  // `GET /mobile/attendance/corrections` and push results — kept under a local group a dataset reset never clears.
  attendance_correction: LOCAL_CORRECTIONS,
  // PHASE10 §11.2: own records come back with `entity_records`; submissions are never pulled (kept locally).
  entity_record: 'entity_records',
  form_submission: LOCAL_SUBMISSIONS,
};

export function isFieldDataset(ds: string): ds is (typeof PHASE9_PULL_DATASETS)[number] {
  return (PHASE9_PULL_DATASETS as readonly string[]).includes(ds);
}
export function isFieldEntity(e: string): e is (typeof PHASE9_SYNC_ENTITIES)[number] {
  return (PHASE9_SYNC_ENTITIES as readonly string[]).includes(e);
}

/** A local row of field_records. */
export type FieldRecordRow = { entity: string; id: string; dataset: string; version: number | null; record: R; updatedAt: number };

/**
 * A pulled change → what to do with the local table. The entity name comes from the change (unknown names are kept
 * under the dataset they arrived in); a change without an entity uses the dataset's main entity.
 */
export type FieldChangeAction =
  | { kind: 'skip'; reason: 'LOCAL_WORK' }
  | { kind: 'delete'; entity: string; id: string }
  | { kind: 'upsert'; row: Omit<FieldRecordRow, 'updatedAt'> };

const MAIN_ENTITY: Record<string, string> = { tasks: 'task', expenses: 'expense_claim', leave: 'leave_request' };

export function planFieldChange(dataset: PullDataset, ch: PullChange, hasLocalWork: boolean): FieldChangeAction {
  const entity = ch.entity || MAIN_ENTITY[dataset] || dataset;
  if (hasLocalWork) return { kind: 'skip', reason: 'LOCAL_WORK' };
  if (ch.deleted || !ch.record) return { kind: 'delete', entity, id: ch.id };
  const v = typeof ch.version === 'number' ? ch.version : typeof ch.record.version === 'number' ? (ch.record.version as number) : null;
  return { kind: 'upsert', row: { entity, id: ch.id, dataset, version: v, record: ch.record } };
}

/** Accepted push result → stored row (server record wins; dataset follows the entity). */
export function fieldRowOfServerRecord(entity: SyncEntity | string, record: R, fallbackId: string): Omit<FieldRecordRow, 'updatedAt'> {
  const id = typeof record.id === 'string' && record.id ? record.id : fallbackId;
  return {
    entity,
    id,
    dataset: FIELD_ENTITY_DATASET[entity] ?? LOCAL_UNKNOWN,
    version: typeof record.version === 'number' ? record.version : null,
    record,
  };
}

export function parseStoredRecord(raw: unknown): R {
  if (typeof raw !== 'string') return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as R) : {};
  } catch {
    return {};
  }
}
