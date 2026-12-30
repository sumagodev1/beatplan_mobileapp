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
/**
 * Phase 11 — `openedAt`: when recording was switched on this time, on the phone's clock; only points taken after it count
 * (see openTrackingWindow). `aheadMs`: how far the phone's clock is ahead of the server's; satellite positions carry the
 * true time, so on such a phone they look older than `openedAt`. `delivered`: positions came since the opening.
 * `openedBefore`: the opening on the clock as it was before it was set back (the latest, if that happened more than once).
 */
export type TrackingWindow = { active: boolean; until: number | null; userId?: string | null; from?: number | null; openedAt?: number | null; aheadMs?: number; delivered?: boolean; openedBefore?: number | null };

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

export function saveTrackingWindow(w: TrackingWindow): Promise<void> {
  return changeWindow(() => w);
}
/**
 * Every change of the saved window, one after the other: what a delivery or the server's time notes in it is based on
 * the window as it is then, and can never open one again that was closed meanwhile (sign-out).
 */
let windowTurn: Promise<unknown> = Promise.resolve();
const restartUntil = async (until: number | null) => native().background.setRestartUntil?.(until).catch(() => undefined);
function changeWindow(change: (saved: TrackingWindow | null) => TrackingWindow | null): Promise<void> {
  const mine = windowTurn.then(async () => {
    const next = change(await kv.getJSON<TrackingWindow>(TRACKING_WINDOW_KEY).catch(() => null));
    if (!next) return;
    // Closed: the phone forgets first that recording may come back after a restart, then the window is saved.
    const until = next.active ? next.until : null;
    if (until === null) await restartUntil(null);
    await kv.setJSON(TRACKING_WINDOW_KEY, next);
    if (until !== null) await restartUntil(until);
  });
  windowTurn = mine.catch(() => undefined);
  return mine.catch(() => undefined);
}
/** Closes the window that was open when `w` was read; one opened since then stays. */
export function closeTrackingWindow(w: TrackingWindow): Promise<void> {
  return changeWindow((saved) => (saved?.active && saved.openedAt === w.openedAt ? { active: false, until: null, userId: saved.userId ?? null } : null));
}
/**
 * Phase 11 (owner's phone: a point from the time nobody was signed in): recording is on from now. Only points taken
 * after it was switched on count — the system hands over its last known position first, which may come from a signed-out
 * time, a stop or the night. A window that is still open (an app restart, a new policy) keeps the moment it opened.
 */
export async function openTrackingWindow(w: { until: number | null; userId: string | null; from: number | null; clockOffsetMs?: number | null }): Promise<{ opened: boolean }> {
  const now = Date.now();
  let opened = false;
  await changeWindow((saved) => {
    const before = saved && afterClockSetBack(saved, now);
    const goesOn = before?.active === true && (before.userId ?? null) === w.userId && (typeof before.until !== 'number' || now < before.until);
    const openedAt = !goesOn ? now : typeof before.openedAt === 'number' ? before.openedAt : null;
    if (!goesOn) openedHere = performance.now();
    const aheadMs = typeof w.clockOffsetMs === 'number' ? Math.max(0, w.clockOffsetMs) : goesOn ? (before.aheadMs ?? 0) : 0;
    opened = !goesOn;
    return { active: true, until: w.until, userId: w.userId, from: w.from, openedAt, aheadMs, delivered: goesOn && before.delivered === true, openedBefore: goesOn ? (before.openedBefore ?? null) : null };
  });
  return { opened };
}
/** Phase 11: the server's time was heard while recording: how far ahead this phone's clock is. */
export async function noteClockAhead(clockOffsetMs: number | null): Promise<void> {
  if (clockOffsetMs === null) return;
  const aheadMs = Math.max(0, clockOffsetMs);
  await changeWindow((w) => (w?.active && Math.abs((w.aheadMs ?? 0) - aheadMs) > 1000 ? { ...w, aheadMs } : null));
}
/** When the window was opened by this run of the app, on a clock that is never set (it stands still in deep sleep). */
let openedHere: number | null = null;
/**
 * How old a position may be when it is handed over right after the clock was set back. Only needed when another run of
 * the app opened the window: signing in, opening it, ending the app, starting it and setting the clock within these
 * five seconds would be needed to let a position from the signed-out time through.
 */
export const HANDED_OVER_MS = 5000;
/**
 * The phone's clock was set back while recording: the opening lies in the future, and every point would be dropped until
 * the clock has caught up. The opening moves to just before now — never further back than it can really have been.
 */
export function afterClockSetBack(w: TrackingWindow, now: number): TrackingWindow {
  if (!w.active || typeof w.openedAt !== 'number' || w.openedAt <= now) return w;
  // opened by this run: exactly that long ago (never more); else only what was just handed over
  const since = openedHere === null ? HANDED_OVER_MS : performance.now() - openedHere;
  return { ...w, openedAt: now - since, openedBefore: Math.max(w.openedAt, w.openedBefore ?? 0), aheadMs: 0 };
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
    const running = await bg.status().then((s) => (s.unknown ? !stopped : s.running), () => !stopped);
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
    ? { active: w.active, until: typeof w.until === 'number' ? w.until : null, userId: typeof w.userId === 'string' ? w.userId : null, from: typeof w.from === 'number' ? w.from : null, openedAt: typeof w.openedAt === 'number' ? w.openedAt : null, aheadMs: typeof w.aheadMs === 'number' ? w.aheadMs : 0, delivered: w.delivered === true, openedBefore: typeof w.openedBefore === 'number' ? w.openedBefore : null }
    : { active: false, until: null, userId: null };
}

