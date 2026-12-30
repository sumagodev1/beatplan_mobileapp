package com.sumago.beatplan.trackingrestart

import android.app.Application
import android.content.Context
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

/** Found by Expo's autolinking: runs whenever Android starts the app's process, also without a screen or JavaScript. */
class TrackingRestartPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> = listOf(
    object : ApplicationLifecycleListener {
      override fun onCreate(application: Application) = HandledCheck.watch(application)
    },
  )
}
