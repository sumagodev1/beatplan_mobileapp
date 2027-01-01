package com.sumago.beatplan.trackingrestart

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

private const val TAG = "TrackingRestart"
private const val REQUEST = 0x42505255

/**
 * P11-M124: checked in before the tracking hours, then Android ended or froze the app. Nothing can begin to record then:
 * Android does not allow the start from behind the screen. So shortly after the hours began this alarm says once "open the
 * app". Set and taken back by the app (setHoursBegin): once recording runs, at the check-out and at the sign-out.
 */
internal object HoursBegin {
  fun set(context: Context, at: Long, until: Long, title: String, body: String) {
    clear(context)
    if (at <= 0L) return
    Recording.edit(context) {
      putLong(Recording.BEGINS, at)
      putLong(Recording.BEGINS_UNTIL, until)
      putString(Recording.TITLE, title)
      putString(Recording.BODY, body)
    }
    arm(context, at + BeginRules.AFTER_MS)
  }

  fun clear(context: Context) {
    if (Recording.begins(context) == 0L) return
    alarms(context).cancel(intent(context))
    if (shown(context)) HandledCheck.takeBack(context)
    Recording.edit(context) {
      putLong(Recording.BEGINS, 0L)
      putBoolean(Recording.BEGIN_SHOWN, false)
    }
  }

  fun shown(context: Context): Boolean = Recording.beginShown(context)

  /** A restart of the phone or an update: alarms and notices are gone, what they were for is not. */
  fun restarted(context: Context) {
    if (Recording.begins(context) == 0L) return
    Recording.edit(context) { putBoolean(Recording.BEGIN_SHOWN, false) }
    arm(context, Recording.begins(context) + BeginRules.AFTER_MS)
  }

  fun look(context: Context) {
    val begins = Recording.begins(context)
    val until = Recording.beginsUntil(context)
    when (BeginRules.next(begins, until, shown(context), HandledCheck.inFront(), System.currentTimeMillis())) {
      BeginStep.NOTHING -> return
      BeginStep.CLEAR -> clear(context)
      BeginStep.LATER -> arm(context, begins + BeginRules.AFTER_MS)
      BeginStep.TELL -> {
        Recording.edit(context) { putBoolean(Recording.BEGIN_SHOWN, true) }
        if (until > 0L) arm(context, until) // the hours are over: it goes
        HandledCheck.tell(context, Trouble.OPEN_APP)
      }
    }
  }

  /** Inexact on purpose: needs no permission. While the phone sleeps deeply it can come some minutes later. */
  private fun arm(context: Context, at: Long) =
    alarms(context).setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent(context))

  private fun alarms(context: Context) = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
  private fun intent(context: Context) = PendingIntent.getBroadcast(
    context, REQUEST, Intent(context, HoursBeginReceiver::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )
}

/** The alarm of HoursBegin; only this app can send it. */
class HoursBeginReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    try {
      HoursBegin.look(context.applicationContext)
    } catch (e: Throwable) {
      Log.w(TAG, "The look at the beginning of the hours failed", e)
    }
  }
}
