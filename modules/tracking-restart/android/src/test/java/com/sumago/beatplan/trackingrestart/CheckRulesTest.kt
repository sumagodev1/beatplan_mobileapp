package com.sumago.beatplan.trackingrestart

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val T0 = 1_000_000L
private const val WAIT = 1_350_000L // 15 minutes × 1.5

class CheckRulesTest {
  private val restart = CheckState(asked = T0, asks = 1, handled = 0L, replaced = false, silentBefore = false)
  private val update = restart.copy(replaced = true)
  private fun next(s: CheckState, after: Long) = CheckRules.next(s, s.asked + after, WAIT)

  @Test fun `after an update the first request never counts, also when it was answered at once`() {
    assertEquals(CheckStep.ASK, next(update, 15_000L))
    assertEquals(CheckStep.ASK, next(update.copy(handled = T0 + 8_000L), 15_000L))
  }

  @Test fun `after a restart an answered first request is only waited for`() {
    assertEquals(CheckStep.WAIT, next(restart.copy(handled = T0 + 8_000L), 15_000L))
  }

  @Test fun `an answer soon after the request proves nothing, a later one does`() {
    assertFalse(CheckRules.proven(update.copy(handled = T0 + 59_999L)))
    assertEquals(CheckStep.DONE, next(update.copy(handled = T0 + 300_000L), 300_001L))
  }

  @Test fun `an answer to an earlier request does not count for the last one`() {
    val s = update.copy(asked = T0 + 15_000L, asks = 2, handled = T0 + 8_000L)
    assertEquals(CheckStep.ASK, next(s, 45_000L))
    assertTrue(CheckRules.tell(s))
  }

  @Test fun `without any answer it asks four times and then looks, within about six minutes`() {
    var s = update
    var at = T0
    while (true) {
      at += CheckRules.lookAfter(s.asks, WAIT)
      if (CheckRules.next(s, at, WAIT) != CheckStep.ASK) break
      s = s.copy(asked = at, asks = s.asks + 1)
    }
    assertEquals(4, s.asks)
    assertEquals(CheckStep.LOOK, CheckRules.next(s, at, WAIT))
    assertEquals(360_000L, at - T0)
    assertTrue(CheckRules.tell(s))
  }

  @Test fun `answered and then silent for a whole wait, told only the second time`() {
    val s = update.copy(asks = 2, handled = T0 + 5_000L)
    assertEquals(CheckStep.WAIT, next(s, WAIT - 1))
    assertEquals(CheckStep.LOOK, next(s, WAIT))
    assertFalse(CheckRules.tell(s))
    assertTrue(CheckRules.tell(s.copy(silentBefore = true)))
  }

  @Test fun `after the quick requests the normal wait counts`() {
    assertEquals(180_000L, CheckRules.lookAfter(4, WAIT))
    assertEquals(WAIT, CheckRules.lookAfter(5, WAIT))
  }
}
