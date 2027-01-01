/** Approvals UI helpers (labels, approver reasons, notes of legacy offline decisions). */
import type { TFunction } from 'i18next';
import { approvalFactParts, hasFacts, pickLabel, readableApprovalTitle, type ApprovalDisplay, type ApprovalSummary, type ApproverReason, type FactsFormat, type LegacyDecisionNote } from '../core/approvals';
import { useTranslation } from 'react-i18next';
import { actions, repos } from '../core/app';
import { MASTER_LIST } from '../core/masterLists';
import { label as labelOf } from '../core/workflow/workflow';
import { formatDate, formatDateTime, formatMoney } from '../i18n';
import { useLocalQuery } from './hooks';

/** Request / step / approver status label: known statuses are translated; an unknown (newer) one is said as that, never by its code. */
export function approvalStatusLabel(t: TFunction, status: string): string {
  return t(`approvals.status.${status}`, { defaultValue: t('common.unknownCode') });
}

/** History action label (SUBMIT, APPROVE, … REROUTE); an unknown action is said as that. */
export function historyActionLabel(t: TFunction, action: string): string {
  return t(`approvals.historyAction.${action}`, { defaultValue: t('common.unknownCode') });
}

/** Role key → the tenant's role name (from the bootstrap roles the phone knows); null when unknown. */
export type RoleLabel = (roleKey: string) => string | null;
export function roleLabelFrom(roles: readonly { key: string; name: string }[] | null | undefined): RoleLabel {
  const byKey = new Map((roles ?? []).map((r) => [r.key, r.name]));
  return (key) => byKey.get(key) || null;
}

/**
 * Why a person is an approver (§11.6 ApproverReason): the sentence comes from the code + params. REROUTED wraps the
 * previous reason; an unknown code falls back to the generic text. The role is shown by NAME (review L7): the server's
 * `roleName` param, else the name the phone knows for that key; never the raw key.
 */
export function approverReasonText(t: TFunction, reason: ApproverReason | null | undefined, roleLabel?: RoleLabel, depth = 0): string {
  if (!reason?.code) return '';
  const p = reason.params ?? {};
  const s = (k: string) => (typeof p[k] === 'string' || typeof p[k] === 'number' ? String(p[k]) : '');
  if (reason.code === 'REROUTED' && depth < 3) {
    const prev = p.previous && typeof p.previous === 'object' ? approverReasonText(t, p.previous as ApproverReason, roleLabel, depth + 1) : '';
    const cause = t(`approvals.rerouteCause.${s('cause')}`, { defaultValue: t('common.unknownCode') });
    return t('approvals.approverReason.REROUTED', { cause, previous: prev });
  }
  return t(`approvals.approverReason.${reason.code}`, {
    defaultValue: t('approvals.approverReason.OTHER'),
    levels: s('levels'),
    node: s('nodeName'),
    role: s('roleName') || (s('roleKey') ? roleLabel?.(s('roleKey')) : null) || (s('roleKey') ? t('common.unknownCode') : ''),
    to: s('to') ? t(`approvals.escalateTo.${s('to')}`, { defaultValue: t('common.unknownCode') }) : '',
  });
}

/** Decisions queued offline by an earlier build that were not sent (visible until dismissed), with what the phone knows of the request. */
export function useLegacyApprovalNotes(): { notes: (LegacyDecisionNote & { request?: ApprovalSummary | null })[]; dismiss: () => Promise<void> } {
  const { data } = useLocalQuery(async () => {
    const notes = await actions.legacyApprovalNotes();
    return Promise.all(notes.map(async (n) => (n.title ? n : { ...n, request: (await repos.approvals.get(n.requestId).catch(() => null))?.summary ?? null })));
  }, []);
  return { notes: data ?? [], dismiss: () => actions.dismissLegacyApprovalNotes() };
}

/** "Asset · Submit for approval (Draft → Approved)" from the server labels (PHASE7 §11.7.3; keys as fallback). */
/** Core approval entities of the planning engine (PHASE8 §11.0): no dynamic-entity labels on the server. */
const CORE_ENTITY_KEYS = ['plan', 'plan_change', 'target', 'carry_forward'];

