package com.sumago.beatplan.trackingrestart

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KeptNoticeTest {
  private val said = 1_000_000_000L

  @Test fun `shown again after a restart, for the length of a day in the field`() {
    assertTrue(KeptNotice.stillSaid(said, said + 60_000L))
    assertFalse(KeptNotice.stillSaid(said, said + 12 * 3_600_000L))
  }

  @Test fun `not when nothing is kept, and not when the clock was set back`() {
    assertFalse(KeptNotice.stillSaid(0L, said))
    assertFalse(KeptNotice.stillSaid(said, said - 1L))
  }
}
