/** Approvals UI helpers (labels, approver reasons, notes of legacy offline decisions). */
import type { TFunction } from 'i18next';
import { actions } from '../core/app';
import type { ApproverReason, LegacyDecisionNote } from '../core/approvals';
import { useLocalQuery } from './hooks';

/** Request / step / approver status label: known statuses are translated, an unknown (newer) one shows its code. */
export function approvalStatusLabel(t: TFunction, status: string): string {
  return t(`approvals.status.${status}`, { defaultValue: status });
}

/** History action label (SUBMIT, APPROVE, … REROUTE); an unknown action shows its code. */
export function historyActionLabel(t: TFunction, action: string): string {
  return t(`approvals.historyAction.${action}`, { defaultValue: action });
}

/**
 * Why a person is an approver (§11.6 ApproverReason): the sentence comes from the code + params. REROUTED wraps the
 * previous reason; an unknown code falls back to the generic text.
 */
export function approverReasonText(t: TFunction, reason: ApproverReason | null | undefined, depth = 0): string {
  if (!reason?.code) return '';
  const p = reason.params ?? {};
  const s = (k: string) => (typeof p[k] === 'string' || typeof p[k] === 'number' ? String(p[k]) : '');
  if (reason.code === 'REROUTED' && depth < 3) {
    const prev = p.previous && typeof p.previous === 'object' ? approverReasonText(t, p.previous as ApproverReason, depth + 1) : '';
    const cause = t(`approvals.rerouteCause.${s('cause')}`, { defaultValue: s('cause') });
    return t('approvals.approverReason.REROUTED', { cause, previous: prev });
  }
  return t(`approvals.approverReason.${reason.code}`, {
    defaultValue: t('approvals.approverReason.OTHER'),
    levels: s('levels'),
    node: s('nodeName'),
    role: s('roleKey'),
    to: s('to') ? t(`approvals.escalateTo.${s('to')}`, { defaultValue: s('to') }) : '',
  });
}

/** Decisions queued offline by an earlier build that were not sent (visible until dismissed). */
export function useLegacyApprovalNotes(): { notes: LegacyDecisionNote[]; dismiss: () => Promise<void> } {
  const { data } = useLocalQuery(() => actions.legacyApprovalNotes(), []);
  return { notes: data ?? [], dismiss: () => actions.dismissLegacyApprovalNotes() };
}
