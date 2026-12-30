package com.sumago.beatplan.trackingrestart

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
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
 * Only when recording was on (the app noted until when, see Recording). Whatever is missing or different: nothing
 * happens here, and the app shows the notice "Open the app" instead (src/core/tracking/headless.ts).
 */
class RestartReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    // Throwable: a class or method that is gone is an Error, and the start of the phone must never see a crash of ours.
    try {
      val app = context.applicationContext
      if (!mayRecord(app)) return
      ExpoLocationBridge.restoreTasksAsInFront(app)
      Log.i(TAG, "Recording restored after ${intent.action}")
    } catch (e: Throwable) {
      Log.w(TAG, "Recording could not be restored; it goes on when the app is opened", e)
    }
  }

  private fun mayRecord(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
    val users = context.getSystemService(Context.USER_SERVICE) as? UserManager
    if (users?.isUserUnlocked != true) return false
    if (System.currentTimeMillis() >= Recording.until(context)) return false
    val granted = { p: String -> ContextCompat.checkSelfPermission(context, p) == PackageManager.PERMISSION_GRANTED }
    if (!granted(Manifest.permission.ACCESS_FINE_LOCATION) && !granted(Manifest.permission.ACCESS_COARSE_LOCATION)) return false
    return Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
  }
}

/** The internals of expo-location / expo-task-manager used here, by name (src/__tests__/p11TrackingRestart.test.ts pins the versions). */
internal object ExpoLocationBridge {
  const val SERVICE = "expo.modules.location.services.LocationTaskService"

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
}

/** Until when recording is on, as the app decided (checked in, consent, tracking hours, signed in); 0: it is off. */
internal object Recording {
  private const val FILE = "beatplan.trackingRestart"
  private const val UNTIL = "until"

  private fun file(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
  fun until(context: Context): Long = file(context).getLong(UNTIL, 0L)
  fun set(context: Context, until: Long): Boolean = file(context).edit().putLong(UNTIL, until).commit()
}
