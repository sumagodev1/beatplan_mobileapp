const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// Watchman is optional; the Node crawler is used when it is unavailable or broken.
config.resolver.useWatchman = false;
module.exports = config;
