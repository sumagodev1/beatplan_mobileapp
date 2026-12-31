package com.sumago.beatplan.trackingrestart

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WakeAlarmTest {
  private val now = 1_000_000_000L

  @Test fun `while recording is meant to run`() = assertTrue(WakeAlarm.wanted(now + 3_600_000L, now))

  @Test fun `not when recording is off - check-out, sign-out, consent, switched off`() = assertFalse(WakeAlarm.wanted(0L, now))

  @Test fun `not past the end of the hours or the shift`() {
    assertFalse(WakeAlarm.wanted(now - 1L, now))
    assertFalse(WakeAlarm.wanted(now + WakeAlarm.EVERY_MS, now))
  }
}
