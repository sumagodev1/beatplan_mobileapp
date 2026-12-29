/**
 * P11-M71 (coordinator's decision 2026-12-29): a draft typed for a visit that left this phone (handed to somebody
 * else, or no longer sent by the server) is never sent and never deleted by itself. The Sync centre's hand-over card
 * lists it — which visit, who has it now when known, that it was started but not sent — with "Open" (read only) and
 * "Discard" (asked first: it cannot be brought back). When the visit comes back, the draft is the visit's again.
 */
import { draftOwner } from './deadDrafts';

/** field_records entity of the drafts (app.ts DRAFT_ENTITY). */
export const VISIT_FORM_DRAFT_ENTITY = 'form_draft';
/** field_records entity (and dataset, which no pull touches) of what is kept about a visit that left with a draft. */
export const VISIT_LEFT_ENTITY = 'visit_left';

/** SQL: the draft row `f` belongs to visit `v` (visit:form:<id>[:<formKey>] / visit:complete:<id>). */
export const DRAFT_OF_VISIT_SQL = `(f.id = 'visit:form:' || v.id OR substr(f.id, 1, length(v.id) + 12) = 'visit:form:' || v.id || ':'
  OR f.id = 'visit:missed:' || v.id OR f.id = 'visit:complete:' || v.id OR substr(f.id, 1, length(v.id) + 16) = 'visit:complete:' || v.id || ':')`;

export type VisitLeft = { visitId: string; customerName: string | null; plannedDate: string | null; leftAt: number | null; toUserName: string | null };

export function parseVisitLeft(id: string, raw: unknown): VisitLeft {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const str = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : null);
  return { visitId: id, customerName: str(r.customerName), plannedDate: str(r.plannedDate), leftAt: typeof r.leftAt === 'number' ? r.leftAt : null, toUserName: str(r.toUserName) };
}

export type LeftDraftKind = 'form' | 'complete' | 'missed';
export const visitOfDraft = (key: string): string | null => /^visit:(?:complete|form|missed):([^:]+)/.exec(key)?.[1] ?? null;
/** The kind of a visit draft key and, for a form, the form's key (null = a draft from before forms were named). */
export function leftDraftKind(key: string): { kind: LeftDraftKind; formKey: string | null } | null {
  if (/^visit:missed:/.test(key)) return { kind: 'missed', formKey: null };
  if (draftOwner(key)?.kind !== 'visit') return null;
  const f = /^visit:form:[^:]+(?::(.+))?$/.exec(key);
  if (f) return { kind: 'form', formKey: f[1] ?? null };
  return /^visit:complete:/.test(key) ? { kind: 'complete', formKey: null } : null;
}

export type LeftDraft = VisitLeft & { draftKey: string; kind: LeftDraftKind; formKey: string | null; savedAt: number | null };

/** Text keys of a line: who has the visit now (a name only when the server gave one this time), and what was typed. */
export const leftDraftOwnerKey = (d: Pick<VisitLeft, 'toUserName'>): string => (d.toUserName ? 'sync.handoverList.mine' : 'sync.leftDraft.noLonger');
export const leftDraftKindKey = (kind: LeftDraftKind): string => `sync.leftDraft.${kind}`;

/** Answers typed for fields the form no longer has (top-level keys of the values that are not a field of the schema). */
export function answersWithoutField(values: Record<string, unknown>, fieldKeys: readonly string[]): number {
  const known = new Set(fieldKeys);
  return Object.entries(values).filter(([k, v]) => !known.has(k) && v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)).length;
}
