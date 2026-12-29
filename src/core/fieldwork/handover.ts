/**
 * P11-C49: work refused because the visit had been handed over (GET /mobile/visits/handover-conflicts — records I
 * sent, or that concern my visit). The phone shows a simple list: whose work, which customer and day, to whom the
 * visit went, and why it could not be taken. Only the fields read here (contractDrift checks them against the spec).
 */
import { z } from 'zod';

const person = z.object({ id: z.string(), name: z.string().nullable().catch(null) });
export const HANDOVER_CAUSES = ['STARTED', 'AFTER_HANDOVER', 'TIME_REFUSED', 'NOT_ACCEPTED'] as const;
export const handoverConflictSchema = z.object({
  id: z.string().min(1),
  visitId: z.string().min(1),
  customerName: z.string().nullable().catch(null),
  plannedDate: z.string(),
  submittedBy: person,
  heldBy: person,
  handedOverAt: z.string(),
  cause: z.enum(HANDOVER_CAUSES).nullable().catch(null),
  receivedAt: z.string(),
});
export type HandoverConflict = z.infer<typeof handoverConflictSchema>;
/** Keys read from VisitHandoverConflict (contract drift). */
export const HANDOVER_CONFLICT_KEYS = Object.keys(handoverConflictSchema.shape);
/** First page of the list; rows that do not parse are left out (never the whole list). */
export function parseHandoverConflicts(raw: unknown): HandoverConflict[] | null {
  if (!Array.isArray(raw)) return null;
  const out: HandoverConflict[] = [];
  for (const r of raw) {
    const p = handoverConflictSchema.safeParse(r);
    if (p.success) out.push(p.data);
  }
  return out;
}
export const HANDOVER_PAGE_SIZE = 20;
