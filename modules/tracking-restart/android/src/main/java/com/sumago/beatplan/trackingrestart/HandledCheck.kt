package com.sumago.beatplan.trackingrestart

import android.Manifest
import android.annotation.SuppressLint
import android.app.ActivityManager
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.os.SystemClock
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import com.google.android.gms.location.CurrentLocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority

private const val TAG = "TrackingRestart"
private const val CHANNEL = "beatplan.recording"
private const val NOTICE_ID = 0x42505254
/** The app's own notice about recording (NOTICE_ID in src/core/tracking/sink.ts); expo-notifications shows it with this tag and id 0. */
private const val APP_NOTICE = "beatplan-recording"
/** On the service's notice: its words are ours at the moment. */
private const val NOT_RECORDING = "beatplan.notRecording"
private const val LOOK_MS = 20_000L
/** The service puts its notice up first. */
private const val SERVICE_MS = 5_000L

/** Why nothing is recorded: what the person is told. */
internal enum class Trouble {
  /** Positions do not come, nobody handles them, or only the opened app may ask for them (CheckRules.trouble). */
  OPEN_APP,
  /** Known for certain, and the person can change it; also in the middle of the day (see watch). */
  LOCATION_OFF,
  /** No permission to use the location at all. */
  PERMISSION,
}

/**
 * P11-M105 / P11-C87: recording was restored after a restart or an update, but do positions really come, and does the app
 * handle them? Looked at without any JavaScript, by the rules in CheckRules: ask again a few times; if still nothing comes
 * although the phone has a position, the person is told once to open the app, and the notice "recording" of the service says
 * that nothing is recorded right now. It goes on asking, and when positions come after all, the notice is put back.
 *
 * Location switched off, or no permission to use it: said at once, with words of its own. A phone without a
 * position (a cellar) or in deep sleep has nothing to handle, so there is nothing to say. Never
 * after a sign-out or outside the tracking hours: then the app has set "until" to 0, or it has passed.
 */
internal object HandledCheck {
  /** In this process the app itself, in front, went on to record: then "while using the app" is enough until the process ends. */
  @Volatile private var askedInFront = false

  private fun now() = SystemClock.elapsedRealtime().coerceAtLeast(1L)

  /** Before the restoration (it makes the first request), so that nothing handled right away is missed. */
  fun begin(context: Context, replaced: Boolean) {
    val at = now()
    Recording.edit(context) {
      putLong(Recording.SINCE, at)
      putLong(Recording.ASKED, at)
      putInt(Recording.ASKS, 1)
      putLong(Recording.HANDLED, 0L)
      putBoolean(Recording.REPLACED, replaced)
      putBoolean(Recording.SILENT, false)
      putBoolean(Recording.BY_DISTANCE, false)
      putString(Recording.SHOWN, null)
    }
    lookIn(context, CheckRules.lookAfter(1, Recording.waitMs(context)))
  }

  /** From the start of the process on: location is switched off or on. Another permission ends the process instead. */
  fun watch(context: Context) {
    try {
      val switched = object : BroadcastReceiver() {
        override fun onReceive(c: Context, intent: Intent) = changed(context)
      }
      val what = IntentFilter(LocationManager.MODE_CHANGED_ACTION)
      ContextCompat.registerReceiver(context, switched, what, ContextCompat.RECEIVER_NOT_EXPORTED)
      changed(context)
    } catch (e: Throwable) {
      Log.w(TAG, "Location being switched off cannot be watched", e)
    }
  }

  /** Is there something to say, or is it over? Looked at in a moment. */
  fun changed(context: Context) {
    if (System.currentTimeMillis() >= Recording.until(context)) return
    if (Recording.since(context) == 0L) {
      if (trouble(context) == null) return
      begin(context, replaced = false)
    }
    lookIn(context, SERVICE_MS)
  }

  /** The running app asks for positions itself now. A trouble that is still there keeps its notice, without a new alert. */
  fun appRuns(context: Context) {
    if (inFront()) askedInFront = true
    if (Recording.shown(context)?.let { it == trouble(context) } != true) end(context, recording = true)
    changed(context)
  }

  private fun trouble(context: Context): Trouble? {
    val may = { p: String -> ContextCompat.checkSelfPermission(context, p) == PackageManager.PERMISSION_GRANTED }
    return CheckRules.trouble(
      allowed = may(Manifest.permission.ACCESS_FINE_LOCATION) || may(Manifest.permission.ACCESS_COARSE_LOCATION),
      always = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || may(Manifest.permission.ACCESS_BACKGROUND_LOCATION),
      switchedOn = LocationManagerCompat.isLocationEnabled(context.getSystemService(Context.LOCATION_SERVICE) as LocationManager),
      askedInFront = askedInFront,
    )
  }

