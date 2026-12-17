/**
 * Offline duplicate PRE-check (PHASE7_CONTRACT §4, exit criterion 2) on the customers stored on this phone.
 * The server's `DUPLICATE_SUSPECTED` answer stays the authority: this only warns early, with the same candidate shape
 * ({ id, name, code, distanceM, score, matchedOn[] }) so the phone shows one dialog for both.
 *
 *  - exact: phone (digits, last 10), tax ID (letters + digits, upper case), code (trimmed, upper case);
 *  - fuzzy: name similarity ≥ threshold AND both points known AND distance ≤ radius (default 200 m); skipped when
 *    either point's `locationAccuracyM` is larger than the radius (geocoded / low-accuracy point, §11.8.1 R-M3 — as the
 *    server does).
 * Thresholds come from the effective policy (`customer` section) with the contract defaults. Pure (unit-tested).
 */
import type { MasterValue } from '../db/models';
import { isActiveCustomer } from './record';

export type MatchKind = 'phone' | 'taxId' | 'code' | 'name';
/**
 * A possible duplicate. `outOfScope` (PHASE7 review H1 / UI review M15): a customer outside the caller's scope matched —
 * the server withholds id / name / code / distance / score (null) and sends only `matchedOn`. Such a candidate cannot be
 * chosen ("Use this one"); the phone gives it a local id (`hidden:<n>`) for display only, never sent to the server.
 */
export type DuplicateCandidate = { id: string; name: string; code: string | null; distanceM: number | null; score: number; matchedOn: MatchKind[]; outOfScope: boolean };

/** Local id of an out-of-scope candidate the server sent without one. */
export const HIDDEN_CANDIDATE_PREFIX = 'hidden:';
/** Ids the server may be told about (create-with-reason): out-of-scope candidates have none. */
export function selectableCandidateIds(list: readonly DuplicateCandidate[]): string[] {
  return list.filter((c) => !c.outOfScope && !c.id.startsWith(HIDDEN_CANDIDATE_PREFIX)).map((c) => c.id);
}

export type DuplicateProbe = {
  id?: string | null;
  name: string;
  phone?: string | null;
  taxId?: string | null;
  code?: string | null;
  lat?: number | null;
  lng?: number | null;
  /** GPS accuracy of the point in metres (null = unknown, treated as precise, like the server). */
  locationAccuracyM?: number | null;
};
export type DuplicateRow = DuplicateProbe & { id: string; status?: string | null; /** server `active` when known (§11.8.4) */ active?: boolean | null };

export type DuplicateRules = { radiusM: number; nameThreshold: number; fuzzyName: boolean };
export const DEFAULT_DUPLICATE_RULES: DuplicateRules = { radiusM: 200, nameThreshold: 0.8, fuzzyName: true };

/** Effective policy `customer` section → rules (unknown / invalid values fall back to the contract defaults). */
export function duplicateRules(customerPolicy: Record<string, unknown> | null | undefined): DuplicateRules {
  const p = customerPolicy ?? {};
  const n = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : d);
  return {
    radiusM: n(p.duplicateRadiusM, 1, 5000, DEFAULT_DUPLICATE_RULES.radiusM),
    nameThreshold: n(p.duplicateNameThreshold, 0.1, 1, DEFAULT_DUPLICATE_RULES.nameThreshold),
    fuzzyName: p.fuzzyNameMatch !== false,
  };
}

