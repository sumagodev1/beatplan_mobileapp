/** Approvals UI helpers (labels, amounts, the decisions the phone still holds). */
import type { TFunction } from 'i18next';
import { engine, useApp } from '../core/app';
import { APPROVAL_ENTITY } from '../core/approvals';
import type { OutboxOperation } from '../core/sync/types';
import { useLocalQuery } from './hooks';

/** Request status label: known statuses are translated, an unknown (newer) status shows its code. */
export function approvalStatusLabel(t: TFunction, status: string): string {
  return t(`approvals.status.${status}`, { defaultValue: status });
}

export function amountText(amount: number, currency: string | null | undefined, lang: string): string {
  const tag = lang === 'hi' ? 'hi-IN' : lang === 'mr' ? 'mr-IN' : 'en-IN';
  let n: string;
  try {
    n = amount.toLocaleString(tag, { maximumFractionDigits: 2 });
  } catch {
    n = String(amount);
  }
  return currency ? `${currency} ${n}` : n;
}

/**
 * Latest decision op per request that is not settled yet (queued, syncing, failed, conflict, on hold) or that was just
 * accepted — so lists and details show "Approval waiting to sync" / the conflict right where the user decided.
 */
export function useLocalDecisions(): Map<string, OutboxOperation> {
  const counts = useApp((s) => s.counts);
  const { data } = useLocalQuery(() => engine.listOperations(), [counts]);
  const m = new Map<string, OutboxOperation>();
  for (const op of data ?? []) {
    if (op.entity !== APPROVAL_ENTITY || op.resolution != null) continue;
    if (op.status === 'SYNCED') {
      m.delete(op.entityId);
      continue;
    }
    const prev = m.get(op.entityId);
    if (!prev || op.seq > prev.seq) m.set(op.entityId, op);
  }
  return m;
}
