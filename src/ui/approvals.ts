/** Approvals UI helpers (labels, approver reasons, notes of legacy offline decisions). */
import type { TFunction } from 'i18next';
import { readableApprovalTitle, type ApprovalDisplay, type ApproverReason, type LegacyDecisionNote } from '../core/approvals';
import { useTranslation } from 'react-i18next';
import { actions, repos } from '../core/app';
import { MASTER_LIST } from '../core/masterLists';
import { label as labelOf } from '../core/workflow/workflow';
import { formatDate, formatMoney } from '../i18n';
import { useLocalQuery } from './hooks';

/** Request / step / approver status label: known statuses are translated, an unknown (newer) one shows its code. */
export function approvalStatusLabel(t: TFunction, status: string): string {
  return t(`approvals.status.${status}`, { defaultValue: status });
}

/** History action label (SUBMIT, APPROVE, … REROUTE); an unknown action shows its code. */
export function historyActionLabel(t: TFunction, action: string): string {
  return t(`approvals.historyAction.${action}`, { defaultValue: action });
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
 * `roleName` param, else the name the phone knows for that key, the raw key only as the last resort.
 */
export function approverReasonText(t: TFunction, reason: ApproverReason | null | undefined, roleLabel?: RoleLabel, depth = 0): string {
  if (!reason?.code) return '';
  const p = reason.params ?? {};
  const s = (k: string) => (typeof p[k] === 'string' || typeof p[k] === 'number' ? String(p[k]) : '');
  if (reason.code === 'REROUTED' && depth < 3) {
    const prev = p.previous && typeof p.previous === 'object' ? approverReasonText(t, p.previous as ApproverReason, roleLabel, depth + 1) : '';
    const cause = t(`approvals.rerouteCause.${s('cause')}`, { defaultValue: s('cause') });
    return t('approvals.approverReason.REROUTED', { cause, previous: prev });
  }
  return t(`approvals.approverReason.${reason.code}`, {
    defaultValue: t('approvals.approverReason.OTHER'),
    levels: s('levels'),
    node: s('nodeName'),
    role: s('roleName') || (s('roleKey') ? roleLabel?.(s('roleKey')) : null) || s('roleKey'),
    to: s('to') ? t(`approvals.escalateTo.${s('to')}`, { defaultValue: s('to') }) : '',
  });
}

/** Decisions queued offline by an earlier build that were not sent (visible until dismissed). */
export function useLegacyApprovalNotes(): { notes: LegacyDecisionNote[]; dismiss: () => Promise<void> } {
  const { data } = useLocalQuery(() => actions.legacyApprovalNotes(), []);
  return { notes: data ?? [], dismiss: () => actions.dismissLegacyApprovalNotes() };
}

/** "Asset · Submit for approval (Draft → Approved)" from the server labels (PHASE7 §11.7.3; keys as fallback). */
/** Core approval entities of the planning engine (PHASE8 §11.0): no dynamic-entity labels on the server. */
const CORE_ENTITY_KEYS = ['plan', 'plan_change', 'target', 'carry_forward'];

export function approvalTransitionText(t: TFunction, d0: ApprovalDisplay): string {
  // Simulator run L1: no server label (the raw key came back) → the phone's own word for the core record type.
  const raw = /^[a-z][a-z0-9_]*$/.test(d0.entity);
  const d = CORE_ENTITY_KEYS.includes(d0.entity) || raw ? { ...d0, entity: t(`approvals.coreEntity.${d0.entity}`, { defaultValue: d0.entity }) } : d0;
  return d.from && d.to ? t('approvals.what', { entity: d.entity, action: d.action, from: d.from, to: d.to }) : t('approvals.whatShort', { entity: d.entity, action: d.action });
}

/** Titles, amounts and leave type labels of approval requests in the user's language (masters on the phone). */
export function useApprovalText() {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const { data: leaveTypes } = useLocalQuery(() => repos.masters.list(MASTER_LIST.leaveType, { includeInactive: true }), []);
  const leaveType = (code: string): string | null => {
    const m = (leaveTypes ?? []).find((x) => x.code === code);
    return m ? labelOf(m.labels, lang, code) : null;
  };
  return {
    leaveType,
    title: (title: string, entityKey: string) => readableApprovalTitle(title, entityKey, { date: (d) => formatDate(d, lang), leaveType }),
    amount: (a: { value: number; currency: string } | null | undefined) => (a ? formatMoney(a.value, a.currency, lang) : null),
  };
}