export function approvalTransitionText(t: TFunction, d0: ApprovalDisplay): string {
  // Simulator run L1: no server label (the raw key came back) → the phone's own word for the core record type.
  const raw = /^[a-z][a-z0-9_]*$/.test(d0.entity);
  const d = CORE_ENTITY_KEYS.includes(d0.entity) || raw ? { ...d0, entity: t(`approvals.coreEntity.${d0.entity}`, { defaultValue: d0.entity.includes('_') ? t('common.unknownCode') : d0.entity }) } : d0;
  // Simulator low: "Submitted → Submitted" says nothing — a transition to the same state shows the short form.
  return d.from && d.to && d.from !== d.to ? t('approvals.what', { entity: d.entity, action: d.action, from: d.from, to: d.to }) : t('approvals.whatShort', { entity: d.entity, action: d.action });
}

/** A request the server gave no title: its kind, its person and its day(s), as far as known; never its key or a part of an id. */
export function untitledRequest(t: TFunction, lang: string, a: Pick<ApprovalSummary, 'entityKey' | 'entityLabels' | 'requester' | 'titleParts' | 'subject' | 'period' | 'facts'>): string {
  const kind = pickLabel(a.entityLabels, lang, '') || t(`approvals.coreEntity.${a.entityKey}`, { defaultValue: '' });
  const person = a.titleParts?.personName || a.subject?.name || a.requester?.name;
  const from = a.facts?.date ?? a.facts?.from ?? a.period?.start;
  const to = a.facts?.date ?? a.facts?.to ?? a.period?.end ?? from;
  const days = from && to && from !== to ? t('approvals.facts.range', { from: formatDate(from, lang), to: formatDate(to, lang) }) : from ? formatDate(from, lang) : null;
  return [kind, person, days].filter(Boolean).join(' · ') || t('common.unknownCode');
}

/** Titles, amounts and leave type labels of approval requests in the user's language (masters on the phone). */
export function useApprovalText() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { data: masters } = useLocalQuery(async () => {
    const lists = [MASTER_LIST.leaveType, MASTER_LIST.taskCategory, MASTER_LIST.visitPurpose, MASTER_LIST.targetType] as const;
    const rows = await Promise.all(lists.map((l) => repos.masters.list(l, { includeInactive: true })));
    return new Map(lists.map((l, k) => [l as string, rows[k] ?? []]));
  }, []);
  const master = (list: string, code: string): string | null => {
    const m = (masters?.get(list) ?? []).find((x) => x.code === code);
    return m ? labelOf(m.labels, lang, code) : null;
  };
  const leaveType = (code: string) => master(MASTER_LIST.leaveType, code);
  const fmt: FactsFormat = { date: (d) => formatDate(d, lang), dateTime: (d) => formatDateTime(d, lang), master, t: (k, o) => t(k, o) };
  return {
    leaveType,
    /**
     * The request's heading: the server's plain title when it sent facts (backend 115cb33); a title from an older
     * server / cached copy is made readable (leave type label, org dates).
     */
    // Sim run 2 L8: with facts the server's title still carried raw values ("CASUAL · 2026-12-30–2026-12-30"), so it
    // is made readable in every case.
    title: (a: ApprovalSummary) =>
      !a.title ? untitledRequest(t, lang, a) : readableApprovalTitle(a.title, a.entityKey, { date: (d) => formatDate(d, lang), leaveType, targetType: (c) => master(MASTER_LIST.targetType, c) ?? t('approvals.code.targetType'), week: (monday) => t('approvals.facts.weekOf', { date: formatDate(monday, lang) }) }),
    /**
     * Facts line ("Casual · 29/12/2026 · 1 day"); null = no facts. `shownTitle`: what the heading already says (simulator
     * round 3: the claim number was shown twice) — parts in it are left out.
     */
    facts: (a: Pick<ApprovalSummary, 'facts'>, shownTitle?: string) =>
      hasFacts(a.facts) ? approvalFactParts(a.facts, fmt).filter((p) => !shownTitle || !shownTitle.includes(p)).join(' · ') || null : null,
    amount: (a: { value: number; currency: string } | null | undefined) => (a ? formatMoney(a.value, a.currency, lang) : null),
  };
}
