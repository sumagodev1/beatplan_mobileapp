package com.sumago.beatplan.trackingrestart

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.Build
import android.os.UserManager
import android.util.Log
import androidx.core.content.ContextCompat

private const val TAG = "TrackingRestart"

/**
 * Phase 11: after a restart of the phone or an update of the app, recording goes on without the app being opened.
 *
 * Android allows a location service to be started from these two broadcasts when the app may use the location all the
 * time. expo-task-manager restores the task then, but expo-location starts its service only while it believes the app is
 * in front. This receiver runs before Expo's: for the moment of the restoration it says "in front", so the task comes
 * back with its service and its visible notification.
 *
 * Only when recording was on (the app noted until when, see Recording). Whether positions then really come is looked at
 * afterwards (HandledCheck): it asks again, and at last tells the person to open the app. Without the permission nothing
 * is restored; HandledCheck says so.
 */
class RestartReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    // Throwable: a class or method that is gone is an Error, and the start of the phone must never see a crash of ours.
    try {
      val app = context.applicationContext
      if (unlocked(app)) {
        HoursBegin.restarted(app)
        KeptNotice.restarted(app)
      }
      if (!wasRecording(app)) return
      WakeAlarm.follow(app)
      HandledCheck.begin(app, replaced = intent.action == Intent.ACTION_MY_PACKAGE_REPLACED)
      if (!mayRecord(app)) return
      ExpoLocationBridge.restoreTasksAsInFront(app)
      Log.i(TAG, "Recording restored after ${intent.action}")
    } catch (e: Throwable) {
      Log.w(TAG, "Recording could not be restored; it goes on when the app is opened", e)
    }
  }

  private fun wasRecording(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
    return unlocked(context) && System.currentTimeMillis() < Recording.until(context)
  }

  private fun unlocked(context: Context): Boolean = (context.getSystemService(Context.USER_SERVICE) as? UserManager)?.isUserUnlocked == true

  private fun mayRecord(context: Context): Boolean {
    val granted = { p: String -> ContextCompat.checkSelfPermission(context, p) == PackageManager.PERMISSION_GRANTED }
    if (!granted(Manifest.permission.ACCESS_FINE_LOCATION) && !granted(Manifest.permission.ACCESS_COARSE_LOCATION)) return false
    return Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
  }
}

/** The internals of expo-location / expo-task-manager used here, by name (src/__tests__/p11TrackingRestart.test.ts pins the versions). */
internal object ExpoLocationBridge {
  const val SERVICE = "expo.modules.location.services.LocationTaskService"
  private const val CONSUMER = "expo.modules.location.taskConsumers.LocationTaskConsumer"

  fun restoreTasksAsInFront(context: Context) {
    val type = Class.forName("expo.modules.location.AppForegroundedSingleton")
    val front = type.getField("INSTANCE").get(null)
    val set = type.getMethod("setForegrounded", Boolean::class.javaPrimitiveType)
    val tasks = Class.forName("expo.modules.taskmanager.TaskService").getConstructor(Context::class.java)
    // The broadcast can come late, with the app already open: Expo knows it is in front then, and that must stay.
    val before = type.getMethod("isForegrounded").invoke(front) as Boolean
    if (!before) set.invoke(front, true)
    try {
      // the first TaskService of a process restores the tasks; a later one does nothing
      tasks.newInstance(context)
    } finally {
      if (!before) set.invoke(front, before)
    }
  }

