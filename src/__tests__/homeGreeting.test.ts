/** @jest-environment ./src/testing/deviceZoneEnvironment.js
 * @jest-environment-options {"deviceTimeZone": "America/New_York"} */
/** Review of 7eb7d14 (10): the Home greeting follows the organization's clock, not the phone's zone. */
import { greetingKey } from '../ui/greeting';

describe('Home greeting on the organization\'s clock', () => {
  it('a phone set to New York greets a Pune organization for its own morning', () => {
    const at = Date.parse('2026-12-24T03:00:00Z'); // New York 22:00, Kolkata 08:30
    expect(new Date(at).getHours()).toBe(22); // the phone's own hour (what the old greeting used)
    expect(greetingKey('Asia/Kolkata', at)).toBe('home.goodMorning');
    expect(greetingKey('America/New_York', at)).toBe('home.goodEvening');
  });
  it('the edges: 11:59 morning, 12:00 afternoon, 17:00 evening', () => {
    expect(greetingKey('Asia/Kolkata', Date.parse('2026-12-24T06:29:00Z'))).toBe('home.goodMorning');
    expect(greetingKey('Asia/Kolkata', Date.parse('2026-12-24T06:30:00Z'))).toBe('home.goodAfternoon');
    expect(greetingKey('Asia/Kolkata', Date.parse('2026-12-24T11:30:00Z'))).toBe('home.goodEvening');
  });
});
