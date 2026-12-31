package com.sumago.beatplan.recentscover

import androidx.biometric.BiometricManager
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class RecentsCoverModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RecentsCover")

    /** The app lock was switched on or off (or is known at the start). Without a screen: kept for the next one. */
    AsyncFunction("setCovered") { on: Boolean ->
      RecentsCover.remember(appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost(), on)
      appContext.currentActivity?.let { RecentsCover.apply(it, on) }
      Unit
    }.runOnQueue(Queues.MAIN)

    /**
     * P11-M134: is a fingerprint or face set up on this phone? expo-local-authentication only says "not enrolled", also when
     * the sensor cannot be used for the moment. NONE only when Android itself says that there is none.
     */
    AsyncFunction("enrolment") {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      enrolmentOf(BiometricManager.from(context).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK))
    }
  }
}

internal fun enrolmentOf(answer: Int): String = when (answer) {
  BiometricManager.BIOMETRIC_SUCCESS -> "SOME"
  BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "NONE"
  else -> "UNKNOWN" // the sensor is not available for the moment, or Android cannot tell
}
