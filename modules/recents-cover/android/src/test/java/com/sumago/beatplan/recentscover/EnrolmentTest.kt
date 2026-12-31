package com.sumago.beatplan.recentscover

import androidx.biometric.BiometricManager
import org.junit.Assert.assertEquals
import org.junit.Test

class EnrolmentTest {
  @Test fun `none only when Android says so`() {
    assertEquals("NONE", enrolmentOf(BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED))
    assertEquals("SOME", enrolmentOf(BiometricManager.BIOMETRIC_SUCCESS))
    for (other in listOf(
      BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE, BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE,
      BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED, BiometricManager.BIOMETRIC_ERROR_UNSUPPORTED, BiometricManager.BIOMETRIC_STATUS_UNKNOWN,
    )) assertEquals("UNKNOWN", enrolmentOf(other))
  }
}
