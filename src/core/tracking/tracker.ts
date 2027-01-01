/**
 * PHASE10 §2.2 — when the background tracker runs (pure). It runs only while: consent is accepted for the current
 * policy, the attendance day is open (and field work started when policy `attendance.startFieldWorkStep` is on), the
 * mode is PERIODIC / LIVE / GEOFENCE, and now is inside the tracking days / hours. It stops at check-out, consent
 * withdrawal, logout, mode DISABLED or the window end. This only saves battery: the server is the judge.
 */
import type { TrackingConfig } from '../fieldwork/contract';
import { DEFAULT_PERIODIC_MINUTES, IOS_DISTANCE_FILTER_M, needsTrackingConsent, recordingIntervalSec } from '../fieldwork/tracking';
import type { BackgroundConfig } from '../native/types';
import { addDays } from '../calendar';
import { zonedInstant, zonedParts } from '../orgTime';

/**
 * `date` = the attendance day's own date (a night shift: the evening it began). `shiftEnd` (ms): only for a check-in made
 * after midnight and dated the evening before — when that shift ends (P11-M130). `unsent`: the server does not have the
 * check-in yet, so its time is by the phone's clock.
 */
export type TrackDay = { date?: string | null; shiftEnd?: number | null; unsent?: boolean; checkInAt: string | null; checkOutAt: string | null; fieldWorkStartedAt?: string | null } | null;
export type TrackReason = 'NO_CONFIG' | 'MODE_DISABLED' | 'CONSENT_REQUIRED' | 'NOT_CHECKED_IN' | 'CHECKED_OUT' | 'FIELD_WORK_NOT_STARTED' | 'NOT_TRACKING_DAY' | 'OUTSIDE_HOURS';
export type TrackDecision = { run: true; mode: BackgroundConfig['mode'] } | { run: false; reason: TrackReason };

export const BACKGROUND_MODES = ['PERIODIC', 'LIVE', 'GEOFENCE'] as const;
const DAY_SETS: Record<string, readonly number[]> = { MON_FRI: [1, 2, 3, 4, 5], MON_SAT: [1, 2, 3, 4, 5, 6], ALL_DAYS: [0, 1, 2, 3, 4, 5, 6] };

