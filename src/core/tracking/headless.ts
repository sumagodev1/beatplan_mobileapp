/**
 * P10-S8 (PHASE10 §2.2: upload every 15 minutes or at 200 points) — the upload when the OS delivers positions while the
 * app itself is not running (Android started only the location task; iOS relaunched the app in the background for a
 * location event before any screen). The app, when it runs, uploads through `actions.uploadGps` instead: a delivery
 * goes to its listener and this path is not used (one sender at a time).
 *
 * Every rule the app follows is followed here, from what the phone has stored:
 *  - the person: signed in (a refresh token is stored) and the same person the tracking window was decided for;
 *  - the device is not revoked and this build is not blocked (stored by the app or by an earlier answer);
 *  - tracking hours: nothing outside the window is stored; what was recorded inside it is sent (also on the last
 *    delivery of the day, when the window closes);
 *  - due: 200 waiting points or 15 minutes since the last upload, and not in the pause after a failed upload;
 *  - online, a short time budget (at most 2 batches, the request has its own timeout), a lease so two senders never
 *    run together, and the SAME batch id when a batch is sent again (the server stores it once);
 *  - a failure keeps every point (the next try after a pause; the app sends them at the latest on its next sync).
 */
import { kv } from '../storage';
import type { BackgroundSample } from '../native/types';
import type { BatchAnswer, BatchWire } from './buffer';
import { closeTrackingWindow, forgetServiceNotice, loadTrackingWindow, noticeServiceGone, persistSamples, saveTrackingWindow, stopUpdates, trackingBuffer, trackingStore, type TrackingWindow } from './sink';

export const HEADLESS_LEASE_KEY = 'tracking.upload.lease';
/** Set from a background answer (DEVICE_REVOKED / FORCE_UPDATE_REQUIRED …); cleared by the app when it runs. */
export const HEADLESS_BLOCKED_KEY = 'tracking.upload.blocked';
export const HEADLESS_BUDGET_MS = 20_000;
export const HEADLESS_MAX_BATCHES = 2;
/** Answers that stop background sending until the app has run (it handles them with its own screens). */
const BLOCKING = new Set(['DEVICE_REVOKED', 'FORCE_UPDATE_REQUIRED', 'MAINTENANCE_BLOCKED', 'UNAUTHENTICATED', 'SESSION_REVOKED', 'ACCOUNT_INACTIVE', 'TENANT_SUSPENDED']);

export type HeadlessDeps = {
  now: () => number;
  isOnline: () => Promise<boolean>;
  /** The signed-in person on this phone, or null when nobody is signed in. */
  signedInUser: () => Promise<string | null>;
  /** This build is below the minimum / blocked by the stored version policy. */
  updateRequired: () => Promise<boolean>;
  send: (b: BatchWire) => Promise<BatchAnswer>;
  provider: BackgroundSample['provider'];
  /** Does an attendance entry (check-in, start of field work …) wait on the phone that the server does not know yet? */
  attendanceWaiting: () => Promise<boolean>;
};

export type HeadlessOutcome =
  | 'SENT' | 'DAY_CLOSED' | 'NOT_DUE' | 'NOTHING_WAITING' | 'OFFLINE' | 'BUSY' | 'SIGNED_OUT' | 'OTHER_PERSON' | 'BLOCKED' | 'UPDATE_REQUIRED' | 'FAILED';

let deps: HeadlessDeps | null = null;
/** Set by the task module (live app) or a test; null: background deliveries are only stored. */
export function configureHeadless(d: HeadlessDeps | null) {
  deps = d;
}

const codeOf = (e: unknown) => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : null;
};

/** One OS delivery with no app listening: store (window rules), then send if due. */
export async function deliverHeadless(samples: readonly BackgroundSample[]): Promise<HeadlessOutcome | null> {
  const now = deps?.now() ?? Date.now();
  const r = await persistSamples(samples, now);
  // Simulator round 3 T2: the tracking hours ended while the app was not running — everything waiting goes now.
  if (r.windowEnded) await trackingBuffer().requestFlush().catch(() => undefined);
  // Stored first; a failed send never throws back to the hub (which would keep the points in memory a second time).
  const sent = deps ? await uploadInBackground(deps).catch((): HeadlessOutcome => 'FAILED') : null;
  // Last: the upload may just have heard that the day is closed, or nobody is signed in any more.
  if (!r.windowEnded && sent !== 'SIGNED_OUT' && sent !== 'OTHER_PERSON' && sent !== 'DAY_CLOSED') await noticeServiceGone().catch(() => false);
  return sent;
}

export async function uploadInBackground(d: HeadlessDeps): Promise<HeadlessOutcome> {
  const now = d.now();
  if (await kv.getItem(HEADLESS_BLOCKED_KEY).catch(() => null)) return 'BLOCKED';
  const user = await d.signedInUser().catch(() => null);
  if (!user) return 'SIGNED_OUT';
  const w = await loadTrackingWindow();
  if (!w.userId || w.userId !== user) return 'OTHER_PERSON';
  if (await d.updateRequired().catch(() => false)) return 'UPDATE_REQUIRED';
  const buffer = trackingBuffer();
  if (!(await trackingStore().count())) return 'NOTHING_WAITING';
  if (!(await buffer.due())) return 'NOT_DUE';
  if (!(await d.isOnline().catch(() => false))) return 'OFFLINE';
  const lease = Number((await kv.getItem(HEADLESS_LEASE_KEY).catch(() => null)) ?? 0);
  if (lease > now) return 'BUSY';
  await kv.setItem(HEADLESS_LEASE_KEY, String(now + HEADLESS_BUDGET_MS)).catch(() => undefined);
  try {
    let answer: BatchAnswer | null = null;
    const r = await buffer.upload(async (b) => (answer = await d.send(b)), d.provider, HEADLESS_MAX_BATCHES);
    if (!r.stoppedBy) return (await closedOnServer(d, answer)) && (await stopRecording(w)) ? 'DAY_CLOSED' : 'SENT';
    const code = codeOf(r.stoppedBy);
    if (code && BLOCKING.has(code)) {
      // The app decides what follows (wipe on revoke, update screen, sign-in); until it runs nothing more is sent
      // and — revoked or signed out on the server — the OS updates stop.
      await kv.setItem(HEADLESS_BLOCKED_KEY, code).catch(() => undefined);
      if (code !== 'FORCE_UPDATE_REQUIRED' && code !== 'MAINTENANCE_BLOCKED') {
        await saveTrackingWindow({ active: false, until: null, userId: w.userId });
        await stopUpdates();
      }
      return 'BLOCKED';
    }
    return 'FAILED';
  } finally {
    await kv.removeItem(HEADLESS_LEASE_KEY).catch(() => undefined);
  }
}

/**
 * The server says "not checked in" (automatic check-out, web, correction) and nothing on the phone says otherwise. An
 * entry that waits, or a phone whose storage cannot be read: recording goes on, the app decides when it runs.
 */
async function closedOnServer(d: HeadlessDeps, answer: BatchAnswer | null): Promise<boolean> {
  if (!answer || answer.active || answer.inactiveReason !== 'NOT_CHECKED_IN') return false;
  return !(await d.attendanceWaiting().catch(() => true));
}
async function stopRecording(w: TrackingWindow): Promise<true> {
  await closeTrackingWindow(w);
  if (!(await loadTrackingWindow()).active) await stopUpdates();
  return true;
}

/** The app runs again: it handles what stopped background sending itself. */
export async function clearHeadlessBlock(): Promise<void> {
  await kv.removeItem(HEADLESS_BLOCKED_KEY).catch(() => undefined);
  await forgetServiceNotice();
}