/** The server's time is known only to within the answer's time on the way. */
const CLOCK_SLACK_MS = 2000;
/** Samples inside the window vs recorded after it ended / while tracking is off. */
export function splitByWindow(samples: readonly BackgroundSample[], saved: TrackingWindow, now = Date.now(), asked = false): { inside: BackgroundSample[]; outside: number } {
  const w = afterClockSetBack(saved, now);
  if (!w.active) return { inside: [], outside: samples.length };
  const from = typeof w.from === 'number' ? w.from : null;
  const openedAt = typeof w.openedAt === 'number' ? w.openedAt : null;
  if (w.until === null && from === null && openedAt === null) return { inside: [...samples], outside: 0 };
  // The clock is ahead: a position taken now looks `aheadMs` old, exactly like one of that age from before the opening.
  // The system hands such an old one over first, so the first delivery after the opening does not get this allowance.
  const ahead = w.aheadMs ?? 0;
  const satelliteTime = (t: number) => ahead > 0 && (asked || w.delivered === true) && openedAt !== null && t >= openedAt - ahead && t <= now - ahead + CLOCK_SLACK_MS;
  // set back while recording: a time still to come is the old clock's, so the old opening decides about it
  const oldClock = (t: number) => typeof w.openedBefore === 'number' && t > now + CLOCK_SLACK_MS && t < w.openedBefore;
  const inside = samples.filter((s) => {
    const t = Date.parse(s.t);
    if (oldClock(t)) return false;
    return Number.isNaN(t) || ((w.until === null || t < w.until) && (from === null || t >= from) && (openedAt === null || t >= openedAt || satelliteTime(t)));
  });
  return { inside, outside: samples.length - inside.length };
}

/**
 * Stores samples (headless or not). Returns how many were stored and whether the window has ended (then the OS
 * updates were stopped here and the caller should re-decide / show why).
 */
export async function persistSamples(samples: readonly BackgroundSample[], now = Date.now(), asked = false): Promise<{ stored: number; windowEnded: boolean }> {
  const saved = await loadTrackingWindow();
  const w = afterClockSetBack(saved, now);
  const { inside } = splitByWindow(samples, w, now, asked);
  // the position the app asked for itself says nothing about what the system still hands over
  const first = !asked && w.active && !!w.aheadMs && !w.delivered && samples.length > 0;
  if (first || w !== saved) await changeWindow((x) => (x?.active && x.openedAt === saved.openedAt ? { ...x, openedAt: w.openedAt, openedBefore: w.openedBefore ?? null, aheadMs: w.aheadMs, delivered: x.delivered === true || first } : null));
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

/** The same for "Open the app so your day goes on being recorded" (noticeServiceGone in headless.ts). */
const REOPEN_TEXT_KEY = 'tracking.reopenText';
const REOPEN_NOTICED_KEY = 'tracking.reopenNoticed';
export async function saveReopenText(t: { title: string; body: string }) {
  await kv.setJSON(REOPEN_TEXT_KEY, t).catch(() => undefined);
}
/** Android brings the service back a moment after it ended the app; after that long it does not come. */
const SERVICE_WAIT_MS = 5000;
/**
 * Phase 11, Android: positions still arrive now and then, but the service that records the day does not run (restart of
 * the phone, app update). The person is asked once to open the app; the next time only after it ran again.
 */
export async function noticeServiceGone(): Promise<boolean> {
  const n = native();
  if (!n.background.serviceRunning) return false;
  const noticed = !!(await kv.getItem(REOPEN_NOTICED_KEY).catch(() => null));
  // cannot be told: no notice
  if (await n.background.serviceRunning(noticed ? 0 : SERVICE_WAIT_MS).catch(() => true)) {
    if (noticed) await forgetServiceNotice();
    return false;
  }
  // decided on what is true now: the day may have been closed while waiting
  const w = await loadTrackingWindow();
  if (noticed || !w.active || (w.until !== null && Date.now() >= w.until)) return false;
  const text = (await kv.getJSON<{ title: string; body: string }>(REOPEN_TEXT_KEY).catch(() => null)) ?? {
    title: 'Beatplan',
    body: 'Open the app so your day goes on being recorded.',
  };
  await kv.setItem(REOPEN_NOTICED_KEY, '1').catch(() => undefined);
  await n.push.notifyLocal(text.title, text.body, { v: 1, kind: 'notification', notificationId: null, eventCode: 'TRACKING_REOPEN', route: 'attendance', params: {} }).catch(() => undefined);
  return true;
}
export async function forgetServiceNotice(): Promise<void> {
  await kv.removeItem(REOPEN_NOTICED_KEY).catch(() => undefined);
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
