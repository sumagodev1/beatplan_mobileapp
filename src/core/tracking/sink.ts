/**
 * Review H5 / M6 / M13 / M14 — where background samples go, also when the app runs headless (the OS relaunched only
 * the location task after Android killed the app: no screen, no store, no listener).
 *
 * - `persistSamples` writes straight to the encrypted GPS buffer (`gps_samples`), so nothing waits in memory.
 * - The tracking window (`active`, `until` = the next working-hours edge or the org's midnight) is saved whenever the
 *   app decides to run or stop the tracker. A delivery outside it is not stored and stops the OS updates — this works
 *   while JS timers are paused, because every OS delivery runs this code. What the platform does not allow: if the OS
 *   delivers nothing after the window end (phone still, or the OS suspended updates), the OS service and its
 *   notification stay until the next delivery or the next app start; no position is recorded in that time.
 * - Simulator H2: no saved window (never decided, or wiped by logout / revoke) means "not tracking": a delivery then
 *   stores nothing (and never re-creates a wiped database) and stops the OS updates.
 * - A location error stops tracking only when the location permission is really gone (M13); then a local
 *   notification says "Location is off — tracking paused" (M14). Other errors (temporary "location unknown") are only
 *   noted.
 */
import { getDb } from '../db/database';
import { SqliteSampleStore } from '../db/sqliteStores';
import { kv } from '../storage';
import { native } from '../native/registry';
import type { BackgroundSample } from '../native/types';
import { GpsBuffer, type SampleStore } from './buffer';

export const TRACKING_WINDOW_KEY = 'tracking.window';
/** `userId`: the person the window was decided for (P10-S8: a background upload sends only for that person). */
/**
 * `from` (simulator round 5 L5): the start of the day's work window (check-in, or field-work start) — the server keeps
 * only points inside [start, check-out]; the OS's first delivery is often its last fix from before the check-in, which
 * the server would always drop: not kept, not sent, not counted.
 */
/** `openedAt` (Phase 11): when recording was switched on this time, on the phone's clock (see openTrackingWindow). */
export type TrackingWindow = { active: boolean; until: number | null; userId?: string | null; from?: number | null; openedAt?: number | null };

let store: SampleStore | null = null;
let buffer: GpsBuffer | null = null;
const randomId = () => {
  // RFC 4122 v4 from Math.random is enough for a batch id (the server keys it per user); crypto when available.
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
};
let makeId: () => string = randomId;

export function trackingStore(): SampleStore {
  return (store ??= new SqliteSampleStore(getDb));
}
export function trackingBuffer(): GpsBuffer {
  return (buffer ??= new GpsBuffer(trackingStore(), { uuid: () => makeId(), now: () => Date.now() }));
}
/** The app passes its uuid (expo-crypto); tests swap the store. */
export function configureTrackingSink(opts: { uuid?: () => string; store?: SampleStore | null }) {
  if (opts.uuid) makeId = opts.uuid;
  if (opts.store !== undefined) {
    store = opts.store;
    buffer = null;
  }
}

export async function saveTrackingWindow(w: TrackingWindow): Promise<void> {
  await kv.setJSON(TRACKING_WINDOW_KEY, w).catch(() => undefined);
}
/**
 * Phase 11 (owner's phone: a point from the time nobody was signed in): recording is on from now. Only points taken
 * after it was switched on count — the system hands over its last known position first, which may come from a signed-out
 * time, a stop or the night. A window that is still open (an app restart, a new policy) keeps the moment it opened.
 */
export async function openTrackingWindow(w: { until: number | null; userId: string | null; from: number | null }): Promise<void> {
  const now = Date.now();
  const before = await kv.getJSON<TrackingWindow>(TRACKING_WINDOW_KEY).catch(() => null);
  const goesOn = before?.active === true && (before.userId ?? null) === w.userId && (typeof before.until !== 'number' || now < before.until);
  // never later than now: a phone clock set back would drop the points until it has caught up
  const openedAt = !goesOn ? now : typeof before.openedAt === 'number' ? Math.min(before.openedAt, now) : null;
  const from = w.from === null ? openedAt : openedAt === null ? w.from : Math.max(w.from, openedAt);
  await saveTrackingWindow({ active: true, until: w.until, userId: w.userId, from, openedAt });
}
/**
 * Phase 11: the system's location updates stop, and that is checked — still registered (or the stop failed): again, at
 * most three times and only while `wanted`. False: not certain; the closed window keeps nothing meanwhile, and every
 * later delivery, app start and return to a signed-out app stops them again.
 */
