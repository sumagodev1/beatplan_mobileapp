/**
 * PHASE5_CONTRACT §7/§9 (review L14): the hierarchy summary that rides on the bootstrap and /auth/me, validated at
 * runtime whenever it is read — from the server or from the encrypted cache. The phone only shows it (scope stays on
 * the server), so a malformed summary must never crash a screen: it is treated as absent ("no card"), and the rest of
 * the bootstrap stays usable.
 *
 * Level labels are { en, hi, mr } on the wire. A plain string (summaries cached by an earlier build) is still
 * accepted and becomes { en: label }, so the label keeps showing (English fallback) until the next refresh.
 */
import { z } from 'zod';
import type { HierarchyPosition, HierarchySummary, Labels } from './api/contracts';

const labelsSchema = z
  .object({ en: z.string().optional(), hi: z.string().optional(), mr: z.string().optional() })
  .transform((l): Labels => Object.fromEntries(Object.entries(l).filter(([, v]) => typeof v === 'string')) as Labels);
const levelLabelSchema = z.union([z.string().transform((s): Labels => ({ en: s })), labelsSchema]);

const positionSchema = z.object({
  nodeId: z.string().min(1),
  nodeName: z.string(),
  nodeCode: z.string().optional(),
  levelLabel: levelLabelSchema,
  breadcrumb: z.array(z.object({ id: z.string().min(1), name: z.string(), levelLabel: levelLabelSchema })),
});

const summarySchema = z.object({
  reporting: positionSchema.nullable(),
  territory: positionSchema.nullable(),
});

/** The summary when it is well-formed, `undefined` otherwise (missing, old server, malformed). Never throws. */
export function parseHierarchySummary(raw: unknown): HierarchySummary | undefined {
  if (raw === undefined || raw === null) return undefined;
  const r = summarySchema.safeParse(raw);
  if (!r.success) return undefined;
  const pos = (p: z.infer<typeof positionSchema> | null): HierarchyPosition | null => p;
  return { reporting: pos(r.data.reporting), territory: pos(r.data.territory) };
}

type WithHierarchy = { hierarchy?: HierarchySummary; hierarchyFetchedAt?: number };

/**
 * A bootstrap or /auth/me payload with its `hierarchy` validated: malformed → the key is dropped (treated as absent).
 * `fetchedAt` (epoch ms) is stamped when the object was just fetched from the server, so Profile can say how fresh the
 * summary is; cached copies keep the stamp they were stored with. Null / non-objects pass through unchanged.
 */
export function withValidHierarchy<T extends WithHierarchy>(obj: T, fetchedAt?: number): T;
export function withValidHierarchy<T extends WithHierarchy>(obj: T | null, fetchedAt?: number): T | null;
export function withValidHierarchy<T extends WithHierarchy>(obj: T | null, fetchedAt?: number): T | null {
  if (!obj || typeof obj !== 'object') return obj;
  const { hierarchy: raw, hierarchyFetchedAt: stored, ...rest } = obj;
  const hierarchy = parseHierarchySummary(raw);
  const at = fetchedAt ?? (typeof stored === 'number' && Number.isFinite(stored) ? stored : undefined);
  return {
    ...(rest as T),
    ...(hierarchy ? { hierarchy } : {}),
    ...(hierarchy && at !== undefined ? { hierarchyFetchedAt: at } : {}),
  };
}
