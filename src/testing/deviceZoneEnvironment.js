'use strict';
/**
 * Phase 11 — a Jest environment for test files that fix the DEVICE's time zone (`@jest-environment-options
 * {"deviceTimeZone": "America/New_York"}`). Jest gives a test file a copy of process.env, so `process.env.TZ = …` inside
 * it does not move the clock; this sets the real process's zone before the file runs and puts it back after, so the
 * next file in the same worker runs on the machine's zone again.
 */
const ReactNativeEnvironment = require('jest-expo/src/preset/nativeEnvironment');

class DeviceZoneEnvironment extends ReactNativeEnvironment {
  constructor(config, context) {
    super(config, context);
    this.zone = config.projectConfig.testEnvironmentOptions?.deviceTimeZone ?? null;
    this.before = process.env.TZ;
  }
  async setup() {
    await super.setup();
    if (this.zone) process.env.TZ = this.zone;
  }
  async teardown() {
    if (this.zone) {
      if (this.before === undefined) delete process.env.TZ;
      else process.env.TZ = this.before;
    }
    await super.teardown();
  }
}
module.exports = DeviceZoneEnvironment;
module.exports.TestEnvironment = DeviceZoneEnvironment;
