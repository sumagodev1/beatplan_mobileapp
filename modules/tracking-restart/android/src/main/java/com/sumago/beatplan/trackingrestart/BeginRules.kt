package com.sumago.beatplan.trackingrestart

internal enum class BeginStep { NOTHING, TELL, LATER, CLEAR }

/** P11-M124: what the alarm at the beginning of the hours does. Pure (BeginRulesTest.kt); times are epoch milliseconds, 0: none. */
internal object BeginRules {
  /** An app that is still awake begins by itself in the first seconds. */
  const val AFTER_MS = 120_000L

  /** What is still set here has not begun to record: the app takes it back as soon as it does. */
  fun next(begins: Long, until: Long, shown: Boolean, inFront: Boolean, now: Long): BeginStep = when {
    begins == 0L -> BeginStep.NOTHING
    until in 1..now -> BeginStep.CLEAR
    now < begins -> BeginStep.LATER // the clock was set back
    shown || inFront -> BeginStep.NOTHING
    else -> BeginStep.TELL
  }
}