  /**
   * The request for positions once more, with the same options: expo-location removes its old one and makes a new one, as
   * it does when the app is opened. The service and its notice stay as they are. Returns, for each task that asked, the
   * metres the phone must have moved for a position (0: it comes by time).
   */
  fun askAgain(context: Context): List<Double> {
    val service = Class.forName("expo.modules.taskmanager.TaskService")
    // a new process: this alone restores the tasks, with their requests
    val tasks = service.getConstructor(Context::class.java).newInstance(context)
    val repository = service.getDeclaredField("mTasksAndEventsRepository").apply { isAccessible = true }.get(tasks)!!
    val of = Class.forName("expo.modules.taskmanager.repository.TasksAndEventsRepository").getMethod("getTasks", String::class.java).apply { isAccessible = true }
    val asked = mutableListOf<Double>()
    for (app in context.getSharedPreferences("TaskManagerModule", Context.MODE_PRIVATE).all.keys) {
      for (task in (of.invoke(repository, app) as Map<*, *>?)?.values.orEmpty()) {
        val type = task!!.javaClass
        val consumer = type.getMethod("getConsumer").invoke(task)!!
        if (consumer.javaClass.name != CONSUMER) continue
        val options = type.getMethod("getOptions").invoke(task) as Map<*, *>?
        consumer.javaClass.getMethod("setOptions", Map::class.java).invoke(consumer, options)
        asked += (options?.get("distanceInterval") as? Number)?.toDouble() ?: 0.0
      }
    }
    return asked
  }
}

/**
 * Until when recording is on, as the app decided (checked in, consent, tracking hours, signed in); 0: it is off. And what
 * HandledCheck needs: since when it looks (time since the phone started; 0: not at all), its state, and the notice's words.
 */
internal object Recording {
  private const val FILE = "beatplan.trackingRestart"
  private const val UNTIL = "until"
  const val SINCE = "checkSince"
  const val ASKED = "checkAsked"
  const val ASKS = "checkAsks"
  const val HANDLED = "checkHandled"
  const val REPLACED = "checkReplaced"
  const val SILENT = "checkSilent"
  const val BY_DISTANCE = "checkByDistance"
  const val SHOWN = "checkShown"
  const val OLD_TITLE = "serviceTitle"
  const val OLD_BODY = "serviceBody"
  const val WAIT = "checkWaitMs"
  const val BEGINS = "hoursBegin"
  const val BEGINS_UNTIL = "hoursBeginUntil"
  const val BEGIN_SHOWN = "hoursBeginShown"
  const val KEPT_AT = "keptAt"
  const val KEPT_TITLE = "keptTitle"
  const val KEPT_BODY = "keptBody"
  const val TITLE = "noticeTitle"
  const val BODY = "noticeBody"
  const val OFF_TITLE = "offTitle"
  const val OFF_BODY = "offBody"
  const val PERMISSION_BODY = "permissionBody"
  const val SERVICE_TITLE = "serviceOffTitle"
  const val SERVICE_BODY = "serviceOffBody"
  private const val DEFAULT_WAIT_MS = 30 * 60_000L

  private fun file(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
  fun until(context: Context): Long = file(context).getLong(UNTIL, 0L)
  fun set(context: Context, until: Long): Boolean = file(context).edit().putLong(UNTIL, until).commit()
  fun since(context: Context): Long = file(context).getLong(SINCE, 0L)
  fun shown(context: Context): Trouble? = file(context).getString(SHOWN, null)?.let { name -> Trouble.entries.find { it.name == name } }
  fun check(context: Context): CheckState = file(context).run {
    CheckState(getLong(ASKED, 0L), getInt(ASKS, 1), getLong(HANDLED, 0L), getBoolean(REPLACED, false), getBoolean(SILENT, false), getBoolean(BY_DISTANCE, false))
  }
  fun begins(context: Context): Long = file(context).getLong(BEGINS, 0L)
  fun beginsUntil(context: Context): Long = file(context).getLong(BEGINS_UNTIL, 0L)
  fun beginShown(context: Context): Boolean = file(context).getBoolean(BEGIN_SHOWN, false)
  fun keptAt(context: Context): Long = file(context).getLong(KEPT_AT, 0L)
  fun waitMs(context: Context): Long = file(context).getLong(WAIT, DEFAULT_WAIT_MS)
  fun text(context: Context, key: String): String? = file(context).getString(key, null)
  fun edit(context: Context, change: SharedPreferences.Editor.() -> Unit) {
    file(context).edit().apply(change).commit()
  }
}
