/**
 * PHASE10 §2.6 (GAPS "native HTTP cache off") — API answers carry personal data; no native HTTP response cache.
 * iOS: URLCache.shared with zero capacity at launch (AppDelegate). Android: React Native's OkHttp client without cache.
 * Idempotent (a marker comment), so `expo prebuild` can run any number of times.
 */
const { withAppDelegate, withMainApplication } = require('expo/config-plugins');

const MARK = '// beatplan: no-http-cache';

function patchSwift(src) {
  if (src.includes(MARK)) return src;
  const re = /(didFinishLaunchingWithOptions[^{]*\{\n)/;
  if (!re.test(src)) throw new Error('withNoHttpCache: AppDelegate didFinishLaunchingWithOptions not found');
  return src.replace(re, `$1    ${MARK}\n    URLCache.shared = URLCache(memoryCapacity: 0, diskCapacity: 0, diskPath: nil)\n`);
}

function patchKotlin(src) {
  if (src.includes(MARK)) return src;
  const re = /(override fun onCreate\(\) \{\n\s*super\.onCreate\(\)\n)/;
  if (!re.test(src)) throw new Error('withNoHttpCache: MainApplication onCreate not found');
  return src.replace(
    re,
    `$1    ${MARK}\n    com.facebook.react.modules.network.OkHttpClientProvider.setOkHttpClientFactory {\n      com.facebook.react.modules.network.OkHttpClientProvider.createClientBuilder().cache(null).build()\n    }\n`,
  );
}

const withNoHttpCache = (config) => {
  config = withAppDelegate(config, (c) => {
    if (c.modResults.language === 'swift') c.modResults.contents = patchSwift(c.modResults.contents);
    return c;
  });
  config = withMainApplication(config, (c) => {
    if (c.modResults.language === 'kt') c.modResults.contents = patchKotlin(c.modResults.contents);
    return c;
  });
  return config;
};

module.exports = withNoHttpCache;
module.exports.patchSwift = patchSwift;
module.exports.patchKotlin = patchKotlin;
module.exports.MARK = MARK;
