/**
 * Simulator H5 — where the push fields are in what expo-notifications hands the app.
 *
 * - Android (FCM data message) and Expo pushes: `request.content.data` holds the fields.
 * - iOS remote (APNs): expo-notifications fills `content.data` only from the payload's `body` key (a dictionary);
 *   the full APNs userInfo (with `aps`) is in `request.trigger.payload`. The backend now nests the fields under
 *   `body`; a server that still sends them at the top level is read from the trigger payload, so both shapes open.
 * - FCM / APNs flatten values to strings (`params` as JSON, `v` as "1"); the push parser accepts both.
 */
import type { PushData } from './types';

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);
const asObj = (x: unknown): Obj | null => {
  if (isObj(x)) return x;
  if (typeof x === 'string' && x.trim().startsWith('{')) {
    try {
      const v = JSON.parse(x) as unknown;
      return isObj(v) ? v : null;
    } catch {
      return null;
    }
  }
  return null;
};
/** Does this object carry Beatplan push fields? */
const hasFields = (o: Obj | null): boolean => !!o && ('eventCode' in o || 'kind' in o || 'notificationId' in o || 'route' in o);

export function pushDataOf(request: { content?: { data?: unknown } | null; trigger?: unknown } | null | undefined): PushData {
  const data = asObj(request?.content?.data);
  if (hasFields(data)) return data as PushData;
  const nested = data ? asObj(data.body) : null;
  if (hasFields(nested)) return nested as PushData;
  const trigger = isObj(request?.trigger) ? request!.trigger : null;
  const payload = asObj((trigger as Obj | null)?.payload);
  if (payload) {
    const body = asObj(payload.body);
    if (hasFields(body)) return body as PushData;
    const rest = Object.fromEntries(Object.entries(payload).filter(([k]) => k !== 'aps'));
    if (hasFields(rest)) return rest as PushData;
  }
  return (data ?? {}) as PushData;
}
