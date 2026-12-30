package com.sumago.beatplan.recentscover

import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class RecentsCoverModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RecentsCover")

    /** The app lock was switched on or off (or is known at the start). Without a screen: kept for the next one. */
    AsyncFunction("setCovered") { on: Boolean ->
      RecentsCover.remember(appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost(), on)
      appContext.currentActivity?.let { RecentsCover.apply(it, on) }
      Unit
    }.runOnQueue(Queues.MAIN)
  }
}
