package com.sumago.beatplan.recentscover

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CoverRuleTest {
  private val rule = CoverRule()
  private fun lost(lockOn: Boolean = true, split: Boolean = false) = rule.coversAt(false, lockOn, split)
  private fun back() = rule.coversAt(true, true, false)

  @Test fun `recent apps with the lock on, and gone when the app is back`() {
    assertTrue(lost())
    assertFalse(back())
    assertTrue(lost())
  }

  @Test fun `not without the lock, not in split screen`() {
    assertFalse(lost(lockOn = false))
    assertFalse(lost(split = true))
  }

  @Test fun `not behind what the app opened itself, but again after coming back from it`() {
    rule.opensItself()
    assertFalse(lost())
    assertFalse(back())
    assertTrue(lost())
  }
}
