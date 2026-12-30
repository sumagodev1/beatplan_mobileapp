/**
 * P11-M123: the list of recent apps shows the app live at first, and Android tells only the activity itself that it is no
 * longer in front (onTopResumedActivityChanged; there is no listener for it). So MainActivity passes it on to
 * modules/recents-cover, together with everything the app opens itself: behind a permission question, the camera or a
 * picker the screen stays as it is. Idempotent (a marker comment), so `expo prebuild` can run any number of times.
 */
const { withMainActivity } = require('expo/config-plugins');

const MARK = '// beatplan: recents-cover';
const COVER = 'com.sumago.beatplan.recentscover.RecentsCover';
const CODE = `  ${MARK} - begin
  override fun onTopResumedActivityChanged(isTopResumedActivity: Boolean) {
    super.onTopResumedActivityChanged(isTopResumedActivity)
    ${COVER}.topResumed(this, isTopResumedActivity)
  }

  override fun onMultiWindowModeChanged(isInMultiWindowMode: Boolean, newConfig: android.content.res.Configuration) {
    super.onMultiWindowModeChanged(isInMultiWindowMode, newConfig)
    ${COVER}.multiWindow(isInMultiWindowMode)
  }

  // everything the activity starts comes through here, also what it starts without waiting for a result
  @Deprecated("Deprecated in Android")
  override fun startActivityForResult(intent: android.content.Intent, requestCode: Int, options: Bundle?) {
    super.startActivityForResult(intent, requestCode, options)
    ${COVER}.opensItself()
  }

  // Google's question to switch location on
  @Deprecated("Deprecated in Android")
  override fun startIntentSenderForResult(intent: android.content.IntentSender, requestCode: Int, fillInIntent: android.content.Intent?, flagsMask: Int, flagsValues: Int, extraFlags: Int, options: Bundle?) {
    super.startIntentSenderForResult(intent, requestCode, fillInIntent, flagsMask, flagsValues, extraFlags, options)
    ${COVER}.opensItself()
  }

  override fun requestPermissions(permissions: Array<String>, requestCode: Int, listener: com.facebook.react.modules.core.PermissionListener?) {
    super.requestPermissions(permissions, requestCode, listener)
    ${COVER}.opensItself()
  }
  ${MARK} - end
`;

function patchKotlin(src) {
  if (src.includes(MARK)) return src;
  const re = /(class MainActivity : ReactActivity\(\) \{\n)/;
  if (!re.test(src)) throw new Error('withRecentsCover: class MainActivity not found');
  return src.replace(re, (all) => `${all}${CODE}\n`);
}

const withRecentsCover = (config) =>
  withMainActivity(config, (c) => {
    if (c.modResults.language !== 'kt') throw new Error('withRecentsCover: MainActivity is not Kotlin');
    c.modResults.contents = patchKotlin(c.modResults.contents);
    return c;
  });

module.exports = withRecentsCover;
module.exports.patchKotlin = patchKotlin;
module.exports.MARK = MARK;
