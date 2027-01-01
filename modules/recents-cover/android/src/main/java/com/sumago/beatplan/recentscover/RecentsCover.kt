package com.sumago.beatplan.recentscover

import android.app.Activity
import android.content.Context
import android.content.res.Configuration
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.os.Build
import android.view.View
import android.view.WindowManager
import android.view.inspector.WindowInspector

/**
 * P11-M109: with the app lock on, the list of recent apps shows nothing of the content. The picture there is taken by the
 * system while the app leaves the front, often before JavaScript can draw its cover, so the system is told beforehand.
 *
 * Android 13 and newer: no picture of this app for that list; the person's own screenshots still work. Older versions
 * only know FLAG_SECURE: there, while the lock is on, screenshots are not possible either.
 *
 * P11-M123: directly after opening the list, it shows not a picture but the app itself, live. The app is not paused then,
 * it only loses "top resumed" (Android 10 and newer), so from that moment a plain cover lies over each of its windows.
 * Called by MainActivity (plugins/withRecentsCover.js). On the main thread, like everything here.
 */
object RecentsCover {
  private val rule = CoverRule()
  private val covers = ArrayList<Pair<View, Drawable>>()

  private fun file(context: Context) = context.getSharedPreferences("beatplan.recentsCover", Context.MODE_PRIVATE)

  /** Kept, because the screen of the app is there before JavaScript has read whether the lock is on. */
  internal fun remember(context: Context, on: Boolean) = file(context).edit().putBoolean("on", on).apply()

  internal fun remembered(context: Context): Boolean = file(context).getBoolean("on", false)

  internal fun apply(activity: Activity, on: Boolean) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      activity.setRecentsScreenshotEnabled(!on)
    } else if (on) {
      activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    } else {
      activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
    if (!on) uncover()
  }

  /** The app itself has just opened something over its screen: a permission question, the camera, a picker, a call. */
  @JvmStatic
  fun opensItself() = rule.opensItself()

  @JvmStatic
  fun topResumed(activity: Activity, top: Boolean) {
    if (rule.coversAt(top, remembered(activity), activity.isInMultiWindowMode)) cover(activity) else uncover()
  }

  /** From the list into split screen: visible there without being "top resumed" again. */
  @JvmStatic
  fun multiWindow(on: Boolean) {
    if (on) uncover()
  }

  /** Every window: the side menu, sheets and dialogs are windows of their own above the screen. */
  private fun cover(activity: Activity) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    uncover()
    val night = activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    for (window in WindowInspector.getGlobalWindowViews()) {
      // the app's own background colours (src/ui/theme.ts); larger than the window, so that it still fits when turned
      val plain = ColorDrawable(if (night) 0xFF0A1413.toInt() else 0xFFF2F6F6.toInt())
      val side = 2 * maxOf(window.width, window.height)
      plain.setBounds(0, 0, side, side)
      window.overlay.add(plain)
      covers.add(window to plain)
    }
  }

  private fun uncover() {
    for ((window, plain) in covers) window.overlay.remove(plain)
    covers.clear()
  }
}