  fun inFront(): Boolean {
    val state = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(state)
    return state.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  /** The app handled a delivery. */
  fun handled(context: Context) {
    if (Recording.since(context) == 0L) return
    Recording.edit(context) { putLong(Recording.HANDLED, now()) }
    if (CheckRules.proven(Recording.check(context))) end(context, recording = true)
  }

  /** Nothing more to check. `recording`: positions come, or the app itself has taken over. */
  fun end(context: Context, recording: Boolean) {
    if (Recording.since(context) == 0L) return
    alarms(context).cancel(intent(context))
    notices(context).cancel(NOTICE_ID)
    if (recording && Recording.shown(context) != null) putServiceNoticeBack(context)
    Recording.edit(context) {
      putLong(Recording.SINCE, 0L)
      putString(Recording.SHOWN, null)
    }
  }

  fun wanted(context: Context): Boolean =
    Recording.since(context) != 0L && System.currentTimeMillis() < Recording.until(context)

  /** One look. `done` is called when it is over (it may have to wait for a position). */
  fun look(context: Context, done: () -> Unit) {
    if (!wanted(context)) {
      end(context, recording = false)
      return done()
    }
    val wait = Recording.waitMs(context)
    val trouble = trouble(context)
    val shown = Recording.shown(context)
    if (trouble == Trouble.OPEN_APP && inFront()) {
      // it is open, only not that far yet
      lookIn(context, CheckRules.SETTLE_MS)
      return done()
    }
    if (trouble != null) {
      if (shown == trouble) changeServiceNotice(context) else show(context, trouble)
      lookIn(context, wait)
      return done()
    }
    if (shown != null && shown != Trouble.OPEN_APP) {
      // over: asked afresh (nothing was asked for if location was off when recording began), and looked at like a restart
      notices(context).cancel(NOTICE_ID)
      putServiceNoticeBack(context)
      Recording.edit(context) { putString(Recording.SHOWN, null) }
      askAgain(context, Recording.check(context).copy(asks = 0))
      return done()
    }
    // Android holds positions and jobs back while the phone sleeps deeply: nothing can be told from that.
    if ((context.getSystemService(Context.POWER_SERVICE) as PowerManager).isDeviceIdleMode) {
      lookIn(context, wait)
      return done()
    }
    val state = Recording.check(context)
    val step = CheckRules.next(state, now(), wait)
    when {
      step == CheckStep.DONE -> end(context, recording = true)
      step == CheckStep.WAIT -> lookIn(context, (state.asked + wait - now()).coerceAtLeast(1_000L))
      step == CheckStep.ASK || shown != null -> {
        askAgain(context, state)
        if (shown != null) changeServiceNotice(context)
      }
      else -> {
        lookIn(context, wait) // whatever goes wrong below, it is looked at again
        return hasPosition(context) { found ->
          try {
            // the app may have handled something, been opened or signed out meanwhile
            if (wanted(context) && Recording.check(context) == state) {
              if (found && CheckRules.tell(state)) show(context, Trouble.OPEN_APP)
              else if (found) Recording.edit(context) { putBoolean(Recording.SILENT, true) }
              askAgain(context, state)
            }
          } finally {
            done()
          }
        }
      }
    }
    done()
  }

  private fun askAgain(context: Context, state: CheckState) {
    val asks = state.asks + 1
    Recording.edit(context) {
      putLong(Recording.ASKED, now())
      putInt(Recording.ASKS, asks)
    }
    // before the request: whatever goes wrong with it, it is looked at again
    lookIn(context, CheckRules.lookAfter(asks, Recording.waitMs(context)))
    try {
      val distances = ExpoLocationBridge.askAgain(context)
      Recording.edit(context) { putBoolean(Recording.BY_DISTANCE, distances.any { it > 0 }) }
      Log.i(TAG, "Asked for positions again ($asks): ${distances.size}")
    } catch (e: Throwable) {
      Log.w(TAG, "Positions could not be asked for again", e)
    }
  }

  /** The app asks itself: the last position of the phone would stay old when nobody asks. It is not kept or sent. */
  @SuppressLint("MissingPermission")
  private fun hasPosition(context: Context, answer: (Boolean) -> Unit) {
    val once = CurrentLocationRequest.Builder()
      .setPriority(Priority.PRIORITY_HIGH_ACCURACY)
      .setMaxUpdateAgeMillis(0L)
      .setDurationMillis(LOOK_MS)
      .build()
    LocationServices.getFusedLocationProviderClient(context).getCurrentLocation(once, null)
      .addOnCompleteListener { answer(it.isSuccessful && it.result != null) }
  }

  /** Inexact on purpose: needs no permission and does not keep the phone awake. */
  private fun lookIn(context: Context, ms: Long) =
    alarms(context).setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, now() + ms, intent(context))

