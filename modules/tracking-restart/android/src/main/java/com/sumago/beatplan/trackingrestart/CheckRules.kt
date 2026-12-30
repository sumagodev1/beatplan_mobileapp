package com.sumago.beatplan.trackingrestart

/**
 * P11-C87 / P11-M105: what the check after a restart or an update does next. Pure (CheckRulesTest.kt); all times are
 * milliseconds since the phone started.
 *
 * After an update Google Play services removed the request for positions 0.14 to 0.23 s after it was made (6 of 6 on
 * c1b1721), and cannot be asked whether one is there. So only a position proves it, and only one that the app handled a
 * while after the last request: an earlier one may be the answer to a request that is gone since.
 */
internal data class CheckState(
  /** When the last request was made, and the how-manieth it was. */
  val asked: Long,
  val asks: Int,
  /** When the app last handled a delivery; 0: not yet. */
  val handled: Long,
  /** After an update of the app: the first request does not count. */
  val replaced: Boolean,
  /** A whole wait has passed once already without a delivery although the phone had a position. */
  val silentBefore: Boolean,
  /** Positions only come when the phone has moved (places mode); known as soon as the check has asked itself. */
  val byDistance: Boolean = false,
)

internal enum class CheckStep {
  /** Positions come: nothing more to check. */
  DONE,
  /** Ask for positions again. */
  ASK,
  /** Answered, not proven yet: look again when a whole wait has passed since the request. */
  WAIT,
  /** Nothing came: has the phone a position at all? */
  LOOK,
}

internal object CheckRules {
  /** Longer than the app needs from nothing to a handled position. */
  const val SETTLE_MS = 60_000L
  /** After the first, second … request, until it is looked at. Without an answer: about 6 minutes in all. */
  val SOON_MS = longArrayOf(15_000L, 45_000L, 120_000L, 180_000L)

  /**
   * What stands in the way of recording, if it is known. "While using the app" is enough for what the open app started,
   * also behind the screen; nothing is said then. A process that Android started itself (restart, update, the app was
   * ended) gets no position with it until the app is opened.
   */
  fun trouble(allowed: Boolean, always: Boolean, switchedOn: Boolean, askedInFront: Boolean): Trouble? = when {
    !allowed -> Trouble.PERMISSION
    !switchedOn -> Trouble.LOCATION_OFF
    !always && !askedInFront -> Trouble.OPEN_APP
    else -> null
  }

  /**
   * By distance a phone at rest gets one position for each request and then none, all day: there the answer to the last
   * request is proof enough (after an update not to the first one, which Google Play services removes).
   */
  fun proven(s: CheckState): Boolean =
    if (s.byDistance) s.handled > s.asked && !(s.replaced && s.asks < 2) else s.handled >= s.asked + SETTLE_MS

  fun next(s: CheckState, now: Long, waitMs: Long): CheckStep {
    if (proven(s)) return CheckStep.DONE
    if (s.replaced && s.asks < 2) return CheckStep.ASK
    if (s.handled <= s.asked) return if (s.asks < SOON_MS.size) CheckStep.ASK else CheckStep.LOOK
    return if (now - s.asked < waitMs) CheckStep.WAIT else CheckStep.LOOK
  }

  /** After the request number `asks`: when to look again. */
  fun lookAfter(asks: Int, waitMs: Long): Long = if (asks <= SOON_MS.size) minOf(SOON_MS[asks - 1], waitMs) else waitMs

  /**
   * The phone has a position. No request was answered: the person is told. The last one was answered and then nothing came
   * for a whole wait: only the second time, because a phone at rest may hold deliveries back.
   */
  fun tell(s: CheckState): Boolean = s.handled <= s.asked || s.silentBefore
}