export async function stopUpdates(wanted: () => boolean = () => true): Promise<boolean> {
  const bg = native().background;
  for (let i = 0; i < 3 && wanted(); i++) {
    const stopped = await bg.stop().then(() => true, () => false);
    const running = await bg.status().then((s) => s.running, () => !stopped);
    if (!running) return true;
  }
  return false;
}
export const TRACKING_WINDOW_START_KEY = 'tracking.windowStart';
/**
 * Review 3bcfab4 #2: the start of a person's work window for a day, on the PHONE's clock (its points carry the phone's
 * time; the check-in is the server's): `start` + the phone's offset when the phone is behind (never later when it is
 * ahead), and never later than a start decided before for the same person and day — also after a restart, while the
 * offset is not known yet. Another person or another day starts afresh. Kept apart from the window (a stop or a break
 * rewrites that one).
 */
export async function decideWindowStart(userId: string | null, day: string | null, start: number | null, clockOffsetMs: number | null): Promise<number | null> {
  if (start === null || !Number.isFinite(start)) return null;
  const allowance = typeof clockOffsetMs === 'number' && Number.isFinite(clockOffsetMs) ? Math.min(0, clockOffsetMs) : 0;
  // Simulator round 6: never a start later than the phone's own now (a server time ahead of a phone whose offset is not
  // known yet would else drop the person's first points of the day).
  let from = Math.min(start + allowance, Date.now());
  const saved = await kv.getJSON<{ userId?: unknown; day?: unknown; from?: unknown }>(TRACKING_WINDOW_START_KEY).catch(() => null);
  if (saved && saved.userId === userId && saved.day === day && typeof saved.from === 'number' && saved.from < from) from = saved.from;
  await kv.setJSON(TRACKING_WINDOW_START_KEY, { userId, day, from }).catch(() => undefined);
  return from;
}

export async function loadTrackingWindow(): Promise<TrackingWindow> {
  const w = await kv.getJSON<TrackingWindow>(TRACKING_WINDOW_KEY).catch(() => null);
  // Nothing saved (a build before this one was tracking): keep everything; the app re-decides when it opens.
  return w && typeof w.active === 'boolean'
    ? { active: w.active, until: typeof w.until === 'number' ? w.until : null, userId: typeof w.userId === 'string' ? w.userId : null, from: typeof w.from === 'number' ? w.from : null }
    : { active: false, until: null, userId: null };
}

/** Samples inside the window vs recorded after it ended / while tracking is off. */
export function splitByWindow(samples: readonly BackgroundSample[], w: TrackingWindow): { inside: BackgroundSample[]; outside: number } {
  if (!w.active) return { inside: [], outside: samples.length };
  const from = typeof w.from === 'number' ? w.from : null;
  if (w.until === null && from === null) return { inside: [...samples], outside: 0 };
  const inside = samples.filter((s) => {
    const t = Date.parse(s.t);
    return Number.isNaN(t) || ((w.until === null || t < w.until) && (from === null || t >= from));
  });
  return { inside, outside: samples.length - inside.length };
}

/**
 * Stores samples (headless or not). Returns how many were stored and whether the window has ended (then the OS
 * updates were stopped here and the caller should re-decide / show why).
 */
export async function persistSamples(samples: readonly BackgroundSample[], now = Date.now()): Promise<{ stored: number; windowEnded: boolean }> {
  const w = await loadTrackingWindow();
  const { inside } = splitByWindow(samples, w);
  const stored = inside.length ? await trackingBuffer().add(inside) : 0;
  const windowEnded = !w.active || (w.until !== null && now >= w.until);
  if (windowEnded) {
    await saveTrackingWindow({ active: false, until: w.until, userId: w.userId ?? null });
    await stopUpdates();
  }
  return { stored, windowEnded };
}

/** Texts of the "tracking paused" notification, set by the app in the person's language (headless has no i18n). */
const PAUSED_TEXT_KEY = 'tracking.pausedText';
export async function savePausedText(t: { title: string; body: string }) {
  await kv.setJSON(PAUSED_TEXT_KEY, t).catch(() => undefined);
}

/**
 * An error from the OS task. Returns true when tracking was stopped because location permission is gone (then the
 * person got a local notification); false for a temporary error (kept running).
 */
export async function handleLocationError(): Promise<boolean> {
  const n = native();
  const fg = await n.permissions.status('location').catch(() => null);
  const usable = fg && (fg.state === 'granted' || fg.state === 'reduced');
  if (usable) return false;
  await n.background.stop().catch(() => undefined);
  await saveTrackingWindow({ active: false, until: null });
  const text = (await kv.getJSON<{ title: string; body: string }>(PAUSED_TEXT_KEY).catch(() => null)) ?? {
    title: 'Beatplan',
    body: 'Location is off — tracking paused. Allow location to resume.',
  };
  await n.push.notifyLocal(text.title, text.body, { v: 1, kind: 'notification', notificationId: null, eventCode: 'TRACKING_PAUSED', route: 'permissions', params: {} }).catch(() => undefined);
  return true;
}
