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
      // off (check-out, sign-out, a missing consent): nothing to look at. On is also noted by the closed app.
      if (until <= 0.0) HandledCheck.end(context, recording = false)
      val kept = Recording.set(context, until.toLong())
      WakeAlarm.follow(context)
      kept
    }

    /**
     * P11-M105: the words of the notices, in the person's language, and how long to wait for a handled position. Only the
     * running app calls it, just before it asks for positions itself: what was looked at after a restart is over.
     */
    AsyncFunction("setNotice") { title: String, body: String, waitMs: Double, offTitle: String, offBody: String, permissionBody: String ->
      Recording.edit(context) {
        putString(Recording.TITLE, title)
        putString(Recording.BODY, body)
        putLong(Recording.WAIT, waitMs.toLong())
        putString(Recording.OFF_TITLE, offTitle)
        putString(Recording.OFF_BODY, offBody)
        putString(Recording.PERMISSION_BODY, permissionBody)
      }
      HandledCheck.appRuns(context)
    }

    /** What the service's own notice says while recording does not work; before setNotice, which looks at once. */
    AsyncFunction("setServiceNotice") { title: String, body: String ->
      Recording.edit(context) {
        putString(Recording.SERVICE_TITLE, title)
        putString(Recording.SERVICE_BODY, body)
      }
    }

    /** A delivery of the system was handled (stored, or not due). */
    AsyncFunction("noteHandled") {
      HandledCheck.handled(context)
    }

    /** P11-M124: checked in, the hours begin at `at` (0: nothing to wait for) and recording then goes on until `until` (0: open). */
    AsyncFunction("setHoursBegin") { at: Double, until: Double, title: String, body: String ->
      HoursBegin.set(context, at.toLong(), until.toLong(), title, body)
    }

    /** P11-M132: the app has just said that the agreement is missing: said again after a restart of the phone. Empty: over. */
    AsyncFunction("setKeptNotice") { title: String, body: String ->
      if (body.isEmpty()) KeptNotice.drop(context) else KeptNotice.keep(context, title, body)
    }

    AsyncFunction("isNoticeShown") {
      HandledCheck.noticeShown(context)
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
