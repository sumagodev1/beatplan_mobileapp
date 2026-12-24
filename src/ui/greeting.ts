import { zonedParts } from '../core/orgTime';

/**
 * Home greeting by the hour on the organization's clock (review of 7eb7d14, 10), never the phone's own zone: a person
 * whose phone is set to another zone is greeted for the time of day where they work.
 */
export function greetingKey(zone: string, now = Date.now()): 'home.goodMorning' | 'home.goodAfternoon' | 'home.goodEvening' {
  const time = zonedParts(new Date(now).toISOString(), zone)?.time ?? '12:00';
  const h = Number(time.slice(0, 2));
  return h < 12 ? 'home.goodMorning' : h < 17 ? 'home.goodAfternoon' : 'home.goodEvening';
}
