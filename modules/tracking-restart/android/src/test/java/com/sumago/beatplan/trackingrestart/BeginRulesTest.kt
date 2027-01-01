package com.sumago.beatplan.trackingrestart

import org.junit.Assert.assertEquals
import org.junit.Test

private const val NINE = 1_000_000_000L
private const val SIX = NINE + 32_400_000L

class BeginRulesTest {
  private fun next(now: Long, begins: Long = NINE, until: Long = SIX, shown: Boolean = false, inFront: Boolean = false) =
    BeginRules.next(begins, until, shown, inFront, now)

  @Test fun `the hours have begun and nothing records - the person is told, once`() {
    assertEquals(BeginStep.TELL, next(NINE + BeginRules.AFTER_MS))
    assertEquals(BeginStep.NOTHING, next(NINE + 600_000L, shown = true))
  }

  @Test fun `recording, checked out or signed out - nothing is set any more`() = assertEquals(BeginStep.NOTHING, next(NINE + 1L, begins = 0L))

  @Test fun `the open app begins by itself`() = assertEquals(BeginStep.NOTHING, next(NINE + 1L, inFront = true))

  @Test fun `after the hours the notice goes, and a late alarm says nothing`() {
    assertEquals(BeginStep.CLEAR, next(SIX, shown = true))
    assertEquals(BeginStep.CLEAR, next(SIX + 1L))
    assertEquals(BeginStep.TELL, next(SIX, until = 0L))
  }

  @Test fun `the clock was set back - later`() = assertEquals(BeginStep.LATER, next(NINE - 1L))
}
