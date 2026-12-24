/**
 * PHASE10 §1.2 #33–35 / §11.2 — shared pieces of the custom-record screens: the published entity (cached), my records
 * of an entity on the phone with their sync state, and their display. Nothing here knows an entity: labels, fields,
 * columns, title template and workflow all come from the published definition.
 */
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { actions } from '../core/app';
import type { LocalSyncInfo } from '../core/fieldwork/views';
import { entityRecordSchema, recordTitle, type EntityRecordView, type PublishedEntity } from '../core/records/reads';
import { label } from '../core/workflow/workflow';
import { useCachedRead } from './fieldwork';
import { useLocalQuery } from './hooks';

export function useEntities() {
  return useCachedRead(() => actions.entities(), []);
}

/** One published entity by key (null while loading / when not published to me). */
export function useEntity(key: string) {
  const q = useEntities();
  const entity = useMemo(() => q.data?.find((e) => e.key === key) ?? null, [q.data, key]);
  return { ...q, entity };
}

export type LocalRecord = { record: EntityRecordView; sync: LocalSyncInfo | null };
/** My records of an entity stored on the phone (pulled + created offline), newest first. */
export function useLocalRecords(entityKey: string | null) {
  return useLocalQuery(async () => {
    const rows = await actions.fieldRecordsWithSync('entity_record');
    const out: LocalRecord[] = [];
    for (const { row, sync } of rows) {
      const p = entityRecordSchema.safeParse(row.record);
      if (p.success && (!entityKey || p.data.entityKey === entityKey)) out.push({ record: p.data, sync });
    }
    return out.sort((a, b) => String(b.record.updatedAt ?? '').localeCompare(String(a.record.updatedAt ?? '')));
  }, [entityKey]);
}

export function useEntityText(entity: PublishedEntity | null) {
  const { t, i18n } = useTranslation();
  return {
    name: entity ? label(entity.labels, i18n.language, entity.key) : t('records.title'),
    plural: entity ? label(entity.pluralLabels, i18n.language, label(entity.labels, i18n.language, entity.key)) : t('records.title'),
    title: (r: Pick<EntityRecordView, 'title' | 'data'>) => recordTitle(r, entity?.definition.listColumns ?? []) ?? t('records.untitled'),
    stateOf: (code: string | null) => entity?.workflow?.states.find((s) => s.code === code) ?? null,
  };
}

/** Display text of a list-column value (scalars as-is; arrays as a count; objects dropped). */
export function columnText(v: unknown): string | null {
  if (v == null || v === '') return null;
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? '✓' : '✗';
  if (Array.isArray(v)) return v.length ? String(v.length) : null;
  return null;
}
