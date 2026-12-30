/**
 * PHASE10 §2.2 — the background location task, defined at module top level and imported by the app's entry
 * file (`index.js`), so the OS can run it with no screen; a route file (`app/_layout.tsx`) is loaded only when one is drawn. Samples go to the background hub; the GPS buffer stores them.
 * Loaded only when the native module exists (older dev clients skip it).
 */
import { requireOptionalNativeModule } from 'expo';
import { BACKGROUND_LOCATION_TASK } from './taskName';
import { samplesOf, taskErrorCode } from './samples';
import { deliverError, deliverSamples, setDefaultSampleSink } from '../native/backgroundHub';
import { handleLocationError } from './sink';
import { configureHeadless, deliverHeadless } from './headless';
import { liveHeadlessDeps } from './headlessLive';

// Review H5: with no listener (headless start) samples go straight to the encrypted GPS buffer, and an error is
// checked against the permission (M13 / M14). Set at module load, before the OS can deliver anything.
// P10-S8: …and are sent from here when due (15 minutes or 200 points), with the rules of core/tracking/headless.ts.
let configured = false;
setDefaultSampleSink(
  async (samples) => {
    if (!configured) {
      try {
        configureHeadless(liveHeadlessDeps());
        configured = true;
      } catch {
        // storing never waits for what sending needs; tried again with the next delivery
      }
    }
    await deliverHeadless(samples);
  },
  (_code) => void handleLocationError(),
);

if (requireOptionalNativeModule('ExpoTaskManager') && requireOptionalNativeModule('ExpoLocation')) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const TaskManager = require('expo-task-manager') as typeof import('expo-task-manager');
  if (!TaskManager.isTaskDefined(BACKGROUND_LOCATION_TASK)) {
    TaskManager.defineTask<{ locations?: Parameters<typeof samplesOf>[0] }>(BACKGROUND_LOCATION_TASK, async ({ data, error }) => {
      if (error) {
        // e.g. kCLErrorDenied: location revoked while working (§2.2 "revoked while working").
        deliverError(taskErrorCode(error));
        return;
      }
      let battery: number | null = null;
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const Battery = require('expo-battery') as typeof import('expo-battery');
        const lvl = await Battery.getBatteryLevelAsync();
        battery = lvl >= 0 ? Math.round(lvl * 100) : null;
      } catch {
        battery = null;
      }
      await deliverSamples(samplesOf(data?.locations, battery, 'expo'));
    });
  }
}
