/**
 * Profile › "Work calendar" (PHASE7 §1/§8): the employee's shifts, weekly offs and next holidays from the bootstrap
 * stored on the phone (works offline). Hidden when the server sent no calendar (older server / cached bootstrap).
 */
import { useMemo } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useApp, useOrgToday } from '../core/app';
import { localizedName, parseCalendar, parseOrgSettings, upcomingHolidays, type Weekday } from '../core/calendar';
import { formatClock, formatDay, isSupported, LOCALE_TAG } from '../i18n';
import { Card, Divider, ListRow, SectionLabel } from './components';

/** Weekday code → localized short name (13 Dec 2026 was a Sunday). */
const DAY_INDEX: Record<Weekday, number> = { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 };
export function weekdayName(d: Weekday, lang: string): string {
  try {
    return new Date(Date.UTC(2026, 11, 13 + DAY_INDEX[d], 12)).toLocaleDateString(LOCALE_TAG[isSupported(lang) ? lang : 'en'], { weekday: 'short', timeZone: 'UTC' });
  } catch {
    return d;
  }
}

export function CalendarCard() {
  const { t, i18n } = useTranslation();
  const rawCal = useApp((s) => s.bootstrap?.calendar);
  const rawSettings = useApp((s) => s.bootstrap?.orgSettings);
  const cal = useMemo(() => parseCalendar(rawCal), [rawCal]);
  const settings = useMemo(() => parseOrgSettings(rawSettings), [rawSettings]);
  const today = useOrgToday();
  if (!cal && !settings) return null;
  const lang = i18n.language;
  const offs = (cal?.weeklyOffs ?? []).map((o) => {
    const day = o.weeks.length ? t('calendar.offSomeWeeks', { day: weekdayName(o.weekday, lang), weeks: o.weeks.join(', ') }) : weekdayName(o.weekday, lang);
    return o.halfDay ? t('calendar.halfDay', { day }) : day;
  });
  const holidays = upcomingHolidays(cal, today, 3);
  return (
    <Card testID="calendar-card">
      <SectionLabel text={t('calendar.title')} />
      {cal ? <ListRow icon="calendar" title={cal.name} value={settings ? t('calendar.weekStarts', { day: weekdayName(settings.weekStart, lang) }) : null} /> : null}
      {(cal?.shifts ?? []).map((s, i) => (
        <View key={`${s.name}-${i}`}>
          <Divider />
          <ListRow
            testID={`calendar-shift-${i}`}
            icon="clock"
            title={localizedName(s, lang)}
            value={[`${formatClock(s.startTime, lang)}–${formatClock(s.endTime, lang)}`, s.graceMinutes ? t('calendar.grace', { count: s.graceMinutes }) : null, s.breakMinutes ? t('calendar.break', { count: s.breakMinutes }) : null].filter(Boolean).join(' · ')}
          />
        </View>
      ))}
      {offs.length ? (
        <>
          <Divider />
          <ListRow testID="calendar-weekly-offs" icon="pending" title={t('calendar.weeklyOffs')} value={offs.join(' · ')} />
        </>
      ) : null}
      <Divider />
      <ListRow
        testID="calendar-holidays"
        icon="flag"
        title={t('calendar.nextHolidays')}
        value={holidays.length ? holidays.map((h) => `${formatDay(h.date, lang)} — ${localizedName(h, lang)}${h.optional ? ` (${t('calendar.optional')})` : ''}`).join('\n') : t('calendar.noHolidays')}
      />
    </Card>
  );
}