  private fun show(context: Context, trouble: Trouble) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    Recording.edit(context) { putString(Recording.SHOWN, trouble.name) }
    changeServiceNotice(context)
    tell(context, trouble)
  }

  /** The alert itself. */
  fun tell(context: Context, trouble: Trouble) {
    val (title, body) = words(context, trouble)
    post(context, title, body)
    Log.w(TAG, "Recording does not work, the person is told: $trouble")
  }

  fun post(context: Context, title: String, body: String) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = notices(context)
    manager.cancel(APP_NOTICE, 0) // the app's own "open the app": one of the two is enough
    manager.createNotificationChannel(NotificationChannel(CHANNEL, title, NotificationManager.IMPORTANCE_HIGH))
    val open = context.packageManager.getLaunchIntentForPackage(context.packageName)
      ?.let { PendingIntent.getActivity(context, NOTICE_ID, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE) }
    manager.notify(
      NOTICE_ID,
      Notification.Builder(context, CHANNEL)
        .setSmallIcon(context.applicationInfo.icon)
        .setContentTitle(title)
        .setContentText(body)
        .setStyle(Notification.BigTextStyle().bigText(body))
        .setContentIntent(open)
        .setAutoCancel(true)
        .build(),
    )
  }

  fun takeBack(context: Context) = notices(context).cancel(NOTICE_ID)

  /** Has the person been told here, and is it still so? Also when they swiped the notice away: the app does not say it again. */
  fun noticeShown(context: Context): Boolean = Recording.shown(context) != null || HoursBegin.shown(context)

  /** The app's words in the person's language; a build before this one has not left any: the phone's language. */
  private fun words(context: Context, trouble: Trouble): Pair<String, String> {
    val said = { key: String, otherwise: Int -> Recording.text(context, key) ?: context.getString(otherwise) }
    val title = Recording.text(context, Recording.TITLE) ?: context.applicationInfo.loadLabel(context.packageManager).toString()
    return when (trouble) {
      Trouble.OPEN_APP -> Pair(title, said(Recording.BODY, R.string.tracking_restart_reopen))
      Trouble.LOCATION_OFF -> Pair(said(Recording.OFF_TITLE, R.string.tracking_restart_off_title), said(Recording.OFF_BODY, R.string.tracking_restart_off_body))
      Trouble.PERMISSION -> Pair(title, said(Recording.PERMISSION_BODY, R.string.tracking_restart_permission))
    }
  }

  /** The notice of expo-location's service: it cannot be taken away while the service runs, so it says what is true. */
  private fun serviceNotice(context: Context): StatusBarNotification? =
    notices(context).activeNotifications.firstOrNull { it.notification.flags and Notification.FLAG_FOREGROUND_SERVICE != 0 }

  /**
   * It only says that nothing is recorded, in words of its own: why, and what helps, stands in the notice the person was
   * alerted with (Android test 1fd44bb: two notices with the same text).
   */
  private fun changeServiceNotice(context: Context) {
    val notice = serviceNotice(context) ?: return
    val title = Recording.text(context, Recording.SERVICE_TITLE) ?: context.getString(R.string.tracking_restart_service_title)
    val body = Recording.text(context, Recording.SERVICE_BODY) ?: context.getString(R.string.tracking_restart_service_body)
    val old = notice.notification.extras
    val changed = old.getBoolean(NOT_RECORDING)
    if (changed && old.getCharSequence(Notification.EXTRA_TITLE)?.toString() == title) return
    // changed already, only the language is another one: what stands there is not the service's own
    if (!changed) Recording.edit(context) {
      putString(Recording.OLD_TITLE, old.getCharSequence(Notification.EXTRA_TITLE)?.toString())
      putString(Recording.OLD_BODY, old.getCharSequence(Notification.EXTRA_TEXT)?.toString())
    }
    write(context, notice, title, body, notRecording = true)
  }

  private fun putServiceNoticeBack(context: Context) {
    val notice = serviceNotice(context) ?: return
    val title = Recording.text(context, Recording.OLD_TITLE) ?: return
    write(context, notice, title, Recording.text(context, Recording.OLD_BODY) ?: return, notRecording = false)
  }

  private fun write(context: Context, notice: StatusBarNotification, title: String, body: String, notRecording: Boolean) {
    val changed = Notification.Builder.recoverBuilder(context, notice.notification).setContentTitle(title).setContentText(body)
      .addExtras(Bundle().apply { putBoolean(NOT_RECORDING, notRecording) }).build()
    notices(context).notify(notice.tag, notice.id, changed)
  }

  private fun alarms(context: Context) = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
  private fun notices(context: Context) = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
  private fun intent(context: Context) = PendingIntent.getBroadcast(
    context, NOTICE_ID, Intent(context, HandledCheckReceiver::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )
}

/** The alarm of HandledCheck; only this app can send it. */
class HandledCheckReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val pending = goAsync()
    var open = true
    val done = {
      if (open) {
        open = false
        pending.finish()
      }
    }
    try {
      HandledCheck.look(context.applicationContext, done)
    } catch (e: Throwable) {
      Log.w(TAG, "The check after the restart failed", e)
      done()
    }
  }
}
