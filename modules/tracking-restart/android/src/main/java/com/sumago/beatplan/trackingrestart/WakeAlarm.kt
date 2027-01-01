package com.sumago.beatplan.trackingrestart

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.util.Log

private const val TAG = "TrackingRestart"
private const val REQUEST = 0x42505256

/**
 * P11-M133: when Android ends the app while it records, it brings the recording service back only after twice the time
 * since that was last started (30 minutes in the night test of build 9, and it can be longer). But as soon as the app runs
 * again for any reason, the waiting service comes with it. So while recording is meant to run, this alarm does nothing but
 * wake the app: it starts no recording, asks for no position and shows nothing. An app that is alive does not notice it.
 *
 * It hangs on `Recording.until` alone, which the app sets when recording begins and takes back with the check-out, the
 * sign-out, a missing consent or recording switched off; at `until` (end of the hours or the shift) it ends by itself.
 */
internal object WakeAlarm {
  const val EVERY_MS = 5 * 60_000L

  /** After each change of `until`, after a restart of the phone or an update, and after each alarm. Whatever goes wrong here, recording itself goes on. */
  fun follow(context: Context) = try {
    set(context)
  } catch (e: Throwable) {
    Log.w(TAG, "The alarm that wakes the app could not be set", e)
    Unit
  }

  private fun set(context: Context) {
    val alarms = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val intent = PendingIntent.getBroadcast(
      context, REQUEST, Intent(context, WakeReceiver::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    if (!wanted(Recording.until(context), System.currentTimeMillis())) return alarms.cancel(intent)
    // inexact on purpose: needs no permission. In deep sleep Android lets it through about every 9 minutes.
    alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + EVERY_MS, intent)
  }

  /** The next alarm would still come while recording is meant to run. */
  fun wanted(until: Long, now: Long): Boolean = now + EVERY_MS < until
}

/** The alarm of WakeAlarm; only this app can send it. */
class WakeReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = WakeAlarm.follow(context.applicationContext)
}
