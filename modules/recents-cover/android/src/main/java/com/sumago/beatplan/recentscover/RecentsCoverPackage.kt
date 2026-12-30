package com.sumago.beatplan.recentscover

import android.app.Activity
import android.content.Context
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

/** Found by Expo's autolinking: every new screen of the app (also one Android makes anew) starts as the last one was. */
class RecentsCoverPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context): List<ReactActivityLifecycleListener> = listOf(
    object : ReactActivityLifecycleListener {
      override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
        if (RecentsCover.remembered(activity)) RecentsCover.apply(activity, true)
      }
    },
  )
}
