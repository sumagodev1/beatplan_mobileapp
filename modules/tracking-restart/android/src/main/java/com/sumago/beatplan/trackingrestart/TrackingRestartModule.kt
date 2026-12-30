package com.sumago.beatplan.trackingrestart

import android.app.ActivityManager
import android.content.Context
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.delay

private const val STEP_MS = 500L

class TrackingRestartModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("TrackingRestart")

    /** Epoch ms until which recording may be restored after a restart; 0: not at all. */
    AsyncFunction("setRecordingUntil") { until: Double ->
      Recording.set(context, until.toLong())
    }

    /**
     * Is expo-location's service recording in the foreground? Waits up to `waitMs` for it: after the system ended the
     * app it brings the service back itself, a moment later. (Waiting here, because JavaScript timers may stand still.)
     */
    AsyncFunction("isServiceRunning") Coroutine { waitMs: Double ->
      var left = waitMs.toLong()
      while (!serviceRunning() && left > 0) {
        delay(STEP_MS)
        left -= STEP_MS
      }
      serviceRunning()
    }
  }

  /** Deprecated for other apps' services; an app still gets its own. */
  @Suppress("DEPRECATION")
  private fun serviceRunning(): Boolean {
    val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    return manager.getRunningServices(Int.MAX_VALUE).any { it.foreground && it.service.className == ExpoLocationBridge.SERVICE }
  }
}
