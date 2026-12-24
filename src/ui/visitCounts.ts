/** Text of "visits done" (one definition, see `VisitCounts`): "3 of 5 planned · +2 unplanned"; older server: "4 · 5 planned". */
import type { TFunction } from 'i18next';
import type { VisitCounts } from '../core/visitProgress';
import { formatCount } from '../i18n';

export function visitCountsText(t: TFunction, c: VisitCounts, lang: string): string {
  const n = (x: number) => formatCount(x, lang);
  if (c.plannedDone == null) return t('visitCount.plain', { done: n(c.done), planned: n(c.planned) });
  const parts = [
    ...(c.planned || !c.unplannedDone ? [t('visitCount.ofPlanned', { done: n(c.plannedDone), planned: n(c.planned) })] : []),
    ...(c.unplannedDone ? [t('visitCount.unplanned', { count: c.unplannedDone, n: n(c.unplannedDone) })] : []),
  ];
  return parts.join(' · ');
}

/** A server block `{planned, done, plannedDone?, unplannedDone?}` as VisitCounts. */
export function countsOf(v: { planned: number; done: number; plannedDone?: number | null; unplannedDone?: number | null }): VisitCounts {
  const known = v.plannedDone != null && v.unplannedDone != null;
  return { planned: v.planned, done: v.done, plannedDone: known ? v.plannedDone! : null, unplannedDone: known ? v.unplannedDone! : null };
}
