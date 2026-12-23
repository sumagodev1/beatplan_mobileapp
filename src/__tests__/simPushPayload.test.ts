/**
 * Simulator H5: an iOS push must open its screen. expo-notifications hands an APNs push to the app with
 * `content.data` filled from the payload's `body` dictionary and the whole userInfo in `trigger.payload`.
 * These requests are shaped like what expo-notifications produces on iOS for real APNs payloads.
 */
import { pushDataOf } from '../core/native/pushPayload';
import { parsePushData } from '../core/push/payload';

/* eslint-disable @typescript-eslint/no-require-imports -- Node built-ins, test only */
const fs = require('node:fs') as { readFileSync(p: string, enc: 'utf8'): string };
const path = require('node:path') as { join(...p: string[]): string };
/* eslint-enable @typescript-eslint/no-require-imports */
// The exact file the Maestro flows push with `xcrun simctl push`.
const e2ePayload = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'e2e', 'payloads', 'push_task.apns'), 'utf8')) as Record<string, unknown>;

const iosRemote = (userInfo: Record<string, unknown>) => ({
  identifier: 'apns-1',
  content: {
    title: 'New task', body: 'A task was assigned to you', sound: 'default', badge: null, subtitle: null,
    // what expo-notifications puts in `data` for a remote push: the `body` dictionary, else nothing usable
    data: (userInfo.body as Record<string, unknown> | undefined) ?? {},
  },
  trigger: { type: 'push', class: 'UNPushNotificationTrigger', payload: userInfo },
});

describe('simulator H5: push fields from a real APNs-shaped payload', () => {
  it('backend shape (fields under `body`, values flattened to strings) opens the task', () => {
    const p = parsePushData(pushDataOf(iosRemote(e2ePayload)));
    expect(p).toMatchObject({ v: 1, kind: 'notification', notificationId: 'n-1', eventCode: 'TASK_ASSIGNED', route: 'tasks', params: { id: 't-1' } });
  });

  it('an older server with the fields at the top level is still read (from the trigger payload)', () => {
    const flat = { aps: { alert: { title: 't', body: 'b' } }, v: '1', kind: 'notification', notificationId: 'n-2', eventCode: 'LEAVE_DECIDED', route: 'leave', params: '{"id":"l-1"}' };
    expect(parsePushData(pushDataOf(iosRemote(flat)))).toMatchObject({ notificationId: 'n-2', route: 'leave', params: { id: 'l-1' } });
  });

  it('Android FCM data / Expo push: the fields are content.data itself; `body` given as a JSON string also works', () => {
    expect(parsePushData(pushDataOf({ content: { data: { v: '1', eventCode: 'TASK_ASSIGNED', route: 'tasks', params: '{"id":"t-9"}', notificationId: 'n-9' } }, trigger: { type: 'push' } }))).toMatchObject({ params: { id: 't-9' } });
    expect(parsePushData(pushDataOf({ content: { data: { body: '{"v":1,"eventCode":"X","route":"tasks","notificationId":"n"}' } } }))).toMatchObject({ eventCode: 'X' });
  });

  it('a push of another app / without fields stays empty (ignored, never a crash)', () => {
    expect(parsePushData(pushDataOf(iosRemote({ aps: { alert: 'hi' } })))).toBeNull();
    expect(parsePushData(pushDataOf(null))).toBeNull();
  });
});
