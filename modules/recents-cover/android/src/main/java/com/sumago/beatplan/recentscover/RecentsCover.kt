package com.sumago.beatplan.recentscover

import android.app.Activity
import android.content.Context
import android.os.Build
import android.view.WindowManager

/**
 * P11-M109: with the app lock on, the list of recent apps shows nothing of the content. The picture there is taken by the
 * system while the app leaves the front, often before JavaScript can draw its cover, so the system is told beforehand.
 *
 * Android 13 and newer: no picture of this app for that list; the person's own screenshots still work. Older versions
 * only know FLAG_SECURE: there, while the lock is on, screenshots are not possible either.
 */
internal object RecentsCover {
  private fun file(context: Context) = context.getSharedPreferences("beatplan.recentsCover", Context.MODE_PRIVATE)

  /** Kept, because the screen of the app is there before JavaScript has read whether the lock is on. */
  fun remember(context: Context, on: Boolean) = file(context).edit().putBoolean("on", on).apply()

  fun remembered(context: Context): Boolean = file(context).getBoolean("on", false)

  /** On the main thread. */
  fun apply(activity: Activity, on: Boolean) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      activity.setRecentsScreenshotEnabled(!on)
    } else if (on) {
      activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    } else {
      activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
  }
}
