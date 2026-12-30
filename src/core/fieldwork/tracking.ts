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
export function consentBody(config: TrackingConfig, shownVersion: string, at: Date | null = new Date()): TrackingConsentRequest {
  // 13.B7a-2: `at` null = the server does not take the phone's moment (no DEVICE_CONSENT_TIME capability): not sent.
  return { disclosureVersion: config.consent.disclosureVersion ?? shownVersion, policyHash: config.consent.policyHash, ...(at ? { deviceAcceptedAt: at.toISOString() } : {}) };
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
export function queuedConsentStillCurrent(queued: TrackingConsentRequest | null | undefined, config: { consent: Pick<TrackingConfig['consent'], 'disclosureVersion' | 'policyHash'> } | null | undefined): boolean {
  if (!queued || !config) return false;
  const versionOk = config.consent.disclosureVersion === null || queued.disclosureVersion === config.consent.disclosureVersion;
  return versionOk && queued.policyHash === config.consent.policyHash;
}

/**
 * P11-C85: does a consent given offline, still waiting to be sent, answer the server's refusal? `asked` = the refusal's
 * details (the pair the server wants). A refusal without a pair (older server) leaves the waiting one its chance.
 */
export function waitingConsentAnswers(queued: TrackingConsentRequest | null | undefined, asked: unknown): boolean {
  const pair = asked as { disclosureVersion?: string | null; policyHash?: string } | null | undefined;
  if (!queued || !pair?.policyHash) return !!queued;
  return queuedConsentStillCurrent(queued, { consent: { disclosureVersion: pair.disclosureVersion ?? null, policyHash: pair.policyHash } });
}
/**
 * The stored policy after the server refused, while the new policy is not known: recording is off. The pair stays the one
 * whose settings the phone can show; the new one comes with the next contact.
 */
export function switchedOffConfig(c: TrackingConfig, off: 'CONSENT_REQUIRED' | 'MODE_DISABLED'): TrackingConfig {
  const consent = off === 'CONSENT_REQUIRED' ? { ...c.consent, required: true, accepted: false, acceptedAt: null } : c.consent;
  return { ...c, mode: off === 'MODE_DISABLED' ? 'DISABLED' : c.mode, active: false, inactiveReason: off, consent };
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
export type TrackingSummaryLine = {
  key: 'mode' | 'interval' | 'intervalIos' | 'hours' | 'days' | 'window';
  params: Record<string, string | number>;
  /** The text under tracking.line (default: `key`); the interval lines name their unit (minutes / seconds, plural by count). */
  text?: string;
};

/** Modes that record in the background, and the defaults the tracker uses when the policy leaves the value out. */
const RECORDING_MODES = new Set(['PERIODIC', 'LIVE', 'GEOFENCE']);
export const DEFAULT_PERIODIC_MINUTES = 15;
export const DEFAULT_LIVE_SECONDS = 60;
/**
 * Android report 1 K6: the seconds between two recordings the tracker really asks the OS for (tracker.ts
 * backgroundConfigFor uses this): LIVE `liveSeconds` (at least 10), else `periodicMinutes`; null for a mode that records
 * nothing in the background (DISABLED, CHECKIN_ONLY).
 */
export function recordingIntervalSec(c: Pick<TrackingConfig, 'mode' | 'periodicMinutes' | 'liveSeconds'>): number | null {
  if (!RECORDING_MODES.has(c.mode)) return null;
  if (c.mode === 'LIVE') return Math.max(10, c.liveSeconds ?? DEFAULT_LIVE_SECONDS);
  return Math.max(1, c.periodicMinutes ?? DEFAULT_PERIODIC_MINUTES) * 60;
}
/**
 * P10-S7: iOS has no time-based background location — the phone records when it has moved about
 * {@link IOS_DISTANCE_FILTER_M} metres (the policy interval is then only the shortest gap), so the iPhone line says that
 * instead of "about every N minutes". This is the summary of the organization's settings, not the versioned
 * disclosure text (`disclosure.*`, whose wording changes only with a new server disclosure version).
 */
export function trackingSummary(c: TrackingConfig, os: string = 'android'): TrackingSummaryLine[] {
  const out: TrackingSummaryLine[] = [{ key: 'mode', params: { mode: c.mode } }];
  // Android report 1 K6: the interval of the ACTIVE mode, as the tracker records it (Live: seconds), never a fixed text
  const sec = recordingIntervalSec(c);
  if (sec !== null) {
    const minutes = sec % 60 === 0;
    const count = minutes ? sec / 60 : sec;
    const unit = minutes ? 'Minutes' : 'Seconds';
    out.push(os === 'ios'
      ? { key: 'intervalIos', text: `ios${unit}`, params: { count, metres: IOS_DISTANCE_FILTER_M } }
      : { key: 'interval', text: `every${unit}`, params: { count } });
  }
  if (c.trackingStart && c.trackingEnd) out.push({ key: 'hours', params: { start: c.trackingStart, end: c.trackingEnd } });
  if (c.trackingDays) out.push({ key: 'days', params: { days: c.trackingDays } });
  if (c.workWindowOnly) out.push({ key: 'window', params: {} });
  return out;
}