export function normalizePhone(v: string | null | undefined): string | null {
  const d = (v ?? '').replace(/\D/g, '');
  return d.length >= 6 ? d.slice(-10) : null;
}
export function normalizeTaxId(v: string | null | undefined): string | null {
  const s = (v ?? '').replace(/[^0-9a-z]/gi, '').toUpperCase();
  return s || null;
}
export function normalizeCode(v: string | null | undefined): string | null {
  const s = (v ?? '').trim().toUpperCase();
  return s || null;
}
/** Lower case, punctuation removed, spaces collapsed (Devanagari letters kept). */
export function normalizeName(v: string | null | undefined): string {
  return (v ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Sørensen–Dice coefficient on character bigrams of the normalized names (0…1; identical = 1). Counts Unicode code
 * points (never UTF-16 units) like the server, so a single astral character is one letter (TE7-3: never NaN).
 */
export function nameSimilarity(a: string, b: string): number {
  const x = Array.from(normalizeName(a).replace(/ /g, ''));
  const y = Array.from(normalizeName(b).replace(/ /g, ''));
  if (!x.length || !y.length) return 0;
  if (x.join('') === y.join('')) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const grams = (chars: readonly string[]) => {
    const m = new Map<string, number>();
    for (let i = 0; i < chars.length - 1; i++) {
      const g = chars[i]! + chars[i + 1]!;
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    return m;
  };
  const gx = grams(x);
  const gy = grams(y);
  let overlap = 0;
  for (const [g, c] of gx) overlap += Math.min(c, gy.get(g) ?? 0);
  const total = x.length - 1 + (y.length - 1);
  if (total <= 0) return 0;
  const score = (2 * overlap) / total;
  return Number.isFinite(score) ? score : 0;
}

/** Great-circle distance in metres (haversine). */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** §11.8.1 (R-M3): a point whose accuracy is worse than the radius cannot tell "nearby" apart. */
export const tooCoarse = (p: { locationAccuracyM?: number | null }, radiusM: number): boolean =>
  typeof p.locationAccuracyM === 'number' && Number.isFinite(p.locationAccuracyM) && p.locationAccuracyM > radiusM;

const hasPoint = (p: { lat?: number | null; lng?: number | null }): p is { lat: number; lng: number } =>
  typeof p.lat === 'number' && typeof p.lng === 'number' && Number.isFinite(p.lat) && Number.isFinite(p.lng);

/**
 * Candidates for `probe` among `rows` (the probe itself — same id — and inactive rows are skipped). Exact matches
 * score 1; fuzzy name matches score their similarity. Sorted: exact first, then score, then distance.
 */
export function findDuplicates(
  probe: DuplicateProbe,
  rows: readonly DuplicateRow[],
  rules: DuplicateRules = DEFAULT_DUPLICATE_RULES,
  /** Offline `customer_status` values: their `metadata.active` says which rows are inactive (PHASE7 §11.5). */
  statuses?: readonly Pick<MasterValue, 'code' | 'metadata'>[] | null,
): DuplicateCandidate[] {
  const phone = normalizePhone(probe.phone);
  const tax = normalizeTaxId(probe.taxId);
  const code = normalizeCode(probe.code);
  const out: DuplicateCandidate[] = [];
  for (const r of rows) {
    if (probe.id && r.id === probe.id) continue;
    if (!isActiveCustomer(r, statuses)) continue;
    const matchedOn: MatchKind[] = [];
    if (phone && normalizePhone(r.phone) === phone) matchedOn.push('phone');
    if (tax && normalizeTaxId(r.taxId) === tax) matchedOn.push('taxId');
    if (code && normalizeCode(r.code) === code) matchedOn.push('code');
    const dist = hasPoint(probe) && hasPoint(r) ? distanceM(probe, r) : null;
    let score = matchedOn.length ? 1 : 0;
    if (rules.fuzzyName && dist !== null && dist <= rules.radiusM && !tooCoarse(probe, rules.radiusM) && !tooCoarse(r, rules.radiusM)) {
      const sim = nameSimilarity(probe.name, r.name);
      if (sim >= rules.nameThreshold) {
        matchedOn.push('name');
        score = Math.max(score, sim);
      }
    }
    if (!matchedOn.length) continue;
    out.push({ id: r.id, name: r.name, code: r.code ?? null, distanceM: dist === null ? null : Math.round(dist), score: Math.round(score * 100) / 100, matchedOn, outOfScope: false });
  }
  const exact = (c: DuplicateCandidate) => (c.matchedOn.some((m) => m !== 'name') ? 1 : 0);
  return out.sort((a, b) => exact(b) - exact(a) || b.score - a.score || (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity));
}

/** Candidates of a server `DUPLICATE_SUSPECTED` refusal (error details), validated; [] when absent / malformed. */
export function candidatesFromDetails(details: unknown): DuplicateCandidate[] {
  const list = details && typeof details === 'object' ? (details as { candidates?: unknown }).candidates : undefined;
  if (!Array.isArray(list)) return [];
  const kinds: readonly string[] = ['phone', 'taxId', 'code', 'name'];
  const out: DuplicateCandidate[] = [];
  list.forEach((c, i) => {
    if (!c || typeof c !== 'object') return;
    const r = c as Record<string, unknown>;
    const id = typeof r.id === 'string' && r.id ? r.id : null;
    const name = typeof r.name === 'string' ? r.name.trim() : '';
    const code = typeof r.code === 'string' && r.code ? r.code : null;
    // Redacted (security H1): flagged, or nothing identifying at all. Never shown as "null".
    const outOfScope = r.outOfScope === true || (!id && !name && !code);
    if (!id && !outOfScope) return;
    out.push({
      id: outOfScope ? `${HIDDEN_CANDIDATE_PREFIX}${i}` : id!,
      name: outOfScope ? '' : name,
      code: outOfScope ? null : code,
      distanceM: !outOfScope && typeof r.distanceM === 'number' && Number.isFinite(r.distanceM) ? r.distanceM : null,
      score: typeof r.score === 'number' && Number.isFinite(r.score) ? r.score : 0,
      matchedOn: Array.isArray(r.matchedOn) ? (r.matchedOn.filter((m) => typeof m === 'string' && kinds.includes(m)) as MatchKind[]) : [],
      outOfScope,
    });
  });
  // `hiddenMatches` (count of redacted matches) without any redacted candidate in the list: still say one exists.
  const hiddenCount = details && typeof details === 'object' ? (details as { hiddenMatches?: unknown }).hiddenMatches : undefined;
  if (typeof hiddenCount === 'number' && hiddenCount > 0 && !out.some((c) => c.outOfScope)) {
    out.push({ id: `${HIDDEN_CANDIDATE_PREFIX}n`, name: '', code: null, distanceM: null, score: 0, matchedOn: [], outOfScope: true });
  }
  return out;
}

