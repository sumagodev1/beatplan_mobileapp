/**
 * Readable record values when the record's form cannot be rendered (UI review MM3): labels from whatever form
 * definition is at hand (even one the engine cannot migrate), else the key made readable; values formatted in the
 * user's language; nested objects are not dumped as JSON (a "details on the web" note instead).
 */
import type { TFunction } from 'i18next';
import { formatDateTime, webContext } from '../../i18n';
import { isClosedPlace } from './closedPlace';
import { formatNumber } from './FormRenderer';
import { localize } from './formText';
import { formatDateValue, formatTimeValue, parseDateValue, parseTimeValue } from './pickers';

export type SummaryRow = { key: string; label: string; value: string; empty: boolean };
type FieldInfo = { label: string; type: string; options: Record<string, string> };

/** "visit_date" / "visitDate" / "visit-date" → "Visit date". */
export function humanizeKey(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').trim().toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : key;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Field labels / types / inline option labels from a raw schema, read leniently (no validation, no migration). */
export function fieldInfoFromRaw(raw: unknown, lang: string): Map<string, FieldInfo> {
  const out = new Map<string, FieldInfo>();
  const fields = isObj(raw) && Array.isArray(raw.fields) ? raw.fields : [];
  for (const f of fields) {
    if (!isObj(f) || typeof f.key !== 'string' || !f.key) continue;
    const options: Record<string, string> = {};
    if (Array.isArray(f.options)) {
      for (const o of f.options) {
        if (isObj(o) && typeof o.value === 'string') options[o.value] = (isObj(o.labels) ? localize(o.labels as Record<string, string>, lang) : '') || o.value;
      }
    }
    const label = isObj(f.labels) ? localize(f.labels as Record<string, string>, lang) : '';
    out.set(f.key, { label: label || humanizeKey(f.key), type: typeof f.type === 'string' ? f.type : '', options });
  }
  return out;
}

function formatScalar(v: unknown, info: FieldInfo | undefined, lang: string, t: TFunction): string | null {
  if (typeof v === 'boolean') return v ? t('common.yes') : t('common.no');
  if (typeof v === 'number') return formatNumber(v, lang, { type: info?.type === 'number' ? 'number' : 'decimal' });
  if (typeof v !== 'string') return null;
  if (info?.options[v]) return info.options[v]!;
  // Simulator round 5 L6: a period sent as "from..to" reads as two dates.
  const range = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(v);
  if (range) return `${formatDateValue(range[1]!, lang)} – ${formatDateValue(range[2]!, lang)}`;
  if (info?.type === 'date' || (!info?.type && parseDateValue(v))) return formatDateValue(v, lang);
  if (info?.type === 'time' || (!info?.type && parseTimeValue(v))) return formatTimeValue(v, lang);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && !Number.isNaN(Date.parse(v))) return formatDateTime(v, lang);
  return v;
}

/** Extra knowledge of the caller (simulator run L1): rows to leave out, labels / values it can say better. */
export type SummaryOptions = {
  hide?: (key: string, value: unknown) => boolean;
  label?: (key: string) => string | null;
  value?: (key: string, value: unknown) => string | null;
  /** One entry of a nested group of values (e.g. amounts by expense type), said by the caller; null = not sayable. */
  entry?: (key: string, subKey: string, value: unknown) => string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Technical rows nobody can read: ids (keys ending in Id / Ids, or a UUID value). */
export function isIdRow(key: string, value: unknown): boolean {
  if (key === 'id' || /(Id|Ids|_id)$/.test(key)) return true;
  return typeof value === 'string' && UUID.test(value);
}

/** Rows in form order (fields the schema knows first), then the remaining keys alphabetically; id rows left out. */
export function recordSummary(data: Record<string, unknown>, rawSchema: unknown, lang: string, t: TFunction, opts: SummaryOptions = {}): SummaryRow[] {
  const info = fieldInfoFromRaw(rawSchema, lang);
  const shown = (k: string) => !isIdRow(k, data[k]) && !opts.hide?.(k, data[k]);
  const known = [...info.keys()].filter((k) => k in data && shown(k));
  const rest = Object.keys(data).filter((k) => !info.has(k) && shown(k)).sort();
  return [...known, ...rest].map((key) => {
    const v = data[key];
    const fi = info.get(key);
    const label = fi?.label ?? opts.label?.(key) ?? humanizeKey(key);
    const own = v === null || v === undefined ? null : opts.value?.(key, v);
    if (own) return { key, label, value: own, empty: false };
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return { key, label, value: t('forms.noValue'), empty: true };
    if (isClosedPlace(v)) return { key, label, value: t('forms.geo.hidden'), empty: false };
    let value: string | null;
    if (Array.isArray(v)) {
      const parts = v.map((x) => formatScalar(x, fi, lang, t));
      value = parts.every((x): x is string => x !== null) ? parts.join(', ') : null;
    } else if (isObj(v) && opts.entry) {
      // Simulator round 5 L6: a flat group the caller can say (amounts by expense type …), entry by entry, instead of
      // "Details on the web"; anything else nested stays for the web.
      const parts = Object.entries(v).filter(([, x]) => x !== null && x !== '').map(([k2, x]) => opts.entry!(key, k2, x));
      value = parts.length && parts.every((x): x is string => typeof x === 'string') ? parts.join(', ') : null;
    } else value = formatScalar(v, fi, lang, t);
    return { key, label, value: value ?? t('approvals.moreOnWeb', webContext()), empty: value === null };
  });
}
