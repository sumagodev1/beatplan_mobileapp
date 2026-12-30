/**
 * P11-MAP9: a production Android build with a map needs the owner's Google Maps key; without it the app would ship
 * without a map and say nothing. This runs only in the Android step of `expo prebuild`, the step every Android build
 * goes through. Reading the config never stops here: `eas build` reads it on the owner's computer for iOS too, and
 * `expo config --type introspect` only looks. The message names the variable, never a value.
 */
const { withAndroidManifest } = require('expo/config-plugins');

const MESSAGE =
  'APP_ENV=production for Android needs GOOGLE_MAPS_ANDROID_API_KEY (a protected build variable, never in the repository); without it the app would ship without a map';

const withAndroidMapsKeyCheck = (config) =>
  withAndroidManifest(config, (c) => {
    if (!c.modRequest.introspect && !c.android?.config?.googleMaps?.apiKey) throw new Error(MESSAGE);
    return c;
  });

module.exports = withAndroidMapsKeyCheck;
module.exports.MESSAGE = MESSAGE;
