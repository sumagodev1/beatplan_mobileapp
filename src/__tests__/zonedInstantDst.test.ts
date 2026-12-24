/** @jest-environment ./src/testing/deviceZoneEnvironment.js
 * @jest-environment-options {"deviceTimeZone": "America/New_York"} */
/**
 * Review of 7eb7d14 (9): zonedInstant on a daylight-saving day. Every wall time of the day comes back as itself, except
 * the hour the change skips, which moves forward by that hour.
 */
import { zonedInstant, zonedParts } from '../core/orgTime';

const ZONES = ['Asia/Kolkata', 'America/New_York', 'Pacific/Auckland', 'Asia/Kathmandu', 'Europe/London'];
const DAYS = ['2026-12-24', '2026-03-08', '2026-11-01', '2026-03-29', '2026-10-25', '2026-04-05', '2026-09-27'];
/** The wall hours that do not exist (spring forward) in these zones on these days. */
const SKIPPED: Record<string, string> = { 'America/New_York 2026-03-08': '02', 'Europe/London 2026-03-29': '01', 'Pacific/Auckland 2026-09-27': '02' };

it('every half hour of a daylight-saving day round trips; the skipped hour moves forward', () => {
  const bad: string[] = [];
  for (const zone of ZONES)
    for (const d of DAYS)
      for (let m = 0; m < 1440; m += 30) {
        const hm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
        const p = zonedParts(zonedInstant(d, hm, zone), zone)!;
        const skipped = SKIPPED[`${zone} ${d}`] === hm.slice(0, 2);
        const want = skipped ? `${String(Number(hm.slice(0, 2)) + 1).padStart(2, '0')}${hm.slice(2)}` : hm;
        if (p.date !== d || p.time !== want) bad.push(`${zone} ${d} ${hm} -> ${p.date} ${p.time}`);
      }
  expect(bad).toEqual([]);
});
it('the repeated hour of autumn gives its first occurrence', () => {
  expect(zonedInstant('2026-11-01', '01:30', 'America/New_York')).toBe('2026-11-01T05:30:00.000Z');
  expect(zonedInstant('2026-10-25', '01:30', 'Europe/London')).toBe('2026-10-25T00:30:00.000Z');
});
