package com.sumago.beatplan.recentscover

/** When the plain cover lies over the app. Nothing of Android in here, so that it can be tested on the computer. */
internal class CoverRule {
  private var own = false

  /** What the app opens itself (permission question, camera, picker) leaves its screen visible behind it: no cover. */
  fun opensItself() {
    own = true
  }

  /** `top`: the app has "top resumed" (again) or has lost it. In split screen a tap into the other app loses it too. */
  fun coversAt(top: Boolean, lockOn: Boolean, splitScreen: Boolean): Boolean {
    if (top) own = false
    return !top && lockOn && !splitScreen && !own
  }
}
