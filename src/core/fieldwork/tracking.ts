/**
 * PHASE9_CONTRACT §5.1 — versioned location consent on the phone (pure, unit-tested).
 *
 * The server says, per employee, which disclosure version and which policy hash (hash of the effective `gps.*`
 * policy: mode, intervals, days, hours, work window, mock action) the consent must cover. A tracking-policy change that
 * affects the employee changes the hash → `consent.accepted` false → the phone asks again ("re-acceptance"), showing
 * what changed. The phone never computes the hash; it sends back exactly the pair it showed.
 *
 * Decision (DECISIONS 2026-12-21 "Consent required = required && !accepted"): the phone asks when
 * `consent.required && !consent.accepted`; `required` false means the organization's mode needs no consent.
 */
import type { TrackingConfig, TrackingConsentRequest } from './contract';

/** P10-S7: the movement (metres) after which iOS records a location point in the background (no time-based mode). */
export const IOS_DISTANCE_FILTER_M = 50;

export type AcceptedConsent = { disclosureVersion: string; policyHash: string; acceptedAt: number };

export function needsTrackingConsent(config: TrackingConfig | null | undefined): boolean {
  return !!config && config.consent.required && !config.consent.accepted;
}

/**
 * The pair to send when the user agrees to what the screen shows. §11.5: `disclosureVersion` null = any version is
 * fine — the request still needs one, so the text version the phone showed is sent (`shownVersion`).
 */
export function consentBody(config: TrackingConfig, shownVersion: string): TrackingConsentRequest {
  return { disclosureVersion: config.consent.disclosureVersion ?? shownVersion, policyHash: config.consent.policyHash };
}

/**
 * Why consent is asked: FIRST (never accepted on this phone), TEXT_CHANGED (new disclosure version), POLICY_CHANGED
 * (same text, new tracking policy). `last` = the last pair this phone accepted (kept on the phone).
 */
export type ConsentReason = 'FIRST' | 'TEXT_CHANGED' | 'POLICY_CHANGED';
export function consentReason(config: TrackingConfig, last: AcceptedConsent | null | undefined): ConsentReason {
  if (!last) return 'FIRST';
  if (config.consent.disclosureVersion !== null && last.disclosureVersion !== config.consent.disclosureVersion) return 'TEXT_CHANGED';
  if (last.policyHash !== config.consent.policyHash) return 'POLICY_CHANGED';
  return 'FIRST';
}

/** A consent accepted offline: kept until sent; dropped when the server's pair moved on (it must be shown again). */
export function queuedConsentStillCurrent(queued: TrackingConsentRequest | null | undefined, config: TrackingConfig | null | undefined): boolean {
  if (!queued || !config) return false;
  const versionOk = config.consent.disclosureVersion === null || queued.disclosureVersion === config.consent.disclosureVersion;
  return versionOk && queued.policyHash === config.consent.policyHash;
}

/** Config with the consent marked accepted locally (offline acceptance waiting to be sent). */
export function withLocalConsent(config: TrackingConfig, queued: TrackingConsentRequest | null | undefined): TrackingConfig {
  return queuedConsentStillCurrent(queued, config) ? { ...config, consent: { ...config.consent, accepted: true } } : config;
}

/** 400 VALIDATION_FAILED with an issue code STALE_VERSION (version or hash not current any more). */
export function isStaleConsent(e: unknown): boolean {
  const err = e as { code?: string; details?: unknown } | null;
  if (!err || err.code !== 'VALIDATION_FAILED') return false;
  const d = err.details;
  const issues = Array.isArray(d) ? d : Array.isArray((d as { issues?: unknown })?.issues) ? ((d as { issues: unknown[] }).issues) : [];
  return issues.some((i) => (i as { code?: unknown })?.code === 'STALE_VERSION');
}

/** Lines of "what is tracked" for the consent screen (values are the server's; labels are i18n keys). */
export type TrackingSummaryLine = { key: 'mode' | 'interval' | 'intervalIos' | 'hours' | 'days' | 'window'; params: Record<string, string | number> };
/**
 * P10-S7: iOS has no time-based background location — the phone records when it has moved about
 * {@link IOS_DISTANCE_FILTER_M} metres (the policy interval is then only the shortest gap), so the iPhone line says that
 * instead of "about every N minutes". This is the summary of the organization's settings, not the versioned
 * disclosure text (`disclosure.*`, whose wording changes only with a new server disclosure version).
 */
export function trackingSummary(c: TrackingConfig, os: string = 'android'): TrackingSummaryLine[] {
  const out: TrackingSummaryLine[] = [{ key: 'mode', params: { mode: c.mode } }];
  if (typeof c.periodicMinutes === 'number' && c.periodicMinutes > 0) {
    out.push(os === 'ios' ? { key: 'intervalIos', params: { minutes: c.periodicMinutes, metres: IOS_DISTANCE_FILTER_M } } : { key: 'interval', params: { minutes: c.periodicMinutes } });
  }
  if (c.trackingStart && c.trackingEnd) out.push({ key: 'hours', params: { start: c.trackingStart, end: c.trackingEnd } });
  if (c.trackingDays) out.push({ key: 'days', params: { days: c.trackingDays } });
  if (c.workWindowOnly) out.push({ key: 'window', params: {} });
  return out;
}
