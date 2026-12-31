package com.sumago.beatplan.trackingrestart

import android.content.Context

/**
 * P11-M132: "recording is off, your agreement is missing" is told once, by the app. A restart of the phone throws that
 * notice away, and the closed app does not say it again. So its words are kept here and shown again after a restart, until
 * the app takes them back (recording runs again, the day is over, signed out). Opening the app leads to the agreement.
 */
internal object KeptNotice {
  /** A day in the field is over by then: whether it is still true, only the app knows. */
  private const val KEPT_MS = 12 * 60 * 60_000L

  fun keep(context: Context, title: String, body: String) = Recording.edit(context) {
    putLong(Recording.KEPT_AT, System.currentTimeMillis())
    putString(Recording.KEPT_TITLE, title)
    putString(Recording.KEPT_BODY, body)
  }

  fun drop(context: Context) {
    if (Recording.keptAt(context) == 0L) return
    Recording.edit(context) { putLong(Recording.KEPT_AT, 0L) }
    HandledCheck.takeBack(context)
  }

  fun restarted(context: Context) {
    val title = Recording.text(context, Recording.KEPT_TITLE) ?: return
    val body = Recording.text(context, Recording.KEPT_BODY) ?: return
    if (stillSaid(Recording.keptAt(context), System.currentTimeMillis())) HandledCheck.post(context, title, body)
  }

  fun stillSaid(at: Long, now: Long): Boolean = at != 0L && now - at in 0 until KEPT_MS
}