function weekday(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

/** Is a date a tracking day, as far as this phone knows? */
function isTrackingDate(config: TrackingConfig, date: string, timeZone: string): boolean {
  // WORK_DAYS (the employee's calendar) and unknown codes: the server decides; the phone does not guess holidays.
  const set = config.trackingDays ? DAY_SETS[config.trackingDays] : undefined;
  if (set && !set.includes(weekday(date))) return false;
  // … and has it said so for this date (weekly off, holiday), it counts
  if (config.inactiveReason === 'NOT_TRACKING_DAY' && config.serverTime && zonedParts(config.serverTime, timeZone)?.date === date) return false;
  return !(config.decidedBy && !config.decidedBy.trackingDay && config.decidedBy.date === date);
}
/**
 * When the server closes this attendance day by itself, as far as this phone knows (else NaN). A time before the
 * check-in belongs to an older day that was still open when the settings were read.
 */
function closesAt(config: TrackingConfig, day: NonNullable<TrackDay>): number {
  const until = config.decidedBy && config.decidedBy.date === day.date ? Date.parse(config.decidedBy.until ?? '') : NaN;
  return until > Date.parse(day.checkInAt ?? '') ? until : NaN;
}
/**
 * The server's rule (`trackVerdict`, P11-B182): a shift counts as one day. In the second half of hours over midnight the
 * date on which they began decides, without hours the date of the open attendance day. A calendar date that is no
 * tracking day takes positions only of a shift that began before it.
 * Without hours only the server's `until` says when that is: not known here, recording ends at midnight as before.
 */
function shiftCounts(config: TrackingConfig, day: NonNullable<TrackDay>, now: { ms: number; date: string; time: string }, limited: boolean, timeZone: string): boolean {
  const counts = (date: string) => isTrackingDate(config, date, timeZone);
  // a server that judges by the calendar date takes nothing of a day off, also not of last night's open day
  if (config.decidedBy === undefined || !day.date) return counts(now.date);
  // P11-M130: checked in after midnight for the shift that still runs — the server takes this day until the shift ends
  const checkInMs = Date.parse(day.checkInAt ?? '');
  const late = !!day.shiftEnd && checkInMs <= day.shiftEnd && now.ms <= day.shiftEnd;
  // the server looked at this very date: no shift that began before it is open there (closed on the web, a correction).
  // Said before such a check-in, it could not know of it (both times by the same clock).
  const unaware = late && ((day.unsent ? config.askedAt : null) ?? Date.parse(config.serverTime ?? '')) < checkInMs;
  if (config.decidedBy && !config.decidedBy.trackingDay && config.decidedBy.date === now.date && !unaware) return false;
  const { trackingStart: start, trackingEnd: end } = config;
  const second = limited && start! > end! && now.time < end!;
  const before = day.date < now.date;
  // checked in on this very date and dated the day before: last night's shift only when its end is known (`late`)
  const checkIn = zonedParts(day.checkInAt ?? '', timeZone)?.date;
  const checkedInToday = checkIn === now.date;
  const open = before && (late || now.ms <= closesAt(config, day) || (second && !checkedInToday && day.date === addDays(now.date, -1)));
  if (!limited && before && !counts(day.date)) return false; // the evening of a day off, into a working day
  // … also when that evening's check-in is dated the working day before (two days off in a row: review of 5979fd9)
  if (!limited && before && !open && checkIn && checkIn > day.date && !counts(checkIn)) return false;
  const date = second ? addDays(now.date, -1) : !limited && open ? day.date : now.date;
  return counts(date) && (date === now.date || (open && day.date <= date) || counts(now.date));
}

export function trackingDecision(config: TrackingConfig | null, day: TrackDay, opts: { startFieldWorkStep: boolean; now: Date; timeZone: string }): TrackDecision {
  if (!config) return { run: false, reason: 'NO_CONFIG' };
  const mode = (BACKGROUND_MODES as readonly string[]).includes(config.mode) ? (config.mode as BackgroundConfig['mode']) : null;
  if (!mode) return { run: false, reason: 'MODE_DISABLED' };
  if (needsTrackingConsent(config)) return { run: false, reason: 'CONSENT_REQUIRED' };
  if (!day?.checkInAt) return { run: false, reason: 'NOT_CHECKED_IN' };
  if (day.checkOutAt) return { run: false, reason: 'CHECKED_OUT' };
  if (opts.startFieldWorkStep && !day.fieldWorkStartedAt) return { run: false, reason: 'FIELD_WORK_NOT_STARTED' };
  const parts = zonedParts(opts.now.toISOString(), opts.timeZone);
  if (parts) {
    const limited = config.workWindowOnly !== false && !!config.trackingStart && !!config.trackingEnd;
    // check-out forgotten: the server has closed the day by itself and takes nothing any more. When that is, only the
    // server says; for a check-in after midnight the end of its shift is known, and recording ends there without that word
    const closes = closesAt(config, day);
    const ends = Number.isNaN(closes) && day.shiftEnd ? day.shiftEnd : closes;
    if (day.date && opts.now.getTime() > ends) return { run: false, reason: 'NOT_CHECKED_IN' };
    if (!shiftCounts(config, day, { ms: opts.now.getTime(), ...parts }, limited, opts.timeZone)) return { run: false, reason: 'NOT_TRACKING_DAY' };
    if (limited && config.trackingStart && config.trackingEnd) {
      const inside = config.trackingStart <= config.trackingEnd ? parts.time >= config.trackingStart && parts.time < config.trackingEnd : parts.time >= config.trackingStart || parts.time < config.trackingEnd;
      if (!inside) return { run: false, reason: 'OUTSIDE_HOURS' };
    }
  }
  return { run: true, mode };
}

/**
 * P11-C58: the accuracy BALANCED aims at on Android (PRIORITY_BALANCED_POWER_ACCURACY, "block level") and on iOS
 * (kCLLocationAccuracyHundredMeters). A platform fact, not a business rule: the limit itself is the policy's
 * `gps.accuracyThresholdM` that comes with the tracking configuration. The phone saw 4 points in 80 minutes, each at
 * exactly 100 m, against the server's default limit of 50 m: none was used and no route was drawn.
 */
export const BALANCED_AIM_M = 100;
/**
 * P11-C58: what the background task asks the OS for. LIVE: HIGH. Otherwise HIGH when the policy's limit is under what
 * BALANCED aims at (points of BALANCED would be thrown away), BALANCED when the limit is 100 m or more. A limit the
 * configuration does not carry (an older or malformed answer) is not guessed: HIGH, so no point is lost to it.
 */
export function trackingAccuracy(mode: BackgroundConfig['mode'], accuracyThresholdM: number | null | undefined): BackgroundConfig['accuracy'] {
  if (mode === 'LIVE') return 'HIGH';
  if (typeof accuracyThresholdM !== 'number' || !Number.isFinite(accuracyThresholdM)) return 'HIGH';
  return accuracyThresholdM < BALANCED_AIM_M ? 'HIGH' : 'BALANCED';
}

/** OS settings of the background task for a policy (PERIODIC: periodicMinutes, LIVE: liveSeconds; defaults 15 min / 60 s). */
export function backgroundConfigFor(config: TrackingConfig, mode: BackgroundConfig['mode'], texts: { title: string; body: string }): BackgroundConfig {
  // Android report 1 K6: one rule for what is recorded and for what the location notice says (recordingIntervalSec)
  const intervalSec = recordingIntervalSec({ ...config, mode }) ?? DEFAULT_PERIODIC_MINUTES * 60;
  // P10-S7: the distance filter is what iOS records by (it ignores the interval); Android uses the interval alone.
  return { mode, intervalSec, distanceFilterM: IOS_DISTANCE_FILTER_M, accuracy: trackingAccuracy(mode, config.accuracyThresholdM), notificationTitle: texts.title, notificationBody: texts.body };
}

/** The next moment (ms, after `now`) the organization's clock shows `hhmm`; right also in the night the clocks change. */
function nextAt(hhmm: string, now: Date, timeZone: string): number | null {
  const parts = zonedParts(now.toISOString(), timeZone);
  if (!parts) return null;
  const [h, m] = hhmm.split(':').map(Number);
  const [nh, nm] = parts.time.split(':').map(Number);
  let delta = ((h! * 60 + m!) - (nh! * 60 + nm!)) * 60_000;
  if (delta <= 0) delta += 24 * 60 * 60_000;
  const at = now.getTime() - now.getUTCSeconds() * 1000 - now.getUTCMilliseconds() + delta;
  if (zonedParts(new Date(at).toISOString(), timeZone)?.time === hhmm) return at;
  for (const n of [0, 1]) {
    const changed = Date.parse(zonedInstant(addDays(parts.date, n), hhmm, timeZone));
    if (changed > now.getTime()) return changed;
  }
  return at;
}

/** The next time (ms) the decision may change by the clock alone (window start / end), for a re-check timer. */
export function nextWindowEdge(config: TrackingConfig | null, now: Date, timeZone: string): number | null {
  if (!config?.trackingStart || !config.trackingEnd) return null;
  const edges = [config.trackingStart, config.trackingEnd].map((hm) => nextAt(hm, now, timeZone));
  return edges.includes(null) ? null : Math.min(...(edges as number[]));
}

/**
 * Review M6: until when a running tracker may record without the app re-deciding — the next working-hours edge or the
 * organization's next midnight (a new day may not be a tracking day, and needs a new check-in), or the time at which the
 * server closes the open day by itself, or the end of a shift checked in after midnight, whichever is first.
 */
export function trackingUntil(config: TrackingConfig | null, now: Date, timeZone: string, shiftEnd?: number | null): number | null {
  const closes = Date.parse(config?.decidedBy?.until ?? '');
  const all = [nextWindowEdge(config, now, timeZone), nextAt('00:00', now, timeZone), closes > now.getTime() ? closes : null, shiftEnd && shiftEnd > now.getTime() ? shiftEnd : null].filter((x): x is number => x !== null);
  return all.length ? Math.min(...all) : null;
}

/**
 * Until when recording may go on without the app deciding again: not the next edge of the hours or midnight itself, but
 * the first of them after which this same rule says no. An open night shift goes on over midnight: the updates must not
 * stop there, because Android (and expo-location) refuse to start them again while the app is behind the screen.
 * Over at most one midnight (a check-out that was forgotten with the app closed does not record for days): then `over`
 * is false, the day still wants to be recorded, and whoever stops there has to say so.
 */
export function recordingUntil(config: TrackingConfig | null, day: TrackDay, opts: { startFieldWorkStep: boolean; now: Date; timeZone: string }): { until: number | null; over: boolean } {
  const dateOf = (t: number) => zonedParts(new Date(t).toISOString(), opts.timeZone)?.date;
  let date = dateOf(opts.now.getTime());
  let midnights = 0;
  let at = trackingUntil(config, opts.now, opts.timeZone, day?.shiftEnd);
  while (at !== null) {
    const after = new Date(at + 1000);
    if (!trackingDecision(config, day, { ...opts, now: after }).run) return { until: at, over: true };
    // a new date, not the clock showing 00:00: in some zones that hour is skipped once a year
    if (dateOf(at) !== date && ++midnights > 1) return { until: at, over: false };
    date = dateOf(at);
    at = trackingUntil(config, after, opts.timeZone, day?.shiftEnd);
  }
  return { until: null, over: false };
}

/**
 * So long after the check-in the beginning of the hours still belongs to that day. Later the check-out may have been
 * forgotten, and the phone would ask on a day off or in the night.
 */
const BEGINS_WITHIN_MS = 6 * 60 * 60_000;
/**
 * Checked in before the hours: when recording begins, and until when it then goes on. Null: it runs already, or the hours
 * do not begin on this working day. Android may have ended the app until then, so its alarm needs to know (P11-M124).
 */
export function recordingBegins(config: TrackingConfig | null, day: TrackDay, opts: { startFieldWorkStep: boolean; now: Date; timeZone: string }): { at: number; until: number | null } | null {
  const last = Date.parse(day?.checkInAt ?? '') + BEGINS_WITHIN_MS;
  if (trackingDecision(config, day, opts).run) return null;
  let at = trackingUntil(config, opts.now, opts.timeZone, day?.shiftEnd);
  while (at !== null && at <= last) {
    const after = { ...opts, now: new Date(at + 1000) };
    if (trackingDecision(config, day, after).run) return { at, until: recordingUntil(config, day, after).until };
    at = trackingUntil(config, after.now, opts.timeZone, day?.shiftEnd);
  }
  return null;
}
